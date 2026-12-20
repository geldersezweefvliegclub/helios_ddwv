import { Injectable } from '@nestjs/common';
import { LidEmail } from '../helios/lid-email';

// hoe lang een verzonden mail bewaard wordt om een bounce te herkennen; Gmail meldt een bounce meestal binnen
// minuten, bij een tijdelijke fout van de ontvangende server kan het een paar dagen duren
const BEWAAR_MS = 3 * 24 * 60 * 60 * 1000;

export interface VerzondenMail {
  threadId: string;
  tijd: number;
  from?: string;
  subject: string;
  html: string;
  leden: LidEmail[];
}

/**
 * Onthoudt (in het geheugen) de mails naar leden van de afgelopen dagen, zodat AfleveringService een bounce
 * kan koppelen aan het lid en de mail opnieuw kan versturen naar het andere adres van het lid.
 */
@Injectable()
export class VerzondenRegister {
  private readonly perThread = new Map<string, VerzondenMail>();

  registreer(mail: VerzondenMail): void {
    this.opruimen();
    this.perThread.set(mail.threadId, mail);
  }

  get(threadId: string): VerzondenMail | undefined {
    return this.perThread.get(threadId);
  }

  /** De meest recente mail aan dit adres die vóór de bounce verstuurd is, als de thread niet overeenkomt. */
  zoekOpAdres(adres: string, voor: number): VerzondenMail | undefined {
    const zoek = adres.toLowerCase();
    let gevonden: VerzondenMail | undefined;
    for (const mail of this.perThread.values()) {
      if (mail.tijd <= voor && mail.leden.some((lid) => lid.adres.toLowerCase() === zoek)) {
        if (!gevonden || mail.tijd > gevonden.tijd) {
          gevonden = mail;
        }
      }
    }
    return gevonden;
  }

  /** Het lid niet nogmaals behandelen als er nog een bounce voor dezelfde mail komt. */
  verwijderLid(mail: VerzondenMail, adres: string): void {
    const zoek = adres.toLowerCase();
    mail.leden = mail.leden.filter((lid) => lid.adres.toLowerCase() !== zoek);
    if (mail.leden.length === 0) {
      this.perThread.delete(mail.threadId);
    }
  }

  get aantal(): number {
    this.opruimen();
    return this.perThread.size;
  }

  private opruimen(): void {
    const grens = Date.now() - BEWAAR_MS;
    for (const [threadId, mail] of this.perThread) {
      if (mail.tijd < grens) {
        this.perThread.delete(threadId);
      }
    }
  }
}
