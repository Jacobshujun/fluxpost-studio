# Make OSS image reference forwarding opt-in

## Goal

Let workspace admins choose OSS reference forwarding from the existing image-model settings. The default prepares reference images locally.

## Requirements

- Apply the setting to GPT image routes, Qwen reference payloads and Wonder reference preparation.
- Keep the FFmpeg image-processing path and already accepted provider tasks working with either setting.
- Save changes through Advanced Configuration so new requests use the saved value immediately and after restart.

## Acceptance Criteria

- [x] A fresh configuration displays the switch as off and downloads managed OSS references before model submission.
- [x] Enabling the switch forwards eligible URLs in order. Disabling restores file preparation.
- [x] Existing provider and configuration tests plus the offline baseline pass on 2026-11-24.
