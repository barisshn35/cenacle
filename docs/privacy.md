# Privacy

Cenacle runs on servers its operator chooses. This page lists what Cenacle stores, why, for
how long, and what leaves the server, so that operators can write their own privacy policy
and people can see what happens to their data. It describes the software; how a particular
server is run is up to its operator.

## Who is responsible

- **The operator** (the organization that runs a Cenacle server) decides why and how people's
  data is processed, and is its controller under laws such as the GDPR or KVKK. Their privacy
  policy is linked when they set it: from Settings → Account and the desktop app's pairing
  page (`CENACLE_PRIVACY_URL`), and from the foot of Cenacle ID's sign-in and account pages
  (`IDP_PRIVACY_URL`, the same address unless set apart). Without an address there is no link.
- **The Cenacle project** receives nothing from any server or app: there is no telemetry, no
  usage statistics, no crash reporting to the project and no check for updates against the
  project. The desktop app updates only from the server it is paired with and connects to
  nothing else: it checks spelling with dictionaries that come with it. (Up to 0.99.4 it
  downloaded them from Google, `redirector.gvt1.com`, the first time each language was
  checked; the request carried no content or account data, but Google saw the device's IP
  address.)

## What is stored, and why

### Cenacle ID (sign-in)

| Data                                                          | Why                                                  | Kept                                                                                                    |
| ------------------------------------------------------------- | ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| E-mail address, name, language                                | to identify the person and write to them             | as long as the account exists (an administrator can delete it)                                          |
| Password hash (Argon2id), never the password                  | to check the password at sign-in                     | until changed                                                                                           |
| Two-step verification secret (encrypted) and recovery codes   | to check the second step                             | until turned off                                                                                        |
| Passkeys (public keys only)                                   | passkey sign-in                                      | until removed                                                                                           |
| Directory groups and photo (from LDAP / Active Directory)     | roles, groups and profile pictures                   | refreshed at each directory sync                                                                        |
| Sign-in events with the address (IP) they came from           | security: who signed in, failed attempts             | in Cenacle ID's audit log, until the operator deletes it                                                |
| Sessions and app grants; failed sign-in attempts (time, kind) | keeping people signed in; limiting password guessing | sessions and grants until they end or expire; a failed attempt until the limit's time window has passed |

### Chat

| Data                                                                                                                                                                                                                             | Why                                               | Kept                                                                                                                    |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| Profile: name, username, picture, time zone, status                                                                                                                                                                              | so others know who they talk to                   | until changed or the person is erased (the picture goes with it)                                                        |
| Messages, earlier versions of edited ones, files                                                                                                                                                                                 | the conversation itself                           | until deleted, or by the workspace's retention policy                                                                   |
| PDF copies of Office files (only with the Office converter, on this host)                                                                                                                                                        | showing them in the app                           | as long as the file                                                                                                     |
| Canvases, their pages, lists, their views and comments on canvases and list rows; playbook runs with their updates, timeline and retrospective; earlier versions of canvases with who kept each; canvas templates of a workspace | working together next to the conversation         | until deleted (pages and comments go with their tab); canvas versions: the latest 50 and 30 days (all under legal hold) |
| Reactions, mentions, saved messages, reminders, scheduled posts                                                                                                                                                                  | features the person uses                          | until removed                                                                                                           |
| What was read (per channel), threads followed, receipts                                                                                                                                                                          | unread counts; read receipts only if turned on    | while the person is a member                                                                                            |
| Presence and "last seen" (the person can hide last seen)                                                                                                                                                                         | showing who is around                             | presence for minutes; last seen until the next visit                                                                    |
| Signed-in devices: the browser's or app's user agent (up to 512 characters), address (IP), last use                                                                                                                              | listing devices and signing them out              | until signed out or the session expires                                                                                 |
| Drafts: text typed and not sent, per channel and thread (never of encrypted channels)                                                                                                                                            | following the person to their other devices       | until sent or thrown away, the person leaves the channel, or the administrator keeps drafts on devices only             |
| Notification settings, push subscriptions                                                                                                                                                                                        | sending notifications where the person wants them | until changed or removed                                                                                                |
| Audit log: who changed what, with the address (IP)                                                                                                                                                                               | security and accountability for administrators    | `CENACLE_AUDIT_RETENTION` (default: kept)                                                                               |
| AI requests: kind and size only, never their text                                                                                                                                                                                | limits and accountability (only with AI)          | `CENACLE_AI_REQUEST_RETENTION` (default: kept)                                                                          |
| The answer to the AI notice, with its time and model                                                                                                                                                                             | no AI request without consent                     | until changed or the person is erased                                                                                   |
| Meetings: title, times, place, agenda, invitees and their answers; the e-mails waiting to go out                                                                                                                                 | planning meetings and inviting people             | until the meeting is deleted; the record of an e-mail for 7 days                                                        |
| A private calendar subscription address (only a hash of its token)                                                                                                                                                               | letting calendar programs read one's meetings     | until the person replaces or removes it                                                                                 |
| Out of office: first day away, day back, the automatic reply's words; which direct conversations got the reply                                                                                                                   | telling people who write that the person is away  | until the person clears it; the list of conversations until the next absence is set                                     |
| Call recordings (only where a workspace allows them, started by someone in the call and shown to everyone)                                                                                                                       | a record of the call                              | as a file in the call's channel                                                                                         |
| Call notes: what each person said while notes were on, with who said it and when (only where a workspace allows them, shown to everyone)                                                                                         | the call's notes                                  | as long as the call's record (deleted with its channel); a person's lines go when they are erased                       |
| Vectors of messages (only for search by meaning: workspaces with AI and an embedding model)                                                                                                                                      | finding messages by meaning                       | until the message is edited or deleted, or AI is turned off in the workspace                                            |
| Personal access tokens, assistant tokens and the apps a person allowed: names, scopes, last use, hashes of the secrets                                                                                                           | the person's scripts, assistants and apps         | until revoked or expired                                                                                                |
| GIFs a person uploaded (only they see them) and the stickers they saved                                                                                                                                                          | the GIF and sticker pickers                       | until removed                                                                                                           |
| Content policy (DLP) incidents: the rule, what happened, where and who; never the matched text                                                                                                                                   | compliance review by administrators               | until the workspace is deleted; after an erasure they belong to no one                                                  |
| Link previews: title, description and picture of public pages                                                                                                                                                                    | previews in messages                              | `CENACLE_LINK_PREVIEW_RETENTION` (default: kept)                                                                        |

Drafts are also kept on the device (the browser's or app's storage); an administrator can keep
them there only (System console → Security → Drafts), which deletes those on the server.
Drafts of encrypted channels never leave the device.

Encrypted channels (MLS) are stored as ciphertext: the server cannot read them. The keys stay
on people's devices; a recovery copy is kept only if the person or operator set one up.

## What leaves the server

Only what the operator sets up, and what channel managers and administrators connect
(feeds, bots, webhooks). Nothing below is needed for Cenacle to work:

- **E-mail** (`CENACLE_SMTP_*`): notification e-mails to the people who turned them on, through
  the operator's mail server. The notification policy can leave the message text out.
- **Web push** (`CENACLE_WEB_PUSH`): notifications go through the browser makers' push services
  (for example Google, Mozilla, Apple). Their content is encrypted for the device; the push
  service sees only that a notification was sent and its size. The notification policy can
  leave the text, or the sender too, out.
- **AI** (`CENACLE_AI_URL`): requests go to the model server the operator runs, only after the
  person accepted the AI notice (see [AI](operations/ai.md)). An AI agent asked in a channel
  sends the model the question and that channel's messages it reads; its answer is posted
  there for the channel's members. Its turns are kept 30 days without text (ADR 0066).
  Summaries of and questions about a canvas or a shared file send the model its text, and a
  workflow's AI step what the step's text holds, the run's variables included (ADR 0067). A run
  someone started asks only with their consent; scheduled and webhook runs ask as the workspace.
- **Search by meaning** (`CENACLE_AI_EMBEDDING_MODEL`): the server sends the text of messages
  (at most 2000 characters each) of workspaces with AI on to the model server, and a person's
  query when they search by meaning, after they accepted the AI notice (ADR 0055).
- **Live captions** (`CENACLE_CAPTIONS_URL`): while captions are on in a call, each speaker's
  speech goes from the chat server to the operator's speech to text service on an internal
  network; the text goes to the call. Neither is kept unless call notes are on.
- **Office previews** (`CENACLE_OFFICE_PREVIEW_URL`): Office and OpenDocument files go to the
  operator's converter on an internal network, once, to make their PDF copy (ADR 0064).
- **Meeting e-mails**: invitations, changes and cancellations go to invitees with a verified
  address, with a calendar file, through the operator's mail server; a person can turn them
  off. A private calendar subscription address works without signing in, by design, and shows
  meeting titles, times and places, not agendas.
- **Link previews** (`CENACLE_LINK_PREVIEWS`): the server, not the person's browser, fetches
  public pages linked in messages and the picture they name (`og:image`), and keeps a copy;
  those sites see the server's address.
- **Channel feeds** (`/feed`): the server reads the RSS or Atom feeds channel managers
  subscribe to; those sites see the server's address.
- **Bots, webhooks, workflows and federation**: messages go where administrators connect them.
  An app gets a message it was not sent only when a person chooses one of its message
  actions on it (the message's text, author, time and file names); for a link to a domain
  an app claims, it gets the address, the channel's name and the poster's name, in public
  channels and in those it is a member of; opening its page tells it who opened it and
  where (ADR 0065).
- **Audit log stream** (System console → Audit log): audit events, with the names and
  addresses (IP) of the people who acted, go to the operator's SIEM over HTTPS or syslog.
- **Object store** (`CENACLE_FILES_BACKEND`): files go to the S3 service or Azure Blob
  Storage the operator chooses, which may be outside the server.
- **Database backups** (WAL-G, optional): copies of the chat and Cenacle ID databases, with
  everything above, go to the S3 bucket the operator names.
- **Traces** (`OTEL_EXPORTER_OTLP_ENDPOINT`): request paths (tokens in addresses replaced)
  and database queries without their values go to the operator's OpenTelemetry collector.
- **Directory and identity providers**: sign-in checks with the operator's LDAP / Active
  Directory or OpenID Connect / SAML providers.

The apps load no fonts, scripts or images from other sites.

Cenacle ID's request log (standard output, at `IDP_LOG_LEVEL=info`) records each request's
address (IP) and path; the chat server's access log records no address. These logs are kept
as long as the host's log rotation keeps them.

## People's rights

- **See and take their data:** Settings → Account → Download your data gives, as one file,
  their profile and its picture, workspaces and channels, the messages they wrote with
  earlier versions, reactions, their files with the bytes, signed-in devices, the AI
  answer, saved items, scheduled messages, votes, form answers, settings, uploaded fonts
  and sounds, what they made, the audit events they did and those about them (secrets
  such as keys and token hashes stay out). Not in it: anything kept by Cenacle ID: that
  is on the Cenacle ID account page (Your
  data → Download my data: account, photos, groups, passkeys without keys, how many recovery
  codes are left, sign-in attempts, sessions and app grants without tokens, and the audit
  events the person did; see [compliance](operations/compliance.md#data-subject-requests-gdpr-kvkk)).
- **Correct it:** the profile in Settings, and the name and e-mail in Cenacle ID.
- **Withdraw consent:** Settings → AI turns AI off for the person at any time.
- **Erasure:** an administrator can erase a person (System console → People): their name,
  e-mail, status, picture, devices, reactions, saved items, scheduled messages, uploaded
  fonts and sounds and AI answer are removed, and their messages are deleted; those under
  a legal hold are hidden too and kept for the hold, then purged. Memberships,
  preferences, votes and the audit log are kept; in the audit events they did, the address
  (IP) is blanked and only details that say nothing about them stay (what was done, to which
  channel, when). In Cenacle ID an administrator deletes the
  account (address, name, sign-in methods, groups, photo; the IP addresses of its audit
  events are blanked). While a directory or identity provider still has the person, they
  get a new account at their next synchronization or sign-in, so remove them there first.

## For operators

**Calls (optional, off by default).** Call media passes through the organization's
SFU, which can read it; calls are unavailable in encrypted/MLS channels. The server
stores no media or screen content. A recording exists only where a workspace allows
it and someone in the call starts it, with a mark everyone sees: the recorder's app
records and posts it in the channel as a file (ADR 0053). Live captions are not
stored; only where a workspace allows call notes and someone turns them on, with a
mark everyone sees, is what is said kept as the call's notes (ADR 0052). Metadata records call/channel
IDs, initiator, participant identity, session binding while active, state and times.
Active session bindings are cleared on leaving. Admission credentials last 60 seconds
and are single-use; optional TURN credentials last ten minutes. Tokens, SDP, ICE and
device labels are not logged or exported. Call-state events contain invalidations,
not participant identity lists; clients fetch current authorized/redacted snapshots.
Call outcomes in channel history contain only aggregate duration/count and outcome.

Personal exports include the requester's own call participation and public call
metadata, never another participant's session or signaling. Erasure disconnects
active participation and removes unheld participant/initiator links. A legal hold
covering the channel or a participant and overlapping the call preserves the raw
metadata in the database; the erased person's held participation is hidden from
ordinary snapshots and personal exports. After hold release the periodic purge
removes redacted links, even with calls switched off. Ended-call retention inherits
channel/workspace retention from the end time. Holds also preserve structured call
summary messages. Backups remain subject to the operator's backup retention and
access controls. See [call installation](install/calls.md).

When writing your privacy policy, say: who you are and how to contact you; which of the
optional features above you turned on and where they send data; how long you keep messages
(retention policies), the audit log and backups; who can read exports (eDiscovery); and how
people ask for their data or its erasure. Then set `CENACLE_PRIVACY_URL` (and, for another
page on Cenacle ID, `IDP_PRIVACY_URL`) to the page.

**How long records stay.** The chat server keeps its audit log, the records of AI requests
and link previews until you set a retention: `CENACLE_AUDIT_RETENTION`,
`CENACLE_AI_REQUEST_RETENTION` and `CENACLE_LINK_PREVIEW_RETENTION` take durations such as
`8760h` (a year) or `none` (the default: kept). An hourly job deletes what is older, in
batches. Audit events a running audit stream has not sent yet stay until it sends them, so
keep the audit log longer than your SIEM may be away. A deleted link preview takes its
picture with it; its messages show the bare link. Cenacle ID's own audit log is not covered
by these settings. Legal holds keep messages, not these records.
