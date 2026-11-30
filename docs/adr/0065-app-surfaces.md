# ADR 0065: App surfaces — message actions, link cards, views and the app directory

Status: accepted (2026-11-30).

## Context

Apps (bots) reach people through messages, cards with buttons and dialogs
(ADR 0036), slash commands (ADR 0014) and events, at an address or over their
own connection (ADR 0061). Four places were missing: acting on a message from
its menu ("forward this to the ticket system"), showing a link to the app's own
site as a card the app draws ("PROJ-12 · In progress · Ayşe"), a page of the
app's own (in the conversation with the app and as a channel tab), and a place
where people find the workspace's apps at all.

## Decision

Everything goes to the bot's **interactions address or socket** (ADR 0036,
0061): one more request `type` each, signed the same way, answered within the
same 10 seconds. A bot without either cannot offer these. Its managers (the
workspace's owners and admins) switch them on in its settings; each change is
audited.

### Message actions

- Up to 5 per bot: an id, a label (1–40 characters) and a description.
- They are listed under **Apps** in every message's menu, for messages the
  person can read, except in end-to-end encrypted channels (the server cannot
  read those messages), on burn-on-read messages and on deleted ones; a member
  who is timed out cannot use them, as with buttons.
- The bot receives `message_action` with the action, the person, the channel
  and **the message**: its id, text, author, time, thread and the names of its
  files (not their contents). This is the one place where an app gets a
  message it was not sent; the person chooses it, every time.
- The answer is the answer to a button (ADR 0036): a note for the person, a
  dialog, or — only on the bot's own messages — new text or cards.

### Link cards (unfurls)

- A bot claims up to 10 domains. A domain covers itself and its subdomains; a
  domain belongs to one bot per workspace, and a link goes to the bot with the
  most specific claim.
- The first link of a message is handled by the link preview job as before
  (`CENACLE_LINK_PREVIEWS`): a link on a claimed domain is first offered to
  the bot (`link_shared`: the address, the message id, the person and the
  channel), with 5 seconds to answer with up to 3 cards. Cards here carry no
  buttons or menus: the card belongs to the person's message, not the bot's.
  If the bot answers nothing or fails, the usual preview is fetched.
- Only where the bot could know about the message anyway: public channels, and
  private channels and conversations the bot is a member of. Elsewhere the
  link gets the usual preview.
- The cards are kept with the message (`message_unfurls`) and replace its
  preview; the author can remove them like a preview. They go with the
  message's other content: deletion, retention, spillage clean-up, erasure.

### Views: the app's home and channel tabs

- A bot that offers views gets a **Home** tab in the conversation with it, and
  people who can post in a channel can add it as a **tab** there.
- Opening one asks the bot (`view_open`: home or the tab's channel, and the
  person) for a page: Markdown text and up to 10 cards with buttons and menus.
  Nothing is stored ahead of time; the page is drawn for this person, now.
- The page is kept for an hour (`app_views`, like dialogs) so that its buttons
  can be checked: pressing one sends `view_action` with what was pressed, and
  the answer can replace the page, open a dialog or show a note. Only the
  person the page was drawn for can use it.
- A tab's bot sees the channel's id and name when someone opens the tab.
  Adding the tab is the channel's choice; removing the bot's views removes its
  tabs.

### The app directory

- Members of a workspace (not guests) see its apps: name, picture,
  description, slash commands, message actions, claimed domains and whether it
  has a home. Opening an app opens the conversation with it (made when
  needed), as with the workspace's own bot.
- Disabled bots and the workspace's own bot are not listed.

## Consequences

- Migration 00091 (reversible): `bot_message_actions`, `bot_link_domains`,
  `bots.views`, `message_unfurls`, `app_views`, and the `app` kind of channel
  tabs. Rolling back drops the actions, domains, link cards (messages show
  their preview again after the next fetch) and app tabs.
- The Go and Python SDKs get the new request types and answers.
- Existing bots receive nothing new until their managers switch something on.
