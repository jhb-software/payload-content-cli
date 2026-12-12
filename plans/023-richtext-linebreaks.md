---
title: "Line breaks in rich text shorthand and outlines"
type: feature
status: draft
---

# Line breaks in rich text shorthand and outlines

An agent using `updateRichText` over MCP reported that it had to guess the Lexical `linebreak` node from the format: the `value` shorthand lists no way to write one. Poems, addresses and opening hours need several lines in one paragraph.

## What's missing

- **Write:** `toNode` (`src/lexical/view.ts`) takes `{"type":"p","text":"…"}` but has no shorthand for a line break. `text` is stored as given, so `"a\nb"` becomes one text node with a newline in it, not a `linebreak` node.
- **Read:** the outline renders a `linebreak` as a space (`nodeText` in `src/lexical/view.ts`). An address reads as one line, so the agent can't see the breaks it would be editing.

## Proposal

Widen `text` rather than add a key (the agent suggested `{"type":"p","lines":[…]}`):

- In shorthand `text` on an element (`p`, `h1`–`h6`, list `items`), split on `\n` into text nodes separated by `{"type":"linebreak","version":1}`.
- Show a `linebreak` as `\n` in the outline, so what `find` shows round-trips through the shorthand.
- Mention it in the `value` description: `{"type":"p","text":"Line one\nLine two"}`.
- Same in the CLI's `lexical` commands, which share the engine.

## Open questions

- `{"type":"text","text":"…"}` (one text node) keeps `\n` as given, or refuses it? A text node can't hold a linebreak node.
- Does a refused-lossy-shorthand check (`refuseLossyShorthand` in `src/lexical/path.ts`) need to treat linebreaks as structure the shorthand now preserves?
- Outline lines are one per node: does a `\n` inside a line confuse agents or the CLI's line-based diff? An escaped `\n` (backslash, n) in the outline may read better than a real newline.
