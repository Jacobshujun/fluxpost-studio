# Verification — 2026-11-18

## Automated evidence
- Focused `node .trellis/verification/canvas_schedule_activation_check.mjs` passed: pure overlays, optional references, source/edge isolation, stable IDs/order, injected per-child images, list/group exclusions, Cartesian/zip, scalar inheritance, required input blocking, inner graphs, text-only consent and response redaction.
- Extended `node .trellis/verification/canvas_scheduler_check.mjs` passed real scheduler service flows using isolated stores: revisioned save/preflight/frozen launch/copy; disabled source not queried; excluded missing asset retained in original filter; old preview rejected; unused connection exits combination dimensions; text-only opt-in required.
- Full project baseline via `$env:TRELLIS_SMOKE_PORT='45678'; powershell -ExecutionPolicy Bypass -File .trellis/verification/check.ps1` passed. Includes lint (0 errors / 15 existing warnings), TypeScript, production build (20 existing dynamic file-tracing warnings), protected HTTP smoke and isolated SQLite. Local raw log: ignored `test-artifacts/batch-activation/baseline.log`.
- `python .trellis/verification/canvas_schedule_activation_browser_check.py` passed 6 flows at 1440/390, professional/editorial/creator (dark alias): wizard parameter/image controls, scalar inheritance, task Canvas/port state, revisioned save/reload, visible conflicts, historical read-only/copy, original Canvas center autosave and return to task view. Original node configs and edges unchanged; task view never sends workflow writes. Ignored screenshots under `test-artifacts/batch-activation/`.
- `python .trellis/verification/batch_create_browser_check.py` passed 6 existing flows plus eleven source types, workbook/inner/shared/range rename/save/reload roundtrip.
- Screenshot inspection found and corrected task-node/control contrast in the creator theme. The activation browser check asserts actual node foreground/background contrast >= 4.5 in every theme and viewport.

## Isolation and limits
Browser server: worker-disabled `http://127.0.0.1:45679`, all APIs/media intercepted; port 3001 untouched. No paid provider, Feishu writes, production deployment, or operator data editing. Real model and authenticated operator usability acceptance remain pending; implementation is ready for review, not operator-accepted. Local candidate activation is separate.

## Review
Both UI entrypoints and Canvas consume shared activation rules. Configuration remains persisted while execution graph changes; snapshots and dormant workbook paths are redacted. Existing source-based checks were adjusted for the added isolated helper module and filtered pool variable; behavioral checks additionally prove the intended effects.
