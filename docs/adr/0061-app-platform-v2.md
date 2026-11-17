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

### OAuth 2.0 apps

- **Why the chat server, not Cenacle ID.** ADR 0002 left Cenacle ID without a
  consent screen for third-party clients; that still holds. Cenacle ID says
  who people are; the chat API honours only the chat server's own opaque
  tokens (ADR 0004), so an IdP-issued token could not reach it without an
  exchange step, and what an app may do (scopes, revocation, the deny list) is
  the chat server's to decide. The chat server is therefore the authorization
  server of its own API, as it is the relying party of Cenacle ID.
- **Registration**: administrators with `bots.manage` register up to 100 apps
  (System console → Apps): name, description, homepage, 1–10 exact redirect
  addresses (https; http only to this computer — `localhost`, `127.0.0.1`,
  `[::1]`, any port, RFC 8252; or a native app's reversed-domain scheme; never a
  fragment), the scopes it may ask for, and whether it keeps a secret
  (`cnc_`, shown once, stored hashed, rotatable). Public apps (on people's
  computers and phones) have no secret and prove themselves with PKCE alone.
  The client id is the app's id. Disabling or deleting an app stops its tokens.
- **Profile (RFC 9700)**: authorization code only, PKCE with S256 for every
  app, exact redirect matching. `GET /api/oauth/authorize` checks the request
  first: an unknown app or a foreign redirect address shows an error page and
  is never redirected to; other mistakes go back to the app. The checked
  request is kept server-side for 10 minutes and the person answers it on the
  web app's consent page (`/oauth/consent`), which names the app, what it asks
  for and where the browser goes back to. The answer is a same-origin,
  cookie-authenticated POST and can be given once. Codes last a minute, are
  bound to the app, the redirect address and the PKCE challenge, and are spent
  on first use, even with a wrong verifier. Answers carry `iss` (RFC 9207).
- **Tokens**: `POST /api/oauth/token` (form; secret by HTTP Basic or the form)
  gives an access token (`cno_`, an hour) and a refresh token (`cnr_`, 90
  days). Each refresh token is used once and gives a new pair; using a spent
  one again ends the grant with all its tokens (someone else holds a copy).
  `POST /api/oauth/revoke` (RFC 7009) ends an access token, or with a refresh
  token the whole grant. Tokens carry the scopes the person allowed, narrowed
  to what the app may still ask for.
- **People** see the apps they allowed in Settings → Connected apps and take
  their access away; erasure removes their grants. Allowing, disconnecting
  (by the person, the app or reuse detection) and every change of an app are
  audited. Guests do not allow apps.
- Browser-only apps (calling the token endpoint from a page) are not
  supported: the endpoints send no CORS headers.

### Socket mode

- A switch per bot (`bots.socket_mode`, changed by the people who manage the
  bot, audited). In socket mode the bot connects to `GET /api/socket` with a
  bot token holding `messages:read` (no ticket: programs send the header; the
  bot token itself authenticates the upgrade) and receives its events, slash
  commands and interactions there; its addresses become optional and are never
  called. Pages of other sites are refused by their `Origin`.
- **Events** keep using the delivery log (ADR 0014): the HTTP sender skips
  socket-mode bots, and each connection claims its own bot's due deliveries
  every second (`FOR UPDATE SKIP LOCKED`, so replicas of a bot share them).
  An event not acknowledged within a minute is sent again, up to the usual 8
  attempts. Polling one indexed query per connected bot per second is cheap at
  this scale and needs no change to the event fan-out.
- **Commands and interactions** keep their 10-second answer: the request goes
  into a Valkey list of the bot, any instance holding one of its connections
  takes it, and the answer comes back through a Valkey list of the request,
  so the person's request and the bot's connection may be on different
  instances. A connection refreshes a presence key every 10 seconds (30-second
  lifetime); without one a request fails at once. Only the connection a request
  was sent on may answer it. HMAC signatures are not used over the socket: the
  bot token authenticates the connection.
- Every minute a connection checks that its token is usable, its bot enabled
  and in socket mode, and closes with 4003 otherwise.
- The Go and Python SDKs stay standard-library only (ADR 0036); neither
  standard library has a WebSocket client, so socket mode is documented as a
  protocol (`docs/integrations`) and not wrapped by the SDKs for now.

## Consequences

- Migrations 00085 (personal tokens), 00086 (OAuth apps) and 00087 (socket
  mode), reversible. Rolling 00087 back leaves socket-mode bots without
  addresses: their commands fail and their events retry until they fail.
- Scripts written against the bot API's address set work with a personal token
  as well; they act as the person, so what they post carries the person's name.
