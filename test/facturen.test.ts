// Test van het automatisch factureren van de DDWV transacties, tegen een nep Helios.js api die bij het uploaden dezelfde
// regels toepast als FacturenService.UploadTransactieFactuur en 202 zonder inhoud teruggeeft
import { test, before, after, beforeEach } from 'node:test';
import * as assert from 'node:assert/strict';
import { createServer, Server } from 'node:http';
import { AddressInfo } from 'node:net';
import * as path from 'node:path';
import { Logger } from '@nestjs/common';
import { CronTime } from 'cron';
import { APIService } from '../src/helios/services/api.service';
import { LoginService } from '../src/helios/services/login.service';
import { maakTestSleutel } from './nep-sleutel';
import { LedenService } from '../src/helios/services/leden.service';
import { FacturenService } from '../src/helios/services/facturen.service';
import { TransactieRecord, TransactiesService } from '../src/helios/services/transacties.service';
import { GoogleService } from '../src/google/google.service';
import { FacturenWorkflowService } from '../src/facturen/facturen-workflow.service';
import { CRON_FACTUREN_STANDAARD, factuurMoment, momentTekst } from '../src/facturen/factuur-moment';

Logger.overrideLogger(false);

const MAANDAG = '2027-06-14';
const VRIJDAG = '2027-06-18';
const guid = (id: number) => `00000000-0000-0000-0000-${String(id).padStart(12, '0')}`;
const TOEGESTAAN = ['BEGIN_DATUM', 'SORT', 'MAX', 'START'];

let transacties: TransactieRecord[] = [];
let leden: { ID: number; GUID: string }[] = [];
let uploads: { LID_GUID: string; DATUM: string }[] = [];
let lijsten = 0;
let uploadStatus: (lidGuid: string) => number = () => 202;
let mails: { to: string; subject: string; html: string }[] = [];
let volgendId = 1;
let server: Server;
let workflow: FacturenWorkflowService;

// een transactie van de vliegdag MAANDAG, geboekt op dinsdag 23:45 (zomertijd: 21:45 UTC)
const transactie = (LID_ID: number, extra: Partial<TransactieRecord> = {}): TransactieRecord => ({
  ID: volgendId++, LID_ID, NAAM: `Lid ${LID_ID}`, TYPE_ID: 2020, DDWV: true, VLIEGDAG: MAANDAG, DATUM: '2027-06-15T21:45:00.000Z',
  BEDRAG: 20, EXT_REF: null, BETWIST: false, ...extra,
});

const sleutel = maakTestSleutel();
after(() => sleutel.opruimen());

before(async () => {
  server = createServer(async (req, res) => {
    const url = new URL(req.url!, 'http://x');
    let tekst = '';
    for await (const deel of req) tekst += deel;
    const json = (data: unknown) => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(data)); };
    const q = url.searchParams;
    switch (url.pathname.replace('/api/', '')) {
      case 'Login/Systeem':
        if (!sleutel.geldig(tekst)) { res.statusCode = 401; return void res.end(); }
        return json({ Authentication: { AccessToken: 'token' } });
      case 'Leden/GetObjects':
        return json({ dataset: leden });
      case 'Transacties/GetObjects': {
        lijsten++;
        if ([...q.keys()].some((naam) => !TOEGESTAAN.includes(naam))) { res.statusCode = 400; return void res.end(); }
        const start = Number(q.get('START') ?? 0);
        const alle = transacties.filter((t) => t.DATUM! >= q.get('BEGIN_DATUM')!);
        return json({ totaal: alle.length, dataset: alle.slice(start, start + Number(q.get('MAX') ?? 5000)) });
      }
      case 'Facturen/UploadTransactieFactuur': {
        const body = JSON.parse(tekst);
        uploads.push(body);
        const regels = transacties.filter((t) => guid(t.LID_ID!) === body.LID_GUID && t.VLIEGDAG === body.DATUM &&
          t.BEDRAG != null && t.EXT_REF == null && !t.BETWIST);
        res.statusCode = regels.length === 0 ? 404 : uploadStatus(body.LID_GUID);
        if (res.statusCode === 202) regels.forEach((t) => { t.EXT_REF = `F${uploads.length}`; });   // helios-sync
        return void res.end();
      }
      default:
        res.statusCode = 404;
        res.end();
    }
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  process.env.HELIOS_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  process.env.HELIOS_USERNAME = 'koppeling';
  process.env.HELIOS_SLEUTEL_PATH = sleutel.pad;
  process.env.DDWV_ERROR_EMAIL = 'ict@example.org';
  process.env.TEMPLATE_PATH = path.join(__dirname, '..', 'templates');
  delete process.env.CRON_TIMEZONE;
});

after(() => new Promise<void>((r) => { server.close(() => r()); server.closeAllConnections(); }));

beforeEach(() => {
  delete process.env.FACTUREN_VANAF;
  transacties = [];
  leden = Array.from({ length: 9 }, (_, i) => ({ ID: 10 + i, GUID: guid(10 + i) }));
  uploads = [];
  lijsten = 0;
  uploadStatus = () => 202;
  mails = [];
  const google = { sendHtmlEmail: async (mail: any) => { mails.push(mail); } } as unknown as GoogleService;
  const api = new APIService(google);
  workflow = new FacturenWorkflowService(new LoginService(api), new TransactiesService(api), new LedenService(api), new FacturenService(api), google);
});

test('vliegen op maandag, mail op dinsdag: factuur op vrijdag, niet op donderdag', async () => {
  transacties = [transactie(10), transactie(10, { TYPE_ID: 2019, BEDRAG: 1 }), transactie(11)];
  await workflow.run('2027-06-17', 0);
  assert.equal(uploads.length, 0);
  await workflow.run(VRIJDAG, 0);
  assert.deepEqual(uploads, [{ LID_GUID: guid(10), DATUM: MAANDAG }, { LID_GUID: guid(11), DATUM: MAANDAG }]);   // één per lid
  assert.equal(mails.length, 0);
  await workflow.run('2027-06-19', 0);
  assert.equal(uploads.length, 2, 'niets wordt twee keer gefactureerd');
});

// het lid heeft 3 dagen om bezwaar te maken, ook als dat in het weekend valt
for (const [dag, vliegdag, maildag, dagErvoor, factuurdag] of [
  ['dinsdag: mail woensdag, factuur zaterdag', '2027-06-15', '2027-06-16', '2027-06-18', '2027-06-19'],
  ['woensdag: mail donderdag, factuur zondag', '2027-06-16', '2027-06-17', '2027-06-19', '2027-06-20'],
  ['donderdag: mail vrijdag, factuur maandag', '2027-06-17', '2027-06-18', '2027-06-20', '2027-06-21'],
  ['vrijdag: mail zaterdag, factuur dinsdag', '2027-06-18', '2027-06-19', '2027-06-21', '2027-06-22'],
]) {
  test(`vliegen op ${dag}`, async () => {
    transacties = [transactie(10, { VLIEGDAG: vliegdag, DATUM: `${maildag}T21:45:00.000Z` })];
    await workflow.run(dagErvoor, 0);
    assert.equal(uploads.length, 0);
    await workflow.run(factuurdag, 0);
    assert.deepEqual(uploads, [{ LID_GUID: guid(10), DATUM: vliegdag }]);
  });
}

test('later met de hand geboekt: 3 dagen na de mail, niet na de vliegdag', async () => {
  transacties = [transactie(10, { DATUM: '2027-06-17T10:00:00.000Z' })];
  await workflow.run('2027-06-19', 0);
  assert.equal(uploads.length, 0);
  await workflow.run('2027-06-20', 0);
  assert.equal(uploads.length, 1);
});

test('betwiste regel wordt niet gefactureerd, na het oplossen alsnog automatisch, ook weken later', async () => {
  const betwist = transactie(10, { BETWIST: true });
  const akkoord = transactie(10, { TYPE_ID: 2019 });
  transacties = [betwist, akkoord, transactie(11, { BETWIST: true })];
  await workflow.run(VRIJDAG, 0);
  assert.deepEqual(uploads, [{ LID_GUID: guid(10), DATUM: MAANDAG }]);   // lid 11 heeft alleen een betwiste regel
  assert.ok(akkoord.EXT_REF);
  assert.equal(betwist.EXT_REF, null);

  await workflow.run('2027-07-20', 0);
  assert.equal(uploads.length, 1);
  betwist.BETWIST = false;
  await workflow.run('2027-07-21', 0);
  assert.equal(uploads.length, 2);
  assert.ok(betwist.EXT_REF);
});

test('correctie die de DDWV beheerder later toevoegt gaat met de eerstvolgende run mee', async () => {
  transacties = [transactie(10, { EXT_REF: 'F1' }), transactie(10, { DATUM: '2027-07-20T10:00:00.000Z', BEDRAG: 10 })];
  await workflow.run('2027-07-20', 0);
  assert.equal(uploads.length, 1);
});

test('niet: zonder bedrag, geen DDWV, geen vliegdag, geen DDWV tarief, of voor FACTUREN_VANAF', async () => {
  transacties = [
    transactie(10, { BEDRAG: null }),
    transactie(11, { DDWV: false }),
    transactie(12, { VLIEGDAG: null }),
    transactie(13, { TYPE_ID: 2010 }),
    transactie(14, { VLIEGDAG: '2026-09-30', DATUM: '2027-01-02T10:00:00.000Z' }),
  ];
  await workflow.run(VRIJDAG, 0);
  assert.equal(uploads.length, 0);
  process.env.FACTUREN_VANAF = '2026-09-01';
  await workflow.run(VRIJDAG, 0);
  assert.deepEqual(uploads, [{ LID_GUID: guid(14), DATUM: '2026-09-30' }]);
});

test('meer dan 5000 transacties: alle pagina\'s worden gelezen', async () => {
  transacties = Array.from({ length: 5000 }, () => transactie(10, { EXT_REF: 'F1' }));
  transacties.push(transactie(11));
  await workflow.run(VRIJDAG, 0);
  assert.equal(lijsten, 2);
  assert.deepEqual(uploads.map((u) => u.LID_GUID), [guid(11)]);
});

test('een mislukte factuur stopt de rest niet en gaat de volgende dag opnieuw mee', async () => {
  transacties = [transactie(10), transactie(11)];
  uploadStatus = (lid) => (lid === guid(10) ? 500 : 202);
  await workflow.run(VRIJDAG, 0);
  assert.equal(uploads.length, 2);
  assert.equal(mails.length, 1);
  uploadStatus = () => 202;
  await workflow.run('2027-06-19', 0);
  assert.equal(uploads.length, 3);
  assert.ok(transacties.every((t) => t.EXT_REF));
});

test('3 fouten achter elkaar: stoppen, niet voor ieder lid een foutmail', async () => {
  transacties = [10, 11, 12, 13, 14].map((lid) => transactie(lid));
  uploadStatus = () => 500;
  await workflow.run(VRIJDAG, 0);
  assert.equal(uploads.length, 3);
  assert.equal(mails.length, 3);
});

test('onbekend lid: foutmail, de andere leden worden gefactureerd', async () => {
  transacties = [transactie(10), transactie(99)];
  await workflow.run(VRIJDAG, 0);
  assert.equal(uploads.length, 1);
  assert.equal(mails.length, 1);
  assert.match(mails[0].html, /Lid 99/);
});

test('bezwaar tot: het moment van factureren, 3 dagen na de mail in Nederlandse tijd', () => {
  const tot = (mail: string) => momentTekst(factuurMoment(new Date(mail)));
  delete process.env.CRON_FACTUREN;
  assert.equal(tot('2027-06-15T21:45:00Z'), 'vrijdag 18-06-2027 om 17:00');
  assert.equal(tot('2027-06-16T21:45:00Z'), 'zaterdag 19-06-2027 om 17:00');
  assert.equal(tot('2027-06-16T22:30:00Z'), 'zondag 20-06-2027 om 17:00');      // na middernacht, dus donderdag
  assert.equal(tot('2027-10-29T21:45:00Z'), 'maandag 01-11-2027 om 17:00');     // over het einde van de zomertijd
  process.env.CRON_FACTUREN = '30 9 * * 1-5';
  try {
    assert.equal(tot('2027-06-16T21:45:00Z'), 'maandag 21-06-2027 om 09:30');   // zaterdag draait deze cron niet
  } finally {
    delete process.env.CRON_FACTUREN;
  }
});

test('standaard cron: iedere dag om 17:00 Nederlandse tijd', () => {
  const cron = new CronTime(CRON_FACTUREN_STANDAARD, 'Europe/Amsterdam');
  const eerste = cron.getNextDateFrom(new Date('2027-06-18T10:00:00Z'));
  assert.equal(eerste.toJSDate().toISOString(), '2027-06-18T15:00:00.000Z');
  assert.equal(cron.getNextDateFrom(eerste.toJSDate()).toJSDate().toISOString(), '2027-06-19T15:00:00.000Z');
});
