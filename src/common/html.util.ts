import * as fs from 'node:fs';

// Vervang de speciale tekens voor gebruik in HTML. Ook een niet-string (bv. een getal) wordt als tekst behandeld
export function escapeHtml(value?: unknown): string {
  const tekst = value == null ? '' : String(value);
  return tekst
     .replace(/&/g, '&amp;')
     .replace(/</g, '&lt;')
     .replace(/>/g, '&gt;')
     .replace(/"/g, '&quot;')
     .replace(/'/g, '&#39;');
}

export function nl2br(value?: unknown): string {
  return escapeHtml(value).replace(/\r?\n/g, '<br />');
}

// Leest een HTML template uit TEMPLATE_PATH (standaard ./templates, de map in de repository en in de image) en
// vervangt {base64img} door het GeZC logo
export function loadTemplate(name: string): string {
  const path = process.env.TEMPLATE_PATH || './templates';

  const html = fs.readFileSync(`${path}/${name}`, 'utf8');
  const base64img = fs.readFileSync(`${path}/gezc-logo.png`, {encoding: 'base64'});

  return html.replace(/\{base64img}/g, () => base64img);
}

// Vervangt de {NAAM} placeholders door hun waarde. Iedere waarde wordt ge-escaped (namen en andere gegevens uit Helios
// mogen geen HTML in de mail zetten), behalve de placeholders in `html`: die bevatten al HTML die we zelf maken
// (bv. het bericht aan de crew met <b>, of een al ge-escapete tekst)
export function renderTemplate(template: string, variables: Record<string, unknown>, html: string[] = []): string {
  return Object.entries(variables).reduce((resultaat, [key, value]) => {
    const waarde = html.includes(key) ? String(value ?? '') : escapeHtml(value);
    // een functie als vervanging, zodat een $ in de waarde niet als vervangpatroon gelezen wordt
    return resultaat.replace(new RegExp(`{\\s*${key}\\s*}`, 'g'), () => waarde);
  }, template);
}
