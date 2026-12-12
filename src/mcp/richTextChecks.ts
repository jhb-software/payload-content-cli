import type { PayloadRequest } from "payload";
import {
  getBlockSchema,
  getEntitySchema,
  type FieldSchema,
  type LexicalFeatureSummary,
} from "../plugin/index.js";
import { canonicalJson, isRichText } from "../lexical/view.js";
import { registeredNodeTypes } from "../plugin/lexical.js";
import { hasDrafts, type Target } from "./target.js";

/** `{relationTo, value}` pairs anywhere in a value: link targets, upload nodes, polymorphic relationships. */
function collectReferences(value: unknown, found = new Map<string, [string, unknown]>()) {
  if (Array.isArray(value)) {
    for (const item of value) collectReferences(item, found);
  } else if (typeof value === "object" && value !== null) {
    const record = value as Record<string, unknown>;
    const { relationTo, value: id } = record;
    if (typeof relationTo === "string" && (typeof id === "string" || typeof id === "number")) {
      found.set(`${relationTo}:${id}`, [relationTo, id]);
    }
    for (const item of Object.values(record)) collectReferences(item, found);
  }
  return found;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isBlockNode(
  value: unknown,
): value is { type: string; fields: Record<string, unknown> } {
  return (
    isRecord(value) &&
    (value.type === "block" || value.type === "inlineBlock") &&
    isRecord(value.fields)
  );
}

/** A block as it was: its id and its type, since an edit can keep one and change the other. */
function blockKey(node: { type: string; fields: Record<string, unknown> }): string | undefined {
  const { id, blockType } = node.fields;
  return typeof id === "string" ? `${node.type}:${id}:${String(blockType)}` : undefined;
}

/** Every block in a value, nested rich text included. */
function blockKeysIn(value: unknown, found = new Set<string>()): Set<string> {
  if (Array.isArray(value)) {
    for (const item of value) blockKeysIn(item, found);
  } else if (isRecord(value)) {
    const key = isBlockNode(value) ? blockKey(value) : undefined;
    if (key) found.add(key);
    for (const item of Object.values(value)) blockKeysIn(item, found);
  }
  return found;
}

function hasRoot(value: unknown): value is { root: { children: unknown[] } } {
  return isRecord(value) && isRecord(value.root) && Array.isArray(value.root.children);
}

/** `"a", "b" or "c"`. */
function orList(values: string[]): string {
  const quoted = values.map((value) => JSON.stringify(value));
  return quoted.length > 1
    ? `${quoted.slice(0, -1).join(", ")} or ${quoted[quoted.length - 1]}`
    : (quoted[0] ?? "none");
}

/** The node types a field's editor takes, worked out once per editor. */
const typesByEditor = new WeakMap<LexicalFeatureSummary, ReturnType<typeof registeredNodeTypes>>();

function typesOf(features: LexicalFeatureSummary) {
  let types = typesByEditor.get(features);
  if (!types) typesByEditor.set(features, (types = registeredNodeTypes(features)));
  return types;
}

/** The shorthand this editor takes, to name beside its node types. */
function shorthandOf(features: LexicalFeatureSummary): string {
  const { heading, list, horizontalrule } = features.blockNodes;
  return [
    "p",
    ...(heading?.sizes ?? []),
    ...(list?.types.includes("bullet") ? ["ul"] : []),
    ...(list?.types.includes("number") ? ["ol"] : []),
    ...(horizontalrule ? ["hr"] : []),
  ].join(", ");
}

/**
 * What is wrong with a node the editor holding it wouldn't take: a type it
 * doesn't register, a heading size or list type it doesn't have. Payload
 * stores these on a draft write and refuses them only at publish, or never.
 * A block is left to the block check, which names the blocks allowed.
 *
 * Not the editor's own node validations: those for blocks, links and uploads
 * validate their fields as a publish does, required ones included, which a
 * draft may leave empty; Payload checks no `listType` at all.
 */
function nodeProblem(
  node: Record<string, unknown>,
  features: LexicalFeatureSummary,
): string | undefined {
  if (isBlockNode(node)) return undefined;
  const types = typesOf(features);
  if (typeof node.type === "string" && !types.all.has(node.type)) {
    return `"${node.type}" is not a node type this field takes; use ${orList(types.authored)} (shorthand: ${shorthandOf(features)}).`;
  }
  if (node.type === "heading") {
    const sizes = features.blockNodes.heading?.sizes ?? [];
    if (!sizes.includes(node.tag as string)) {
      return `tag ${JSON.stringify(node.tag)} is not a heading size here; use ${orList(sizes)}.`;
    }
  }
  if (node.type === "list") {
    const listTypes = features.blockNodes.list?.types ?? [];
    if (!listTypes.includes(node.listType as never)) {
      return `listType ${JSON.stringify(node.listType)} is not a list type here; use ${orList(listTypes)}.`;
    }
    if (node.tag !== "ul" && node.tag !== "ol") {
      return `tag ${JSON.stringify(node.tag)} is not a list tag; use "ul" or "ol", or leave it out.`;
    }
  }
  return undefined;
}

/** Rich text inside a block's fields, which a node's own key leaves out. */
function withoutRichText(value: unknown): unknown {
  if (isRichText(value)) return undefined;
  if (Array.isArray(value)) return value.map(withoutRichText);
  if (!isRecord(value)) return value;
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, withoutRichText(v)]));
}

/**
 * A node as itself, without the nodes inside it: editing a node's text
 * changes every node above it, which are still the ones stored.
 */
function nodeKey(node: Record<string, unknown>): string {
  return canonicalJson({ ...node, children: undefined, fields: withoutRichText(node.fields) });
}

/** Every node in a value, by `nodeKey`, so nodes an edit kept as they were can be told apart. */
function nodesIn(value: unknown, found = new Set<string>()): Set<string> {
  if (Array.isArray(value)) {
    for (const item of value) nodesIn(item, found);
  } else if (isRecord(value)) {
    if (typeof value.type === "string") found.add(nodeKey(value));
    for (const item of Object.values(value)) nodesIn(item, found);
  }
  return found;
}

/**
 * The first node the edit added that the rich text holding it doesn't take,
 * prefixed with its path: a node type, heading size or list type its editor
 * lacks, or a block it doesn't allow. Walks the written value along the
 * field's schema, through blocks into the rich text inside them, since each
 * rich-text field has its own editor. Nodes and blocks that were there before
 * the edit are left alone, though nodes added inside them are checked.
 */
async function findInvalidNode(
  value: unknown,
  field: FieldSchema,
  before: unknown,
  existingNodes: Set<string>,
  req: PayloadRequest,
): Promise<string | undefined> {
  const existingBlocks = blockKeysIn(before);
  const blockFields = new Map<string, FieldSchema[] | undefined>();
  const fieldsOfBlock = async (slug: string) => {
    if (!blockFields.has(slug)) {
      const schema = await getBlockSchema({ req, slugs: [slug], blocks: "inline" }).catch(
        () => undefined,
      );
      blockFields.set(slug, schema?.[0]?.fields);
    }
    return blockFields.get(slug);
  };

  const inNodes = async (
    nodes: unknown[],
    field: FieldSchema,
    path: string,
  ): Promise<string | undefined> => {
    const features = field.lexicalFeatures;
    for (const [i, node] of nodes.entries()) {
      const here = `${path}.${i}`;
      if (!isRecord(node)) continue;
      const problem = features && !existingNodes.has(nodeKey(node)) && nodeProblem(node, features);
      if (problem) return `${here}: ${problem}`;
      if (isBlockNode(node)) {
        const slug = String(node.fields.blockType);
        const kind = node.type === "block" ? "block" : "inlineBlock";
        const allowed =
          kind === "block"
            ? features?.blockNodes.block?.slugs
            : features?.inlineNodes?.inlineBlock?.slugs;
        const key = blockKey(node);
        const isNew = !(key && existingBlocks.has(key));
        const schema = await fieldsOfBlock(slug);
        if (isNew && features && !allowed?.includes(slug)) {
          return `${here}: ${kind === "block" ? "Block" : "Inline block"} "${slug}" isn't allowed in ${field.name}. Allowed: ${allowed?.join(", ") || "none"}.`;
        }
        if (isNew && !schema) return `${here}: No block with slug "${slug}".`;
        const problem = schema && (await inFields(node.fields, schema, `${here}.fields`));
        if (problem) return problem;
      }
      const { children } = node as { children?: unknown };
      if (Array.isArray(children)) {
        const problem = await inNodes(children, field, `${here}.children`);
        if (problem) return problem;
      }
    }
    return undefined;
  };

  const inFields = async (
    data: unknown,
    fields: FieldSchema[],
    path: string,
  ): Promise<string | undefined> => {
    if (!isRecord(data)) return undefined;
    for (const field of fields) {
      const value = data[field.name];
      const here = path ? `${path}.${field.name}` : field.name;
      const rows = Array.isArray(value) ? value : [value];
      const rowPath = (i: number) => (Array.isArray(value) ? `${here}.${i}` : here);
      let problem: string | undefined;
      if (field.type === "richText" && hasRoot(value)) {
        problem = await inNodes(value.root.children, field, here);
      } else if (field.blocks) {
        for (const [i, row] of rows.entries()) {
          const block = field.blocks.find((b) => isRecord(row) && b.slug === row.blockType);
          problem ??= block && (await inFields(row, block.fields, rowPath(i)));
        }
      } else if (field.fields) {
        for (const [i, row] of rows.entries()) {
          problem ??= await inFields(row, field.fields, rowPath(i));
        }
      }
      if (problem) return problem;
    }
    return undefined;
  };

  return inFields({ [field.name]: value }, [field], "");
}

/**
 * What the edit added that Payload won't catch on a draft write: a node the
 * rich text holding it doesn't take, or a reference to a document that
 * doesn't exist. Only additions are checked, so a field that already holds a
 * broken link can still be edited elsewhere.
 */
export async function findAddedProblem(
  before: unknown,
  after: unknown,
  target: Target,
  fieldName: string,
  req: PayloadRequest,
): Promise<string | undefined> {
  const existing = nodesIn(before);
  if ([...nodesIn(after)].some((node) => !existing.has(node))) {
    const { fields } = await getEntitySchema({
      req,
      type: target.kind,
      slug: target.slug,
      blocks: "inline",
    });
    const field = fields.find((f) => f.name === fieldName);
    const problem = field && (await findInvalidNode(after, field, before, existing, req));
    if (problem) return problem;
  }

  const knownRefs = collectReferences(before);
  for (const [key, [relationTo, id]] of collectReferences(after)) {
    if (knownRefs.has(key)) continue;
    const collection = req.payload.collections[relationTo];
    if (!collection) {
      return `The value links to "${relationTo}", which is not a collection. Set relationTo to the collection's slug.`;
    }
    const found = await req.payload.findByID({
      collection: relationTo,
      id: id as string | number,
      depth: 0,
      draft: hasDrafts(collection.config),
      select: {},
      disableErrors: true,
      overrideAccess: false,
      req,
    });
    if (!found) return `The value links to ${relationTo} "${id}", which doesn't exist.`;
  }
  return undefined;
}
