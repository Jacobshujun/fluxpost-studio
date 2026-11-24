# Verification

- Isolated SQLite reproduced the failure before the fix. The editor check now passes deletion with partial caches, reordered and replaced images, visual tags, desk projection, Canvas snapshots, recrawl, cache reuse, forced refresh and authorization.
- The full Trellis baseline passed, including TypeScript, production build and isolated HTTP smoke. ESLint reported 15 existing warnings and zero errors.
- The editor browser check passed all six theme and viewport combinations. It verified the retained cached image before and after reloading the saved edit.
- The affected local sample was backed up and repaired in a guarded single-item transaction. The nine retained OSS objects followed the saved order. The local preview endpoint returned HTTP 200 with WebP for all nine after repair.
- Collection follow-up found one manually edited item with six remaining source URLs and three other items with 24 stale `/media/crawl/` references. All 30 OSS replacements decoded successfully. The four affected records were backed up and updated in one transaction. The repair kept the saved image order, raw source records, text and ownership. Duplicate records with working URLs kept their existing addresses.
- A post-repair audit of the collection and its descendants found 115 item records and 656 unique saved preview URLs. All 656 returned HTTP 200 with an image content type on HEAD. The local proxy also served all 63 distinct repair-related URLs, including existing copies of the repaired items.
- The data repairs were verified against the prior port-3001 candidate. The LAN code release uses the clean committed candidate and `/api/version` identity check.
