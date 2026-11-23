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
  "requestSingleToApisImagesApiForRoute", "prepareToApisReferenceUrls",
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

console.log("OSS image references: unchanged URL edit payloads, tracked submission, mixed inputs, multipart routes, ToAPIs upload and accepted resume passed.");

function harness(primaryRoute, backupRoute) {
  const requests = [], downloads = [], reads = [], uploads = [], polls = [], cleaned = [], logs = [];
  const routeConfig = (route) => route === "primary" ? primaryRoute : backupRoute;
  const json = (value) => Response.json(value);
  const submit = (url, request, tracked) => {
    requests.push({ url, request, tracked });
    if (backupRoute && url.startsWith(primaryRoute.baseUrl)) return Response.json({ error: "fixture route unavailable" }, { status: 401 });
    return json(primaryRoute.profile === "toapis_async" ? { id: "submitted", status: "completed" } : result);
  };
  const dependencies = {
    ...contracts, ...toApis, isDirectOssImageReference, imageRequestTimeoutMs: 4000, maxImageAttempts: 1,
    activeStandardImagesApiRoute: "primary", resolveActiveStandardImagesApiRoute: () => "primary",
    openaiImageRouteConfig: routeConfig,
    openaiImageUrl: (endpoint, route) => `${routeConfig(route).baseUrl}/${endpoint}`,
    openaiImageHeaders: (jsonBody) => jsonBody ? { "Content-Type": "application/json" } : {},
    resolveNextStandardImagesApiRoute: () => backupRoute ? "backup" : undefined,
    restorePrimaryStandardImagesApiRouteAfterBackupFailure: () => {},
    compactError: (error) => error.message,
    fetchWithTimeout: async (url, request) => submit(url, request, false),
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
    materializeGeneratedImageUrls: async (urls) => urls,
    isStrictDualReferenceTask: (task) => task.referencePolicy === "strict_dual_reference",
    path,
  };
  const api = new Function(...Object.keys(dependencies), `${compile(declarations)}\nreturn callImagesApiInPool;`)(...Object.values(dependencies));
  return { requests, downloads, reads, uploads, polls, cleaned, logs,
    run: (references, asyncTask, overrides) => api("fixture", 1, { ...options, ...overrides }, references, undefined, asyncTask),
  };
}

function __filename() {
  return path.join(process.cwd(), ".trellis", "verification", "oss_image_reference_check.mjs");
}
