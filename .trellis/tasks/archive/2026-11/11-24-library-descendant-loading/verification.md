# Verification

2026-11-24:

- `node .trellis/verification/library_ui_check.mjs` reproduced implicit inclusion before the change. It passes with direct-only default, URL precedence and ancestor resolution.
- `.trellis/verification/check.ps1` on port `45678`: full baseline passes, including lint (0 errors, 15 existing warnings), TypeScript, production build, HTTP and SQLite checks.
- `library_collection_batch_browser_check.py`: 6/6 intercepted desktop/mobile cases, covering expansion without asset requests, direct children, descendants through grandchildren, URL and browser preference, scoped cursors and query selection.
- `library_order_browser_check.py`: 6/6 intercepted desktop/mobile cases, covering default and persisted checkbox, both pagination scopes, rejected stale results, frozen selections and V1/V2 scheduling regressions.
- No live provider calls, runtime media changes, or migrations are required. Local candidate acceptance uses `/api/version`, `/library` and `/canvas` on port `3001` after Trellis archival and the journal commit.
