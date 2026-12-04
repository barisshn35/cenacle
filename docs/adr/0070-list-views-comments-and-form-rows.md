# ADR 0070: List views, row comments and form rows

Status: accepted (2026-12-05).

## Context

A list (ADR 0027) shows as a table or, with a status or choice column, a board. Teams that
keep their work in lists also want to see it on a calendar, as cards, or narrowed to what
concerns them ("mine, not done"), to talk about a row next to it, and to fill a list from a
form instead of retyping requests.

## Decision

### Views

- A list has its table and board as before, and **views**: up to 20 named ones per list,
  each a layout (table, board, calendar or gallery), filters and a sort, shared by the
  channel's members. People who can post in the channel make views; who made one and the
  channel's managers change and delete it.
- **Calendar** places rows on a month by a date column; a row is moved to another day by
  changing that date (no dragging needed). **Gallery** shows rows as cards with their
  title and the columns chosen.
- **Filters** (all must match): a column _is_ or _is not_ a value, _contains_ text,
  _is empty_ or _is not empty_, a date _before_ or _after_ one (or today), a person column
  _is me_. Sorting by one column, either way. Rows (at most 2,000) are filtered and sorted
  in the app; the server checks that a view names columns of its list and known operators.
  A view whose column was removed ignores that filter.

### Row comments

- A row has **comments** (up to 4,000 characters, 500 per row), shown in the row's detail.
  People who can post in the channel comment; authors edit and delete their own, channel
  managers delete any. They follow the channel's posting rules (AutoMod, DLP) like
  messages, go with the row, and are in their authors' data export. Rows carry their
  comment count. `list.changed` tells the channel.

### Form rows

- A form (ADR 0026) can **add a row to a list** when it is submitted: workspace admins pick
  the list (of a channel of the workspace that is not encrypted), the field that becomes
  the row's title, and which field fills which column. The row is added by the form, for
  the submitter (who need not be in the list's channel); values that do not fit their
  column (a choice not offered, a person outside the workspace) are left out. The row and
  the message card both come from the same submission.

## Consequences

- No new access: views and comments are seen by the list's channel members only; a form
  writes into a list only because an admin set it up to.
- Views keep the filtering in the app: a list is small enough to load whole (2,000 rows).
- Migration 00096 adds `list_views`, `list_item_comments` and `forms.list_target`; rolling it
  back deletes views, row comments and the forms' list settings.
