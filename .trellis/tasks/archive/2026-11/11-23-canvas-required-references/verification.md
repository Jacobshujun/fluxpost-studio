# Missing connected image references

Date: 2026-11-23

## Cause and change

Canvas collected available upstream outputs and treated image-model reference ports as optional, even when explicitly connected. A failed image processor could therefore remove a selected vehicle or paint reference while generation continued with fewer references, including none.

The runtime now blocks image models and image-iteration regions when a connected image input is missing, empty, non-image or contains blank URLs. It names the source/input and includes available upstream errors. Intermediate image utilities and selected Switch Any paths are checked; inactive branches, frozen region outputs and existing iteration partial-delivery boundaries retain their semantics. Configured direct references do not excuse a missing connected reference.

Retry regression also reproduced premature descendant execution: an upstream previous terminal attempt satisfied readiness while its replacement was still pending. Dependencies now wait for the pending replacement before descendants execute.

## Evidence

- Added dispatcher fixture first; it failed because missing vehicle references still completed generation.
- `node .trellis/verification/canvas_reference_match_check.mjs`: passes. Missing one/both references, empty/blank items, legacy multi-edge ports, intermediate partial merges, selected/unselected dynamic Switch paths, disabled inputs, configured URLs, pure text generation, GPT/Wonder/Qwen/each/iteration, batch context, scoped retry retention and iteration child cases. Missing-reference fixtures assert no provider calls; recovered batch executes one generation after its reference succeeds.
- `node .trellis/verification/canvas_workflows_check.mjs`: passes.
- `npx.cmd --no-install tsc --noEmit`: passes.
- Full documented PowerShell baseline with `TRELLIS_SMOKE_PORT=45678`: passes, including lint (0 errors, 15 existing warnings), TypeScript, Next production build, built config checks, isolated HTTP smoke and SQLite checks. Local ignored log: `.tmp-canvas-required-references-baseline.log`.
- `git diff --check`: passes.

## Activation boundary

No live generation, runtime repair, workflow mutation or listener restart was performed. Port 3001 continues serving `8e31cf7c69469aa8af445d7ce34af1aaa57e2552`. Source repair requires a separately authorized commit and normal clean-HEAD activation to affect the running application. Existing completed outputs and already-submitted provider work are not retrospectively corrected. Download throughput and result recovery remain separate work.

The user subsequently authorized committing this repair and activating it with `npm run local:lan`. Activation must use the clean committed primary worktree; confirm the full SHA through `/api/version` and the ignored `.fluxpost-local-candidate.json` receipt. The earlier boundary above describes pre-activation verification.
