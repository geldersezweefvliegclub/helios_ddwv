// De cron job boekt de transacties van gisteren: de crew heeft een dag om de gegevens te laten kloppen
import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { Logger } from '@nestjs/common';
import { CronTime } from 'cron';
import { CRON_TRANSACTIES_STANDAARD, TransactiesScheduler } from '../src/transacties/transacties.scheduler';
import { toYmd, yesterday } from '../src/common/date.util';

Logger.overrideLogger(false);

test('yesterday: de dag ervoor, ook over een maand- en jaargrens', () => {
  assert.equal(toYmd(yesterday(new Date(2026, 9, 1, 23, 45))), '2026-09-30');
  assert.equal(toYmd(yesterday(new Date(2027, 0, 1, 0, 5))), '2026-12-31');
  assert.equal(toYmd(yesterday(new Date(2026, 2, 30, 23, 45))), '2026-03-29');   // na de overgang naar zomertijd
});

test('de scheduler boekt de vliegdag van gisteren', async () => {
  const datums: string[] = [];
  const scheduler = new TransactiesScheduler({ run: async (datum: string) => { datums.push(datum); } } as any);
  await scheduler.handleCron();
  assert.deepEqual(datums, [toYmd(yesterday())]);
});

test('standaard cron: iedere dag wordt de dag erna geboekt, het hele jaar, ook in het weekend', () => {
  // alle runs van 2026: de dag die ze boeken (de laatste run, donderdag 31 december, boekt 30 december)
  const cron = new CronTime(CRON_TRANSACTIES_STANDAARD, 'Europe/Amsterdam');
  const geboekt = new Set<string>();
  let moment = cron.getNextDateFrom(new Date(2026, 0, 1));
  while (moment.year === 2026) {
    assert.equal(`${moment.hour}:${moment.minute}`, '23:45');
    geboekt.add(toYmd(yesterday(moment.toJSDate())));
    moment = cron.getNextDateFrom(moment.toJSDate());
  }

  for (let dag = new Date(2026, 0, 1); dag <= new Date(2026, 11, 30); dag.setDate(dag.getDate() + 1)) {
    assert.ok(geboekt.has(toYmd(dag)), `vliegdag ${toYmd(dag)} wordt niet geboekt`);
  }
});
