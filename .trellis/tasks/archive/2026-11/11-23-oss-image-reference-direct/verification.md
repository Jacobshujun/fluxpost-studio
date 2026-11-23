# Verification

- LingSuan's `gpt-image-2` direct URL edit returned HTTP 200 in 29.9 seconds in the preceding provider test. That test sent `images[].image_url` to `/v1/images/edits`.
- The OSS reference, Qwen, and Wonder runtime checks verify URL forwarding without local source retrieval. GPT checks exercise mixed reference order, multipart route failover, tracked submissions, and accepted ToAPIs task resume.
- On 2026-11-23, `powershell -ExecutionPolicy Bypass -File .trellis/verification/check.ps1` passed with `TRELLIS_SMOKE_PORT=45678`. Lint reported 0 errors and 15 warnings. TypeScript, build, isolated HTTP smoke, and SQLite checks passed.
- Live acceptance of the default LingSuan model, mixed input payloads on LingSuan, ToAPIs, Qwen, and Wonder remains pending. Port 3001 runs commit `6c58266` pending a committed local candidate.
