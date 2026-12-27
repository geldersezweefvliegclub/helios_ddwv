// Test van het e-mailadres van een lid (GMAIL_VOORKEUR, overgenomen uit helios2email) en het terugvallen op het
// andere adres: als Gmail het adres weigert (400) en als er later een bounce van mailer-daemon komt
import { test, before, after, beforeEach } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { Logger } from '@nestjs/common';
import { gmailAdres, lidEmail } from '../src/helios/lid-email';
import { GoogleService } from '../src/google/google.service';
import { VerzondenRegister } from '../src/google/verzonden.register';
import { AfleveringService } from '../src/google/aflevering.service';

Logger.overrideLogger(false);

// ---------------------------------------------------------------------------------------------------------------------
// lidEmail
// ---------------------------------------------------------------------------------------------------------------------
test('lidEmail: zonder voorkeur EMAIL, met GMAIL als alternatief', () => {
  assert.deepEqual(lidEmail({ NAAM: 'Piet', EMAIL: 'piet@example.org', GMAIL: 'piet.puk', GMAIL_VOORKEUR: false }),
    { naam: 'Piet', adres: 'piet@example.org', alternatief: 'piet.puk@gezc.org' });
});

test('lidEmail: GMAIL_VOORKEUR naar het Google Workspace adres, EMAIL als alternatief', () => {
  assert.deepEqual(lidEmail({ NAAM: 'Piet', EMAIL: 'piet@example.org', GMAIL: 'piet.puk', GMAIL_VOORKEUR: true }),
    { naam: 'Piet', adres: 'piet.puk@gezc.org', alternatief: 'piet@example.org' });
});

test('lidEmail: leeg of ongeldig voorkeursadres valt terug op het andere adres, zonder alternatief', () => {
  assert.deepEqual(lidEmail({ NAAM: 'Piet', EMAIL: 'piet@example.org', GMAIL: null, GMAIL_VOORKEUR: true }),
    { naam: 'Piet', adres: 'piet@example.org' });
  assert.deepEqual(lidEmail({ NAAM: 'Piet', EMAIL: 'geen adres', GMAIL: 'piet.puk', GMAIL_VOORKEUR: false }),
    { naam: 'Piet', adres: 'piet.puk@gezc.org' });
  assert.equal(lidEmail({ NAAM: 'Piet', EMAIL: null, GMAIL: null }), undefined);
});

test('lidEmail: een Google account zonder licentie heeft geen mailbox en wordt nooit gebruikt', () => {
  const lid = { NAAM: 'Piet', EMAIL: 'piet@example.org', GMAIL: 'piet.puk', GOOGLE_LICENTIE: false };
  assert.equal(lidEmail({ ...lid, GMAIL_VOORKEUR: true })!.adres, 'piet@example.org');
  assert.equal(lidEmail({ ...lid, GMAIL_VOORKEUR: true })!.alternatief, undefined);
  assert.equal(lidEmail({ ...lid, GMAIL_VOORKEUR: false })!.adres, 'piet@example.org');
  assert.equal(lidEmail({ ...lid, GMAIL_VOORKEUR: false })!.alternatief, undefined);
  assert.equal(lidEmail({ ...lid, EMAIL: null }), undefined);
  assert.equal(lidEmail({ ...lid, GOOGLE_LICENTIE: true, GMAIL_VOORKEUR: true })!.adres, 'piet.puk@gezc.org');
});

test('gmailAdres: GOOGLE_DOMAIN, of GMAIL is al een volledig adres', () => {
  process.env.GOOGLE_DOMAIN = 'example.net';
  try {
    assert.equal(gmailAdres('piet'), 'piet@example.net');
    assert.equal(gmailAdres('piet@gezc.org'), 'piet@gezc.org');
    assert.equal(gmailAdres('  '), undefined);
  } finally {
    delete process.env.GOOGLE_DOMAIN;
  }
});

// ---------------------------------------------------------------------------------------------------------------------
// GoogleService en AfleveringService tegen een nep Gmail api
// ---------------------------------------------------------------------------------------------------------------------
interface Verzonden { id: string; threadId: string; to: string; from: string; subject: string }
let verzonden: Verzonden[];
let geweigerd: Set<string>;                    // adressen die Gmail direct weigert met een 400
let bounces: { id: string; threadId: string; internalDate: string; mislukt?: string }[];
let scopes: string[];

const header = (raw: string, naam: string) => {
  const tekst = Buffer.from(raw.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
  return tekst.match(new RegExp(`^${naam}: (.*)$`, 'm'))?.[1] ?? '';
};

const nepGmail = {
  users: {
    messages: {
      send: async ({ requestBody }: any) => {
        const to = header(requestBody.raw, 'To');
        if (geweigerd.has(to)) {
          throw Object.assign(new Error('Invalid To header'), { code: 400 });
        }
        const id = `m${verzonden.length + 1}`;
        verzonden.push({ id, threadId: `t-${id}`, to, from: header(requestBody.raw, 'From'), subject: header(requestBody.raw, 'Subject') });
        return { data: { id, threadId: `t-${id}` } };
      },
      list: async () => ({ data: { messages: bounces.map((b) => ({ id: b.id })) } }),
      get: async ({ id }: any) => {
        const b = bounces.find((x) => x.id === id)!;
        return { data: { threadId: b.threadId, internalDate: b.internalDate,
          payload: { headers: b.mislukt ? [{ name: 'X-Failed-Recipients', value: b.mislukt }] : [] } } };
      },
    },
  },
};

let map: string;
let register: VerzondenRegister;
let google: GoogleService;
let aflevering: AfleveringService;

before(() => {
  map = fs.mkdtempSync(path.join(os.tmpdir(), 'lid-email-'));
  fs.writeFileSync(path.join(map, 'sleutel.json'), JSON.stringify({ client_email: 'sa@example.org', private_key: 'x' }));
  process.env.GOOGLE_CREDENTIALS_PATH = path.join(map, 'sleutel.json');
  process.env.GOOGLE_ADMIN_EMAIL = 'helios@example.org';
  process.env.NODE_ENV = 'production';   // alleen dan wordt er verstuurd
});

after(() => fs.rmSync(map, { recursive: true, force: true }));

beforeEach(() => {
  verzonden = [];
  geweigerd = new Set();
  bounces = [];
  scopes = [];
  register = new VerzondenRegister();
  google = new GoogleService(register);
  (google as any).getGmailApi = async (scope?: string) => { scopes.push(scope ?? 'send'); return nepGmail; };
  aflevering = new AfleveringService(google, register);
});

const piet = { naam: 'Piet', adres: 'piet.puk@gezc.org', alternatief: 'piet@example.org' };

test('GoogleService: Gmail weigert het adres (400), de mail gaat naar het andere adres', async () => {
  geweigerd.add('piet.puk@gezc.org');
  await google.sendHtmlEmail({ from: 'ddwv@gezc.org', to: piet.adres, leden: [piet], subject: 'Test', html: '<p>x</p>' });

  assert.deepEqual(verzonden.map((m) => [m.to, m.from]), [['piet@example.org', 'ddwv@gezc.org']]);
  assert.deepEqual(register.get('t-m1')?.leden, [{ naam: 'Piet', adres: 'piet@example.org' }]);
});

test('GoogleService: een 400 zonder alternatief, of een andere fout, wordt doorgegeven', async () => {
  geweigerd.add('piet.puk@gezc.org');
  await assert.rejects(google.sendHtmlEmail({ to: piet.adres, leden: [{ naam: 'Piet', adres: piet.adres }], subject: 'Test', html: '' }),
    /Invalid To header/);
  await assert.rejects(google.sendHtmlEmail({ to: piet.adres, subject: 'Test', html: '' }), /Invalid To header/);
  assert.equal(verzonden.length, 0);
});

test('GoogleService: mail zonder leden (bv. foutmail) wordt niet onthouden voor bounces', async () => {
  await google.sendHtmlEmail({ to: 'ict@example.org', subject: 'Fout', html: '' });
  assert.equal(verzonden.length, 1);
  assert.equal(register.aantal, 0);
});

test('AfleveringService: bounce met X-Failed-Recipients, de mail opnieuw naar het andere adres', async () => {
  await google.sendHtmlEmail({ from: 'ddwv@gezc.org', to: piet.adres, leden: [piet], subject: 'DDWV kosten', html: '<p>x</p>' });
  bounces = [{ id: 'b1', threadId: 't-m1', internalDate: String(Date.now()), mislukt: 'piet.puk@gezc.org' }];
  await aflevering.handleCron();

  assert.deepEqual(verzonden.map((m) => [m.to, m.from, m.subject]), [
    ['piet.puk@gezc.org', 'ddwv@gezc.org', 'DDWV kosten'],
    ['piet@example.org', 'ddwv@gezc.org', 'DDWV kosten'],
  ]);
  assert.ok(scopes.includes('https://www.googleapis.com/auth/gmail.readonly'));

  // dezelfde bounce nog een keer gezien: niet nog een keer versturen
  await aflevering.handleCron();
  assert.equal(verzonden.length, 2);
});

test('AfleveringService: bounce zonder X-Failed-Recipients in de thread van een mail aan één lid', async () => {
  await google.sendHtmlEmail({ to: piet.adres, leden: [piet], subject: 'Test', html: '' });
  bounces = [{ id: 'b1', threadId: 't-m1', internalDate: String(Date.now()) }];
  await aflevering.handleCron();
  assert.deepEqual(verzonden.map((m) => m.to), ['piet.puk@gezc.org', 'piet@example.org']);
});

test('AfleveringService: geen toegang tot de mailbox, dan uitgeschakeld', async () => {
  await google.sendHtmlEmail({ to: piet.adres, leden: [piet], subject: 'Test', html: '' });
  let aanroepen = 0;
  (google as any).getGmailApi = async () => { aanroepen++; throw new Error('unauthorized_client: Client is unauthorized'); };
  await aflevering.handleCron();
  await aflevering.handleCron();
  assert.equal(aanroepen, 1);
});
