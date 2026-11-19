# ADR 0063: Drafts kept on the server

Status: accepted (2026-11-18).

## Context

Since v0.4 a composer keeps its unsent text in the browser's IndexedDB
(`packages/core/src/drafts.ts`), per channel and per thread. It survives reloads and crashes, but not a change of
device: what was started on a laptop is not there on the phone or in the desktop app, and
there is no place that lists the drafts one has left.

## Decision

- **Drafts are kept on the server too.** Table `drafts` (migration 00089): one row per
  person, channel and thread (`root_id` NULL for the channel itself), at most 4000
  characters like a message, at most 500 per person (beyond that a draft stays on the
  device: `too_many_drafts`). `GET /api/me/drafts`, `PUT`/`DELETE
/api/me/drafts/{channel_id}?root_id=`. Only people signed in to Cenacle use them: bots,
  assistants and tokens do not.
- **The device stays first.** The composer shows and saves the device's copy as before,
  and sends the text to the server 1.5 seconds after typing stops (at once when the text is
  gone, e.g. sent) and when the composer goes away. On opening, the server's copy replaces
  the device's when it is newer and nothing has been typed meanwhile; a copy the server held
  and no longer holds was sent or thrown away on another device and goes from this one too.
  Offline, the device's copy is kept and goes up with the next change. Last write wins: two
  devices typing in the same box at the same time is not merged.
- **Never for encrypted channels.** The client keeps their drafts nowhere (as before) and
  the server refuses them (`encrypted_channel`).
- **Only where one may still send.** Drafts are listed only for channels the person is a
  member of that are neither encrypted nor archived; a thread draft needs a thread root in
  that channel. The periodic clean-up deletes drafts of channels the person left or that
  were encrypted or archived since; channels and thread roots that go take their drafts
  with them.
- **The administrator decides.** `instance_settings.synced_drafts_enabled` (on by default,
  System console → Security → Drafts, `PUT /api/admin/drafts`, audit
  `draft.policy_changed`). Turning it off deletes every draft on the server in the same
  transaction; devices keep their own copies, and the API then refuses drafts
  (`drafts_off`).
- **No real-time events.** Drafts change on every pause in typing; publishing each change
  would load the outbox and the event stream for little gain. Devices read the list when the
  Drafts view or a composer opens (cached for 30 seconds).
- **The Drafts view** (`/drafts`) lists the drafts of the active workspace with a second tab
  for scheduled messages and reminders; the sidebar shows it with a count while there are
  drafts.
- **Privacy.** Drafts are in the person's data export and are deleted when the person is
  erased (as are assistants' drafts, which were missing from both).

## Consequences

- Text a person has not sent is now stored on the server. The privacy page says so, and an
  installation that does not want it turns the setting off.
- Compliance exports, retention and legal holds cover messages, not drafts: a draft is not
  a communication until it is sent.
