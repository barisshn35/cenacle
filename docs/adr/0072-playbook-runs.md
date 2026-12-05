# ADR 0072: Playbook runs with updates, a timeline and a retrospective

Status: accepted (2026-12-05). Extends decision 5 of ADR 0023 (playbooks as checklists).

## Context

A playbook (ADR 0023) is a set of checklists; a run copies them into a channel and people
tick items off. Teams running incidents, launches or onboarding also need to tell others how
it is going on a rhythm, to see what happened when, to give items to people with due dates,
to keep each run in its own channel, and to learn from it afterwards with a few numbers.

## Decision

### Playbook settings (owners and admins)

- **Where a run happens**: a channel chosen when it starts (as before), or a **new channel
  per run**, public or private, named after the run. Who starts a run that makes a channel
  needs the right to create channels; they manage it, and the playbook's **members to
  invite** (up to 50, people of the workspace, each held to the channel's access rules and
  information barriers) are added.
- **Status updates**: an optional **broadcast channel** that also gets every update, and a
  **reminder** every 15 minutes to 7 days that tells the run's owner when an update is due.
- **Items** may have a default **assignee** and a **due time** after the run starts
  (minutes to 30 days).
- **Retrospective**: on or off, with a Markdown template, and up to four **metrics**
  (a number, a duration in minutes, or an amount), each with an optional target.

### Runs

- A **status update** (up to 4,000 characters) is posted in the run's channel in the
  writer's name (their posting rules apply), copied to the broadcast channel by the
  workspace's bot with its mentions made plain (that channel's rules apply to the copy),
  becomes the run's summary, and moves the next reminder on. People who can post in the run's
  channel write updates; the owner and the channel's managers change the owner.
- Items get an **assignee** (a person in the run's channel, since they are told about the item;
  a playbook's default assignee who is not there is left out) and a **due time**; an item past due
  shows so, and its assignee is told once by the workspace's bot.
- The **timeline** records what happened: started, updates, items done, skipped or given to
  someone, due times changed, owner changed, finished, retrospective written. Its entries
  hold names and item titles, never more than the run itself shows.
- The **retrospective** (Markdown, up to 20,000 characters) and the metrics' values are
  written after the run finishes, by its owner or the channel's managers.
- A playbook shows its runs' numbers: how many, how many active, the average time to
  finish, and each metric's average over its last 50 finished runs.
- Reminders and due notices come from a periodic job (every minute), at most once per due
  time; runs of archived channels get none.

## Consequences

- Migration 00098 adds the playbook settings, the run's summary, reminder, retrospective and
  metrics, and `playbook_run_events` (the timeline). Rolling it back drops them; runs keep
  their checklists.
- No new kind of access: a run is read by its channel's members, as before.
