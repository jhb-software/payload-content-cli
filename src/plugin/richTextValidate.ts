/**
 * Checks rich text against its field's editor on every write, drafts included.
 * Payload validates fields only when a document is published, and Lexical's
 * validation lets node types through that the editor doesn't register, which
 * then crash the admin (`parseEditorState: type "…" not found`).
 */

import type { Block, Field, PayloadRequest } from "payload";
import { canonicalJson, isRichText } from "../lexical/view.js";
import { eachDataField, isObject } from "../mcp/dataFields.js";
import { editorBlocks } from "../mcp/richTextData.js";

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

/** Every node in a value, as canonical JSON, so nodes already stored can be recognized. */
export function storedNodes(value: unknown, found = new Set<string>()): Set<string> {
  if (Array.isArray(value)) {
    for (const item of value) storedNodes(item, found);
  } else if (isObject(value)) {
    if (typeof value.type === "string") found.add(canonicalJson(value));
    for (const item of Object.values(value)) storedNodes(item, found);
  }
  return found;
}

export interface ValidateRichTextArgs {
  fields: Field[];
  data: Data;
  configBlocks: Block[];
  /** `data` is written with `locale: "all"`: localized fields hold a value per locale. */
  allLocales: boolean;
  /** Nodes the document already holds, which are left alone with all they contain. */
  stored: Set<string>;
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
 * depth and in every locale of a `locale: "all"` write. Answers one problem per
 * rich-text value that has one, the first, with the path of its node:
 * `content.en.0: heading node failed to validate: …`.
 *
 * Blocks and inline blocks aren't validated as a whole, as that would hold a
 * draft to their required fields; the rich text in their fields is checked as
 * a field of its own. Nodes the document already holds unchanged are skipped
 * with all they contain, so a document saved before the check stays editable.
 */
export async function validateRichText(
  args: ValidateRichTextArgs,
): Promise<{ path: string; message: string }[]> {
  const { configBlocks, stored, options } = args;
  const pending: { field: Field; holder: Data; key: string; path: string }[] = [];
  const collect = (fields: Field[], data: Data, allLocales: boolean, path = "") =>
    eachDataField(
      fields,
      data,
      configBlocks,
      (field, holder, key, path) => {
        if (field.type === "richText") pending.push({ field, holder, key, path });
      },
      { allLocales, path },
    );
  collect(args.fields, args.data, args.allLocales);

  const problems: { path: string; message: string }[] = [];
  // Rich text in blocks is appended while the walk runs, so it is checked as its own field.
  for (let i = 0; i < pending.length; i++) {
    const { field, holder, key, path } = pending[i];
    const features = featuresOf(field);
    const value = holder[key];
    if (!features || !isRichText(value)) continue;
    const types = registeredTypes(features);
    const blocks = editorBlocks(field as never, configBlocks);
    const validation = {
      value,
      options: {
        ...field,
        ...options,
        data: args.data,
        event: "submit",
        path: path.split("."),
        preferences: { fields: {} },
        required: false,
        siblingData: holder,
      },
    };

    const check = async (nodes: unknown[], at: string): Promise<string | undefined> => {
      for (const [index, node] of nodes.entries()) {
        const here = `${at}.${index}`;
        if (!isObject(node) || stored.has(canonicalJson(node))) continue;
        const type = String(node.type);
        if (!types.has(type)) {
          return `${here}: node type ${JSON.stringify(node.type)} is not enabled in this rich text field.`;
        }
        if (type === "block" || type === "inlineBlock") {
          const fields = isObject(node.fields) ? node.fields : undefined;
          const block = blocks?.[type].find((candidate) => candidate.slug === fields?.blockType);
          if (block && fields) collect(block.fields, fields, false, `${here}.fields.`);
          continue;
        }
        for (const validate of features.validations.get(type) ?? []) {
          let result: unknown;
          try {
            result = await validate({
              node,
              nodeValidations: features.validations,
              validation,
            });
          } catch (err) {
            result = err instanceof Error ? err.message : String(err);
          }
          if (result !== true) return `${here}: ${type} node failed to validate: ${String(result)}`;
        }
        if (Array.isArray(node.children)) {
          const problem = await check(node.children, `${here}.children`);
          if (problem) return problem;
        }
      }
      return undefined;
    };

    const problem = await check(value.root.children, path);
    if (problem) problems.push({ path, message: problem });
  }
  return problems;
}
