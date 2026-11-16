# ADR 0058: Shared documents edited together

Status: accepted (2026-11-16).

## Context

Canvases are edited by one person at a time (ADR 0027): editing takes a turn, and
a save over a newer version is refused. Teams expect to write together, see each
other's cursors and get back an earlier version. Whiteboards in calls, wiki
pages and AI drafts in canvases need the same base. ADR 0027 left real-time
co-editing for later because the server has no Go implementation of a CRDT we
can trust and maintain.

## Decision

- **Yjs in the clients, the server keeps order.** Documents are Yjs documents
  (MIT; with `y-protocols` and `lib0`, MIT) in the web and desktop apps. The
  chat server does not interpret Yjs: it stores each update as opaque bytes in
  order, numbered per document, and hands them out. No new service.
- **A document belongs to a channel** and has a kind (`canvas`, later `page`
  and `whiteboard`). Whoever reads the channel reads the document; whoever may
  post there edits it, unless its kind says otherwise. Not in encrypted
  channels (the server would read what members write).
- **Updates go by REST, come back by the event stream.** A client batches its
  changes (about every 150 ms) and posts them; the server stores them and
  publishes `doc.updated` (short-lived, to the channel's members) with the
  update inline when it is small, or only its number. A client that sees a gap
  in the numbers, reconnects or resyncs fetches what it missed. Yjs merges
  updates in any order and twice, so resending after an error is safe.
- **Presence (cursors, selections)** goes the same way as `doc.presence`, never
  stored, at most a few times a second per person.
- **Snapshots and versions.** The update log grows until a client folds it into
  a snapshot: the whole document as one update, with its plain text (for search,
  export and AI) and the number of the last update it contains. The server keeps
  each snapshot as a version (the latest 50, and for 30 days), deletes the
  folded updates, and refuses new updates when the log passes its limit without
  a snapshot. A snapshot cannot be checked by the server; whoever may edit could
  equally erase the text by hand, and every version can be restored.
- **Limits**: 64 KiB per update, 8 MiB per snapshot, 5,000 updates or 8 MiB of
  log before a snapshot is required, 20 posts a second per person and document.
- Documents go with their channel. Legal hold keeps every version; a person's
  data export has the versions they made (text, not the Yjs state).
- Presence and updates are short-lived events: only the channel's members get
  them, and a client not showing the document ignores them.

## Consequences

- The editor binding (rich text or Markdown) is chosen when canvases move to
  shared documents (phase 3, G38); this ADR is the transport and storage.
- The server cannot read a document without a snapshot's text: search and AI
  see a document as of its latest snapshot (taken at least every few minutes of
  editing).
