import { Logger } from '@nestjs/common';

const logger = new Logger('LidEmail');

// eenvoudige controle: iets@domein.tld, zonder spaties en met één @
const EMAIL_PATROON = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * De e-mail velden van een lid zoals Helios.js ze geeft. GMAIL is de gebruikersnaam van het Google Workspace
 * account (het deel vóór de @), GMAIL_VOORKEUR geeft aan of het lid de mail op dat account wil ontvangen. Een account
 * zonder GOOGLE_LICENTIE is alleen om in te loggen en heeft geen mailbox: daar kan geen mail naartoe.
 */
export interface LidEmailVelden {
  NAAM?: string | null;
  EMAIL?: string | null;
  GMAIL?: string | null;
  GMAIL_VOORKEUR?: boolean | null;
  GOOGLE_LICENTIE?: boolean | null;   // ontbreekt bij een oude Helios.js, dan telt GMAIL gewoon mee
}

/**
 * Het adres waar de mail van een lid naartoe gaat, en het andere adres van het lid als dat geldig is.
 * Het alternatief wordt gebruikt als Gmail het adres weigert of de mail niet afgeleverd kan worden.
 */
export interface LidEmail {
  naam: string;
  adres: string;
  alternatief?: string;
}

export function isGeldigEmail(adres: string | null | undefined): adres is string {
  return !!adres && EMAIL_PATROON.test(adres);
}

/** Het volledige Google Workspace adres van een lid, GMAIL kan de gebruikersnaam of al een volledig adres zijn. */
export function gmailAdres(gmail: string | null | undefined): string | undefined {
  const waarde = gmail?.trim();
  if (!waarde) {
    return undefined;
  }
  return waarde.includes('@') ? waarde : `${waarde}@${process.env.GOOGLE_DOMAIN || 'gezc.org'}`;
}

/**
 * Bepaalt het e-mailadres van een lid op basis van GMAIL_VOORKEUR. Is het voorkeursadres ongeldig of leeg, dan
 * wordt het andere adres gebruikt. Een ongeldig adres wordt als waarschuwing gelogd.
 * Geeft undefined als het lid geen enkel geldig adres heeft.
 */
export function lidEmail(lid: LidEmailVelden): LidEmail | undefined {
  const naam = lid.NAAM || 'onbekend lid';
  const email = lid.EMAIL?.trim() || undefined;
  const gmail = lid.GOOGLE_LICENTIE === false ? undefined : gmailAdres(lid.GMAIL);

  const voorkeurGmail = lid.GMAIL_VOORKEUR === true;
  const voorkeur = { veld: voorkeurGmail ? 'GMAIL' : 'EMAIL', adres: voorkeurGmail ? gmail : email };
  const ander = { veld: voorkeurGmail ? 'EMAIL' : 'GMAIL', adres: voorkeurGmail ? email : gmail };

  const voorkeurGeldig = isGeldigEmail(voorkeur.adres);
  const anderGeldig = isGeldigEmail(ander.adres);

  if (voorkeur.adres && !voorkeurGeldig) {
    logger.warn(`${naam}: ongeldig e-mailadres in ${voorkeur.veld} (${voorkeur.adres})` +
      (anderGeldig ? `, mail gaat naar ${ander.veld} (${ander.adres})` : ''));
  } else if (!voorkeur.adres && voorkeurGmail && anderGeldig) {
    logger.warn(`${naam}: voorkeur voor GMAIL maar GMAIL is leeg of heeft geen licentie, mail gaat naar EMAIL (${ander.adres})`);
  }
  if (ander.adres && !anderGeldig) {
    logger.warn(`${naam}: ongeldig e-mailadres in ${ander.veld} (${ander.adres})`);
  }

  if (voorkeurGeldig) {
    const alternatief = anderGeldig && ander.adres!.toLowerCase() !== voorkeur.adres!.toLowerCase() ? ander.adres : undefined;
    return { naam, adres: voorkeur.adres!, alternatief };
  }
  if (anderGeldig) {
    return { naam, adres: ander.adres! };
  }
  return undefined;
}
