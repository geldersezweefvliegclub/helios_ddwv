import { Injectable, Logger } from '@nestjs/common';
import { Cronjob } from '../cron/cronjob';
import { isProductie } from '../common/omgeving';
import { GoogleService } from './google.service';
import { VerzondenMail, VerzondenRegister } from './verzonden.register';

// Cron expressie voor het controleren op mails die niet afgeleverd konden worden.
// Standaard waarde: iedere 10 minuten (*/10 * * * *)
const CRON_EXPRESSION = process.env.CRON_AFLEVERING || '*/10 * * * *';

const GMAIL_READONLY = 'https://www.googleapis.com/auth/gmail.readonly';

// zoekopdracht in de mailbox van GOOGLE_ADMIN_EMAIL naar bounces (Delivery Status Notification van Google)
const BOUNCE_QUERY = 'from:mailer-daemon newer_than:3d';

/**
 * Gmail meldt een mail die niet afgeleverd kan worden achteraf, met een bounce van mailer-daemon in de mailbox van
 * de afzender (GOOGLE_ADMIN_EMAIL), in dezelfde thread als de verzonden mail. Deze service zoekt die bounces op,
 * logt een waarschuwing en verstuurt de mail opnieuw naar het andere adres van het lid (EMAIL of GMAIL).
 *
 * Het service account heeft hiervoor naast gmail.send ook gmail.readonly nodig (domain-wide delegation).
 */
@Injectable()
export class AfleveringService {
  private readonly logger = new Logger(AfleveringService.name);
  private readonly verwerkt = new Set<string>();   // message id's van bounces die al behandeld zijn
  private uitgeschakeld = false;

  constructor(
    private readonly googleService: GoogleService,
    private readonly verzondenRegister: VerzondenRegister,
  ) {
    this.logger.log(`${AfleveringService.name}: Cron expressie: ${CRON_EXPRESSION}`);
  }

  @Cronjob({
    naam: 'bounces',
    schema: CRON_EXPRESSION,
    omschrijving: 'Niet afgeleverde mail opnieuw versturen naar het andere adres van het lid'
  }, process.env.CRON_TIMEZONE || 'Europe/Amsterdam')
  async handleCron(): Promise<void> {
    // niets te controleren: er wordt niets verstuurd of er zijn geen mails aan leden verstuurd
    if (this.uitgeschakeld || !isProductie() || this.verzondenRegister.aantal === 0) {
      return;
    }

    try {
      await this.controleerBounces();
    } catch (error) {
      const melding = (error as Error)?.message ?? String(error);
      if (/unauthorized_client|insufficient|forbidden|scope/i.test(melding)) {
        // zonder gmail.readonly heeft blijven proberen geen zin, één keer melden is genoeg
        this.uitgeschakeld = true;
        this.logger.warn(`Controle op niet afgeleverde mail uitgeschakeld: geen toegang tot de mailbox (${melding}). ` +
          `Geef het service account ook de scope ${GMAIL_READONLY} (domain-wide delegation)`);
        return;
      }
      this.logger.error(`Controle op niet afgeleverde mail mislukt: ${melding}`);
    }
  }

  async controleerBounces(): Promise<void> {
    const gmail = await this.googleService.getGmailApi(GMAIL_READONLY);
    const lijst = await gmail.users.messages.list({ userId: 'me', q: BOUNCE_QUERY, maxResults: 100 });

    for (const { id } of lijst.data.messages ?? []) {
      if (!id || this.verwerkt.has(id)) {
        continue;
      }
      this.verwerkt.add(id);

      const bericht = await gmail.users.messages.get({
        userId: 'me',
        id,
        format: 'metadata',
        metadataHeaders: ['X-Failed-Recipients'],
      });
      const threadId = bericht.data.threadId ?? '';
      const tijd = Number(bericht.data.internalDate ?? Date.now());
      const mislukt = (bericht.data.payload?.headers ?? [])
        .filter((h) => h.name?.toLowerCase() === 'x-failed-recipients')
        .flatMap((h) => (h.value ?? '').split(','))
        .map((adres) => adres.trim())
        .filter(Boolean);

      await this.behandelBounce(threadId, tijd, mislukt);
    }

    // de set niet oneindig laten groeien, de bounces van de laatste dagen zijn genoeg
    if (this.verwerkt.size > 1000) {
      const bewaren = new Set(lijst.data.messages?.map((m) => m.id!).filter(Boolean));
      for (const id of this.verwerkt) {
        if (!bewaren.has(id)) {
          this.verwerkt.delete(id);
        }
      }
    }
  }

  private async behandelBounce(threadId: string, tijd: number, mislukt: string[]): Promise<void> {
    const inThread = this.verzondenRegister.get(threadId);

    // zonder X-Failed-Recipients: als de mail aan één lid was, is dat lid het
    if (mislukt.length === 0) {
      if (inThread?.leden.length === 1) {
        await this.opnieuwVersturen(inThread, inThread.leden[0].adres);
      }
      return;
    }

    for (const adres of mislukt) {
      const mail = inThread?.leden.some((lid) => lid.adres.toLowerCase() === adres.toLowerCase())
        ? inThread
        : this.verzondenRegister.zoekOpAdres(adres, tijd);
      if (mail) {
        await this.opnieuwVersturen(mail, adres);
      }
    }
  }

  private async opnieuwVersturen(mail: VerzondenMail, adres: string): Promise<void> {
    const lid = mail.leden.find((l) => l.adres.toLowerCase() === adres.toLowerCase());
    if (!lid) {
      return;
    }
    this.verzondenRegister.verwijderLid(mail, adres);

    if (!lid.alternatief) {
      this.logger.warn(`Mail "${mail.subject}" aan ${lid.naam} kon niet worden afgeleverd op ${adres}, geen ander e-mailadres`);
      return;
    }

    this.logger.warn(`Mail "${mail.subject}" aan ${lid.naam} kon niet worden afgeleverd op ${adres}, ` +
      `opnieuw verstuurd naar ${lid.alternatief}`);
    await this.googleService.sendHtmlEmail({
      from: mail.from,
      to: lid.alternatief,
      subject: mail.subject,
      html: mail.html,
      // ook het tweede adres volgen, zodat een tweede bounce gemeld wordt
      leden: [{ naam: lid.naam, adres: lid.alternatief }],
    });
  }
}
