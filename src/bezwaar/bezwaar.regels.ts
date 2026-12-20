// regels voor een bezwaar, gelijk aan de controle op de pagina (templates/bezwaar.html)
export const MIN_WOORDEN = 10;
export const MAX_TEKENS = 250;   // BEZWAAR is VARCHAR(250) in oper_transacties

export const aantalWoorden = (tekst: string) => tekst.trim().split(/\s+/).filter(Boolean).length;
