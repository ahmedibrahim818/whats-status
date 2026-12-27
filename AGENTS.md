# Working on this public repository

This repository is the canonical source for Whats Status. Save future authorized
code changes here as commits so the shared repository link always exposes the
latest published source. Verify the current branch and upstream before writing.

## Data boundary

Commit application source, synthetic tests and generic documentation only.
Never commit production data, contact exports, photos/videos, captions, schedules,
user records, sessions, QR/pairing codes, cookies, auth material, environment
files, access tokens, private keys, hosting account IDs, deployed URLs, resource
IDs, deployment receipts, real logs, database backups or previous private archives.
Use .env.example and cloudflare/deployment-metadata.example.json as templates.
Keep production values in the host's secret/configuration store. Do not fetch
production user data when doing ordinary source updates.

Generated bundles are build outputs and must remain ignored. If you add a new
source directory, review and extend scripts/check-public-source.mjs explicitly.

## Validation

Run npm run check:public, npm run check, npm test and npm run build:cloudflare.
Use fake connectors/demo mode for tests; never send a real WhatsApp status.
A code commit is not permission to change production accounts or schedules.
Do not add an automatic production deployment workflow without explicit approval.

## Repository access

Public visitors may read, download and fork this MIT-licensed code. Do not add
collaborators, deploy keys or third-party write access without explicit approval
from the repository owner. Only the owner decides what reaches the main branch.
