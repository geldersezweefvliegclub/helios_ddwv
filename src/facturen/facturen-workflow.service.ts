import { Injectable, Logger } from '@nestjs/common';
import { foutmailOntvanger } from '../common/email.config';
import { buildErrorMail } from '../common/error-mail.builder';
import { dagenErbij, ymdInTijdzone } from '../common/date.util';
import { GoogleService } from '../google/google.service';
import { FacturenService } from '../helios/services/facturen.service';
import { LedenService } from '../helios/services/leden.service';
import { LoginService } from '../helios/services/login.service';
import { TransactieRecord, TransactiesService } from '../helios/services/transacties.service';
import { DAGEN_NA_MAIL } from './factuur-moment';
import { isTariefTransactie } from '../transacties/transacties-workflow.service';

// vliegdagen voor deze datum worden nooit automatisch gefactureerd (FACTUREN_VANAF): zonder deze grens zou de eerste
// run ook alle oude transacties zonder factuurnummer factureren
export const FACTUREN_VANAF_STANDAARD = '2027-01-01';

// pauze tussen twee facturen, net als in Pegasus: zo wordt de MQTT bus (en helios-sync) niet te zwaar belast
const PAUZE_TUSSEN_FACTUREN_MS = 300;

// zoveel mislukte facturen achter elkaar: het ligt niet aan het lid (geen rechten, geen MQTT, Helios.js weg), stoppen.
// Iedere mislukte aanroep geeft een foutmail; de volgende run probeert alles wat nog open staat opnieuw
const MAX_FOUTEN_ACHTER_ELKAAR = 3;

export interface TeFactureren {
  lidId: number;
  naam: string;
  vliegdag: string;
}

// een transactie die op een factuur kan: dezelfde regel als Pegasus en Helios.js
const isTeFactureren = (t: TransactieRecord) => t.BEDRAG != null && t.EXT_REF == null && t.BETWIST !== true;

/*
 Bepaalt welke facturen (één per lid per vliegdag) nu verstuurd moeten worden, oudste vliegdag eerst:
  - alleen DDWV vliegdagen vanaf `vanaf` met transacties van de transacties workflow
  - de transactie mail is minstens DAGEN_NA_MAIL dagen oud. De mail gaat direct na het boeken weg, dus de maildag is de
    DATUM van de oudste geboekte transactie van het lid op die dag. Gefactureerde en betwiste transacties tellen daarvoor
    mee: is een bezwaar opgelost, dan gaat die regel met de eerstvolgende run mee
  - er staat minstens één transactie open die niet gefactureerd en niet betwist is
*/
export function bepaalTeFactureren(transacties: TransactieRecord[], vandaag: string, vanaf: string): TeFactureren[] {
  const groepen = new Map<string, TransactieRecord[]>();
  for (const t of transacties) {
    if (t.DDWV !== true || !t.LID_ID || !t.VLIEGDAG || t.VLIEGDAG < vanaf) {
      continue;
    }
    const sleutel = `${t.VLIEGDAG} ${t.LID_ID}`;
    groepen.set(sleutel, [...(groepen.get(sleutel) ?? []), t]);
  }

  const resultaat: TeFactureren[] = [];
  for (const groep of groepen.values()) {
    const geboektOp = groep.filter((t) => isTariefTransactie(t) && t.DATUM).map((t) => ymdInTijdzone(new Date(t.DATUM!))).sort();
    if (geboektOp.length === 0 || dagenErbij(geboektOp[0], DAGEN_NA_MAIL) > vandaag || !groep.some(isTeFactureren)) {
      continue;
    }
    const { LID_ID, NAAM, VLIEGDAG } = groep[0];
    resultaat.push({ lidId: LID_ID!, naam: NAAM || `lid ${LID_ID}`, vliegdag: VLIEGDAG! });
  }
  return resultaat.sort((a, b) => a.vliegdag.localeCompare(b.vliegdag) || a.lidId - b.lidId);
}

/*
 Factureert de DDWV transacties in e-Boekhouden, zoals de knop Uploaden in Pegasus maar dan automatisch en voor alle
 vliegdagen die nog open staan. Wat niet lukt (of wat helios-sync niet verwerkt heeft) houdt een lege EXT_REF en gaat met
 de volgende run opnieuw mee; helios-sync maakt een factuur die al bestaat niet nog eens aan.
*/
@Injectable()
export class FacturenWorkflowService {
  private readonly logger = new Logger(FacturenWorkflowService.name);

  constructor(
    private readonly loginService: LoginService,
    private readonly transactiesService: TransactiesService,
    private readonly ledenService: LedenService,
    private readonly facturenService: FacturenService,
    private readonly googleService: GoogleService
  ) {}

  // vandaag: "yyyy-MM-dd"
  async run(vandaag: string, pauzeMs = PAUZE_TUSSEN_FACTUREN_MS): Promise<void> {
    const vanaf = process.env.FACTUREN_VANAF || FACTUREN_VANAF_STANDAARD;
    this.logger.log(`Start DDWV facturen workflow, ${vandaag}, vliegdagen vanaf ${vanaf}`);
    await this.loginService.login();

    const facturen = bepaalTeFactureren(await this.transactiesService.getTransactiesVanaf(vanaf), vandaag, vanaf);
    if (facturen.length === 0) {
      this.logger.log('Geen DDWV transacties te factureren');
      return;
    }

    const leden = await this.ledenService.getLedenPerId();
    const onbekend: string[] = [];
    let verstuurd = 0;
    let foutenAchterElkaar = 0;
    for (const { lidId, naam, vliegdag } of facturen) {
      const guid = leden.get(lidId)?.GUID;
      if (!guid) {
        this.logger.error(`${naam} (${lidId}) niet gevonden in Leden/GetObjects, vliegdag ${vliegdag} niet gefactureerd`);
        onbekend.push(`${naam} (lid ${lidId}), vliegdag ${vliegdag}`);
        continue;
      }

      try {
        await this.facturenService.uploadTransactieFactuur(guid, vliegdag);
        this.logger.log(`DDWV factuur van ${naam} voor vliegdag ${vliegdag} doorgestuurd naar e-Boekhouden`);
        verstuurd++;
        foutenAchterElkaar = 0;
      } catch (error: any) {
        // al gelogd en gemaild door de APIService
        this.logger.warn(`DDWV factuur van ${naam} voor vliegdag ${vliegdag} mislukt: ${error?.message ?? error}`);
        if (++foutenAchterElkaar >= MAX_FOUTEN_ACHTER_ELKAAR) {
          this.logger.error(`${foutenAchterElkaar} facturen achter elkaar mislukt, gestopt; de volgende run probeert het opnieuw`);
          break;
        }
      }
      await new Promise((resolve) => setTimeout(resolve, pauzeMs));
    }
    this.logger.log(`DDWV facturen: ${verstuurd} van ${facturen.length} doorgestuurd naar e-Boekhouden`);

    if (onbekend.length > 0) {
      await this.stuurFoutmail(
        'helios_ddwv: DDWV transacties niet gefactureerd',
        `Deze leden zijn niet gevonden in Leden/GetObjects, hun DDWV transacties zijn niet gefactureerd:\n${onbekend.map((o) => `- ${o}`).join('\n')}`
      );
    }
  }

  // Foutmail aan DDWV_ERROR_EMAIL (standaard ict@gezc.org). Mislukt die ook, dan alleen loggen
  private async stuurFoutmail(subject: string, inhoud: string): Promise<void> {
    const to = foutmailOntvanger();
    try {
      await this.googleService.sendHtmlEmail({ to, subject, html: buildErrorMail(subject, inhoud) });
    } catch (error: any) {
      this.logger.error(`Foutmail naar ${to} niet verstuurd: ${error?.message ?? error}`);
    }
  }
}
