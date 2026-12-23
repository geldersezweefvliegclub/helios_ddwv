import { ddwvAfzender, foutmailOntvanger } from '../common/email.config';
import { Injectable, Logger } from '@nestjs/common';
import { GoogleService } from '../google/google.service';
import { LoginService } from '../helios/services/login.service';
import { RoosterRecord, RoosterService } from '../helios/services/rooster.service';
import { StartlijstService, StartRecord } from '../helios/services/startlijst.service';
import { AanwezigLedenService, AanwezigLidRecord } from '../helios/services/aanwezig-leden.service';
import { TypeRecord, TypesService } from '../helios/services/types.service';
import { TransactieNieuw, TransactiesService } from '../helios/services/transacties.service';
import { HeliosLidTypes, HeliosTransactieTypes } from '../helios/helios.types';
import { buildErrorMail } from '../common/error-mail.builder';
import { toDutchDisplay } from '../common/date.util';
import { LedenService } from '../helios/services/leden.service';
import { lidEmail } from '../helios/lid-email';
import { factuurMoment, momentTekst } from '../facturen/factuur-moment';
import { bezwaarLink, bezwaarUrl, TransactiesMailBuilder } from './transacties-mail.builder';

const VELD_ID_TERLET = 901;
const STARTMETHODE_LIEREN = 550;
const TYPES_GROEP_DDWV = 20;

// clubvliegers volgens Leden.isClubVlieger in Helios (PHP)
const CLUBVLIEGERS: number[] = [
  HeliosLidTypes.STUDENTENLID,
  HeliosLidTypes.ERELID,
  HeliosLidTypes.LID,
  HeliosLidTypes.JEUGDLID,
  HeliosLidTypes.PRIVATE_OWNER,
  HeliosLidTypes.VETERAAN,
  HeliosLidTypes.DONATEUR,
  HeliosLidTypes.RITTENKAARTHOUDER,
  HeliosLidTypes.CURSIST,
];

// de tarieven die deze workflow boekt; bestaat er voor de vliegdag al een transactie van een van deze types, dan zijn
// de transacties al aangemaakt
const TARIEVEN: HeliosTransactieTypes[] = [
  HeliosTransactieTypes.INDIVIDUEEL_LIDMAATSCHAP,
  HeliosTransactieTypes.ADMINISTRATIEKOSTEN,
  HeliosTransactieTypes.BASIS_TARIEF,
  HeliosTransactieTypes.EERSTE_LIERSTART,
  HeliosTransactieTypes.EXTRA_LIERSTARTS,
];

// een transactie van een van de tarieven hierboven, dus aangemaakt door deze workflow (of DDWV.MaakTransacties in PHP)
export const isTariefTransactie = (transactie: { TYPE_ID?: number }) =>
  transactie.TYPE_ID !== undefined && (TARIEVEN as number[]).includes(transactie.TYPE_ID);

const isClubVlieger = (lidtypeId: number | null | undefined) => lidtypeId != null && CLUBVLIEGERS.includes(lidtypeId);

/*
 Maakt de DDWV transacties van een vliegdag aan (de scheduler: de vliegdag van gisteren, om 23:45 de dag erna), overgenomen van DDWV.MaakTransacties in Helios (PHP):
  - een vlieger met een start op Terlet betaalt het basistarief, lierstarts (eerste en extra), een individueel
    lidmaatschap als het geen clubvlieger of veteraan is, en administratiekosten
  - wie zich vooraf aangemeld heeft (VOORAANMELDING) maar niet gevlogen heeft, betaalt het basistarief en
    administratiekosten
  - bij clubbedrijf betalen alleen de vliegers en aanmelders die geen clubvlieger zijn
  - een aangemelde inzittende van een betalende start betaalt niet, tenzij er (zonder clubbedrijf) minder betalende
    vliegers en aanmelders zijn dan het minimum van het rooster
 Anders dan in PHP: geen strippen verrekening (TEGOED wordt niet meer gebruikt), geen coulance korting (stond al uit),
 en geen dubbele boeking: zijn de transacties van de dag er al, dan een foutmail en niets geboekt.
 Na het boeken krijgt ieder lid een mail met zijn transacties (afzender de DDWV coördinator, DDWV_EMAIL).
*/
@Injectable()
export class TransactiesWorkflowService {
  private readonly logger = new Logger(TransactiesWorkflowService.name);

  constructor(
    private readonly loginService: LoginService,
    private readonly roosterService: RoosterService,
    private readonly startlijstService: StartlijstService,
    private readonly aanwezigLedenService: AanwezigLedenService,
    private readonly typesService: TypesService,
    private readonly transactiesService: TransactiesService,
    private readonly ledenService: LedenService,
    private readonly googleService: GoogleService,
    private readonly mailBuilder: TransactiesMailBuilder
  ) {}

  // Maakt de DDWV transacties van een vliegdag aan (datum "yyyy-MM-dd"); de scheduler geeft gisteren mee
  async run(datum: string): Promise<void> {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(datum) || isNaN(Date.parse(datum))) {
      throw new Error(`Ongeldige datum ${datum}, verwacht yyyy-MM-dd`);
    }
    // zonder BEZWAAR_URL kan de mail aan de leden niet gemaakt worden: dan ook niet boeken
    bezwaarUrl();

    this.logger.log(`Start DDWV transacties workflow, datum ${datum}`);
    await this.loginService.login();

    const rooster = await this.roosterService.getRooster(datum);
    if (!rooster) {
      const melding = `Geen rooster gevonden voor ${datum} (Rooster/GetObjects?DATUM=${datum}); er zijn geen transacties aangemaakt.`;
      this.logger.error(melding);
      await this.stuurFoutmail('helios_ddwv: geen rooster', melding);
      return;
    }
    if (rooster.DDWV !== true) {
      this.logger.log(`Geen DDWV dag op ${datum}; geen transacties.`);
      return;
    }

    const bestaand = (await this.transactiesService.getTransacties(datum)).filter(isTariefTransactie);
    if (bestaand.length > 0) {
      const melding = `Er bestaan al ${bestaand.length} DDWV transacties voor ${datum}; er is niets geboekt. ` +
        'Wie de dag opnieuw wil boeken, markeert eerst de transacties van die dag als verwijderd.';
      this.logger.error(melding);
      await this.stuurFoutmail('helios_ddwv: transacties al aangemaakt', melding);
      return;
    }

    const { transacties, ontbrekendeTarieven } = await this.berekenTransacties(datum, rooster);
    if (ontbrekendeTarieven.length > 0) {
      const melding = `DDWV tarieven ${ontbrekendeTarieven.join(', ')} ontbreken of hebben geen bedrag (Types/GetObjects?GROEP=${TYPES_GROEP_DDWV}); ` +
        `er zijn geen transacties voor ${datum} aangemaakt.`;
      this.logger.error(melding);
      await this.stuurFoutmail('helios_ddwv: DDWV tarief ontbreekt', melding);
      return;
    }
    if (transacties.length === 0) {
      this.logger.log(`Geen betalende vliegers of aanmelders op ${datum}; geen transacties.`);
      return;
    }

    for (const transactie of transacties) {
      await this.transactiesService.addTransactie(transactie);
    }

    const leden = new Set(transacties.map((transactie) => transactie.LID_ID)).size;
    const totaal = transacties.reduce((som, transactie) => som + Number(transactie.BEDRAG), 0);
    this.logger.log(`DDWV transacties ${datum}: ${transacties.length} transacties voor ${leden} leden, totaal € ${totaal.toFixed(2)}`);

    await this.emailLeden(datum, transacties);
  }

  // Ieder lid met transacties krijgt één mail met zijn transacties als regels, van de DDWV coördinator. Een mail die
  // niet verstuurd kan worden stopt de rest niet; aan het eind één foutmail met alle mislukte ontvangers
  private async emailLeden(datum: string, transacties: TransactieNieuw[]): Promise<void> {
    const perLid = new Map<number, TransactieNieuw[]>();
    for (const transactie of transacties) {
      perLid.set(transactie.LID_ID, [...(perLid.get(transactie.LID_ID) ?? []), transactie]);
    }

    const datumString = toDutchDisplay(new Date(`${datum}T12:00:00`));
    const bezwaarTot = momentTekst(factuurMoment(new Date()));
    const leden = await this.ledenService.getLedenPerId();
    const mislukt: string[] = [];
    for (const [lidId, lidTransacties] of perLid) {
      const lid = leden.get(lidId);
      if (!lid) {
        this.logger.warn(`Lid ${lidId} niet gevonden in Leden/GetObjects, geen transactie mail`);
        mislukt.push(`lid ${lidId}: niet gevonden in Leden/GetObjects`);
        continue;
      }
      const ontvanger = lidEmail(lid);   // voorkeursadres (EMAIL of GMAIL), zie lid-email.ts
      if (!ontvanger) {
        this.logger.log(`${lid.NAAM ?? lidId} heeft geen (geldig) e-mailadres, geen transactie mail`);
        continue;
      }
      const to = ontvanger.adres;

      const regels = lidTransacties.map((transactie) => ({
        omschrijving: transactie.OMSCHRIJVING,
        eenheden: transactie.EENHEDEN,
        bedrag: Number(transactie.BEDRAG),
      }));
      const html = this.mailBuilder.buildLidMail(lid.VOORNAAM || lid.NAAM || 'lid', datumString, regels, bezwaarLink(lid.GUID ?? '', datum), bezwaarTot);
      try {
        await this.googleService.sendHtmlEmail({ from: ddwvAfzender(), to, leden: [ontvanger], subject: `DDWV kosten vliegdag ${datumString}`, html });
        this.logger.log(`Transactie mail verstuurd naar ${to}`);
      } catch (error: any) {
        const reden = error?.message ?? String(error);
        this.logger.error(`Transactie mail aan ${to} (${lid.NAAM ?? lidId}) niet verstuurd: ${reden}`);
        mislukt.push(`${lid.NAAM ?? `lid ${lidId}`} <${to}>: ${reden}`);
      }
    }

    if (mislukt.length > 0) {
      await this.stuurFoutmail(
        'helios_ddwv: transactie mail niet verstuurd',
        `De DDWV transacties van ${datumString} zijn geboekt, maar deze ${mislukt.length} e-mail(s) aan leden zijn niet verstuurd:\n` +
        mislukt.map((m) => `- ${m}`).join('\n')
      );
    }
  }

  // Berekent de transacties van een DDWV vliegdag uit de startlijst, de aanmeldingen en de tarieven, zonder iets te
  // boeken (ook gebruikt door de vergelijking, zie transacties.cli.ts). Geen betalers: een lege lijst en de tarieven
  // worden niet opgehaald. Ontbreekt een tarief, dan geen transacties en de ontbrekende tarieven in ontbrekendeTarieven
  async berekenTransacties(
    datum: string,
    rooster: RoosterRecord
  ): Promise<{ transacties: TransactieNieuw[]; ontbrekendeTarieven: number[] }> {
    const starts = await this.startlijstService.getStarts(datum);
    const aanmeldingen = (await this.aanwezigLedenService.getAanmeldingenVoorVeld(datum, datum, VELD_ID_TERLET)).dataset ?? [];
    const { vliegers, betalendeAanmelders } = this.bepaalBetalers(rooster, starts, aanmeldingen);
    if (vliegers.size === 0 && betalendeAanmelders.size === 0) {
      return { transacties: [], ontbrekendeTarieven: [] };
    }

    // alle tarieven controleren voordat er iets geboekt wordt
    const tarieven = new Map((await this.typesService.getTypes(TYPES_GROEP_DDWV)).map((type) => [type.ID, type]));
    const ontbrekendeTarieven = TARIEVEN.filter((type) => tarieven.get(type)?.BEDRAG == null);
    if (ontbrekendeTarieven.length > 0) {
      return { transacties: [], ontbrekendeTarieven };
    }
    return { transacties: this.bepaalTransacties(datum, vliegers, betalendeAanmelders, tarieven), ontbrekendeTarieven: [] };
  }

  // De betalende vliegers (met hun starts) en de aanmelders die (ook) moeten betalen
  private bepaalBetalers(
    rooster: RoosterRecord,
    starts: StartRecord[],
    aanmeldingen: AanwezigLidRecord[]
  ): { vliegers: Map<number, StartRecord[]>; betalendeAanmelders: Map<number, AanwezigLidRecord> } {
    const clubBedrijf = rooster.CLUB_BEDRIJF === true;
    const betaalt = (lidtypeId: number | null | undefined) => !clubBedrijf || !isClubVlieger(lidtypeId);

    // vliegers met een start op Terlet, en de inzittenden van hun starts
    const vliegers = new Map<number, StartRecord[]>();
    const inzittenden = new Set<number>();
    for (const start of starts) {
      if (!start.STARTTIJD || start.VELD_ID !== VELD_ID_TERLET || !start.VLIEGER_ID || !betaalt(start.VLIEGER_LIDTYPE_ID)) {
        continue;
      }
      vliegers.set(start.VLIEGER_ID, [...(vliegers.get(start.VLIEGER_ID) ?? []), start]);
      if (start.INZITTENDE_ID) {
        inzittenden.add(start.INZITTENDE_ID);
      }
    }

    // aanmeldingen, zonder de inzittenden: die zijn achterin meegevlogen en betalen niet
    const betalendeAanmelders = new Map<number, AanwezigLidRecord>();
    for (const aanmelding of aanmeldingen) {
      if (!aanmelding.LID_ID || inzittenden.has(aanmelding.LID_ID)) {
        continue;
      }
      if (betaalt(aanmelding.LIDTYPE_ID)) {
        betalendeAanmelders.set(aanmelding.LID_ID, aanmelding);
      }
    }

    // Doordat aangemelde inzittenden niet betalen, kunnen er te weinig inkomsten zijn. Komen we onder het minimum
    // aantal aanmeldingen, dan betalen de vooraf aangemelde inzittenden ook (alleen bij DDWV: dan wordt
    // de crew betaald, bij cub bedrijf niet)
    if (!clubBedrijf) {
      const minimum = Math.min(rooster.MIN_SLEEPSTART ?? 0, rooster.MIN_LIERSTART ?? 0);
      if (vliegers.size + betalendeAanmelders.size < minimum) {
        for (const aanmelding of aanmeldingen) {
          const lidId = aanmelding.LID_ID;
          if (lidId && !vliegers.has(lidId) && !betalendeAanmelders.has(lidId) && aanmelding.VOORAANMELDING === true) {
            betalendeAanmelders.set(lidId, aanmelding);
          }
        }
      }
    }
    return { vliegers, betalendeAanmelders };
  }

  private bepaalTransacties(
    datum: string,
    vliegers: Map<number, StartRecord[]>,
    betalendeAanmelders: Map<number, AanwezigLidRecord>,
    tarieven: Map<number, TypeRecord>
  ): TransactieNieuw[] {
    const transacties: TransactieNieuw[] = [];
    // BEDRAG is het totaal van de transactie (eenheden × tarief), net als in PHP
    const boek = (lidId: number, type: HeliosTransactieTypes, eenheden = 1): number => {
      const tarief = tarieven.get(type) as TypeRecord;
      const bedrag = eenheden * (tarief.BEDRAG as number);
      transacties.push({
        LID_ID: lidId,
        TYPE_ID: type,
        DDWV: true,
        VLIEGDAG: datum,
        EENHEDEN: eenheden,
        BEDRAG: bedrag.toFixed(2),
        OMSCHRIJVING: tarief.OMSCHRIJVING ?? '',
      });
      return bedrag;
    };

    for (const [vliegerId, starts] of vliegers) {
      const lidtypeId = starts[0].VLIEGER_LIDTYPE_ID;
      const lierstarts = starts.filter((start) => start.STARTMETHODE_ID === STARTMETHODE_LIEREN).length;
      let teBetalen = 0;

      // geen clubvlieger of veteraan, dan een dag lidmaatschap
      if (lidtypeId !== HeliosLidTypes.VETERAAN && !isClubVlieger(lidtypeId)) {
        teBetalen += boek(vliegerId, HeliosTransactieTypes.INDIVIDUEEL_LIDMAATSCHAP);
      }
      teBetalen += boek(vliegerId, HeliosTransactieTypes.BASIS_TARIEF);
      if (lierstarts > 0) {
        teBetalen += boek(vliegerId, HeliosTransactieTypes.EERSTE_LIERSTART);
      }
      if (lierstarts > 2) {
        teBetalen += boek(vliegerId, HeliosTransactieTypes.EXTRA_LIERSTARTS, lierstarts - 2);
      }
      if (teBetalen > 0) {
        boek(vliegerId, HeliosTransactieTypes.ADMINISTRATIEKOSTEN);
      }
    }

    for (const [lidId, aanmelding] of betalendeAanmelders) {
      // vliegers zijn hierboven al afgehandeld. Wie pas bij het invoeren van de starttijd is aangemeld
      // (VOORAANMELDING false) heeft niet meegeteld voor het doorgaan van de vliegdag en betaalt niet
      if (vliegers.has(lidId) || aanmelding.VOORAANMELDING !== true) {
        continue;
      }
      if (boek(lidId, HeliosTransactieTypes.BASIS_TARIEF) > 0) {
        boek(lidId, HeliosTransactieTypes.ADMINISTRATIEKOSTEN);
      }
    }
    return transacties;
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
