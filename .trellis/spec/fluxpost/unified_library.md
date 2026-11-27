# Unified Library

Last updated: 2026-11-24

## Descendant Scope In Gallery And Canvas

- Gallery collection trees start folded and reveal the active child path on a deep link. Search reveals matching paths. Expanding a branch shows its child collection names. Clicking a visible collection changes the image query.
- Gallery ordinary collection browsing defaults to direct membership. `fluxpost-library-include-descendants` stores the last explicit checkbox choice in the browser. URL `descendants=0|1` overrides it. Result counts, cursors and batch query selection share the same effective filter.
- The Canvas `input.library-images` node stores `includeDescendants` in its workflow config. A missing value means false. This setting changes the browse query for ordinary collections and preserves frozen selected IDs, names, URLs and ordering. First and later pages share the same query and accept responses only for the current scope.
- The V1/V2 batch scheduler shows `包含子图集` for an ordinary collection. Choosing a different collection saves `includeDescendants: false` unless the operator checks the box. A legacy saved collection filter without the field includes descendants until edited. The editor, paging, select-all and conditional pool resolution use the saved scope. Switching the scope preserves manually selected IDs.
- The gallery, Canvas image node and scheduler editor send an explicit `includeDescendants` boolean for ordinary collections. Verify with `library_ui_check.mjs`, `library_collection_batch_browser_check.py`, `library_order_browser_check.py` and `canvas_scheduler_check.mjs`.

## Canvas And Schedule Ordering

- Canvas library pickers and V1/V2/shared schedule asset pickers default to `updated-newest`; options also include `updated-oldest`, `newest`, `oldest`, `name-asc`, `name-desc`, and seeded `random`. Other list consumers retain the created-newest default. Times refer to library metadata, not original filesystem timestamps.
- `LibraryAssetSort` extends asset ordering only. `GET /api/library/assets` accepts `sort` and `randomSeed`; random keys are MD5(seed + ':' + asset ID), identical in PostgreSQL and a deterministic SQLite function. SQL sorts the whole authorized set before keyset paging; cursor signatures bind sort, seed and filters.
- `POST /api/library/assets/order` authenticates and accepts `{ assetIds, sort, randomSeed? }`, returns `{ assetIds }` sorted with the same SQL order, and rejects inaccessible/deleted IDs atomically. Maximum 10,000 input IDs; duplicate IDs are normalized. No material writes or full-library download.
- Node settings use primitive `librarySearch`, `libraryTag`, `libraryColor`, `libraryCollectionId`, `librarySmartFolderId`, `librarySort`, and `libraryRandomSeed` config fields so existing flat graph serialization, export and clipboard preserve them. Never keep these only in inspector component state. Key the picker by node and the containing UI by workflow identity.
- Existing selected IDs/names/URLs are frozen together: explicit sort/reshuffle or selection changes reorder their tuples; paging/opening does not reorder or refresh snapshots. Manual moves persist. Failed ordering preserves selection/settings and shows the error. Requests are invalidated on owning config change or unmount.
- Saved collection/smart-folder scopes load navigation on restore so their labels appear; an empty legacy picker remains idle until interaction. A seed persists until explicit reshuffle; HTTP LAN clients use `crypto.getRandomValues`, not secure-context-only `randomUUID`.
- Schedule filters persist `sort`/`randomSeed` through normalization, save/reload/copy and conditional pool resolution. Manual ID ordering is frozen as supplied; sampling mode/count semantics remain independent of display ordering.
- Schedule selection ordering keeps the current count, native control appearance and focus stable. Do not toggle native fieldset `disabled` on each image click: it flashes sibling buttons/color filters (opacity 0.5/0.58), not just thumbnails. Use `aria-busy`/`aria-disabled` and capture guards to block pending edits, keeping Tab/Escape available. Do not insert a temporary block (previously a 24px height jump) or replace the count with a transient sorting message. The V1/V2/wizard ordering browser checks compare every control's styles, focus, count, height, scroll and thumbnail identity; they exercise repeated pointer/keyboard/input attempts and error unlock without real writes.
- Image iteration still disallows `input.library-images`; this change does not expand its node allow-list.
- Verification: baseline `library_order_check.mjs` covers seven sorts, global paging/selection, cursor binding, permissions/API and graph/clipboard roundtrip. Opt-in loopback PostgreSQL uses connection-local TEMP tables: `node --env-file=.env.local --import tsx -e "process.env.LIBRARY_ORDER_POSTGRES='1'; import('./.trellis/verification/library_order_runtime_check.ts')"`. Browser: `python .trellis/verification/library_order_browser_check.py` on worker-disabled loopback `BROWSER_BASE_URL` (rejects 3001), three themes at 1440/390; existing smart-folder/color regressions remain required.

## Scenario: Unified, Query-Driven Image Assets

### 1. Scope / Trigger

- Applies to image assets, ordinary collections, smart folders, favorites, tags, library APIs/UI, Canvas library sources, and simple-mode vehicle material.
- The active product has one asset pool. `reference | vehicle` is migration input only and must not reappear in public types, routes, URLs, or UI.

### 2. Signatures

- List: `GET /api/library/assets` accepts search, collection/smart-folder/system-view filters, structured tag dimensions, visibility, tagging status, sort, signed cursor, and `limit` (`60` default, `100` maximum).
- Navigation: `GET /api/library/navigation` returns ordinary collections, smart folders, and lazy system counts separately from asset pages.
- Organizers: `GET|POST|PATCH|DELETE /api/library/collections` and `/api/library/smart-folders`; collection item routes use stable IDs.
- User state: `GET|POST|DELETE /api/library/favorites`.
- Batch selection:

```ts
type LibrarySelection =
  | { mode: "ids"; assetIds: string[] }
  | { mode: "query"; filters: LibraryAssetFilters; excludedAssetIds?: string[] };
```

- DB: `library_assets` stores indexed scalar projections plus `data_json`; collection membership, flattened labels, favorites, and smart folders use relational tables. PostgreSQL migration is `db/migrations/005_unified_library.sql`.

### 3. Contracts

- Assets have no role. One asset may belong to zero or more collections; a parent collection includes descendants unless `includeDescendants=false` is explicitly serialized.
- Legacy owner/role pairs migrate to deterministic private roots named `参考图库` and `车型库`. Their IDs are stored as `unified_library_root:<ownerId>:<legacyRole>` in `app_meta`.
- Deleting a collection removes its memberships and reparents direct children; it never deletes asset objects.
- Batch add/move use a searchable name/path picker, never a typed collection ID. `move_to_collection` accepts `sourceCollectionId`, `targetCollectionId`, and `LibrarySelection`; both organizers must be manageable and different before any writes.
- Move replaces only direct source membership in one existing per-asset transaction, preserves other collections/media, and reports assets without direct source membership as unchanged. The UI exposes move only from an editable collection, snapshots selection on open, and retains failed items for retry.
- A member may organize any readable team asset in collections they manage. Only the asset owner or an administrator may edit asset metadata. Favorites are per user.
- Smart folders contain one non-nested `all | any` condition list. Team folders are readable but editable only by their owner or an administrator.
- New imports remain `taggingStatus: "idle"`; only explicit single/batch/retry commands enqueue AI tagging.
- List filtering, permission checks, ordering, totals, and keyset pagination execute in PostgreSQL/SQLite. Cards receive compact data and `thumbnailUrl`; original URLs are reserved for preview.
- Canvas and simple mode resolve accessible collection/smart-folder filters before launch and persist frozen asset snapshots.
- Scheduler draft normalization must retain `smartFolderId` and explicit `includeDescendants=false` through V1/V2 save, storage, reload and preflight; dropping either silently broadens the asset pool. `canvas_scheduler_check.mjs` covers the draft round trip.

### 4. Validation & Error Matrix

| Condition | Required result |
| --- | --- |
| Public request contains `role`, `roles`, or `roleAddedAt` | HTTP `400`; no write |
| Cursor sort or normalized filter signature differs | Reject cursor; do not mix result sets |
| Collection/smart folder is private to another member | Behave as not found/readable only according to workspace access |
| Team organizer edited by non-owner member | Explicit read-only error |
| Batch query includes excluded IDs | Resolve current authorized matches in SQL, remove exclusions, then process bounded chunks |
| Permanent delete lacks `confirm: true` | HTTP `400`; no object cleanup |
| Object cleanup fails | Preserve `cleanupStatus: "failed"` and retryable per-item error |
| PostgreSQL placeholder is reused for text and timestamp | Invalid migration; use separately typed placeholders |

### 5. Good/Base/Bad Cases

- Good: select a parent collection, include descendants, filter two tags with AND semantics, load 60 thumbnails, then batch-favorite all matches with a query selection and exclusions.
- Base: a shared team asset is read-only in details but can be placed in the current member's private collection and independently favorited.
- Bad: load all asset JSON into Node/browser, use offset paging, render TOS originals in cards, calculate every smart-folder count on first paint, or keep a hidden `role` compatibility branch in active APIs.

### 6. Tests Required

- `.trellis/verification/unified_library_runtime_check.mjs` uses an isolated SQLite fixture to verify role migration, owner isolation, hierarchy, historical Canvas conversion, cursor paging, tags, favorites, all smart-folder fields, `all/any`, and team read-only behavior.
- `.trellis/verification/unified_library_postgres_benchmark.mjs` creates and drops a unique PostgreSQL schema, inserts 50,000 assets plus 1,000,000 label relations, and requires common list/filter P95 below `300ms` and navigation metadata P95 below `500ms`.
- `.trellis/verification/library_collection_batch_browser_check.py` mocks APIs and checks 1440x960 plus 390x844 layouts, bounded first render, thumbnails, debounce, notes, preview, descendant mode, smart folders, query selection, and horizontal overflow.
- The complete Trellis baseline, TypeScript, lint, build, isolated HTTP smoke, and SQLite store check must remain green without live provider/storage writes.

### 7. Wrong vs Correct

```ts
// Wrong: false is dropped, so the server can apply its descendant default.
if (!value) return;

// Correct: preserve the explicit collection scope switch.
if (value === undefined || (value === false && key !== "includeDescendants")) return;
params.set("includeDescendants", String(value));
```

```sql
-- Wrong: PostgreSQL must infer one parameter as both text and timestamptz.
INSERT INTO app_meta (key, value, updated_at) VALUES ($1, $2, $2);

-- Correct: independently typed placeholders keep migration parsing deterministic.
INSERT INTO app_meta (key, value, updated_at) VALUES ($1, $2, $3);
```

## Scenario: Gallery Filters, Viewer And Management

### 1. Scope / Trigger

Image-only `/library` UX uses existing APIs and permission rules. No schema change, automatic import retry or automatic AI tagging. Cards/rail use thumbnails; opening a viewer fetches detail and the original.

### 2. Signatures

- `useUrlQueryParams()` applies one command as one history entry; listens to `popstate`. `asset` opens `GET /api/library/assets/{id}`, independently of loaded pages.
- `readLibraryFilters(params)` and `filtersToQuery(filters)` in `src/app/library/library-ui.ts` normalize browser state and existing list wire fields; 60 assets per signed cursor page.
- Detail `PATCH` saves `name`, `note`, `visibility`, `manualOverrides` together. Collection memberships and favorites use existing batch APIs separately.

### 3. Contracts

- Browser `q`, `view=collection:<id>|smart:<id>|all|favorites|uncategorized`, `sort`, `descendants=0`, repeated tag/dimension values and scalar ranges survive refresh/history. Clearing filters preserves collection/sort.
- Navigation collection rows traverse parent IDs in depth-first order, retaining the API's sibling order; chronological API order is not tree order. Missing/inaccessible parents become visible roots. Search retains accessible ancestors and reveals matching descendants independently of collapse state.
- The heading creates a root collection; each manageable collection has an explicit child-create action and the dialog shows its target path. Successful child creation expands its parent. Rename sends only `name`, preserving parent and visibility.
- API repeated keys are singular: `imageType`, `vehicleModel`, `vehicleColor`, `angle`, `scene`, `people`, `customTag`, `tag`, `ownerId`. `includeDescendants=false` must reach the API; tagging status is `idle|queued|running|completed|failed`.
- Date-only ranges start at Beijing midnight, with `addedBefore` exclusive at the next day's midnight. Advanced edits apply atomically; search debounces 300ms. Filter changes clear selection with notice.
- List and cursor writes require the current generation and live normalized query. Detail requests abort on ID change. Viewer stops at final boundaries, retains the image on cursor failure, and resets transforms on asset change.
- Dirty metadata prompts save/discard before switch/close; save failure keeps draft. Shared read-only assets may still be favorited and organized into manageable collections.
- Viewer owns one persistent native dialog. Requested asset and displayed asset remain separate until detail and original decoding succeed; loading/errors retain the old image and metadata, with explicit retry/cancel. Mutations are disabled during transitions. Abort guards reject late detail/decode responses, including after close/history navigation.
- Attach the decoded HTMLImageElement itself to the editor's empty image surface in a layout effect; creating a second image with the same URL can still produce an empty frame. The surface is React-owned, its image child is managed exclusively by the effect and removed on cleanup. Asset-keyed editors reset drafts/transforms inside the stable shell; stage measurement runs before paint. Shell focus and mobile details visibility survive navigation.
- Imports snapshot file/collection/visibility, run serially, retain every receipt for this page session, retry only on explicit action and cancel only queued work. Permanent delete snapshots selection and requires app confirmation; editable controls suppress Delete shortcuts.
- Viewer button/Delete-key deletion advances to the next image in filtered order, or the previous at the end; only an image without neighbors closes. Resolve a cursor-boundary neighbor before confirmation so page failures leave the image undeleted. Successful ID deletions remove only successful IDs from the loaded pages and preserve their cursor/order; query deletions reload. Keep the native viewer dialog during the transition; cancellation/failure preserves the current image.

### 4. Validation & Error Matrix

| Condition | Required result |
| --- | --- |
| Invalid dates, negative range or min > max | Show validation; no filter submission |
| Stale list/cursor response | Ignore; never append into newer query |
| Inaccessible asset link or failed original | Explicit error and retry; never substitute another asset |
| Save fails with dirty metadata | Keep editor and draft |
| Batch partially fails | Show each reason; retain failed IDs selected |
| Unsupported/empty/>30MB file | Keep failed receipt with reason; no retry for local validation failure |
| Cancel permanent-delete confirmation | Zero delete requests |

### 5. Good/Base/Bad Cases

- Good: filter two tags with AND, view a deep-linked asset, preserve draft after failed save, explicitly retry a failed import.
- Base: favorite a shared asset and add it to an editable personal collection.
- Bad: serialize plural API keys, use obsolete `pending/tagged` status values, drop false descendant scope, wrap viewer to page one or trim import receipts to 20.

### 6. Tests Required

- Baseline `library_ui_check.mjs` executes multi-value/status/descendant/date conversions; existing library runtime/batch checks retain backend permissions and cursor contracts.
- `library_collection_batch_browser_check.py` intercepts all APIs/images on worker-disabled loopback (rejects 3001); covers history, races, viewer guards/zoom/pan, query exclusions, permission failures, confirmed keyboard deletion and >20 imports across three themes at 1440/390.

### 7. Wrong vs Correct

```ts
// Wrong: URL/browser plural field names do not match API query names.
params.append("vehicleModels", model);
// Correct: use the centralized conversion; it also preserves descendant false.
filtersToQuery({ vehicleModels: [model], includeDescendants: false, limit: 60 });
// => vehicleModel=...&includeDescendants=false&limit=60
```

## Scenario: Canvas Library Picker Performance

### 1. Scope / Trigger

- Applies to the Canvas `input.library-images` inspector, asset list API pagination, thumbnail transport, and Flow-node rendering when a large library is present.

### 2. Signatures

- Canvas list requests use `GET /api/library/assets?limit=24&count=0` plus optional `search`, `tag`, `collectionId` or `smartFolderId`, and signed `cursor`.
- `LibraryAssetPage.total` is optional; count-free pages return `assets` and `nextCursor` without running `COUNT(*)`.
- Thumbnail requests use `/api/library/assets/{id}/thumbnail?variant=square&version=2` and support `If-None-Match`/`304`.

### 3. Contracts

- Opening the inspector with no search/tag/collection/smart folder is idle: no asset or navigation request is made. Navigation loads once on first picker focus. The selector groups collections and smart folders, clears the other scope on switch, and carries the selected scope into every cursor page.
- Search/filter changes are debounced, abort prior requests, and apply only the newest generation. First pages render at most 24 cards; subsequent pages append by asset ID.
- Cards and selected previews use lazy, fixed-size thumbnails. Original URLs remain in the frozen `assetIds`/`assetNames`/`urls` snapshot and are read only for explicit preview (legacy URL-only entries may display their fallback URL).
- Canvas Flow nodes are memoized and selection comes from React Flow's `selected` prop, not a global selected-node context value.

### 4. Validation & Error Matrix

| Condition | Required result |
| --- | --- |
| Empty picker filters | Render empty state; do not call assets API |
| Stale or aborted search response | Ignore response; preserve newest result |
| Duplicate IDs across cursor pages | Keep one card and retain cursor progression |
| More than 30 selected assets | Reject toggle; preserve prior snapshot |
| Thumbnail cache validator matches | HTTP 304 with cache headers; no image body |
| Selected asset no longer in current result page | Keep snapshot and render by ID thumbnail; preview stored URL |

### 5. Good/Base/Bad Cases

- Good: focus the picker, type a query, receive 24 thumbnails, load another cursor page without duplicates, and preview one original on click.
- Base: an old URL-only snapshot continues to display and preview its original URL while new asset-ID snapshots use thumbnails.
- Bad: fetch 100 unfiltered assets on mount, render originals as CSS backgrounds, or put `selectedNodeId` in the context consumed by every Flow node.

### 6. Tests Required

- `.trellis/verification/canvas_library_performance_check.mjs` asserts idle startup, `limit=24`/`count=0`, lazy thumbnail usage, selected-preview fallback, memoized nodes, count-free DB parsing, and conditional 304 support.
- `python .trellis/verification/canvas_smart_folders_browser_check.py` checks smart-folder paging, collection switching, snapshot retention and scheduler autosave/reload at 1440px/390px with intercepted APIs. Set `BROWSER_BASE_URL` to a worker-disabled loopback smoke server; port 3001 is rejected.
- Browser/performance coverage should assert no initial asset/navigation calls, stale-request cancellation, 24-card first render, cross-page dedupe, original-on-preview only, 30-item snapshot retention, and 1440px/390px containment.
- TypeScript, lint, build, isolated HTTP/SQLite smoke, and the complete offline baseline remain required.

### 7. Wrong vs Correct

```tsx
// Wrong: opening the inspector downloads and decodes every original.
<button style={{ backgroundImage: `url(${asset.publicUrl})` }} />

// Correct: cards decode a bounded thumbnail; preview resolves the frozen original.
<Image src={`/api/library/assets/${asset.id}/thumbnail?variant=square&version=2`} loading="lazy" />
```

## Image color previews and filtering

See [library_colors.md](./library_colors.md) for pixel extraction, independent indexed palette storage, explicit durable historical analysis, SQL/cursor contracts and Canvas integration.

## Preview transition regression

`python .trellis/verification/library_preview_browser_check.py` uses worker-disabled loopback `BROWSER_BASE_URL` (default 45678, rejects 3001), intercepted APIs/media and no external requests. Six theme/viewport cases sample every animation frame for dialog identity/geometry and decoded-image presence while holding details and originals independently. Also covers detail/original failures, retry/cancel, stale responses/history/close, initial failure, draft save/discard/cancel and save failure, keyboard focus, natural-size/fit and mobile details preservation. Retain `library_collection_batch_browser_check.py` and `library_colors_browser_check.py` regressions.
