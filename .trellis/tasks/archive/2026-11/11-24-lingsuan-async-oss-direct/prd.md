# Pass OSS image references to LingSuan async

## Goal

Use direct OSS reference URLs for new image generation requests in the local application wherever the configured provider supports them.

## Requirements

- Use the existing reference order and provider contracts. Enable direct references on the installed LingSuan async route.
- Preserve explicit FFmpeg image processing and deliver its output to the model as an OSS URL when stored there.
- Preserve file handling for non-OSS inputs, text-only generation, and GET-only recovery for accepted tasks.

## Acceptance Criteria

- [x] LingSuan builds ordered OSS URL and mixed reference payloads without a local download of managed OSS objects.
- [x] Existing provider and FFmpeg regressions and the complete offline baseline pass.

## Notes

- The focused provider and FFmpeg checks and the full baseline passed on 2026-11-24. The local activation receipt and `/api/version` identify the running candidate.
