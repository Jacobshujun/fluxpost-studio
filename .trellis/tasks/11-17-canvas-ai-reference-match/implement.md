# Implementation and verification plan

## Gate

- [x] User consent to create task and plan (2026-11-17).
- [x] Repository evidence gathered; PRD consolidated.
- [x] User approved “执行计划”; task activated for implementation.
- Inline mode: main session implements/checks directly; no implement/check sub-agents or JSONL dispatch gate.

## Ordered work

1. Read targeted frontend guidelines, shared reuse/cross-layer guides and FluxPost boundaries via `trellis-before-dev` before code edits.
2. Add client-safe `src/lib/canvas/reference-match-contract.ts`: config validation, brief/selection decoders, bounds, checkpoint fingerprints and reports. Verify behavior with plain fixtures.
3. Add server-only `src/lib/canvas/reference-match.ts`: scope validation, brief, bounded authorized retrieval/ranking, previews, visual selection, selected-ID revalidation and checkpoints. Reuse library/OpenAI/thumbnail helpers; inject dependencies for isolated verification.
4. Extend `src/lib/canvas/types.ts`, `registry.ts`, `executors.ts`, `iteration.ts` for node/fields/metadata and executor dispatch. Keep ordinary image artifacts and existing per-image iteration.
5. Extend `src/lib/canvas/runs.ts` only for checkpoint recovery and mandatory matched-reference dependency behavior. Verify intermediate/optional consumers, isolated/history modes, cancellation and independent branches.
6. Add a focused scope-only picker/component integrated into `src/app/canvas/page.tsx`, with existing styling, navigation, persistence and ordinary batch bindings. No manual image selection.
7. Add deterministic contract/service/execution checks under `.trellis/verification/`, register in `check.mjs`, and add isolated browser coverage. No real provider/user-data mutations.
8. Run affected regressions/full baseline, inspect diff, update lightweight state/evidence. Real provider quality remains separate acceptance.

## Acceptance mapping

- Contract: AC1, AC4, AC8; zero/multiple images, text-only, scope exclusivity, descendants=false, quantity and bad JSON/IDs.
- Service with fake providers: AC2–AC5, AC9; select second candidate, reject sole unsuitable candidate, automotive/non-automotive/target override, bounded aliases/truncation, preview-original separation, permissions/stages.
- Isolated SQLite/runtime: AC5–AC9; private/team scope, real metadata persistence, resume/input invalidation/deleted or changed assets, zero generation calls on failed optional references (including intermediate consumers), independent branches and iteration order.
- Browser: AC1, AC4, AC7, AC8; palette, scope paths/restore/loading/errors, report, save/reload/export/clipboard, inner-node configuration and batch text/quantity binding. Desktop/mobile in three themes; LAN-compatible APIs.
- Full baseline/regressions: AC10. Fake model choices do not establish live matching quality.

## Existing commands

Full baseline:

```powershell
$env:TRELLIS_SMOKE_PORT = "45678"
powershell -ExecutionPolicy Bypass -File .trellis/verification/check.ps1
```

Relevant existing checks:

```powershell
node .trellis/verification/unified_library_runtime_check.mjs
node .trellis/verification/library_order_check.mjs
node .trellis/verification/canvas_iteration_contract_check.mjs
node .trellis/verification/canvas_iteration_runtime_check.mjs
node .trellis/verification/canvas_iteration_runs_check.mjs
node .trellis/verification/canvas_scheduler_check.mjs
```

Confirm command paths before execution. Record new check/browser filenames once implemented; never claim unimplemented checks ran. Browser verification uses a worker-disabled isolated server and rejects port 3001.

## Risks and rollback points

- `runs.ts`: no global optional-dependency change. Prove active matched-reference blocking with real executor/provider-call-count tests.
- Vision cap eight: no implicit image dropping or bypassing concurrency. Thumbnail detail limitations must permit abstention.
- SQL: preserve actor/organizer scope on every query. Do not compensate for incomplete labels with full-library downloads.
- Checkpoints: test actual attempt persistence/recovery, not only decoders; current new attempts do not preserve arbitrary metadata.
- Graphs: preserve old workflows; new type must serialize and work inside iteration. No data migration, automatic tagging, port-3001 activation, push or production deployment during planning.

## Initial verification

Planning baseline stopped before application checks: existing startup context was 46,294 bytes against a 46,080-byte gate. Compact the lightweight status without losing facts, then rerun without changing gate limits. Record final evidence in task `verification.md`.

## Execution result

- Implementation steps 1–8 complete; full-scope review and baseline passed.
- New matcher browser: 6 cases (3 themes × 1440/390); existing inspector regression: 9 cases (3 themes × 1440/1000/390).
- Extra review fixes: current effective worker role for library authorization; failed iteration-boundary reference propagation; full expanded report readability. All have executable checks.
- Batch instruction/quantity and inner-node parameter application are verified through the real scheduler contract; browser checks verify the corresponding normal/inner controls, persistence and export.
- User approved commit/LAN activation; implementation committed as `55c8133`, clean-tree LAN launcher and identity/HTTP checks passed. Archive/journal and final HEAD alignment follow; live provider acceptance remains pending.
