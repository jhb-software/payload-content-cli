import type { Payload } from "payload";
import { beforeAll, describe, expect, it } from "vitest";
import { createMcpContentTools } from "../index.js";
import { boot, call, open, toolNamed } from "./payload.js";

let payload: Payload;
let pageId: number;
let categoryId: number;

const page = { name: "page", type: "relationship", relationTo: ["pages", "categories"] } as const;

beforeAll(async () => {
  payload = await boot("mcp-relationships", {
    collections: [
      { slug: "pages", access: open, fields: [{ name: "title", type: "text" }] },
      { slug: "categories", access: open, fields: [{ name: "title", type: "text" }] },
      {
        slug: "menus",
        access: open,
        versions: { drafts: true },
        fields: [
          { name: "title", type: "text" },
          {
            name: "links",
            type: "array",
            fields: [
              { name: "label", type: "text" },
              page,
              { name: "related", type: "relationship", relationTo: "pages", hasMany: true },
              {
                name: "mixed",
                type: "relationship",
                relationTo: ["pages", "categories"],
                hasMany: true,
              },
              { name: "tags", type: "text", hasMany: true },
              { name: "children", type: "array", fields: [page] },
            ],
          },
          {
            name: "layout",
            type: "blocks",
            blocks: [{ slug: "cta", fields: [{ name: "links", type: "array", fields: [page] }] }],
          },
          { name: "home", type: "relationship", relationTo: "pages" },
          { name: "body", type: "textarea" },
        ],
      },
    ],
  });
  pageId = (await payload.create({ collection: "pages", data: { title: "Home" } })).id as number;
  categoryId = (await payload.create({ collection: "categories", data: { title: "Shoes" } }))
    .id as number;
});

const tools = () => createMcpContentTools();
const find = (args: Record<string, unknown>) => call(payload, toolNamed(tools(), "find"), args);
const update = (args: Record<string, unknown>) => call(payload, toolNamed(tools(), "update"), args);
const create = (args: Record<string, unknown>) => call(payload, toolNamed(tools(), "create"), args);

async function menu() {
  return payload.create({
    collection: "menus",
    draft: true,
    data: {
      _status: "draft",
      title: "Main",
      body: "Long text the read doesn't need.",
      links: [
        {
          label: "Home",
          page: { relationTo: "pages", value: pageId },
          related: [pageId],
          mixed: [{ relationTo: "categories", value: categoryId }],
          tags: ["top"],
          children: [{ page: { relationTo: "categories", value: categoryId } }],
        },
      ],
      layout: [{ blockType: "cta", links: [{ page: { relationTo: "pages", value: pageId } }] }],
    } as never,
  });
}

describe("find inside arrays", () => {
  it("reads every relationship and hasMany value of the rows an array path addresses", async () => {
    const doc = await menu();

    const links = await find({ collection: "menus", id: doc.id, path: "links" });

    expect(links).toEqual([
      {
        id: expect.any(String),
        label: "Home",
        page: { relationTo: "pages", value: pageId },
        related: [pageId],
        mixed: [{ relationTo: "categories", value: categoryId }],
        tags: ["top"],
        children: [
          { id: expect.any(String), page: { relationTo: "categories", value: categoryId } },
        ],
      },
    ]);
  });

  it("reads a relationship inside an array inside a block", async () => {
    const doc = await menu();

    const layout = await find({ collection: "menus", id: doc.id, path: "layout" });

    expect(layout).toEqual([
      {
        id: expect.any(String),
        blockType: "cta",
        blockName: null,
        links: [{ id: expect.any(String), page: { relationTo: "pages", value: pageId } }],
      },
    ]);
  });

  it("reads the relationships of an array the caller's select names as true", async () => {
    const doc = await menu();

    const result = await find({ collection: "menus", id: doc.id, select: { links: true } });

    expect(result.links[0].page).toEqual({ relationTo: "pages", value: pageId });
    expect(result.links[0].children[0].page).toEqual({
      relationTo: "categories",
      value: categoryId,
    });
    expect(result.title).toBeUndefined();
  });

  it("reads the relationships of an array a select leaves in by excluding other fields", async () => {
    const doc = await menu();

    const result = await find({ collection: "menus", id: doc.id, select: { body: false } });

    expect(result.links[0].page).toEqual({ relationTo: "pages", value: pageId });
    expect(result.title).toBe("Main");
    expect(result.body).toBeUndefined();
  });
});

describe("relationship values in writes", () => {
  it("refuses a bare id for a relationship to several collections, keeping the stored row", async () => {
    const doc = await menu();
    const [row] = await find({ collection: "menus", id: doc.id, path: "links" });

    const result = await update({
      collection: "menus",
      id: doc.id,
      data: { links: [{ id: row.id, page: categoryId }] },
    });

    expect(result).toEqual({
      error:
        'Refused: links.0.page takes {"relationTo": "pages" | "categories", "value": <id>}, not a bare id.',
    });
    expect(await find({ collection: "menus", id: doc.id, path: "links.0.page" })).toEqual({
      relationTo: "pages",
      value: pageId,
    });
  });

  it("writes a relationship sent as relationTo and value, and reads it back by path", async () => {
    const doc = await menu();
    const [row] = await find({ collection: "menus", id: doc.id, path: "links" });

    await update({
      collection: "menus",
      id: doc.id,
      data: { links: [{ id: row.id, page: { relationTo: "categories", value: categoryId } }] },
    });

    expect(await find({ collection: "menus", id: doc.id, path: "links.0.page" })).toEqual({
      relationTo: "categories",
      value: categoryId,
    });
  });

  it("refuses a relationTo the field doesn't allow, which Payload drops even when publishing", async () => {
    const doc = await menu();
    const [row] = await find({ collection: "menus", id: doc.id, path: "links" });

    const result = await update({
      collection: "menus",
      id: doc.id,
      draft: false,
      data: { links: [{ id: row.id, page: { relationTo: "posts", value: pageId } }] },
    });

    expect(result).toEqual({
      error:
        'Refused: links.0.page takes {"relationTo": "pages" | "categories", "value": <id>}, not relationTo "posts".',
    });
  });

  it("refuses bare ids in a hasMany relationship to several collections", async () => {
    const doc = await menu();
    const [row] = await find({ collection: "menus", id: doc.id, path: "links" });

    const result = await update({
      collection: "menus",
      id: doc.id,
      data: { links: [{ id: row.id, mixed: [categoryId] }] },
    });

    expect(result).toEqual({
      error:
        'Refused: links.0.mixed.0 takes {"relationTo": "pages" | "categories", "value": <id>}, not a bare id.',
    });
  });

  it("refuses relationTo and value for a relationship to one collection", async () => {
    const doc = await menu();

    const result = await update({
      collection: "menus",
      id: doc.id,
      data: { home: { relationTo: "pages", value: pageId } },
    });

    expect(result).toEqual({ error: "Refused: home takes the id of a pages document." });
  });

  it("refuses a bare id when creating, too", async () => {
    const result = await create({
      collection: "menus",
      data: { links: [{ page: pageId }] },
    });

    expect(result).toEqual({
      error:
        'Refused: links.0.page takes {"relationTo": "pages" | "categories", "value": <id>}, not a bare id.',
    });
  });

  it("clears a relationship sent as relationTo with a null value", async () => {
    const doc = await menu();
    const [row] = await find({ collection: "menus", id: doc.id, path: "links" });

    const result = await update({
      collection: "menus",
      id: doc.id,
      data: { links: [{ id: row.id, page: { relationTo: "pages", value: null } }] },
    });

    expect(result).toEqual({ id: doc.id, status: "draft" });
    expect(await find({ collection: "menus", id: doc.id, path: "links.0.page" })).toBeNull();
  });

  it("takes the rows back as find shows them with populated documents", async () => {
    const doc = await menu();
    const populated = await find({ collection: "menus", id: doc.id, depth: 1 });

    const result = await update({
      collection: "menus",
      id: doc.id,
      data: { links: populated.links, home: populated.links[0].related[0] },
    });

    expect(result).toEqual({ id: doc.id, status: "draft" });
    expect(await find({ collection: "menus", id: doc.id, path: "links.0.page" })).toEqual({
      relationTo: "pages",
      value: pageId,
    });
    expect(await find({ collection: "menus", id: doc.id, path: "home" })).toBe(pageId);
  });
});
