// Test van het ingelogd blijven bij Helios.js tegen een nep Helios.js api:
// inloggen → 401 → refresh → opnieuw proberen, refresh geweigerd → opnieuw inloggen, en workflows die de sessie
// hergebruiken. Een opgeloste 401 mag geen foutmail opleveren.
import { test, before, after, beforeEach } from 'node:test';
import * as assert from 'node:assert/strict';
import { createServer, IncomingMessage, Server, ServerResponse } from 'node:http';
import { AddressInfo } from 'node:net';
import * as path from 'node:path';
import { Logger } from '@nestjs/common';
import { APIService } from '../src/helios/services/api.service';
import { LoginService } from '../src/helios/services/login.service';
import { GoogleService } from '../src/google/google.service';
import { gezondheidProbleem } from '../src/mqtt/gezondheid';

Logger.overrideLogger(false);

// toestand van de nep Helios.js api
const nep = {
  logins: 0,
  refreshes: 0,
  teller: 0,
  geldigeTokens: new Set<string>(),
  geldigeRefresh: new Set<string>(),
  weigerRefresh: false,
  verzoeken: [] as string[],
  loginQueries: [] as string[],
};

// verstuurde foutmails (nep GoogleService)
let foutmails: { to: string; subject: string }[] = [];
const nepGoogle = {
  sendHtmlEmail: async (mail: { to: string; subject: string }) => { foutmails.push(mail); }
} as unknown as GoogleService;

function nieuweTokens(res: ServerResponse): void {
  nep.teller++;
  const access = `access-${nep.teller}`;
  const refresh = `refresh-${nep.teller}`;
  nep.geldigeTokens.add(access);
  nep.geldigeRefresh.add(refresh);
  res.setHeader('Set-Cookie', [`Refresh=${refresh}; Path=/; HttpOnly; SameSite=Strict`]);
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify({ Authentication: { AccessToken: access, ExpiresInMs: 3600000 } }));
}

function behandel(req: IncomingMessage, res: ServerResponse): void {
  const url = new URL(req.url!, 'http://x');
  const pad = url.pathname;
  nep.verzoeken.push(`${req.method} ${pad}`);
  const auth = req.headers.authorization ?? '';

  if (req.method === 'GET' && pad === '/api/Login/Login') {
    nep.loginQueries.push(url.search);
    const verwacht = `Basic ${Buffer.from('koppeling:geheim').toString('base64')}`;
    if (auth !== verwacht) { res.statusCode = 401; return void res.end(); }
    nep.logins++;
    return nieuweTokens(res);
  }
  if (req.method === 'POST' && pad === '/api/Login/refresh') {
    nep.refreshes++;
    const cookie = /(?:^|;\s*)Refresh=([^;]+)/.exec(req.headers.cookie ?? '')?.[1];
    if (nep.weigerRefresh || !cookie || !nep.geldigeRefresh.has(cookie)) { res.statusCode = 401; return void res.end(); }
    nep.geldigeRefresh.delete(cookie);
    return nieuweTokens(res);
  }
  // overige endpoints vereisen een geldig bearer token
  const token = auth.startsWith('Bearer ') ? auth.substring(7) : '';
  if (!nep.geldigeTokens.has(token)) { res.statusCode = 401; return void res.end(); }
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify({ totaal: 1, dataset: [{ ID: 1 }] }));
}

let server: Server;
let api: APIService;
let login: LoginService;

before(async () => {
  server = createServer(behandel);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  process.env.HELIOS_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  process.env.HELIOS_USERNAME = 'koppeling';
  process.env.HELIOS_PASSWORD = 'geheim';
  process.env.DDWV_ERROR_EMAIL = 'ict@example.org';
  process.env.TEMPLATE_PATH = path.join(__dirname, '..', 'templates');
});

after(() => new Promise<void>((r) => server.close(() => r())));

beforeEach(() => {
  Object.assign(nep, { logins: 0, refreshes: 0, weigerRefresh: false, verzoeken: [], loginQueries: [] });
  nep.geldigeTokens.clear();
  nep.geldigeRefresh.clear();
  foutmails = [];
  api = new APIService(nepGoogle);
  login = new LoginService(api);
});

const haalAanmeldingen = () => api.get<{ dataset: unknown[] }>('AanwezigLeden/GetObjects', { BEGIN_DATUM: '2026-12-11' });

test('login gebruikt Authentication.AccessToken en stuurt geen token parameter', async () => {
  assert.equal(await login.login(), true);
  assert.deepEqual(nep.loginQueries, ['']);
  const data = await haalAanmeldingen();   // werkt alleen met het bearer token uit Authentication.AccessToken
  assert.equal(data.dataset.length, 1);
  assert.equal(foutmails.length, 0);
});

test('workflow met bestaande sessie logt niet opnieuw in', async () => {
  await login.login();
  await haalAanmeldingen();
  await login.login();
  await haalAanmeldingen();
  assert.equal(nep.logins, 1);
  assert.equal(login.isIngelogd(), true);
});

test('gelijktijdige aanroepen delen één login', async () => {
  await Promise.all([login.login(), login.login(), login.login()]);
  assert.equal(nep.logins, 1);
});

test('401 → refresh → request opnieuw versturen, zonder foutmail', async () => {
  await login.login();
  nep.geldigeTokens.clear();   // access token verlopen
  const data = await haalAanmeldingen();
  assert.equal(data.dataset.length, 1);
  assert.equal(nep.refreshes, 1);
  assert.equal(nep.logins, 1);
  assert.deepEqual(nep.verzoeken.slice(-3),
    ['GET /api/AanwezigLeden/GetObjects', 'POST /api/Login/refresh', 'GET /api/AanwezigLeden/GetObjects']);
  assert.equal(foutmails.length, 0);
});

test('401 bij PUT → refresh → opnieuw versturen', async () => {
  await login.login();
  nep.geldigeTokens.clear();
  await api.put('Rooster/SaveObject', { GUID: '0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b', DDWV: true });
  assert.equal(nep.refreshes, 1);
  assert.deepEqual(nep.verzoeken.slice(-3), ['PUT /api/Rooster/SaveObject', 'POST /api/Login/refresh', 'PUT /api/Rooster/SaveObject']);
  assert.equal(foutmails.length, 0);
});

test('gelijktijdige 401s delen één refresh', async () => {
  await login.login();
  nep.geldigeTokens.clear();
  await Promise.all([haalAanmeldingen(), haalAanmeldingen(), haalAanmeldingen()]);
  assert.equal(nep.refreshes, 1);
  assert.equal(nep.logins, 1);
  assert.equal(foutmails.length, 0);
});

test('refresh geweigerd → opnieuw inloggen → request opnieuw versturen, zonder foutmail', async () => {
  await login.login();
  nep.geldigeTokens.clear();
  nep.weigerRefresh = true;
  const data = await haalAanmeldingen();
  assert.equal(data.dataset.length, 1);
  assert.equal(nep.refreshes, 1);
  assert.equal(nep.logins, 2);
  assert.equal(foutmails.length, 0);
});

test('vernieuwSessie vernieuwt met het refresh token, het nieuwe refresh token wordt bewaard', async () => {
  await login.login();
  assert.equal(await login.vernieuwSessie(), true);
  assert.equal(await login.vernieuwSessie(), true);   // het eerste refresh token is nu ongeldig
  assert.equal(nep.refreshes, 2);
  assert.equal(nep.logins, 1);
  await haalAanmeldingen();
  assert.equal(nep.refreshes, 2);   // het nieuwe access token werkt direct
});

test('vernieuwSessie logt opnieuw in als vernieuwen geweigerd wordt', async () => {
  await login.login();
  nep.weigerRefresh = true;
  assert.equal(await login.vernieuwSessie(), true);
  assert.equal(nep.logins, 2);
});

test('vernieuwSessie zonder sessie logt in (er is nog geen refresh token)', async () => {
  assert.equal(await login.vernieuwSessie(), true);
  assert.equal(nep.logins, 1);
  assert.equal(nep.refreshes, 0);
  assert.equal(login.isIngelogd(), true);
});

test('bewaakSessie logt in zonder sessie en doet niets met een sessie', async () => {
  await login.bewaakSessie();
  assert.equal(nep.logins, 1);
  await login.bewaakSessie();
  assert.equal(nep.logins, 1);
  assert.equal(nep.refreshes, 0);
});

test('opstarten logt in; zonder sessie is de applicatie niet gezond', async () => {
  login.onApplicationBootstrap();
  try {
    assert.equal(gezondheidProbleem(), 'Geen sessie met Helios');   // inloggen loopt nog
    await login.bewaakSessie();                                        // deelt de lopende login
    assert.equal(nep.logins, 1);
    assert.equal(gezondheidProbleem(), null);
  } finally {
    login.onApplicationShutdown();
  }
  assert.equal(gezondheidProbleem(), null);   // controle na afsluiten verwijderd
});

test('mislukte login gooit een fout en mailt, de volgende workflow probeert opnieuw', async () => {
  process.env.HELIOS_PASSWORD = 'fout';
  await assert.rejects(login.login());
  assert.equal(login.isIngelogd(), false);
  assert.equal(foutmails.length, 1);
  process.env.HELIOS_PASSWORD = 'geheim';
  await login.login();
  assert.equal(nep.logins, 1);
  assert.equal(login.isIngelogd(), true);
});
