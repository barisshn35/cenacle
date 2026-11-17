# ADR 0061: App platform v2 — personal tokens, OAuth apps and socket mode

Status: accepted (2026-11-17).

## Context

Programs reach Cenacle in three ways today: bots act as themselves with bot
tokens (ADR 0012, 0014, 0036), assistants read for one person over MCP
(ADR 0056), and people use the apps. Missing are a person's own scripts and
tools calling the API as them, third-party apps acting for people who allow
them, and bots that cannot take requests from Cenacle (behind a firewall or
NAT, on a laptop, in an air-gapped network without a way in).

## Decision

### Delegated tokens

Personal access tokens and OAuth access tokens are **delegated tokens**: they
act as their person on the REST API and share one set of rules.

- **Scopes**: `read` (GET and HEAD only) and `write` (every request a token may
  make; it implies `read`).
- **Never**: signing in or out, sessions, tokens and authorized apps,
  assistants, encryption keys (`/e2e/`), calls (a call belongs to a device's
  session), bot management, the real-time connection, accepting terms or
  invitations, exporting all of one's data, and the administration. Instance
  administration is refused in `auth.RequireAdmin` for every token (bot,
  assistant or delegated), not only under `/api/admin`, so a leaked token of an
  administrator does not administer. Workspace owners' and admins' rights in
  their workspaces are theirs and stay usable, like the apps' own.
- A token works while its person is active and not a guest (directory guests,
  guest-link people, people of federated servers); deactivating a person stops
  their tokens at once, erasure revokes them.

### Personal access tokens

- **Off until allowed**: administrators with `security.manage` allow them
  (System console → Security). Turning them off stops every one at once.
- A person makes up to 20 in Settings → API tokens, named, `read` or
  `read`+`write`, for 7, 30, 90 or 365 days (no token lasts forever). A token
  starts with `cnu_` (secret scanners and logs recognise it), carries 256 random
  bits, is shown once and stored as a SHA-256 hash; the person sees when each
  was last used and revokes it. Making and revoking are audited; the privacy
  export lists them without their hashes.

## Consequences

- Migration 00085 (personal tokens), reversible.
- Scripts written against the bot API's address set work with a personal token
  as well; they act as the person, so what they post carries the person's name.
