# ADR 0068: Canvases written together

Status: accepted (2026-12-04). Supersedes decision 2 of ADR 0027 (one editor at a time).

## Context

A canvas (ADR 0027) is Markdown edited by one person at a time: editing takes a two-minute
turn and a save over a newer version is refused. ADR 0058 added shared documents (Yjs in the
clients, the server keeping the updates in order) and left the editor binding to this
decision. Teams also asked to comment on a canvas and to get back an earlier text.

## Decision

### The editor: Markdown in a shared text

- A canvas stays **Markdown**. Its shared document holds one Yjs text (`body`) with the
  Markdown itself, edited in **CodeMirror 6** bound with `y-codemirror.next` (all MIT; loaded
  only when someone edits). The others' cursors and selections show with their names.
- Why not a rich-text (ProseMirror/TipTap) document: the canvas would have to be converted
  to and from Markdown on every snapshot, and that conversion loses what it does not model
  (tables, raw HTML, odd lists). With the Markdown as the shared text, the text the server
  keeps is exactly what people wrote, so search, DLP, AI, export and the read view stay as
  they are. A toolbar (headings, bold, italic, lists, checklists, quote, code, link, table)
  writes the Markdown for those who do not know it, and the preview shows the result. The
  message composer is not changed by this.
- The read view renders the shared text live, so readers see edits as they happen.

### Server

- Every canvas has a shared document (`canvases.doc_id`); migration 00094 makes one for each
  existing canvas. Its text is filled from the saved body by the first editor who opens it:
  `POST /api/docs/{id}/updates` with `first: true` is accepted only while the document has no
  update at all (under the document's lock), so two people opening it at once cannot write
  the text twice; the second loads what the first wrote.
- Each snapshot of a canvas's document writes its text to `canvases.body`, raises
  `version` and tells the channel (`canvas.updated`, without the body). Search, AI, DLP,
  legal hold and data export keep reading `canvases.body`: they see a canvas as of its
  latest snapshot (taken at least every five minutes of editing, ADR 0058). Who changed it
  last and when is kept as updates come in, at most every ten seconds per person.
- DLP (ADR 0059) checks a canvas's text at each snapshot, as for every shared document: what
  people type has already reached the others by then, so a blocking rule cannot refuse it
  and records an incident like a flagging rule (only for new finds). This is weaker than the
  refusal a one-person save allowed; it is the price of writing together, and the
  incidents reach the compliance officers within minutes. A replace through the API
  (below) is still refused by a blocking rule.
- A canvas may now hold up to 200,000 characters (was 50,000); the editor stops there. If
  people typing at the same moment go past it, the document keeps everything and the
  canvas's kept text (search, AI) is its first 200,000 characters.
- `PUT /api/canvases/{id}` (apps, scripts) **replaces** the text: the canvas gets a new, empty
  document filled from the new body by the next editor, the old document's versions move to
  the new one, and people editing at that moment reload it. `version` guards it as before
  (409 `canvas_changed`). The turn endpoints are removed.
- Restoring a version is an ordinary edit made by the restorer's app (the whole text
  replaced by the version's text), so it merges with what others type and can itself be
  undone from the history.

### Comments

- `canvas_comments`: a comment (up to 4,000 characters) on a canvas, optionally on a passage
  (the quoted text, up to 500 characters, and an anchor the client encodes from Yjs relative
  positions; the server does not read it), with replies one level deep. People who can post
  in the channel comment; authors edit and delete their own, channel managers delete any,
  anyone who can comment resolves or reopens a thread.
- Comments go through the channel's content rules like messages (ADR 0059): a rule that
  blocks refuses the comment, one that flags records it. They go with the canvas, are kept
  under legal hold with the channel's messages and are in their authors' data export.
  `canvas.comments` tells the channel's members to reload them. Mentions in comments are not
  notified yet.

## Consequences

- Up to the next snapshot (at most five minutes of editing), search and AI see the previous
  text; the canvas's readers and editors always see the live one.
- A replace through the API discards edits not yet sent by people editing at that moment;
  the API documents it.
- Rolling back migration 00094 keeps every canvas's latest text but drops the shared
  documents, their versions and the comments, and cuts canvases longer than 50,000
  characters.
