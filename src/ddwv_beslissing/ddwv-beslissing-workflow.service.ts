import { ddwvAfzender, foutmailOntvanger } from '../common/email.config';
import {Injectable, Logger} from '@nestjs/common';
import {GoogleService} from '../google/google.service';
import {AanwezigLedenService, AanwezigLidRecord} from '../helios/services/aanwezig-leden.service';
import {DaginfoService} from '../helios/services/daginfo.service';
import {DienstenService, DienstRecord} from '../helios/services/diensten.service';
import {LedenService, LidRecord} from '../helios/services/leden.service';
import {lidEmail, LidEmail} from '../helios/lid-email';
import {LoginService} from '../helios/services/login.service';
import {RoosterRecord, RoosterService} from '../helios/services/rooster.service';
import {toDutchDisplay, tomorrow, toYmd} from '../common/date.util';
import {buildErrorMail} from '../common/error-mail.builder';
import {DdwvMailBuilder} from './ddwv-mail.builder';
import {UitkomstBeslissing} from './uitkomst-beslissing';
import {HeliosDienstenTypes, HeliosLidTypes} from "../helios/helios.types";

const VELD_ID_TERLET = 901;
const STARTMETHODE_SLEPEN = 501;
const STARTMETHODE_LIEREN = 550; // ook voor club bedrijf

@Injectable()
export class DdwvBeslissingWorkflowService {
  private readonly logger = new Logger(DdwvBeslissingWorkflowService.name);

  constructor(
    private readonly loginService: LoginService,
    private readonly roosterService: RoosterService,
    private readonly aanwezigLedenService: AanwezigLedenService,
    private readonly dienstenService: DienstenService,
    private readonly ledenService: LedenService,
    private readonly daginfoService: DaginfoService,
    private readonly googleService: GoogleService,
    private readonly mailBuilder: DdwvMailBuilder
  ) {}

  async run(baseDate = new Date()): Promise<void> {
    const targetDate = tomorrow(baseDate);
    const datum = toYmd(targetDate);
    const datumString = toDutchDisplay(targetDate);

    this.logger.log(`Start DDWV beslissing workflow, datum ${datum}`);
    await this.loginService.login();

    const rooster = await this.roosterService.getRooster(datum);
    if (!rooster) {
      // Helios.js maakt het rooster twee jaar vooruit aan, een ontbrekende roosterdag is dus niet normaal
      const melding = `Geen rooster gevonden voor ${datum} (Rooster/GetObjects?DATUM=${datum}); er is niets beslist en niemand gemaild.`;
      this.logger.error(melding);
      await this.stuurFoutmail('helios_ddwv: geen rooster', melding);
      return;
    }

    if (rooster.DDWV === false) {
      this.logger.log(`Geen DDWV dag voor ${datum}; workflow stopt.`);
      return;
    }

    const aanmeldingen = await this.aanwezigLedenService.getAanmeldingenVoorVeld(datum, datum, VELD_ID_TERLET);
    const totaal = aanmeldingen.totaal ?? 0;

    this.logger.log(`Aantal aanmeldingen voor ${datum}: ${totaal} (Clubbedrijf: ${rooster.CLUB_BEDRIJF}, MinSleepStart: ${rooster.MIN_SLEEPSTART}, MinLierStart: ${rooster.MIN_LIERSTART})`);

    const beslissing = this.bepaalTypeBedrijf(rooster, totaal);
    this.logger.log(`Uitkomst voor ${datum}: ${UitkomstBeslissing[beslissing]}`);

    await this.verwerkBeslissing(datum, rooster, beslissing);

    // een mail die niet verstuurd kan worden stopt de workflow niet: de volgende ontvangers krijgen hun mail wel, en
    // aan het eind gaat er één foutmail met alle mislukte ontvangers
    const mislukt: string[] = [];
    // e-mailadres (voorkeur EMAIL of GMAIL) van vliegers en crew uit de ledenlijst, AanwezigLeden geeft alleen EMAIL
    const leden = await this.ledenService.getLedenPerId();
    await this.emailVliegers(beslissing, aanmeldingen.dataset ?? [], leden, datumString, mislukt);
    await this.emailCrew(beslissing, datum, datumString, leden, mislukt);

    if (mislukt.length > 0) {
      await this.stuurFoutmail(
        'helios_ddwv: e-mail niet verstuurd',
        `DDWV dag ${datumString}, uitkomst ${UitkomstBeslissing[beslissing]}. ` +
        `Deze ${mislukt.length} e-mail(s) zijn niet verstuurd:\n${mislukt.map((m) => `- ${m}`).join('\n')}`
      );
    }
  }

  /*
   Toetsen of de DDWV dag doorgaat: club, lieren, slepen of annuleren.
   Ontbrekende drempels vallen terug op Infinity (fail closed = annuleren), niet 0.
  */
  private bepaalTypeBedrijf(rooster: RoosterRecord, totaal: number): UitkomstBeslissing {
    let typeBedrijf = UitkomstBeslissing.ANNULEREN;
    if (totaal >= (rooster.MIN_SLEEPSTART ?? Number.POSITIVE_INFINITY)) {
      typeBedrijf = UitkomstBeslissing.SLEPEN;
    }
    if (totaal >= (rooster.MIN_LIERSTART ?? Number.POSITIVE_INFINITY)) {
      typeBedrijf = UitkomstBeslissing.LIEREN;
    }
    if (rooster.CLUB_BEDRIJF === true) {
      typeBedrijf = UitkomstBeslissing.CLUB;
    }
    return typeBedrijf;
  }

  // Helios.js wijst het rooster en de daginfo aan met de GUID (PUT .../SaveObject met GUID in de body)
  private async verwerkBeslissing(datum: string, rooster: RoosterRecord, typeBedrijf: UitkomstBeslissing): Promise<void> {
    if (typeBedrijf === UitkomstBeslissing.ANNULEREN) {
      if (!rooster.GUID) {
        throw new Error(`Rooster van ${datum} heeft geen GUID, DDWV kan niet uitgezet worden`);
      }
      await this.roosterService.updateRooster({ GUID: rooster.GUID, DDWV: false });

      const daginfo = await this.daginfoService.getDaginfo(datum);
      if (daginfo?.GUID) {
        await this.daginfoService.updateDaginfo({ GUID: daginfo.GUID, DDWV: false });
      }
    } else {
      await this.zetDaginfo(datum, typeBedrijf);
    }
  }

  private async zetDaginfo(datum: string, typeBedrijf: UitkomstBeslissing): Promise<void> {
    const startmethodeId = typeBedrijf === UitkomstBeslissing.SLEPEN ? STARTMETHODE_SLEPEN : STARTMETHODE_LIEREN;
    const clubBedrijf = typeBedrijf === UitkomstBeslissing.CLUB;

    const daginfo = await this.daginfoService.getDaginfo(datum);

    if (daginfo?.GUID) {
      await this.daginfoService.updateDaginfo({
        GUID: daginfo.GUID,
        STARTMETHODE_ID: startmethodeId,
        CLUB_BEDRIJF: clubBedrijf,
        VELD_ID: VELD_ID_TERLET,
        DDWV: true
      });
    } else {
      await this.daginfoService.addDaginfo({
        STARTMETHODE_ID: startmethodeId,
        CLUB_BEDRIJF: clubBedrijf,
        DATUM: datum,
        VELD_ID: VELD_ID_TERLET,
        DDWV: true
      });
    }
  }

  private async emailVliegers(
    uitkomst: UitkomstBeslissing,
    aanmeldingen: AanwezigLidRecord[],
    leden: Map<number, LidRecord>,
    datumString: string,
    mislukt: string[]
  ): Promise<void> {
    for (const lid of aanmeldingen) {
      // voorkeursadres (EMAIL of GMAIL) uit de ledenlijst, zie lid-email.ts; staat het lid daar niet in, dan EMAIL
      // van de aanmelding
      const ontvanger = lidEmail((lid.LID_ID !== undefined ? leden.get(lid.LID_ID) : undefined) ?? lid);
      if (!ontvanger) {
        continue;
      }

      // Bij een clubbedrijf hebben alleen DDWV'ers een email nodig. AanwezigLeden/GetObjects geeft het lidtype als
      // LIDTYPE_ID; DDWV vlieger is 625 (LidType.DDWV in Helios.js)
      if (uitkomst === UitkomstBeslissing.CLUB && lid.LIDTYPE_ID !== HeliosLidTypes.DDWV_VLIEGER) {
        continue;
      }

      // AanwezigLeden/GetObjects geeft geen voornaam, alleen de naam van het lid
      const html = this.mailBuilder.buildVliegerMail(uitkomst, lid.NAAM || 'lid', datumString);
      if (await this.verstuur(ontvanger, `DDWV Vliegdag ${datumString}`, html, `vlieger ${lid.NAAM ?? ''}`, mislukt)) {
        this.logger.log(`Vlieger mail verstuurd naar ${ontvanger.adres}`);
      }
    }
  }

  private async emailCrew(
    uitkomst: UitkomstBeslissing,
    datum: string,
    datumString: string,
    leden: Map<number, LidRecord>,
    mislukt: string[]
  ): Promise<void> {
    if (uitkomst === UitkomstBeslissing.CLUB) {
      this.logger.log('Clubdag: geen crew mail nodig.');
      return;
    }

    const diensten = await this.dienstenService.getDiensten(datum);

    // één mail per persoon, ook als iemand meer diensten heeft
    const dienstenPerLid = new Map<number, DienstRecord[]>();
    for (const dienst of diensten) {
      if (!dienst.LID_ID) {
        continue;
      }
      dienstenPerLid.set(dienst.LID_ID, [...(dienstenPerLid.get(dienst.LID_ID) ?? []), dienst]);
    }
    if (dienstenPerLid.size === 0) {
      this.logger.log('Geen diensten aanwezig.');
      return;
    }

    // de dienst noemt het lid alleen met LID_ID: e-mail en voornaam uit de ledenlijst
    const bericht = this.getCrewBericht(uitkomst);
    for (const [lidId, lidDiensten] of dienstenPerLid) {
      const typeDienst = lidDiensten
        .map((dienst) => (dienst.TYPE_DIENST_ID == HeliosDienstenTypes.OCHTEND_STARTLEIDER ? 'Veldleider' : dienst.TYPE_DIENST) || '')
        .join(', ');

      const lid = leden.get(lidId);
      if (!lid) {
        const naam = lidDiensten[0].NAAM ?? '';
        this.logger.warn(`Crew ${naam} (lid ${lidId}, ${typeDienst}) niet gevonden in Leden/GetObjects, geen mail`);
        mislukt.push(`crew ${naam} (lid ${lidId}, ${typeDienst}): lid niet gevonden in Leden/GetObjects`);
        continue;
      }

      const ontvanger = lidEmail(lid);   // voorkeursadres (EMAIL of GMAIL), zie lid-email.ts
      if (!ontvanger) {
        this.logger.log(`Crew ${lid.NAAM ?? lidId} (${typeDienst}) heeft geen (geldig) e-mailadres, geen mail`);
        continue;
      }

      const html = this.mailBuilder.buildCrewMail(lid.VOORNAAM || lid.NAAM || '', datumString, bericht);
      if (await this.verstuur(ontvanger, `Je dienst voor ${datumString}`, html, `crew ${lid.NAAM ?? ''} (${typeDienst})`, mislukt)) {
        this.logger.log(`Crew mail verstuurd naar ${ontvanger.adres} (${typeDienst})`);
      }
    }
  }

  // Verstuur een mail naar het voorkeursadres van een lid; weigert Gmail het adres of komt er een bounce, dan gaat de
  // mail naar het andere adres (GoogleService, AfleveringService). Mislukt het versturen, dan wordt het gelogd en in
  // `mislukt` gezet, en gaat de workflow door
  private async verstuur(ontvanger: LidEmail, subject: string, html: string, omschrijving: string, mislukt: string[]): Promise<boolean> {
    const to = ontvanger.adres;
    try {
      await this.googleService.sendHtmlEmail({ from: ddwvAfzender(), to, leden: [ontvanger], subject, html });
      return true;
    } catch (error: any) {
      const reden = error?.message ?? String(error);
      this.logger.error(`Mail aan ${to} (${omschrijving}) niet verstuurd: ${reden}`);
      mislukt.push(`${omschrijving.trim()} <${to}>: ${reden}`);
      return false;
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

  private getCrewBericht(typeBedrijf: UitkomstBeslissing): string {
    switch (typeBedrijf) {
      case UitkomstBeslissing.LIEREN: return 'Op basis van het aantal aanmeldingen gaan we een <b>lierbedrijf</b> opzetten.';
      case UitkomstBeslissing.SLEPEN: return 'Op basis van het aantal aanmeldingen beperken we de DDWV dag tot een <b>sleepbedrijf</b>.';
      case UitkomstBeslissing.ANNULEREN: return 'Helaas zijn er onvoldoende aanmeldingen en zijn we genoodzaakt de DDWV dag te <b>annuleren</b>.';
      case UitkomstBeslissing.CLUB:
      default:
        return '';
    }
  }
}
