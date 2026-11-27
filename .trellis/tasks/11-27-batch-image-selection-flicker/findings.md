# Batch image selection flicker

## Confirmed cause

`ScheduleAssetFilterEditor.toggle` calls `applySelection`, which uses
`useLibraryOrdering.reorder`. Every selection waits for the authenticated
`POST /api/library/assets/order` response. While waiting, the picker disables its
fieldset and used to insert a conditional paragraph beneath the image grid.

An isolated Chromium run against the pre-fix production build, with the ordering
response held, measured the original V1 scheduler picker growing from 519px to
543px on one image click. Image-button opacity remained 1 and inner scrollTop
remained 0 in that desktop fixture. The extra paragraph therefore provides direct
evidence of a layout shift, rather than an inferred full-page reload.

The wizard also has `.batch-page button:disabled { opacity: .5 }`, which can dim
image controls while the shared fieldset is disabled. Keep a scoped ordering style
for the thumbnail and preview buttons.

## Change

- Render ordering feedback in the existing live status line, without inserting a
  new block below the grid.
- Keep thumbnail/preview opacity stable during ordering.
- Preserve the server ordering/authorization check, disabled mutation controls,
  error messages, stale-response protection and save semantics.

## Regression

Extend `library_order_browser_check.py` with a held ordering response in original
V1/V2 and wizard pickers. Compare height, image-button opacity and inner scroll;
assert identical image DOM and no new asset-list query, then release and verify
selection/deselection. Existing seven-sort, persistence, ownership fixture,
failure/race and pagination checks remain in the same suite.

## Verification (2026-11-27)

- Pre-fix browser regression failed with measured height 519px -> 543px.
- Full deterministic baseline passed, including lint (0 errors / 15 existing
  warnings), TypeScript, production build, HTTP smoke and SQLite checks.
- `batch_create_browser_check.py`: six theme/viewport flows and the eleven-input,
  workbook, inner-binding and random-range save/reload roundtrip passed.
- `library_order_browser_check.py`: six theme/viewport flows passed after the fix,
  including held-response selection checks for original V1/V2 and wizard pickers.
- No real task/media mutation, provider call or external publish is part of the
  browser fixtures. Runtime logs/screenshots remain ignored under `test-artifacts/`.
