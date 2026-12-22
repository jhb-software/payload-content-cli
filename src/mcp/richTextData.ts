/**
 * Rich text in `create` and `update` data, as an agent writes it: a list of
 * nodes or `{root: {children}}`, with shorthand nodes. Payload stores a draft
 * without validating it, so anything that isn't Lexical would be saved as is.
 */

import type { Block, Field, FieldAffectingData } from "payload";
import { LexicalError } from "../lexical/errors.js";
import { isRichTextInput, toRichText } from "../lexical/view.js";
import { lexicalFeatureProps } from "../plugin/lexical.js";
import { eachDataField, isObject, resolveBlocks, type DataFieldVisit } from "./dataFields.js";

type Data = Record<string, unknown>;

export type RichTextField = Extract<FieldAffectingData, { type: "richText" }>;

/** A rich-text value that can't be stored, and the path of the field holding it. */
export class RichTextWriteError extends Error {
  constructor(
    readonly path: string,
    message: string,
  ) {
    super(message);
    this.name = "RichTextWriteError";
  }
}

export interface HydrateOptions {
  /** The config's blocks, which `blockReferences` and editor blocks may name. */
  configBlocks?: Block[];
  /** Values to leave as they are (stored rich text an unchanged outline was restored to). */
  kept?: Set<unknown>;
  /** `data` is written with `locale: "all"`: localized fields hold a value per locale. */
  allLocales?: boolean;
}

/**
 * The blocks a rich-text field's editor allows, by node type, or `undefined`
 * when its editor isn't Lexical.
 */
export function editorBlocks(field: RichTextField, configBlocks: Block[]) {
  const props = lexicalFeatureProps(field.editor, "blocks");
  if (!props) return undefined;
  return {
    block: resolveBlocks(props.blocks, configBlocks),
    inlineBlock: resolveBlocks(props.inlineBlocks, configBlocks),
  };
}

/**
 * Turn every rich-text value `data` sets into Lexical, in place, refusing one
 * that isn't with a `RichTextWriteError` naming its path. Goes into the fields
 * of Lexical blocks by their config, so a bare list of nodes there is
 * converted too. Answers the top-level fields that hold rich text.
 */
export function hydrateRichText(
  fields: Field[],
  data: Data,
  options: HydrateOptions = {},
): string[] {
  const { configBlocks = [], kept = new Set(), allLocales = false } = options;
  const found = new Set<string>();

  type Blocks = NonNullable<ReturnType<typeof editorBlocks>>;
  const inNodes = (nodes: unknown[], blocks: Blocks, path: string, top: string) =>
    nodes.forEach((node, index) => {
      if (!isObject(node)) return;
      const here = `${path}.${index}`;
      const { type, fields } = node;
      const allowed = type === "block" || type === "inlineBlock" ? blocks[type] : [];
      const block = isObject(fields)
        ? allowed.find((candidate) => candidate.slug === fields.blockType)
        : undefined;
      if (block) {
        eachDataField(block.fields, fields as Data, configBlocks, visit, {
          path: `${here}.fields.`,
          top,
        });
      }
      if (Array.isArray(node.children)) inNodes(node.children, blocks, `${here}.children`, top);
    });

  const visit: DataFieldVisit = (field, holder, key, path, top) => {
    if (field.type !== "richText") return;
    found.add(top);
    // Another editor's rich text isn't Lexical, and isn't this walk's to convert.
    const blocks = editorBlocks(field, configBlocks);
    if (!blocks || kept.has(holder[key])) return;
    try {
      holder[key] = toRichText(holder[key], path);
    } catch (err) {
      if (err instanceof LexicalError) throw new RichTextWriteError(path, err.message);
      throw err;
    }
    const value = holder[key];
    if (isRichTextInput(value)) {
      inNodes(value.root.children, blocks, path, top);
    }
  };

  eachDataField(fields, data, configBlocks, visit, { allLocales });
  return [...found];
}

/** The top-level fields of `data` that hold rich text, leaving it as it is. */
export function richTextFieldsIn(
  fields: Field[],
  data: Data,
  configBlocks: Block[] = [],
): string[] {
  const found = new Set<string>();
  eachDataField(fields, data, configBlocks, (field, _holder, _key, _path, top) => {
    if (field.type === "richText") found.add(top);
  });
  return [...found];
}

/** Every object in a value, so stored rich text restored into data can be told apart. */
export function objectsIn(value: unknown, found = new Set<unknown>()): Set<unknown> {
  if (typeof value !== "object" || value === null) return found;
  found.add(value);
  for (const item of Object.values(value)) objectsIn(item, found);
  return found;
}
