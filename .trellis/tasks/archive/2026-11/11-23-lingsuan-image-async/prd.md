# LingSuan asynchronous image generation

## Goal

Enable LingSuan asynchronous generation for Canvas batches, including reference edits and recovery without duplicate submissions.

## Requirements

- Make the protocol selectable without changing existing provider settings, jobs, or deployments.
- Support text-only requests and ordered references. Save the task ID before returning control to the worker.
- Download completed images to existing runtime storage before the provider result expires.

## Acceptance Criteria

- [x] An offline reference-edit scenario makes one POST; fresh workers query the original ID and deliver the result.
- [x] Temporary errors, expiration, malformed receipts, and terminal failures never trigger a replacement POST.
- [x] Existing profiles retain behavior and the offline baseline passes.
- [x] No old-batch replay, paid batch acceptance, deployment, or automatic activation.

## Notes

- Evidence: `research/provider.md` and `verification.md`. Production throughput and upstream deduplication are unverified.
