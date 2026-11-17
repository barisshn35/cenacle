# ADR 0060: Administrative roles

Status: accepted (2026-11-17).

## Context

The system console (ADR 0037) is all or nothing: `users.is_admin` opens every
page and every change. Organizations give parts of it to others: a help desk
that signs people out, auditors who read the audit log, a privacy officer who
exports and erases people's data, people who only look. ADR 0037's permission
schemes are about what roles may do inside a workspace and stay as they are.

## Decision

- **Permissions** of the system console, derived from its endpoints:
  `console.view` (read the overview, people, workspaces, bots and settings),
  `users.sessions`, `users.data` (export and erase people's data),
  `workspaces.create`, `bots.manage`, `settings.manage` (banner, terms, texts,
  notifications, sounds, mail server, assistants, web app, federation),
  `security.manage` (session policy, end-to-end escrow key, information
  barriers) and `audit.manage` (the audit log, its export and stream). Reading
  a setting needs `console.view` or the permission that changes it.
- **Roles** are sets of these permissions. Three are built in — Viewer, User
  manager, Compliance officer — with a fixed name and permissions; instance
  administrators make up to 50 more. A role is held by people and by everyone
  in a directory group. Directory groups come only from Cenacle ID at sign-in
  (and an administrator's rename), the same trust as the directory's
  administrator filter that sets `is_admin`.
- **Instance administrators** (`users.is_admin`, unchanged) hold every
  permission and alone manage roles: no role can give itself or anyone else
  more. Someone who is not an instance administrator cannot act on a person
  who administers (an instance administrator or a holder of any role): signing
  them out, exporting or erasing their data. The administration networks of
  the session policy hold for every role.
- One check for all of it (`auth.RequireAdmin`), used by every console
  endpoint in both the chat and the session handlers. The session lists the
  user's permissions (`admin`) and whether they are an instance administrator
  (`system_admin`); `create_workspaces` now follows `workspaces.create`.
- Role changes are audited (`instance.admin_role_changed`, with permissions,
  people and groups). A person's roles are in their data export; erasing a
  person takes their roles away.

## Consequences

- One query per console request by someone who is not an instance
  administrator, and one per session read.
- The web app shows the console to instance administrators as before; pages
  for each permission come with G6. Until then a role works through the API.
- Migration 00084 seeds the built-in roles; nothing changes for existing
  administrators.
