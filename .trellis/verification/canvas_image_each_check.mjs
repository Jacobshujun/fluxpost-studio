import { loadCanvasContract } from "./canvas-test-modules.mjs";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import path from "node:path";
import vm from "node:vm";
import ts from "typescript";

const root = process.cwd();
const read = (relative) => readFileSync(path.join(root, relative), "utf8");
const executorSource = read("src/lib/canvas/executors.ts");
const registrySource = read("src/lib/canvas/registry.ts");
const runsSource = read("src/lib/canvas/runs.ts");
const queueSource = read("src/lib/feishu-publish-queue.ts");
const nativeRequire = createRequire(import.meta.url);
const contractModule = { exports: {} };
const modelModule = { exports: {} };
const imageSizeModule = { exports: {} };
new Function("module", "exports", ts.transpileModule(read("src/lib/image-size-options.ts"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText)(imageSizeModule, imageSizeModule.exports);
new Function("module", "exports", ts.transpileModule(read("src/lib/image-model-options.ts"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText)(modelModule, modelModule.exports);
new Function("module", "exports", "require", ts.transpileModule(read("src/lib/image-providers/contracts.ts"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText)(contractModule, contractModule.exports, (name) => {
  assert.equal(name, "../image-size-options");
  return imageSizeModule.exports;
});

for (const snippet of [
  'type: "model.gpt-image-each"',
  'const gptImageEachV2Definition: CanvasNodeDefinition = {',
  'version: 2,',
  '{ id: "images", label: "待重构图片组", kind: "images", required: true, multiple: true }',
  '{ id: "references", label: "共享参考图", kind: "images", multiple: true }',
  'concurrency: 8',
  'min: 1, max: 20',
  'outputs: [',
  '{ id: "report", label: "处理报告", kind: "text" }',
]) assert.ok(registrySource.includes(snippet), `Registry contract is missing ${snippet}`);
assert.ok(registrySource.includes('if (node.type === "model.gpt-image-each" && node.version === 1)'), "V1 image-each nodes must upgrade to V2.");
assert.ok(registrySource.includes("gptImageEachV1Definition, gptImageEachV2Definition"), "Both image-each versions must remain readable.");
assert.ok(runsSource.includes('status: result.pending ? "running" : result.failure ? "failed" : result.partial ? "partial" : "completed"'), "Partial node results must persist distinctly from explicit region failures.");
assert.ok(runsSource.includes("onInternalMetadataUpdate"), "Child metadata updates must be durably persisted by the Canvas runner.");
assert.ok(!executorSource.includes("canvasImageBatch"), "Canvas composition must not copy operational image-batch state into review drafts.");
assert.ok(!queueSource.includes("canvasImageBatch"), "Feishu preflight must ignore legacy Canvas image-batch metadata.");

const transpiledRegistry = ts.transpileModule(registrySource, {
  compilerOptions: { esModuleInterop: true, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  fileName: "registry.ts",
}).outputText;
const registryModule = { exports: {} };
const layerContractModule = { exports: {} };
new Function("module", "exports", ts.transpileModule(read("src/lib/canvas/layer-compose-contract.ts"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText)(layerContractModule, layerContractModule.exports);
const registryStubs = {
  "./switch-any": loadCanvasContract("src/lib/canvas/switch-any.ts"),
  "./layer-compose-contract": layerContractModule.exports,
  "../image-model-options": modelModule.exports,
  "../gpt-image-dimensions": { pixelSizeForRatio: () => "1024x1024" },
  "../toapis-image-api": { toApisImageResolutions: ["1k", "2k", "4k"], toApis4kImageRatios: ["1:1"], toApisImageRatios: ["1:1", "16:9"] },
  "./save-images": { validateCanvasImageFilenamePrefix: () => undefined },
  "./node-utils": { canvasPromptPresets: {}, canvasVisionPresets: {}, parseCanvasImageSelection: () => [], parseCanvasVideoTimestamps: () => [], resolveCanvasImageDimensions: () => ({ width: 1024, height: 1024 }) },
  "./source-video-contract": { defaultCanvasSourceVideoProjectName: "source", isCanvasSourceVideoSnapshotCurrent: () => true },
  "../feishu-publish-mode": { feishuPublishModeOptions: [], normalizeFeishuPublishMode: (value) => value || "full" },
  "./seedance-references": { validateSeedanceReferenceConfig: () => [] },
  "./subtitle-style": { canvasSubtitleStyleConfig: () => ({}), defaultCanvasSubtitleStyle: {}, validateCanvasSubtitleStyle: () => [] },
  "./subtitle-editor": { decodeCanvasSubtitleRevisionSnapshot: () => undefined },
  "./video-loader": { validateCanvasVideoLoaderConfig: () => [] },
};
vm.runInNewContext(transpiledRegistry, {
  module: registryModule,
  exports: registryModule.exports,
  require: (name) => name.startsWith("node:") ? nativeRequire(name) : registryStubs[name] || {},
  structuredClone,
}, { filename: "registry.ts" });
const { getCanvasNodeDefinition, upgradeCanvasGraph, validateCanvasNodeConfig } = registryModule.exports;
for (const type of ["model.gpt-image", "model.gpt-image-each"]) {
  const definition = getCanvasNodeDefinition(type);
  assert.ok(definition.fields.find((field) => field.key === "background").options.some((option) => option.value === "transparent"));
  const transparent = { ...definition.defaultConfig, background: "transparent" };
  assert.deepEqual(Array.from(validateCanvasNodeConfig(type, transparent)), []);
  assert.ok(validateCanvasNodeConfig(type, { ...transparent, outputFormat: "jpeg" }).some((error) => error.includes("PNG")));
}
const currentDefinition = getCanvasNodeDefinition("model.gpt-image-each");
assert.equal(currentDefinition.version, 2);
assert.deepEqual(Array.from(currentDefinition.inputs, (input) => input.id), ["images", "references", "prompt"]);
assert.equal(currentDefinition.bypass.inputPort, "images");
assert.equal(currentDefinition.bypass.outputPort, "images");
assert.equal(getCanvasNodeDefinition("model.gpt-image-each", 1).version, 1);
assert.equal(getCanvasNodeDefinition("model.gpt-image-each", 2).version, 2);
const upgradedGraph = upgradeCanvasGraph({
  nodes: [{ id: "each", type: "model.gpt-image-each", version: 1, position: { x: 1, y: 2 }, config: { concurrency: 3, ratio: "16:9" } }],
  edges: [],
  viewport: { x: 0, y: 0, zoom: 1 },
});
assert.equal(upgradedGraph.nodes[0].version, 2);
assert.equal(upgradedGraph.nodes[0].config.concurrency, 3);
assert.equal(upgradedGraph.nodes[0].config.ratio, "16:9");
assert.equal(upgradedGraph.nodes[0].config.outputFormat, "png");

let providerMode = "success";
let providerCalls = [];
let active = 0;
let maxActive = 0;
const pendingIds = new Map();

async function mockGenerate(prompt, count, references, _options, asyncTask) {
  assert.equal(count, 1, "Every provider request must ask for one output.");
  assert.ok(references.length >= 1 && references.length <= 16, "Every provider request must contain 1 to 16 reference images.");
  const source = references[0];
  providerCalls.push({ source, prompt, references: [...references], options: { ..._options }, resumeTaskId: asyncTask?.resumeTaskId });
  active += 1;
  maxActive = Math.max(maxActive, active);
  try {
    await new Promise((resolve) => setTimeout(resolve, source.endsWith("1") ? 12 : 2));
    if (providerMode === "pending" && !asyncTask?.resumeTaskId) {
      const taskId = `task-${source.at(-1)}`;
      pendingIds.set(source, taskId);
      await asyncTask?.onTaskUpdate?.({ taskId, route: "primary", status: "processing" });
      return { status: "pending", imageUrls: [], providerTaskId: taskId, providerTaskRoute: "primary", providerStatus: "processing" };
    }
    if (providerMode === "fail-second" && source.endsWith("2")) throw new Error("mock image failure");
    if (providerMode === "network") {
      const fail = async () => { throw Object.assign(new Error("connect refused"), { code: "ECONNREFUSED" }); };
      if (asyncTask.submission && !asyncTask.resumeTaskId) return await imageRequest.trackCanvasImageSubmission(asyncTask.submission, "primary", fail, (error) => error?.code === "ECONNREFUSED");
      await fail();
    }
    return { status: "completed", imageUrls: [`out-${source}`] };
  } finally {
    active -= 1;
  }
}

async function mapWithConcurrency(items, concurrency, mapper) {
  const results = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(Math.max(1, Math.floor(concurrency)), items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await mapper(items[index], index);
    }
  }));
  return results;
}

const transpiled = ts.transpileModule(executorSource, {
  compilerOptions: { esModuleInterop: true, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  fileName: "executors.ts",
}).outputText;
const cjsModule = { exports: {} };
const noopAsync = async () => undefined;
const stubs = {
  "./image-request": imageRequest,
  "../image-model-options": modelModule.exports,
  "../image-providers/contracts": contractModule.exports,
  "../gpt-image-dimensions": { pixelSizeForRatio: () => "1024x1024" },
  "../concurrency": { mapWithConcurrency },
  "../feishu-publish-queue": { enqueueFeishuPublishJob: noopAsync, ensureFeishuPublishQueueWorker: () => undefined },
  "../feishu-publish-mode": { normalizeFeishuPublishMode: (value) => value || "full" },
  "../finished-body-policy": { FINISHED_BODY_POLICY_VERSION: 1, truncateFinishedBody: (value) => value },
  "../generated-posts": { getGeneratedPost: noopAsync, saveGeneratedPost: async (post) => post, updateGeneratedPost: async (_id, patch) => patch },
  "../image-generation": { generateCanvasGptImages: mockGenerate, generateImagesFromPrompt: noopAsync },
  "../image-transport": { IMAGE_NETWORK_WAIT_REASON: "等待图片网络恢复", isImageNetworkUnavailableError: (error) => error?.code === "ECONNREFUSED" },
  "../openai": { callOpenAIForText: noopAsync, callOpenAIForVisionText: noopAsync },
  "./seedance": { ArkSeedanceNeedsConfigError: class extends Error {}, queryArkSeedanceVideo: noopAsync, submitArkSeedanceVideo: noopAsync },
  "./seedance-references": { resolveSeedanceInput: () => ({ prompt: "", images: [] }) },
  "./media-tools": { CanvasMediaNeedsConfigError: class extends Error {}, extractCanvasVideoFrames: noopAsync, reconstructCanvasVideo: noopAsync, transformCanvasImages: noopAsync },
  "./node-utils": { canvasVisionPresets: {}, concatenateCanvasText: () => "", parseCanvasImageSelection: () => [], renderCanvasPromptTemplate: () => "", splitCanvasText: () => ({ tail: "" }) },
  "./registry": registryModule.exports,
  "./input-validation": loadCanvasContract("src/lib/canvas/input-validation.ts"),
  "./save-images": { CANVAS_SAVE_IMAGE_MAX_ITEMS: 30 },
  "./source-video-contract": { canvasSourceVideoSnapshotFromConfig: () => undefined, isCanvasSourceVideoSnapshotCurrent: () => false },
  "./subtitle-style": { canvasSubtitleStyleFromConfig: () => ({}) },
  "./subtitle-editor": { decodeCanvasSubtitleRevisionSnapshot: () => undefined },
  "./video-subtitles": { addCanvasVideoSubtitles: noopAsync },
  "./video-loader": { selectedCanvasVideo: () => undefined },
};
vm.runInNewContext(transpiled, {
  module: cjsModule,
  exports: cjsModule.exports,
  require: (name) => name.startsWith("node:") ? nativeRequire(name) : stubs[name] || {},
  console,
  process,
  structuredClone,
  setTimeout,
  clearTimeout,
}, { filename: "executors.ts" });
const { executeCanvasNode } = cjsModule.exports;

const node = {
  id: "each",
  type: "model.gpt-image-each",
  version: 2,
  position: { x: 0, y: 0 },
  config: { concurrency: 8, ratio: "1:1", resolution: "1k", quality: "medium", outputFormat: "png", outputCompression: 100 },
};
const context = (urls, previousNodeRun, references = [], version = 2) => ({
  runId: "run",
  node: { ...node, version },
  inputs: {
    images: [{ kind: "images", items: urls.map((url) => ({ url })) }],
    references: references.map((group) => ({
      kind: "images",
      items: (Array.isArray(group) ? group : [group]).map((url) => ({ url })),
    })),
    prompt: [{ kind: "text", value: "reconstruct" }],
  },
  account: { id: "owner", role: "operator" },
  previousNodeRun,
  onInternalMetadataUpdate: async () => undefined,
});

providerCalls = [];
maxActive = 0;
providerMode = "success";
const ordered = await executeCanvasNode(context(["img-1", "img-2", "img-3", "img-4"]));
assert.ok(maxActive >= 3, `Configured concurrency should exceed 2; observed ${maxActive}.`);
assert.deepEqual(Array.from(ordered.outputs.images.items, (item) => item.url), ["out-img-1", "out-img-2", "out-img-3", "out-img-4"], "Aggregation must preserve source order, not completion order.");
assert.equal(ordered.outputs.report.kind, "text");
assert.ok(providerCalls.every((call) => call.references.length === 1), "V2 without shared references must preserve the V1 request shape.");
assert.equal(ordered.internalMetadata.imageEach.schemaVersion, 2);
assert.equal(ordered.internalMetadata.imageEach.sharedReferenceCount, 0);
assert.deepEqual(Array.from(ordered.internalMetadata.imageEach.referencesPerRequest), [1, 1, 1, 1]);

for (const model of ["gpt-image-2.5-flare-vip", "Custom/Future:V3"]) {
  providerCalls = [];
  const input = context(["img-model"]);
  input.node = { ...input.node, config: { ...input.node.config, model, toApisRequestFormat: "pixels" } };
  const result = await executeCanvasNode(input);
  assert.equal(providerCalls[0].options.model, model);
  assert.equal(providerCalls[0].options.toApisRequestFormat, "pixels");
  input.previousNodeRun = { status: "completed", internalMetadata: result.internalMetadata };
  input.node.config.model = `${model}-changed`;
  providerCalls = [];
  await executeCanvasNode(input);
  assert.equal(providerCalls.length, 1, "Changing a model must invalidate completed per-image results");
}

providerCalls = [];
const shared = await executeCanvasNode(context(["img-1", "img-2"], undefined, [["ref-a", "ref-b"], ["ref-a"]]));
assert.equal(providerCalls.length, 2);
assert.ok(providerCalls.every((call) => call.prompt === "reconstruct"), "The node must not rewrite the user prompt.");
assert.deepEqual(providerCalls.map((call) => call.references), [
  ["img-1", "ref-a", "ref-b"],
  ["img-2", "ref-a", "ref-b"],
]);
assert.equal(shared.internalMetadata.imageEach.sharedReferenceCount, 2);
assert.deepEqual(Array.from(shared.internalMetadata.imageEach.referencesPerRequest), [3, 3]);

providerCalls = [];
const sourceDuplicate = await executeCanvasNode(context(["img-1"], undefined, ["ref-a", "img-1", "ref-b"]));
assert.deepEqual(providerCalls[0].references, ["img-1", "ref-a", "ref-b"], "The current source must remain first when it also appears in shared references.");
assert.deepEqual(Array.from(sourceDuplicate.internalMetadata.imageEach.referencesPerRequest), [3]);

providerCalls = [];
await executeCanvasNode(context(["img-source"], undefined, Array.from({ length: 15 }, (_, index) => `ref-${index + 1}`)));
assert.equal(providerCalls[0].references.length, 16, "Fifteen shared references plus the current source must be accepted.");

providerCalls = [];
await assert.rejects(
  () => executeCanvasNode(context(["img-source"], undefined, Array.from({ length: 16 }, (_, index) => `ref-${index + 1}`))),
  /最多接受 15 张共享参考图/,
);
assert.equal(providerCalls.length, 0, "Over-limit shared references must fail before provider submission.");
await assert.rejects(
  () => executeCanvasNode(context(["img-source"], undefined, Array.from({ length: 17 }, (_, index) => `ref-${index + 1}`))),
  /最多接受 15 张共享参考图/,
);
assert.equal(providerCalls.length, 0, "All shared-reference overflows must use the node-level preflight error.");

providerCalls = [];
const legacy = await executeCanvasNode(context(["legacy-source"], undefined, ["ref-a"], 1));
assert.deepEqual(providerCalls[0].references, ["legacy-source"], "V1 runs must ignore the V2 shared-reference input.");
assert.equal(legacy.internalMetadata.imageEach.schemaVersion, 1);
assert.equal(legacy.internalMetadata.imageEach.sharedReferenceCount, undefined);

providerCalls = [];
providerMode = "pending";
const pending = await executeCanvasNode(context(["img-1", "img-2", "img-3"], undefined, ["ref-a"]));
assert.equal(pending.pending, true);
assert.equal(providerCalls.filter((call) => !call.resumeTaskId).length, 3);
assert.ok(providerCalls.every((call) => call.references[1] === "ref-a"));
providerCalls = [];
providerMode = "success";
const resumed = await executeCanvasNode(context(["img-1", "img-2", "img-3"], {
  status: "running",
  internalMetadata: pending.internalMetadata,
}, ["ref-a"]));
assert.equal(resumed.pending, undefined);
assert.equal(providerCalls.length, 3);
assert.ok(providerCalls.every((call) => call.resumeTaskId === pendingIds.get(call.source)), "Accepted tasks must resume with their original provider task ids.");
assert.ok(providerCalls.every((call) => call.references[1] === "ref-a"), "Resumed tasks must keep the original shared references.");

providerCalls = [];
providerMode = "network";
const waitingBeforeAcceptance = await executeCanvasNode(context(["img-1", "img-2"]));
assert.equal(waitingBeforeAcceptance.pending, true);
assert.equal(waitingBeforeAcceptance.waitReason, "等待图片网络恢复");
assert.ok(waitingBeforeAcceptance.internalMetadata.imageEach.children.every((child) => child.status === "queued" && child.imageRequest.status === "retry_wait"));
assert.ok(waitingBeforeAcceptance.internalMetadata.imageEach.children.every((child) => child.imageRequestHistory.length === 1));
providerCalls = [];
providerMode = "success";
await executeCanvasNode(context(["img-1", "img-2"], { status: "running", internalMetadata: waitingBeforeAcceptance.internalMetadata }));
assert.equal(providerCalls.length, 0, "A wakeup before the retry deadline must not submit images.");
for (const child of waitingBeforeAcceptance.internalMetadata.imageEach.children) child.imageRequest.retryAt = new Date(0).toISOString();
const recoveredBeforeAcceptance = await executeCanvasNode(context(["img-1", "img-2"], {
  status: "running",
  internalMetadata: waitingBeforeAcceptance.internalMetadata,
}));
assert.equal(recoveredBeforeAcceptance.pending, undefined);
assert.equal(providerCalls.length, 2, "Proxy recovery must continue the original waiting node.");
assert.ok(recoveredBeforeAcceptance.internalMetadata.imageEach.children.every((child) => !child.imageRequest && child.imageRequestHistory.length === 1), "Successful recovery retains the failed request diagnostic history.");

providerCalls = [];
providerMode = "network";
const waitingAfterAcceptance = await executeCanvasNode(context(["img-1", "img-2", "img-3"], {
  status: "running",
  internalMetadata: pending.internalMetadata,
}, ["ref-a"]));
assert.equal(waitingAfterAcceptance.pending, true);
assert.equal(waitingAfterAcceptance.waitReason, "等待图片网络恢复");
assert.ok(providerCalls.every((call) => call.resumeTaskId === pendingIds.get(call.source)), "Network recovery must query accepted task ids instead of creating replacements.");
providerCalls = [];
providerMode = "success";
const recoveredAfterAcceptance = await executeCanvasNode(context(["img-1", "img-2", "img-3"], {
  status: "running",
  internalMetadata: waitingAfterAcceptance.internalMetadata,
}, ["ref-a"]));
assert.equal(recoveredAfterAcceptance.pending, undefined);
assert.ok(providerCalls.every((call) => call.resumeTaskId === pendingIds.get(call.source)), "Recovered accepted tasks must retain their original ids.");

providerCalls = [];
providerMode = "fail-second";
const partial = await executeCanvasNode(context(["img-1", "img-2", "img-3"]));
assert.equal(partial.partial, true);
assert.deepEqual(Array.from(partial.outputs.images.imageBatch.failedIndices), [2]);
providerCalls = [];
providerMode = "success";
const retried = await executeCanvasNode(context(["img-1", "img-2", "img-3"], {
  status: "partial",
  outputs: partial.outputs,
  internalMetadata: partial.internalMetadata,
}));
assert.equal(providerCalls.length, 1, "Retry must submit only failed children.");
assert.equal(providerCalls[0].source, "img-2");
assert.deepEqual(Array.from(retried.outputs.images.items, (item) => item.url), ["out-img-1", "out-img-2", "out-img-3"]);

providerCalls = [];
providerMode = "fail-second";
const partialWithReference = await executeCanvasNode(context(["img-1", "img-2", "img-3"], undefined, ["ref-a"]));
providerCalls = [];
providerMode = "success";
await executeCanvasNode(context(["img-1", "img-2", "img-3"], {
  status: "partial",
  outputs: partialWithReference.outputs,
  internalMetadata: partialWithReference.internalMetadata,
}, ["ref-b"]));
assert.equal(providerCalls.length, 3, "Changing shared references must invalidate every previous child result.");
assert.ok(providerCalls.every((call) => call.references[1] === "ref-b"));

providerCalls = [];
await assert.rejects(() => executeCanvasNode(context(Array.from({ length: 19 }, (_, index) => `img-${index + 1}`))), /1 到 18 张图片/);
assert.equal(providerCalls.length, 0, "Over-limit groups must fail before provider submission.");

providerCalls = [];
const backgroundContext = context(["img-1", "img-2"]);
backgroundContext.node = { ...backgroundContext.node, config: { ...node.config, background: "transparent" } };
const transparent = await executeCanvasNode(backgroundContext);
assert.ok(providerCalls.every((call) => call.options.background === "transparent"));
providerCalls = [];
await executeCanvasNode({ ...backgroundContext, previousNodeRun: { status: "completed", internalMetadata: transparent.internalMetadata } });
assert.equal(providerCalls.length, 0, "Unchanged background must reuse completed children.");
providerCalls = [];
await executeCanvasNode(context(["img-1", "img-2"], { status: "completed", internalMetadata: transparent.internalMetadata }));
assert.equal(providerCalls.length, 2, "Changing background must invalidate completed children.");
providerCalls = [];
const defaultContext = context(["img-1", "img-2"], { status: "completed", internalMetadata: ordered.internalMetadata });
const historical = await executeCanvasNode(context(["img-1", "img-2"]));
providerCalls = [];
defaultContext.previousNodeRun.internalMetadata = historical.internalMetadata;
defaultContext.node = { ...defaultContext.node, config: { ...node.config, background: "auto" } };
await executeCanvasNode(defaultContext);
assert.equal(providerCalls.length, 0, "Explicit default must preserve historical fingerprints.");
providerCalls = [];
await executeCanvasNode({ ...backgroundContext, node: { ...backgroundContext.node, type: "model.gpt-image", config: { ...backgroundContext.node.config, count: 1, referenceUrls: ["img-1"] } } });
assert.equal(providerCalls[0].options.background, "transparent", "Ordinary Canvas generation must forward background too.");

const numberedContext = {
  ...backgroundContext,
  node: { ...backgroundContext.node, type: "model.gpt-image", config: { ...backgroundContext.node.config, model: "gpt-image-2.5-flare-vip", toApisRequestFormat: "pixels", count: 1, referenceUrls: ["direct"] } },
  inputs: {
    prompt: [{ kind: "text", value: "ordered images" }],
    image_10: [{ kind: "images", items: [{ url: "ten" }] }],
    image_2: [{ kind: "images", items: [{ url: "two-a" }, { url: "two-b" }] }],
    references: [{ kind: "images", items: [{ url: "legacy" }] }],
    image_1: [{ kind: "images", items: [{ url: "one" }, { url: "direct" }] }],
  },
};
providerCalls = [];
providerMode = "pending";
const pendingNumbered = await executeCanvasNode(numberedContext);
assert.equal(providerCalls[0].options.model, "gpt-image-2.5-flare-vip");
assert.equal(providerCalls[0].options.toApisRequestFormat, "pixels");
const expectedReferences = ["direct", "legacy", "one", "two-a", "two-b", "ten"];
assert.deepEqual(providerCalls[0].references, expectedReferences, "Numeric ports, not insertion order, determine references; legacy inputs stay first.");
assert.deepEqual(pendingNumbered.resolvedInputs, numberedContext.inputs, "Frozen inputs must preserve port identity.");
providerCalls = [];
await executeCanvasNode({ ...numberedContext, inputs: pendingNumbered.resolvedInputs,
  previousNodeRun: { providerTaskId: pendingNumbered.providerTaskId, providerTaskRoute: "primary", providerStatus: "processing" } });
assert.deepEqual(providerCalls[0].references, expectedReferences, "Async resume must retain reference order.");
assert.equal(providerCalls[0].resumeTaskId, pendingNumbered.providerTaskId);
assert.equal(providerCalls[0].options.model, "gpt-image-2.5-flare-vip");
providerMode = "success";
providerCalls = [];
await assert.rejects(executeCanvasNode({ ...numberedContext, inputs: { ...numberedContext.inputs,
  image_16: [{ kind: "images", items: Array.from({ length: 16 }, (_, index) => ({ url: `extra-${index}` })) }],
} }), /at most 16/);
assert.equal(providerCalls.length, 0, "Too many references must fail before a paid call.");

const runFunctions = ts.createSourceFile("runs.ts", runsSource, ts.ScriptTarget.Latest, true).statements
  .filter((statement) => ts.isFunctionDeclaration(statement) && ["resolveBypassOutputs", "mergeArtifacts", "missingRequiredInput"].includes(statement.name?.text))
  .map((statement) => statement.getText()).join("\n");
const bypassScope = { ...registryModule.exports, structuredClone, mergeCanvasImageBatchSummaries: () => undefined };
vm.createContext(bypassScope);
vm.runInContext(ts.transpileModule(runFunctions, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText, bypassScope);
const bypassNode = { ...numberedContext.node, executionMode: "bypass" };
assert.equal(bypassScope.missingRequiredInput(bypassNode, { image_2: numberedContext.inputs.image_2 }), undefined);
assert.ok(bypassScope.missingRequiredInput(bypassNode, {}));
assert.deepEqual(Array.from(bypassScope.resolveBypassOutputs(bypassNode, numberedContext.inputs).images.items, (item) => item.url),
  ["legacy", "one", "direct", "two-a", "two-b", "ten"], "Bypass must merge all wired images in port order without model calls.");

console.log("Canvas per-image, ordered reference ports, resume, limits, bypass and background checks passed.");
import * as imageRequest from "../../src/lib/canvas/image-request.ts";
