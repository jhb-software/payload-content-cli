import type { Block, Field } from "payload";
import { describe, expect, it } from "vitest";
import { selectFields } from "../dataFields.js";

describe("selectFields", () => {
  it("selects a block that nests itself as a whole at its second level, instead of recursing forever", () => {
    const section: Block = {
      slug: "section",
      fields: [
        { name: "title", type: "text" },
        { name: "children", type: "blocks", blocks: [], blockReferences: ["section"] },
      ],
    };
    const fields: Field[] = [
      { name: "layout", type: "blocks", blocks: [], blockReferences: ["section"] },
    ];

    expect(selectFields(fields, { layout: true }, [section])).toEqual({
      layout: { section: { title: true, children: { section: true } } },
    });
  });
});
