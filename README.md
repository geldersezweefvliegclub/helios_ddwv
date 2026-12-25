# helios_ddwv

NestJS background worker that mirrors the structure of the reference `helios2email` project and implements the logic from `ddwv.beslissing.php`.
It also creates the DDWV transactions of each flying day (the logic of `DDWV.MaakTransacties` in Helios PHP).

## What it does

### DDWV beslissing (`src/ddwv_beslissing/`)

Every run (daily at 21:00, `CRON_DDWV_BESLISSING`) it works for tomorrow:

1. Logs into Helios.js (or reuses the session).
2. Reads tomorrow's roster: `Rooster/GetObjects?DATUM=<tomorrow>` (Helios.js only accepts `Rooster/GetObject?GUID=`).
3. Stops immediately when tomorrow is not a DDWV day (`DDWV` false). No roster at all: error mail, stop.
4. Reads all registrations for tomorrow on Terlet (`AanwezigLeden/GetObjects?BEGIN_DATUM=&EIND_DATUM=&VLIEGVELD=901`).
5. Takes the decision itself (`bepaalTypeBedrijf` in `src/ddwv_beslissing/ddwv-beslissing-workflow.service.ts`) from
   the number of registrations and the roster's `CLUB_BEDRIJF`, `MIN_SLEEPSTART` and `MIN_LIERSTART`:
   `club`, `lieren`, `slepen` or `annuleren`. Helios.js has no decision endpoint (there is no `DDWV/ToetsingDDWV`).
6. Records the decision in Helios.js, addressing records by their `GUID`:
   - `annuleren`: `PUT Rooster/SaveObject {GUID, DDWV: false}`, and `PUT Daginfo/SaveObject {GUID, DDWV: false}` if
     tomorrow already has a daginfo
   - otherwise the daginfo of tomorrow (`Daginfo/GetObjects?DATUM=`) is updated (`PUT Daginfo/SaveObject {GUID, ...}`)
     or created (`POST Daginfo/SaveObject {DATUM, ...}`)
7. Emails all registered pilots with the decision (on a `club` day only `LIDTYPE_ID` 625, DDWV vlieger).
8. Emails the crew of tomorrow's services (`Diensten/GetObjects?DATUM=`), one mail per person, except on `club` days.
   E-mail address and first name come from `Leden/GetObjects` (a service only has `LID_ID`).

A mail that cannot be sent is logged and skipped; at the end one error mail to `DDWV_ERROR_EMAIL` lists the failed
recipients. All mail to members is sent from the DDWV coordinator (`DDWV_EMAIL`, default `ddwv@gezc.org`).

### Bezwaar (`src/bezwaar/`)

The transaction mail links to `BEZWAAR_URL?LID_GUID=&DATUM=`. The page is served on `PORT` at the path of
`BEZWAAR_URL` (e.g. `/ddwv/bezwaar` for `https://helios.gezc.org/ddwv/bezwaar`), so a reverse proxy only has to pass
the path on unchanged. The app itself serves plain http. Both parameters are required.

- `GET <path>?LID_GUID=<guid>&DATUM=<yyyy-MM-dd>` shows the member's transactions of that flying day
  (`Transacties/GetObjects?LID_GUID=&VLIEGDAG=`) with a checkbox per row and a text field (`templates/bezwaar.html`).
  **Indienen** is enabled when at least one row is checked and the objection has at least 10 words (at most 250
  characters, the size of `BEZWAAR`). Rows already disputed are shown checked and can be unchecked; the text field
  then holds the earlier objection and **Intrekken bezwaar** withdraws it (after a confirmation). A missing,
  invalid or unknown `LID_GUID` or `DATUM`, or a day without transactions, shows a message page (400/404) and no error
  mail; the member is looked up in `Leden/GetObjects`, not with `Leden/GetObject` (a 404 there sends an error mail).
  A row that has been invoiced (`EXT_REF` set by helios-sync) can no longer be disputed or withdrawn: it is shown with
  the label *gefactureerd* and a disabled checkbox. If every row of the day is invoiced, a message page (409) says so.
- `POST <path>` (form) with `ACTIE=indienen` checks the same rules on the server and stores the page as the member left
  it: every checked transaction gets `BETWIST: true` and the same `BEZWAAR`, a disputed transaction that is no longer
  checked gets `BETWIST: false, BEZWAAR: null` (`PUT Transacties/SaveObject {GUID, BETWIST, BEZWAAR}`, permission
  `Transacties.UpdateObject` of lidtype Systeem account). `ACTIE=intrekken` withdraws all disputed transactions of
  the day. An invoiced transaction is never changed: choosing one gives 409, and it is not withdrawn when the rest
  is adjusted or withdrawn. Both mail `GOOGLE_ADMIN_EMAIL` (`templates/ddwv-bezwaar-melding.html`). If that mail fails, the change is
  still stored and an error mail goes to `DDWV_ERROR_EMAIL`.

### E-mail address of a member

The same as helios2email: `GMAIL_VOORKEUR` (from `Leden/GetObjects`) decides whether the mail goes to `EMAIL` or to
the Google Workspace address (`GMAIL` + `@` + `GOOGLE_DOMAIN`, default `gezc.org`), see `src/helios/lid-email.ts`. If
the preferred address is empty or invalid, the other address is used. This applies to pilots (looked up in the member
list by `LID_ID`; not found: the `EMAIL` of the registration), crew and the transaction mail. If Gmail rejects the
address when sending (400), or a bounce from mailer-daemon arrives later, the mail is sent again to the other address.
Bounces are searched every 10 minutes (`CRON_AFLEVERING`, `src/google/aflevering.service.ts`) for the mails of the
last 3 days (in memory, `verzonden.register.ts`: lost on a restart, and not for mails sent by `transacties.cli`). For
this the service account needs the scope `gmail.readonly` besides `gmail.send` (domain-wide delegation); without it
the check is switched off with a warning. Invalid addresses, rejected addresses and undelivered mail are logged as
warnings.

### DDWV transacties (`src/transacties/`)

Every run (23:45, Tuesday to Saturday, April to October, `CRON_TRANSACTIES`) it works for **yesterday**: the
transactions of a flying day are made the day after, so the crew has a day to get the start list and registrations
right. A flying day from Monday to Friday is booked the next evening, so 30 September is booked on 1 October; days
that are not a DDWV day in the roster (e.g. 31 March, or a day in October) are skipped
(`src/transacties/transacties-workflow.service.ts`):

1. Logs into Helios.js (or reuses the session).
2. Reads the roster of that day (`Rooster/GetObjects?DATUM=<yesterday>`). Not a DDWV day: stop, no mail. No roster: error mail, stop.
3. Reads the transactions of that day (`Transacties/GetObjects?VLIEGDAG=<yesterday>`). If any of the types below already exists,
   the day has been booked: error mail, nothing is booked twice. To book a day again, first mark its transactions as
   deleted in Helios.
4. Reads that day's starts (`Startlijst/GetObjects?DATUM=`) and registrations on Terlet
   (`AanwezigLeden/GetObjects?...&VLIEGVELD=901`), and decides who pays:
   - a pilot with a start (with a start time) on Terlet
   - a member who registered in advance (`VOORAANMELDING`) but did not fly
   - a registered member who flew as passenger (`INZITTENDE_ID`) of a paying start does not pay, unless (without
     club bedrijf) there are fewer paying pilots and registrations than the lower of `MIN_SLEEPSTART` and `MIN_LIERSTART`
   - on a club day (`CLUB_BEDRIJF`) club pilots (lidtype 600-606, 608, 611) do not pay
5. Reads the tariffs (`Types/GetObjects?GROEP=20`); a missing tariff or one without an amount: error mail, nothing booked.
6. Books each transaction with `POST Transacties/SaveObject` (`DDWV: true`, `VLIEGDAG`, `EENHEDEN`, `BEDRAG` = units ×
   tariff, the tariff's description):

   | Who | Types |
   |---|---|
   | pilot | 2018 individueel lidmaatschap (not for club pilots and veterans), 2020 basistarief, 2021 eerste lierstart (≥ 1 winch launch), 2022 extra lierstarts (from the 3rd, `EENHEDEN` = number of extra launches), 2019 administratiekosten |
   | registered, did not fly | 2020 basistarief, 2019 administratiekosten |
7. Emails every member with transactions one mail (`templates/ddwv-transacties.html`): the transactions as rows
   (description, units, amount) and the total. E-mail address and first name come from `Leden/GetObjects`. No
   e-mail address: no mail. A member that is not found or a mail that cannot be sent does not stop the others; at the
   end one error mail to `DDWV_ERROR_EMAIL` lists them. The mail links to `BEZWAAR_URL?LID_GUID=<guid of the
   member>&DATUM=<yyyy-MM-dd>` to object to the costs; without `BEZWAAR_URL` the workflow stops before booking. The mail
   states until when that is possible: the moment of invoicing (`src/facturen/factuur-moment.ts`, follows
   `CRON_FACTUREN`).

Compared with Helios PHP there is no strippen settlement (`TEGOED` is no longer used) and no coulance korting
(already switched off in PHP).

### DDWV facturen (`src/facturen/`)

Every day at 17:00 (`CRON_FACTUREN`, all year) the DDWV transactions are invoiced in e-Boekhouden, from **3 days after
the transaction mail**: fly on Monday, mail on Tuesday 23:45, invoice on Friday 17:00. It does the same as the button
*Uploaden* in Pegasus (`POST Facturen/UploadTransactieFactuur {LID_GUID, DATUM}`, one call per member per flying day),
but for every flying day that is still open, not only one:

1. Reads all transactions booked since `FACTUREN_VANAF` (`Transacties/GetObjects?BEGIN_DATUM=`, in pages of 5000).
2. Selects per member and flying day (`bepaalTeFactureren`): a DDWV day on or after `FACTUREN_VANAF`, booked (`DATUM` of
   the oldest tariff transaction, the day of the mail) at least 3 days ago, with at least one transaction that has an
   amount, has no `EXT_REF` and is not disputed (`BETWIST`).
3. Uploads them, oldest day first. Helios.js puts the invoice on MQTT, helios-sync creates it in e-Boekhouden and writes
   the invoice number to `EXT_REF`.

A disputed transaction is not invoiced; the other transactions of that member are. Once the DDWV administrator has
resolved the dispute (`BETWIST` off), the next run invoices it, however old the day is, as a separate invoice. An upload
that failed or was not processed by helios-sync still has no `EXT_REF` and is sent again the next day; helios-sync
recognises an invoice that already exists. After 3 failures in a row the run stops. A member that is not found gives an
error mail to `DDWV_ERROR_EMAIL`.

`FACTUREN_VANAF` (default `2027-01-01`) prevents old transactions without an invoice number from being invoiced.

### Transacties for another date, and comparing

`src/transacties.cli.ts` runs the same workflow without the scheduler (no MQTT, no health server):

```bash
npm run transacties -- 2026-06-17                    # create the transactions of 2026-06-17
npm run transacties -- 2026-04-01 2026-09-30         # every DDWV day of the period, days already booked are skipped
npm run transacties -- --vergelijk 2026-01-01 2026-12-31 rapport.txt
node dist/transacties.cli.js 2026-06-17               # in the container
```

`--vergelijk` books nothing: for every day that is a DDWV day or already has DDWV transactions it calculates the
transactions with the current implementation and reports the differences per member and type with the
transactions in Helios (not deleted).

## Helios.js account

The account (`HELIOS_USERNAME`) has the member type (lidtype) **Systeem account** and no additional role: Helios.js
does not restrict a systeem account in its data checks (like the beheerder), so it may update the rooster and gets all
member types from `Leden/GetObjects`. Which endpoints it may call is set in the Helios.js permission table
(ref_permissie) for lidtype Systeem account (a systeem account does not get the implicit role Iedereen); all endpoints
below are added for lidtype Systeem account by the Helios.js migration `20261210120000_systeem_account`. Endpoints used:
`Rooster.GetObjects`, `Rooster.UpdateObject`, `AanwezigLeden.GetObjects`, `Daginfo.GetObjects`, `Daginfo.AddObject`,
`Daginfo.UpdateObject`, `Diensten.GetObjects`, `Leden.GetObjects`, and for the transactions also `Startlijst.GetObjects`
and `Types.GetObjects` (already granted to lidtype Systeem account), `Transacties.GetObjects` and
`Transacties.AddObject` (added for lidtype Systeem account by the Helios.js migration
`20261217120000_systeem_account_transacties`). Invoicing needs `Facturen.UploadTransactieFactuur`
(Helios.js migration `20261223120000_systeem_account_uploadtransactiefactuur`).

## Project structure

This project intentionally follows the same structure style as the uploaded reference zip:

- `.github/workflows/`
- `templates/`
- `src/google/`
- `src/helios/`
- `src/common/`
- `src/ddwv_beslissing/`
- `src/transacties/`
- `src/facturen/`

## Configuration

All configuration comes from environment variables, read from `.env` (copy `.env.example` to `.env` and fill it in).
`helios.account.json` and `HELIOS_CREDENTIAL_FILE` are no longer used.

Required environment variables:

- `HELIOS_URL` url of the Helios.js api
- `HELIOS_USERNAME` account of this integration in Helios.js (lidtype Systeem account)
- `HELIOS_SLEUTEL_PATH` path to the private key (PEM) of that account
- `GOOGLE_CREDENTIALS_PATH` path to the Google service account JSON key; a missing or invalid key stops the
  application at startup (outside production: a warning)
- `GOOGLE_ADMIN_EMAIL` account on whose behalf the e-mail is sent
- `BEZWAAR_URL` base url of the objection link in the transaction mail (`LID_GUID` and `DATUM` are added as query
  parameters)

Optional environment variables:

- `GOOGLE_DOMAIN` domain of the Google Workspace address of a member (`GMAIL`), default `gezc.org`
- `CRON_AFLEVERING` search for bounces (default: `*/10 * * * *`)
- `TEMPLATE_PATH` folder with the HTML templates and `gezc-logo.png` (default: `./templates`)
- `NODE_ENV`: e-mail is only sent with `production` or `productie`; otherwise each mail is saved as an HTML
  file in `MAIL_LOG_DIR`. The Docker image sets `production`; outside the image (e.g. `npm run transacties`) set it yourself
- `MAIL_LOG_DIR` folder for the unsent mails as HTML files (default: `./mail-log/`,
  created if missing); the log line contains a link to the file
- `CRON_DDWV_BESLISSING` (default: `0 21 * * *`)
- `CRON_TRANSACTIES` (default: `45 23 * 4-10 2-6`: 23:45, Tuesday to Saturday, April to October; books yesterday)
- `CRON_FACTUREN` (default: `0 17 * * *`: every day 17:00)
- `FACTUREN_VANAF` flying days before this date (`yyyy-MM-dd`) are never invoiced automatically (default: `2027-01-01`)
- `CRON_TIMEZONE` (default: `Europe/Amsterdam`)
- `DDWV_EMAIL` sender of all mail to members (decision, crew, transactions): the DDWV coordinator (default:
  `ddwv@gezc.org`); it must be a "send mail as" address of `GOOGLE_ADMIN_EMAIL`
- `DDWV_ERROR_EMAIL` recipient for error mails: failed Helios.js calls, transactions of the day already booked, missing DDWV tariff, mails that could not be sent, no roster (default: `ict@gezc.org`)
- `LOGGER_LEVEL` (default: `info`), `LOGGER_SERVER_URL` and `LOGGER_API_KEY` (Seq), `INSTANCE` (default: `Local`)
- `MQTT_BROKER_URL`, `MQTT_USERNAME`, `MQTT_PASSWORD` MQTT broker, only for the heartbeat (no value: no heartbeat)
- `PORT` port of `GET /Health` and the objection page (default: `3000`, `0` disables both)

## Heartbeat and health

With `MQTT_BROKER_URL` helios_ddwv sends a heartbeat on `gezc/heartbeat/helios_ddwv/<INSTANCE>` (retained, with Last
Will): after startup, every minute and after every ERROR in the log (`src/mqtt`, Helios handleiding 7.6). It does not
subscribe to Helios.js messages. `GET /Health` on `PORT` returns the latest heartbeat message: HTTP 200 if
`STATUS_GOED`, otherwise 503, also without MQTT (`health.server.ts`, handleiding 7.8). The Docker image uses it as
`HEALTHCHECK`.

## Inloggen bij Helios.js

helios_ddwv logt bij Helios.js in met een privésleutel, niet met een wachtwoord: het ondertekent een verklaring van een minuut
en krijgt daarvoor een access token van 15 minuten (`Login/Systeem`). Iedere 10 minuten wordt opnieuw ingelogd. Krijgt een
aanroep toch een 401, dan wordt opnieuw ingelogd en de aanroep één keer herhaald. Een zo opgeloste 401
geeft geen foutmail naar `DDWV_ERROR_EMAIL`, een mislukte login wel.

De sleutel maak je op de server van Helios.js (handleiding 10.0): `docker exec helios sleutel maak <inlognaam> >
helios-sleutel.pem`. Zet de plek van het bestand in `HELIOS_SLEUTEL_PATH`; het hoort niet in git.

## Run locally

```bash
npm install
npm run start:dev
```

## Build

```bash
npm run build
npm start
```

## Test

```bash
npm test
```

Tests against a fake Helios.js api:

- `test/login-sessie.test.ts`: login, reuse of the session, 401 → refresh → retry, re-login, token refresh
- `test/workflow.test.ts`: the DDWV workflow (roster via `GetObjects`, `GUID` when saving, no error mail when tomorrow has
  no daginfo yet, club day selection on `LIDTYPE_ID`, one crew mail per person, continue after a failed mail, HTML
  escaping). The fake api rejects unknown query parameters and body fields, and `ID`/`DATUM` instead of `GUID`, like
  Helios.js does (whitelist + forbidNonWhitelisted).
- `test/transacties.test.ts`: the DDWV transacties workflow: who pays what (winch launches, club day, passengers and
  the minimum, registrations without `VOORAANMELDING`), only on a DDWV day, no double booking, missing tariff. The fake
  api checks the body of `Transacties/SaveObject` like `CreateOperTransactieDto` (`BEDRAG` a decimal string).
- `test/facturen.test.ts`: invoicing: 3 days after the mail, disputed and resolved transactions, older days, paging,
  failures

## Docker

```bash
docker build -t helios_ddwv .
```

`.env`, `helios.account.json` and the Google keys are not copied into the image (`.dockerignore`); pass them when
starting the container, for example with `--env-file .env` and a mounted Google key. The templates are in the image
(`/usr/src/app/templates`, the working directory is `/usr/src/app`), so the default `TEMPLATE_PATH` works.

## GitHub Actions

The included workflow builds and pushes a Docker image.
Set these repository secrets:

- `DOCKERHUB_USERNAME`
- `DOCKERHUB_TOKEN`

The image is pushed as `<DOCKERHUB_USERNAME>/helios_ddwv:latest` (linux/amd64 and linux/arm64). Until
December 2026 the application and image were called `ddwv_beslissing`.

## Starting cron jobs by hand

```bash
docker exec helios_ddwv cron list                               # all jobs
docker exec helios_ddwv cron run transacties --datum 2026-06-17
```

Locally, while the application is running: `npm run cron -- list`. The job runs as if it is `--datum` (default today), so `transacties` books the day before. It uses a Unix socket inside the container, no port (`src/cron`). For a new job use `@Cronjob` instead of `@Cron` and add it to the manual (4.7).
