/** Walking `create` and `update` data by schema, and naming what a read selects. */

import type { Block, Field, FieldAffectingData, SelectIncludeType, SelectType } from "payload";
import { fieldAffectsData, getSelectMode, tabHasName } from "payload/shared";

type Data = Record<string, unknown>;

const isObject = (value: unknown): value is Data =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The blocks a blocks field allows, resolving references to the config's blocks. */
export function fieldBlocks(
  field: Extract<Field, { type: "blocks" }>,
  configBlocks: Block[],
): Block[] {
  const refs = (field.blockReferences ?? []).map((ref) =>
    typeof ref === "string" ? configBlocks.find((block) => block.slug === ref) : ref,
  );
  return [...refs, ...field.blocks].filter((block): block is Block => block !== undefined);
}

/** The fields of an array row, or of a block row by its `blockType`. */
export function rowFields(
  field: Extract<Field, { type: "array" | "blocks" }>,
  configBlocks: Block[],
  blockType: unknown,
): Field[] {
  if (field.type === "array") return field.fields;
  return fieldBlocks(field, configBlocks).find((block) => block.slug === blockType)?.fields ?? [];
}

/**
 * Calls `visit` for every field `data` sets, at any depth: through groups,
 * named tabs and the rows of arrays and blocks. `path` is the field's dot path
 * in `data`, `top` the top-level field holding it.
 */
export function eachDataField(
  fields: Field[],
  data: Data,
  configBlocks: Block[],
  visit: (field: FieldAffectingData, holder: Data, path: string, top: string) => void,
  path = "",
  top?: string,
): void {
  const into = (fields: Field[], data: Data, path: string, top: string | undefined) =>
    eachDataField(fields, data, configBlocks, visit, path, top);
  for (const field of fields) {
    if (field.type === "tabs") {
      for (const tab of field.tabs) {
        if (!tabHasName(tab)) into(tab.fields, data, path, top);
        else if (isObject(data[tab.name])) {
          into(tab.fields, data[tab.name] as Data, `${path}${tab.name}.`, top ?? tab.name);
        }
      }
      continue;
    }
    if (!fieldAffectsData(field)) {
      if ("fields" in field) into(field.fields, data, path, top);
      continue;
    }
    if (!(field.name in data)) continue;
    const value = data[field.name];
    const here = `${path}${field.name}`;
    const key = top ?? field.name;
    visit(field, data, here, key);

    if (field.type === "group" && isObject(value)) {
      into(field.fields, value, `${here}.`, key);
    } else if ((field.type === "array" || field.type === "blocks") && Array.isArray(value)) {
      value.forEach((row, index) => {
        if (!isObject(row)) return;
        into(rowFields(field, configBlocks, row.blockType), row, `${here}.${index}.`, key);
      });
    }
  }
}

type Mode = "include" | "exclude";

/**
 * `select` with every field under an array named, in include mode.
 *
 * Payload's Drizzle adapters read an array selected as a whole (`true`, or
 * left in by an exclude select) without the values its rows keep in side
 * tables: relationships to several collections, `hasMany` relationships,
 * texts and numbers. A select that names the array's fields reads them.
 * Drop once payloadcms/payload#20079 is fixed in the lowest supported Payload.
 */
export function selectFields(
  fields: Field[],
  select: SelectType,
  configBlocks: Block[],
): SelectIncludeType {
  return pick(fields, select, getSelectMode(select), configBlocks);
}

/** What a field nests: the fields of a group, named tab or array row, or a blocks field's blocks. */
type Nested = { fields: Field[] } | { blocks: Block[] } | undefined;

function pick(
  fields: Field[],
  select: SelectType | undefined,
  mode: Mode,
  configBlocks: Block[],
): SelectIncludeType {
  const out: SelectIncludeType = {};
  const add = (name: string, nested: Nested) => {
    const value = select?.[name];
    if (value === false || (value === undefined && mode === "include")) return;
    out[name] =
      typeof value === "object"
        ? inside(nested, value, mode, configBlocks)
        : inside(nested, undefined, "exclude", configBlocks);
  };
  for (const field of fields) {
    if (field.type === "tabs") {
      for (const tab of field.tabs) {
        if (tabHasName(tab)) add(tab.name, tab);
        else Object.assign(out, pick(tab.fields, select, mode, configBlocks));
      }
    } else if (!fieldAffectsData(field)) {
      if ("fields" in field) Object.assign(out, pick(field.fields, select, mode, configBlocks));
    } else if (field.type === "array" || field.type === "group") {
      add(field.name, field);
    } else if (field.type === "blocks") {
      add(field.name, { blocks: fieldBlocks(field, configBlocks) });
    } else {
      add(field.name, undefined);
    }
  }
  return out;
}

/** What to select inside a field, from the part of the select that names it. */
function inside(
  nested: Nested,
  select: SelectType | undefined,
  mode: Mode,
  configBlocks: Block[],
): SelectIncludeType | true {
  if (!nested) return true;
  if ("fields" in nested) return pick(nested.fields, select, mode, configBlocks);
  const out: SelectIncludeType = {};
  for (const block of nested.blocks) {
    const value = select?.[block.slug];
    if (value === false || (value === undefined && mode === "include")) continue;
    out[block.slug] =
      typeof value === "object"
        ? pick(block.fields, value, mode, configBlocks)
        : pick(block.fields, undefined, "exclude", configBlocks);
  }
  return out;
}
