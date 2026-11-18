# Proposed commit

`feat(canvas): retain batch inputs with task-local activation`

One coherent commit: activation types/helpers and scheduler, both editors/task Canvas, isolated verification and Trellis contract/evidence. No unrelated dirty files were present at session startup or discovered during review. No push included. User separately authorized LAN activation on 2026-11-18.

## Files

- `.trellis/spec/fluxpost/batch_input_activation.md`
- `.trellis/spec/fluxpost/feature_list.json`
- `.trellis/spec/fluxpost/index.md`
- `.trellis/spec/fluxpost/status.md`
- `.trellis/spec/fluxpost/verification.md`
- `.trellis/tasks/11-18-batch-input-activation/check.jsonl`
- `.trellis/tasks/11-18-batch-input-activation/commit-plan.md`
- `.trellis/tasks/11-18-batch-input-activation/design.md`
- `.trellis/tasks/11-18-batch-input-activation/implement.jsonl`
- `.trellis/tasks/11-18-batch-input-activation/implement.md`
- `.trellis/tasks/11-18-batch-input-activation/prd.md`
- `.trellis/tasks/11-18-batch-input-activation/task.json`
- `.trellis/tasks/11-18-batch-input-activation/verification.md`
- `.trellis/verification/canvas_content_collection_check.mjs`
- `.trellis/verification/canvas_image_process_check.mjs`
- `.trellis/verification/canvas_iteration_contract_check.mjs`
- `.trellis/verification/canvas_reference_match_check.mjs`
- `.trellis/verification/canvas_schedule_activation_browser_check.py`
- `.trellis/verification/canvas_schedule_activation_check.mjs`
- `.trellis/verification/canvas_scheduler_check.mjs`
- `.trellis/verification/check.mjs`
- `.trellis/verification/vehicle_library_check.mjs`
- `src/app/batch-create/DefinitionEditor.tsx`
- `src/app/batch-create/page.tsx`
- `src/app/canvas/page.tsx`
- `src/components/canvas-schedule/ActivationEditor.tsx`
- `src/components/canvas-schedule/TaskCanvas.tsx`
- `src/components/canvas-schedule/activation.css`
- `src/components/canvas-schedule/shared.tsx`
- `src/components/canvas-schedule/task-canvas.css`
- `src/lib/canvas/batch-create.ts`
- `src/lib/canvas/schedule-activation.ts`
- `src/lib/canvas/schedule-response.ts`
- `src/lib/canvas/scheduler-v2.ts`
- `src/lib/canvas/scheduler.ts`
- `src/lib/canvas/types.ts`

## Approval

Approved by the user on 2026-11-18: “提交，然后更新到lan”. Commit these files, archive this task, record the session, then activate the clean final HEAD through `npm run local:lan` and verify identity, LAN binding and HTTP access.
