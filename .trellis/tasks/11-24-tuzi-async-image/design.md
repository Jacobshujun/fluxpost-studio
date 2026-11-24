# Tuzi Async Design

Use an explicit `tuzi_async` image profile scoped to `https://api.tu-zi.com/v1`. Create tasks with `POST /v1/videos` and poll `GET /v1/videos/{id}`. Follow Apifox's ordered multipart `input_reference` file contract for edits and the JSON text-only example in the official documentation. Reuse Canvas's durable submission and retry handling. Store a provider-qualified Tuzi ID so resumed runs route to the same provider, and strip its namespace before the GET. Preserve the existing formats for historical task IDs.
