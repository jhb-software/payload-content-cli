/**
 * Rich text in `create` and `update` data, as an agent writes it: a list of
 * nodes or `{root: {children}}`, with shorthand nodes. Payload stores a draft
 * without validating it, so anything that isn't Lexical would be saved as is.
 */

import type { Block, Field } from "payload";
import { toRichText } from "../lexical/view.js";
import { eachDataField } from "./dataFields.js";

type Data = Record<string, unknown>;

type Walk = {
  configBlocks: Block[];
  /** Top-level fields holding rich text. */
  found: Set<string>;
  /** Turn rich text into Lexical, or only find it. */
  convert: boolean;
  /** Values to leave as they are. */
  kept: Set<unknown>;
};

function walk(fields: Field[], data: Data, ctx: Walk) {
  eachDataField(fields, data, ctx.configBlocks, (field, holder, path, top) => {
    if (field.type !== "richText") return;
    const value = holder[field.name];
    if (ctx.convert && !ctx.kept.has(value)) holder[field.name] = toRichText(value, path);
    ctx.found.add(top);
  });
}

/**
 * Turn every rich-text value `data` sets into Lexical, in place, refusing one
 * that isn't. Values in `kept` (stored rich text an unchanged outline was
 * restored to) stay as they are. Answers the top-level fields that hold rich text.
 */
export function hydrateRichText(
  fields: Field[],
  data: Data,
  configBlocks: Block[] = [],
  kept: Set<unknown> = new Set(),
): string[] {
  const found = new Set<string>();
  walk(fields, data, { configBlocks, found, convert: true, kept });
  return [...found];
}

/** The top-level fields of `data` that hold rich text, leaving it as it is. */
export function richTextFieldsIn(
  fields: Field[],
  data: Data,
  configBlocks: Block[] = [],
): string[] {
  const found = new Set<string>();
  walk(fields, data, { configBlocks, found, convert: false, kept: new Set() });
  return [...found];
}

/** Every object in a value, so stored rich text restored into data can be told apart. */
export function objectsIn(value: unknown, found = new Set<unknown>()): Set<unknown> {
  if (typeof value !== "object" || value === null) return found;
  found.add(value);
  for (const item of Object.values(value)) objectsIn(item, found);
  return found;
}
