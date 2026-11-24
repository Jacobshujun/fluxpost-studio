# Content-pool manual editing

## Scope / Trigger

Applies to source text/images in `/content`, their uploads, recrawl merges, cache refresh and Canvas pool snapshots. Generated posts and AI editing are independent.

## Signatures

- `PATCH /api/content/items`: `{ id, manualEdit: true, patch }`; returns `{ item }` without `raw`.
- `POST /api/content/items/images`: multipart `id`, `file`; returns `{ imageUrl, bytes, mimeType }` without attaching the image.
- `NormalizedSourceItem.manualEditedFields?: ("title" | "contentText" | "images")[]` is server-owned JSON metadata, no table migration.
- `NormalizedSourceItem.cachedImageUrlsBySource?: Record<string, string>` stores exact source-to-cache URL associations for edited lists, alongside the ordered `downloadedImages` projection. Only the server writes these associations.

## Contracts

- Manual PATCH accepts editable text/media/metadata fields only; identity, ownership and raw source data remain unchanged. Only changed form fields are submitted. Source text has no finished-post length cap.
- Saving cancels older desk reads, applies the returned item locally and releases the editor without awaiting a list/summary reload. Preserve loaded pages and selection; show an explicit refresh action before continuing pagination, since sorting/filter membership may have changed. Refresh summary only for affected statistics. A failed summary must not turn a successful PATCH into a failed save.
- Canvas/batch candidate requests use normalized query fields, excluding selected IDs and selection mode. Candidate pages have an account/role-scoped 60-second, ten-entry/2-MiB memory cache; only filters/scroll persist in session storage. Verify the current session before cache reuse. Explicit refresh bypasses cache. Query/mode changes invalidate pending select-all commits; selecting items does not reload candidates.
- Existing Canvas source snapshots display before opening the candidate browser. New selections fetch the full source by item and project ID; store `sourceProjectId` alongside the snapshot so duplicate IDs in other projects cannot change its source on refresh. Legacy snapshots without a project keep their existing ID lookup. Browser candidate/tag reads strip raw in the database; full snapshot reads retain normalization and ownership checks.
- Explicit save commits text and ordered images together. Uploads only stage files. Discard removes draft references, never shared media files. Dirty selection/filter/navigation requires save/discard/cancel; upload/save locks conflicting operations.
- Install dirty navigation/history interception in the layout phase of the committed draft render; a passive effect leaves a window where immediate history navigation can bypass the save/discard guard.
- Manual fields survive recrawl; unedited metrics etc. still refresh. Manual images bypass Douyin raw-image repair, including `[]`.
- Image changes retain verified downloads for the exact surviving source URLs, rebuild image/video/frame media URLs, and remap tags by image identity. Tags moved beyond the nine-image tag panel survive. Replacement drops the old image's tag and cache association. Historical rows with no association use the existing cache filename alignment against the pre-edit source order.
- Manual-image cache paths include the SHA-256 prefix of the ordered URL list, avoiding stale positional cache reuse. A cache result with a stale image list cannot replace the newer source. Manual body text survives transcript backfill.
- Canvas pool snapshots merge partial downloads with the remaining manually ordered remote images. The editor shows all images; videos/frames stay separate.
- File drops are captured across the editor, including text fields; clipboard files bubble from title/body/gallery to one upload handler. Replacement paste stops propagation. Text-only paste stays native; busy imports are consumed without uploading. Gallery image dragging is disabled; reorder uses the explicit handle.
- Content, review and Canvas share `ImagePreview`: measure the stage and natural pixels, fit without upscaling by default, display the actual pixel percentage, offer original 100%, pointer-anchored non-passive wheel zoom (min(.1, fit)–5x), bounded captured mouse pan and fit reset. Absolute pixel sizing avoids Grid intrinsic-image expansion. Navigation resets image view but keeps dialog size; reopening resets both. Wheel does not scroll the modal; release/cancel/lost capture ends pan.
- Shared preview panels have eight mouse resize handles, fix the opposite edge, clamp to 360x320 minimum and 14px browser margins (smaller screens take precedence). Under 640px they fit the screen without handles. Fit follows ResizeObserver; manual scale survives resize. Toolbar/actions stay outside the clipped image viewport; supplemental content scrolls separately.

## Validation / Errors

Upload requires a signed-in account and accessible sample: 401 without session, 404 missing/inaccessible, 400 for missing/unsupported/empty/>30 MiB image, 500 storage failure. PATCH rejects malformed text/image lists and an entirely empty sample; save errors leave the local draft intact.

## Cases

Good: reorder 15 images, save, refresh/recrawl/cache and retain order and labels. Base: historical unedited samples retain existing normalization. Bad: delete all images then restore them from `raw` or `downloadedImages`.

## Tests Required

`content_pool_editor_check.mjs` uses isolated SQLite/accounts, route calls, local upload files and loopback image responses. It covers identity, raw, recrawl, long text, full snapshots, labels, empty lists, upload auth/errors and cache bytes. It is in the baseline.

`content_pool_editor_browser_check.py` intercepts APIs/media on a worker-disabled loopback test server, rejects 3001, and covers three themes at 1440/390, gallery drag, keyboard paste, native file drop, replacement without duplicate append, pixel zoom/reset/navigation, save/reload, failures, busy/switch guards, filters and pagination. `image_preview_browser_check.py` adds both pages, long/wide/portrait/square/small PNGs, real geometry, wheel anchoring, bounded captured pan, eight-direction resize, short/mobile screens and failed images. Existing content-library and review suites remain regressions.

## Wrong / Correct

After moving source image 2 to position 1, its preview must still use the cache for source image 2 even if its cached filename is `image-2`. A forced cache refresh writes into the ordered-list revision directory.
