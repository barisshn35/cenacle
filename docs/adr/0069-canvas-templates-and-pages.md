# ADR 0069: Canvas templates and pages

Status: accepted (2026-12-05).

## Context

A canvas (ADR 0027, 0068) starts empty and stands alone in its channel's tabs. Teams write the
same kinds of documents again and again (meeting notes, decisions, retrospectives), and
knowledge that grows past one page has nowhere to go but more tabs (at most 20 per channel)
or one very long canvas. Other products offer template galleries and wikis of nested pages.

## Decision

### Templates

- A new canvas can start from a **template**: blank, one of the built-in ones (meeting notes,
  project brief, decision record, retrospective, weekly update, runbook, onboarding; written
  in the person's language by the app) or one of the workspace's.
- **Workspace templates** (`canvas_templates`, up to 100 per workspace): a name (80
  characters), a description (200) and Markdown (200,000). Every member sees them; members
  who may create canvases add one, or save a canvas as one; its author and workspace admins
  change and delete it. A DLP rule that blocks refuses a template's text (members of every
  channel would see it); flags are left to the canvases made from it, which are checked as
  usual.
- A canvas made from a template gets the template's text as its kept text; its shared
  document is filled from it by its first editor (ADR 0068). The text is checked by the
  channel's DLP rules like a replace.

### Pages

- A canvas may have **pages** under it, and pages under those, five levels deep and up to
  200 pages per tab. A page is a canvas: a shared document with its comments and history, in
  the same channel, read and written by the same people as its tab. Only the top canvas has
  a tab; pages have their own titles (`canvases.title`), positions and parents
  (`canvases.parent_id`, `canvases.root_id` for the whole tree).
- People who can post in the channel add, rename and move pages within their tree (never
  under themselves); who added a page and the channel's managers delete it, with the pages
  under it. Deleting the tab deletes the whole tree.
- The canvas view shows the tree beside the text, with the path to the page above it.
- **Pages** (in the sidebar, like Today and Calendar) lists the canvases and pages of all
  the person's channels, newest first, grouped by channel and searchable by title: the
  workspace's wiki, kept inside the channels' access rules. Encrypted channels have no
  canvases (ADR 0058).

## Consequences

- No new kind of access: pages and templates add no way to read what a person could not
  read in a channel. A wiki shared beyond one channel means a channel for it.
- Templates hold text every member can read: the blocking DLP check keeps protected text out.
- Migration 00095 adds `canvas_templates` and the page columns; rolling it back deletes the
  templates and every page that is not a tab's canvas.
