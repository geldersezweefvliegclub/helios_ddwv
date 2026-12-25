// Test van de DDWV beslissing workflow tegen een nep Helios.js api die net zo streng is als de echte:
//  - de query parameters en body velden worden gecontroleerd zoals de ValidationPipe van Helios.js dat doet
//    (whitelist + forbidNonWhitelisted): een onbekende parameter of veld geeft 400
//  - GetObject, PUT SaveObject wijzen een record aan met de GUID (sinds Helios.js commit 7c8be38), een ID of DATUM
//    in plaats van de GUID geeft 400 "GUID ontbreekt"
//  - Daginfo/GetObject?DATUM= zonder daginfo geeft 404
import { test, before, after, beforeEach } from 'node:test';
import * as assert from 'node:assert/strict';
import { createServer, IncomingMessage, Server, ServerResponse } from 'node:http';
import { AddressInfo } from 'node:net';
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';
import { Logger } from '@nestjs/common';
import { APIService } from '../src/helios/services/api.service';
import { LoginService } from '../src/helios/services/login.service';
import { maakTestSleutel } from './nep-sleutel';
import { RoosterService } from '../src/helios/services/rooster.service';
import { AanwezigLedenService } from '../src/helios/services/aanwezig-leden.service';
import { DienstenService } from '../src/helios/services/diensten.service';
import { LedenService } from '../src/helios/services/leden.service';
import { DaginfoService } from '../src/helios/services/daginfo.service';
import { GoogleService } from '../src/google/google.service';
import { DdwvMailBuilder } from '../src/ddwv_beslissing/ddwv-mail.builder';
import { DdwvBeslissingWorkflowService } from '../src/ddwv_beslissing/ddwv-beslissing-workflow.service';
import { renderTemplate } from '../src/common/html.util';

Logger.overrideLogger(false);

const FOUT_EMAIL = 'ict@example.org';
const VANDAAG = new Date(2026, 11, 10, 21, 0, 0);   // workflow draait voor morgen: 2026-12-11
const MORGEN = '2026-12-11';

// ---------------------------------------------------------------------------------------------------------------------
// toegestane parameters en velden, overgenomen uit de DTO's van Helios.js
// ---------------------------------------------------------------------------------------------------------------------
const GET_OBJECTS = ['GUID', 'GUIDs', 'VERWIJDERD', 'HASH', 'SORT', 'MAX', 'START', 'VELDEN'];   // GetObjectsRequest
const DATUM_FILTER = [...GET_OBJECTS, 'DATUM', 'BEGIN_DATUM', 'EIND_DATUM'];                       // GetObjectsDateRequest
const QUERY: Record<string, string[]> = {
  'GET Rooster/GetObjects': DATUM_FILTER,
  'GET Daginfo/GetObjects': DATUM_FILTER,
  'GET Daginfo/GetObject': ['GUID', 'DATUM'],                                   // GetObjectOperDagInfoRequest
  'GET AanwezigLeden/GetObjects': [...DATUM_FILTER, 'LID_GUID', 'SELECTIE', 'TYPES', 'NIET_VERTROKKEN', 'VLIEGVELD'],
  'GET Diensten/GetObjects': [...DATUM_FILTER, 'LID_GUID', 'AANWEZIG', 'AFWEZIG'],
  'GET Leden/GetObjects': [...GET_OBJECTS, 'SELECTIE', 'TYPES', 'CLUBLEDEN', 'INSTRUCTEURS', 'LIERISTEN', 'LIO',
    'STARTLEIDERS', 'DDWV_CREW', 'BEHEERDERS', 'BRANDSTOF_PAS'],
};
// GetObject, DeleteObject en PUT SaveObject lezen alleen @Query('GUID'): andere query parameters worden genegeerd
const ALLEEN_GUID = ['GET Rooster/GetObject', 'GET Leden/GetObject', 'PUT Rooster/SaveObject', 'PUT Daginfo/SaveObject'];

const BODY: Record<string, string[]> = {
  // UpdateOperRoosterDto
  'PUT Rooster/SaveObject': ['ID', 'GUID', 'DATUM', 'DDWV', 'CLUB_BEDRIJF', 'WINTER_WERK', 'MIN_SLEEPSTART',
    'MIN_LIERSTART', 'OPMERKINGEN', 'VERWIJDERD', 'LAATSTE_AANPASSING'],
  // CreateOperDagInfoDto en UpdateOperDagInfoDto
  'POST Daginfo/SaveObject': ['ID', 'GUID', 'DATUM', 'VELD_ID', 'BAAN_ID', 'STARTMETHODE_ID', 'DDWV', 'CLUB_BEDRIJF',
    'INCIDENTEN', 'VLIEGBEDRIJF', 'METEO', 'DIENSTEN', 'VERSLAG', 'ROLLENDMATERIEEL', 'VLIEGENDMATERIEEL', 'VERWIJDERD',
    'LAATSTE_AANPASSING'],
};
BODY['PUT Daginfo/SaveObject'] = BODY['POST Daginfo/SaveObject'];

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// ---------------------------------------------------------------------------------------------------------------------
// data van de nep Helios.js
// ---------------------------------------------------------------------------------------------------------------------
interface Rooster { ID: number; GUID: string; DATUM: string; DDWV: boolean; CLUB_BEDRIJF: boolean; MIN_SLEEPSTART?: number; MIN_LIERSTART?: number; }
interface Daginfo { ID: number; GUID: string; DATUM: string; STARTMETHODE_ID?: number | null; CLUB_BEDRIJF?: boolean; VELD_ID?: number | null; DDWV?: boolean; }
interface Aanmelding { ID: number; GUID: string; DATUM: string; LID_ID: number; VELD_ID: number; NAAM: string; EMAIL: string | null; LIDTYPE_ID: number; }
interface Dienst { ID: number; GUID: string; DATUM: string; LID_ID: number; TYPE_DIENST_ID: number; TYPE_DIENST: string; NAAM: string; }
interface Lid { ID: number; GUID: string; VOORNAAM: string | null; NAAM: string; EMAIL: string | null; LIDTYPE_ID: number; GMAIL?: string | null; GMAIL_VOORKEUR?: boolean; }

const nep = {
  rooster: [] as Rooster[],
  daginfo: [] as Daginfo[],
  aanmeldingen: [] as Aanmelding[],
  diensten: [] as Dienst[],
  leden: [] as Lid[],
  verzoeken: [] as { methode: string; pad: string; query: Record<string, string>; body?: any; status: number }[],
  volgendId: 100,
};

const lid = (ID: number, VOORNAAM: string | null, NAAM: string, EMAIL: string | null, LIDTYPE_ID = 625): Lid =>
  ({ ID, GUID: randomUUID(), VOORNAAM, NAAM, EMAIL, LIDTYPE_ID });
const aanmelding = (l: Lid, VELD_ID = 901): Aanmelding =>
  ({ ID: nep.volgendId++, GUID: randomUUID(), DATUM: MORGEN, LID_ID: l.ID, VELD_ID, NAAM: l.NAAM, EMAIL: l.EMAIL, LIDTYPE_ID: l.LIDTYPE_ID });
const dienst = (l: Lid, TYPE_DIENST_ID: number, TYPE_DIENST: string): Dienst =>
  ({ ID: nep.volgendId++, GUID: randomUUID(), DATUM: MORGEN, LID_ID: l.ID, TYPE_DIENST_ID, TYPE_DIENST, NAAM: l.NAAM });

class Fout extends Error {
  constructor(public status: number, message: string) { super(message); }
}

function controleerQuery(sleutel: string, query: Record<string, string>): void {
  const toegestaan = QUERY[sleutel];
  if (!toegestaan) {
    return;   // ALLEEN_GUID: Helios.js leest alleen GUID
  }
  for (const naam of Object.keys(query)) {
    if (!toegestaan.includes(naam)) {
      throw new Fout(400, `property ${naam} should not exist`);
    }
  }
  if (query.GUID !== undefined && !UUID.test(query.GUID)) {
    throw new Fout(400, 'GUID must be a UUID');
  }
  if (query.DATUM && (query.BEGIN_DATUM || query.EIND_DATUM)) {
    throw new Fout(500, 'Ongeldige combinatie van parameters: DATUM mag niet samen met BEGIN_DATUM of EIND_DATUM worden gebruikt.');
  }
}

function controleerBody(sleutel: string, body: any): void {
  const toegestaan = BODY[sleutel];
  if (!body || Object.keys(body).length === 0) {
    throw new Fout(400, 'Lege data ontvangen in de request body');
  }
  for (const naam of Object.keys(body)) {
    if (!toegestaan.includes(naam)) {
      throw new Fout(400, `property ${naam} should not exist`);
    }
  }
}

// Guid2Id van Helios.js: 400 zonder (geldige) GUID, 404 als de GUID niet bestaat
function zoekGuid<T extends { GUID: string }>(lijst: T[], guid: string | undefined): T {
  if (!guid) throw new Fout(400, 'GUID ontbreekt');
  if (!UUID.test(guid)) throw new Fout(400, `Ongeldige GUID ${guid}`);
  const record = lijst.find((r) => r.GUID === guid);
  if (!record) throw new Fout(404, `Record met GUID ${guid} niet gevonden`);
  return record;
}

function opDatum<T extends { DATUM: string }>(lijst: T[], query: Record<string, string>): T[] {
  const begin = query.DATUM ?? query.BEGIN_DATUM;
  const eind = query.DATUM ?? query.EIND_DATUM;
  return lijst.filter((r) => (!begin || r.DATUM >= begin) && (!eind || r.DATUM <= eind));
}

const dataset = <T>(lijst: T[]) => ({ totaal: lijst.length, dataset: lijst, hash: 'x' });

function api(methode: string, endpoint: string, query: Record<string, string>, body: any): unknown {
  const sleutel = `${methode} ${endpoint}`;
  controleerQuery(sleutel, query);
  switch (sleutel) {
    case 'GET Rooster/GetObjects':
      return dataset(opDatum(nep.rooster, query));
    case 'GET Rooster/GetObject':
      return zoekGuid(nep.rooster, query.GUID);
    case 'PUT Rooster/SaveObject': {
      controleerBody(sleutel, body);
      const rooster = zoekGuid(nep.rooster, query.GUID ?? body.GUID);
      const { ID, GUID, VERWIJDERD, LAATSTE_AANPASSING, ...wijziging } = body;
      return Object.assign(rooster, wijziging);
    }
    case 'GET Daginfo/GetObjects':
      return dataset(opDatum(nep.daginfo, query));
    case 'GET Daginfo/GetObject': {
      const daginfo = query.GUID ? zoekGuid(nep.daginfo, query.GUID) : nep.daginfo.find((d) => d.DATUM === query.DATUM);
      if (!daginfo) throw new Fout(404, `DagInfo record met DATUM ${query.DATUM} niet gevonden`);
      return daginfo;
    }
    case 'POST Daginfo/SaveObject': {
      controleerBody(sleutel, body);
      if (nep.daginfo.some((d) => d.DATUM === body.DATUM)) throw new Fout(409, 'Datum bestaat al');
      const { ID, GUID, VERWIJDERD, LAATSTE_AANPASSING, ...nieuw } = body;
      const daginfo = { ...nieuw, ID: nep.volgendId++, GUID: randomUUID() } as Daginfo;
      nep.daginfo.push(daginfo);
      return daginfo;
    }
    case 'PUT Daginfo/SaveObject': {
      controleerBody(sleutel, body);
      const daginfo = zoekGuid(nep.daginfo, query.GUID ?? body.GUID);
      const { ID, GUID, VERWIJDERD, LAATSTE_AANPASSING, ...wijziging } = body;
      return Object.assign(daginfo, wijziging);
    }
    case 'GET AanwezigLeden/GetObjects':
      return dataset(opDatum(nep.aanmeldingen, query)
        .filter((a) => query.VLIEGVELD === undefined || a.VELD_ID === Number(query.VLIEGVELD)));
    case 'GET Diensten/GetObjects':
      return dataset(opDatum(nep.diensten, query));
    case 'GET Leden/GetObjects':
      return dataset(nep.leden);
    case 'GET Leden/GetObject':
      return zoekGuid(nep.leden, query.GUID);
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

// ---------------------------------------------------------------------------------------------------------------------
// nep GoogleService: bewaart de mails; voor een adres in `mislukt` gooit hij een fout zoals Gmail dat zou doen
// ---------------------------------------------------------------------------------------------------------------------
interface Mail { from?: string; to: string; subject: string; html: string; leden?: { naam: string; adres: string; alternatief?: string }[] }
let mails: Mail[] = [];
let mislukt = new Set<string>();
const nepGoogle = {
  sendHtmlEmail: async (mail: Mail) => {
    if (mislukt.has(mail.to)) {
      throw new Error('Invalid To header');
    }
    mails.push(mail);
  }
} as unknown as GoogleService;

const foutmails = () => mails.filter((m) => m.to === FOUT_EMAIL);
const gewoneMails = () => mails.filter((m) => m.to !== FOUT_EMAIL);
const aanroepen = () => nep.verzoeken.map((v) => `${v.methode} ${v.pad}`);

let server: Server;
let apiService: APIService;
let workflow: DdwvBeslissingWorkflowService;
let login: LoginService;

// standaard situatie: DDWV dag zonder clubbedrijf, drempels 3 en 10, geen daginfo
let piet: Lid, klaas: Lid, jan: Lid, clublid: Lid, sleper: Lid, lierist: Lid;
function vulData(aantalAanmeldingen: number, rooster: Partial<Rooster> = {}): void {
  piet = lid(1, 'Piet', 'Piet Puk', 'piet@example.org');
  klaas = lid(2, null, 'Klaas Vaak', 'klaas@example.org');
  jan = lid(3, 'Jan', 'Jan <b>de</b> Vries & Zn', 'jan@example.org');
  clublid = lid(4, 'Clara', 'Clara Club', 'clara@example.org', 602);
  sleper = lid(10, 'Sander', 'Sander Sleep', 'sander@example.org', 602);
  lierist = lid(11, 'Lies', 'Lies Lier', 'lies@example.org', 602);
  const zonderEmail = lid(12, 'Zeno', 'Zeno Zonder', null, 602);
  nep.leden = [piet, klaas, jan, clublid, sleper, lierist, zonderEmail];

  nep.rooster = [
    { ID: 1, GUID: randomUUID(), DATUM: '2026-12-10', DDWV: true, CLUB_BEDRIJF: false, MIN_SLEEPSTART: 3, MIN_LIERSTART: 10 },
    { ID: 2, GUID: randomUUID(), DATUM: MORGEN, DDWV: true, CLUB_BEDRIJF: false, MIN_SLEEPSTART: 3, MIN_LIERSTART: 10, ...rooster },
  ];
  const vliegers = [piet, klaas, jan, clublid];
  nep.aanmeldingen = Array.from({ length: aantalAanmeldingen }, (_, i) => aanmelding(vliegers[i % vliegers.length]));
  nep.aanmeldingen.push(aanmelding(piet, 902));   // ander vliegveld, telt niet mee
  nep.diensten = [
    dienst(sleper, 1810, 'Sleepvlieger'),
    dienst(lierist, 1802, 'Ochtend lierist'),
    dienst(lierist, 1807, 'Middag lierist'),          // twee diensten: één mail
    dienst(zonderEmail, 1804, 'Ochtend startleider'),
  ];
}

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
});

after(() => new Promise<void>((r) => server.close(() => r())));

beforeEach(() => {
  nep.daginfo = [];
  nep.verzoeken = [];
  mails = [];
  mislukt = new Set();
  apiService = new APIService(nepGoogle);
  login = new LoginService(apiService);
  workflow = new DdwvBeslissingWorkflowService(
    login,
    new RoosterService(apiService),
    new AanwezigLedenService(apiService),
    new DienstenService(apiService),
    new LedenService(apiService),
    new DaginfoService(apiService),
    nepGoogle,
    new DdwvMailBuilder(),
  );
});

// ---------------------------------------------------------------------------------------------------------------------
// de nep Helios.js is net zo streng als de echte
// ---------------------------------------------------------------------------------------------------------------------
test('nep Helios.js weigert de oude aanroepen met DATUM of ID zoals de echte Helios.js', async () => {
  vulData(0);
  await login.login();
  await assert.rejects(apiService.get('Rooster/GetObject', { DATUM: MORGEN }), { status: 400 });
  await assert.rejects(apiService.get('Leden/GetObject', { ID: 1 }), { status: 400 });
  await assert.rejects(apiService.put('Rooster/SaveObject', { ID: 2, DDWV: false }), { status: 400 });
  await assert.rejects(apiService.put('Daginfo/SaveObject', { ID: 2, DDWV: false }), { status: 400 });
  await assert.rejects(apiService.get('Rooster/GetObjects', { ID: 2 }), { status: 400 });
  await assert.rejects(apiService.get('Daginfo/GetObject', { DATUM: MORGEN }), { status: 404 });
  await assert.rejects(apiService.put('Rooster/SaveObject', { GUID: nep.rooster[1].GUID, ONBEKEND: 1 }), { status: 400 });
  assert.equal(foutmails().length, 7);   // iedere mislukte aanroep mailt
  assert.equal(nep.rooster[1].DDWV, true);
});

// ---------------------------------------------------------------------------------------------------------------------
// workflow
// ---------------------------------------------------------------------------------------------------------------------
test('lieren: rooster via GetObjects, daginfo aangemaakt zonder 404 en zonder foutmail', async () => {
  vulData(10);
  await workflow.run(VANDAAG);

  assert.ok(nep.verzoeken.every((v) => v.status < 400), JSON.stringify(nep.verzoeken.filter((v) => v.status >= 400)));
  assert.deepEqual(aanroepen(), [
    'GET Rooster/GetObjects',
    'GET AanwezigLeden/GetObjects',
    'GET Daginfo/GetObjects',
    'POST Daginfo/SaveObject',
    'GET Leden/GetObjects',
    'GET Diensten/GetObjects',
  ]);
  assert.deepEqual(nep.verzoeken[0].query, { DATUM: MORGEN });
  assert.deepEqual(nep.verzoeken[1].query, { BEGIN_DATUM: MORGEN, EIND_DATUM: MORGEN, VLIEGVELD: '901' });
  assert.deepEqual(nep.verzoeken[2].query, { DATUM: MORGEN });
  assert.deepEqual(nep.verzoeken[3].body, { STARTMETHODE_ID: 550, CLUB_BEDRIJF: false, DATUM: MORGEN, VELD_ID: 901, DDWV: true });
  assert.equal(nep.daginfo.length, 1);
  assert.equal(nep.rooster[1].DDWV, true);

  assert.equal(foutmails().length, 0);
  const vliegerMails = gewoneMails().filter((m) => m.subject === 'DDWV Vliegdag vrijdag 11-12-2026');
  assert.equal(vliegerMails.length, 10);
  assert.ok(vliegerMails.every((m) => m.html.includes('voldoende inschrijvingen voor een <b>lierbedrijf</b>')));
});

test('crew: één mail per persoon, voornaam uit Leden/GetObjects, lid zonder e-mail overgeslagen', async () => {
  vulData(10);
  await workflow.run(VANDAAG);

  const crewMails = gewoneMails().filter((m) => m.subject.startsWith('Je dienst voor'));
  assert.deepEqual(crewMails.map((m) => m.to).sort(), ['lies@example.org', 'sander@example.org']);
  const lies = crewMails.find((m) => m.to === 'lies@example.org')!;
  assert.match(lies.html, /Beste Lies,/);
  assert.match(lies.html, /<b>lierbedrijf<\/b>/);   // het bericht blijft HTML
  assert.equal(foutmails().length, 0);
});

test('slepen met bestaande daginfo: PUT Daginfo/SaveObject met de GUID', async () => {
  vulData(4);
  const guid = randomUUID();
  nep.daginfo = [{ ID: 7, GUID: guid, DATUM: MORGEN, STARTMETHODE_ID: 550, CLUB_BEDRIJF: true, VELD_ID: null, DDWV: false }];
  await workflow.run(VANDAAG);

  const put = nep.verzoeken.find((v) => v.methode === 'PUT')!;
  assert.equal(put.pad, 'Daginfo/SaveObject');
  assert.equal(put.status, 200);
  assert.deepEqual(put.body, { GUID: guid, STARTMETHODE_ID: 501, CLUB_BEDRIJF: false, VELD_ID: 901, DDWV: true });
  assert.ok(!nep.verzoeken.some((v) => v.methode === 'POST'));
  assert.deepEqual(nep.daginfo[0], { ID: 7, GUID: guid, DATUM: MORGEN, STARTMETHODE_ID: 501, CLUB_BEDRIJF: false, VELD_ID: 901, DDWV: true });
  assert.equal(foutmails().length, 0);
});

test('annuleren: PUT Rooster/SaveObject met de GUID, daginfo alleen bijgewerkt als die bestaat', async () => {
  vulData(2);
  await workflow.run(VANDAAG);

  const put = nep.verzoeken.filter((v) => v.methode === 'PUT');
  assert.equal(put.length, 1);
  assert.equal(put[0].pad, 'Rooster/SaveObject');
  assert.deepEqual(put[0].body, { GUID: nep.rooster[1].GUID, DDWV: false });
  assert.equal(put[0].status, 200);
  assert.equal(nep.rooster[1].DDWV, false);
  assert.equal(nep.rooster[0].DDWV, true);   // alleen het rooster van morgen
  assert.equal(nep.daginfo.length, 0);       // geen daginfo aangemaakt
  assert.equal(foutmails().length, 0);
  assert.equal(gewoneMails().filter((m) => m.subject.startsWith('DDWV Vliegdag')).length, 2);

  // nog een keer voor dezelfde datum: geen DDWV dag meer, direct stoppen
  nep.verzoeken = [];
  mails = [];
  await workflow.run(VANDAAG);
  assert.deepEqual(aanroepen(), ['GET Rooster/GetObjects']);
  assert.equal(mails.length, 0);
});

test('annuleren met bestaande daginfo: ook daar DDWV uit, met de GUID', async () => {
  vulData(0);
  const guid = randomUUID();
  nep.daginfo = [{ ID: 8, GUID: guid, DATUM: MORGEN, DDWV: true }];
  await workflow.run(VANDAAG);

  const put = nep.verzoeken.filter((v) => v.methode === 'PUT');
  assert.deepEqual(put.map((v) => [v.pad, v.body, v.status]), [
    ['Rooster/SaveObject', { GUID: nep.rooster[1].GUID, DDWV: false }, 200],
    ['Daginfo/SaveObject', { GUID: guid, DDWV: false }, 200],
  ]);
  assert.equal(nep.daginfo[0].DDWV, false);
});

test('clubdag: alleen DDWV vliegers (LIDTYPE_ID 625) krijgen mail, geen crew mail', async () => {
  vulData(4, { CLUB_BEDRIJF: true });
  await workflow.run(VANDAAG);

  const ontvangers = gewoneMails().map((m) => m.to).sort();
  assert.deepEqual(ontvangers, ['jan@example.org', 'klaas@example.org', 'piet@example.org']);   // niet clara (602)
  assert.ok(gewoneMails().every((m) => m.html.includes('gecombineerde dag')));
  assert.ok(!aanroepen().includes('GET Diensten/GetObjects'));
  assert.deepEqual(nep.verzoeken.find((v) => v.methode === 'POST')!.body,
    { STARTMETHODE_ID: 550, CLUB_BEDRIJF: true, DATUM: MORGEN, VELD_ID: 901, DDWV: true });
  assert.equal(foutmails().length, 0);
});

test('voorkeursadres: GMAIL_VOORKEUR uit de ledenlijst, ander adres als alternatief, afzender DDWV coördinator', async () => {
  vulData(10);
  Object.assign(piet, { GMAIL: 'piet.puk', GMAIL_VOORKEUR: true });
  Object.assign(lierist, { GMAIL: 'lies.lier', GMAIL_VOORKEUR: false });
  await workflow.run(VANDAAG);

  const vlieger = gewoneMails().find((m) => m.subject.startsWith('DDWV Vliegdag') && m.to === 'piet.puk@gezc.org')!;
  assert.ok(vlieger, 'vlieger mail naar het GMAIL adres');
  assert.deepEqual(vlieger.leden, [{ naam: 'Piet Puk', adres: 'piet.puk@gezc.org', alternatief: 'piet@example.org' }]);
  assert.ok(!gewoneMails().some((m) => m.to === 'piet@example.org'));

  const crew = gewoneMails().find((m) => m.to === 'lies@example.org')!;
  assert.deepEqual(crew.leden, [{ naam: 'Lies Lier', adres: 'lies@example.org', alternatief: 'lies.lier@gezc.org' }]);
  assert.ok(gewoneMails().every((m) => m.from === 'ddwv@gezc.org'));
});

test('voorkeursadres: vlieger niet in de ledenlijst, dan EMAIL van de aanmelding', async () => {
  vulData(3);
  nep.leden = nep.leden.filter((l) => l.ID !== klaas.ID);
  await workflow.run(VANDAAG);
  assert.ok(gewoneMails().some((m) => m.to === 'klaas@example.org' && m.subject.startsWith('DDWV Vliegdag')));
});

test('aanhef: naam uit AanwezigLeden, ge-escaped', async () => {
  vulData(3);
  await workflow.run(VANDAAG);

  const piet = gewoneMails().find((m) => m.to === 'piet@example.org' && m.subject.startsWith('DDWV'))!;
  assert.match(piet.html, /Beste Piet Puk,/);
  const jan = gewoneMails().find((m) => m.to === 'jan@example.org' && m.subject.startsWith('DDWV'))!;
  assert.match(jan.html, /Beste Jan &lt;b&gt;de&lt;\/b&gt; Vries &amp; Zn,/);
  assert.ok(!jan.html.includes('<b>de</b>'));
});

test('mislukte e-mail: doorgaan met de volgende ontvangers, aan het eind één foutmail', async () => {
  vulData(10);
  mislukt = new Set(['klaas@example.org', 'sander@example.org']);
  await workflow.run(VANDAAG);

  // alle andere vliegers en crew hebben hun mail
  const vliegers = gewoneMails().filter((m) => m.subject.startsWith('DDWV Vliegdag'));
  assert.equal(vliegers.length, 10 - 3);   // klaas heeft 3 van de 10 aanmeldingen
  assert.ok(gewoneMails().some((m) => m.to === 'lies@example.org'));

  assert.equal(foutmails().length, 1);
  const fout = foutmails()[0];
  assert.equal(fout.subject, 'helios_ddwv: e-mail niet verstuurd');
  assert.match(fout.html, /klaas@example\.org/);
  assert.match(fout.html, /sander@example\.org/);
  assert.match(fout.html, /Invalid To header/);
  assert.ok(!fout.html.includes('piet@example.org'));
});

test('geen DDWV dag: workflow stopt na het rooster', async () => {
  vulData(10, { DDWV: false });
  await workflow.run(VANDAAG);
  assert.deepEqual(aanroepen(), ['GET Rooster/GetObjects']);
  assert.equal(mails.length, 0);
});

test('geen rooster voor morgen: foutmail, niets gewijzigd', async () => {
  vulData(10);
  nep.rooster = nep.rooster.filter((r) => r.DATUM !== MORGEN);
  await workflow.run(VANDAAG);
  assert.deepEqual(aanroepen(), ['GET Rooster/GetObjects']);
  assert.equal(gewoneMails().length, 0);
  assert.equal(foutmails().length, 1);
  assert.equal(foutmails()[0].subject, 'helios_ddwv: geen rooster');
});

test('renderTemplate escapet waarden, behalve de opgegeven HTML placeholders, en laat $ ongemoeid', () => {
  const html = renderTemplate('<p>{NAAM} {BERICHT} {BEDRAG}</p>',
    { NAAM: '<i>x</i>', BERICHT: '<b>y</b>', BEDRAG: "$& 5 'a'" }, ['BERICHT']);
  assert.equal(html, '<p>&lt;i&gt;x&lt;/i&gt; <b>y</b> $&amp; 5 &#39;a&#39;</p>');
});
