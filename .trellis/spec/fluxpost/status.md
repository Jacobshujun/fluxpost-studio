# FluxPost Current Status

Last updated: 2026-11-27

## One-Line Status

Batch image selection: 24px layout jump fixed; baseline/browser pass. LAN identity: `/api/version`.

## Current Focus

- Batch selection: ordering feedback stays in the existing status line; stable image opacity. Evidence: `11-27-batch-image-selection-flicker/findings.md`; contract: `unified_library.md`.
- Async: Tuzi 503; LingSuan custom URL verified. LAN: `/api/version`. `image_transport.md`.
- Canvas image selection: skip mode baseline and 9 browser checks pass. LAN identity: `/api/version`.
- AI reference match: `55c8133` baseline/6 matcher/9 inspector browser/LAN pass; live model quality pending. Evidence: `archive/2026-11/11-17-canvas-ai-reference-match/verification.md`; contract: `canvas_reference_match.md`. Current identity: `/api/version`.
- MONA L05: 189 imported/tagged; 1,637 intact: `11-16-mona-l05-copy-import`.
- GitHub: 78 commits through `1e12fe8`; Chinese notes: `docs/releases/2026-11-16-github-sync.md`. Baseline pass (lint 0 errors/15 warnings): `archive/2026-11/11-16-github-sync-notes/verification.md`. Local activation separate.
- Image diagnostics: baseline/browser pass. LAN: `/api/version`. `image_transport.md`.
- G9L: 36 copies, 47 originals retained, 11 details skipped; hashes/reads/baseline pass: `archive/2026-11/11-12-g9l-studio-crop/verification.md`.
- Gallery, Canvas and batch child scope: baseline/browser pass. `unified_library.md`. LAN identity: `/api/version`.
- Magpie: baseline/browser and LAN identity/HTTP pass; key/live pending. See `magpie_web_search.md`.
- Feishu: same-name fix/baseline/live eight-image check pass; two entries restored from 1 to 8 images with backups: `11-12-feishu-attachment-collision`. Entries use 优质内容库; prior: `11-12-content-pool-feishu-import`, `11-12-canvas-feishu-collection`, `11-11-feishu-publish-target`.
- 100 MP / 8K / LAN pass: `canvas_image_process.md`; `archive/2026-11/11-10-high-resolution-image-processing/verification.md`.
- Verified Switch/gallery/history/text/library/startup/review/editor/diagnostics and outstanding operator gates: `archive/status-2026-11-17-before-reference-match.md`.
- Feishu: eight reproduced risks (media omission, edit overwrite, path escape, deleted-post revival, record/lease persistence); fixes/live acceptance pending. Evidence: `11-03-feishu-publish-owner-recovery/code-review-2026-11-03.md`.
- Content pool LAN: desk 960ms, summary 898ms; authenticated timing pending.
- Library contributions: baseline/browser pass: `11-13-content-library-cross-account-import`. Identity: `/api/version`.
- Review LAN/layout/order/time and iteration/modes verification: `archive/status-2026-11-17-before-reference-match.md`.
- Wonder existing-media reuse accepted on LAN `ec0cd9f`; Yike/model pending.
- Generated library retired: 22,255 index assets and three tables removed without a cleanup backup. Ordinary assets remain: 2,301; nonempty collections: 24; memberships: 2,230; labels: 5,302.
- Qwen `0b775c7` included in authorized LAN release; Gemini live testing paused.

## Next Entry

Canvas picker: `canvas_workflow_picker.md`.

Pool: batch reads verified. `11-03-content-pool-performance/verification-2026-11-16.md`.

OSS: `.trellis/tasks/archive/2026-10/10-28-oss-acceptance-local-cutover/verification.md`. Local cutover done; retain TOS >= Nov 4. Production/link cleanup separate. No generated-table recreation.

## Risks And Unknowns

- Pool cache retention verified. 39 image references restored; LAN identity: `/api/version`.
- Image retry: missing review drafts block aggregate retry. `batch_iteration.md`.
- Nov 11 batch: child parameter outside the selected GPT dependency path repeated identical-input text generation; aggregation retained a frozen extra vehicle photo. Both review image arrays match composition. Correction pending, no replay/mutation; baseline pass: `archive/2026-11/11-11-batch-review-image-mismatch/findings.md`.
- Recolor refs: 10 inputs intact; prop/person wiring risks. See task `archive/2026-11/11-25-canvas-recolor-reference-audit/findings.md`.
- Desk scans ~46 MB light rows (~0.9 s); item edits rewrite project JSON. Below ~150 ms needs P2.
- Wonder ImportMedia: `MediaAlreadyExist`; LAN ID reuse preserves GetMedia readiness/Overwrite=false. No manual replay; earlier auth cause unproven. See archived wonder-existing-media task.
- ESLint excludes local `data/` artifacts; lint passes with 0 errors/16 source warnings. Full baseline passes (2026-10-30); source rules and LAN unchanged.
- Text reasoning effort must be supported by the configured model and provider; unsupported values surface the upstream error without stripping or retrying the parameter.
- Gemini live text/image acceptance remains pending. Minimal diagnostics were authorized, then explicitly paused; do not send further calls until resumed.
- ToAPIs ordinary ratio/tier versus VIP/Official pixels live acceptance is unconfirmed. Concurrent Vision failures previously returned upstream 502 HTML; explicit retry is required by the one-attempt queue.
- Real 621-asset runtime migration and authenticated gallery/multi-user review remain operator gates; isolated fixture migration passed. PostgreSQL subtree benchmark P95 is 252.6ms against 300ms.
- No paid Qwen/publishing acceptance. Local OSS verified: 2,301 assets, 1,637 copy entries preserved. Historical missing URLs and nine TOS-pending files retained. Production unchanged. Qwen key backup is operator-managed.
- Stationary Mac Chrome Canvas flicker cause remains unconfirmed; Windows evidence points to edge animations/compositing as a candidate only.
- Never roll back to generated-table-dependent `72dca31`. Recovery code: `4791dcc`; final identity is in the ignored activation receipt.
- Historical per-ID and cloud-original completeness remain unproven; current inventory is backed up.

History: `archive/status-2026-11-17-before-reference-match.md`, `archive/status-2026-10-19-before-gemini.md`; tasks: `.trellis/tasks/archive/`.
