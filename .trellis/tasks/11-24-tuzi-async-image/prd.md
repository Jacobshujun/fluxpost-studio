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

## Notes

- Keep `prd.md` focused on requirements, constraints, and acceptance criteria.
- Lightweight tasks can remain PRD-only.
- For complex tasks, add `design.md` for technical design and `implement.md` for execution planning before `task.py start`.
