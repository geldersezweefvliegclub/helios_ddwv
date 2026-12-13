# helios_ddwv

NestJS background worker that mirrors the structure of the reference `helios2email` project and implements the logic from `ddwv.beslissing.php`.

## What it does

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
recipients.

## Helios.js account

The account (`HELIOS_USERNAME`) has the member type (lidtype) **Systeem account** and no additional role: Helios.js
does not restrict a systeem account in its data checks (like the beheerder), so it may update the rooster and gets all
member types from `Leden/GetObjects`. Which endpoints it may call is set in the Helios.js permission table
(ref_permissie) for lidtype Systeem account (a systeem account does not get the implicit role Iedereen); all endpoints
below are added for lidtype Systeem account by the Helios.js migration `20261210120000_systeem_account`. Endpoints used:
`Rooster.GetObjects`, `Rooster.UpdateObject`, `AanwezigLeden.GetObjects`, `Daginfo.GetObjects`, `Daginfo.AddObject`,
`Daginfo.UpdateObject`, `Diensten.GetObjects`, `Leden.GetObjects`.

## Project structure

This project intentionally follows the same structure style as the uploaded reference zip:

- `.github/workflows/`
- `templates/`
- `src/google/`
- `src/helios/`
- `src/common/`
- `src/ddwv_beslissing/`

## Configuration

All configuration comes from environment variables, read from `.env` (copy `.env.example` to `.env` and fill it in).
`helios.account.json` and `HELIOS_CREDENTIAL_FILE` are no longer used.

Required environment variables:

- `HELIOS_URL` url of the Helios.js api
- `HELIOS_USERNAME`, `HELIOS_PASSWORD` account of this integration in Helios.js (lidtype Systeem account)
- `GOOGLE_CREDENTIALS_PATH` path to the Google service account JSON key; a missing or invalid key stops the
  application at startup (unless `VERZENDEN_EMAIL=false`)
- `GOOGLE_ADMIN_EMAIL` account on whose behalf the e-mail is sent

Optional environment variables:

- `TEMPLATE_PATH` folder with the HTML templates and `gezc-logo.png` (default: `./templates`)
- `VERZENDEN_EMAIL` (`false` disables sending and logs instead)
- `CRON_DDWV_BESLISSING` (default: `0 21 * * *`)
- `CRON_TIMEZONE` (default: `Europe/Amsterdam`)
- `DDWV_ERROR_EMAIL` recipient for error mails: failed Helios.js calls, mails that could not be sent, no roster (no value: no error mails)
- `LOGGER_LEVEL` (default: `info`), `LOGGER_SERVER_URL` and `LOGGER_API_KEY` (Seq), `INSTANCE` (default: `Local`)
- `MQTT_BROKER_URL`, `MQTT_USERNAME`, `MQTT_PASSWORD` MQTT broker, only for the heartbeat (no value: no heartbeat)
- `HEALTH_PORT` port of `GET /Health` (default: `3000`, `0` disables it)

## Heartbeat and health

With `MQTT_BROKER_URL` helios_ddwv sends a heartbeat on `gezc/heartbeat/helios_ddwv/<INSTANCE>` (retained, with Last
Will): after startup, every minute and after every ERROR in the log (`src/mqtt`, Helios handleiding 7.6). It does not
subscribe to Helios.js messages. `GET /Health` on `HEALTH_PORT` returns the latest heartbeat message: HTTP 200 if
`STATUS_GOED`, otherwise 503, also without MQTT (`health.server.ts`, handleiding 7.8). The Docker image uses it as
`HEALTHCHECK`.

## Inloggen bij Helios.js

helios_ddwv blijft ingelogd bij Helios.js, net als de starttoren (Pegasus). De eerste workflow logt in met
`HELIOS_USERNAME` en `HELIOS_PASSWORD` (Login/Login); volgende workflows hergebruiken die sessie. Iedere 10 minuten
wordt het access token vernieuwd met het refresh token (Login/refresh). Krijgt een aanroep toch een 401, dan wordt
het token vernieuwd en de aanroep opnieuw verstuurd; alleen als vernieuwen niet lukt wordt opnieuw ingelogd. Een zo
opgeloste 401 geeft geen foutmail naar `DDWV_ERROR_EMAIL`, een mislukte login wel.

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
