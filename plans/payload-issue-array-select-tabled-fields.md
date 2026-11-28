---
title: "Upstream issue draft: selecting an array as true drops its polymorphic / hasMany values on Drizzle adapters"
type: upstream-issue
status: draft
---

# Draft issue for `payloadcms/payload`

Not filed. For the author to review and file, ideally with a PR for the one-line fix below.

---

**Title:** `select: { array: true }` returns array rows without their polymorphic / hasMany relationships, hasMany text and hasMany number (db-postgres, db-sqlite)

### Describe the bug

On the Drizzle adapters, selecting an `array` field as a whole returns its rows without the values stored in the side tables: relationships and uploads that are `hasMany` or polymorphic (`_rels`), `hasMany` text (`_texts`) and `hasMany` number (`_numbers`). Every other field of the rows is there, so the missing values read as "not set". Naming the array's fields (`{ array: { rel: true } }`) or selecting nothing returns them.

`group` and `blocks` selected as `true` are not affected.

### To reproduce

```ts
// fields: [{
//   name: 'links', type: 'array',
//   fields: [
//     { name: 'label', type: 'text' },
//     { name: 'page', type: 'relationship', relationTo: ['pages', 'categories'] },
//   ],
// }]

const page = await payload.create({ collection: 'pages', data: {} })
const doc = await payload.create({
  collection: 'menus',
  data: { links: [{ label: 'Home', page: { relationTo: 'pages', value: page.id } }] },
})

await payload.findByID({ collection: 'menus', id: doc.id, depth: 0 })
// links[0].page: { relationTo: 'pages', value: … }

await payload.findByID({ collection: 'menus', id: doc.id, depth: 0, select: { links: true } })
// links[0].page: missing

await payload.findByID({ collection: 'menus', id: doc.id, depth: 0, select: { links: { label: true, page: true } } })
// links[0].page: { relationTo: 'pages', value: … }
```

### Cause

`packages/drizzle/src/find/traverseFields.ts`, `case 'array'`: the recursion into the array's fields passes `select: undefined` when `arraySelect === true`, and passes neither `selectAllOnCurrentLevel` nor a `forceWithFields` that reflects it. In the `default` case, `!select && !selectAllOnCurrentLevel` then breaks before `withTabledFields.rels / texts / numbers` is set, so `_rels`, `_texts` and `_numbers` are never joined for the document.

The sibling cases already handle it:

- `group` / `tab`: `selectAllOnCurrentLevel: selectAllOnCurrentLevel || fieldSelect === true || (selectMode === 'exclude' && typeof fieldSelect === 'undefined')`
- `blocks`: `forceWithFields: blockSelect === true`

The exclude mode has the same gap: `select: { otherField: false }` leaves the array undefined, and it recurses the same way.

### Suggested fix

In the `array` case, pass

```ts
forceWithFields:
  forceWithFields || arraySelect === true || (selectMode === 'exclude' && typeof arraySelect === 'undefined'),
```

as `blocks` does.

### Environment

Payload 3.94.1, `@payloadcms/drizzle` 3.94.1. Read from source; reproduced on `@payloadcms/db-postgres`.
