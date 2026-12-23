const DUTCH_DAYS = ['zondag', 'maandag', 'dinsdag', 'woensdag', 'donderdag', 'vrijdag', 'zaterdag'];

export function toYmd(date: Date): string {
  const year = date.getFullYear();
  const month = `${date.getMonth() + 1}`.padStart(2, '0');
  const day = `${date.getDate()}`.padStart(2, '0');
  return `${year}-${month}-${day}`;
}

// de kalenderdatum (yyyy-MM-dd) van een moment in CRON_TIMEZONE, ook als de container in UTC draait
export function ymdInTijdzone(moment: Date): string {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: process.env.CRON_TIMEZONE || 'Europe/Amsterdam' }).format(moment);
}

// telt kalenderdagen op bij een datum yyyy-MM-dd
export function dagenErbij(datum: string, dagen: number): string {
  const [year, month, day] = datum.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, day + dagen)).toISOString().slice(0, 10);
}

export function tomorrow(base = new Date()): Date {
  const next = new Date(base);
  next.setDate(next.getDate() + 1);
  return next;
}

export function yesterday(base = new Date()): Date {
  const previous = new Date(base);
  previous.setDate(previous.getDate() - 1);
  return previous;
}

export function toDutchDisplay(date: Date): string {
  const dayName = DUTCH_DAYS[date.getDay()];
  const day = `${date.getDate()}`.padStart(2, '0');
  const month = `${date.getMonth() + 1}`.padStart(2, '0');
  const year = date.getFullYear();
  return `${dayName} ${day}-${month}-${year}`;
}

export function ymdToDagMaandJaar(datum: string): string {
  const [year, month, day] = datum.split('-');
  return `${day}-${month}-${year}`;
}
