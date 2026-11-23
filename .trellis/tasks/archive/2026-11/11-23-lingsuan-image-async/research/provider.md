# LingSuan evidence — 2026-11-23

- The provider supplied `POST /v1/images/generations/async` and `GET /v1/images/tasks/{task_id}`, with the same API key and 24-hour retention. This is not the separately disabled `/v1/images/batches` API.
- One text generation using `gpt-image-2.6-sunburst` received HTTP 202 and `id`, `task_id`, `status=processing`, `created_at`, `expires_at` and `poll_url`. An independent process queried the same ID successfully. The timestamps differed by 24 hours. Completion returned `image_url` and `result`; the downloaded PNG decoded at 1024×1024.
- One reference edit used JSON `images: [{ image_url: "data:image/png;base64,..." }]`. Acceptance took roughly 0.4 seconds. Completion was observed after roughly 43 seconds; the circle changed from blue to red while two unmentioned colored marks stayed in place.
- Both IDs had the `imgtask_` prefix. Public reference URLs through this async endpoint, expiration error shape, deduplication and high-concurrency performance were not verified.
