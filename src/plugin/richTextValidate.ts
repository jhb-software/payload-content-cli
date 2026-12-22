/**
 * Checks rich text against its field's editor on every write, drafts included.
 * Payload validates fields only when a document is published, and Lexical's
 * validation lets node types through that the editor doesn't register, which
 * then crash the admin (`parseEditorState: type "…" not found`).
 */

import type { Block, Field, PayloadRequest } from "payload";
import { canonicalJson, isRichText } from "../lexical/view.js";
import { eachDataField, isObject } from "../mcp/dataFields.js";
import { editorBlocks, type RichTextField } from "../mcp/richTextData.js";
import {
  CORE_NODE_TYPES,
  extractLexicalSummary,
  lexicalFeatureProps,
  nodeTypesOf,
} from "./lexical.js";

type Data = Record<string, unknown>;

type NodeValidation = (args: {
  node: Data;
  nodeValidations: Map<string, NodeValidation[]>;
  validation: { options: Data; value: unknown };
}) => unknown;

/** Lexical's bit for each text format, by the name `LexicalFeatureSummary.textFormats` uses. */
const FORMAT_BITS: Record<string, number> = {
  bold: 1,
  italic: 2,
  strikethrough: 4,
  underline: 8,
  code: 16,
  subscript: 32,
  superscript: 64,
};

/** What a Lexical editor takes, worked out once per editor. */
interface Editor {
  validations: Map<string, NodeValidation[]>;
  types: Set<string>;
  formatMask: number;
  listTypes: Set<string>;
  blocks: NonNullable<ReturnType<typeof editorBlocks>>;
  /** The fields a node keeps in its `fields`: a block's, a link's, an upload's for its collection. */
  fieldsOf: (node: Data) => Field[] | undefined;
}

const editors = new WeakMap<object, Editor | null>();

/** A field's editor, or `undefined` when it isn't Lexical. */
function editorOf(field: RichTextField, configBlocks: Block[]): Editor | undefined {
  const adapter = field.editor as
    | { editorConfig?: { features?: { nodes?: unknown; validations?: unknown } } }
    | undefined;
  if (!isObject(adapter)) return undefined;
  const cached = editors.get(adapter);
  if (cached !== undefined) return cached ?? undefined;

  const features = adapter.editorConfig?.features;
  const blocks = editorBlocks(field, configBlocks);
  if (!blocks || !features || !(features.validations instanceof Map)) {
    editors.set(adapter, null);
    return undefined;
  }
  const summary = extractLexicalSummary(field);
  const link = lexicalFeatureProps(field.editor, "link") ?? {};
  const upload = lexicalFeatureProps(field.editor, "upload") ?? {};
  const fieldList = (value: unknown) => (Array.isArray(value) ? (value as Field[]) : undefined);
  const editor: Editor = {
    validations: features.validations as Map<string, NodeValidation[]>,
    types: new Set([...CORE_NODE_TYPES, ...nodeTypesOf(features)]),
    formatMask: (summary?.textFormats ?? []).reduce((mask, f) => mask | (FORMAT_BITS[f] ?? 0), 0),
    listTypes: new Set(summary?.blockNodes.list?.types),
    blocks,
    fieldsOf: (node) => {
      if (node.type === "block" || node.type === "inlineBlock") {
        const slug = isObject(node.fields) ? node.fields.blockType : undefined;
        return blocks[node.type].find((block) => block.slug === slug)?.fields;
      }
      if (node.type === "link" || node.type === "autolink") return fieldList(link.fields);
      if (node.type === "upload" && typeof node.relationTo === "string") {
        const collections = upload.collections as Record<string, { fields?: unknown }> | undefined;
        return fieldList(collections?.[node.relationTo]?.fields);
      }
      return undefined;
    },
  };
  editors.set(adapter, editor);
  return editor;
}

/**
 * A node as compared with the stored document: Payload keeps relationships as
 * ids, while a client that read the document at a depth sends them populated.
 */
function nodeKey(node: unknown): string {
  const ids = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(ids);
    if (!isObject(value)) return value;
    const out = Object.fromEntries(Object.entries(value).map(([k, v]) => [k, ids(v)]));
    if (typeof out.relationTo === "string" && isObject(out.value) && "id" in out.value) {
      out.value = out.value.id;
    }
    return out;
  };
  return canonicalJson(ids(node));
}

/** One rich-text value in a write, and where it sits. */
interface RichTextValue {
  field: RichTextField;
  editor: Editor;
  value: { root: { children: unknown[] } };
  holder: Data;
  /** Its path in the data, locale included where the data has it: `aside.de.body`. */
  path: string;
  /** Its path without the locale, as Payload names a field in a validation error. */
  fieldPath: string;
  locale?: string;
}

/**
 * Every Lexical rich-text value `data` holds, at any depth and in every locale
 * of a `locale: "all"` write, including the rich text in the fields of the
 * blocks, links and uploads inside rich text, which each have their own editor.
 */
function richTextValues(
  fields: Field[],
  data: Data,
  configBlocks: Block[],
  allLocales: boolean,
): RichTextValue[] {
  const found: RichTextValue[] = [];
  const walk = (
    fields: Field[],
    data: Data,
    options: { allLocales: boolean; path?: string; fieldPath?: string; locale?: string },
  ) =>
    eachDataField(
      fields,
      data,
      configBlocks,
      (field, holder, key, path, _top, { fieldPath, locale }) => {
        const value = holder[key];
        if (field.type !== "richText" || !isRichText(value)) return;
        const editor = editorOf(field, configBlocks);
        if (!editor) return;
        found.push({ field, editor, value, holder, path, fieldPath, locale });
        const inNodes = (nodes: unknown[], at: string, fieldAt: string) =>
          nodes.forEach((node, index) => {
            if (!isObject(node)) return;
            const here = `${at}.${index}`;
            const fieldHere = `${fieldAt}.${index}`;
            const nested = isObject(node.fields) ? editor.fieldsOf(node) : undefined;
            if (nested) {
              walk(nested, node.fields as Data, {
                allLocales: false,
                path: `${here}.fields.`,
                fieldPath: `${fieldHere}.fields.`,
                locale,
              });
            }
            if (Array.isArray(node.children)) {
              inNodes(node.children, `${here}.children`, `${fieldHere}.children`);
            }
          });
        inNodes(value.root.children, path, fieldPath);
      },
      options,
    );
  walk(fields, data, { allLocales });
  return found;
}

interface ValidateRichTextArgs {
  fields: Field[];
  data: Data;
  /** The document as stored, whose nodes are left alone where a write keeps them. */
  originalDoc?: unknown;
  configBlocks: Block[];
  /** `data` is written with `locale: "all"`: localized fields hold a value per locale. */
  allLocales: boolean;
  /** What a field's `validate` gets from Payload, besides the field and its path. */
  options: {
    id?: number | string;
    collectionSlug?: string;
    operation: string;
    req: PayloadRequest;
  };
}

/**
 * Check every rich-text value `data` sets against its field's editor, at any
 * depth and in every locale of a `locale: "all"` write: the node types it
 * registers, the text formats and list types its features enable, the blocks
 * it enables, and its own node validations. Answers one problem per rich-text
 * value that has one, the first, with the path of its node in the message
 * (`content.en.0 (locale en): heading node failed to validate: …`) and the
 * field's path without the locale as `path`, as Payload reports a field.
 *
 * The fields of blocks, links and uploads aren't validated, as that would hold
 * a draft to their required fields; the rich text in them is checked as a
 * field of its own. Nodes the same field already holds unchanged in the same
 * locale are skipped with all they contain, so a document saved before the
 * check stays editable.
 */
export async function validateRichText(
  args: ValidateRichTextArgs,
): Promise<{ path: string; message: string }[]> {
  const { configBlocks, options } = args;

  // Stored nodes by field config and locale: rows and node positions move
  // between a write and the stored document, the field they belong to doesn't.
  const stored = new Map<RichTextField, Map<string, Set<string>>>();
  if (isObject(args.originalDoc)) {
    const values = richTextValues(args.fields, args.originalDoc, configBlocks, args.allLocales);
    for (const { field, locale = "", value } of values) {
      const byLocale = stored.get(field) ?? new Map<string, Set<string>>();
      const nodes = byLocale.get(locale) ?? new Set<string>();
      const add = (list: unknown[]) =>
        list.forEach((node) => {
          if (!isObject(node)) return;
          nodes.add(nodeKey(node));
          if (Array.isArray(node.children)) add(node.children);
        });
      add(value.root.children);
      byLocale.set(locale, nodes);
      stored.set(field, byLocale);
    }
  }

  const problems: { path: string; message: string }[] = [];
  const values = richTextValues(args.fields, args.data, configBlocks, args.allLocales);
  for (const { field, editor, value, holder, path, fieldPath, locale } of values) {
    const kept = stored.get(field)?.get(locale ?? "") ?? new Set<string>();
    const validation = {
      value,
      options: {
        ...field,
        ...options,
        data: args.data,
        event: "submit",
        path: fieldPath.split("."),
        preferences: { fields: {} },
        required: false,
        siblingData: holder,
      },
    };
    const where = (at: string) => (locale ? `${at} (locale ${locale})` : at);

    const problemOf = async (node: Data, type: string): Promise<string | undefined> => {
      if (!editor.types.has(type)) {
        return `node type ${JSON.stringify(node.type)} is not enabled in this rich text field.`;
      }
      if (type === "block" || type === "inlineBlock") {
        const slug = isObject(node.fields) ? node.fields.blockType : undefined;
        // Its fields are left to publish; the rich text in them is checked on its own.
        return editor.blocks[type].some((block) => block.slug === slug)
          ? undefined
          : `${type} "${String(slug)}" is not enabled in this rich text field.`;
      }
      if (type === "text" && node.format !== undefined) {
        const { format } = node;
        if (typeof format !== "number" || !Number.isInteger(format) || format < 0) {
          return `text format ${JSON.stringify(format)} is not a bitmask of formats.`;
        }
        const outside = Object.keys(FORMAT_BITS).filter(
          (name) => format & FORMAT_BITS[name] && !(editor.formatMask & FORMAT_BITS[name]),
        );
        if (format >= 128) outside.push(String(format & ~127));
        if (outside.length) {
          return `text format ${outside.join(", ")} ${outside.length > 1 ? "are" : "is"} not enabled in this rich text field.`;
        }
      }
      if (type === "list" && typeof node.listType === "string") {
        if (!editor.listTypes.has(node.listType)) {
          return `list type ${JSON.stringify(node.listType)} is not enabled in this rich text field.`;
        }
      }
      for (const validate of editor.validations.get(type) ?? []) {
        let result: unknown;
        try {
          result = await validate({ node, nodeValidations: editor.validations, validation });
        } catch (err) {
          result = err instanceof Error ? err.message : String(err);
        }
        if (result !== true) return `${type} node failed to validate: ${String(result)}`;
      }
      return undefined;
    };

    const check = async (nodes: unknown[], at: string): Promise<string | undefined> => {
      for (const [index, node] of nodes.entries()) {
        const here = `${at}.${index}`;
        if (!isObject(node) || kept.has(nodeKey(node))) continue;
        const type = String(node.type);
        const problem = await problemOf(node, type);
        if (problem) return `${where(here)}: ${problem}`;
        if (type !== "block" && type !== "inlineBlock" && Array.isArray(node.children)) {
          const inner = await check(node.children, `${here}.children`);
          if (inner) return inner;
        }
      }
      return undefined;
    };

    const problem = await check(value.root.children, path);
    if (problem) problems.push({ path: fieldPath, message: problem });
  }
  return problems;
}
