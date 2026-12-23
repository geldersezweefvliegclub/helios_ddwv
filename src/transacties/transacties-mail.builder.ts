import { Injectable } from '@nestjs/common';
import { escapeHtml, loadTemplate, renderTemplate } from '../common/html.util';

// één regel in de mail: één geboekte transactie
export interface TransactieRegel {
  omschrijving: string;
  eenheden: number;
  bedrag: number;   // totaal van de transactie (eenheden × tarief)
}

const STYLE = 'style="border:1px solid #333; padding:6px 8px; text-align:left;"';
// Aantal en Bedrag zo smal mogelijk en niet afgebroken, de omschrijving neemt de rest van de breedte
const STYLE_RECHTS = 'style="border:1px solid #333; padding:6px 8px; text-align:right; width:1%; white-space:nowrap;"';

// Mail aan een lid met de DDWV transacties van een vliegdag als regels in een tabel (zoals facturen in helios2email)
@Injectable()
export class TransactiesMailBuilder {
  // linkBezwaar: de link waarmee het lid bezwaar maakt tegen de kosten, zie bezwaarLink()
  // bezwaarTot: tot wanneer dat kan (het moment van factureren), zie factuurMoment()
  buildLidMail(voornaam: string, datumString: string, regels: TransactieRegel[], linkBezwaar: string, bezwaarTot: string): string {
    const totaal = regels.reduce((som, regel) => som + regel.bedrag, 0);
    // TRANSACTIE_REGELS is HTML die we hier maken (met ge-escapete waarden); {STYLE} in de regels wordt daarna vervangen
    return renderTemplate(loadTemplate('ddwv-transacties.html'), {
      VOORNAAM: voornaam,
      DATUM: datumString,
      TOTAAL: formatBedrag(totaal),
      LINK_BEZWAAR: linkBezwaar,
      BEZWAAR_TOT: bezwaarTot,
      TRANSACTIE_REGELS: this.buildRows(regels),
      STYLE: STYLE,
      STYLE_RECHTS: STYLE_RECHTS,
    }, ['TRANSACTIE_REGELS', 'STYLE', 'STYLE_RECHTS']);
  }

  private buildRows(regels: TransactieRegel[]): string {
    return regels
      .map((regel) => `
        <tr>
          <td {STYLE}>${escapeHtml(regel.omschrijving)}</td>
          <td {STYLE_RECHTS}>${escapeHtml(regel.eenheden)}</td>
          <td {STYLE_RECHTS}>${escapeHtml(formatBedrag(regel.bedrag))}</td>
        </tr>`)
      .join('');
  }
}

// Link voor bezwaar tegen de kosten: BEZWAAR_URL met LID_GUID (het lid) en DATUM (de vliegdag, yyyy-MM-dd) als
// query parameters. Bestaande query parameters van BEZWAAR_URL blijven staan
export function bezwaarLink(lidGuid: string, datum: string): string {
  const url = new URL(bezwaarUrl());
  url.searchParams.set('LID_GUID', lidGuid);
  url.searchParams.set('DATUM', datum);
  return url.toString();
}

// BEZWAAR_URL uit de configuratie; ontbreekt die of is het geen geldige url, dan een fout
export function bezwaarUrl(): string {
  const waarde = process.env.BEZWAAR_URL?.trim();
  if (!waarde) {
    throw new Error('BEZWAAR_URL niet gezet: nodig voor de link in de transactie mail');
  }
  try {
    new URL(waarde);
  } catch {
    throw new Error(`BEZWAAR_URL ${waarde} is geen geldige url`);
  }
  return waarde;
}

// Nederlandse notatie, bv. "€ 12,50"
export function formatBedrag(bedrag: number): string {
  return `€ ${bedrag.toFixed(2).replace('.', ',')}`;
}
