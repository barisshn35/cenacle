# ADR 0071: Workflow branches, list and form triggers, more steps, templates

Status: accepted (2026-12-05). Extends ADR 0026 (workflows) and ADR 0067 (AI steps).

## Context

A workflow (ADR 0026) is a trigger and a list of steps run in order; only a rejected
approval ends it early. Teams want to act differently on an answer ("approved: tell the
channel; rejected: tell the person"), to start from what happens in their lists and forms,
to write back into lists, and to bring people into channels. They also want to start from a
working example rather than a blank editor.

## Decision

### Branches

- A **branch** step tests a condition and goes on at a later step: if it holds, at its
  _then_ step; otherwise at its _else_ step, or the next one. A **stop** step ends the run.
  Steps only go forward, so a run cannot loop; its length stays at most 25 steps.
- A condition compares a text with variables filled in (for example
  `{{approval.status}}`) with a value: _equals_, _does not equal_, _contains_, _is empty_,
  _is not empty_, _is greater than_ or _is less than_ (numbers). Text is compared without
  case.
- An approval's rejection still ends the run, as before, unless the step after the
  approval is a branch: then the run goes on and the branch decides.

### Triggers

- **A list row** (`list_row`): a row is added to a chosen list, or marked done (its status
  set to done). The run's variables are the row's title, id and values by column id
  (`{{row.title}}`, `{{row.<column>}}`; a person as a mention), and who added or changed it.
- **A form** (`form_submitted`): someone fills in a chosen form from the composer; its
  answers are `{{form.<field>}}` and the channel is where they filled it in.
- As for every trigger, nothing a bot does starts a workflow (rows a workflow adds
  included), so workflows cannot set each other off; at most 120 runs an hour each. The one
  exception is deliberate: someone a workflow adds to a channel is greeted like any join
  (member-joined workflows start for them). It cannot loop: adding someone already in the
  channel does nothing.

### Steps

- **Add a list row** (`list_row`): to a chosen list, with a title and column values written
  with variables; values that do not fit their column are left out. Added by the
  workspace's system bot.
- **Change the row** (`update_row`): sets column values of the row that started the run
  (`list_row` triggers only).
- **Add to a channel** (`add_to_channel`): adds the person who started the run, or a chosen
  person, to a channel of the workspace (not a conversation, not encrypted, not archived),
  as an admin would; it is audited as the workflow's.
- The lists and channels a workflow names must be of its workspace and are checked again
  when the step runs (a list deleted or a channel encrypted since fails the run, with the
  reason).

### Templates

- **New workflow** offers templates written in the person's language: welcome newcomers,
  ask for an approval and say the answer, a daily reminder, file form answers in a list,
  follow up on rows marked done. A template only fills the editor; nothing is saved until the
  admin saves it.

## Consequences

- No new tables: steps and triggers stay JSON checked by the server. Migration 00097 only
  widens the trigger kinds; rolling it back archives (and turns off) the workflows started by
  list rows or forms, which the older version cannot run.
- `add_to_channel` is the first step that changes membership; only workspace admins write
  workflows, so it grants nothing an admin could not do by hand.
