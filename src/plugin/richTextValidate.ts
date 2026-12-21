/**
 * Checks rich text against its field's editor on every write, drafts included.
 * Payload validates fields only when a document is published, and Lexical's
 * validation lets node types through that the editor doesn't register, which
 * then crash the admin (`parseEditorState: type "…" not found`).
 */

import type { Block, Field, FieldAffectingData, PayloadRequest } from "payload";
import { canonicalJson, isRichText } from "../lexical/view.js";
import { eachDataField, isObject } from "../mcp/dataFields.js";
import { editorBlocks } from "../mcp/richTextData.js";
import {
  LIST_TYPE_BY_FEATURE_KEY,
  TEXT_FORMAT_FEATURE_KEYS,
  lexicalFeatureKeys,
} from "./lexical.js";

type Data = Record<string, unknown>;

type NodeValidation = (args: {
  node: Data;
  nodeValidations: Map<string, NodeValidation[]>;
  validation: { options: Data; value: unknown };
}) => unknown;

/** The parts of a sanitized Lexical editor config the check reads. */
interface EditorFeatures {
  nodes: { node: unknown }[];
  validations: Map<string, NodeValidation[]>;
}

/** Lexical's own nodes, which every editor takes without a feature registering them. */
const CORE_NODE_TYPES = ["root", "text", "linebreak", "tab", "paragraph"];

/** A field's sanitized Lexical features, or `undefined` for another editor. */
function featuresOf(field: Field): EditorFeatures | undefined {
  const features = (field as { editor?: { editorConfig?: { features?: Partial<EditorFeatures> } } })
    .editor?.editorConfig?.features;
  return Array.isArray(features?.nodes) && features.validations instanceof Map
    ? (features as EditorFeatures)
    : undefined;
}

const typesByFeatures = new WeakMap<EditorFeatures, Set<string>>();

/** The node types an editor registers, the way Payload derives them. */
function registeredTypes(features: EditorFeatures): Set<string> {
  let types = typesByFeatures.get(features);
  if (types) return types;
  types = new Set(CORE_NODE_TYPES);
  for (const { node } of features.nodes) {
    const klass = (isObject(node) && "with" in node ? node.replace : node) as {
      getType?: () => unknown;
    };
    try {
      const type = klass?.getType?.();
      if (typeof type === "string") types.add(type);
    } catch {
      // A node class that can't name its type without an instance registers nothing to check.
    }
  }
  typesByFeatures.set(features, types);
  return types;
}

/** Lexical's bit for each text format, by the name the format features use. */
const FORMAT_BITS: Record<string, number> = {
  bold: 1,
  italic: 2,
  strikethrough: 4,
  underline: 8,
  code: 16,
  subscript: 32,
  superscript: 64,
};

/** What an editor allows beyond its node types: the text formats and list types its features enable. */
function allowedMarks(field: Field): { formatMask: number; listTypes: Set<string> } {
  const keys = lexicalFeatureKeys((field as { editor?: unknown }).editor) ?? new Set<string>();
  let formatMask = 0;
  const listTypes = new Set<string>();
  for (const key of keys) {
    const format = TEXT_FORMAT_FEATURE_KEYS[key];
    if (format) formatMask |= FORMAT_BITS[format] ?? 0;
    const listType = LIST_TYPE_BY_FEATURE_KEY[key];
    if (listType) listTypes.add(listType);
  }
  return { formatMask, listTypes };
}

/** The formats a text node's `format` sets outside `mask`, by name, or as the bit when unnamed. */
function formatsOutside(format: number, mask: number): string[] {
  const names: string[] = [];
  for (let bit = 1; bit <= format; bit *= 2) {
    if (format & bit && !(mask & bit)) {
      names.push(Object.keys(FORMAT_BITS).find((name) => FORMAT_BITS[name] === bit) ?? `${bit}`);
    }
  }
  return names;
}

/** One rich-text value in a write, and where it sits. */
interface RichTextValue {
  field: FieldAffectingData;
  value: { root: { children: unknown[] } };
  holder: Data;
  /** Its path in the data, locale included where the data has it: `aside.de.body`. */
  path: string;
  /** Its path without the locale, as Payload names a field in a validation error. */
  fieldPath: string;
  locale?: string;
  /** The field and locale it belongs to, whatever row it is in, to match stored nodes against. */
  key: string;
}

/** Rows and node positions differ between a write and the stored document; the field doesn't. */
const fieldKey = (fieldPath: string, locale?: string) =>
  `${fieldPath
    .split(".")
    .filter((segment) => !/^\d+$/.test(segment) && segment !== "children")
    .join(".")}@${locale ?? ""}`;

/**
 * Every Lexical rich-text value `data` holds, at any depth and in every locale
 * of a `locale: "all"` write, including the rich text in the fields of the
 * blocks and inline blocks inside rich text, which each have their own editor.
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
        if (field.type !== "richText" || !featuresOf(field as Field) || !isRichText(value)) return;
        found.push({
          field,
          value,
          holder,
          path,
          fieldPath,
          locale,
          key: fieldKey(fieldPath, locale),
        });
        const blocks = editorBlocks(field as never, configBlocks);
        const inNodes = (nodes: unknown[], at: string, fieldAt: string) =>
          nodes.forEach((node, index) => {
            if (!isObject(node)) return;
            const here = `${at}.${index}`;
            const fieldHere = `${fieldAt}.${index}`;
            const { type, fields: values } = node;
            if ((type === "block" || type === "inlineBlock") && isObject(values)) {
              const block = blocks?.[type].find((b) => b.slug === values.blockType);
              if (block) {
                walk(block.fields, values, {
                  allLocales: false,
                  path: `${here}.fields.`,
                  fieldPath: `${fieldHere}.fields.`,
                  locale,
                });
              }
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

export interface ValidateRichTextArgs {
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
 * it enables, and its own node validations. Answers one problem per
 * rich-text value that has one, the first, with the path of its node in the
 * message (`content.en.0 (locale en): heading node failed to validate: …`) and
 * the field's path without the locale as `path`, as Payload reports a field.
 *
 * A block or inline block must be one the field's editor enables. Its fields
 * aren't validated, as that would hold a draft to their required fields; the
 * rich text in them is checked as a field of its own. Nodes the same field
 * already holds unchanged in the same locale are skipped with all they
 * contain, so a document saved before the check stays editable.
 */
export async function validateRichText(
  args: ValidateRichTextArgs,
): Promise<{ path: string; message: string }[]> {
  const { configBlocks, options } = args;

  const stored = new Map<string, Set<string>>();
  if (isObject(args.originalDoc)) {
    for (const { key, value } of richTextValues(
      args.fields,
      args.originalDoc,
      configBlocks,
      args.allLocales,
    )) {
      const nodes = stored.get(key) ?? new Set<string>();
      const add = (list: unknown[]) =>
        list.forEach((node) => {
          if (!isObject(node)) return;
          nodes.add(canonicalJson(node));
          if (Array.isArray(node.children)) add(node.children);
        });
      add(value.root.children);
      stored.set(key, nodes);
    }
  }

  const problems: { path: string; message: string }[] = [];
  for (const { field, value, holder, path, fieldPath, locale, key } of richTextValues(
    args.fields,
    args.data,
    configBlocks,
    args.allLocales,
  )) {
    const features = featuresOf(field as Field)!;
    const types = registeredTypes(features);
    const blocks = editorBlocks(field as never, configBlocks);
    const kept = stored.get(key) ?? new Set<string>();
    const marks = allowedMarks(field as Field);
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

    const check = async (nodes: unknown[], at: string): Promise<string | undefined> => {
      for (const [index, node] of nodes.entries()) {
        const here = `${at}.${index}`;
        if (!isObject(node) || kept.has(canonicalJson(node))) continue;
        const type = String(node.type);
        if (!types.has(type)) {
          return `${where(here)}: node type ${JSON.stringify(node.type)} is not enabled in this rich text field.`;
        }
        if (type === "block" || type === "inlineBlock") {
          const slug = isObject(node.fields) ? node.fields.blockType : undefined;
          if (!blocks?.[type].some((block) => block.slug === slug)) {
            return `${where(here)}: ${type} "${String(slug)}" is not enabled in this rich text field.`;
          }
          // The rich text in its fields is checked on its own, and the rest left to publish.
          continue;
        }
        if (type === "text" && typeof node.format === "number") {
          const outside = formatsOutside(node.format, marks.formatMask);
          if (outside.length) {
            return `${where(here)}: text format ${outside.join(", ")} ${outside.length > 1 ? "are" : "is"} not enabled in this rich text field.`;
          }
        }
        if (type === "list" && typeof node.listType === "string") {
          if (!marks.listTypes.has(node.listType)) {
            return `${where(here)}: list type ${JSON.stringify(node.listType)} is not enabled in this rich text field.`;
          }
        }
        for (const validate of features.validations.get(type) ?? []) {
          let result: unknown;
          try {
            result = await validate({ node, nodeValidations: features.validations, validation });
          } catch (err) {
            result = err instanceof Error ? err.message : String(err);
          }
          if (result !== true) {
            return `${where(here)}: ${type} node failed to validate: ${String(result)}`;
          }
        }
        if (Array.isArray(node.children)) {
          const problem = await check(node.children, `${here}.children`);
          if (problem) return problem;
        }
      }
      return undefined;
    };

    const problem = await check(value.root.children, path);
    if (problem) problems.push({ path: fieldPath, message: problem });
  }
  return problems;
}
