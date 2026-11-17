# ADR 0059: Content policy — DLP rules and information barriers

Status: accepted (2026-11-17).

## Context

AutoMod (ADR 0023) matches words, mentions and link domains, for moderators.
Regulated teams also need to keep payment card numbers, IBANs, identity
numbers and secrets from being shared (data loss prevention), and to keep
some groups apart, such as trading and research (information barriers).
Both must hold on every path that writes in a person's name, not only the
message box.

## Decision

### DLP rules

- **Workspace rules**, set by the workspace's owners and admins (REST API now,
  the console with G4): built-in detectors and an optional pattern, a number
  of finds from which the rule applies, an action, roles it does not apply to
  (none by default: admins paste card numbers too).
- **Detectors** (`internal/dlp`, no new dependency): payment cards (13–19
  digits, a card network's first digit, Luhn), IBANs (each country's length
  from the ISO 13616 registry, mod 97), Turkish identity numbers (both check
  digits), e-mail addresses, private keys and the access tokens of common
  services by their issuers' shapes. Custom patterns are RE2 (Go `regexp`:
  matching time grows with the text alone), up to 500 characters, never
  matching empty text; they are compiled when saved and cached per rule.
- **One check point.** Every way of writing a message goes through
  `automodRules` (sending, editing, forwarding — the forwarded message too —,
  commands, scheduled messages, bots, webhooks, workflows, federation); DLP
  runs there before AutoMod. Canvases are checked when saved, files when their
  text is read, shared documents when a snapshot is saved. Encrypted channels
  and files are not checked: the server cannot read them.
- **Actions.** `block` refuses the text (400 `dlp_blocked`, naming the rule and
  what it found, never the text). `flag` lets it through and records an
  incident. A file is read after it was sent, so `block` withholds it there (no
  download, no text for search; the object stays for legal hold). A shared
  document's snapshot is only ever flagged: refusing it would stop the document
  (its log fills up and asks for a snapshot) and its updates went out already.
- **Incidents** hold the rule, the counts per detector, who, where and which
  message, canvas, file or document — never the text found. That is why DLP,
  unlike AutoMod, flags conversations too: an incident shows no one their text.
  A canvas or document saved again records an incident only for new finds.
  Incidents are kept for 365 days and are in the person's data export; when a
  person is erased their incidents stay, without them.
- `warn` (the author confirms and sends anyway) and `redact` (finds masked in
  the stored text) are G4: both need the clients and every writing path to
  carry the change, and an action the server accepted but ignored would be a
  promise it does not keep.

### Information barriers

- **Instance barriers**, between two directory groups (`user_groups`, the same
  for the whole instance), set by instance administrators. Names are compared
  without case.
- **What they stop:** opening or reopening a conversation (direct or group)
  with someone of the other side, and entering a private channel where someone
  of the other side is a member, by any path (`policy.Entry`, asked wherever
  someone becomes a member, including directory group sync). Public and
  announcement channels are open to the whole workspace to read, so barriers
  do not apply there. Administrators are not exempt. People without directory
  groups (guests by link, people of federated servers, bots) are on no side.
- **What they do not stop yet (G5):** what the two sides already share when a
  barrier is set stays; the administrator gets the list of those
  conversations and private channels with the barrier, and G5 decides between
  removing people and making the conversation read-only. People directory and
  search, presence and mentions are not filtered by barriers yet (G5).

## Consequences

- One more query per message (the workspace's enabled DLP rules), indexed;
  scanning is linear in the text. One query per membership change and per
  conversation opened for barriers, which returns at once for people in no
  barrier group.
- A shared document's snapshot is scanned before the document is locked, so
  editors never wait on a scan.
- A blocked attempt's incident is written with the caller's database
  connection; where the refusal ends a caller's transaction (a bot editing its
  message, federation, scheduled messages) that incident may be lost with it.
- Text that is not a message, canvas, file or document is not scanned yet:
  list items, forms and polls, channel topics, tab titles and status text
  (G4).
- Changes of rules and barriers are audited (`compliance.dlp_rule_changed`,
  `instance.info_barrier_changed`).
