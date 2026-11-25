import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import ts from "typescript";

const require = createRequire(import.meta.url);
const load = require("tsx/cjs/api").require;
const contracts = load("../../src/lib/image-providers/contracts.ts", __filename());
const storage = load("../../src/lib/runtime-media-storage-core.ts", __filename());
const toApis = load("../../src/lib/toapis-image-api.ts", __filename());
const lingSuan = load("../../src/lib/image-providers/lingsuan-async.ts", __filename());
const tuzi = load("../../src/lib/image-providers/tuzi-async.ts", __filename());
const ossBase = "https://oss.fixture.invalid";
const first = `${ossBase}/workspace/library/first.jpg?v=fixture%2Fversion`;
const second = `${ossBase}/workspace/library/second.png?X-Oss-Signature=a%2Bb`;
const local = "/media/fixture.jpg";
const appConfig = { ossPublicBaseUrl: ossBase, ossObjectPrefix: "workspace" };
const source = readFileSync("src/lib/image-generation.ts", "utf8");
const ast = ts.createSourceFile("image-generation.ts", source, ts.ScriptTarget.Latest, true);
const names = [
  "callImagesApiInPool", "resolveImagesEndpointPath", "prepareReferenceImages", "resolveReferenceMode",
  "cleanupPreparedReferenceImages", "makeResumedTaskReferences", "requestSingleStandardImagesApiWithRetry",
  "requestSingleStandardImagesApiWithRetryForRoute", "requestSingleOpenAiJsonImageForRoute", "buildOpenAiJsonRequest",
  "requestSingleToApisImagesApiForRoute", "prepareToApisReferenceUrls", "requestAsyncImageTask", "buildJsonImageReferences", "buildTuziImageRequest",
];
const declarations = names.map((name) => {
  const declaration = ast.statements.find((statement) => ts.isFunctionDeclaration(statement) && statement.name?.text === name);
  assert.ok(declaration, name);
  return declaration.getText(ast);
}).join("\n");
const compile = (text) => ts.transpileModule(text, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
const guard = readFileSync("src/lib/image-providers/oss-reference.ts", "utf8")
  .replaceAll(/^import .*;$/gm, "").replace("export function", "function");
const isDirectOssImageReference = new Function("appConfig", "isManagedTosUrl", `${compile(guard)}\nreturn isDirectOssImageReference;`)(appConfig, storage.isManagedTosUrl);

assert.equal(isDirectOssImageReference(first), false);
appConfig.imageOssReferenceDirectEnabled = true;
assert.equal(isDirectOssImageReference(first), true);
assert.equal(isDirectOssImageReference(second), true);
for (const url of ["/media/input.png", "http://oss.fixture.invalid/workspace/input.png", `${ossBase}/other/input.png`,
  `${ossBase}/workspace-other/input.png`, `https://oss.fixture.invalid.example/workspace/input.png`,
  `https://user@oss.fixture.invalid/workspace/input.png`, `${first}#fragment`]) {
  assert.equal(isDirectOssImageReference(url), false, url);
}
for (const origin of ["https://lingsuan.org/v1", "https://api.openai.com/v1"]) {
  assert.equal(contracts.supportsDirectOssReferences({ baseUrl: origin, profile: "openai_json" }), true);
  assert.equal(contracts.supportsDirectOssReferences({ baseUrl: origin, profile: "openai_sse" }), false);
}
assert.equal(contracts.supportsDirectOssReferences({ baseUrl: "https://lingsuan.org.fixture.invalid/v1", profile: "openai_json" }), false);
assert.equal(contracts.supportsDirectOssReferences({ baseUrl: "https://lingsuan.org/v1", profile: "lingsuan_async" }), true);
assert.equal(contracts.supportsDirectOssReferences({ baseUrl: "https://lingsuan.org/v2", profile: "lingsuan_async" }), true);
assert.equal(contracts.supportsDirectOssReferences({ baseUrl: "https://edge.lingsuan.org/v1", profile: "lingsuan_async" }), true);

const primary = { profile: "openai_json", baseUrl: "https://lingsuan.org/v1", model: "gpt-image-2" };
const backup = { profile: "openai_json", baseUrl: "https://backup.fixture.invalid/v1", model: "fixture" };
const toApisRoute = { profile: "toapis_async", baseUrl: "https://api.toapis.com/v1", model: "fixture", toApisRequestFormat: "ratio" };
const options = { size: "auto", quality: "medium", strictReferencePreparation: true };
const result = { data: [{ url: "https://result.fixture.invalid/image.png" }] };
const rawLocal = Buffer.from("fixture local image");

for (const tracked of [false, true]) {
  const test = harness(primary);
  await test.run([first, second], tracked ? { submission: {} } : undefined);
  assert.equal(test.downloads.length, 0);
  assert.equal(test.reads.length, 0);
  assert.equal(test.requests.length, 1);
  const [{ url, request, tracked: actualTracked }] = test.requests;
  assert.equal(actualTracked, tracked);
  assert.equal(url, `${primary.baseUrl}/images/edits`);
  assert.deepEqual(JSON.parse(request.body), {
    model: primary.model, prompt: "fixture", n: 1, size: "auto", quality: "medium",
    images: [{ image_url: first }, { image_url: second }],
  });
  assert.equal(request.headers["Content-Type"], "application/json");
  assert.equal(test.logs[0].details.directReferenceUrlCount, 2);
  assert.ok(!JSON.stringify(test.logs).includes(second));
}

const mixed = harness(primary);
await mixed.run([first, local, second], { submission: {} });
assert.deepEqual(mixed.downloads, []);
assert.deepEqual(JSON.parse(mixed.requests[0].request.body).images, [
  { image_url: first }, { image_url: `data:image/jpeg;base64,${rawLocal.toString("base64")}` }, { image_url: second },
]);
assert.deepEqual(mixed.cleaned, ["normalized-fixture.jpg"]);

const localOnly = harness(primary);
await localOnly.run([local]);
assert.equal(localOnly.requests[0].request.body.getAll("image[]").length, 1);
const textOnly = harness(primary);
await textOnly.run([]);
assert.equal(textOnly.requests[0].url, `${primary.baseUrl}/images/generations`);
assert.equal("images" in JSON.parse(textOnly.requests[0].request.body), false);

const fallback = harness(primary, backup);
await fallback.run([first]);
assert.deepEqual(fallback.downloads, [first], "Only the multipart backup needs the bytes");
assert.equal(fallback.requests.length, 2);
assert.deepEqual(JSON.parse(fallback.requests[0].request.body).images, [{ image_url: first }]);
assert.equal(fallback.requests[1].url, `${backup.baseUrl}/images/edits`);
assert.equal(fallback.requests[1].request.body.getAll("image[]").length, 1);
assert.deepEqual(fallback.cleaned, ["downloaded-fixture.jpg"]);

const toApisTest = harness(toApisRoute);
await toApisTest.run([first, local, second], { submission: {} }, { ratio: "1:1", resolution: "1k" });
assert.deepEqual(toApisTest.downloads, []);
assert.deepEqual(toApisTest.uploads, ["normalized-fixture.jpg"]);
assert.deepEqual(JSON.parse(toApisTest.requests[0].request.body).reference_images, [first, "https://uploaded.fixture.invalid/fixture.jpg", second]);
const resume = harness(toApisRoute);
await resume.run([first, local], { resumeTaskId: "accepted", resumeTaskRoute: "primary" }, { ratio: "1:1", resolution: "1k" });
assert.deepEqual(resume.polls, ["accepted"]);
assert.deepEqual([resume.requests.length, resume.downloads.length, resume.uploads.length, resume.reads.length], [0, 0, 0, 0]);

const lingSuanRoute = { ...primary, profile: "lingsuan_async" };
const lingSuanTaskId = "imgtask_fixture";
appConfig.imageOssReferenceDirectEnabled = false;
const localToApis = harness(toApisRoute);
await localToApis.run([first], { submission: {} }, { ratio: "1:1", resolution: "1k" });
assert.deepEqual(localToApis.downloads, [first]);
assert.deepEqual(localToApis.uploads, ["downloaded-fixture.jpg"]);
const localAsync = harness(lingSuanRoute);
await assert.rejects(localAsync.run([first], { submission: {}, returnPendingOnTimeout: true }), (error) => error.state?.taskId === lingSuanTaskId);
assert.deepEqual(localAsync.downloads, [first]);
assert.deepEqual(JSON.parse(localAsync.requests[0].request.body).images, [{ image_url: `data:image/jpeg;base64,${rawLocal.toString("base64")}` }]);
appConfig.imageOssReferenceDirectEnabled = true;
const accepted = harness(lingSuanRoute);
let receipt;
await assert.rejects(accepted.run([first, local, second], {
  submission: {}, returnPendingOnTimeout: true, onTaskUpdate: async (state) => { receipt = state; },
}), (error) => error.state?.taskId === lingSuanTaskId && error.state.status === "processing");
assert.deepEqual(receipt, { taskId: lingSuanTaskId, route: "primary", status: "processing" });
assert.deepEqual(accepted.downloads, []);
assert.deepEqual(accepted.requests.map((entry) => [entry.url, entry.request.method, entry.tracked]), [
  [`${primary.baseUrl}/images/generations/async`, "POST", true],
]);
assert.deepEqual(JSON.parse(accepted.requests[0].request.body).images, [
  { image_url: first }, { image_url: `data:image/jpeg;base64,${rawLocal.toString("base64")}` }, { image_url: second },
]);
assert.deepEqual(new Set(accepted.reads), new Set(["normalized-fixture.jpg"]));
assert.deepEqual(accepted.cleaned, ["normalized-fixture.jpg"]);

const directAsync = harness(lingSuanRoute);
await assert.rejects(directAsync.run([second, first], { returnPendingOnTimeout: true }), (error) => error.state?.taskId === lingSuanTaskId);
assert.deepEqual(JSON.parse(directAsync.requests[0].request.body).images, [{ image_url: second }, { image_url: first }]);
assert.deepEqual([directAsync.downloads.length, directAsync.reads.length, directAsync.uploads.length], [0, 0, 0]);
assert.equal(directAsync.logs[0].details.directReferenceUrlCount, 2);
assert.equal(directAsync.logs[0].details.preparedReferenceFileCount, 0);

const asyncTextOnly = harness(lingSuanRoute);
await assert.rejects(asyncTextOnly.run([], { returnPendingOnTimeout: true }), (error) => error.state?.taskId === lingSuanTaskId);
assert.equal("images" in JSON.parse(asyncTextOnly.requests[0].request.body), false);
const resumedOptions = { resumeTaskId: receipt.taskId, resumeTaskRoute: receipt.route, returnPendingOnTimeout: true };
appConfig.imageOssReferenceDirectEnabled = false;
const fresh = harness(lingSuanRoute);
fresh.replies.push(new TypeError("connection reset"), Response.json({}, { status: 429 }), Response.json({}, { status: 503 }),
  Response.json({ task_id: lingSuanTaskId, status: "completed", image_url: result.data[0].url }));
for (let index = 0; index < 3; index++) {
  await assert.rejects(fresh.run([first, local], resumedOptions), (error) => error.state?.taskId === lingSuanTaskId);
}
assert.deepEqual(await fresh.run([first, local], resumedOptions), result.data.map((item) => item.url));
assert.deepEqual(fresh.materialized, [result.data[0].url]);
assert.deepEqual(fresh.requests.map((entry) => [entry.url, entry.request.method || "GET"]), Array.from({ length: 4 }, () => [
  `${primary.baseUrl}/images/tasks/${lingSuanTaskId}`, "GET",
]));
assert.deepEqual([fresh.downloads.length, fresh.reads.length], [0, 0]);
const interrupted = harness(lingSuanRoute);
interrupted.downloadErrors.push(new TypeError("network interrupted"));
for (let index = 0; index < 2; index++) interrupted.replies.push(Response.json({ task_id: lingSuanTaskId, status: "completed", image_url: result.data[0].url }));
await assert.rejects(interrupted.run([], resumedOptions), (error) => error.state?.taskId === lingSuanTaskId && error.state.waitingForNetwork);
assert.deepEqual(await interrupted.run([], resumedOptions), [result.data[0].url]);
assert.ok(interrupted.requests.every((entry) => entry.url.endsWith(`/images/tasks/${lingSuanTaskId}`)));
const gone = harness(lingSuanRoute);
gone.replies.push(Response.json({ error: { message: "expired" } }, { status: 410 }));
await assert.rejects(gone.run([], resumedOptions), /410/);
const changed = harness(primary);
await assert.rejects(changed.run([], resumedOptions), /no longer uses lingsuan_async/);
assert.equal(changed.requests.length, 0);
const edgeRoute = { ...lingSuanRoute, baseUrl: "https://edge.lingsuan.org/v1" };
const edge = harness(primary, edgeRoute);
edge.replies.push(Response.json({ task_id: lingSuanTaskId, status: "processing" }, { status: 202 }));
let edgeReceipt;
appConfig.imageOssReferenceDirectEnabled = false;
await assert.rejects(edge.run([first, local, second], {
  resumeTaskRoute: "backup", submission: {}, returnPendingOnTimeout: true,
  onTaskUpdate: async (state) => { edgeReceipt = state; },
}), (error) => error.state?.taskId === lingSuanTaskId);
assert.deepEqual(edgeReceipt, { taskId: lingSuanTaskId, route: "backup", status: "processing" });
assert.deepEqual(edge.requests.map(({ url, request }) => [url, request.method]), [[`${edgeRoute.baseUrl}/images/generations/async`, "POST"]]);
assert.deepEqual(edge.downloads, [first, second]);
assert.deepEqual(JSON.parse(edge.requests[0].request.body).images, Array.from({ length: 3 }, () => ({ image_url: `data:image/jpeg;base64,${rawLocal.toString("base64")}` })));
const edgeResume = harness(primary, edgeRoute);
edgeResume.replies.push(Response.json({ task_id: lingSuanTaskId, status: "completed", image_url: result.data[0].url }));
assert.deepEqual(await edgeResume.run([first], { ...resumedOptions, resumeTaskRoute: edgeReceipt.route }), result.data.map((item) => item.url));
assert.deepEqual(edgeResume.requests.map(({ url, request }) => [url, request.method || "GET"]), [[`${edgeRoute.baseUrl}/images/tasks/${lingSuanTaskId}`, "GET"]]);
assert.deepEqual(edgeResume.downloads, []);

const alternate = { ...lingSuanRoute, baseUrl: "https://relay.fixture.invalid/custom/api" };
const compatible = harness(alternate);
appConfig.imageOssReferenceDirectEnabled = true;
await assert.rejects(compatible.run([], { returnPendingOnTimeout: true }), (error) => error.state?.taskId === lingSuanTaskId);
assert.equal(compatible.requests[0].url, `${alternate.baseUrl}/images/generations/async`);
const compatibleEdit = harness(alternate);
await assert.rejects(compatibleEdit.run([first, local], { returnPendingOnTimeout: true }), (error) => error.state?.taskId === lingSuanTaskId);
assert.deepEqual(compatibleEdit.downloads, []);
assert.deepEqual(JSON.parse(compatibleEdit.requests[0].request.body).images, [{ image_url: first }, { image_url: `data:image/jpeg;base64,${rawLocal.toString("base64")}` }]);
for (const baseUrl of ["http://relay.fixture.invalid/v1", "https://user@relay.fixture.invalid/v1", "https://relay.fixture.invalid/v1?debug=1", "https://relay.fixture.invalid/v1#fragment", "not-a-url"]) {
  const invalid = harness({ ...lingSuanRoute, baseUrl });
  await assert.rejects(invalid.run([]), /HTTPS base URL/);
  assert.equal(invalid.requests.length, 0);
}

const tuziRoute = { ...primary, profile: "tuzi_async", baseUrl: "https://api.tu-zi.com/v1" };
const tuziTaskId = "472886112156536836";
const tuziReceiptId = `tuzi:${tuziTaskId}`;
appConfig.imageOssReferenceDirectEnabled = true;
const tuziFiles = harness(tuziRoute);
let tuziReceipt;
await assert.rejects(tuziFiles.run([local, first], {
  submission: {}, returnPendingOnTimeout: true, onTaskUpdate: async (state) => { tuziReceipt = state; },
}), (error) => error.state?.taskId === tuziReceiptId);
assert.deepEqual(tuziReceipt, { taskId: tuziReceiptId, route: "primary", status: "queued" });
assert.deepEqual(tuziFiles.downloads, [first]);
const [tuziUpload] = tuziFiles.requests;
assert.equal(tuziUpload.url, `${tuziRoute.baseUrl}/videos`);
assert.equal(tuziUpload.request.body.get("model"), tuziRoute.model);
assert.equal(tuziUpload.request.body.has("n"), false, "Tuzi multipart edits reject the Images API count field as a string.");
assert.equal(tuziUpload.request.body.get("response_format"), "url");
assert.deepEqual(tuziUpload.request.body.getAll("input_reference").map((file) => file.name), ["normalized-fixture.jpg", "downloaded-fixture.jpg"]);

const tuziText = harness(tuziRoute);
await assert.rejects(tuziText.run([], { returnPendingOnTimeout: true }), (error) => error.state?.taskId === tuziReceiptId);
assert.deepEqual(JSON.parse(tuziText.requests[0].request.body), { model: tuziRoute.model, prompt: "fixture", n: 1, size: "auto", quality: "medium", response_format: "url" });

const tuziResume = harness(tuziRoute);
const tuziResumeOptions = { resumeTaskId: tuziReceiptId, resumeTaskRoute: "primary", returnPendingOnTimeout: true };
const tuziResult = Response.json({ data: { id: tuziTaskId, status: "completed", video_url: result.data[0].url } });
tuziResume.replies.push(Response.json({}, { status: 429 }), tuziResult.clone(), tuziResult);
tuziResume.downloadErrors.push(new TypeError("network interrupted"));
await assert.rejects(tuziResume.run([first], tuziResumeOptions), (error) => error.state?.taskId === tuziReceiptId);
await assert.rejects(tuziResume.run([first], tuziResumeOptions), (error) => error.state?.waitingForNetwork);
assert.deepEqual(await tuziResume.run([first], tuziResumeOptions), result.data.map((item) => item.url));
assert.deepEqual(tuziResume.requests.map(({ url, request }) => [url, request.method || "GET"]), Array.from({ length: 3 }, () => [`${tuziRoute.baseUrl}/videos/${tuziTaskId}`, "GET"]));
assert.deepEqual(tuziResume.downloads, []);
await assert.rejects(harness(toApisRoute).run([], tuziResumeOptions), /no longer uses tuzi_async/);
await assert.rejects(harness(tuziRoute).run([], resumedOptions), /no longer uses lingsuan_async/);
assert.throws(() => tuzi.tuziTaskLookupId("tuzi:../other"), /Invalid Tuzi task receipt/);
for (const task of [{ id: "other", status: "in_progress" }, { id: tuziTaskId, status: "completed", video_url: "http://example.invalid/image.png" }, { id: tuziTaskId, status: "completed" }, { id: tuziTaskId, status: "failed", error: { message: "reference rejected" } }]) {
  await assert.rejects(tuzi.runTuziStep(tuziReceiptId, { submit: assert.fail, query: async () => task, save: async () => {}, redactError: () => "[redacted]" }), (error) => error.taskAccepted && !error.failoverAllowed);
}

console.log("Image references and task recovery passed for JSON, multipart, ToAPIs, LingSuan, and Tuzi.");

function harness(primaryRoute, backupRoute) {
  const requests = [], downloads = [], reads = [], uploads = [], polls = [], cleaned = [], logs = [];
  const replies = [], materialized = [], downloadErrors = [];
  const routeConfig = (route) => route === "primary" ? primaryRoute : backupRoute;
  const json = (value) => Response.json(value);
  const submit = (url, request, tracked) => {
    requests.push({ url, request, tracked });
    const reply = replies.shift();
    if (reply instanceof Error) throw reply;
    if (reply) return reply;
    if (backupRoute && url.startsWith(primaryRoute.baseUrl)) return Response.json({ error: "fixture route unavailable" }, { status: 401 });
    if (primaryRoute.profile === "toapis_async") return json({ id: "submitted", status: "completed" });
    if (primaryRoute.profile === "lingsuan_async") return json({ task_id: lingSuanTaskId, status: "processing" });
    if (primaryRoute.profile === "tuzi_async") return json({ id: tuziTaskId, status: "queued" });
    return json(result);
  };
  const dependencies = {
    ...contracts, ...toApis, ...lingSuan, ...tuzi, isDirectOssImageReference, imageRequestTimeoutMs: 4000, maxImageAttempts: 1,
    activeStandardImagesApiRoute: "primary", resolveActiveStandardImagesApiRoute: () => "primary",
    openaiImageRouteConfig: routeConfig,
    openaiImageUrl: (endpoint, route) => `${routeConfig(route).baseUrl}/${endpoint}`,
    openaiImageHeaders: (jsonBody) => jsonBody ? { "Content-Type": "application/json" } : {},
    resolveNextStandardImagesApiRoute: () => backupRoute ? "backup" : undefined,
    restorePrimaryStandardImagesApiRouteAfterBackupFailure: () => {},
    compactError: (error) => error.message,
    redactImageProviderMessage: (message) => message,
    fetchWithTimeout: async (url, request) => submit(url, request, false),
    fetchImageTransport: async (url, request) => submit(url, request, false),
    isImageNetworkUnavailableError: (error) => error instanceof TypeError,
    ImageProviderTaskPendingError: class extends Error { constructor(state, message) { super(message); this.state = state; } },
    toAcceptedImageProviderError: (message) => new contracts.ImageProviderError(message, { category: "provider", retryable: false, failoverAllowed: false, taskAccepted: true }),
    requestTrackedCanvasImage: async (url, request, _route, _submission, parse) => {
      const response = submit(url, request, true);
      return parse(response, await response.text());
    },
    getRemainingTimeoutMs: () => 4000,
    parseJsonResponse: JSON.parse,
    normalizeToApisPendingStatus: (status) => status,
    normalizeToApisResumeStatus: () => "pending",
    pollToApisImageTask: async (_route, id) => { polls.push(id); return result; },
    uploadToApisReferenceImage: async (_route, image) => { uploads.push(image.filePath); return "https://uploaded.fixture.invalid/fixture.jpg"; },
    recordExecutionLog: async (entry) => { logs.push(entry); },
    isUnsupportedQualityError: () => false,
    toImageProviderHttpError: (_label, status) => new Error(`Fixture HTTP ${status}`),
    resolveLocalReferenceFilePath: async (sourceUrl) => sourceUrl === local ? local : null,
    normalizeReferenceImageFile: async () => "normalized-fixture.jpg",
    materializeRemoteReferenceImage: async (sourceUrl) => { downloads.push(sourceUrl); return "downloaded-fixture.jpg"; },
    readFile: async (file) => { reads.push(file); return rawLocal; },
    getImageMimeType: () => "image/jpeg",
    rm: async (file) => { cleaned.push(file); },
    saveBase64Images: async () => [],
    materializeGeneratedImageUrls: async (urls) => {
      if (downloadErrors.length) throw downloadErrors.shift();
      materialized.push(...urls);
      return urls;
    },
    isStrictDualReferenceTask: (task) => task.referencePolicy === "strict_dual_reference",
    path,
  };
  const api = new Function(...Object.keys(dependencies), `${compile(declarations)}\nreturn callImagesApiInPool;`)(...Object.values(dependencies));
  return { requests, downloads, reads, uploads, polls, cleaned, logs, replies, materialized, downloadErrors,
    run: (references, asyncTask, overrides) => api("fixture", 1, { ...options, ...overrides }, references, undefined, asyncTask),
  };
}

function __filename() {
  return path.join(process.cwd(), ".trellis", "verification", "oss_image_reference_check.mjs");
}
