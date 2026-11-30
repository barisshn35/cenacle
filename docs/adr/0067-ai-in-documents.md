# ADR 0067: AI in canvases, files and workflows

Status: accepted (2026-11-30).

## Context

AI in Cenacle summarizes and answers from messages (ADR 0029) and, since ADR 0066, takes part
in conversations as agents. Much of a team's knowledge is not in messages, though: it is in
canvases (ADR 0027) and in the documents people share (PDF, Office, OpenDocument, text), whose
text the server already reads for search (ADR 0040). Workflows (ADR 0026)
move what people send through steps, but cannot turn a form's answers or a webhook's payload
into a readable message. This adds AI there, with the same rules as everywhere else: only for
people who accepted the AI notice, only from text they can read, shown only to them unless
they choose to use it.

## Decision

### Canvases

- `POST /api/canvases/{id}/ai` with `summarize` or `ask` (a question of up to 1,000
  characters) reads the canvas as saved; any member of its channel may ask. The answer is
  shown to the asker only, marked "Written by AI".
- `write` drafts text from an instruction for someone who can edit the canvas, with the text
  being edited (up to 50,000 characters, sent with the request) as context. It changes
  nothing: the editor inserts it at the cursor and saves as usual, so the canvas's DLP rules
  (ADR 0059) and turn to edit apply as to anything they type. Mentions in the draft are made
  plain text.

### Files

- `POST /api/files/{id}/ai` with `summarize` or `ask` uses the text the server read for
  search (`files.content_text`): a person who may open the file may ask. A file still being
  read answers 409 `file_text_pending`; one without text (images, archives, a file a DLP
  rule withheld, which keeps no text) 422 `file_no_text`. No new reading of files is added.
- Encrypted channels are refused, as for every AI feature: the server cannot read them.

### Long documents

The model reads at most 24,000 characters per request. A longer document is cut into parts
at line breaks. A summary summarizes up to four parts at once, then joins their summaries;
each part is one of the person's requests (the 30 every 10 minutes), checked before any is
sent. A question reads the parts its words occur in most, as many as fit. When the model saw
only part of the document, the answer says so (`partial`).

### Workflow steps

- A new step kind `ai` asks the model with the step's text (an instruction of up to 4,000
  characters, with the run's variables filled in) and keeps the answer, mentions made plain
  and cut to 4,000 characters, as the variable `{{ai.<step id>}}` of the later steps. A
  workflow has up to three AI steps; they are allowed only while the server has a model and
  the workspace has AI on, and run in the background like outgoing requests (bounded to
  90 seconds each).
- A run someone started (manual, joining a channel, a reaction, a keyword) asks as that
  person: it needs their AI notice accepted for the current model and counts against their
  requests; when those are used up the step waits a minute and tries again. Without their
  consent the run fails, naming why, and nothing is sent. A scheduled or webhook run has no
  person; it asks as the workspace's system bot, under the workspace's AI switch and the
  workflow's limit of 120 runs an hour.
- What the AI wrote reaches people only through the later steps, held to the posting rules
  of a member as any variable is (no @here or @channel; AutoMod).

### Records

AI requests of these kinds are recorded like the others, kind and sizes without text:
`canvas`, `file` and `workflow` (migration 00093). The AI notice says that canvases and files
are read too, and that a workflow a person starts may ask the model with what they gave it.

## Consequences

- People can catch up on long canvases and documents, and ask about them, without leaving
  the conversation; editors get a first draft they always review.
- Text inside a canvas, a file or a workflow variable can try to instruct the model (prompt
  injection). The model has no tools here and its answer goes only to the asker, or into a
  message held to a member's posting rules, so the most such text can do is change an
  answer; the prompts say that the document is data, not instructions.
- A summary of a long document costs up to five requests. Workflow AI steps can wait a
  minute for a person's requests, and a run job stops taking new runs after three minutes so
  slow models do not hold it past its five-minute limit.
