import { Injectable, Logger } from '@nestjs/common';
import { gmail_v1, google } from 'googleapis';
import { JWT } from 'google-auth-library';
import * as fs from 'node:fs';
import { escapeHtml } from '../common/html.util';
import { bewaarMail, isProductie, omgevingMelding } from '../common/omgeving';
import { LidEmail } from '../helios/lid-email';
import { VerzondenRegister } from './verzonden.register';

export interface HtmlMail {
  to?: string;
  subject: string;
  html: string;
  cc?: string[];
  bcc?: string[];
  from?: string;
  // de leden onder de ontvangers, met hun andere adres voor als de mail niet afgeleverd kan worden
  leden?: LidEmail[];
}

@Injectable()
export class GoogleService {
  private readonly logger = new Logger(GoogleService.name);
  private readonly credentials: any;

  // De sleutel van het Google service account wordt bij het opstarten gelezen. Ontbreekt het bestand of is het geen
  // geldige sleutel, dan start helios_ddwv niet (in plaats van pas om 21:00 bij iedere mail te falen). Buiten
  // productie (er wordt niets verstuurd) is een ontbrekende sleutel een waarschuwing.
  constructor(private readonly verzondenRegister: VerzondenRegister) {
    this.logger.log(omgevingMelding());
    const path = process.env.GOOGLE_CREDENTIALS_PATH;
    try {
      if (!path) {
        throw new Error('GOOGLE_CREDENTIALS_PATH niet gezet');
      }
      if (!fs.existsSync(path)) {
        throw new Error(`Google sleutelbestand ${path} (GOOGLE_CREDENTIALS_PATH) niet gevonden, werkmap ${process.cwd()}`);
      }
      let credentials: any;
      try {
        credentials = JSON.parse(fs.readFileSync(path, { encoding: 'utf8' }));
      } catch (error: any) {
        throw new Error(`Google sleutelbestand ${path} (GOOGLE_CREDENTIALS_PATH) is geen geldige JSON: ${error?.message ?? error}`);
      }
      if (!credentials?.client_email || !credentials?.private_key) {
        throw new Error(`Google sleutelbestand ${path} (GOOGLE_CREDENTIALS_PATH) bevat geen client_email en private_key`);
      }
      this.credentials = credentials;
    } catch (error: any) {
      if (isProductie()) {
        throw error;
      }
      this.logger.warn(`${error?.message ?? error}; geen productie, er wordt geen e-mail verstuurd`);
    }
  }

  /** Gmail API met alleen recht om te versturen, of met een ander recht (zoals gmail.readonly voor de bounces). */
  async getGmailApi(scope = 'https://www.googleapis.com/auth/gmail.send'): Promise<gmail_v1.Gmail> {
    if (!this.credentials) {
      throw new Error('Google credentials not found');
    }

    const authClient = new JWT({
      email: this.credentials.client_email,
      key: this.credentials.private_key,
      scopes: [scope],
      subject: process.env.GOOGLE_ADMIN_EMAIL
    });

    return google.gmail({ version: 'v1', auth: authClient });
  }

  private base64UrlEncode(str: string): string {
    return Buffer.from(str)
      .toString('base64')
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');
  }

  async sendEmail(to: string, subject: string, body: string): Promise<void> {
    if (!isProductie()) {
      this.logger.log(bewaarMail({ from: process.env.GOOGLE_ADMIN_EMAIL, to, subject, html: `<pre>${escapeHtml(body)}</pre>` }));
      return;
    }

    const gmail = await this.getGmailApi();
    const headers = [
      `From: ${process.env.GOOGLE_ADMIN_EMAIL}`,
      `To: ${to}`,
      `Subject: ${subject}`,
      'MIME-Version: 1.0',
      'Content-Type: text/plain; charset=UTF-8'
    ];

    const raw = this.base64UrlEncode(`${headers.join('\n')}\n\n${body}`);

    await gmail.users.messages.send({
      userId: 'me',
      requestBody: { raw }
    });
  }

  async sendHtmlEmail(mail: HtmlMail): Promise<void> {
    if (!isProductie()) {
      this.logger.log(bewaarMail({ ...mail, from: mail.from ?? process.env.GOOGLE_ADMIN_EMAIL }));
      return;
    }

    let teVersturen = mail;
    let verzonden: { threadId?: string | null };
    try {
      verzonden = await this.verstuurHtml(teVersturen);
    } catch (error) {
      // Gmail weigert een adres direct met een 400 (bijvoorbeeld "Invalid To header"). Heeft een lid een ander
      // geldig adres, dan wordt de mail daar naartoe verstuurd.
      const metAlternatief = (mail.leden ?? []).filter((lid) => lid.alternatief && this.bevatAdres(mail, lid.adres));
      if (!this.isAdresFout(error) || metAlternatief.length === 0) {
        throw error;
      }
      teVersturen = this.vervangDoorAlternatief(mail, metAlternatief);
      for (const lid of metAlternatief) {
        this.logger.warn(`Mail "${mail.subject}" aan ${lid.naam} geweigerd door Gmail op ${lid.adres} ` +
          `(${(error as Error).message}), opnieuw verstuurd naar ${lid.alternatief}`);
      }
      verzonden = await this.verstuurHtml(teVersturen);
    }

    // de leden onthouden zodat een bounce (niet afgeleverd) later naar het andere adres verstuurd kan worden
    const leden = (teVersturen.leden ?? []).filter((lid) => this.bevatAdres(teVersturen, lid.adres));
    if (leden.length && verzonden.threadId) {
      this.verzondenRegister.registreer({
        threadId: verzonden.threadId,
        tijd: Date.now(),
        from: teVersturen.from,
        subject: teVersturen.subject,
        html: teVersturen.html,
        leden,
      });
    }
  }

  private async verstuurHtml({ to, subject, html, cc, bcc, from }: HtmlMail): Promise<{ id?: string | null; threadId?: string | null }> {
    const gmail = await this.getGmailApi();
    const headers = [`From: ${from ?? process.env.GOOGLE_ADMIN_EMAIL}`];

    if (to) {
      headers.push(`To: ${to}`);
    }
    if (cc?.length) {
      headers.push(`Cc: ${cc.join(', ')}`);
    }
    if (bcc?.length) {
      headers.push(`Bcc: ${bcc.join(', ')}`);
    }

    headers.push(`Subject: ${subject}`);
    headers.push('MIME-Version: 1.0');
    headers.push('Content-Type: text/html; charset=UTF-8');

    const raw = this.base64UrlEncode(`${headers.join('\n')}\n\n${html}`);

    const response = await gmail.users.messages.send({
      userId: 'me',
      requestBody: { raw }
    });
    return response.data ?? {};
  }

  // een 400 van de Gmail API betekent een ongeldige aanvraag, bij het versturen vrijwel altijd een ongeldig adres
  private isAdresFout(error: unknown): boolean {
    const e = error as { code?: number | string; status?: number; response?: { status?: number } };
    return Number(e?.code) === 400 || e?.status === 400 || e?.response?.status === 400;
  }

  private bevatAdres(mail: HtmlMail, adres: string): boolean {
    const zoek = adres.toLowerCase();
    return [mail.to, ...(mail.cc ?? []), ...(mail.bcc ?? [])].some((a) => a?.toLowerCase() === zoek);
  }

  // vervang in to, cc en bcc het adres van ieder lid door zijn alternatief
  private vervangDoorAlternatief(mail: HtmlMail, leden: LidEmail[]): HtmlMail {
    const vervanging = new Map(leden.map((lid) => [lid.adres.toLowerCase(), lid.alternatief!]));
    const vervang = (adres: string) => vervanging.get(adres.toLowerCase()) ?? adres;
    return {
      ...mail,
      to: mail.to ? vervang(mail.to) : mail.to,
      cc: mail.cc?.map(vervang),
      bcc: mail.bcc?.map(vervang),
      // na het vervangen is er geen ander adres meer om op terug te vallen
      leden: (mail.leden ?? []).map((lid) => vervanging.has(lid.adres.toLowerCase())
        ? { naam: lid.naam, adres: lid.alternatief! }
        : lid),
    };
  }
}
