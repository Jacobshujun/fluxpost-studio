# Remaining batch picker flicker

## Request
The user still sees a slight flash on image selection after the first LAN fix.

## Acceptance
- Reproduce the remaining change across the whole picker, including color filters, native controls, focus and status text.
- Image selection pending/success must not temporarily dim unrelated controls or replace the count with transient text.
- Preserve sorting, stale-response cancellation, error feedback and protection against repeated mutations.
- Verify original V1/V2 and wizard on desktop/mobile in three themes.
- Pass baseline, commit and update the already-authorized LAN candidate.

## Scope
Shared picker interaction feedback and meaningful browser regression. No provider calls or real task edits.
