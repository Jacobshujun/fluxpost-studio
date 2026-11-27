# Batch image selection flicker

## Request
Investigate flicker when selecting an image while configuring a local batch schedule.

## Acceptance
- Identify the triggering state transition with an isolated browser fixture.
- Selecting or deselecting an image does not dim the picker or change its height while ordering is pending.
- Preserve selected IDs, configured sorting, stale-response protection and visible failures.
- Verify both original V1/V2 scheduling and the batch creation wizard without real runtime writes or external calls.
- Run the existing deterministic baseline and relevant browser checks.

## Scope
Shared schedule image picker feedback and a focused browser regression. No scheduler execution, provider calls, or data changes.
