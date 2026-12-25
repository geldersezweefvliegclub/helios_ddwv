// Test van de DDWV transacties workflow tegen een nep Helios.js api die net zo streng is als de echte:
//  - onbekende query parameters en body velden geven 400 (ValidationPipe met whitelist + forbidNonWhitelisted)
//  - POST Transacties/SaveObject controleert de velden zoals CreateOperTransactieDto: LID_ID en TYPE_ID int, BEDRAG een
//    decimale string, VLIEGDAG een datum string
import { test, before, after, beforeEach } from 'node:test';
import * as assert from 'node:assert/strict';
import { createServer, IncomingMessage, Server, ServerResponse } from 'node:http';
import { AddressInfo } from 'node:net';
import { randomUUID } from 'node:crypto';
import * as path from 'node:path';
import { Logger } from '@nestjs/common';
import { APIService } from '../src/helios/services/api.service';
import { LoginService } from '../src/helios/services/login.service';
import { maakTestSleutel } from './nep-sleutel';
import { RoosterService } from '../src/helios/services/rooster.service';
import { StartlijstService } from '../src/helios/services/startlijst.service';
import { AanwezigLedenService } from '../src/helios/services/aanwezig-leden.service';
import { TypesService } from '../src/helios/services/types.service';
import { TransactiesService } from '../src/helios/services/transacties.service';
import { GoogleService } from '../src/google/google.service';
import { TransactiesWorkflowService } from '../src/transacties/transacties-workflow.service';
import { TransactiesVergelijkService, vergelijkingRapport } from '../src/transacties/transacties-vergelijk.service';
import { LedenService } from '../src/helios/services/leden.service';
import { factuurMoment, momentTekst } from '../src/facturen/factuur-moment';
import { TransactiesMailBuilder } from '../src/transacties/transacties-mail.builder';

Logger.overrideLogger(false);

const FOUT_EMAIL = 'ict@example.org';
const DATUM = '2026-06-17';

const DDWV = 625, LID = 602, VETERAAN = 605, ZUSTERCLUB = 607;
const SLEPEN = 501, LIEREN = 550;
const TERLET = 901, DEELEN = 902;
const LIDMAATSCHAP = 2018, ADMIN = 2019, BASIS = 2020, LIER = 2021, EXTRA_LIER = 2022;

// ---------------------------------------------------------------------------------------------------------------------
// toegestane parameters en velden, overgenomen uit de DTO's van Helios.js
// ---------------------------------------------------------------------------------------------------------------------
const GET_OBJECTS = ['GUID', 'GUIDs', 'VERWIJDERD', 'HASH', 'SORT', 'MAX', 'START', 'VELDEN'];
const DATUM_FILTER = [...GET_OBJECTS, 'DATUM', 'BEGIN_DATUM', 'EIND_DATUM'];
const QUERY: Record<string, string[]> = {
  'GET Rooster/GetObjects': DATUM_FILTER,
  'GET Startlijst/GetObjects': [...DATUM_FILTER, 'LID_GUID', 'VLIEGTUIG_GUID', 'STARTMETHODE_ID', 'SELECTIE', 'OPEN_STARTS', 'DDWV'],
  'GET AanwezigLeden/GetObjects': [...DATUM_FILTER, 'LID_GUID', 'SELECTIE', 'TYPES', 'NIET_VERTROKKEN', 'VLIEGVELD'],
  'GET Types/GetObjects': [...GET_OBJECTS, 'GROEP'],
  'GET Transacties/GetObjects': [...DATUM_FILTER, 'LID_GUID', 'EXT_REF', 'VLIEGDAG'],
  'GET Leden/GetObjects': [...GET_OBJECTS, 'SELECTIE', 'TYPES', 'CLUBLEDEN', 'INSTRUCTEURS', 'LIERISTEN', 'LIO',
    'STARTLEIDERS', 'DDWV_CREW', 'BEHEERDERS', 'BRANDSTOF_PAS'],
};
// CreateOperTransactieDto
const TRANSACTIE_VELDEN = ['ID', 'GUID', 'DATUM', 'VLIEGDAG', 'LID_ID', 'INGEVOERD_ID', 'TYPE_ID', 'DDWV', 'BEDRAG',
  'EENHEDEN', 'SALDO_VOOR', 'SALDO_NA', 'REFERENTIE', 'EXT_REF', 'OMSCHRIJVING', 'BETAALD', 'BETAAL_URL', 'VERWIJDERD',
  'LAATSTE_AANPASSING'];

// ---------------------------------------------------------------------------------------------------------------------
// data van de nep Helios.js
// ---------------------------------------------------------------------------------------------------------------------
interface Rooster { ID: number; GUID: string; DATUM: string; DDWV: boolean; CLUB_BEDRIJF: boolean; MIN_SLEEPSTART: number; MIN_LIERSTART: number }
interface Start { ID: number; DATUM: string; STARTTIJD: string | null; STARTMETHODE_ID: number; VLIEGER_ID: number; INZITTENDE_ID: number | null; VELD_ID: number; VLIEGER_LIDTYPE_ID: number }
interface Aanmelding { ID: number; DATUM: string; LID_ID: number; VELD_ID: number; LIDTYPE_ID: number; VOORAANMELDING: boolean; NAAM: string }
interface Transactie { ID: number; GUID: string; LID_ID: number; TYPE_ID: number; VLIEGDAG: string; DDWV: boolean; EENHEDEN: number; BEDRAG: string; OMSCHRIJVING: string }

const TYPES = [
  { ID: 2010, GROEP: 20, OMSCHRIJVING: 'Afboeken strippen', BEDRAG: -5 },
  { ID: LIDMAATSCHAP, GROEP: 20, OMSCHRIJVING: 'Individueel lidmaatschap', BEDRAG: 7.5 },
  { ID: ADMIN, GROEP: 20, OMSCHRIJVING: 'Administratiekosten', BEDRAG: 1 },
  { ID: BASIS, GROEP: 20, OMSCHRIJVING: 'Basistarief', BEDRAG: 20 },
  { ID: LIER, GROEP: 20, OMSCHRIJVING: 'Eerste en tweede lierstart', BEDRAG: 10 },
  { ID: EXTRA_LIER, GROEP: 20, OMSCHRIJVING: 'Extra lierstart', BEDRAG: 5 },
];

interface Lid { ID: number; GUID?: string; VOORNAAM: string | null; NAAM: string; EMAIL: string | null; GMAIL?: string | null; GMAIL_VOORKEUR?: boolean }
// leden 10 t/m 39 met een e-mailadres
const LEDEN: Lid[] = Array.from({ length: 30 }, (_, i) => ({ ID: 10 + i, VOORNAAM: `Voornaam${10 + i}`, NAAM: `Lid ${10 + i}`, EMAIL: `lid${10 + i}@example.org` }));
LEDEN[0] = { ID: 10, GUID: '11111111-2222-3333-4444-555555555555', VOORNAAM: 'Dirk', NAAM: 'Dirk DDWV', EMAIL: 'dirk@example.org' };
LEDEN[10] = { ID: 20, VOORNAAM: 'Anna', NAAM: 'Anna Aanmelder', EMAIL: 'anna@example.org' };

const nep = {
  leden: [] as Lid[],
  rooster: [] as Rooster[],
  starts: [] as Start[],
  aanmeldingen: [] as Aanmelding[],
  types: [] as typeof TYPES,
  transacties: [] as Transactie[],
  verzoeken: [] as { methode: string; pad: string; query: Record<string, string>; body?: any; status: number }[],
  volgendId: 100,
};

const start = (VLIEGER_ID: number, VLIEGER_LIDTYPE_ID: number, extra: Partial<Start> = {}): Start =>
  ({ ID: nep.volgendId++, DATUM, STARTTIJD: '10:00', STARTMETHODE_ID: SLEPEN, VLIEGER_ID, INZITTENDE_ID: null, VELD_ID: TERLET, VLIEGER_LIDTYPE_ID, ...extra });
const aanmelding = (LID_ID: number, LIDTYPE_ID: number, VOORAANMELDING = true, VELD_ID = TERLET): Aanmelding =>
  ({ ID: nep.volgendId++, DATUM, LID_ID, VELD_ID, LIDTYPE_ID, VOORAANMELDING, NAAM: `Lid ${LID_ID}` });

class Fout extends Error {
  constructor(public status: number, message: string) { super(message); }
}

function controleerQuery(sleutel: string, query: Record<string, string>): void {
  for (const naam of Object.keys(query)) {
    if (!QUERY[sleutel].includes(naam)) throw new Fout(400, `property ${naam} should not exist`);
  }
}

// CreateOperTransactieDto: verplichte velden en hun validators
function controleerTransactie(body: any): void {
  for (const naam of Object.keys(body ?? {})) {
    if (!TRANSACTIE_VELDEN.includes(naam)) throw new Fout(400, `property ${naam} should not exist`);
  }
  if (!Number.isInteger(body.LID_ID)) throw new Fout(400, 'LID_ID must be an integer number');
  if (!Number.isInteger(body.TYPE_ID)) throw new Fout(400, 'TYPE_ID must be an integer number');
  if (typeof body.OMSCHRIJVING !== 'string' || !body.OMSCHRIJVING) throw new Fout(400, 'OMSCHRIJVING should not be empty');
  if (body.BEDRAG !== undefined && (typeof body.BEDRAG !== 'string' || !/^-?\d+(\.\d+)?$/.test(body.BEDRAG))) throw new Fout(400, 'BEDRAG is not a valid decimal number.');
  if (body.VLIEGDAG !== undefined && !/^\d{4}-\d{2}-\d{2}/.test(body.VLIEGDAG)) throw new Fout(400, 'VLIEGDAG must be a valid ISO 8601 date string');
  if (body.EENHEDEN !== undefined && !Number.isInteger(body.EENHEDEN)) throw new Fout(400, 'EENHEDEN must be an integer number');
}

const dataset = <T>(lijst: T[]) => ({ totaal: lijst.length, dataset: lijst, hash: 'x' });
const opDatum = <T extends { DATUM: string }>(lijst: T[], query: Record<string, string>) =>
  lijst.filter((r) => (!(query.DATUM ?? query.BEGIN_DATUM) || r.DATUM >= (query.DATUM ?? query.BEGIN_DATUM)) &&
                      (!(query.DATUM ?? query.EIND_DATUM) || r.DATUM <= (query.DATUM ?? query.EIND_DATUM)));

function api(methode: string, endpoint: string, query: Record<string, string>, body: any): unknown {
  const sleutel = `${methode} ${endpoint}`;
  if (QUERY[sleutel]) controleerQuery(sleutel, query);
  switch (sleutel) {
    case 'GET Rooster/GetObjects':
      return dataset(opDatum(nep.rooster, query));
    case 'GET Startlijst/GetObjects':
      return dataset(opDatum(nep.starts, query));
    case 'GET AanwezigLeden/GetObjects':
      return dataset(opDatum(nep.aanmeldingen, query).filter((a) => query.VLIEGVELD === undefined || a.VELD_ID === Number(query.VLIEGVELD)));
    case 'GET Types/GetObjects':
      return dataset(nep.types.filter((t) => query.GROEP === undefined || t.GROEP === Number(query.GROEP)));
    case 'GET Transacties/GetObjects':
      return dataset(nep.transacties.filter((t) => query.VLIEGDAG === undefined || t.VLIEGDAG === query.VLIEGDAG));
    case 'GET Leden/GetObjects':
      return dataset(nep.leden);
    case 'POST Transacties/SaveObject': {
      controleerTransactie(body);
      const transactie = { ...body, ID: nep.volgendId++, GUID: randomUUID(), BEDRAG: Number(body.BEDRAG) };
      nep.transacties.push(transactie);
      return transactie;
    }
    default:
      throw new Fout(404, `Cannot ${methode} /${endpoint}`);
  }
}

async function behandel(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const url = new URL(req.url!, 'http://x');
  const endpoint = url.pathname.replace(/^\/api\//, '');
  const query = Object.fromEntries(url.searchParams.entries());
  let tekst = '';
  for await (const deel of req) tekst += deel;
  const body = tekst ? JSON.parse(tekst) : undefined;

  if (endpoint === 'Login/Systeem' && sleutel.geldig(tekst)) {
    res.setHeader('Content-Type', 'application/json');
    return void res.end(JSON.stringify({ Authentication: { AccessToken: 'token', ExpiresInMs: 3600000 } }));
  }
  if (req.headers.authorization !== 'Bearer token') {
    res.statusCode = 401;
    return void res.end();
  }

  const verzoek = { methode: req.method!, pad: endpoint, query, body, status: 200 };
  nep.verzoeken.push(verzoek);
  try {
    const antwoord = api(req.method!, endpoint, query, body);
    if (req.method === 'POST') res.statusCode = verzoek.status = 201;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify(antwoord));
  } catch (error: any) {
    res.statusCode = verzoek.status = error instanceof Fout ? error.status : 500;
    res.setHeader('X-Error-Message', error.message);
    res.end();
  }
}

interface Mail { from?: string; to: string; subject: string; html: string; leden?: { naam: string; adres: string; alternatief?: string }[] }
let mails: Mail[] = [];
const nepGoogle = { sendHtmlEmail: async (mail: Mail) => { mails.push(mail); } } as unknown as GoogleService;
const foutmails = () => mails.filter((mail) => mail.to === FOUT_EMAIL);
const ledenmails = () => mails.filter((mail) => mail.to !== FOUT_EMAIL);

const aanroepen = () => nep.verzoeken.map((v) => `${v.methode} ${v.pad}`);
const geboekt = () => nep.verzoeken.filter((v) => v.pad === 'Transacties/SaveObject');
// per lid de geboekte [TYPE_ID, EENHEDEN, BEDRAG]
const perLid = (lidId: number) => geboekt().filter((v) => v.body.LID_ID === lidId).map((v) => [v.body.TYPE_ID, v.body.EENHEDEN, v.body.BEDRAG]);

let server: Server;
let workflow: TransactiesWorkflowService;
let vergelijker: TransactiesVergelijkService;

const sleutel = maakTestSleutel();
after(() => sleutel.opruimen());

before(async () => {
  server = createServer((req, res) => void behandel(req, res));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  process.env.HELIOS_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  process.env.HELIOS_USERNAME = 'koppeling';
  process.env.HELIOS_SLEUTEL_PATH = sleutel.pad;
  process.env.DDWV_ERROR_EMAIL = FOUT_EMAIL;
  process.env.TEMPLATE_PATH = path.join(__dirname, '..', 'templates');
  process.env.BEZWAAR_URL = 'https://helios.example.org/bezwaar?bron=mail';
  delete process.env.DDWV_EMAIL;
});

after(() => new Promise<void>((r) => server.close(() => r())));

function vulRooster(rooster: Partial<Rooster> = {}): void {
  nep.rooster = [
    { ID: 1, GUID: randomUUID(), DATUM: '2026-06-18', DDWV: true, CLUB_BEDRIJF: false, MIN_SLEEPSTART: 3, MIN_LIERSTART: 10 },
    { ID: 2, GUID: randomUUID(), DATUM, DDWV: true, CLUB_BEDRIJF: false, MIN_SLEEPSTART: 3, MIN_LIERSTART: 10, ...rooster },
  ];
}

beforeEach(() => {
  vulRooster();
  nep.starts = [];
  nep.aanmeldingen = [];
  nep.types = [...TYPES];
  nep.transacties = [];
  nep.leden = LEDEN.map((lid) => ({ ...lid }));
  nep.verzoeken = [];
  mails = [];
  const apiService = new APIService(nepGoogle);
  const login = new LoginService(apiService);
  const rooster = new RoosterService(apiService);
  const transacties = new TransactiesService(apiService);
  workflow = new TransactiesWorkflowService(
    login,
    rooster,
    new StartlijstService(apiService),
    new AanwezigLedenService(apiService),
    new TypesService(apiService),
    transacties,
    new LedenService(apiService),
    nepGoogle,
    new TransactiesMailBuilder(),
  );
  vergelijker = new TransactiesVergelijkService(login, rooster, transacties, new LedenService(apiService), workflow);
});

test('DDWV vlieger met 4 lierstarts: lidmaatschap, basis, lierstarts, extra lierstarts en administratie', async () => {
  nep.starts = [1, 2, 3, 4].map(() => start(10, DDWV, { STARTMETHODE_ID: LIEREN }));
  await workflow.run(DATUM);

  assert.deepEqual(perLid(10), [
    [LIDMAATSCHAP, 1, '7.50'],
    [BASIS, 1, '20.00'],
    [LIER, 1, '10.00'],
    [EXTRA_LIER, 2, '10.00'],
    [ADMIN, 1, '1.00'],
  ]);
  const eerste = geboekt()[0];
  assert.deepEqual(eerste.body, { LID_ID: 10, TYPE_ID: LIDMAATSCHAP, DDWV: true, VLIEGDAG: DATUM, EENHEDEN: 1, BEDRAG: '7.50', OMSCHRIJVING: 'Individueel lidmaatschap' });
  assert.ok(geboekt().every((v) => v.status === 201));
  assert.equal(foutmails().length, 0);
});

test('na het boeken: ieder lid één mail van de DDWV coördinator met zijn transacties als regels', async () => {
  nep.starts = [1, 2, 3, 4].map(() => start(10, DDWV, { STARTMETHODE_ID: LIEREN }));
  nep.aanmeldingen = [aanmelding(20, DDWV)];
  await workflow.run(DATUM);

  const verstuurd = ledenmails();
  assert.deepEqual(verstuurd.map((mail) => mail.to), ['dirk@example.org', 'anna@example.org']);
  assert.ok(verstuurd.every((mail) => mail.from === 'ddwv@gezc.org'));
  assert.ok(verstuurd.every((mail) => mail.subject === 'DDWV kosten vliegdag woensdag 17-06-2026'));

  const html = verstuurd[0].html;
  assert.match(html, /Beste Dirk,/);
  assert.equal((html.match(/<td style="border:1px solid #333; padding:6px 8px; text-align:left;">/g) ?? []).length, 5);   // vijf transactieregels
  assert.match(html, /Extra lierstart<\/td>\s*<td [^>]*>2<\/td>\s*<td [^>]*>€ 10,00<\/td>/);
  assert.match(html, /Totaal<\/th>\s*<th [^>]*>€ 48,50<\/th>/);
  assert.doesNotMatch(html, /\{(STYLE|STYLE_RECHTS|TRANSACTIE_REGELS|TOTAAL|VOORNAAM|DATUM)\}/);
  assert.match(html, /href="https:\/\/helios\.example\.org\/bezwaar\?bron=mail&amp;LID_GUID=11111111-2222-3333-4444-555555555555&amp;DATUM=2026-06-17"/);
  assert.doesNotMatch(html, /\{(LINK_BEZWAAR|BEZWAAR_TOT)\}/);
  assert.ok(html.includes(`Je kunt bezwaar maken tot <b>${momentTekst(factuurMoment(new Date()))}</b>.`));
  assert.match(verstuurd[1].html, /Totaal<\/th>\s*<th [^>]*>€ 21,00<\/th>/);
  assert.equal(foutmails().length, 0);
});

test('transactie mail: naar het voorkeursadres (GMAIL_VOORKEUR), het andere adres als alternatief', async () => {
  Object.assign(nep.leden[0], { GMAIL: 'dirk.ddwv', GMAIL_VOORKEUR: true });
  nep.starts = [start(10, DDWV)];
  await workflow.run(DATUM);
  assert.deepEqual(ledenmails().map((mail) => [mail.to, mail.leden]), [
    ['dirk.ddwv@gezc.org', [{ naam: 'Dirk DDWV', adres: 'dirk.ddwv@gezc.org', alternatief: 'dirk@example.org' }]],
  ]);
});

test('transactie mail: DDWV_EMAIL als afzender, naam ge-escaped', async () => {
  process.env.DDWV_EMAIL = 'coordinator@example.org';
  try {
    nep.leden[0].VOORNAAM = '<b>Dirk</b>';
    nep.starts = [start(10, DDWV)];
    await workflow.run(DATUM);
  } finally {
    delete process.env.DDWV_EMAIL;
  }
  assert.equal(ledenmails()[0].from, 'coordinator@example.org');
  assert.match(ledenmails()[0].html, /Beste &lt;b&gt;Dirk&lt;\/b&gt;,/);
});

test('transactie mail: zonder e-mailadres geen mail, onbekend lid of mislukte mail in één foutmail', async () => {
  nep.leden = nep.leden.filter((lid) => lid.ID !== 12);
  nep.leden.find((lid) => lid.ID === 11)!.EMAIL = null;
  nep.starts = [start(10, DDWV), start(11, DDWV), start(12, DDWV), start(13, DDWV)];
  const echt = nepGoogle.sendHtmlEmail;
  (nepGoogle as any).sendHtmlEmail = async (mail: Mail) => {
    if (mail.to === 'lid13@example.org') throw new Error('Invalid To header');
    mails.push(mail);
  };
  try {
    await workflow.run(DATUM);
  } finally {
    (nepGoogle as any).sendHtmlEmail = echt;
  }

  assert.equal(geboekt().length, 12);
  assert.deepEqual(ledenmails().map((mail) => mail.to), ['dirk@example.org']);
  assert.equal(foutmails().length, 1);
  assert.equal(foutmails()[0].subject, 'helios_ddwv: transactie mail niet verstuurd');
  assert.match(foutmails()[0].html, /lid 12: niet gevonden/);
  assert.match(foutmails()[0].html, /Lid 13 &lt;lid13@example.org&gt;: Invalid To header/);
  assert.doesNotMatch(foutmails()[0].html, /Lid 11/);
});

test('clubvlieger en veteraan zonder clubbedrijf: geen lidmaatschap, wel basis en administratie', async () => {
  nep.starts = [start(11, LID), start(12, VETERAAN), start(13, ZUSTERCLUB)];
  await workflow.run(DATUM);

  assert.deepEqual(perLid(11), [[BASIS, 1, '20.00'], [ADMIN, 1, '1.00']]);
  assert.deepEqual(perLid(12), [[BASIS, 1, '20.00'], [ADMIN, 1, '1.00']]);
  assert.deepEqual(perLid(13), [[LIDMAATSCHAP, 1, '7.50'], [BASIS, 1, '20.00'], [ADMIN, 1, '1.00']]);
});

test('clubbedrijf: clubvliegers en aangemelde clubleden betalen niet, DDWV vliegers en aanmelders wel', async () => {
  vulRooster({ CLUB_BEDRIJF: true });
  nep.starts = [start(11, LID), start(10, DDWV)];
  nep.aanmeldingen = [aanmelding(12, LID), aanmelding(20, DDWV)];
  await workflow.run(DATUM);

  assert.deepEqual(new Set(geboekt().map((v) => v.body.LID_ID)), new Set([10, 20]));
});

test('aangemeld maar niet gevlogen: basis en administratie; zonder vooraanmelding of op een ander veld niets', async () => {
  nep.starts = [start(10, DDWV), start(13, LID), start(14, LID)];
  nep.aanmeldingen = [
    aanmelding(10, DDWV),            // gevlogen, al afgehandeld als vlieger
    aanmelding(20, DDWV),
    aanmelding(21, DDWV, false),     // aangemeld bij het invoeren van de starttijd
    aanmelding(22, DDWV, true, DEELEN),
  ];
  await workflow.run(DATUM);

  assert.equal(perLid(10).length, 3);
  assert.deepEqual(perLid(20), [[BASIS, 1, '20.00'], [ADMIN, 1, '1.00']]);
  assert.deepEqual(perLid(21), []);
  assert.deepEqual(perLid(22), []);
});

test('inzittende betaalt niet, tenzij er te weinig betalende vliegers en aanmelders zijn', async () => {
  nep.starts = [start(10, DDWV, { INZITTENDE_ID: 30 })];
  nep.aanmeldingen = [aanmelding(30, DDWV)];

  // 1 vlieger, minimum 3: de vooraf aangemelde inzittende betaalt toch
  await workflow.run(DATUM);
  assert.deepEqual(perLid(30), [[BASIS, 1, '20.00'], [ADMIN, 1, '1.00']]);

  // minimum 1 gehaald: de inzittende betaalt niet
  vulRooster({ MIN_SLEEPSTART: 1 });
  nep.transacties = [];
  nep.verzoeken = [];
  await workflow.run(DATUM);
  assert.deepEqual(perLid(30), []);
  assert.equal(perLid(10).length, 3);
});

test('starts zonder starttijd of op een ander veld tellen niet: niemand te boeken', async () => {
  nep.starts = [start(10, DDWV, { STARTTIJD: null }), start(11, DDWV, { VELD_ID: DEELEN })];
  await workflow.run(DATUM);

  assert.deepEqual(geboekt(), []);
  assert.ok(!aanroepen().includes('GET Types/GetObjects'));
  assert.equal(foutmails().length, 0);
});

test('geen DDWV dag: alleen het rooster, geen foutmail', async () => {
  vulRooster({ DDWV: false });
  nep.starts = [start(10, DDWV)];
  await workflow.run(DATUM);

  assert.deepEqual(aanroepen(), ['GET Rooster/GetObjects']);
  assert.equal(foutmails().length, 0);
});

test('geen rooster: foutmail, niets geboekt', async () => {
  nep.rooster = [];
  await workflow.run(DATUM);

  assert.deepEqual(aanroepen(), ['GET Rooster/GetObjects']);
  assert.equal(foutmails().length, 1);
  assert.equal(foutmails()[0].subject, 'helios_ddwv: geen rooster');
});

test('tweede keer op dezelfde dag: foutmail en niets dubbel geboekt', async () => {
  nep.starts = [start(10, DDWV)];
  await workflow.run(DATUM);
  const aantal = nep.transacties.length;
  assert.equal(aantal, 3);

  mails = [];
  await workflow.run(DATUM);
  assert.equal(nep.transacties.length, aantal);
  assert.equal(ledenmails().length, 0);
  assert.equal(foutmails().length, 1);
  assert.equal(foutmails()[0].to, FOUT_EMAIL);
  assert.equal(foutmails()[0].subject, 'helios_ddwv: transacties al aangemaakt');
});

test('andere transacties van de vliegdag (bv. crew vergoeding) houden het boeken niet tegen', async () => {
  nep.transacties = [{ ID: 1, GUID: randomUUID(), LID_ID: 50, TYPE_ID: 2007, VLIEGDAG: DATUM, DDWV: true, EENHEDEN: 1, BEDRAG: '10.00', OMSCHRIJVING: 'Crew' }];
  nep.starts = [start(10, DDWV)];
  await workflow.run(DATUM);

  assert.equal(perLid(10).length, 3);
  assert.equal(foutmails().length, 0);
});

test('ontbrekend tarief: foutmail voordat er iets geboekt is', async () => {
  nep.types = TYPES.filter((t) => t.ID !== ADMIN);
  nep.starts = [start(10, DDWV)];
  await workflow.run(DATUM);

  assert.deepEqual(geboekt(), []);
  assert.equal(foutmails().length, 1);
  assert.equal(foutmails()[0].subject, 'helios_ddwv: DDWV tarief ontbreekt');
  assert.match(foutmails()[0].html, /2019/);
});

test('zonder BEZWAAR_URL: fout voordat er iets geboekt is', async () => {
  const bewaard = process.env.BEZWAAR_URL;
  delete process.env.BEZWAAR_URL;
  try {
    nep.starts = [start(10, DDWV)];
    await assert.rejects(workflow.run(DATUM), /BEZWAAR_URL niet gezet/);
    process.env.BEZWAAR_URL = 'geen url';
    await assert.rejects(workflow.run(DATUM), /geen geldige url/);
  } finally {
    process.env.BEZWAAR_URL = bewaard;
  }
  assert.deepEqual(aanroepen(), []);
});

test('ongeldige datum: fout, geen aanroep van Helios.js', async () => {
  await assert.rejects(workflow.run('17-06-2026'), /Ongeldige datum/);
  assert.deepEqual(aanroepen(), []);
});

test('andere datum dan vandaag: transacties met die VLIEGDAG', async () => {
  nep.rooster.push({ ID: 3, GUID: randomUUID(), DATUM: '2026-05-04', DDWV: true, CLUB_BEDRIJF: false, MIN_SLEEPSTART: 3, MIN_LIERSTART: 10 });
  nep.starts = [start(10, DDWV, { DATUM: '2026-05-04' })];
  await workflow.run('2026-05-04');

  assert.equal(geboekt().length, 3);
  assert.ok(geboekt().every((v) => v.body.VLIEGDAG === '2026-05-04'));
});

test('vergelijken: boekt niets en meldt per lid en type de verschillen met de database', async () => {
  nep.starts = [start(10, DDWV, { STARTMETHODE_ID: LIEREN })];
  nep.aanmeldingen = [aanmelding(20, DDWV)];
  // database: lid 10 zonder lierstart, lid 20 gelijk, lid 30 alleen in de database
  const t = (LID_ID: number, TYPE_ID: number, BEDRAG: string): Transactie =>
    ({ ID: nep.volgendId++, GUID: randomUUID(), LID_ID, TYPE_ID, VLIEGDAG: DATUM, DDWV: true, EENHEDEN: 1, BEDRAG, OMSCHRIJVING: 'x' });
  nep.transacties = [t(10, LIDMAATSCHAP, '7.50'), t(10, BASIS, '20.00'), t(10, ADMIN, '1.00'),
    t(20, BASIS, '20.00'), t(20, ADMIN, '1.00'), t(30, BASIS, '20.00')];

  const dagen = await vergelijker.vergelijk('2026-06-16', '2026-06-18');

  assert.deepEqual(geboekt(), []);
  assert.deepEqual(dagen.map((d) => d.datum), [DATUM, '2026-06-18']);   // 16 juni geen rooster en geen transacties
  const dag = dagen[0];
  assert.deepEqual(dag.verschillen.map((v) => [v.lidId, v.typeId, v.nieuw?.bedrag ?? null, v.database?.bedrag ?? null]).sort((a, b) => a[0]! - b[0]!), [
    [10, LIER, 10, null],
    [30, BASIS, null, 20],
  ]);
  assert.equal(dag.verschillen.find((v) => v.lidId === 10)?.naam, 'Dirk DDWV');
  assert.equal(dagen[1].verschillen.length, 0);   // DDWV dag zonder vliegers en zonder transacties
  assert.match(vergelijkingRapport(dagen), /Vergeleken dagen: 2, gelijk: 1, met verschillen: 1/);
});
