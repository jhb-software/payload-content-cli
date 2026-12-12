---
title: "Text formatting by name instead of bitmask"
type: feature
status: draft
---

# Text formatting by name instead of bitmask

An agent using `updateRichText` over MCP got bold and italic wrong: a text node's `format` is Lexical's bitmask (1 bold, 2 italic, 4 strikethrough, 8 underline, 16 code, 32 subscript, 64 superscript), and the outline shows `**bold**` and `*italic*`, so the number has to be guessed or looked up.

## Proposal

Widen `format` rather than add keys (the agent suggested `bold: true`, `italic: true`):

- Where a text node is written (`toNode` in `src/lexical/view.ts`, used by `updateRichText`, `create`/`update` rich text and the CLI's `lexical` commands), accept `format` as a list of names, e.g. `{"type":"text","text":"Achtung","format":["bold"]}`, and store the bitmask.
- Keep accepting the number, as `find` shows stored nodes with it.
- Name the list form in the `value` description, next to the other shorthand.

## Open questions

- Also take names in `set` on a node's `format` path (`content.3.children.0.format`)? That value goes through `editAtPath`, not `toNode`.
- An unknown name: refuse, naming the allowed ones.
- Element `format` (alignment: `"left"`, `"center"`) is already a string and is left as is.
