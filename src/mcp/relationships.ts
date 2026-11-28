/**
 * Relationship and upload values in `create` and `update` data, checked for a
 * shape their field can store. Payload validates only when publishing, and
 * drops some wrong shapes even then: a bare id for a relationship to several
 * collections, or a `relationTo` the field doesn't allow, is saved as no value.
 */

import type { Block, Field, FieldAffectingData } from "payload";
import { eachDataField } from "./dataFields.js";

type Relationship = Extract<FieldAffectingData, { type: "relationship" | "upload" }>;

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isId = (value: unknown) => typeof value === "string" || typeof value === "number";

/** An id, or a document as find populates it. */
const isDocument = (value: unknown) => isId(value) || (isObject(value) && isId(value.id));

/** Why one value can't be stored in `field`, or undefined when it can. */
function problem(field: Relationship, value: unknown, path: string): string | undefined {
  if (!Array.isArray(field.relationTo)) {
    return isDocument(value)
      ? undefined
      : `${path} takes the id of a ${field.relationTo} document.`;
  }
  const form = `{"relationTo": ${field.relationTo.map((slug) => `"${slug}"`).join(" | ")}, "value": <id>}`;
  if (!isObject(value) || !("relationTo" in value)) {
    return `${path} takes ${form}${isDocument(value) ? ", not a bare id" : ""}.`;
  }
  if (!field.relationTo.includes(String(value.relationTo))) {
    return `${path} takes ${form}, not relationTo ${JSON.stringify(value.relationTo)}.`;
  }
  return isDocument(value.value) ? undefined : `${path} takes ${form}.`;
}

/** Why `data` may not be written: a relationship value in a shape its field can't store. */
export function relationshipRefusal(
  fields: Field[],
  data: Record<string, unknown>,
  configBlocks: Block[] = [],
): string | undefined {
  let found: string | undefined;
  eachDataField(fields, data, configBlocks, (field, holder, path) => {
    if (found || (field.type !== "relationship" && field.type !== "upload")) return;
    const value = holder[field.name];
    if (value === null || value === undefined) return;
    // Payload takes a single value for a hasMany field as a list of one.
    const values = field.hasMany && Array.isArray(value) ? value : [value];
    values.forEach((item, index) => {
      found ??= problem(field, item, values === value ? `${path}.${index}` : path);
    });
  });
  return found && `Refused: ${found}`;
}
