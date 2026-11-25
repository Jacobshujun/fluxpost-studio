# LingSuan evidence — 2026-11-23

- The provider supplied `POST /v1/images/generations/async` and `GET /v1/images/tasks/{task_id}`, with the same API key and 24-hour retention. This is not the separately disabled `/v1/images/batches` API.
- One text generation using `gpt-image-2.6-sunburst` received HTTP 202 and `id`, `task_id`, `status=processing`, `created_at`, `expires_at` and `poll_url`. An independent process queried the same ID successfully. The timestamps differed by 24 hours. Completion returned `image_url` and `result`; the downloaded PNG decoded at 1024×1024.
- One reference edit used JSON `images: [{ image_url: "data:image/png;base64,..." }]`. Acceptance took roughly 0.4 seconds. Completion was observed after roughly 43 seconds; the circle changed from blue to red while two unmentioned colored marks stayed in place.
- Both IDs had the `imgtask_` prefix. Expiration error shape, deduplication and high-concurrency performance remain unverified.

## OSS URL comparison — 2026-11-24

- `POST /v1/images/generations/async` with `gpt-image-2.6-sunburst` received the same synthetic JPEG and prompt at `1536x2048`, `quality=high`, and `n=1`. The only request difference was the value of `images[0].image_url`: a public OSS HTTPS URL or a JPEG data URL. The public object returned HTTP 200 to an independent HEAD request.
- The OSS URL request returned HTTP 202 with a task ID in 0.334 seconds. The task completed after about 38 seconds and produced a decodable 1536×2048 image. It changed the blue circle to red, replaced the source-only labels `600` and `392` with `247` and `893`, and changed the frame, layout, and lower shape colors.
- The data URL request returned HTTP 202 with a task ID in 0.462 seconds. Its 1536×2048 result was readable after about 33 seconds and preserved both source labels, the frame, the layout, and the lower shape colors while changing the circle to red.
- An earlier 1024×1024 PNG pair at `quality=medium` reached HTTP 202 for both input forms and later returned `invalid_request_error` for both. The provider gave the same generic parameter error for each. This pair did not isolate whether any particular parameter was rejected.
- The JPEG pair confirms task acceptance and image output for an OSS URL. Reference fidelity failed in that sample and provider-side fetching or interpretation remained unconfirmed. Canvas used prepared data URLs at the time of this probe. Both synthetic OSS fixtures were removed after their tasks reached a terminal status.

## Vehicle reference comparison — 2026-11-24

- A user-selected G9L JPEG was submitted to the same async endpoint using `gpt-image-2.6-sunburst`, `1536x2048`, `quality=high`, and `n=1`. The prompt was `背景换成高档的汽车展厅，其他保持不变`. Both modes used the same source bytes. The URL request passed the original OSS link; the control encoded the original JPEG as a data URL.
- Both initial requests were accepted, then ended in provider HTTP 429. The next URL attempt ended in provider HTTP 502. The next data URL attempt completed in about 59 seconds, and the third URL attempt completed in about 54 seconds. Each successful task returned one decodable 1536×2048 image.
- Both successful images kept the G9L plate, front light bar, wheel design, dark body and viewing angle while replacing the showroom. This demonstrates source-image use on the successful URL request. Repeated reliability and multi-reference fidelity remain unverified. The application configuration was unchanged.

## Edge channel — 2026-11-25

- Tested `https://edge.lingsuan.org/v1` with the key from the local candidate's backup channel. The independent probe used the first cover from frozen schedule `canvas-schedule-1795576928604-148b8852` revision 2 with its original prompt and three prepared JPEG references. Reference order was paint sample, original G9L, and handheld color-card placement. SHA-256 digests matched the prior Tuzi submission. Ordered references were embedded as data URLs in JSON.
- The request used `gpt-image-2.6-sunburst`, 1536×2048, quality `high`, and `n=1`. `POST /v1/images/generations/async` returned HTTP 202 in 1.163 seconds, with ID `imgtask_fee46cbb25fa4816b887b9cd103a2933` and status `processing`. All 22 status queries returned HTTP 200. The final query returned `completed`. Image download returned HTTP 200 and a readable 1536×2048 PNG (4,266,924 bytes), saved 121.243 seconds after submission.
- Visual review found silver-gray metallic paint, the G9L badge, light bar and similar viewing angle, a gray showroom with geometric lighting, and a handheld silver card close to the reference placement. The front wheel spoke shapes and body reflections show some changes. This validates one image and three supplied references. Other batch samples and direct OSS URL inputs on Edge are pending.
- The probe reused the application transport and LingSuan response parser independently of the scheduler. It wrote neither application configuration nor schedule records. The configured application profile still rejects Edge because its host allowlist permits only the main LingSuan domain. Local evidence is in `data/lingsuan-edge-async-debug/`.
- The full offline baseline passed, including TypeScript, build and HTTP smoke on port 45678. The local log is `data/lingsuan-edge-async-debug/baseline.log`.
