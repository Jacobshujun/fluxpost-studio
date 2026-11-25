# Tuzi asynchronous image generation

## Goal

Add the Tuzi asynchronous image provider to Advanced Configuration, Canvas, and other callers of the shared Images API.

## Requirements

- Create Tuzi tasks and retrieve results using the provider's documented task endpoints.
- Preserve reference ordering. Use the documented file transport until Tuzi async URL input is verified.
- Persist the accepted task ID before yielding so status and downloads can resume safely.

## Acceptance Criteria

- [ ] Live provider acceptance for the previously approved G9L reference.
- [x] Offline checks cover submission, reference order, status lookup, interruptions, and profile isolation.
- [x] The full project baseline passes.

## Verification

The 2026-11-24 baseline passed, including provider payloads, GET-only recovery, lint, TypeScript, production build and smoke checks. The active LAN release is identified by `/api/version` on port 3001.

The user-selected G9L OSS URL returned HTTP 200 to HEAD. Tuzi rejected JSON `images: [{ image_url: "…" }]` with HTTP 400. JSON `images: ["…"]` returned HTTP 200 and a valid task ID in about 2 seconds using `gpt-image-2.6-sunburst`, 1536×2048, and the original showroom prompt. Polling the ID returned `failed` with `upstream_result_unknown` and upstream HTTP 503. A second GET confirmed the same terminal status without a result URL. Live OSS image delivery remains pending.

## Batch sample acceptance — 2026-11-25

The user approved extracting all ten image samples from schedule
`canvas-schedule-1795576928604-148b8852`, named
`改色-套图 批量任务 副本 20261125-112208`. Use its frozen preview to
exercise two cover requests and eight child requests through the configured
Tuzi backup route. Preserve upstream prompt construction, reference order,
image processing, and shared versus cover vision behavior. Record each
receipt before querying and save results for visual review. Keep submission
ambiguity explicit and resume accepted jobs by ID. The initial live submission
budget is ten image requests. Store private inputs and generated outputs under
ignored runtime data and keep reusable, sanitized evidence in this task.

After the initial ten HTTP 400 rejections, the user approved up to ten new
submissions with a first-image success gate. The corrected first cover request
was accepted and its status queries confirmed terminal upstream HTTP 503. The
remaining nine samples await follow-up direction. Evidence is recorded in
`verification-2026-11-25.md`.
