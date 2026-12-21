/**
 * With `validate: true`, rich text is checked against its field's editor on
 * every write, drafts included: node types the editor doesn't register and
 * nodes its own validations refuse are rejected, naming the node's path.
 * Payload itself validates rich text only on publish, and never checks the
 * node types. Runs against real Payload.
 */

import {
  BlocksFeature,
  FixedToolbarFeature,
  HeadingFeature,
  LinkFeature,
  ParagraphFeature,
  UnorderedListFeature,
  OrderedListFeature,
  UploadFeature,
  lexicalEditor,
} from "@payloadcms/richtext-lexical";
import type { Payload } from "payload";
import { beforeAll, describe, expect, it } from "vitest";
import { boot, open } from "../../mcp/__tests__/payload.js";
import { toRichText } from "../../lexical/view.js";
import { richTextWritePlugin } from "../index.js";

/** The editor of rich text inside blocks and of `plain`: h2 and h3 only. */
const narrow = lexicalEditor({
  features: [ParagraphFeature(), HeadingFeature({ enabledHeadingSizes: ["h2", "h3"] })],
});

/** An editor taking h2 to h6, lists, links, uploads and one block. */
const editor = lexicalEditor({
  features: [
    ParagraphFeature(),
    HeadingFeature({ enabledHeadingSizes: ["h2", "h3", "h4", "h5", "h6"] }),
    UnorderedListFeature(),
    OrderedListFeature(),
    LinkFeature({ enabledCollections: ["pages"] }),
    UploadFeature(),
    FixedToolbarFeature(),
    BlocksFeature({
      blocks: [
        {
          slug: "callout",
          fields: [
            { name: "title", type: "text", required: true },
            { name: "body", type: "richText", editor: narrow },
          ],
        },
      ],
    }),
  ],
});

let payload: Payload;

beforeAll(async () => {
  payload = await boot("richTextValidate", {
    localization: { locales: ["en", "de"], defaultLocale: "en" },
    collections: [
      {
        slug: "media",
        access: open,
        upload: true,
        fields: [],
      },
      {
        slug: "pages",
        access: open,
        versions: { drafts: true },
        fields: [
          { name: "title", type: "text" },
          { name: "content", type: "richText", localized: true, editor },
          {
            name: "sections",
            type: "blocks",
            blocks: [
              {
                slug: "text",
                fields: [
                  { name: "heading", type: "text", required: true },
                  { name: "body", type: "richText", localized: true, editor: narrow },
                ],
              },
            ],
          },
          { name: "plain", type: "richText", editor: narrow },
        ],
      },
    ],
    globals: [
      {
        slug: "banner",
        access: { read: () => true, update: () => true },
        fields: [{ name: "message", type: "richText", editor: narrow }],
      },
    ],
    plugins: [
      richTextWritePlugin({
        validate: true,
        skip: ({ req, data }) =>
          req.context?.legacy === true || (data as { title?: unknown })?.title === "unchecked",
      }),
    ],
  });
});

const write = { collection: "pages" as const, draft: true, overrideAccess: false };

const text = (value: string) => ({ type: "text", text: value });
const heading = (tag: string, value: string) => ({
  type: "heading",
  tag,
  children: [text(value)],
});
const paragraph = (value: string) => ({ type: "paragraph", children: [text(value)] });
const tree = (...children: unknown[]) => ({ root: { children } });

const refusal = (promise: Promise<unknown>) =>
  promise.then(
    () => "",
    (error: Error) => error.message,
  );

/** A page stored with `content` as full Lexical, unchecked, as data saved before the check was on. */
async function legacyPage(content: unknown) {
  return payload.create({
    ...write,
    data: { title: "old", content: toRichText(content, "content") },
    context: { legacy: true },
  });
}

describe("richTextWritePlugin({ validate: true })", () => {
  it("stores a valid tree on a draft", async () => {
    const doc: any = await payload.create({
      ...write,
      data: { content: tree(heading("h2", "Intro"), paragraph("Hi")) },
    });
    expect(doc.content.root.children[0]).toMatchObject({ type: "heading", tag: "h2" });
  });

  it("stores shorthand as full Lexical", async () => {
    const doc: any = await payload.create({
      ...write,
      data: {
        content: [
          { type: "h2", text: "Intro" },
          { type: "p", text: "Hi" },
        ],
      },
    });
    expect(doc.content.root.children.map((node: any) => node.type)).toEqual([
      "heading",
      "paragraph",
    ]);
    expect(doc.content.root.children[0]).toMatchObject({ tag: "h2", version: 1 });
  });

  it("stores a list whose items lack a value, numbering them", async () => {
    const doc: any = await payload.create({
      ...write,
      data: {
        content: tree({
          type: "list",
          listType: "number",
          tag: "ol",
          children: [
            { type: "listitem", children: [text("one")] },
            { type: "listitem", children: [text("two")] },
          ],
        }),
      },
    });
    expect(doc.content.root.children[0].children.map((item: any) => item.value)).toEqual([1, 2]);
  });

  it("refuses a heading size the editor doesn't have on a draft, naming the node", async () => {
    const message = await refusal(
      payload.create({ ...write, data: { content: tree(heading("h1", "Title")) } }),
    );
    expect(message).toContain("content.0: heading node failed to validate");
  });

  it("refuses a node type the editor doesn't register, naming the node", async () => {
    const message = await refusal(
      payload.create({
        ...write,
        data: { content: tree({ type: "nonsense", version: 1, children: [] }) },
      }),
    );
    expect(message).toContain(
      'content.0: node type "nonsense" is not enabled in this rich text field.',
    );
  });

  it("refuses a node type the editor doesn't register inside another node", async () => {
    const message = await refusal(
      payload.create({
        ...write,
        data: {
          content: tree({ type: "paragraph", children: [{ type: "nonsense", version: 1 }] }),
        },
      }),
    );
    expect(message).toContain('content.0.children.0: node type "nonsense" is not enabled');
  });

  it("still refuses a value that isn't rich text", async () => {
    const message = await refusal(payload.create({ ...write, data: { content: "Hello" } }));
    expect(message).toContain("content is rich text, which this value isn't");
  });

  it("refuses a bad node in one locale of a write in every locale, naming that locale", async () => {
    const { id } = await payload.create({ ...write, data: { title: "x" } });
    const message = await refusal(
      payload.update({
        ...write,
        id,
        locale: "all",
        data: { content: { en: tree(heading("h1", "EN")), de: tree(paragraph("DE")) } },
      }),
    );
    expect(message).toContain("content.en.0: heading node failed to validate");
    expect(message).not.toContain("content.de");
  });

  it("stores a write in every locale when each locale is valid", async () => {
    const { id } = await payload.create({ ...write, data: { title: "x" } });
    await payload.update({
      ...write,
      id,
      locale: "all",
      data: { content: { en: tree(heading("h2", "EN")), de: tree(heading("h3", "DE")) } },
    });
    const de: any = await payload.findByID({ ...write, id, locale: "de" });
    expect(de.content.root.children[0]).toMatchObject({ type: "heading", tag: "h3" });
  });

  it("names no locale for rich text that isn't localized in a write in every locale", async () => {
    const { id } = await payload.create({ ...write, data: { title: "x" } });
    const message = await refusal(
      payload.update({ ...write, id, locale: "all", data: { plain: tree(heading("h4", "X")) } }),
    );
    expect(message).toContain("plain.0: heading node failed to validate");
  });

  it("names the locale of rich text localized inside a block row", async () => {
    const { id } = await payload.create({ ...write, data: { title: "x" } });
    const message = await refusal(
      payload.update({
        ...write,
        id,
        locale: "all",
        data: {
          sections: [
            {
              blockType: "text",
              heading: "Hi",
              body: { en: tree(paragraph("EN")), de: tree(heading("h4", "DE")) },
            },
          ],
        },
      }),
    );
    expect(message).toContain("sections.0.body.de.0: heading node failed to validate");
  });

  it("stores a block row missing a required field when its rich text is valid", async () => {
    const doc: any = await payload.create({
      ...write,
      data: { sections: [{ blockType: "text", body: tree(heading("h2", "Body")) }] },
    });
    expect(doc.sections[0].body.root.children[0]).toMatchObject({ tag: "h2" });
  });

  it("refuses rich text in a block row with a heading size its editor doesn't have", async () => {
    const message = await refusal(
      payload.create({
        ...write,
        data: { sections: [{ blockType: "text", heading: "Hi", body: tree(heading("h1", "B")) }] },
      }),
    );
    expect(message).toContain("sections.0.body.0: heading node failed to validate");
  });

  it("stores a Lexical block missing a required field, checking the rich text inside it", async () => {
    const ok: any = await payload.create({
      ...write,
      data: {
        content: tree({
          type: "block",
          fields: { blockType: "callout", body: tree(heading("h2", "Inside")) },
        }),
      },
    });
    expect(ok.content.root.children[0].fields.blockType).toBe("callout");

    const message = await refusal(
      payload.create({
        ...write,
        data: {
          content: tree({
            type: "block",
            fields: { blockType: "callout", body: tree(heading("h4", "Inside")) },
          }),
        },
      }),
    );
    expect(message).toContain("content.0.fields.body.0: heading node failed to validate");
  });

  it("refuses a link without fields instead of failing the request", async () => {
    const message = await refusal(
      payload.create({
        ...write,
        data: {
          content: tree({ type: "paragraph", children: [{ type: "link", children: [text("x")] }] }),
        },
      }),
    );
    expect(message).toContain("content.0.children.0: link node failed to validate");
  });

  it("stores external and internal links and an upload node", async () => {
    const target = await payload.create({ ...write, data: { title: "target" } });
    const media = await payload.db.create({
      collection: "media",
      data: { filename: "a.png", mimeType: "image/png" },
    });
    const doc: any = await payload.create({
      ...write,
      data: {
        content: tree(
          {
            type: "paragraph",
            children: [
              {
                type: "link",
                fields: { linkType: "custom", url: "https://example.com", newTab: false },
                children: [text("out")],
              },
              {
                type: "link",
                fields: {
                  linkType: "internal",
                  doc: { relationTo: "pages", value: target.id },
                  newTab: false,
                },
                children: [text("in")],
              },
            ],
          },
          { type: "upload", relationTo: "media", value: media.id, fields: {} },
        ),
      },
    });
    expect(doc.content.root.children.map((node: any) => node.type)).toEqual([
      "paragraph",
      "upload",
    ]);
  });

  it("checks rich text in a global", async () => {
    const message = await refusal(
      payload.updateGlobal({
        slug: "banner",
        data: { message: tree(heading("h4", "Sale")) },
        overrideAccess: false,
      }),
    );
    expect(message).toContain("message.0: heading node failed to validate");
  });

  describe("stored content the check would refuse", () => {
    it("keeps a document editable when a write leaves its rich text alone", async () => {
      const { id } = await legacyPage(tree(heading("h1", "Old")));
      const doc: any = await payload.update({ ...write, id, data: { title: "new" } });
      expect(doc.title).toBe("new");
    });

    it("stores the old node sent back unchanged, also beside a new paragraph", async () => {
      const { id } = await legacyPage(tree(heading("h1", "Old")));
      const stored: any = await payload.findByID({ ...write, id });
      await payload.update({ ...write, id, data: { content: stored.content } });
      // Keys in another order are still the same node.
      const reordered = Object.fromEntries(
        Object.entries(stored.content.root.children[0]).reverse(),
      );
      const doc: any = await payload.update({
        ...write,
        id,
        data: { content: tree(reordered, paragraph("New")) },
      });
      expect(doc.content.root.children.map((node: any) => node.type)).toEqual([
        "heading",
        "paragraph",
      ]);
    });

    it("refuses a new node of the same kind, or the old node changed", async () => {
      const { id } = await legacyPage(tree(heading("h1", "Old")));
      const stored: any = await payload.findByID({ ...write, id });
      const old = stored.content.root.children[0];

      const added = await refusal(
        payload.update({ ...write, id, data: { content: tree(old, heading("h1", "New")) } }),
      );
      expect(added).toContain("content.1: heading node failed to validate");

      const changed = await refusal(
        payload.update({
          ...write,
          id,
          data: { content: tree({ ...old, children: [text("Changed")] }) },
        }),
      );
      expect(changed).toContain("content.0: heading node failed to validate");
    });
  });

  it("leaves a write skip answers true for by its data unconverted and unchecked", async () => {
    const doc: any = await payload.create({
      ...write,
      data: { title: "unchecked", content: [{ type: "nonsense" }] },
    });
    expect(doc.content).toEqual([{ type: "nonsense" }]);
  });

  it("leaves a write skip answers true for unchecked", async () => {
    const doc: any = await legacyPage(tree({ type: "nonsense", version: 1 }));
    expect(doc.content.root.children[0].type).toBe("nonsense");
  });
});
