# Wojod Status

An Arabic WhatsApp Status scheduler with independent media schedules and an
optional multi-account Cloudflare deployment. **This repository contains source
code and synthetic tests only.** Run your own instance with your own accounts,
secrets and storage. No hosted account or WhatsApp session is included.

## Features

- Images with individual captions and up to 12 publication times.
- Daily, one-time and weekly schedules, with Cairo daylight-saving handling.
- Prayer-based daily schedules: city/country or consented device location,
  calculation method, timezone, selected prayers and 0–180 minutes after adhan.
- A daily random collection of 2–10 uploaded images, each with its own caption.
  One image is chosen per day; repeats across days are possible.
- MP4 preview, duration/size checks and compression when required. Input limits:
  25 MiB and 30 seconds; normalized stored video is limited to 10 MiB.
- Pause, archive, restore, publication readiness checks and delivery receipts.
- WhatsApp phone-privacy synchronization, contact import and supported Android
  contact picker. Phonebook completeness requires the user's explicit choice.
- Optional Cloudflare account directory: administrator-created users, per-user
  storage, sessions and independent WhatsApp connections.
- Durable duplicate prevention and no automatic retry of uncertain sends.

The scheduler skips occurrences more than 10 minutes late. Prayer calculations
come from [AlAdhan](https://aladhan.com/prayer-times-api); your selected place is
sent to that service. Missing prayer timings block that publication. A saved
location remains fixed until edited. Fixed-time schedules use Africa/Cairo;
prayer schedules use the selected location's timezone.

## Local demo

Requires Node.js 24 or newer. FFmpeg/FFprobe dependencies target Linux x64;
other platforms must provide compatible executables via FFMPEG_PATH and
FFPROBE_PATH. Tests use synthetic contacts and fake connectors.

```sh
npm ci
cp .env.example .env
# Edit the ignored .env file with your own local password.
npm start
```

Open http://127.0.0.1:3000. With DEMO_MODE=true, publications are simulated.
The standalone server uses a single local password. Multi-user phone/password
login is provided by the Cloudflare account directory.

## Docker with your own domain

Set your own ADMIN_PASSWORD and DOMAIN in the ignored .env file, keep
DEMO_MODE=true for a simulation, then run:

```sh
docker compose up --build -d
```

Caddy terminates HTTPS and named volumes hold your own application data. For
real use, explicitly set DEMO_MODE=false and link your own WhatsApp account.
The production password must satisfy the server's minimum-length validation.

## Cloudflare source and configuration

The cloudflare/ directory includes Worker, SQLite Durable Object and managed
Node runtime source. It contains **no existing account, namespace, application,
deployment identifiers, production URLs or secrets**. Configure your own
Cloudflare account and resources before deploying this code.

1. Run npm run build:cloudflare. Generated assets.js, bundle.js and
   build-info.json are ignored and must not be committed.
2. Copy cloudflare/deployment-metadata.example.json to the ignored
   cloudflare/deployment-metadata.json. Set your own PUBLIC_ORIGIN and the
   generated RUNTIME_VERSION.
3. In your own account provision SQLite Durable Objects for AccountDirectory
   and StatusAccount, with a container application attached to StatusAccount.
   Bind DIRECTORY and STATUS_ACCOUNT respectively. New installations need
   their own initial class migration; never reuse somebody else's IDs.
4. Configure ADMIN_PHONE, ADMIN_PASSWORD and AUTH_VAULT_KEY using Worker
   Secrets. Generate AUTH_VAULT_KEY as 32 random bytes encoded as base64. Preserve this key on every update: it protects stored sessions.
5. Upload the cloudflare/*.js ES modules using worker.js as the entrypoint and
   your own metadata. Keep existing secrets and namespaces when updating.

Cloudflare hosting, container setup and billing are configured separately in
your own account. Committing code here does not deploy or connect to any hosted
instance. There is no production deployment workflow in this repository.

## Development

```sh
npm run check:public
npm run check
npm test
npm run build:cloudflare
```

All test phone numbers, names, tokens, locations, passwords and media are
synthetic fixtures. Do not replace them with real user data. Future source
changes belong in this repository after the public-source check passes.

## Access and reuse

The repository is public: anyone can read, download and fork the MIT-licensed
code. A fork is an independent copy. Public visibility does not grant write
access to this repository; only the owner and explicitly authorized automation
can update it. No outside collaborators are needed. See LICENSE and SECURITY.md.

The application uses the unofficial Baileys library, not the official WhatsApp
Business API. Linking requires the WhatsApp account owner's action. Linked-device
permissions are broader than this application's intended status-only behavior.
