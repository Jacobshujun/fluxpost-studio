# Commit plan - approved

Proposed commit: `feat(canvas): add reusable AI reference matching node`

One coherent commit includes the node/service/UI, mandatory reference dependency handling, isolated verification and Trellis evidence. All paths below were created or edited for this task. No unrecognized dirty paths, runtime data, media, secrets or test screenshots/logs are included.

## Exact file list

- `.trellis/spec/fluxpost/archive/status-2026-11-17-before-reference-match.md`
- `.trellis/spec/fluxpost/canvas_reference_match.md`
- `.trellis/spec/fluxpost/feature_list.json`
- `.trellis/spec/fluxpost/index.md`
- `.trellis/spec/fluxpost/status.md`
- `.trellis/spec/fluxpost/verification.md`
- `.trellis/tasks/11-17-canvas-ai-reference-match/check.jsonl`
- `.trellis/tasks/11-17-canvas-ai-reference-match/commit-plan.md`
- `.trellis/tasks/11-17-canvas-ai-reference-match/design.md`
- `.trellis/tasks/11-17-canvas-ai-reference-match/implement.jsonl`
- `.trellis/tasks/11-17-canvas-ai-reference-match/implement.md`
- `.trellis/tasks/11-17-canvas-ai-reference-match/prd.md`
- `.trellis/tasks/11-17-canvas-ai-reference-match/task.json`
- `.trellis/tasks/11-17-canvas-ai-reference-match/verification.md`
- `.trellis/verification/canvas_content_collection_check.mjs`
- `.trellis/verification/canvas_image_process_check.mjs`
- `.trellis/verification/canvas_iteration_contract_check.mjs`
- `.trellis/verification/canvas_layer_compose_check.mjs`
- `.trellis/verification/canvas_reference_match_browser_check.py`
- `.trellis/verification/canvas_reference_match_check.mjs`
- `.trellis/verification/canvas_reference_match_runtime_check.ts`
- `.trellis/verification/canvas_scheduler_check.mjs`
- `.trellis/verification/canvas_workflows_check.mjs`
- `.trellis/verification/check.mjs`
- `.trellis/verification/copy_library_check.mjs`
- `src/app/canvas/CanvasReferenceMatch.tsx`
- `src/app/canvas/page.tsx`
- `src/app/canvas/reference-match.css`
- `src/lib/canvas/executors.ts`
- `src/lib/canvas/iteration.ts`
- `src/lib/canvas/reference-match-contract.ts`
- `src/lib/canvas/reference-match.ts`
- `src/lib/canvas/registry.ts`
- `src/lib/canvas/runs.ts`
- `src/lib/canvas/types.ts`
- `src/lib/library-assets.ts`

## Gate

User approved this commit and LAN activation with “提交，然后同步更新到lan”. Commit exactly this scope; archive/journal bookkeeping follows the work commit. LAN activation uses the clean committed primary worktree through `npm run local:lan`. No GitHub push, production deployment or live paid-model call was requested.
