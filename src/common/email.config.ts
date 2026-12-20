// Afzender van alle e-mail aan leden (beslissing, crew, transacties): de DDWV coördinator
export const ddwvAfzender = (): string => process.env.DDWV_EMAIL || 'ddwv@gezc.org';

// Ontvanger van de foutmails
export const foutmailOntvanger = (): string => process.env.DDWV_ERROR_EMAIL || 'ict@gezc.org';
