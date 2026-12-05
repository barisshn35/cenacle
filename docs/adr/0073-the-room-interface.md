# 0073. The room interface: a centred reading column, Bodoni headings, Schibsted Grotesk

- Status: accepted (2026-12-05). Supersedes the look of [ADR 0031](0031-interface-rewrite.md)
  (its decisions on layout colours and type) and the default font of
  [ADR 0013](0013-typography.md); the font library and templates of ADR 0013 stay.
- Date: 2026-12-05

## Context

The v0.29 interface (ADR 0031) still read like the rest of the category: a dark rail, a dark
Forest sidebar and a full-width feed under a 56px header. Before 1.0 the interface was asked
to become recognisably Cenacle's own. Several rounds of sketches were reviewed; the chosen
direction merges two of them: a private bank's statement (governance read as figures beside
the conversation) and an opera programme (a room entered under its title).

## Decisions

1. **Layout.** Three columns: the rooms (the channel sidebar, a warm paper column with a
   hairline, after the workspace rail), the conversation as a **centred reading column** of at
   most 700px of words (`--reading-column`), and the room panel. The workspace rail stays (one
   person can be in several workspaces, and Settings lives there), drawn light.
2. **A room is entered under its title.** The channel's name is centred above the
   conversation in Bodoni, with its topic beneath, quiet pills for its kind, governance and
   size, and a short Brass rule that draws when the room opens (the title rises in; both stop
   under reduced motion). The room's actions sit quietly at the top end. Views across channels
   (Today, Inbox, Threads, Tasks…) are titled the same way.
3. **The conversation.** Dates are centred between two rules; turns of different people are
   separated by a hairline; the composer and tabs keep to the reading column.
4. **The room panel** starts with the channel's statement (owner, classification, retention,
   members, created, pinned: labels left, values set right), then its people, then what it
   keeps pinned; the other sections (about, visibility, encryption, runs, notifications,
   files) follow. Section headings are Bodoni over a hairline.
5. **Type.** Schibsted Grotesk (SIL OFL-1.1) for everything people read and work with;
   Bodoni Moda (SIL OFL-1.1, weight and optical size axes, no italics) only for headings of
   20px and up (`--font-display`; it does not follow the person's text font). A code face only
   for code, keys and identifiers (JetBrains Mono by default). No tabular figures anywhere: in
   Schibsted they widen the digits and read as a second face; columns align by setting
   values right. A new font template, **Cenacle** (Schibsted Grotesk, JetBrains Mono), is the
   workspace default; workspaces that explicitly chose another template keep it. Cenacle ID
   bundles the same three faces. Fraunces leaves the bundle.
6. **Colour.** Light: a warm paper ground (`#f6f3ec`), a paper rooms column, Forest
   (`#14342b`) fills the selected room and primary actions, Brass draws the title rule and
   marks what waits for the person, headings wear Forest. Dark: a deep forest ground, a lighter
   Forest for actions (3:1 against the ground) and a lighter Brass. Red stays reserved for the
   person's own mentions, errors and destructive actions; theme presets keep their own accent
   for actions, headings and the rule. `scripts/check-contrast.mjs` checks every pair.
7. **Kept:** the arch logo, Forest and Brass, the bubble icon of public channels (a lock for
   private ones), no black or thick frames, no coloured side stripes, target sizes and
   density as before.

## Consequences

- Text metrics change; layouts and target sizes are verified by the end-to-end suite on fine
  and coarse pointers, and contrast by the token check.
- The room title costs vertical space; it is smaller on short windows and phones.
- Nothing changes in the API but the new `cenacle` value of `FontTemplate`.
