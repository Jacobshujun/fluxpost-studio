# Cloud image editing reads OSS references directly

## Goal

Remove the local download and re-upload of OSS references for cloud image generation wherever the provider supports direct URL input.

## Requirements

- Keep the original OSS URL, including its query string, and preserve the order of reference images.
- Keep local image processing and local model execution available. Preserve file-based inputs and generated-result persistence.
- Keep the existing submission recovery and authorization boundaries.

## Acceptance Criteria

- [x] GPT Images API sends managed OSS URLs directly to LingSuan or OpenAI over JSON and to ToAPIs over its URL protocol.
- [x] Qwen and Wonder pass managed OSS URLs without fetching reference bytes locally.
- [x] Offline checks cover mixed input ordering, unsupported routes, tracked submissions, and accepted task resume.
- [x] Existing deterministic baseline passes.

## Notes

- Keep `prd.md` focused on requirements, constraints, and acceptance criteria.
- Lightweight tasks can remain PRD-only.
- For complex tasks, add `design.md` for technical design and `implement.md` for execution planning before `task.py start`.
