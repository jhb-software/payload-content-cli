/**
 * Rich text written through any surface (here the Local API, as REST and the
 * CLI reach it) is stored as full Lexical, or refused naming its path. Runs
 * against real Payload, since a draft save skips Payload's own validation.
 */

import { BlocksFeature, lexicalEditor } from "@payloadcms/richtext-lexical";
import type { Payload } from "payload";
import { beforeAll, describe, expect, it } from "vitest";
import { boot, open } from "../../mcp/__tests__/payload.js";
import { richTextWritePlugin } from "../index.js";

const editor = lexicalEditor({
  features: ({ defaultFeatures }) => [
    ...defaultFeatures,
    BlocksFeature({
      blocks: [
        {
          slug: "alert",
          fields: [
            { name: "style", type: "text" },
            { name: "body", type: "richText", editor: lexicalEditor() },
          ],
        },
      ],
    }),
  ],
});

let payload: Payload;

beforeAll(async () => {
  payload = await boot("richTextWrite", {
    localization: { locales: ["en", "de"], defaultLocale: "en" },
    collections: [
      {
        slug: "articles",
        access: open,
        versions: { drafts: true },
        fields: [
          { name: "title", type: "text" },
          { name: "content", type: "richText", editor },
          {
            name: "sections",
            type: "blocks",
            blocks: [
              {
                slug: "text",
                fields: [{ name: "body", type: "richText", editor: lexicalEditor() }],
              },
            ],
          },
          { name: "summary", type: "richText", localized: true, editor: lexicalEditor() },
          {
            type: "tabs",
            tabs: [
              {
                name: "seo",
                localized: true,
                fields: [{ name: "body", type: "richText", editor: lexicalEditor() }],
              },
            ],
          },
          // Payload refuses a localized array in a `locale: "all"` write, but takes a group.
          {
            name: "aside",
            type: "group",
            localized: true,
            fields: [{ name: "body", type: "richText", editor: lexicalEditor() }],
          },
        ],
      },
    ],
    globals: [
      {
        slug: "banner",
        access: { read: () => true, update: () => true },
        fields: [{ name: "message", type: "richText", editor: lexicalEditor() }],
      },
    ],
    plugins: [richTextWritePlugin({ skip: ({ req }) => req.context?.copying === true })],
  });
});

const write = { collection: "articles" as const, draft: true, overrideAccess: false };

/** The text of every paragraph and heading, so a test reads what was stored. */
const texts = (richText: any): string[] =>
  richText.root.children.map((node: any) => node.children?.[0]?.text);

const refusal = (promise: Promise<unknown>) =>
  promise.then(
    () => "",
    (error: Error) => error.message,
  );

describe("richTextWritePlugin", () => {
  it("stores a draft written with shorthand in a block row as full Lexical", async () => {
    const doc: any = await payload.create({
      ...write,
      data: {
        sections: [
          {
            blockType: "text",
            body: [
              { type: "h2", text: "Intro" },
              { type: "p", text: "Hi" },
            ],
          },
        ],
      },
    });
    const body = doc.sections[0].body;
    expect(body.root).toMatchObject({ type: "root", direction: "ltr", version: 1 });
    expect(body.root.children[0]).toMatchObject({ type: "heading", tag: "h2", version: 1 });
    expect(texts(body)).toEqual(["Intro", "Hi"]);
  });

  it("refuses a value that isn't rich text, naming its path", async () => {
    const message = await refusal(
      payload.create({ ...write, data: { sections: [{ blockType: "text", body: "Hello" }] } }),
    );
    expect(message).toContain("sections.0.body");
  });

  it("stores a complete tree as sent, even one the package's own check would refuse", async () => {
    const tree = {
      root: {
        type: "root",
        direction: "ltr",
        format: "",
        indent: 0,
        version: 1,
        children: [
          {
            type: "paragraph",
            direction: "ltr",
            format: "",
            indent: 0,
            version: 1,
            textFormat: 0,
            textStyle: "",
            // A text node without its text: the package's check refuses it.
            children: [
              { type: "text", detail: 0, format: 0, mode: "normal", style: "", version: 1 },
            ],
          },
        ],
      },
    };
    const doc: any = await payload.create({ ...write, data: { content: tree } });
    expect(doc.content).toEqual(tree);
  });

  it("refuses shorthand that becomes a tree the package's check refuses", async () => {
    const message = await refusal(
      payload.create({
        ...write,
        data: { content: [{ type: "p", children: [{ type: "text" }] }] },
      }),
    );
    expect(message).toContain("content");
    expect(message).toContain('Text node missing "text"');
  });

  it("converts a bare list of shorthand nodes inside a Lexical block's rich text", async () => {
    const doc: any = await payload.create({
      ...write,
      data: {
        content: [
          { type: "block", fields: { blockType: "alert", body: [{ type: "p", text: "Inside" }] } },
        ],
      },
    });
    const body = doc.content.root.children[0].fields.body;
    expect(body.root).toMatchObject({ type: "root", version: 1 });
    expect(texts(body)).toEqual(["Inside"]);
  });

  it("converts rich text in a global", async () => {
    const banner: any = await payload.updateGlobal({
      slug: "banner",
      data: { message: [{ type: "p", text: "Sale" }] },
      overrideAccess: false,
    });
    expect(banner.message.root.children[0]).toMatchObject({ type: "paragraph", version: 1 });
  });

  it("converts each locale of a localized rich text field written in every locale", async () => {
    const { id } = await payload.create({ ...write, data: { title: "x" } });
    await payload.update({
      ...write,
      id,
      locale: "all",
      data: { summary: { en: [{ type: "p", text: "Hello" }], de: [{ type: "p", text: "Hallo" }] } },
    });
    const de: any = await payload.findByID({ ...write, id, locale: "de" });
    expect(texts(de.summary)).toEqual(["Hallo"]);
    expect(de.summary.root.children[0]).toMatchObject({ type: "paragraph", version: 1 });
  });

  it("refuses a bad value in one locale of a write in every locale, naming that locale", async () => {
    const { id } = await payload.create({ ...write, data: { title: "x" } });
    const message = await refusal(
      payload.update({
        ...write,
        id,
        locale: "all",
        data: { summary: { en: [{ type: "p", text: "Hello" }], de: "Hallo" } },
      }),
    );
    expect(message).toContain("summary.de");
  });

  it("refuses a value keyed by locale in a write to one locale", async () => {
    const message = await refusal(
      payload.create({ ...write, data: { summary: { en: [{ type: "p", text: "Hello" }] } } }),
    );
    expect(message).toContain("summary is rich text, which this value isn't");
  });

  it("converts rich text inside a localized group written in every locale", async () => {
    const { id } = await payload.create({ ...write, data: { title: "x" } });
    await payload.update({
      ...write,
      id,
      locale: "all",
      data: {
        aside: {
          en: { body: [{ type: "p", text: "Note" }] },
          de: { body: [{ type: "p", text: "Notiz" }] },
        },
      },
    });
    const de: any = await payload.findByID({ ...write, id, locale: "de" });
    expect(texts(de.aside.body)).toEqual(["Notiz"]);
    expect(de.aside.body.root.children[0]).toMatchObject({ type: "paragraph", version: 1 });
  });

  it("stores a complete tree with a custom node as sent, keeping the node's own text and items", async () => {
    const faq = { type: "faq", version: 1, format: "", text: "FAQ", items: [{ q: "Why?" }] };
    const tree = {
      root: { type: "root", direction: "ltr", format: "", indent: 0, version: 1, children: [faq] },
    };
    const doc: any = await payload.create({ ...write, data: { content: tree } });
    expect(doc.content.root.children[0]).toEqual(faq);
  });

  it("refuses a node it can't read, naming the node's path", async () => {
    const message = await refusal(
      payload.create({
        ...write,
        data: { content: [{ type: "p", text: "ok" }, { text: "no type" }] },
      }),
    );
    expect(message).toContain("content.1");
  });

  it("converts rich text in a localized named tab written in every locale", async () => {
    const { id } = await payload.create({ ...write, data: { title: "x" } });
    const message = await refusal(
      payload.update({
        ...write,
        id,
        locale: "all",
        data: { seo: { en: { body: [{ type: "p", text: "EN" }] }, de: { body: "junk" } } },
      }),
    );
    expect(message).toContain("seo.de.body");
    await payload.update({
      ...write,
      id,
      locale: "all",
      data: {
        seo: {
          en: { body: [{ type: "p", text: "EN" }] },
          de: { body: [{ type: "p", text: "DE" }] },
        },
      },
    });
    const de: any = await payload.findByID({ ...write, id, locale: "de" });
    expect(texts(de.seo.body)).toEqual(["DE"]);
    expect(de.seo.body.root.children[0]).toMatchObject({ type: "paragraph", version: 1 });
  });

  it("stores a write skip answers true for as sent", async () => {
    const { id } = await payload.create({ ...write, data: { title: "x" } });
    const doc: any = await payload.update({
      ...write,
      id,
      data: { content: [{ type: "p", text: "Raw" }] },
      context: { copying: true },
    });
    expect(doc.content).toEqual([{ type: "p", text: "Raw" }]);
  });
});
