---
title: Rich text is stored as Lexical on every write
type: feat
status: done
---

# Rich text is stored as Lexical on every write

The MCP `create` and `update` turn shorthand rich text (`{type:"p",text}`, `h1`–`h6`, `ul`/`ol` with `items`, `hr`, `upload` with `value`) and trees without their defaults into full Lexical (`hydrateRichText` in `src/mcp/richTextData.ts`). Every other surface stores whatever it is sent: REST, the CLI's `create`/`update`, and Local API calls. Payload skips validation on a draft save, so a draft can hold rich text the admin panel can't open.

A site that wants every write stored as Lexical has to write its own hook today, rebuilding the conversion the package already has. The conversion belongs in the package.

## Decisions

- **A separate `richTextWritePlugin()`** under `/plugin`, next to `preserveSharedRowsPlugin()`. Not folded into `contentCliPlugin()`: sites that only use the MCP tools don't register that plugin, and they need the conversion on every write as well. The MCP tools can't carry it, as they can't add hooks.
- **Root `direction` stays `'ltr'`** (`ROOT_DEFAULTS`), as MCP stores it today. A `null` root alone wouldn't help a right-to-left site, since every element still gets `'ltr'` from `ELEMENT_DEFAULTS`.
- **Only converted values are checked.** A tree the conversion leaves unchanged, as the admin panel and MCP send it, is stored as sent without `assertValidTree`, so content saved before this check still saves from the admin panel. A value the conversion changes is checked, and refused if invalid.

## Behaviour

- Adds a `beforeOperation` hook, first in the list, to every collection and global (the walk finds no rich text where there is none). It converts at any depth: through groups, named tabs, and array and block rows (`eachDataField`, `blockReferences` included). `beforeOperation` rather than `beforeValidate`: it runs before every field and collection hook, Lexical's own included, so they all see Lexical, and the plugin's `order` (1000) makes it cover the collections other plugins add and run ahead of their hooks. A site's own checks then need no registration order.
- Runs on drafts too.
- A value that isn't rich text, or a node the package refuses, is refused with a `ValidationError` naming the field path (`contentBlocks.0.body`) and saying what to send.
- The MCP tools keep their own `hydrateRichText`: `findAddedProblem` compares stored and added rich text before the write, so it needs Lexical first. The hook then sees complete trees and leaves them as they are.
- **Writes in every locale.** Recognised by the request, not the value's shape: when `req.locale === 'all'`, a localized field's value is keyed by locale (`{ en: …, de: … }`), and each locale's value is handled on its own. A refusal names the locale (`body.de`). In a single-locale write, `{ en: tree }` in a rich text field is refused like any other value that isn't rich text. This covers localized containers too: a localized group, array or blocks field arrives as `{ en: rows }`, and the walk (`eachDataField`) goes into each locale's rows, so rich text inside them is converted and checked rather than skipped. (Payload 3.93 refuses a localized array in a `locale: 'all'` write with its own validation error, so only groups are tested.)
- **Rich text inside a Lexical block's fields.** A bare list of nodes in a block node's rich text field is converted too, not only `{root: {children}}`. The walk looks up the block's fields in the editor's `BlocksFeature`/`InlineBlocksFeature` config (as `extractBlockSlugs` in `src/plugin/lexical.ts` does) rather than guessing from the value's shape, since block rows look alike. This goes into the shared conversion, so the MCP tools gain it as well.
- **Opt-out: `skip(args)`.** The plugin's one option. It gets the hook's arguments, and the hook does nothing when it answers `true`. A site uses it for writes it makes on purpose with stored values, such as copying documents or moving them to the trash, where one stored value that isn't rich text must not block the operation. A function rather than a `req.context` key, because the site decides from what it already has (its own context keys, the operation, the data) without setting anything first.
- **Hook order.** A site's own rich text checks (which nodes a field allows) must run after the conversion. Running in `beforeOperation` settles that without a registration order.

## CLI

With the plugin registered, the CLI's `create`/`update` can send shorthand as is and the server converts it. Without it, Payload stores shorthand as is. Either:

- the CLI refuses shorthand in data when the server doesn't run the plugin. That needs the plugin to show in `/content-cli/schema`, which only `contentCliPlugin()` serves; or
- leave it to the docs: README and USAGE say to register the plugin.

Lean: docs only, until a site hits it. This replaces plan 017 (CLI shorthand, draft): close 017 once this lands.

## Exports

`toRichText` from `/lexical`. A site with rich text in values only it knows the type of (out of scope below) converts them with the package's own function, so they get the same defaults (`direction: 'ltr'`) as every other write instead of a second converter that disagrees.

`toRichText` takes a value, not a field config, so it can't look up a Lexical block's fields: rich text inside a block node passed to it directly must be `{root: {children}}`, and a bare list there is left as it is. Its doc comment and USAGE say so. Widen it with an optional field config only when a site needs it.

## Out of scope

Which nodes a field allows, and rich text inside values whose types only a site knows (such as a JSON field holding rich text). These stay in the site's own hooks.

## Tests

Integration tests against the example app's Payload, through the Local API with `overrideAccess: false`. Write them first:

- A draft created with shorthand in a nested block row is stored as full Lexical.
- A value that isn't rich text is refused, naming its path.
- A complete tree, as the admin panel sends it, is stored unchanged, even when `assertValidTree` would refuse it.
- A converted value that is invalid is refused.
- A global with rich text is covered as well.
- A `locale: 'all'` write of a localized rich text field stores each locale as full Lexical, and a bad value in one locale is refused naming it.
- A single-locale write of `{ en: tree }` to a rich text field is refused.
- A `locale: 'all'` write of a localized group with shorthand rich text inside stores each locale as full Lexical.
- A bare list of shorthand nodes inside a Lexical block's rich text field is stored as full Lexical.
- A write `skip` answers `true` for is stored as sent, even with a value that isn't rich text.

Docs: README and USAGE (registering the plugin and where in `plugins`, what it converts, `skip`, `toRichText`). CHANGELOG line under `## Unreleased`.

