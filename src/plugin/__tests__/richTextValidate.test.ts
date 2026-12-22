/**
 * By default, rich text is checked against its field's editor on
 * every write, drafts included: node types the editor doesn't register and
 * nodes its own validations refuse are rejected, naming the node's path.
 * Payload itself validates rich text only on publish, and never checks the
 * node types. Runs against real Payload.
 */

import {
  BlocksFeature,
  BoldFeature,
  FixedToolbarFeature,
  ItalicFeature,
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
import { boot, open, refusal } from "../../mcp/__tests__/payload.js";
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
    UploadFeature({
      collections: { media: { fields: [{ name: "caption", type: "richText", editor: narrow }] } },
    }),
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

/** Paragraphs with bold and italic text and bullet lists, nothing else. */
const inline = lexicalEditor({
  features: [ParagraphFeature(), BoldFeature(), ItalicFeature(), UnorderedListFeature()],
});

/** Blocks referenced by slug, from the config's `blocks`. */
const configBlocks = [
  {
    slug: "note",
    fields: [
      { name: "title", type: "text" as const, required: true },
      { name: "body", type: "richText" as const, editor: narrow },
    ],
  },
  { slug: "other", fields: [{ name: "text", type: "text" as const }] },
  {
    slug: "quote",
    fields: [{ name: "body", type: "richText" as const, localized: true, editor: narrow }],
  },
];

/** A code sample block with a required field, as a site's posts embed it in localized rich text. */
const codeBlock = {
  slug: "code",
  fields: [
    { name: "code", type: "code" as const, required: true },
    { name: "caption", type: "text" as const, localized: true },
  ],
};

let payload: Payload;

beforeAll(async () => {
  payload = await boot("richTextValidate", {
    localization: { locales: ["en", "de"], defaultLocale: "en" },
    blocks: configBlocks,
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
              {
                slug: "loose",
                fields: [
                  { name: "body", type: "richText", localized: true, editor: lexicalEditor() },
                ],
              },
            ],
          },
          { name: "plain", type: "richText", editor: narrow },
          { name: "intro", type: "richText", localized: true, editor },
          {
            name: "withBlocks",
            type: "richText",
            editor: lexicalEditor({
              features: [
                ParagraphFeature(),
                BlocksFeature({
                  blocks: ["note"],
                  inlineBlocks: [
                    {
                      slug: "mention",
                      fields: [{ name: "body", type: "richText", editor: narrow }],
                    },
                  ],
                }),
              ],
            }),
          },
          { name: "refs", type: "blocks", blocks: [], blockReferences: ["quote"] },
          {
            name: "aside",
            type: "group",
            localized: true,
            fields: [{ name: "refs", type: "blocks", blocks: [], blockReferences: ["quote"] }],
          },
          {
            name: "article",
            type: "richText",
            localized: true,
            editor: lexicalEditor({
              features: ({ defaultFeatures }) => [
                ...defaultFeatures,
                BlocksFeature({ blocks: [codeBlock] }),
              ],
            }),
          },
          { name: "formatted", type: "richText", editor: inline },
        ],
      },
    ],
    globals: [
      {
        slug: "banner",
        access: { read: () => true, update: () => true },
        fields: [{ name: "message", type: "richText", editor: narrow }],
      },
      {
        slug: "notice",
        access: { read: () => true, update: () => true },
        versions: { drafts: true },
        fields: [{ name: "message", type: "richText", localized: true, editor: narrow }],
      },
    ],
    plugins: [
      // No `validate` option: the check is on by default.
      richTextWritePlugin({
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

/** A page stored with `content` as full Lexical, unchecked, as data saved before the check was on. */
async function legacyPage(content: unknown): Promise<any> {
  return payload.create({
    ...write,
    data: { title: "old", content: toRichText(content, "content") },
    context: { legacy: true },
  });
}

describe("richTextWritePlugin, checking rich text by default", () => {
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
    expect(message).toContain("content.en.0 (locale en): heading node failed to validate");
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
    expect(message).toContain("sections.0.body.de.0 (locale de): heading node failed to validate");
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

  describe("blocks in rich text", () => {
    const block = (fields: unknown) => ({ type: "block", fields });

    it("stores a block missing its required fields", async () => {
      const doc: any = await payload.create({
        ...write,
        data: { withBlocks: tree(block({ blockType: "note", body: tree(paragraph("Hi")) })) },
      });
      expect(doc.withBlocks.root.children[0].fields.blockType).toBe("note");
    });

    it("refuses rich text in a block's fields that its editor doesn't take", async () => {
      const message = await refusal(
        payload.create({
          ...write,
          data: { withBlocks: tree(block({ blockType: "note", body: tree(heading("h9", "x")) })) },
        }),
      );
      expect(message).toContain("withBlocks.0.fields.body.0: heading node failed to validate");
    });

    it("refuses a block the config doesn't have", async () => {
      const message = await refusal(
        payload.create({
          ...write,
          data: { withBlocks: tree(paragraph("ok"), block({ blockType: "doesNotExist" })) },
        }),
      );
      expect(message).toContain(
        'withBlocks.1: block "doesNotExist" is not enabled in this rich text field.',
      );
    });

    it("refuses a block the config has but this field doesn't enable", async () => {
      const message = await refusal(
        payload.create({ ...write, data: { withBlocks: tree(block({ blockType: "other" })) } }),
      );
      expect(message).toContain('withBlocks.0: block "other" is not enabled');
    });

    it("refuses a block without fields, naming the node", async () => {
      // The conversion refuses it before the check runs, saying what it lacks.
      const message = await refusal(
        payload.create({ ...write, data: { withBlocks: tree({ type: "block", version: 2 }) } }),
      );
      expect(message).toContain('withBlocks.0: A block node needs "fields"');
    });

    it("stores a block this field no longer enables when it is sent back unchanged", async () => {
      const { id } = await payload.create({
        ...write,
        data: { withBlocks: toRichText([block({ blockType: "other", text: "old" })], "x") },
        context: { legacy: true },
      });
      const stored: any = await payload.findByID({ ...write, id });
      const doc: any = await payload.update({
        ...write,
        id,
        data: {
          title: "new",
          withBlocks: tree(...stored.withBlocks.root.children, paragraph("New")),
        },
      });
      expect(doc.withBlocks.root.children.map((node: any) => node.type)).toEqual([
        "block",
        "paragraph",
      ]);
    });

    it("refuses rich text in an inline block's fields that its editor doesn't take", async () => {
      const message = await refusal(
        payload.create({
          ...write,
          data: {
            withBlocks: tree({
              type: "paragraph",
              children: [
                {
                  type: "inlineBlock",
                  fields: { blockType: "mention", body: tree(heading("h1", "x")) },
                },
              ],
            }),
          },
        }),
      );
      expect(message).toContain(
        "withBlocks.0.children.0.fields.body.0: heading node failed to validate",
      );
    });

    it("stores an embedded code block missing its required code in every locale", async () => {
      const { id } = await payload.create({ ...write, data: { title: "x" } });
      const code = (caption: string) => tree(block({ blockType: "code", caption }));
      await payload.update({
        ...write,
        id,
        locale: "all",
        data: { article: { en: code("Example"), de: code("Beispiel") } },
      });
      const de: any = await payload.findByID({ ...write, id, locale: "de" });
      expect(de.article.root.children[0].fields).toMatchObject({
        blockType: "code",
        caption: "Beispiel",
      });

      const message = await refusal(
        payload.update({
          ...write,
          id,
          locale: "all",
          data: { article: { en: code("Example"), de: tree(block({ blockType: "note" })) } },
        }),
      );
      expect(message).toContain('article.de.0 (locale de): block "note" is not enabled');
    });
  });

  describe("rich text in referenced blocks, written in every locale", () => {
    it("names the locale of a localized field in a referenced block", async () => {
      const { id } = await payload.create({ ...write, data: { title: "x" } });
      const message = await refusal(
        payload.update({
          ...write,
          id,
          locale: "all",
          data: {
            refs: [
              {
                blockType: "quote",
                body: { en: tree(paragraph("ok")), de: tree(heading("h1", "x")) },
              },
            ],
          },
        }),
      );
      expect(message).toContain("refs.0.body.de.0 (locale de): heading node failed to validate");
    });

    it("puts the locale where the data has it, under a localized parent", async () => {
      const { id } = await payload.create({ ...write, data: { title: "x" } });
      const error: any = await payload
        .update({
          ...write,
          id,
          locale: "all",
          data: {
            aside: {
              en: { refs: [{ blockType: "quote", body: tree(paragraph("ok")) }] },
              de: { refs: [{ blockType: "quote", body: tree(heading("h1", "x")) }] },
            },
          },
        })
        .catch((err: unknown) => err);
      expect(error.message).toContain(
        "aside.de.refs.0.body.0 (locale de): heading node failed to validate",
      );
      // The field as Payload names it, without the locale, as the admin matches errors to fields.
      expect(error.data.errors.map((e: any) => e.path)).toEqual(["aside.refs.0.body"]);
    });

    it("writes without warnings in the log or the console", async () => {
      const { id } = await payload.create({ ...write, data: { title: "x" } });
      const warnings: unknown[] = [];
      const logger = payload.logger as any;
      const original = { warn: logger.warn, error: logger.error, console: console.warn };
      logger.warn = logger.error = console.warn = (...args: unknown[]) => warnings.push(args);
      try {
        await payload.update({
          ...write,
          id,
          locale: "all",
          data: {
            plain: tree(paragraph("shared")),
            content: { en: tree(paragraph("EN")), de: tree(paragraph("DE")) },
            aside: {
              en: { refs: [{ blockType: "quote", body: tree(paragraph("en")) }] },
              de: { refs: [{ blockType: "quote", body: tree(paragraph("de")) }] },
            },
          },
        });
      } finally {
        Object.assign(logger, { warn: original.warn, error: original.error });
        console.warn = original.console;
      }
      expect(warnings).toEqual([]);
    });
  });

  describe("stored nodes are matched by field and locale", () => {
    it("refuses an invalid node stored in another field", async () => {
      const old = toRichText([heading("h1", "Old")], "intro");
      const { id } = await payload.create({
        ...write,
        data: { title: "x", intro: old },
        context: { legacy: true },
      });
      const stored: any = await payload.findByID({ ...write, id });
      const message = await refusal(
        payload.update({ ...write, id, data: { content: stored.intro } }),
      );
      expect(message).toContain("content.0: heading node failed to validate");
    });

    it("refuses an invalid node stored in another locale of the same field", async () => {
      const { id } = await legacyPage([heading("h1", "Old")]);
      const stored: any = await payload.findByID({ ...write, id, locale: "en" });
      const message = await refusal(
        payload.update({
          ...write,
          id,
          locale: "all",
          data: { content: { en: stored.content, de: stored.content } },
        }),
      );
      expect(message).toContain("content.de.0 (locale de): heading node failed to validate");
      expect(message).not.toContain("content.en");
    });
  });

  describe("text formats and list types", () => {
    const styled = (format: number) =>
      tree({ type: "paragraph", children: [{ type: "text", text: "x", format }] });

    it("stores text in formats the editor enables", async () => {
      const doc: any = await payload.create({ ...write, data: { formatted: styled(1 | 2) } });
      expect(doc.formatted.root.children[0].children[0].format).toBe(3);
    });

    it("refuses a text format the editor doesn't enable, naming it", async () => {
      const message = await refusal(
        payload.create({ ...write, data: { formatted: styled(1 | 16) } }),
      );
      expect(message).toContain(
        "formatted.0.children.0: text format code is not enabled in this rich text field.",
      );
    });

    it("refuses a list type the editor doesn't enable", async () => {
      const list = (listType: string, tag: string) =>
        tree({
          type: "list",
          listType,
          tag,
          children: [{ type: "listitem", children: [text("one")] }],
        });
      await payload.create({ ...write, data: { formatted: list("bullet", "ul") } });
      const message = await refusal(
        payload.create({ ...write, data: { formatted: list("number", "ol") } }),
      );
      expect(message).toContain(
        'formatted.0: list type "number" is not enabled in this rich text field.',
      );
    });
  });

  describe("writes the review found refused or let through by mistake", () => {
    it("stores a document read with populated links and written back unchanged", async () => {
      const target = await payload.create({ ...write, data: { title: "target" } });
      const link = {
        type: "link",
        fields: {
          linkType: "internal",
          doc: { relationTo: "pages", value: target.id },
          newTab: false,
        },
        children: [text("in")],
      };
      const { id } = await payload.create({
        ...write,
        data: { content: tree({ type: "paragraph", children: [link] }) },
      });
      const read: any = await payload.findByID({ ...write, id, depth: 2 });
      expect(read.content.root.children[0].children[0].fields.doc.value).toMatchObject({
        id: target.id,
      });
      const doc: any = await payload.update({
        ...write,
        id,
        data: { title: "renamed", content: read.content },
      });
      expect(doc.title).toBe("renamed");
    });

    it("restores a version saved before its content would pass the check", async () => {
      // A node type Payload's own validation lets through, unlike a heading size.
      const { id } = await legacyPage([{ type: "nonsense", version: 1 }]);
      await payload.update({ ...write, id, data: { content: tree(paragraph("New")) } });
      const { docs } = await payload.findVersions({
        collection: "pages",
        where: { parent: { equals: id } },
        sort: "createdAt",
      });
      const restored: any = await payload.restoreVersion({
        collection: "pages",
        id: docs[0].id,
        draft: true,
      });
      expect(restored.content.root.children[0].type).toBe("nonsense");
    });

    it("refuses a node moved into a block whose editor doesn't take it", async () => {
      const { id } = await payload.create({
        ...write,
        data: { sections: [{ blockType: "loose", body: tree(heading("h1", "Big")) }] },
      });
      const stored: any = await payload.findByID({ ...write, id });
      const message = await refusal(
        payload.update({
          ...write,
          id,
          data: { sections: [{ blockType: "text", heading: "x", body: stored.sections[0].body }] },
        }),
      );
      expect(message).toContain("sections.0.body.0: heading node failed to validate");
    });

    it("refuses a global's node stored only in the fallback locale", async () => {
      const old = toRichText([heading("h1", "Old")], "message");
      await payload.updateGlobal({
        slug: "notice",
        locale: "en",
        draft: true,
        data: { message: old },
        context: { legacy: true },
      });
      const message = await refusal(
        payload.updateGlobal({ slug: "notice", locale: "de", draft: true, data: { message: old } }),
      );
      expect(message).toContain("message.0: heading node failed to validate");
    });

    it("checks rich text in an upload's fields against its own editor", async () => {
      const media = await payload.db.create({
        collection: "media",
        data: { filename: "b.png", mimeType: "image/png" },
      });
      const message = await refusal(
        payload.create({
          ...write,
          data: {
            content: tree({
              type: "upload",
              relationTo: "media",
              value: media.id,
              fields: { caption: tree({ type: "nonsense", version: 1 }) },
            }),
          },
        }),
      );
      expect(message).toContain('content.0.fields.caption.0: node type "nonsense" is not enabled');
    });

    it("refuses a text format given by name", async () => {
      const message = await refusal(
        payload.create({
          ...write,
          data: {
            formatted: tree({
              type: "paragraph",
              children: [{ type: "text", text: "x", format: "underline" }],
            }),
          },
        }),
      );
      expect(message).toContain('formatted.0.children.0: text format "underline" is not a bitmask');
    });
  });
});
