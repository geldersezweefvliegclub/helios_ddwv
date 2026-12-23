// regels voor een bezwaar, gelijk aan de controle op de pagina (templates/bezwaar.html)
export const MIN_WOORDEN = 10;
export const MAX_TEKENS = 250;   // BEZWAAR is VARCHAR(250) in oper_transacties

// een gefactureerde transactie (helios-sync heeft het factuurnummer in EXT_REF gezet): de factuur is verstuurd, er kan
// geen bezwaar meer tegen gemaakt of ingetrokken worden
export const isGefactureerd = (transactie: { EXT_REF?: string | null }) => !!transactie.EXT_REF?.trim();

export const aantalWoorden = (tekst: string) => tekst.trim().split(/\s+/).filter(Boolean).length;
