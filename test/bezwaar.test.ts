// Test van /bezwaar: de pagina met de transacties van een lid op een vliegdag, en het indienen van een bezwaar, via de
// HTTP listener van HealthServer, tegen een nep Helios.js die net zo streng is als de echte:
//  - onbekende query parameters en body velden geven 400 (ValidationPipe met whitelist + forbidNonWhitelisted)
//  - PUT Transacties/SaveObject wijst de transactie aan met de GUID, velden zoals UpdateOperTransactieDto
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
import { LedenService } from '../src/helios/services/leden.service';
import { TransactiesService } from '../src/helios/services/transacties.service';
import { GoogleService } from '../src/google/google.service';
import { HttpRouter } from '../src/http/http.router';
import { HealthServer } from '../src/mqtt/health.server';
import { HeartbeatService } from '../src/mqtt/heartbeat.service';
import { BezwaarService } from '../src/bezwaar/bezwaar.service';
import { BezwaarPaginaBuilder } from '../src/bezwaar/bezwaar-pagina.builder';
import { BezwaarController } from '../src/bezwaar/bezwaar.controller';

Logger.overrideLogger(false);

const FOUT_EMAIL = 'ict@example.org';
const ADMIN_EMAIL = 'helios@example.org';
const DATUM = '2026-06-17';

const GET_OBJECTS = ['GUID', 'GUIDs', 'VERWIJDERD', 'HASH', 'SORT', 'MAX', 'START', 'VELDEN'];
const QUERY: Record<string, string[]> = {
  'GET Leden/GetObjects': [...GET_OBJECTS, 'SELECTIE', 'TYPES', 'CLUBLEDEN', 'INSTRUCTEURS', 'LIERISTEN', 'LIO',
    'STARTLEIDERS', 'DDWV_CREW', 'BEHEERDERS', 'BRANDSTOF_PAS'],
  'GET Transacties/GetObjects': [...GET_OBJECTS, 'DATUM', 'BEGIN_DATUM', 'EIND_DATUM', 'LID_GUID', 'EXT_REF', 'VLIEGDAG'],
};
// UpdateOperTransactieDto
const UPDATE_VELDEN = ['ID', 'GUID', 'DATUM', 'VLIEGDAG', 'LID_ID', 'INGEVOERD_ID', 'TYPE_ID', 'DDWV', 'BEDRAG',
  'EENHEDEN', 'SALDO_VOOR', 'SALDO_NA', 'REFERENTIE', 'EXT_REF', 'OMSCHRIJVING', 'BETWIST', 'BEZWAAR', 'BETAALD',
  'BETAAL_URL', 'VERWIJDERD', 'LAATSTE_AANPASSING'];

interface Lid { ID: number; GUID: string; VOORNAAM: string | null; NAAM: string; EMAIL: string | null }
interface Transactie { ID: number; GUID: string; LID_ID: number; VLIEGDAG: string; EENHEDEN: number; BEDRAG: number; OMSCHRIJVING: string; BETWIST: boolean; BEZWAAR: string | null; EXT_REF?: string | null }

const DIRK: Lid = { ID: 10, GUID: randomUUID(), VOORNAAM: 'Dirk', NAAM: 'Dirk <b>DDWV</b>', EMAIL: 'dirk@example.org' };
const ANNA: Lid = { ID: 20, GUID: randomUUID(), VOORNAAM: 'Anna', NAAM: 'Anna Aanmelder', EMAIL: 'anna@example.org' };

const nep = {
  transacties: [] as Transactie[],
  verzoeken: [] as { methode: string; pad: string; query: Record<string, string>; body?: any; status: number }[],
};
const transactie = (lid: Lid, OMSCHRIJVING: string, BEDRAG: number, extra: Partial<Transactie> = {}): Transactie =>
  ({ ID: nep.transacties.length + 1, GUID: randomUUID(), LID_ID: lid.ID, VLIEGDAG: DATUM, EENHEDEN: 1, BEDRAG, OMSCHRIJVING, BETWIST: false, BEZWAAR: null, ...extra });

class Fout extends Error {
  constructor(public status: number, message: string) { super(message); }
}

function api(methode: string, endpoint: string, query: Record<string, string>, body: any): unknown {
  const sleutel = `${methode} ${endpoint}`;
  for (const naam of Object.keys(query)) {
    if (QUERY[sleutel] && !QUERY[sleutel].includes(naam)) throw new Fout(400, `property ${naam} should not exist`);
  }
  switch (sleutel) {
    case 'GET Leden/GetObjects':
      return { totaal: 2, dataset: [DIRK, ANNA], hash: 'x' };
    case 'GET Transacties/GetObjects': {
      const lid = [DIRK, ANNA].find((l) => l.GUID === query.LID_GUID);
      if (query.LID_GUID && !lid) throw new Fout(404, 'Lid niet gevonden');
      const lijst = nep.transacties.filter((t) => (!lid || t.LID_ID === lid.ID) && (!query.VLIEGDAG || t.VLIEGDAG === query.VLIEGDAG));
      return { totaal: lijst.length, dataset: lijst, hash: 'x' };
    }
    case 'PUT Transacties/SaveObject': {
      for (const naam of Object.keys(body ?? {})) {
        if (!UPDATE_VELDEN.includes(naam)) throw new Fout(400, `property ${naam} should not exist`);
      }
      if (typeof body.BEZWAAR === 'string' && body.BEZWAAR.length > 250) throw new Fout(400, 'BEZWAAR must be shorter than or equal to 250 characters');
      const t = nep.transacties.find((x) => x.GUID === (query.GUID ?? body.GUID));
      if (!t) throw new Fout(404, 'Transactie niet gevonden');
      const { GUID, ID, ...wijziging } = body;
      return Object.assign(t, wijziging);
    }
    default:
      throw new Fout(404, `Cannot ${methode} /${endpoint}`);
  }
}

async function helios(req: IncomingMessage, res: ServerResponse): Promise<void> {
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
  const verzoek = { methode: req.method!, pad: endpoint, query, body, status: 200 };
  nep.verzoeken.push(verzoek);
  try {
    const antwoord = api(req.method!, endpoint, query, body);
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify(antwoord));
  } catch (error: any) {
    res.statusCode = verzoek.status = error instanceof Fout ? error.status : 500;
    res.setHeader('X-Error-Message', error.message);
    res.end();
  }
}

interface Mail { from?: string; to: string; subject: string; html: string }
let mails: Mail[] = [];
let mailMislukt = false;
const nepGoogle = {
  sendHtmlEmail: async (mail: Mail) => {
    if (mailMislukt && mail.to !== FOUT_EMAIL) throw new Error('Gmail onbereikbaar');
    mails.push(mail);
  },
} as unknown as GoogleService;

let heliosServer: Server;
let ddwvServer: Server;
let basis: string;
const updates = () => nep.verzoeken.filter((v) => v.methode === 'PUT');

const sleutel = maakTestSleutel();
after(() => sleutel.opruimen());

before(async () => {
  heliosServer = createServer((req, res) => void helios(req, res));
  await new Promise<void>((r) => heliosServer.listen(0, '127.0.0.1', r));
  process.env.HELIOS_URL = `http://127.0.0.1:${(heliosServer.address() as AddressInfo).port}/api`;
  process.env.HELIOS_USERNAME = 'koppeling';
  process.env.HELIOS_SLEUTEL_PATH = sleutel.pad;
  process.env.DDWV_ERROR_EMAIL = FOUT_EMAIL;
  process.env.GOOGLE_ADMIN_EMAIL = ADMIN_EMAIL;
  process.env.TEMPLATE_PATH = path.join(__dirname, '..', 'templates');
  process.env.BEZWAAR_URL = 'https://helios.example.org/ddwv/bezwaar/';   // het pad wordt de route

  // de HTTP afhandeling van HealthServer (GET /Health en de routes) op een vrije poort
  const apiService = new APIService(nepGoogle);
  const router = new HttpRouter();
  const builder = new BezwaarPaginaBuilder();
  const service = new BezwaarService(new LoginService(apiService), new LedenService(apiService), new TransactiesService(apiService), nepGoogle, builder);
  new BezwaarController(router, service, builder).onModuleInit();
  const heartbeat = { health: () => ({ STATUS_GOED: true }) } as unknown as HeartbeatService;
  const healthServer = new HealthServer(heartbeat, router);
  ddwvServer = createServer((req, res) => void (healthServer as any).behandel(req, res));
  await new Promise<void>((r) => ddwvServer.listen(0, '127.0.0.1', r));
  basis = `http://127.0.0.1:${(ddwvServer.address() as AddressInfo).port}`;
});

after(async () => {
  await new Promise<void>((r) => ddwvServer.close(() => r()));
  await new Promise<void>((r) => heliosServer.close(() => r()));
});

beforeEach(() => {
  nep.transacties = [
    transactie(DIRK, 'Basistarief', 20),
    transactie(DIRK, 'Eerste en tweede lierstart', 10),
    transactie(DIRK, 'Extra lierstart', 10, { EENHEDEN: 2 }),
    transactie(DIRK, 'Basistarief', 20, { VLIEGDAG: '2026-06-18' }),   // andere vliegdag
    transactie(ANNA, 'Basistarief', 20),                               // ander lid
  ];
  nep.verzoeken = [];
  mails = [];
  mailMislukt = false;
});

const pagina = (query: string) => fetch(`${basis}/ddwv/bezwaar${query}`);
const indienen = (velden: [string, string][]) => fetch(`${basis}/ddwv/bezwaar?LID_GUID=x`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams(velden).toString(),
});
const BEZWAAR = 'Ik heb deze dag maar één lierstart gemaakt en niet drie, de tweede start was van een ander lid met dezelfde naam.';

test('GET /bezwaar: de transacties van het lid op de vliegdag, met een vinkje per regel', async () => {
  const res = await pagina(`?LID_GUID=${DIRK.GUID}&DATUM=${DATUM}`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type')!, /text\/html/);
  const html = await res.text();

  assert.match(html, /Beste Dirk,/);
  assert.match(html, /woensdag 17-06-2026/);
  assert.equal((html.match(/name="GUID"/g) ?? []).length, 3);
  for (const t of nep.transacties.slice(0, 3)) assert.ok(html.includes(`value="${t.GUID}"`));
  assert.ok(!html.includes(nep.transacties[3].GUID) && !html.includes(nep.transacties[4].GUID));
  assert.match(html, /Extra lierstart<\/td>\s*<td class="smal rechts">2<\/td>\s*<td class="smal rechts">€ 10,00<\/td>/);
  assert.match(html, /Totaal<\/th>\s*<th class="smal rechts">€ 40,00<\/th>/);
  assert.match(html, /<button type="submit" name="ACTIE" value="indienen" id="indienen" disabled>Indienen<\/button>/);
  assert.doesNotMatch(html, /Intrekken bezwaar/);   // nog geen bezwaar
  assert.doesNotMatch(html, / checked/);
  assert.match(html, /var MIN_WOORDEN = 10;/);
  assert.match(html, /maxlength="250"/);
  assert.doesNotMatch(html, /\{(VOORNAAM|DATUM|DATUM_YMD|LID_GUID|INTRO|TOTAAL|TRANSACTIE_REGELS|BEZWAAR|INTREKKEN_KNOP|MIN_WOORDEN|MAX_TEKENS|base64img)\}/);

  assert.deepEqual(nep.verzoeken.find((v) => v.pad === 'Transacties/GetObjects')!.query, { LID_GUID: DIRK.GUID, VLIEGDAG: DATUM });
});

test('GET /bezwaar: eerder bezwaar: regels aangevinkt (uit te zetten), bezwaar in het tekstveld, knop intrekken', async () => {
  nep.transacties[1].BETWIST = true;
  nep.transacties[1].BEZWAAR = 'Eerder <b>bezwaar</b> {MAX_TEKENS}';
  const html = await (await pagina(`?LID_GUID=${DIRK.GUID}&DATUM=${DATUM}`)).text();

  assert.equal((html.match(/name="GUID"/g) ?? []).length, 3);   // alle regels aan- en uit te vinken
  assert.ok(html.includes(`value="${nep.transacties[1].GUID}" checked`));
  assert.equal((html.match(/ checked/g) ?? []).length, 1);
  assert.doesNotMatch(html, /disabled title/);
  assert.match(html, /bezwaar ingediend/);
  assert.match(html, />Eerder &lt;b&gt;bezwaar&lt;\/b&gt; \{MAX_TEKENS\}<\/textarea>/);   // ge-escaped, geen placeholder
  assert.match(html, /<button type="submit" name="ACTIE" value="intrekken" id="intrekken" class="secundair">Intrekken bezwaar<\/button>/);
});

test('GET /bezwaar: zonder, met ongeldige of onbekende LID_GUID of DATUM een foutpagina, zonder foutmail', async () => {
  assert.equal((await pagina('')).status, 400);
  assert.equal((await pagina(`?LID_GUID=${DIRK.GUID}`)).status, 400);
  assert.equal((await pagina(`?DATUM=${DATUM}`)).status, 400);
  assert.equal((await pagina(`?LID_GUID=geen-guid&DATUM=${DATUM}`)).status, 400);
  assert.equal((await pagina(`?LID_GUID=${DIRK.GUID}&DATUM=17-06-2026`)).status, 400);
  const onbekend = await pagina(`?LID_GUID=${randomUUID()}&DATUM=${DATUM}`);
  assert.equal(onbekend.status, 404);
  assert.match(await onbekend.text(), /hoort niet bij een lid/);
  const geenKosten = await pagina(`?LID_GUID=${DIRK.GUID}&DATUM=2026-06-19`);
  assert.equal(geenKosten.status, 404);
  assert.match(await geenKosten.text(), /geen kosten/);
  assert.equal(mails.length, 0);
});

test('POST /bezwaar: gekozen regels betwist met hetzelfde bezwaar, mail naar GOOGLE_ADMIN_EMAIL', async () => {
  const [basis, lier] = nep.transacties;
  const res = await indienen([['LID_GUID', DIRK.GUID], ['DATUM', DATUM], ['GUID', basis.GUID], ['GUID', lier.GUID], ['BEZWAAR', `  ${BEZWAAR}  `]]);
  assert.equal(res.status, 200);
  assert.match(await res.text(), /Bezwaar ingediend[\s\S]*2 regels/);

  assert.deepEqual(updates().map((v) => v.body), [
    { GUID: basis.GUID, BETWIST: true, BEZWAAR },
    { GUID: lier.GUID, BETWIST: true, BEZWAAR },
  ]);
  assert.ok(updates().every((v) => v.status === 200));
  assert.equal(nep.transacties[2].BETWIST, false);

  assert.equal(mails.length, 1);
  const mail = mails[0];
  assert.equal(mail.to, ADMIN_EMAIL);
  assert.equal(mail.subject, 'DDWV bezwaar Dirk <b>DDWV</b> woensdag 17-06-2026');
  assert.match(mail.html, /<b>Dirk &lt;b&gt;DDWV&lt;\/b&gt;<\/b> \(dirk@example\.org\)/);
  assert.ok(mail.html.includes('Ik heb deze dag maar één lierstart gemaakt'));
  assert.match(mail.html, /Totaal betwist<\/th>\s*<th [^>]*>€ 30,00<\/th>/);
  assert.doesNotMatch(mail.html, /Extra lierstart/);
});

test('POST /bezwaar: te kort, geen regel, regel van een ander lid, of intrekken zonder bezwaar: foutpagina, niets gewijzigd', async () => {
  const [basis] = nep.transacties;
  const geldig: [string, string][] = [['LID_GUID', DIRK.GUID], ['DATUM', DATUM]];

  let res = await indienen([...geldig, ['GUID', basis.GUID], ['BEZWAAR', 'een twee drie vier vijf zes zeven acht negen']]);
  assert.equal(res.status, 400);
  assert.match(await res.text(), /minimaal 10 woorden/);

  res = await indienen([...geldig, ['BEZWAAR', BEZWAAR]]);
  assert.equal(res.status, 400);
  assert.match(await res.text(), /tenminste één regel/);

  res = await indienen([...geldig, ['GUID', nep.transacties[4].GUID], ['BEZWAAR', BEZWAAR]]);   // van Anna
  assert.equal(res.status, 400);
  res = await indienen([...geldig, ['GUID', nep.transacties[3].GUID], ['BEZWAAR', BEZWAAR]]);   // andere vliegdag
  assert.equal(res.status, 400);

  res = await indienen([...geldig, ['GUID', basis.GUID], ['BEZWAAR', `${BEZWAAR} ${'x'.repeat(200)}`]]);
  assert.equal(res.status, 400);
  assert.match(await res.text(), /maximaal 250 tekens/);

  res = await indienen([...geldig, ['ACTIE', 'intrekken']]);   // niets om in te trekken
  assert.equal(res.status, 409);
  assert.match(await res.text(), /geen bezwaar om in te trekken/);

  assert.deepEqual(updates(), []);
  assert.equal(mails.length, 0);
});

test('POST /bezwaar: precies 10 woorden is genoeg', async () => {
  const res = await indienen([['LID_GUID', DIRK.GUID], ['DATUM', DATUM], ['GUID', nep.transacties[0].GUID],
    ['BEZWAAR', 'een twee drie vier vijf zes zeven acht negen tien']]);
  assert.equal(res.status, 200);
  assert.equal(nep.transacties[0].BETWIST, true);
});

test('POST /bezwaar: eerder bezwaar aanpassen: uitgevinkte regel ingetrokken, aangevinkte met het nieuwe bezwaar', async () => {
  const [basis, lier, extra] = nep.transacties;
  Object.assign(basis, { BETWIST: true, BEZWAAR: 'oud bezwaar' });
  Object.assign(lier, { BETWIST: true, BEZWAAR: 'oud bezwaar' });

  const res = await indienen([['LID_GUID', DIRK.GUID], ['DATUM', DATUM], ['ACTIE', 'indienen'],
    ['GUID', lier.GUID], ['GUID', extra.GUID], ['BEZWAAR', BEZWAAR]]);
  assert.equal(res.status, 200);
  assert.match(await res.text(), /Je bezwaar tegen 2 regels is ontvangen\. Je bezwaar tegen 1 regel is ingetrokken\./);

  assert.deepEqual(updates().map((v) => v.body), [
    { GUID: lier.GUID, BETWIST: true, BEZWAAR },
    { GUID: extra.GUID, BETWIST: true, BEZWAAR },
    { GUID: basis.GUID, BETWIST: false, BEZWAAR: null },
  ]);
  assert.equal(basis.BETWIST, false);
  assert.equal(basis.BEZWAAR, null);

  assert.equal(mails.length, 1);
  assert.equal(mails[0].subject, 'DDWV bezwaar Dirk <b>DDWV</b> woensdag 17-06-2026');
  assert.match(mails[0].html, /Het bezwaar tegen Basistarief is ingetrokken\./);
  assert.match(mails[0].html, /Totaal betwist<\/th>\s*<th [^>]*>€ 20,00<\/th>/);
});

test('POST /bezwaar: intrekken: alle betwiste regels niet meer betwist, mail aan de coördinator', async () => {
  const [basis, lier] = nep.transacties;
  Object.assign(basis, { BETWIST: true, BEZWAAR: BEZWAAR });
  Object.assign(lier, { BETWIST: true, BEZWAAR: BEZWAAR });

  // de knop intrekken stuurt ook de vinkjes en het tekstveld mee; die tellen dan niet
  const res = await indienen([['LID_GUID', DIRK.GUID], ['DATUM', DATUM], ['GUID', lier.GUID], ['BEZWAAR', 'kort'], ['ACTIE', 'intrekken']]);
  assert.equal(res.status, 200);
  assert.match(await res.text(), /Bezwaar ingetrokken[\s\S]*2 regels is ingetrokken/);

  assert.deepEqual(updates().map((v) => v.body), [
    { GUID: basis.GUID, BETWIST: false, BEZWAAR: null },
    { GUID: lier.GUID, BETWIST: false, BEZWAAR: null },
  ]);
  assert.equal(mails.length, 1);
  assert.equal(mails[0].to, ADMIN_EMAIL);
  assert.equal(mails[0].subject, 'DDWV bezwaar ingetrokken Dirk <b>DDWV</b> woensdag 17-06-2026');
  assert.match(mails[0].html, /trekt het bezwaar in tegen de volgende kosten/);
  assert.match(mails[0].html, /Ingetrokken bezwaar/);
  assert.ok(mails[0].html.includes('Ik heb deze dag maar één lierstart gemaakt'));
  assert.match(mails[0].html, /Totaal ingetrokken<\/th>\s*<th [^>]*>€ 30,00<\/th>/);

  // daarna weer de pagina zonder bezwaar
  const html = await (await pagina(`?LID_GUID=${DIRK.GUID}&DATUM=${DATUM}`)).text();
  assert.doesNotMatch(html, /Intrekken bezwaar/);
});

test('POST /bezwaar: mail aan de coördinator mislukt, bezwaar staat wel in Helios en een foutmail', async () => {
  mailMislukt = true;
  const res = await indienen([['LID_GUID', DIRK.GUID], ['DATUM', DATUM], ['GUID', nep.transacties[0].GUID], ['BEZWAAR', BEZWAAR]]);
  assert.equal(res.status, 200);
  assert.equal(nep.transacties[0].BETWIST, true);
  assert.deepEqual(mails.map((m) => [m.to, m.subject]), [[FOUT_EMAIL, 'helios_ddwv: bezwaar mail niet verstuurd']]);
});

test('GET /bezwaar: gefactureerde regel (EXT_REF) niet aan of uit te vinken; alles gefactureerd: geen bezwaar mogelijk', async () => {
  const [basis, lier] = nep.transacties;
  Object.assign(basis, { EXT_REF: 'F2026-0123', BETWIST: true, BEZWAAR: 'oud bezwaar' });
  Object.assign(lier, { EXT_REF: 'F2026-0123' });
  let html = await (await pagina(`?LID_GUID=${DIRK.GUID}&DATUM=${DATUM}`)).text();
  assert.ok(html.includes(`value="${basis.GUID}" checked disabled`));
  assert.ok(html.includes(`value="${lier.GUID}" disabled`));
  assert.equal((html.match(/ disabled /g) ?? []).length, 2);
  assert.equal((html.match(/class="status gefactureerd"/g) ?? []).length, 2);
  assert.match(html, /al gefactureerd zijn, kun je niet meer betwisten/);
  assert.doesNotMatch(html, /Intrekken bezwaar<\/button>/);   // het enige bezwaar is gefactureerd

  nep.transacties[2].EXT_REF = 'F2026-0124';
  const res = await pagina(`?LID_GUID=${DIRK.GUID}&DATUM=${DATUM}`);
  assert.equal(res.status, 409);
  html = await res.text();
  assert.match(html, /Er is al gefactureerd/);
  assert.match(html, /geen bezwaar meer maken/);
  assert.doesNotMatch(html, /name="GUID"/);
  assert.equal(mails.length, 0);   // geen foutmail
});

test('POST /bezwaar: gefactureerde regel niet te betwisten, niet ingetrokken bij aanpassen en niet bij intrekken', async () => {
  const [basis, lier, extra] = nep.transacties;
  Object.assign(basis, { EXT_REF: 'F2026-0123', BETWIST: true, BEZWAAR: 'oud bezwaar' });

  // een gefactureerde regel kiezen: 409, niets gewijzigd
  let res = await indienen([['LID_GUID', DIRK.GUID], ['DATUM', DATUM], ['ACTIE', 'indienen'], ['GUID', basis.GUID], ['GUID', lier.GUID], ['BEZWAAR', BEZWAAR]]);
  assert.equal(res.status, 409);
  assert.match(await res.text(), /al gefactureerd/);
  assert.equal(updates().length, 0);

  // de gefactureerde (disabled) regel wordt niet meegestuurd en blijft betwist
  res = await indienen([['LID_GUID', DIRK.GUID], ['DATUM', DATUM], ['ACTIE', 'indienen'], ['GUID', extra.GUID], ['BEZWAAR', BEZWAAR]]);
  assert.equal(res.status, 200);
  assert.doesNotMatch(await res.text(), /ingetrokken/);
  assert.deepEqual(updates().map((v) => v.body), [{ GUID: extra.GUID, BETWIST: true, BEZWAAR }]);
  assert.equal(basis.BETWIST, true);

  // intrekken: alleen de regel die niet gefactureerd is
  res = await indienen([['LID_GUID', DIRK.GUID], ['DATUM', DATUM], ['ACTIE', 'intrekken']]);
  assert.equal(res.status, 200);
  assert.match(await res.text(), /1 regel is ingetrokken/);
  assert.deepEqual(updates().slice(1).map((v) => v.body), [{ GUID: extra.GUID, BETWIST: false, BEZWAAR: null }]);
  assert.equal(basis.BETWIST, true);
  assert.equal(basis.BEZWAAR, 'oud bezwaar');

  // nog een keer intrekken: alleen de gefactureerde regel is nog betwist
  res = await indienen([['LID_GUID', DIRK.GUID], ['DATUM', DATUM], ['ACTIE', 'intrekken']]);
  assert.equal(res.status, 409);
  assert.match(await res.text(), /kan niet meer ingetrokken worden/);
});

test('HTTP listener: /Health blijft werken, bezwaar op het pad van BEZWAAR_URL, onbekend pad 404, andere methode 405', async () => {
  const health = await fetch(`${basis}/Health`);
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), { STATUS_GOED: true });
  assert.equal((await fetch(`${basis}/onbekend`)).status, 404);
  assert.equal((await fetch(`${basis}/ddwv/bezwaar`, { method: 'PUT' })).status, 405);
  assert.equal((await fetch(`${basis}/DDWV/Bezwaar/?LID_GUID=x&DATUM=${DATUM}`)).status, 400);   // hoofdletters en / aan het eind
  assert.equal((await fetch(`${basis}/bezwaar?LID_GUID=${DIRK.GUID}&DATUM=${DATUM}`)).status, 404);   // alleen het pad van BEZWAAR_URL
  assert.equal((await fetch(`${basis}/Health`, { method: 'POST' })).status, 405);
});
