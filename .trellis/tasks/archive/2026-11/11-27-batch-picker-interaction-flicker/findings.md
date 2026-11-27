# Remaining batch selection flash

## Cause and first-fix gap

The first fix removed the conditional status paragraph (24px height jump) and
overrode opacity for thumbnail/preview buttons only. It still applied native
`disabled` to the entire fieldset. Chromium measurements with a held ordering
response show color swatches changing to opacity 0.5 and toolbar/load-more buttons
to 0.58. The count is also replaced by a transient sorting message. Native
disabled states affect focus and hover in addition to opacity.

The prior regression measured only two image buttons, picker height and list
scroll; it missed sibling controls and text. Root-cause categories: D (test
coverage gap) and E (assuming the thumbnail represented the whole picker).
Fixing the conditional paragraph and thumbnail opacity was incomplete in scope.

## Change

Keep the existing count and all native control appearance/focus stable during
ordering. Use fieldset `aria-disabled` / `aria-busy` plus capture-phase guards for
pointer/click, keyboard, input/change, paste/cut/drop. Tab and Escape remain
available. The server ordering call, cancellation/identity checks and visible
errors stay intact; no optimistic commit or retry is introduced. Remove the
first fix's now-unnecessary image opacity overrides.

## Regression scope

Measure every button/input/select's color, background, border and opacity, plus
focus and count, before/during a held ordering response. Preserve the existing
height/scroll/DOM/request assertions. Attempt repeated click/Enter/Space,
clear-selection and text insertion during the hold; require no duplicate request
or draft change. Verify failure releases the lock and preserves the old selection.
Run in V1, V2 and wizard for three themes at 1440/390, with API/media interception.

## Verification

- Pre-fix expanded browser regression failed on whole-picker appearance.
- Full baseline passed: deterministic contracts, lint (0 errors, 15 existing
  warnings), TypeScript, build, HTTP smoke, SQLite. Context-size checks initially
  found the preceding status addition exceeded existing limits; shortened that
  task-specific entry without weakening the guard.
- `library_order_browser_check.py`: all six theme/viewport combinations passed,
  covering V1/V2/wizard whole-control appearance/focus/count, repeated actions,
  input guards, error recovery, sorting, save/reload and stale-response behavior.
- `batch_create_browser_check.py`: six theme/viewport flows and eleven-input
  save/reload roundtrip passed.
- Logs remain ignored under `test-artifacts/batch-picker-*.log`.

## Prevention and scope

Preserve the measured whole-control contract in `unified_library.md` and the
existing shared browser suite. The same picker serves V1, V2 and the wizard;
test all three. The Canvas node picker has a separate interaction flow and was
not changed. No spec template mirror exists for this app; `.trellis/` remains
the only active collaboration context.
