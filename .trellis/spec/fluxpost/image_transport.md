# Image Transport Contract

## 1. Scope / Trigger

- Applies to every remote HTTP request owned by `src/lib/image-generation.ts`: provider submission, reference upload/download, ToAPIs status query, and generated-result download.
- Does not apply to text models, Feishu, databases, ComfyUI, or loopback image URLs.

## 2. Signatures

- `fetchImageTransport(url, init?)`: image-only fetch using the explicit proxy dispatcher for non-loopback URLs.
- `checkImageTransportHealth(timeoutMs?)`: free proxy listener plus credential-free route-origin HEAD checks.
- `GET /api/config/image-transport-health`: admin-only `{ health }` response; returns `503` when the transport is unhealthy.

## 3. Contracts

- Windows default: `OPENAI_IMAGE_PROXY_URL=http://127.0.0.1:10808`; non-Windows has no implicit local proxy.
- Admin-only `OPENAI_IMAGE_PROXY_ENABLED` controls subsequent remote image requests without restart. When unset, it preserves legacy routing based on the resolved URL; false retains the address while selecting an explicit direct dispatcher.
- Enabled proxy requires a valid address; validate proxy edits before persisting. Direct health skips the proxy listener, returns `proxy.configured=false`, and checks provider origins directly. Transport errors describe the active mode.
- Proxy URLs must use HTTP(S), contain no credentials, and never disable TLS certificate verification.
- Do not inherit Windows system proxy settings, `HTTP_PROXY`, `HTTPS_PROXY`, or `NODE_USE_ENV_PROXY` for image traffic.
- Canvas GPT image V2+ and per-image generation store `imageRequest` before the POST. Network failures and request timeouts display `等待图片网络恢复` and retry after 30 seconds without a retry limit, matching the November 22 behavior. A retry may submit a second paid request when the original request reached the provider. Other interrupted or unclassified submissions without an accepted task ID end as `uncertain`. A 4xx rejection other than 408, 425 or 499 ends as a known failure. Persist a bounded provider request header when present.
- Synchronous Images API submissions apply the existing provider HTTP classification to actual error responses. Retryable responses have at most three provider-response attempts, with 3.5-second and 9-second queue delays. Network retries do not consume this limit. Terminal errors retain the sanitized provider message and HTTP status. Failed HTTP responses are recorded in the execution log. HTTP 408 follows the bounded provider-response policy. HTTP 499 and unreadable or invalid successful responses remain uncertain. Async submission errors retain their existing no-automatic-provider-HTTP-retry policy.
- The Canvas queue restores future retry wakeups and reconciles interrupted image attempts after their leases expire. Existing uncertain requests require an explicit confirmed retry. Older `等待图片网络恢复` attempts resume automatically.
- Canvas submissions persist a local UUID before sending and pass it as `X-Client-Request-Id`. Every response header checkpoint retains HTTP status and a bounded upstream request ID. Node attempts and per-image children keep the latest 20 submission summaries, including phase and allow-listed network codes, through success and restart. These records follow Canvas run retention independently of the 300-entry activity log. Diagnostics retain provider host and a known submission path. Raw error bodies, prompts, image bytes, credentials and query strings are excluded. A local UUID supports provider correlation when their logs capture that header; it does not prove acceptance or provide provider-side deduplication.
- A persisted ToAPIs task id is resumed with status GET requests only; never submit a replacement POST automatically.
- Opt-in `lingsuan_async` uses the configured route's HTTPS base URL and custom path prefix, including `https://edge.lingsuan.org/v1`. The selected protocol determines the request format. Base URLs exclude embedded credentials, query strings and fragments. Submit JSON once to `images/generations/async`. `images[].image_url` carries managed OSS HTTPS URLs as-is when direct forwarding is enabled and prepared data URLs otherwise, in the original order. Omit `images` for text-only requests. Save the `imgtask_` receipt/route before yielding. Resume with the same key via `GET images/tasks/{id}`; temporary read errors keep the receipt, 404/410 or explicit terminal failure stops the task. Completed images go through runtime media storage within the provider's 24-hour window. Drain pending jobs before changing credentials or profiles. No automatic provider-side deduplication is assumed.
- `tuzi_async` requires `https://api.tu-zi.com/v1`. Submit one image per `POST /v1/videos`. Text-only requests use JSON with numeric `n: 1`. Reference edits omit `n` and use multipart `input_reference` file parts in source order. Cloud references use local file preparation for this profile. Save the string ID as `tuzi:{id}`, then query `GET /v1/videos/{id}` with the original route and without the internal prefix. `queued`, `in_progress` and `processing` continue. `completed` requires an HTTPS `video_url`; deliver that image through runtime media persistence. Terminal failures stop without failover. See [Tuzi task creation](https://tuzi-api.apifox.cn/472418522e0) and [status query](https://api.tu-zi.com/docs/api/reference-relay-video-fetch).
- LingSuan async OSS URL probes on 2026-11-24 with `gpt-image-2.6-sunburst` showed that a completed task can lose source-specific markers. A later G9L JPEG URL edit preserved the vehicle after two upstream failures. Verify source fidelity visually. Repeatability and multi-reference fidelity remain unverified. See [provider evidence](../../tasks/archive/2026-11/11-23-lingsuan-image-async/research/provider.md#oss-url-comparison--2026-11-24).
- V2 `PATCH /api/canvas/schedules/{id}` with `action="repair-images"` accepts the current GET response's `imageRepair.token` as `repairToken` and requires `confirmImageResubmit=true` for ambiguous targets. Optional `childTaskId` limits the repair to one eligible child. The token covers the target attempts. Schedule revision and the durable run/queue transition prevent concurrent duplicate repairs. Eligible uncertain aggregate images expose a per-group confirmed retry using `retry-main` and `imageAttemptId`. Both paths retain successful child images and the existing draft. Unsupported graphs continue to use their existing scoped recovery controls.
- Canvas image models and iteration regions require every active connected image-input edge to provide a nonempty image artifact with usable URLs before execution or reuse. Skip edges from explicitly disabled source nodes, including retained edges in frozen batch graphs and within active intermediate utilities. Missing active references block generation even if other references/configured URLs exist. Check intermediate image utilities and the selected Switch Any branch. Preserve required ports, explicit frozen outputs, region partial-delivery policies and unconnected text-only generation. Retrying an upstream node must finish its current attempt before descendants execute. A previous terminal attempt cannot satisfy that dependency. Offline coverage: `canvas_reference_match_check.mjs`.
- The admin-only image-model setting `IMAGE_OSS_REFERENCE_DIRECT_ENABLED` defaults to `false` and reloads on save. Disabled references use each provider's local preparation path. Wonder validates the locally read bytes before registering the original public URL through `ImportMedia`, which requires a URL. Accepted tasks continue querying their stored IDs after setting changes.
- When enabled, references under the configured HTTPS OSS public origin and object prefix pass through without downloading or resizing. The original URL and query are preserved. LingSuan (`lingsuan.org`) and OpenAI (`api.openai.com`) with `openai_json` send ordered `images[].image_url` entries to `/images/edits`. Mixed edits send the prepared file entries as data URLs. ToAPIs submits OSS URLs in its existing reference field and uploads prepared files only. Qwen uses the existing `image` field and Wonder uses `ImportMedia.InputURL`. Other GPT routes use their existing file transport, including when selected as backup.
- Explicit FFmpeg and Klein nodes consume local bytes. With direct references enabled, a processed reference saved to managed OSS enters the next cloud generation as that processed object's URL. Generated results still follow runtime media persistence.

## 4. Validation & Error Matrix

- 2026-11-24 Tuzi live probe on `https://api.tu-zi.com/v1/images/edits`, `gpt-image-2.6-sunburst`, 1536×2048, high quality: JSON `images[].image_url` worked with a managed OSS URL and with the same JPEG as a data URL. Both outputs preserved the G9L. The multipart `image[]` request returned HTTP 400 with a missing-model error despite the multipart `model` field. This validates the provider's JSON endpoint and payloads. The `lingsuan_async` profile remains scoped to LingSuan.
- 2026-11-24 Tuzi async OSS probe on `POST /v1/videos`: an object in the JSON `images` array returned HTTP 400. An array containing the OSS URL as a string returned a queued task ID. The task ended with `upstream_result_unknown` and upstream HTTP 503. End-to-end OSS delivery remains pending.
- 2026-11-25 Tuzi multipart samples initially returned ten HTTP 400s because string `n` could not decode into an unsigned Go field. Omitting `n` produced HTTP 200 and a queued task for the three-reference cover. Two status GETs confirmed terminal `upstream_result_unknown` with upstream HTTP 503. Nine further samples remain pending under the approved first-image gate. Offline coverage verifies omission, JSON count and GET-only recovery.
- 2026-11-25 LingSuan Edge at `https://edge.lingsuan.org/v1` accepted one three-reference JSON data-URL edit on `images/generations/async`. Status GETs and PNG download succeeded. After removing the fixed-domain restriction, the application generator resumed the same task through the configured backup route and downloaded it with two HTTP 200 GETs. See the LingSuan task's [provider evidence](../../tasks/archive/2026-11/11-23-lingsuan-image-async/research/provider.md#edge-channel--2026-11-25).
- Proxy listener refused, DNS failure, socket errors and request deadlines -> network wait and repeated 30-second retry. An interrupted send or an unclassified error remains uncertain. Accepted task status queries can wait for transport recovery.
- HTTP provider response, invalid parameters, safety rejection, authentication rejection, or explicit terminal provider status -> existing provider policy; no network-wait conversion.
- Missing admin session -> `401`; non-admin health request -> `403`; unhealthy transport -> `503` with credential-free health state.
- Primary/backup origins equal, or either configured route is unreachable -> health `ok=false`.

## 5. Good / Base / Bad Cases

- Good: remote provider traffic crosses Xray, accepted task ids resume, and a temporary outage preserves completed upstream nodes.
- Base: `localhost`, `127.0.0.0/8`, and `::1` image URLs fetch directly; text and ComfyUI modules do not import image transport.
- Bad: global proxy environment variables route unrelated integrations, TLS validation is disabled, or an accepted task is resubmitted after a network failure.

## 6. Tests Required

- `.trellis/verification/image_transport_check.mjs`: explicit proxy usage, loopback bypass, closed-port classification, free health checks, Canvas wait/requeue, and text/ComfyUI isolation.
- Canvas recovery, scheduler and cancellation store checks exercise a stalled response, repeated retries, expired leases, atomic repair admission, and five missing outputs in a 28-image batch. The isolated batch browser check covers confirmation, aggregate cover retry and completed results.
- `.trellis/verification/toapis_image_api_check.mjs`: accepted task GET-only resume.
- `.trellis/verification/lingsuan_async_check.mjs` and `oss_image_reference_check.mjs`: single-submit receipts, ordered references, fresh-worker GET-only recovery, delivery and terminal errors.
- `.trellis/verification/oss_image_reference_check.mjs`: configured origin/prefix checks, ordered JSON edits, zero reference downloads on URL routes, LingSuan mixed and text-only payloads, per-route backup preparation and GET-only resume. Qwen and Wonder runtime checks exercise OSS references without local materialization.
- Canvas focused checks plus the complete offline baseline must pass without provider credentials or paid calls.

## 7. Wrong vs Correct

Wrong:

```typescript
await fetch(providerUrl); // depends on ambient machine proxy state
```

Correct:

```typescript
await fetchImageTransport(providerUrl, request);
```
