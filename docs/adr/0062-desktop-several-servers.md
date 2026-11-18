# ADR 0062: Several servers in the desktop app

Status: accepted (2026-11-18).

## Context

ADR 0033 pairs the desktop app with one server, and its security rests on that: the
session token goes only to the paired server, the bridge answers only its top-level pages,
Cenacle ID is the one its sign-in redirected to. People who work with more than one
organization (consultants, shared services, a test and a production server) had to switch
by forgetting one server and pairing with another, losing its session and data each time.

## Decision

- **Up to 10 servers, each apart.** Every server has its own persistent partition (pages'
  storage, drafts, cache), its own partition for its Cenacle ID's pages, its own encrypted
  token file and its own Cenacle ID origin. A request carries a token only when it goes to
  its own server, from its own partition; the bridge answers a page only when it is the
  top-level page of a server's window and at that server's origin. Partition and file names
  come from a hash of the origin and are never read from `config.json`.
- **One window per server.** All of them load when the app starts, so notifications and
  unread counts come from every server; one is shown and the others are hidden behind it at
  the same place and size. A hidden server does not open its sign-in window: it signs in
  when it is shown. A server that is offline in the background retries quietly; the offline
  page appears when it is shown. One renderer per server is the price (about 100–150 MB
  each); ten is the limit.
- **The list stays with the app.** A server's pages never learn which other servers are
  paired (that would tell one organization about the person's others). The page offers a
  button (`showServers`, given only a point) and the app shows its own native menu there:
  the servers with their unread counts, and Add a server. The tray menu has the same. The
  bridge adds `addServer` (the pairing page, with Back) and `removeServer` (this server
  only: sign out, delete its data, forget it). `changeServer` keeps its meaning for web apps
  before 1.0: remove this server, then pair with another.
- **What the person sees across servers.** Notifications carry the server's host when more
  than one is paired; the taskbar and tray count is the sum. A `cenacle://open/…` link opens
  at the server shown, or at the one a `server=<host>` parameter names; a host that is not
  paired opens nothing.
- **Updates** come from the organization's server (policy) or else the first server paired,
  so switching servers never changes where the app updates from.
- **Policy.** With `LockServer` the organization's server is the only one: other servers'
  tokens and data are removed at start, and none can be added. Without it, the policy's
  server is paired at the first start, as before.
- **Upgrade.** The server of an app before 1.0 keeps its partition (`persist:cenacle`), its
  Cenacle ID partition and `session.bin`, so the update signs nobody out.

## Consequences

- `config.json` changes shape (`servers`, `active`); an older app reading it would find no
  server and ask to pair. Downgrades are not supported for the desktop app.
- Server switching by keyboard is the native menu's (the bar's button, then arrow keys); no
  global shortcut is taken.
