import { Injectable, Logger } from '@nestjs/common';
import { LoginService } from '../helios/services/login.service';
import { LedenService, LidRecord } from '../helios/services/leden.service';
import { TransactieRecord, TransactiesService } from '../helios/services/transacties.service';
import { GoogleService } from '../google/google.service';
import { buildErrorMail } from '../common/error-mail.builder';
import { ddwvAfzender, foutmailOntvanger } from '../common/email.config';
import { BezwaarPaginaBuilder } from './bezwaar-pagina.builder';
import { aantalWoorden, isGefactureerd, MAX_TEKENS, MIN_WOORDEN } from './bezwaar.regels';

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATUM = /^\d{4}-\d{2}-\d{2}$/;

// Een fout die het lid te zien krijgt (een verkeerde link, of een bezwaar dat niet voldoet), met de HTTP status
export class BezwaarFout extends Error {
  constructor(public readonly status: number, public readonly titel: string, bericht: string) {
    super(bericht);
  }
}

export interface BezwaarGegevens {
  lid: LidRecord;
  datum: string;   // yyyy-MM-dd
  transacties: TransactieRecord[];
}

// de transacties die nu betwist zijn en die waarvan het bezwaar is ingetrokken
export interface Uitkomst {
  betwist: TransactieRecord[];
  ingetrokken: TransactieRecord[];
}

export interface Indiening {
  lidGuid: string;
  datum: string;
  guids: string[];
  bezwaar: string;
}

// Bezwaar van een lid tegen zijn DDWV transacties van een vliegdag (de link in de transactie mail, BEZWAAR_URL met
// LID_GUID en DATUM): de transacties tonen, bij indienen de gekozen transacties markeren als betwist met het bezwaar,
// of het bezwaar intrekken, en de DDWV coördinator (GOOGLE_ADMIN_EMAIL) mailen
@Injectable()
export class BezwaarService {
  private readonly logger = new Logger(BezwaarService.name);

  constructor(
    private readonly loginService: LoginService,
    private readonly ledenService: LedenService,
    private readonly transactiesService: TransactiesService,
    private readonly googleService: GoogleService,
    private readonly paginaBuilder: BezwaarPaginaBuilder
  ) {}

  // het lid en zijn transacties van de vliegdag; een ongeldige of onbekende LID_GUID of DATUM geeft een BezwaarFout
  async laad(lidGuid: string | null | undefined, datum: string | null | undefined): Promise<BezwaarGegevens> {
    if (!lidGuid || !datum) {
      throw new BezwaarFout(400, 'Onvolledige link', 'De link mist LID_GUID of DATUM. Gebruik de link uit de e-mail van je DDWV vliegdag.');
    }
    if (!GUID.test(lidGuid) || !DATUM.test(datum) || isNaN(Date.parse(datum))) {
      throw new BezwaarFout(400, 'Ongeldige link', 'De link is niet geldig. Gebruik de link uit de e-mail van je DDWV vliegdag.');
    }

    await this.loginService.login();
    const lid = await this.ledenService.getLidOpGuid(lidGuid);
    if (!lid?.GUID) {
      throw new BezwaarFout(404, 'Niet gevonden', 'Deze link hoort niet bij een lid. Gebruik de link uit de e-mail van je DDWV vliegdag.');
    }
    const transacties = await this.transactiesService.getTransactiesVanLid(lid.GUID, datum);
    if (transacties.length === 0) {
      throw new BezwaarFout(404, 'Geen factuur regels gevonden', 'Er staan voor deze vliegdag geen kosten op je naam.');
    }
    if (transacties.every(isGefactureerd)) {
      throw new BezwaarFout(409, 'Er is al gefactureerd', 'De kosten van deze vliegdag zijn al gefactureerd. Je kunt geen bezwaar ' +
        `meer maken. Neem contact op met de DDWV coördinator (${ddwvAfzender()}).`);
    }
    return { lid, datum, transacties };
  }

  // Slaat het bezwaar op zoals het lid het op de pagina heeft gezet: de aangevinkte transacties worden betwist met
  // hetzelfde bezwaar (ook een eerder betwiste transactie krijgt het nieuwe bezwaar), een eerder betwiste transactie
  // die niet meer is aangevinkt wordt ingetrokken. Daarna een mail aan de DDWV coördinator
  async dienIn(indiening: Indiening): Promise<Uitkomst> {
    const { lid, datum, transacties } = await this.laad(indiening.lidGuid, indiening.datum);
    const bezwaar = indiening.bezwaar.trim();

    const gekozen = new Set(indiening.guids.map((guid) => guid.toLowerCase()));
    const betwist = transacties.filter((t) => t.GUID && gekozen.has(t.GUID.toLowerCase()));
    if (gekozen.size === 0) {
      throw new BezwaarFout(400, 'Geen regel gekozen', 'Vink tenminste één regel aan waar je bezwaar tegen maakt, of trek je bezwaar in.');
    }
    if (betwist.length !== gekozen.size) {
      throw new BezwaarFout(400, 'Onbekende regel', 'Een gekozen regel hoort niet bij jouw kosten van deze vliegdag.');
    }
    if (betwist.some(isGefactureerd)) {
      throw new BezwaarFout(409, 'Al gefactureerd', 'Een gekozen regel is al gefactureerd; daar kun je geen bezwaar meer tegen maken.');
    }
    if (aantalWoorden(bezwaar) < MIN_WOORDEN) {
      throw new BezwaarFout(400, 'Bezwaar te kort', `Licht je bezwaar toe in minimaal ${MIN_WOORDEN} woorden.`);
    }
    if (bezwaar.length > MAX_TEKENS) {
      throw new BezwaarFout(400, 'Bezwaar te lang', `Je bezwaar mag maximaal ${MAX_TEKENS} tekens zijn.`);
    }
    // een gefactureerde regel staat op de pagina uit te zetten niet aan (disabled) en wordt niet meegestuurd: die blijft zoals hij is
    const ingetrokken = transacties.filter((t) => t.BETWIST === true && !betwist.includes(t) && !isGefactureerd(t));

    // alleen wat verandert
    for (const t of betwist.filter((t) => t.BETWIST !== true || t.BEZWAAR !== bezwaar)) {
      await this.transactiesService.updateTransactie({ GUID: t.GUID!, BETWIST: true, BEZWAAR: bezwaar });
    }
    await this.trekRegelsIn(ingetrokken);
    this.logger.log(`Bezwaar van ${lid.NAAM ?? lid.GUID} tegen ${betwist.length} transactie(s) van ${datum}` +
      (ingetrokken.length ? `, ${ingetrokken.length} ingetrokken` : ''));

    await this.mailCoordinator(lid, datum, 'bezwaar', betwist, ingetrokken, bezwaar);
    return { betwist, ingetrokken };
  }

  // trekt het bezwaar in tegen alle betwiste transacties van het lid op de vliegdag, en mailt de DDWV coördinator
  async trekIn(lidGuid: string, datum: string): Promise<Uitkomst> {
    const gegevens = await this.laad(lidGuid, datum);
    // een gefactureerde regel blijft betwist: de factuur is verstuurd, de DDWV coördinator handelt het af
    const ingetrokken = gegevens.transacties.filter((t) => t.BETWIST === true && !isGefactureerd(t));
    if (ingetrokken.length === 0) {
      throw new BezwaarFout(409, 'Geen bezwaar', gegevens.transacties.some((t) => t.BETWIST === true)
        ? 'Je bezwaar kan niet meer ingetrokken worden: de regels zijn al gefactureerd.'
        : 'Er is geen bezwaar om in te trekken.');
    }
    const bezwaar = ingetrokken.find((t) => t.BEZWAAR)?.BEZWAAR ?? '';
    await this.trekRegelsIn(ingetrokken);
    this.logger.log(`Bezwaar van ${gegevens.lid.NAAM ?? gegevens.lid.GUID} ingetrokken voor ${ingetrokken.length} transactie(s) van ${gegevens.datum}`);

    await this.mailCoordinator(gegevens.lid, gegevens.datum, 'intrekken', [], ingetrokken, bezwaar);
    return { betwist: [], ingetrokken };
  }

  private async trekRegelsIn(transacties: TransactieRecord[]): Promise<void> {
    for (const t of transacties) {
      await this.transactiesService.updateTransactie({ GUID: t.GUID!, BETWIST: false, BEZWAAR: null });
    }
  }

  // Mail aan GOOGLE_ADMIN_EMAIL. Het bezwaar staat al in Helios: lukt de mail niet, dan een foutmail en geen fout
  // voor het lid
  private async mailCoordinator(
    lid: LidRecord,
    datum: string,
    soort: 'bezwaar' | 'intrekken',
    betwist: TransactieRecord[],
    ingetrokken: TransactieRecord[],
    bezwaar: string
  ): Promise<void> {
    const to = process.env.GOOGLE_ADMIN_EMAIL;
    const naam = lid.NAAM || lid.VOORNAAM || 'Onbekend lid';
    const subject = `DDWV bezwaar ${soort === 'intrekken' ? 'ingetrokken ' : ''}${naam} ${this.paginaBuilder.datumString(datum)}`;
    try {
      if (!to) {
        throw new Error('GOOGLE_ADMIN_EMAIL niet gezet');
      }
      await this.googleService.sendHtmlEmail({ to, subject, html: this.paginaBuilder.buildMelding(lid, datum, soort, betwist, ingetrokken, bezwaar) });
      this.logger.log(`${subject} gemaild naar ${to}`);
    } catch (error: any) {
      const reden = error?.message ?? String(error);
      this.logger.error(`${subject} niet gemaild naar ${to}: ${reden}`);
      try {
        await this.googleService.sendHtmlEmail({
          to: foutmailOntvanger(),
          subject: 'helios_ddwv: bezwaar mail niet verstuurd',
          html: buildErrorMail('helios_ddwv: bezwaar mail niet verstuurd',
            `${subject}: ${betwist.length} transactie(s) betwist en ${ingetrokken.length} ingetrokken in Helios, ` +
            `maar de mail aan ${to} is niet verstuurd: ${reden}\n\nBezwaar: ${bezwaar}`),
        });
      } catch (fout: any) {
        this.logger.error(`Foutmail niet verstuurd: ${fout?.message ?? fout}`);
      }
    }
  }
}
