# Verification

- `canvas_scheduler_check.mjs` passed save, reload and pool resolution with explicit true, explicit false and legacy missing scope.
- Full Trellis baseline passed, including lint (0 errors, 15 existing warnings), TypeScript, production build, HTTP smoke and SQLite.
- `library_order_browser_check.py` passed all 6 isolated cases across three themes at 1440 and 390 pixels. It exercised legacy checked state, new collection default, smart-folder switching, saved scope, stale paging, manual selection preservation and select-all.
- Use `npm run local:lan` after the task commits. Confirm `/api/version` reports exact HEAD, mode `candidate` and `versioned: true`.
