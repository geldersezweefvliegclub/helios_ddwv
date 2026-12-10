# helios_ddwv

NestJS background worker that mirrors the structure of the reference `helios2email` project and implements the logic from `ddwv.beslissing.php`.

## What it does

Every run it:

1. Logs into Helios.
2. Reads tomorrow's roster (`Rooster/GetObject`).
3. Stops immediately when tomorrow is not a DDWV day.
4. Reads all registrations for tomorrow (`AanwezigLeden/GetObjects`).
5. Calls `DDWV/ToetsingDDWV` with the roster body hash.
6. Emails all registered pilots with the correct decision:
   - `club`
   - `lieren`
   - `slepen`
   - `annuleren`
7. Emails crew for tomorrow's services, except on `club` days.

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
- `HELIOS_USERNAME`, `HELIOS_PASSWORD` account of this integration in Helios.js (role Systeem koppeling)
- `GOOGLE_CREDENTIALS_PATH` path to the Google service account JSON key
- `GOOGLE_ADMIN_EMAIL` account on whose behalf the e-mail is sent

Optional environment variables:

- `TEMPLATE_PATH` folder with the HTML templates (default: `.`; use `./templates`)
- `VERZENDEN_EMAIL` (`false` disables sending and logs instead)
- `CRON_DDWV_BESLISSING` (default: `0 21 * * *`)
- `CRON_TIMEZONE` (default: `Europe/Amsterdam`)
- `DDWV_ERROR_EMAIL` recipient for API error mails (no value: no error mails)
- `LOGGER_LEVEL` (default: `info`), `LOGGER_SERVER_URL` and `LOGGER_API_KEY` (Seq), `INSTANCE` (default: `Local`)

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

Tests the Helios.js login (login, reuse of the session, 401 → refresh → retry, re-login, token refresh) against a fake
Helios.js api (`test/login-sessie.test.ts`).

## Docker

```bash
docker build -t helios_ddwv .
```

`.env`, `helios.account.json` and the Google keys are not copied into the image (`.dockerignore`); pass them when
starting the container, for example with `--env-file .env`, a mounted Google key and `TEMPLATE_PATH=./templates`.

## GitHub Actions

The included workflow builds and pushes a Docker image.
Set these repository secrets:

- `DOCKERHUB_USERNAME`
- `DOCKERHUB_TOKEN`

The image is pushed as `<DOCKERHUB_USERNAME>/helios_ddwv:latest` (linux/amd64 and linux/arm64). Until
December 2026 the application and image were called `ddwv_beslissing`.
