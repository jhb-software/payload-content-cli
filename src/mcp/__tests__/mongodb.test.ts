/** What only a MongoDB refuses. Needs `DATABASE_URL`; each run uses a database of its own. */

import { mongooseAdapter } from "@payloadcms/db-mongodb";
import type { Payload } from "payload";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createMcpContentTools } from "../index.js";
import { boot, call, open, toolNamed } from "./payload.js";

const databaseUrl = process.env.DATABASE_URL;
if (process.env.CI_REQUIRE_INTEGRATION === "1" && !databaseUrl) {
  throw new Error(
    "CI_REQUIRE_INTEGRATION=1 is set but DATABASE_URL is missing — the MongoDB tests would be silently skipped.",
  );
}

describe.skipIf(!databaseUrl)("blocks sharing a field name, on MongoDB", () => {
  let payload: Payload;
  let id: string;
  let rows: { id: string }[];

  beforeAll(async () => {
    const url = new URL(databaseUrl!);
    url.pathname = `/payload-content-cli-mcp-${Date.now()}`;
    payload = await boot(
      "mcp-mongodb",
      {
        collections: [
          {
            slug: "pages",
            access: open,
            versions: { drafts: true },
            fields: [
              {
                name: "blocks",
                type: "blocks",
                blocks: [
                  { slug: "table", fields: [{ name: "caption", type: "text" }] },
                  {
                    slug: "faq",
                    fields: [
                      { name: "items", type: "array", fields: [{ name: "title", type: "text" }] },
                    ],
                  },
                  {
                    slug: "links",
                    fields: [
                      { name: "items", type: "array", fields: [{ name: "url", type: "text" }] },
                    ],
                  },
                  {
                    slug: "section",
                    fields: [
                      {
                        name: "blocks",
                        type: "blocks",
                        blocks: [
                          {
                            slug: "teaser",
                            fields: [
                              {
                                name: "items",
                                type: "relationship",
                                relationTo: "pages",
                                hasMany: true,
                              },
                            ],
                          },
                          {
                            slug: "cards",
                            fields: [
                              {
                                name: "items",
                                type: "array",
                                fields: [{ name: "title", type: "text" }],
                              },
                            ],
                          },
                        ],
                      },
                    ],
                  },
                ],
              },
            ],
          },
        ],
        globals: [
          {
            slug: "footer",
            access: open,
            fields: [
              {
                name: "blocks",
                type: "blocks",
                blocks: [
                  { slug: "table", fields: [{ name: "caption", type: "text" }] },
                  { slug: "faq", fields: [{ name: "title", type: "text" }] },
                ],
              },
            ],
          },
        ],
      },
      // Waits for the indexes, whose late creation would bring the dropped database back.
      mongooseAdapter({ url: url.href, ensureIndexes: true }),
    );
    const page = (await payload.create({
      collection: "pages",
      data: {
        blocks: [
          { blockType: "table", caption: "Before" },
          { blockType: "section", blocks: [{ blockType: "cards", items: [{ title: "Card" }] }] },
          { blockType: "faq", items: [{ title: "Question" }] },
        ],
      } as never,
    })) as unknown as { id: string; blocks: { id: string }[] };
    id = page.id;
    rows = page.blocks.map((row) => ({ id: row.id }));
  });

  afterAll(async () => {
    await payload?.db.connection.dropDatabase();
    await payload?.destroy();
  });

  const tool = (name: string, args: Record<string, unknown>) =>
    call(payload, toolNamed(createMcpContentTools(), name), { collection: "pages", id, ...args });

  it("reads a path inside the blocks", async () => {
    expect(await tool("find", { path: "blocks.1.blocks.0.items.0.title" })).toBe("Card");
  });

  it("selects a part of an array in one block next to the whole array of another", async () => {
    const select = { blocks: { faq: { items: { title: true } }, links: true } };

    expect((await tool("find", { select })).blocks).toContainEqual(
      expect.objectContaining({
        blockType: "faq",
        items: [expect.objectContaining({ title: "Question" })],
      }),
    );
  });

  it.each([
    ["a whole block", { blocks: { section: true } }],
    ["all but one block", { blocks: { table: false } }],
    [
      "a part of a block inside a block",
      { blocks: { section: { blocks: { cards: { items: { title: true } }, teaser: true } } } },
    ],
    [
      "all but a part of a block inside a block",
      { blocks: { section: { blocks: { cards: { items: { id: false } } } } } },
    ],
  ])("selects %s", async (_, select) => {
    expect((await tool("find", { select })).blocks).toContainEqual(
      expect.objectContaining({
        blockType: "section",
        blocks: [
          expect.objectContaining({
            blockType: "cards",
            items: [expect.objectContaining({ title: "Card" })],
          }),
        ],
      }),
    );
  });

  it.each([
    ["one block", { blocks: { table: true } }],
    ["all but one block", { blocks: { faq: false } }],
    ["a part of a block", { blocks: { table: { caption: true } } }],
  ])("selects %s of a global", async (_, select) => {
    const table = { blockType: "table", caption: "Footer" };
    await payload.updateGlobal({ slug: "footer", data: { blocks: [table] } as never });
    const footer = await call(payload, toolNamed(createMcpContentTools(), "find"), {
      collection: "globals/footer",
      select,
    });

    expect(footer.blocks).toEqual([expect.objectContaining(table)]);
  });

  it("updates one block and keeps the rows sent as an id alone", async () => {
    await tool("update", {
      data: { blocks: [{ ...rows[0], caption: "After" }, ...rows.slice(1)] },
    });

    expect(await tool("find", { select: { blocks: true } })).toMatchObject({
      blocks: [
        { blockType: "table", caption: "After" },
        { blockType: "section", blocks: [{ blockType: "cards", items: [{ title: "Card" }] }] },
        { blockType: "faq", items: [{ title: "Question" }] },
      ],
    });
  });
});
