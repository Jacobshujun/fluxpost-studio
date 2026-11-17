# Verification — 2026-11-17

## Scope and status

- Implementation, verification, commit and authorized LAN activation complete; task ready to archive. Live model quality remains a separate acceptance item.
- Source HEAD: `599f97c5987eb02b2d55ce91161f059dc13e8cbc`.
- Source, deterministic checks, browser coverage and Trellis contracts were changed for the reusable matching node. No feature has been marked done; live provider quality remains unverified.

## Baseline

Command:

```powershell
$env:TRELLIS_SMOKE_PORT = "45678"
powershell -ExecutionPolicy Bypass -File .trellis/verification/check.ps1
```

- Initial run failed at the pre-existing startup budget: 46,294 bytes / 46,080 bytes; application checks had not started.
- Compacted existing status sentences without removing their facts/evidence references, while adding this planning entry. No gate limits were changed.
- Final implementation run: PASS, exit 0; startup 44.43 / 45 KB, typical code context 69.54 / 70 KB; latest-marker checks passed. Later state/evidence-only updates are checked separately for budgets and JSON validity.
- Existing deterministic domain, library, Canvas, iteration, scheduler and persistence checks passed.
- ESLint: 0 errors, 15 warnings. TypeScript `noEmit`: PASS.
- Next production build: PASS, with 20 Turbopack warnings in unchanged application code.
- Built config synchronization, isolated worker-disabled HTTP smoke on 45678, and SQLite store checks: PASS.
- Port 3001 was not replaced; no live model, external publishing or user-library changes were requested/performed.

## Planning review

- Read the three planning files end-to-end; removed the generated TBD template and consolidated requirements into R1–R5 with AC1–AC10.
- Confirmed all six listed existing focused-check paths exist.
- `git diff --check`: PASS.
- Planning gate was subsequently approved by user instruction “执行计划”; the new checks below now exist and pass. Real provider acceptance was not performed.

## Implemented verification

```powershell
node .trellis/verification/canvas_reference_match_check.mjs
python .trellis/verification/canvas_reference_match_browser_check.py
python .trellis/verification/canvas_inspector_browser_check.py
```

- New deterministic check: PASS. Runs strict config/JSON and real graph/clipboard/export/iteration/batch-parameter contracts, service execution and real isolated SQLite scope/persistence fixtures.
- Genuine second-candidate selection, 7-candidate visual cap, 1–3 references, aliases/row budget, original-vs-preview output, text-only non-automotive scenes: PASS.
- Private/team/descendant/smart-folder access, effective current admin role from worker identity, disabled/missing owners, moved/modified candidate rejection: PASS.
- Actual dispatcher: zero generation calls after failed direct/intermediate/outer-iteration references, independent branches, selected/unselected Switch Any values and explicit frozen outputs: PASS.
- Same-run brief/shortlist/selection checkpoints persist/recover; changed input invalidates checkpoints; cancellation and media/model response failures remain explicit: PASS.
- New matcher browser: 6 cases, professional/editorial/creator at 1440/390, using intercepted API/media on worker-disabled loopback 45678. Scope restoration/descendant false, text editing, quantity, smart-folder switch, navigation errors/retry/empty scopes, inner/outer isolation, save/reload, export and complete expanded reason: PASS.
- Existing inspector browser regression: 9 cases, the same themes at 1440/1000/390: PASS.
- Screenshots: ignored `test-artifacts/canvas-reference-match/`; desktop and mobile visually inspected. Expanded matching report no longer inherits the generic four-line clamp.
- Existing workflow, iteration dispatcher, Switch Any, layer composition, scheduler and copy-library checks passed directly and in the final baseline. Registry-copy fixtures now include the new contract; extracted runtime fixture includes `matchedReferenceBlocker`; copy-library forbids accidental matcher calls explicitly.
- Final baseline log: ignored `test-artifacts/canvas-reference-match/baseline.log`; all checks, lint (0 errors/15 warnings), TypeScript, build (20 warnings), built-config check, HTTP smoke and SQLite check passed.
- Final browser server was stopped after verifying its exact Next command and test port. Port 3001 was not replaced.

## Next action

Archive/record the completed task and align LAN to the final clean committed HEAD. Live model quality remains pending; no existing user workflow was automatically edited.

## Commit and LAN activation

- User authorized “提交，然后同步更新到lan”. Implementation commit: `55c8133dd638f3cd348795f1efa04ef431f0634e` (`feat(canvas): add reusable AI reference matching node`), exact 36-file reviewed scope, clean tree after commit.
- Focused reference-matching check passed again before commit. No source-code change after the recorded full baseline/browser pass.
- `npm run local:lan`: PASS, built clean committed HEAD in the inactive primary-worktree slot, activated normal workers and passed launcher HTTP smoke. No clean-tree bypass or separate worktree.
- LAN `/api/version` matched full implementation SHA, `mode=candidate`, `versioned=true`; listener `0.0.0.0:3001`; LAN `/canvas` and `/api/config` returned HTTP 200.
- Local ignored evidence: `test-artifacts/canvas-reference-match/lan-activation.log` and `.fluxpost-local-candidate.json`. After archive/journal commits, repeat the launcher to align the current runtime with final HEAD; verify exact SHA again.
- No GitHub push, remote production deployment, user-workflow edits or paid model calls performed.
