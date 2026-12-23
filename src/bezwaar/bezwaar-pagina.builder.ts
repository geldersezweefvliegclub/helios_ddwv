import { Injectable } from '@nestjs/common';
import { escapeHtml, loadTemplate, nl2br, renderTemplate } from '../common/html.util';
import { toDutchDisplay } from '../common/date.util';
import { LidRecord } from '../helios/services/leden.service';
import { TransactieRecord } from '../helios/services/transacties.service';
import { formatBedrag } from '../transacties/transacties-mail.builder';
import { isGefactureerd, MAX_TEKENS, MIN_WOORDEN } from './bezwaar.regels';

const STYLE = 'style="border:1px solid #333; padding:6px 8px; text-align:left;"';
const STYLE_RECHTS = 'style="border:1px solid #333; padding:6px 8px; text-align:right; width:1%; white-space:nowrap;"';

const bedragVan = (t: TransactieRecord) => Number(t.BEDRAG ?? 0);
const totaal = (lijst: TransactieRecord[]) => formatBedrag(lijst.reduce((som, t) => som + bedragVan(t), 0));

// HTML van de bezwaar pagina, de berichtpagina's en de mail aan de DDWV coördinator
@Injectable()
export class BezwaarPaginaBuilder {
  datumString(datum: string): string {
    return toDutchDisplay(new Date(`${datum}T12:00:00`));
  }

  // De pagina met de transacties en een vinkje per regel. Een regel die al betwist is staat aangevinkt en kan uitgezet
  // worden; het tekstveld bevat dan het eerdere bezwaar en er is een knop om het bezwaar in te trekken
  buildPagina(lid: LidRecord, datum: string, transacties: TransactieRecord[]): string {
    // een gefactureerde regel is niet aan of uit te vinken: de factuur is verstuurd
    const betwist = transacties.filter((t) => t.BETWIST === true && !isGefactureerd(t));
    const gefactureerd = transacties.some(isGefactureerd);
    const regels = transacties.map((t) => `
            <tr${isGefactureerd(t) ? ' class="gefactureerd"' : ''}>
                <td class="smal midden"><input type="checkbox" name="GUID" value="${escapeHtml(t.GUID)}"${t.BETWIST === true ? ' checked' : ''}${isGefactureerd(t) ? ' disabled' : ''} aria-label="Bezwaar tegen ${escapeHtml(t.OMSCHRIJVING)}" /></td>
                <td>${escapeHtml(t.OMSCHRIJVING)}${t.BETWIST === true ? ' <span class="status">bezwaar ingediend</span>' : ''}${isGefactureerd(t) ? ' <span class="status gefactureerd">gefactureerd</span>' : ''}</td>
                <td class="smal rechts">${escapeHtml(t.EENHEDEN ?? 1)}</td>
                <td class="smal rechts">${escapeHtml(formatBedrag(bedragVan(t)))}</td>
            </tr>`).join('');

    const nietMeer = gefactureerd
      ? ' Regels die al gefactureerd zijn, kun je niet meer betwisten en een bezwaar daartegen kun je niet meer intrekken.'
      : '';
    const intro = (betwist.length > 0
      ? 'Je hebt al bezwaar gemaakt tegen de aangevinkte regels. Je kunt je bezwaar aanpassen (regels aan- of uitvinken, ' +
        'de toelichting wijzigen) en opnieuw indienen, of het bezwaar helemaal intrekken.'
      : 'Klopt een regel volgens jou niet, vink die dan aan en leg in het tekstveld uit waarom. Je bezwaar geldt voor alle ' +
        'regels die je aanvinkt. De DDWV coördinator bekijkt je bezwaar en neemt contact met je op.') + nietMeer;

    return renderTemplate(loadTemplate('bezwaar.html'), {
      VOORNAAM: lid.VOORNAAM || lid.NAAM || 'lid',
      DATUM: this.datumString(datum),
      DATUM_YMD: datum,
      LID_GUID: lid.GUID,
      INTRO: intro,
      TOTAAL: totaal(transacties),
      TRANSACTIE_REGELS: regels,
      INTREKKEN_KNOP: betwist.length > 0
        ? '<button type="submit" name="ACTIE" value="intrekken" id="intrekken" class="secundair">Intrekken bezwaar</button>'
        : '',
      MIN_WOORDEN: MIN_WOORDEN,
      MAX_TEKENS: MAX_TEKENS,
      // als laatste: de tekst van het lid wordt niet meer doorzocht op placeholders
      BEZWAAR: betwist.find((t) => t.BEZWAAR)?.BEZWAAR ?? '',
    }, ['TRANSACTIE_REGELS', 'INTREKKEN_KNOP']);
  }

  buildBericht(titel: string, bericht: string): string {
    return renderTemplate(loadTemplate('bezwaar-bericht.html'), { TITEL: titel, BERICHT: bericht });
  }

  // Mail aan GOOGLE_ADMIN_EMAIL. Bij een bezwaar: de betwiste transacties als regels en het bezwaar, en de regels
  // waarvan het bezwaar is ingetrokken. Bij intrekken: de ingetrokken regels en het ingetrokken bezwaar
  buildMelding(
    lid: LidRecord,
    datum: string,
    soort: 'bezwaar' | 'intrekken',
    betwist: TransactieRecord[],
    ingetrokken: TransactieRecord[],
    bezwaar: string
  ): string {
    const naam = `<b>${escapeHtml(lid.NAAM || lid.VOORNAAM || 'Onbekend lid')}</b> (${escapeHtml(lid.EMAIL || 'geen e-mailadres')})`;
    const dag = escapeHtml(this.datumString(datum));
    const intrekken = soort === 'intrekken';

    const tabel = intrekken ? ingetrokken : betwist;
    let inleiding = intrekken
      ? `${naam} trekt het bezwaar in tegen de volgende kosten van de DDWV vliegdag van ${dag}. De transacties zijn in Helios niet meer betwist.`
      : `${naam} maakt bezwaar tegen de volgende kosten van de DDWV vliegdag van ${dag}. De transacties zijn in Helios gemarkeerd als betwist.`;
    if (!intrekken && ingetrokken.length > 0) {
      inleiding += `<br />Het bezwaar tegen ${ingetrokken.map((t) => escapeHtml(t.OMSCHRIJVING)).join(', ')} is ingetrokken.`;
    }

    const regels = tabel.map((t) => `
        <tr>
          <td {STYLE}>${escapeHtml(t.OMSCHRIJVING)}</td>
          <td {STYLE_RECHTS}>${escapeHtml(t.EENHEDEN ?? 1)}</td>
          <td {STYLE_RECHTS}>${escapeHtml(formatBedrag(bedragVan(t)))}</td>
        </tr>`).join('');

    return renderTemplate(loadTemplate('ddwv-bezwaar-melding.html'), {
      INLEIDING: inleiding,
      TOTAAL_LABEL: intrekken ? 'Totaal ingetrokken' : 'Totaal betwist',
      TOTAAL: totaal(tabel),
      BEZWAAR_KOP: intrekken ? 'Ingetrokken bezwaar' : 'Bezwaar',
      TRANSACTIE_REGELS: regels,
      STYLE: STYLE,
      STYLE_RECHTS: STYLE_RECHTS,
      BEZWAAR: nl2br(bezwaar),   // als laatste, zie buildPagina
    }, ['INLEIDING', 'BEZWAAR', 'TRANSACTIE_REGELS', 'STYLE', 'STYLE_RECHTS']);
  }
}
