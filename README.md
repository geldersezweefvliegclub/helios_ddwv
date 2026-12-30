# helios_ddwv

Achtergronddienst (NestJS) voor de DDWV vliegdagen (doordeweeks vliegen): gaat de dag door, wat kost het, en de factuur.

De volledige beschrijving staat in de [handleiding van Helios.js, 10.5](https://geldersezweefvliegclub.github.io/Helios.js/540-ddwv.html).

## Wat doet helios_ddwv

| Onderdeel | Wanneer |
|---|---|
| **Beslissing**: gaat de DDWV dag van morgen door, met mail aan de vliegers en de crew | Iedere avond om 21:00 |
| **Transacties**: de kosten per vlieger boeken in Helios, met een mail aan het lid | Om 23:45 op de dag na de vliegdag |
| **Bezwaar**: webpagina waarop een lid bezwaar maakt tegen de kosten | Via de link in de mail |
| **Facturen**: de transacties laten factureren in e-Boekhouden (door helios-sync) | Iedere dag om 17:00, vanaf 3 dagen na de mail |

De technische beschrijving hieronder, vanaf *What it does*, is in het Engels.

## Beginnen: de ontwikkelomgeving

**Nodig:** Git, Node.js 24 en een werkende Helios.js op je eigen computer, met de database en de MQTT broker in Docker. Hoe je
die opzet staat in de handleiding: [ontwikkelomgeving (3)](https://geldersezweefvliegclub.github.io/Helios.js/030-ontwikkelen.html) en [Helios.js starten (5)](https://geldersezweefvliegclub.github.io/Helios.js/050-starten.html).

1. **Haal de code op en installeer:**

   ```bash
   git clone https://github.com/geldersezweefvliegclub/helios_ddwv.git
   cd helios_ddwv
   npm install
   ```
2. **Maak een account voor de koppeling** in je eigen Helios: een lid met de inlognaam `helios_ddwv` en het lidtype
   *Systeem account*. Een wachtwoord is niet nodig.
3. **Maak een sleutel.** Lokaal draait Helios.js niet in Docker, dus voer dit uit in de map van **Helios.js**:

   ```bash
   (umask 077; npm run -s sleutel -- maak helios_ddwv "mijn computer" > ../helios_ddwv/helios-sleutel.pem)
   ```

   De `-s` is nodig, anders komt er ook tekst van npm in het bestand. Gebruik op Windows Git Bash, want PowerShell kan het
   bestand in een andere tekencodering opslaan.
4. **Maak de instellingen.** Kopieer `.env.example` naar `.env` en pas minimaal dit aan:

   ```ini
   HELIOS_URL=http://localhost:3000/
   HELIOS_USERNAME=helios_ddwv
   HELIOS_SLEUTEL_PATH=./helios-sleutel.pem
   MQTT_BROKER_URL=mqtt://localhost:1883
   GOOGLE_ADMIN_EMAIL=helios@example.org
   BEZWAAR_URL=http://localhost:3012/ddwv/bezwaar
   GOOGLE_CREDENTIALS_PATH=./google-sa.json
   PORT=3012
   ```

   Helios.js gebruikt zelf poort 3000. Geef de koppeling daarom een andere poort, hier 3012.
5. **Google service account** (voor het versturen van e-mail): zet de JSON sleutel op de plek van
   `GOOGLE_CREDENTIALS_PATH`. Die krijg je van de beheerder van Google Workspace.
6. **Start de applicatie.** Die herstart vanzelf na een wijziging in de code:

   ```bash
   npm run start:dev
   ```
7. **Controleer.** In het logbestand staat `Ingelogd bij Helios` (met `LOGGER_FILE_DIR` en `LOGGER_FILE_LEVEL=verbose`), en
   [http://localhost:3012/Health](http://localhost:3012/Health) geeft HTTP 200. Lukt het inloggen niet, dan is dat 503 en staat de
   reden in de log van Helios.js.

> **Let op.** `NODE_ENV=development` houdt alleen de e-mail tegen; die komt als HTML bestand in `./mail-log/`. De beslissing, de transacties
> en de facturen worden **wel** in Helios vastgelegd. Laat `HELIOS_URL` daarom naar je eigen Helios.js wijzen, niet naar productie.

Testen en bouwen:

```bash
npm test
npm run build
```

## Inloggen met een sleutel

helios_ddwv logt bij Helios.js in met een **privésleutel**, niet met een wachtwoord (`private_key_jwt`, zie de
[handleiding, 10.0](https://geldersezweefvliegclub.github.io/Helios.js/345-koppelingen-sleutel.html)).

- **Hoe het werkt.** De koppeling ondertekent met zijn privésleutel een verklaring die een minuut geldig is. Helios.js
  controleert die met de publieke sleutel en geeft een access token van 15 minuten. Iedere 10 minuten, en na een 401, logt de
  koppeling opnieuw in.
- **Waarom.** De sleutel zelf gaat nooit over het netwerk en Helios.js bewaart alleen de publieke helft. Een gelekte sleutel
  trek je in zonder dat de andere koppelingen er last van hebben.
- **Eén sleutel per koppeling.** De sleutel hoort bij het account in `HELIOS_USERNAME`, met het lidtype *Systeem account*.
  Gebruik per omgeving (ontwikkeling, test, productie) een andere sleutel.

**Maken**, op de server van Helios.js. De container heet hier `helios`, in het compose voorbeeld van de handleiding `dev-helios`:

```bash
(umask 077; docker exec helios sleutel maak helios_ddwv "omschrijving" > helios-sleutel.pem)
```

Helios.js toont de privésleutel één keer en bewaart hem niet. Door `>` komt hij in een bestand op de server, niet in de
container. Zet de plek van dat bestand in `HELIOS_SLEUTEL_PATH`.

**Bekijken, vervangen en intrekken:**

```bash
docker exec helios sleutel lijst                       # eerst de ingetrokken, daarna de actieve sleutels
docker exec helios sleutel intrekken <kenmerk>         # werkt direct
docker exec helios sleutel opruimen                    # alle ingetrokken sleutels definitief verwijderen
```

Een account mag twee actieve sleutels hebben, zodat je kunt vervangen zonder onderbreking: maak een nieuwe, zet die op de plek
van de oude en trek daarna de oude in.

> Zet de privésleutel nooit in git, in een image, in een e-mail of in een chat. `*.pem` staat in `.gitignore` en `.dockerignore`.

## Docker

De image `gezc/helios_ddwv:latest` staat op Docker Hub en wordt bij iedere push gebouwd. Voorbeeld van een `docker-compose.yml`:

```yaml
services:
  helios_ddwv:
    image: gezc/helios_ddwv:latest
    container_name: helios_ddwv
    restart: unless-stopped
    env_file: .env                 # de overige instellingen, zie .env.example
    environment:
      HELIOS_URL: "http://helios:3000/"
      HELIOS_USERNAME: "helios_ddwv"
      HELIOS_SLEUTEL_PATH: "/data/helios-sleutel.pem"
      GOOGLE_CREDENTIALS_PATH: "/data/google-sa.json"
      MQTT_BROKER_URL: "mqtt://mosquitto:1883"
      INSTANCE: "Productie"
      MAIL_LOG_DIR: "/data/mail-log"
    volumes:
      - ./helios-sleutel.pem:/data/helios-sleutel.pem:ro
      - ./google-sa.json:/data/google-sa.json:ro
      - ./mail-log:/data/mail-log
    networks: [backend, proxy]

networks:
  backend:                         # hierin draaien Helios.js en de MQTT broker
    external: true
  proxy:                           # hierin draait Nginx Proxy Manager
    external: true
```

- **Eerst de bestanden, dan starten.** Maak `helios-sleutel.pem`, `google-sa.json` en `.env` voordat je
  de container start. Bestaat een bestand niet, dan maakt Docker op die plek een lege map en werkt de koppeling niet. Hoe je dat
  herstelt staat in de [handleiding, 10.0.8](https://geldersezweefvliegclub.github.io/Helios.js/345-koppelingen-sleutel.html#overstappen).
- **Instellingen.** Begin op de server met een nieuwe kopie van `.env.example`, niet met de `.env` van je eigen computer.
- **E-mail.** In `.env.example` staat `NODE_ENV=development`: mail wordt dan niet verstuurd maar opgeslagen in `mail-log`. Zet voor
  productie `NODE_ENV=production`.
- **Namen.** `helios`, `mosquitto` en de netwerken zijn voorbeelden: gebruik de namen van je eigen installatie.
- **Controle.** `docker ps` toont `healthy` zodra de koppeling is ingelogd.

```bash
docker compose up -d
docker logs -f helios_ddwv
```

De bezwaarpagina moet via https bereikbaar zijn. Laat Nginx Proxy Manager het pad van `BEZWAAR_URL` ongewijzigd doorsturen naar
`http://helios_ddwv:3000`.

Een cron job met de hand starten:

```bash
docker exec helios_ddwv cron list
docker exec helios_ddwv cron run transacties --datum 2026-06-17
```

Een compleet voorbeeld met de database, Helios.js en alle koppelingen staat in de
[handleiding, 2.5](https://geldersezweefvliegclub.github.io/Helios.js/020-beginnen.html#compose). Zelf een image bouwen: `docker build -t helios_ddwv .`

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
- `LOGGER_FILE_DIR` (optional): directory for the log file `helios_ddwv.log` (at most 2 files of 10 MB), created if needed; `LOGGER_FILE_LEVEL` (default: `LOGGER_LEVEL`). `verbose` and `debug` only go to this file, never to the console or Seq
- `MQTT_BROKER_URL`, `MQTT_USERNAME`, `MQTT_PASSWORD` MQTT broker, only for the heartbeat (no value: no heartbeat)
- `PORT` port of `GET /Health` and the objection page (default: `3000`, `0` disables both)

## Heartbeat and health

With `MQTT_BROKER_URL` helios_ddwv sends a heartbeat on `gezc/heartbeat/helios_ddwv/<INSTANCE>` (retained, with Last
Will): after startup, every minute and after every ERROR in the log (`src/mqtt`, Helios handleiding 7.6). It does not
subscribe to Helios.js messages. `GET /Health` on `PORT` returns the latest heartbeat message: HTTP 200 if
`STATUS_GOED`, otherwise 503, also without MQTT (`health.server.ts`, handleiding 7.8). The Docker image uses it as
`HEALTHCHECK`.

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
