import { renderTemplate, loadTemplate, nl2br } from './html.util';

// Foutmail aan DDWV_ERROR_EMAIL (standaard ict@gezc.org). De titel wordt door renderTemplate ge-escaped, de inhoud hier (met regeleinden als <br />)
export function buildErrorMail(titel: string, inhoud: string): string {
  return renderTemplate(loadTemplate('error-email.html'), { TITEL: titel, INHOUD: nl2br(inhoud) }, ['INHOUD']);
}
