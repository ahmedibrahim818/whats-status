# Security and data boundaries

## Public source

This repository contains application code, generic configuration templates and
synthetic test fixtures. It intentionally excludes all runtime data, credentials,
contact lists, uploaded media, saved captions/schedules, hosting identifiers,
private deployment records and historical logs. Generated bundles are not tracked.
The public-source checker and .gitignore reduce accidental inclusion; review
every staged change before publishing.

## Runtime data on your own instance

Contacts, status media/captions, schedules and publication receipts are retained
in your own storage. The application does not implement a chat browsing API or
chat-message database. It disables full/recent history downloads and ignores
private/group chat JIDs in the SDK. Protocol synchronization can still handle
transient data inside the SDK. A linked device has broader platform permissions
than a status-only application; code restrictions do not narrow WhatsApp's own
permission model.

Cloudflare auth values are encrypted with a tenant/record-bound AES-GCM vault
using the host-provided AUTH_VAULT_KEY. Preserve the same key on updates and
backups; deliberate migration is required to rotate it. Do not add the key,
encrypted auth database or any linked session to the repository.

## Access controls

Cloudflare routing derives tenant identity from authenticated sessions. Account
creation is admin-only. Password changes/disabling accounts revoke sessions.
Passwords use salted PBKDF2-SHA256 compatible with the Worker runtime. Origin
checks, login throttling, HttpOnly/Secure/SameSite cookies and authenticated media
routes remain enabled. The local demo/server uses a single-password login.

A party controlling your hosting account can alter code and access runtime data.
Protect your hosting/GitHub accounts and scope deployment credentials. This
source review and test suite are not an independent penetration test or a
promise of vulnerability-free software.

## Reporting

Use GitHub's private vulnerability reporting when available. Do not post real
credentials, contact lists, session material, databases or personal logs in
public issues. Provide a minimal reproduction with synthetic data.
