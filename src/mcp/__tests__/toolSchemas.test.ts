import { describe, expect, it } from "vitest";
import { z } from "zod/v3";
import { zodToJsonSchema } from "zod-to-json-schema";
import { createMcpContentTools } from "../index.js";

// The MCP SDK lists a tool's input schema with these options. A schema
// instance used twice is emitted the second time as a bare `$ref`, and
// `z.unknown()` as `{}`: either leaves a property without a type in `tools/list`.
function listedProperties(parameters: Record<string, z.ZodTypeAny>) {
  const schema = zodToJsonSchema(z.object(parameters), {
    strictUnions: true,
    pipeStrategy: "input",
  }) as { properties?: Record<string, unknown> };
  return schema.properties ?? {};
}

function untyped(node: unknown, at: string): string[] {
  if (Array.isArray(node)) return node.flatMap((item, i) => untyped(item, `${at}.${i}`));
  if (typeof node !== "object" || node === null) return [];
  const record = node as Record<string, unknown>;
  const problems: string[] = [];
  if ("$ref" in record) problems.push(`${at} is a $ref`);
  for (const key of ["properties", "additionalProperties", "items", "anyOf"]) {
    const child = record[key];
    if (key === "properties" && child && typeof child === "object") {
      for (const [name, value] of Object.entries(child)) {
        problems.push(...typedProperty(value, `${at}.${name}`));
      }
    } else if (child !== undefined && typeof child === "object") {
      problems.push(...untyped(child, `${at}.${key}`));
    }
  }
  return problems;
}

function typedProperty(value: unknown, at: string): string[] {
  const record = (value ?? {}) as Record<string, unknown>;
  const problems = "type" in record || "anyOf" in record ? [] : [`${at} has no type`];
  return [...problems, ...untyped(record, at)];
}

describe("tool input schemas", () => {
  for (const tool of createMcpContentTools()) {
    it(`gives every ${tool.name} property a type, without $ref`, () => {
      const problems = Object.entries(listedProperties(tool.parameters)).flatMap(([name, value]) =>
        typedProperty(value, name),
      );
      expect(problems).toEqual([]);
    });
  }
});
