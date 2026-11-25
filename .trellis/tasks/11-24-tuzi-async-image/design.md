# Tuzi Async Design

Use an explicit `tuzi_async` image profile scoped to `https://api.tu-zi.com/v1`. Create tasks with `POST /v1/videos` and poll `GET /v1/videos/{id}`. Follow Apifox's ordered multipart `input_reference` file contract for edits and the JSON text-only example in the official documentation. Reuse Canvas's durable submission and retry handling. Store a provider-qualified Tuzi ID so resumed runs route to the same provider, and strip its namespace before the GET. Preserve the existing formats for historical task IDs.

Reference-edit multipart requests omit the Images API count field. Tuzi accepts
one output per task, and its live multipart parser rejects string `n` with HTTP
400. JSON text-only requests retain numeric `n: 1`. The ten-sample live rejection
and offline regression evidence are in `verification-2026-11-25.md`.
