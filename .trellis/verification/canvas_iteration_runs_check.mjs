import { loadCanvasContract } from "./canvas-test-modules.mjs";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import ts from "typescript";

const nativeRequire = createRequire(import.meta.url);
const records = new Map();
const nodeRecords = new Map();
const calls = [];
const clone = (value) => value === undefined ? value : structuredClone(value);
const latest = (runId) => [...nodeRecords.values()].filter((attempt) => attempt.runId === runId);
const descendants = (graph, ids) => {
  const result = new Set(ids);
  let changed = true;
  while (changed) { changed = false; for (const edge of graph.edges) if (result.has(edge.source) && !result.has(edge.target)) { result.add(edge.target); changed = true; } }
  return result;
};
const database = {
  getCanvasRunFromDb: async (id) => clone(records.get(id)),
  saveCanvasRunToDb: async (run) => { records.set(run.id, clone(run)); return clone(run); },
  listCanvasNodeRunsFromDb: async (id) => clone(latest(id)),
  saveCanvasNodeRunToDb: async (attempt) => { nodeRecords.set(attempt.id, clone(attempt)); return clone(attempt); },
  saveCancelledCanvasNodeReceiptInDb: async () => {},
  holdCanvasIterationItemQueue: async () => {},
  enqueueCanvasRunQueueItem: async () => {}, wakeCanvasIterationRun: async () => {},
};
function load(relative, modules, extra = "") {
  const compiled = ts.transpileModule(readFileSync(relative, "utf8") + extra, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const loaded = { exports: {} };
  new Function("require", "module", "exports", compiled)((name) => {
    if (Object.hasOwn(modules, name)) return modules[name];
    if (name.startsWith("node:")) return nativeRequire(name);
    throw new Error(`Unexpected import ${name}`);
  }, loaded, loaded.exports);
  return loaded.exports;
}
const graphModule = {
  collectDescendants: descendants,
  buildCanvasRunPlan: (graph) => ({ includedNodeIds: graph.nodes.map((node) => node.id), blockers: [], steps: graph.nodes.map((node) => ({ nodeId: node.id, action: "execute" })) }),
};
let iterationResult;
let saveImagesExecution;
let imageExecution;
let resets = 0;
const iteration = {
  executeCanvasIteration: async (context) => { await context.saveMetadata(iterationResult.internalMetadata.iteration); return clone(iterationResult); },
  resetCanvasIterationFailures: async () => { resets += 1; return 1; },
};
const registry = {
  getCanvasNodeDefinition: (type) => ({ type, label: type, inputs: type === "utility.image-iterate" ? [{ id: "images", required: true }] : type === "sink" ? [{ id: "text", required: true }] : [], outputs: [], capability: type === "publish.feishu" ? "external_write" : undefined }),
  getCanvasNodeExecutionMode: () => "enabled", normalizeUrlList: () => [],
  getCanvasRequiredInputPorts: (node) => registry.getCanvasNodeDefinition(node.type).inputs.filter((port) => port.required),
};
const runtime = load("src/lib/canvas/runs.ts", {
  "./input-validation": loadCanvasContract("src/lib/canvas/input-validation.ts"),
  "./switch-any": loadCanvasContract("src/lib/canvas/switch-any.ts"),
  "./iteration": load("src/lib/canvas/iteration.ts", { "./registry": registry, "./graph": graphModule, "./types": {} }),
  "./layer-compose-contract": load("src/lib/canvas/layer-compose-contract.ts", {}),
  "../database": database, "../activity-log": {},
  "../workspace-ownership": { canAccessWorkspaceOwner: (account, owner) => account.id === owner },
  "../concurrency": { concurrencyConfig: { canvasRun: 0 } },
  "../image-transport": { isImageNetworkUnavailableError: () => false },
  "./image-request": imageRequest,
  "./executors": { CanvasNeedsConfigError: class extends Error {}, executeCanvasNode: async (context) => {
    const { node, inputs } = context;
    if (node.type === "utility.save-images") return saveImagesExecution(context);
    if (node.type === "model.gpt-image") return imageExecution(context);
    calls.push({ nodeId: node.id, inputs });
    return node.type === "input.images" ? { outputs: { images: { kind: "images", items: [{ url: "/media/1.jpg" }] } } } : { outputs: { text: { kind: "text", value: "downstream" } } };
  } },
  "./seedance": {}, "./graph": graphModule, "./registry": registry, "./workflows": {}, "./iteration-runtime": iteration,
}, "\nexport { executeCanvasRun as executeForTest, finishCancelledRun as cancelForTest };\n");
const graph = { nodes: [{ id: "source", type: "input.images", config: {} }, { id: "region", type: "utility.image-iterate", config: {} }, { id: "sink", type: "sink", config: {} }], edges: [{ source: "source", sourcePort: "images", target: "region", targetPort: "images" }, { source: "region", sourcePort: "text", target: "sink", targetPort: "text" }] };
const account = { id: "owner", displayName: "Owner", role: "operator" };
const run = { id: "parent", ownerUserId: "owner", ownerDisplayName: "Owner", workflowId: "workflow", workflowRevision: 1, graphSnapshot: graph, status: "queued", confirmation: {} };
records.set(run.id, clone(run));
iterationResult = { pending: true, outputs: {}, internalMetadata: { iteration: { schemaVersion: 1, inputFingerprint: "a", revision: 0, items: [] } } };
let result = await runtime.executeForTest(clone(run));
assert.equal(result.status, "running");
assert.equal(result.iterationWaiting, true);
assert.deepEqual(calls.map((call) => call.nodeId), ["source"], "pending region cannot invoke downstream");
iterationResult = { outputs: { text: { kind: "text", value: "five analyses" } }, internalMetadata: { iteration: { schemaVersion: 1, inputFingerprint: "a", revision: 1, deliveredRevision: 1, items: [] } } };
result = await runtime.executeForTest(result);
assert.equal(result.status, "completed");
assert.equal(calls[1].inputs.text[0].value, "five analyses");
assert.equal(latest(run.id).filter((attempt) => attempt.nodeId === "region").length, 1, "pending region resumes same attempt");

database.requeueCanvasRunQueueItem = async () => true;
await runtime.retryCanvasNode(run.id, "region", account);
result = records.get(run.id);
assert.deepEqual(result.retryNodeIds, ["region"]);
assert.equal(result.iterationRepairing, true);
iterationResult.internalMetadata.iteration.downstreamStale = true;
iterationResult.internalMetadata.iteration.revision = 2;
iterationResult.outputs.text.value = "repaired";
result = await runtime.executeForTest(result);
assert.equal(calls.length, 2, "repair does not reexecute delivered downstream");
assert.equal(resets, 1);
await assert.rejects(runtime.retryCanvasNode(run.id, "region", { id: "other" }), /not found/);

const child = { ...run, id: "child", iterationContext: { parentRunId: run.id, regionNodeId: "region", itemId: "item", index: 0 }, graphSnapshot: { nodes: [{ id: "entry", type: "input.iteration-item", config: {} }], edges: [] }, iterationInputs: { images: { kind: "images", items: [{ url: "/media/child.jpg" }] } } };
records.set(child.id, clone(child));
result = await runtime.executeForTest(child);
assert.equal(result.status, "completed");
assert.equal(latest(child.id)[0].outputs.images.items[0].url, "/media/child.jpg");
await assert.rejects(runtime.retryCanvasNode(child.id, "entry", account), /owning|region/);
records.set(run.id, { ...records.get(run.id), status: "cancelled" });
result = await runtime.executeForTest(child);
assert.equal(result.status, "cancelled");
const cancelMetadata = { schemaVersion: 1, items: [{ id: "item", runId: "child" }], revision: 1 };
const priorRegion = { id: "prior-region", nodeId: "region", attempt: 3, status: "running", inputs: { images: [] }, outputs: {}, internalMetadata: { iteration: cancelMetadata } };
await runtime.cancelForTest({ ...run, id: "cancel-region" }, new Set(["region"]), new Map([["region", priorRegion]]));
const cancelledAttempt = latest("cancel-region")[0];
assert.deepEqual(cancelledAttempt.internalMetadata.iteration, cancelMetadata, "cancellation preserves region item identities for details and retry");
assert.equal(cancelledAttempt.attempt, 4);

// Exercise the real run dispatcher, not just the source annotation helper.
const composeRun = { ...run, id: "compose-binding", graphSnapshot: { nodes: [
  { id: "generated", type: "input.images", config: {} },
  { id: "compose", type: "utility.layer-compose", config: {} },
], edges: [{ source: "generated", sourcePort: "images", target: "compose", targetPort: "images" }] } };
records.set(composeRun.id, clone(composeRun));
assert.equal((await runtime.executeForTest(composeRun)).status, "completed");
assert.deepEqual(calls.at(-1).inputs.images[0].items[0].composeBinding, { nodeId: "generated", port: "images" });

console.log("Canvas iteration runs: durable yield/resume, isolated entry, repair boundary and owner/cancel checks passed.");

const saveRun = { ...run, id: "local-save-retry", graphSnapshot: { nodes: [{ id: "save", type: "utility.save-images", config: { filenamePrefix: "fixture", outputFolder: "output" } }], edges: [] } };
const receipt = { runId: saveRun.id, nodeId: "save", outputFolder: "output", filenamePrefix: "fixture", items: [{ url: "/fixture.png", status: "saved", claimed: true, filePath: "output/fixture_0001.png", sha256: "fixture-hash" }] };
saveImagesExecution = async (context) => {
  await context.onInternalMetadataUpdate({ saveImages: receipt });
  return { failure: "fixture failure after save", outputs: { downloads: { kind: "images", items: [{ url: "/fixture.png" }] } }, internalMetadata: { saveImages: receipt } };
};
records.set(saveRun.id, clone(saveRun));
assert.equal((await runtime.executeForTest(saveRun)).status, "failed");
await runtime.retryCanvasNode(saveRun.id, "save", account);
saveImagesExecution = async (context) => {
  assert.deepEqual(context.previousNodeRun.internalMetadata.saveImages, receipt);
  throw new Error("fixture failure before next checkpoint");
};
await runtime.executeForTest(records.get(saveRun.id));
assert.deepEqual(latest(saveRun.id).at(-1).internalMetadata.saveImages, receipt, "new attempts preserve receipts before the first executor checkpoint");
await runtime.retryCanvasNode(saveRun.id, "save", account);
saveImagesExecution = async (context) => {
  assert.deepEqual(context.previousNodeRun.internalMetadata.saveImages, receipt);
  return { outputs: { downloads: { kind: "images", items: [{ url: "/fixture.png" }] } }, internalMetadata: { saveImages: receipt } };
};
assert.equal((await runtime.executeForTest(records.get(saveRun.id))).status, "completed");
console.log("Canvas local-save dispatcher: durable metadata, failed downloads and repeated retry preservation passed.");

const { resetCanvasIterationFailures } = load("src/lib/canvas/iteration-runtime.ts", {
  "../database": database, "./graph": graphModule, "./iteration": {}, "./registry": registry, "./image-request": imageRequest,
});
const imageParent = { ...run, id: "image-parent", status: "partial" };
const imageItem = { id: "failed-image", runId: "image-item", index: 0, status: "partial" };
const completedItem = { id: "completed-image", runId: "completed-item", index: 1, status: "completed" };
const imageChild = {
  ...run, id: imageItem.runId, status: "partial",
  iterationContext: { parentRunId: imageParent.id, regionNodeId: "region", itemId: imageItem.id, index: imageItem.index },
  graphSnapshot: {
    nodes: [{ id: "prompt", type: "input.text", config: {} }, { id: "generate", type: "model.gpt-image", version: 2, config: {} }],
    edges: [{ source: "prompt", sourcePort: "text", target: "generate", targetPort: "prompt" }],
  },
};
records.set(imageParent.id, clone(imageParent));
records.set(imageChild.id, clone(imageChild));
records.set(completedItem.runId, { ...imageChild, id: completedItem.runId, status: "completed" });
const completedBefore = clone(records.get(completedItem.runId));
const existingAttempt = { id: "image-attempt-1", runId: imageChild.id, nodeId: "generate", nodeType: "model.gpt-image", status: "failed", attempt: 1,
  imageRequest: { status: "uncertain", attempt: 1 }, outputs: {}, error: "生图请求结果待确认" };
nodeRecords.set(existingAttempt.id, existingAttempt);
nodeRecords.set("completed-prompt", { id: "completed-prompt", runId: imageChild.id, nodeId: "prompt", status: "completed", attempt: 1, outputs: { text: { kind: "text", value: "Existing analysis" } } });
let imageCalls = 0;
imageExecution = async ({ previousNodeRun, inputs }) => {
  imageCalls += 1;
  assert.equal(previousNodeRun.id, existingAttempt.id);
  assert.equal(inputs.prompt[0].value, "Existing analysis");
  return { outputs: { images: { kind: "images", items: [{ url: "/media/retried.jpg" }] } } };
};
assert.equal((await runtime.executeForTest(imageChild)).status, "partial");
assert.equal(imageCalls, 0, "worker reentry must preserve the previous uncertain attempt");
const imageRegion = { nodeId: "region", internalMetadata: { iteration: { items: [imageItem, completedItem] } } };
assert.equal(await resetCanvasIterationFailures(imageParent, imageRegion), 1);
const heldImage = records.get(imageChild.id);
assert.equal(heldImage.iterationAdmissionPending, true);
assert.deepEqual(heldImage.imageRetryBaseline, { generate: existingAttempt.id });
const retriedImage = await runtime.executeForTest({ ...heldImage, iterationAdmissionPending: undefined });
assert.equal(retriedImage.status, "completed");
assert.equal(imageCalls, 1, "an explicit iteration retry must execute the failed image node once");
assert.equal(latest(imageChild.id).filter((attempt) => attempt.nodeId === "generate").at(-1).attempt, 2);
assert.deepEqual(records.get(completedItem.runId), completedBefore);
console.log("Canvas iteration image retry: prior failure guard, explicit resubmission, upstream reuse and completed siblings passed.");
import * as imageRequest from "../../src/lib/canvas/image-request.ts";
