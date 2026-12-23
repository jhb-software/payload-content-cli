/** Walking `create` and `update` data by schema, and naming what a read selects. */

import type {
  Block,
  Field,
  FieldAffectingData,
  Payload,
  SelectIncludeType,
  SelectType,
} from "payload";
import { fieldAffectsData, getSelectMode, tabHasName } from "payload/shared";

type Data = Record<string, unknown>;

export const isObject = (value: unknown): value is Data =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Blocks, and slugs naming the config's blocks, as blocks. Slugs the config lacks are dropped. */
export function resolveBlocks(list: unknown, configBlocks: Block[]): Block[] {
  return (Array.isArray(list) ? list : [])
    .map((block) =>
      typeof block === "string" ? configBlocks.find((config) => config.slug === block) : block,
    )
    .filter((block): block is Block => isObject(block));
}

/** The blocks a blocks field allows, resolving references to the config's blocks. */
export function fieldBlocks(
  field: Extract<Field, { type: "blocks" }>,
  configBlocks: Block[],
): Block[] {
  return resolveBlocks([...(field.blockReferences ?? []), ...field.blocks], configBlocks);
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
 * Where a visited value sits: `locale` is the locale it holds in a
 * `locale: "all"` write (`undefined` otherwise, or for a value all locales
 * share), and `fieldPath` its path without that locale, as Payload names the
 * field in a validation error.
 */
export interface DataFieldPlace {
  locale?: string;
  fieldPath: string;
}

/** What `eachDataField` hands `visit`: the field's value is `holder[key]`. */
export type DataFieldVisit = (
  field: FieldAffectingData,
  holder: Data,
  key: string,
  path: string,
  top: string,
  place: DataFieldPlace,
) => void;

/**
 * Calls `visit` for every field `data` sets, at any depth: through groups,
 * named tabs and the rows of arrays and blocks. `path` is the field's dot path
 * in `data`, `top` the top-level field holding it.
 *
 * `allLocales`: `data` is written with `locale: "all"`, so a localized field
 * holds one value per locale (`{ en: …, de: … }`). Each is visited on its own,
 * with the locale in its path where `data` has it (`body.de`, or
 * `aside.de.body` inside a localized group). Fields inside a localized one hold
 * a single value, as Payload localizes a field only once.
 *
 * `path`, `top`, `fieldPath` and `locale` place `data` inside a larger value,
 * such as a block node's fields inside rich text.
 */
export function eachDataField(
  fields: Field[],
  data: Data,
  configBlocks: Block[],
  visit: DataFieldVisit,
  {
    allLocales = false,
    path = "",
    top,
    fieldPath = path,
    locale,
  }: {
    allLocales?: boolean;
    path?: string;
    top?: string;
    fieldPath?: string;
    locale?: string;
  } = {},
): void {
  // `keyed`: localized values below are keyed by locale (a `locale: "all"` write
  // outside any localized field). `at`: the path without locales, and the locale.
  const visitValue = (
    field: FieldAffectingData,
    holder: Data,
    key: string,
    path: string,
    top: string,
    keyed: boolean,
    at: DataFieldPlace,
  ) => {
    visit(field, holder, key, path, top, at);
    const own = holder[key];
    if (field.type === "group" && isObject(own)) {
      into(field.fields, own, `${path}.`, top, keyed, { ...at, fieldPath: `${at.fieldPath}.` });
    } else if ((field.type === "array" || field.type === "blocks") && Array.isArray(own)) {
      own.forEach((row, index) => {
        if (!isObject(row)) return;
        into(rowFields(field, configBlocks, row.blockType), row, `${path}.${index}.`, top, keyed, {
          ...at,
          fieldPath: `${at.fieldPath}.${index}.`,
        });
      });
    }
  };
  const into = (
    fields: Field[],
    data: Data,
    path: string,
    top: string | undefined,
    keyed: boolean,
    at: DataFieldPlace,
  ) => {
    for (const field of fields) {
      if (field.type === "tabs") {
        for (const tab of field.tabs) {
          const value = tabHasName(tab) ? data[tab.name] : undefined;
          if (!tabHasName(tab)) into(tab.fields, data, path, top, keyed, at);
          else if (keyed && tab.localized && isObject(value)) {
            for (const [locale, values] of Object.entries(value)) {
              if (isObject(values)) {
                into(tab.fields, values, `${path}${tab.name}.${locale}.`, top ?? tab.name, false, {
                  fieldPath: `${at.fieldPath}${tab.name}.`,
                  locale,
                });
              }
            }
          } else if (isObject(value)) {
            into(
              tab.fields,
              value,
              `${path}${tab.name}.`,
              top ?? tab.name,
              keyed && !tab.localized,
              { ...at, fieldPath: `${at.fieldPath}${tab.name}.` },
            );
          }
        }
        continue;
      }
      if (!fieldAffectsData(field)) {
        if ("fields" in field) into(field.fields, data, path, top, keyed, at);
        continue;
      }
      if (!(field.name in data)) continue;
      const here = `${path}${field.name}`;
      const fieldHere = `${at.fieldPath}${field.name}`;
      const key = top ?? field.name;
      const byLocale = data[field.name];
      if (keyed && field.localized && isObject(byLocale)) {
        for (const locale of Object.keys(byLocale)) {
          visitValue(field, byLocale, locale, `${here}.${locale}`, key, false, {
            fieldPath: fieldHere,
            locale,
          });
        }
      } else {
        visitValue(field, data, field.name, here, key, keyed && !field.localized, {
          ...at,
          fieldPath: fieldHere,
        });
      }
    }
  };
  into(fields, data, path, top, allLocales, { fieldPath, locale });
}

type Mode = "include" | "exclude";

/**
 * `select` with every field under an array named, in include mode.
 *
 * Payload's Drizzle adapters read an array selected as a whole (`true`, or
 * left in by an exclude select) without the values its rows keep in side
 * tables: relationships to several collections, `hasMany` relationships,
 * texts and numbers. A select that names the array's fields reads them.
 *
 * Drop once payloadcms/payload#20079 is fixed in the lowest supported Payload:
 * delete `Walk.expand` and `Walk.within`, and pass the select to Payload as is
 * on Drizzle. MongoDB still needs `readSelect`.
 *
 * `extraKeys`: what Payload returns besides the schema's fields, such as a
 * global's `globalType`, kept as the select asks. `expand: false` is for
 * MongoDB, see `readSelect`.
 */
export function selectFields(
  fields: Field[],
  select: SelectType,
  configBlocks: Block[],
  extraKeys: string[] = [],
  expand = true,
): SelectIncludeType {
  const mode = getSelectMode(select);
  const out = pick(fields, select, mode, { configBlocks, expand, within: new Set() });
  for (const key of extraKeys) {
    if (select[key] === true || (mode === "exclude" && select[key] === undefined)) out[key] = true;
  }
  return out;
}

/**
 * The select a read passes to Payload. MongoDB can't read a blocks field by
 * block: blocks share the paths of their fields, so it refuses some selects
 * ("Path collision"), and Payload drops rows whose `blockType` it didn't read.
 * There, a blocks field is read whole and other whole fields stay `true`.
 *
 * The dropped rows are payloadcms/payload#20738. Its fix alone doesn't make
 * this unnecessary: the path collisions remain.
 */
export function readSelect(
  payload: Payload,
  fields: Field[],
  select: SelectType,
  extraKeys: string[] = [],
): SelectType {
  const expand = payload.db.name !== "mongoose";
  return selectFields(fields, select, payload.config.blocks ?? [], extraKeys, expand);
}

/** What a field nests: the fields of a group, named tab or array row, or a blocks field's blocks. */
type Nested = { fields: Field[] } | { blocks: Block[] } | undefined;

type Walk = {
  configBlocks: Block[];
  /** Whether to name every field inside one selected as a whole, and read blocks by slug. */
  expand: boolean;
  /** The blocks the walk is inside of, so a block that nests itself ends the walk. */
  within: Set<string>;
};

function pick(
  fields: Field[],
  select: SelectType | undefined,
  mode: Mode,
  walk: Walk,
): SelectIncludeType {
  const out: SelectIncludeType = {};
  const add = (name: string, nested: Nested) => {
    const value = select?.[name];
    if (value === false || (value === undefined && mode === "include")) return;
    out[name] =
      typeof value === "object"
        ? inside(nested, value, mode, walk)
        : inside(nested, undefined, "exclude", walk);
  };
  for (const field of fields) {
    if (field.type === "tabs") {
      for (const tab of field.tabs) {
        if (tabHasName(tab)) add(tab.name, tab);
        else Object.assign(out, pick(tab.fields, select, mode, walk));
      }
    } else if (!fieldAffectsData(field)) {
      if ("fields" in field) Object.assign(out, pick(field.fields, select, mode, walk));
    } else if (field.type === "array" || field.type === "group") {
      add(field.name, field);
    } else if (field.type === "blocks") {
      add(field.name, { blocks: fieldBlocks(field, walk.configBlocks) });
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
  walk: Walk,
): SelectIncludeType | true {
  if (!nested || (!walk.expand && (!select || "blocks" in nested))) return true;
  if ("fields" in nested) return pick(nested.fields, select, mode, walk);
  const out: SelectIncludeType = {};
  for (const block of nested.blocks) {
    const value = select?.[block.slug];
    if (value === false || (value === undefined && mode === "include")) continue;
    // A block inside itself: as a whole, as Payload reads it without this rewrite.
    if (walk.within.has(block.slug) && typeof value !== "object") {
      out[block.slug] = true;
      continue;
    }
    const within = { ...walk, within: new Set(walk.within).add(block.slug) };
    out[block.slug] =
      typeof value === "object"
        ? pick(block.fields, value, mode, within)
        : pick(block.fields, undefined, "exclude", within);
  }
  return out;
}
