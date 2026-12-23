import { CronTime } from 'cron';
import { dagenErbij, toDutchDisplay, ymdInTijdzone } from '../common/date.util';

// zoveel dagen na de transactie mail wordt gefactureerd: vliegen op maandag, mail op dinsdag, factuur op vrijdag
export const DAGEN_NA_MAIL = 3;

// iedere dag om 17:00, het hele jaar: een bezwaar kan ook in het weekend of na het seizoen opgelost worden
export const CRON_FACTUREN_STANDAARD = '0 17 * * *';

// Het moment waarop de transacties van een mail gefactureerd worden: de eerste run van CRON_FACTUREN op of na
// DAGEN_NA_MAIL dagen na de mail. Tot dan kan het lid bezwaar maken; het staat in de transactie mail
export function factuurMoment(mailVerstuurd: Date): Date {
  const cron = new CronTime(process.env.CRON_FACTUREN || CRON_FACTUREN_STANDAARD, process.env.CRON_TIMEZONE || 'Europe/Amsterdam');
  const vanaf = dagenErbij(ymdInTijdzone(mailVerstuurd), DAGEN_NA_MAIL);
  let run = cron.getNextDateFrom(mailVerstuurd).toJSDate();
  while (ymdInTijdzone(run) < vanaf) {
    run = cron.getNextDateFrom(run).toJSDate();
  }
  return run;
}

// bv. "zaterdag 19-06-2027 om 17:00", in CRON_TIMEZONE
export function momentTekst(moment: Date): string {
  const tijd = new Intl.DateTimeFormat('nl-NL', {
    timeZone: process.env.CRON_TIMEZONE || 'Europe/Amsterdam', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
  }).format(moment);
  return `${toDutchDisplay(new Date(`${ymdInTijdzone(moment)}T12:00:00`))} om ${tijd}`;
}
