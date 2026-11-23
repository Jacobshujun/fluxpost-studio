import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";
import os from "node:os";
import path from "node:path";
import ts from "typescript";
import { loadCanvasContract as load } from "./canvas-test-modules.mjs";

const require = createRequire(import.meta.url);
const contract = load("src/lib/canvas/reference-match-contract.ts");
const registry = load("src/lib/canvas/registry.ts");
const graphLib = load("src/lib/canvas/graph.ts");
const makeNode = (type, id, config = {}) => { const node = registry.createCanvasNode(type, id, { x: 0, y: 0 }); node.config = { ...node.config, ...config }; return node; };
const edge = (source, sourcePort, target, targetPort) => ({ id: `${source}-${sourcePort}-${target}-${targetPort}`, source, sourcePort, target, targetPort });
const match = makeNode("utility.reference-match", "match", { libraryCollectionId: "scope", includeDescendants: false, instruction: "使用 G6 方向盘" });
assert.deepEqual(contract.validateReferenceMatchConfig(match.config), []);
for (const config of [{ ...match.config, libraryCollectionId: "" }, { ...match.config, librarySmartFolderId: "smart" }, { ...match.config, maxReferences: 1.5 }, { ...match.config, maxReferences: 4 }, { ...match.config, includeDescendants: "false" }]) assert.ok(contract.validateReferenceMatchConfig(config).length);
assert.throws(() => contract.parseReferenceMatchJson("not JSON"), /JSON/);
assert.throws(() => contract.decodeReferenceMatchBrief({ subject: "a", requirements: [], searchTerms: [], rankingTerms: ["a"] }), /searchTerms/);
assert.throws(() => contract.decodeReferenceMatchBrief({ subject: "a", requirements: [], searchTerms: ["a", "a"], rankingTerms: ["a"] }), /重复/);
for (const ids of [["forged"], ["a", "a"], ["a", "b"]]) assert.throws(() => contract.decodeReferenceMatchSelection({ ids, reason: "reason" }, [{ id: "a" }, { id: "b" }], 1));
assert.deepEqual(contract.decodeReferenceMatchSelection({ ids: ["b"], reason: "第二张更接近" }, [{ id: "a" }, { id: "b" }], 1).ids, ["b"]);
assert.match(registry.getCanvasBypassRouting({ ...match, executionMode: "bypass" }, ["image", "instruction"]).error, /不能旁路/);
assert.equal(registry.getCanvasBatchBindableFields(match).find((field) => field.key === "instruction").adapter, "config-value");
assert.ok(!registry.getCanvasBatchBindableFields(match).some((field) => field.key === "libraryCollectionId"), "scope is not an image snapshot binding");

const portable = { nodes: [match], edges: [], viewport: { x: 0, y: 0, zoom: 1 } };
const files = load("src/lib/canvas/workflow-file.ts");
assert.deepEqual(files.parseCanvasWorkflowFile(JSON.stringify(files.createCanvasWorkflowFile("匹配", portable))).graph, portable);
const clipboard = load("src/lib/canvas/clipboard.ts");
const payload = clipboard.parseCanvasClipboardPayload(JSON.stringify(clipboard.createCanvasClipboardPayload(portable.nodes, [], ["match"])));
assert.deepEqual(clipboard.instantiateCanvasClipboardPayload(payload, { x: 1, y: 1 }, (kind, i) => `${kind}-${i}`).nodes[0].config, match.config);
const region = makeNode("utility.image-iterate", "region");
region.iteration.graph.nodes.push(match);
region.iteration.graph.edges.push(edge("iteration-item", "images", "match", "image"));
region.iteration.outputs = { images: { nodeId: "match", outputPort: "images" } };
assert.deepEqual(load("src/lib/canvas/iteration.ts").validateCanvasIteration(region, true), []);
const scheduler = compiled("src/lib/canvas/scheduler-v2.ts", Object.fromEntries(["graph", "registry", "source-video-contract", "video-loader", "content-collection", "iteration", "schedule-activation"].map((name) => [`./${name}`, load(`src/lib/canvas/${name}.ts`)])));
const parameters = [
  { id: "request", name: "匹配要求", scope: "child", valueType: "text", source: { mode: "manual", values: ["寻找公园场景"] }, expansion: "each", binding: { nodeId: "match", fieldKey: "instruction" } },
  { id: "quantity", name: "参考数量", scope: "child", valueType: "number", source: { mode: "manual", values: [2] }, expansion: "each", binding: { nodeId: "match", fieldKey: "maxReferences" } },
];
const bound = scheduler.applyCanvasScheduleV2Parameters(portable, parameters, { request: "寻找公园场景", quantity: 2 });
assert.equal(bound.nodes[0].config.instruction, "寻找公园场景");
assert.equal(bound.nodes[0].config.maxReferences, 2);
assert.equal(bound.nodes[0].config.includeDescendants, false);
assert.equal(portable.nodes[0].config.maxReferences, 1, "batch binding cannot mutate the source workflow");
const innerParameter = { ...parameters[0], binding: { nodeId: "region", innerNodeId: "match", fieldKey: "instruction" } };
assert.equal(scheduler.applyCanvasScheduleV2Parameters({ nodes: [region], edges: [] }, [innerParameter], { request: "内层场景" }).nodes[0].iteration.graph.nodes.find((item) => item.id === "match").config.instruction, "内层场景");

function compiled(file, imports, extra = "") {
  const output = ts.transpileModule(readFileSync(file, "utf8") + extra, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText;
  const mod = { exports: {} };
  Function("require", "module", "exports", output)((name) => {
    if (name.startsWith("node:")) return require(name);
    if (Object.hasOwn(imports, name)) return imports[name];
    throw new Error(`Unexpected dependency ${file}: ${name}`);
  }, mod, mod.exports);
  return mod.exports;
}
const service = compiled("src/lib/canvas/reference-match.ts", {
  "../config": { appConfig: {} }, "../library-assets": {}, "../library-thumbnails": {}, "../openai": {},
  "../database": {}, "../workspace-accounts": {},
  "../library-tags": load("src/lib/library-tags.ts"), "./reference-match-contract": contract,
});
const profile = { scenes: [], vehicleModels: ["G6"], vehicleColors: [], angles: [], people: "no", customTags: ["方向盘"] };
const asset = { id: "a", name: "G6方向盘.jpg", originalName: "G6方向盘.jpg", publicUrl: "https://fixture.invalid/original-a.jpg", sha256: "sha-a", updatedAt: "2026-11-17T00:00:00Z", effectiveTags: profile };
let mode = "ok", briefCalls = 0, visionCalls = 0;
const seenOriginals = [];
const deps = {
  modelIdentity: "fixture",
  list: async (_actor, filters) => ({ assets: filters.search ? [asset] : [] }),
  resolve: async (_actor, _filters, ids) => ids.map(() => asset),
  brief: async (_prompt, original) => { briefCalls += 1; seenOriginals.push(original); return { subject: "G6方向盘", requirements: ["G6"], searchTerms: ["方向盘"], rankingTerms: ["G6", "方向盘"] }; },
  vision: async (_prompt, images) => { visionCalls += 1; assert.ok(images.length <= 8); if (mode === "error") throw new Error("fixture vision failure"); return JSON.stringify({ ids: mode === "none" ? [] : [asset.id], reason: mode === "none" ? "侧面遮挡不合适" : "正面角度接近" }); },
  preview: async () => "data:image/webp;base64,Zml4dHVyZQ==", verifyOriginal: async () => {},
};

const records = new Map(), attempts = new Map(), providerCalls = [];
const clone = (value) => value === undefined ? value : structuredClone(value);
const db = {
  getCanvasScheduleFromDb: async () => ({ status: "running" }),
  getCanvasRunFromDb: async (id) => clone(records.get(id)),
  saveCanvasRunToDb: async (run) => { records.set(run.id, clone(run)); return clone(run); },
  listCanvasNodeRunsFromDb: async (id) => clone([...attempts.values()].filter((item) => item.runId === id)),
  saveCanvasNodeRunToDb: async (item) => { attempts.set(item.id, clone(item)); return clone(item); },
  saveCancelledCanvasNodeReceiptInDb: async () => {},
  getCanvasNodeRunFromDb: async (id) => clone(attempts.get(id)),
  iterateCanvasSuccessfulNodeRunsForNodeFromDb: async function* (workflowId, nodeId) {
    for (const item of attempts.values()) if (item.nodeId === nodeId && item.status === "completed" && records.get(item.runId)?.workflowId === workflowId) yield { run: clone(records.get(item.runId)), nodeRun: clone(item) };
  },
};
const executor = {
  CanvasNeedsConfigError: class extends Error {},
  resolveCanvasLiteralOutputs: (node) => node.type === "input.text" ? { text: { kind: "text", value: node.config.text } } : node.type === "input.images" ? { images: { kind: "images", items: node.config.urls.map((url) => ({ url })) } } : undefined,
  executeCanvasNode: async (context) => {
    if (["vehicle-process", "paint-process"].includes(context.node.id) && context.node.config.fixtureFailure) throw new Error(`fixture ${context.node.id} download failed`);
    if (Array.isArray(context.node.config.fixtureItems)) return { outputs: { images: { kind: "images", items: context.node.config.fixtureItems } } };
    if (context.node.type === "utility.reference-match") return service.matchCanvasReferences(context, deps);
    if (registry.getCanvasNodeDefinition(context.node.type, context.node.version)?.capability === "image_model") { providerCalls.push(context.node.id); return { outputs: { images: { kind: "images", items: [{ url: "/generated/mock.png" }] } } }; }
    if (context.node.type === "utility.image-transform") return { outputs: { images: context.inputs.images[0] } };
    if (context.node.type === "utility.switch-any") return { outputs: { value: load("src/lib/canvas/switch-any.ts").resolveCanvasSwitchValue(context.node, context.inputs).artifact } };
    return { outputs: executor.resolveCanvasLiteralOutputs(context.node) || {} };
  },
};
const runtime = compiled("src/lib/canvas/runs.ts", {
  "./input-validation": load("src/lib/canvas/input-validation.ts"), "./switch-any": load("src/lib/canvas/switch-any.ts"),
  "../database": db, "../activity-log": {}, "../workspace-ownership": { canAccessWorkspaceOwner: (actor, owner) => actor.id === owner },
  "../concurrency": { concurrencyConfig: { canvasRun: 0 } }, "../image-transport": { isImageNetworkUnavailableError: () => false }, "./image-request": imageRequest,
  "./executors": executor, "./layer-compose-contract": load("src/lib/canvas/layer-compose-contract.ts"), "./iteration": load("src/lib/canvas/iteration.ts"),
  "./seedance": {}, "./graph": graphLib, "./registry": registry, "./workflows": {},
  "./iteration-runtime": { executeCanvasIteration: async ({ node }) => node.frozenOutputs ? { outputs: node.frozenOutputs } : { failure: "Iteration incomplete: no matched references", outputs: {} } },
}, "\nexport { executeCanvasRun as executeForTest, runReadyNode as readyForTest, resolveCanvasRunPlan as planForTest };\n");
function makeGraph(intermediate = false) {
  const source = makeNode("input.images", "source", { urls: ["/media/original.png"] });
  const prompt = makeNode("input.text", "prompt", { text: "参考图库图片生成" });
  const generate = makeNode("model.gpt-image", "generate");
  const nodes = [source, prompt, clone(match), generate];
  const edges = [edge("source", "images", "match", "image"), edge("prompt", "text", "generate", "prompt"), edge("source", "images", "generate", "image_2")];
  if (intermediate) {
    nodes.push(makeNode("utility.image-transform", "transform"));
    edges.push(edge("match", "images", "transform", "images"), edge("transform", "images", "generate", "image_1"));
  } else edges.push(edge("match", "images", "generate", "image_1"));
  return { nodes, edges, viewport: { x: 0, y: 0, zoom: 1 } };
}
async function runGraph(id, graph, extra = {}) {
  const run = { id, workflowId: "fixture", workflowRevision: 1, ownerUserId: "owner", ownerDisplayName: "Owner", status: "queued", confirmation: {}, graphSnapshot: clone(graph), ...extra };
  records.set(id, clone(run));
  const result = await runtime.executeForTest(run);
  return { result, nodes: new Map((await db.listCanvasNodeRunsFromDb(id)).map((item) => [item.nodeId, item])) };
}
let success = await runGraph("success", makeGraph());
assert.equal(success.result.status, "completed");
assert.equal(success.nodes.get("generate").inputs.image_1[0].items[0].url, asset.publicUrl);
assert.equal(success.nodes.get("match").internalMetadata.referenceMatch.selection.ids[0], "a");
for (const intermediate of [false, true]) {
  mode = "none";
  const before = providerCalls.length;
  const failed = await runGraph(`none-${intermediate}`, makeGraph(intermediate));
  assert.equal(failed.nodes.get("match").status, "failed");
  assert.equal(failed.nodes.get("generate").status, "blocked");
  assert.equal(providerCalls.length, before, "an optional reference failure must make zero generation calls, including through intermediates");
  assert.match(failed.nodes.get("match").outputs.report.value, /无合适参考图/);
}
const independent = makeGraph();
independent.nodes.push(makeNode("model.gpt-image", "independent"));
independent.edges.push(edge("prompt", "text", "independent", "prompt"));
const separate = await runGraph("independent", independent);
assert.equal(separate.nodes.get("independent").status, "completed");
assert.equal(separate.nodes.get("generate").status, "blocked");

const switched = makeGraph();
switched.edges = switched.edges.filter((item) => !(item.target === "generate" && item.targetPort === "image_1"));
switched.nodes.push(makeNode("utility.switch-any", "switch", { index: 0 }));
switched.edges.push(edge("source", "images", "switch", "value0"), edge("match", "images", "switch", "value1"), edge("switch", "value", "generate", "image_1"));
assert.equal((await runGraph("unselected", switched)).nodes.get("generate").status, "completed", "a failed matcher in an unselected Switch Any branch is not a consumed dependency");
switched.nodes.find((item) => item.id === "switch").config.index = 1;
assert.equal((await runGraph("selected", switched)).nodes.get("generate").status, "blocked");

mode = "ok";
const isolatedPlan = await runtime.planForTest(makeGraph(), "fixture", ["generate"], "isolated", { id: "owner" });
assert.equal(isolatedPlan.blockers.length, 0);
const reused = await runGraph("isolated", makeGraph(), { steps: isolatedPlan.steps });
assert.equal(reused.nodes.get("match").status, "reused");
assert.equal(reused.nodes.get("generate").status, "completed");

// Real dispatcher checkpoint handling: fail after shortlist, then resume without regenerating the brief.
const retryRun = { id: "retry", workflowId: "fixture", ownerUserId: "owner", ownerDisplayName: "Owner", status: "queued", graphSnapshot: makeGraph() };
records.set(retryRun.id, clone(retryRun));
const inputs = { image: [{ kind: "images", items: [{ url: "/media/retry.png" }] }] };
mode = "error";
let retried = await runtime.readyForTest(retryRun, match, new Map(), inputs);
assert.equal(retried.nodeRun.status, "failed");
assert.equal(retried.nodeRun.internalMetadata.referenceMatch.candidates.length, 1);
const beforeBrief = briefCalls;
mode = "ok";
retried = await runtime.readyForTest(retryRun, match, new Map([["match", retried.nodeRun]]), inputs);
assert.equal(retried.nodeRun.status, "completed");
assert.equal(retried.nodeRun.attempt, 2);
assert.equal(briefCalls, beforeBrief);
const beforeVision = visionCalls;
await runtime.readyForTest(retryRun, match, new Map([["match", { ...retried.nodeRun, status: "running" }]]), inputs);
assert.equal(visionCalls, beforeVision, "persisted selection resumes without an additional visual call");

const parent = { ...records.get("success"), id: "parent" };
records.set(parent.id, parent);
for (let index = 0; index < 2; index += 1) {
  const child = makeGraph();
  child.nodes[0] = makeNode("input.iteration-item", "source");
  const url = `/media/item-${index}.png`;
  const result = await runGraph(`child-${index}`, child, { iterationContext: { parentRunId: "parent", regionNodeId: "region", itemId: `item-${index}`, index }, iterationInputs: { images: { kind: "images", items: [{ url }] } } });
  assert.equal(result.nodes.get("match").inputs.image[0].items[0].url, url);
  assert.equal(result.nodes.get("generate").status, "completed");
}
assert.ok(seenOriginals.includes("/media/item-0.png") && seenOriginals.includes("/media/item-1.png"));

const crowded = Array.from({ length: 12 }, (_, index) => ({ ...asset, id: `asset-${String(index).padStart(2, "0")}`, name: `G6方向盘 ${index}`, publicUrl: `https://fixture.invalid/${index}.jpg` }));
const crowdedDeps = {
  ...deps,
  list: async (_actor, filters) => ({ assets: filters.search ? crowded : [], nextCursor: filters.search ? "next" : undefined }),
  resolve: async (_actor, _scope, ids) => ids.map((id) => crowded.find((item) => item.id === id)),
  vision: async (_prompt, images) => { assert.equal(images.length, 8); return JSON.stringify({ ids: ["asset-01", "asset-02", "asset-03"], reason: "三张互补参考" }); },
};
const direct = { runId: "bounded", account: { id: "owner" }, node: { ...match, config: { ...match.config, maxReferences: 3 } }, inputs: { image: [{ kind: "images", items: [{ url: "/media/bounded.png" }] }] } };
const bounded = await service.matchCanvasReferences(direct, crowdedDeps);
assert.equal(bounded.outputs.images.items.length, 3);
assert.equal(bounded.internalMetadata.referenceMatch.candidates.length, 7);
assert.equal(bounded.internalMetadata.referenceMatch.truncated, true);
let noCandidateVision = 0;
const empty = await service.matchCanvasReferences(direct, { ...deps, list: async () => ({ assets: [] }), vision: async () => { noCandidateVision += 1; throw new Error("must not run"); } });
assert.match(empty.failure, /没有检索到候选/);
assert.equal(noCandidateVision, 0);
const missingOriginal = makeGraph();
missingOriginal.nodes.find((item) => item.id === "source").executionMode = "disabled";
const beforeMissingOriginal = briefCalls;
assert.equal((await runGraph("missing-original", missingOriginal)).nodes.get("match").status, "blocked");
assert.equal(briefCalls, beforeMissingOriginal, "a failed connected original cannot silently turn into text-only matching");
const regionGraph = makeGraph();
regionGraph.nodes = regionGraph.nodes.filter((item) => item.id !== "match");
regionGraph.nodes.push(clone(region));
regionGraph.edges = regionGraph.edges.filter((item) => item.source !== "match" && item.target !== "match");
regionGraph.edges.push(edge("source", "images", "region", "images"), edge("region", "images", "generate", "image_1"));
const beforeRegion = providerCalls.length;
assert.equal((await runGraph("failed-region", regionGraph)).nodes.get("generate").status, "blocked", "failed inner matching must not become an omitted optional reference at the outer region boundary");
assert.equal(providerCalls.length, beforeRegion);
regionGraph.nodes.find((item) => item.id === "region").frozenOutputs = { images: { kind: "images", items: [{ url: "/media/frozen.png" }] } };
assert.equal((await runGraph("frozen-region", regionGraph)).nodes.get("generate").status, "completed", "explicitly frozen region output retains its existing semantics");

function ordinaryReferenceGraph(vehicleFailure = false, paintFailure = false, type = "model.gpt-image") {
  const vehicle = makeNode("utility.image-transform", "vehicle-process", { fixtureFailure: vehicleFailure });
  vehicle.label = "车型图处理";
  const paint = makeNode("utility.image-transform", "paint-process", { fixtureFailure: paintFailure });
  paint.label = "车漆图处理";
  const generate = makeNode(type, "generate");
  if (type === "model.qwen-image") generate.config.endpoint = "https://fixture.invalid/generation";
  return {
    nodes: [makeNode("input.images", "source", { urls: ["/media/original.png"] }), makeNode("input.text", "prompt", { text: "按车型图改色" }), vehicle, paint, generate],
    edges: [edge("source", "images", vehicle.id, "images"), edge("source", "images", paint.id, "images"), edge("prompt", "text", "generate", "prompt"), edge(vehicle.id, "images", "generate", "image_1"), edge(paint.id, "images", "generate", "image_2")],
    viewport: { x: 0, y: 0, zoom: 1 },
  };
}
for (const [vehicleFailure, paintFailure] of [[true, false], [false, true], [true, true]]) {
  const before = providerCalls.length;
  const graph = ordinaryReferenceGraph(vehicleFailure, paintFailure);
  graph.nodes.find((node) => node.id === "generate").config.referenceUrls = ["https://fixture.invalid/extra.png"];
  const result = await runGraph(`ordinary-missing-${vehicleFailure}-${paintFailure}`, graph);
  assert.equal(result.nodes.get("generate").status, "blocked", "a failed connected reference must not become optional just because another reference is available");
  assert.match(result.nodes.get("generate").error, vehicleFailure ? /车型图处理.*image_1/ : /车漆图处理.*image_2/);
  assert.equal(providerCalls.length, before, "missing references must submit zero provider requests");
}
const ordinarySuccess = await runGraph("ordinary-complete", ordinaryReferenceGraph());
assert.equal(ordinarySuccess.nodes.get("generate").status, "completed");
assert.deepEqual(Object.keys(ordinarySuccess.nodes.get("generate").inputs).sort(), ["image_1", "image_2", "prompt"]);
for (const items of [[], [{ url: " " }], [{ url: "/media/valid.png" }, { url: "" }]]) {
  const graph = ordinaryReferenceGraph();
  graph.nodes.find((node) => node.id === "vehicle-process").config.fixtureItems = items;
  const before = providerCalls.length;
  assert.equal((await runGraph(`ordinary-empty-${items.length}`, graph)).nodes.get("generate").status, "blocked");
  assert.equal(providerCalls.length, before);
}
const textOnly = ordinaryReferenceGraph();
textOnly.edges = textOnly.edges.filter((item) => !item.targetPort.startsWith("image_"));
assert.equal((await runGraph("ordinary-text-only", textOnly)).nodes.get("generate").status, "completed");
const legacy = ordinaryReferenceGraph(true);
legacy.nodes.find((node) => node.id === "generate").version = 1;
legacy.edges.filter((item) => item.target === "generate" && item.targetPort.startsWith("image_")).forEach((item) => { item.targetPort = "references"; });
assert.equal((await runGraph("ordinary-legacy-missing", legacy)).nodes.get("generate").status, "blocked", "every edge of the legacy multi-input port is required");
const disabledReference = ordinaryReferenceGraph();
const disabledSource = makeNode("input.images", "disabled-source", { urls: ["/media/disabled.png"] });
disabledSource.executionMode = "disabled";
disabledReference.nodes.push(disabledSource);
disabledReference.edges.find((item) => item.target === "paint-process").source = disabledSource.id;
disabledReference.nodes.find((node) => node.id === "paint-process").executionMode = "disabled";
const beforeDisabled = providerCalls.length;
const disabledBatch = await runGraph("ordinary-disabled-batch", disabledReference, { batchContext: { schemaVersion: 2, scheduleId: "fixture-schedule", mainTaskId: "main", childTaskId: "child", phase: "child" } });
assert.equal(disabledBatch.nodes.get("paint-process").status, "disabled");
assert.equal(disabledBatch.nodes.get("generate").status, "completed", "a retained connection from a disabled node must not block the batch");
assert.deepEqual(Object.keys(disabledBatch.nodes.get("generate").inputs).sort(), ["image_1", "prompt"]);
assert.equal(providerCalls.length, beforeDisabled + 1);
const referenceSwitch = ordinaryReferenceGraph(true);
referenceSwitch.nodes.push(makeNode("utility.switch-any", "switch", { index: 0 }), makeNode("input.text", "index", { text: "0" }));
referenceSwitch.edges = referenceSwitch.edges.filter((item) => !(item.target === "generate" && item.targetPort === "image_1"));
referenceSwitch.edges.push(edge("source", "images", "switch", "value0"), edge("vehicle-process", "images", "switch", "value1"), edge("index", "text", "switch", "index"), edge("switch", "value", "generate", "image_1"));
assert.equal((await runGraph("ordinary-switch-unselected", referenceSwitch)).nodes.get("generate").status, "completed");
referenceSwitch.nodes.find((node) => node.id === "index").config.text = "1";
const beforeSelected = providerCalls.length;
assert.equal((await runGraph("ordinary-switch-selected", referenceSwitch)).nodes.get("generate").status, "blocked");
assert.equal(providerCalls.length, beforeSelected);
const mergedReference = ordinaryReferenceGraph(true);
mergedReference.nodes.push(makeNode("utility.image-transform", "merge"));
mergedReference.edges = mergedReference.edges.filter((item) => !(item.target === "generate" && item.targetPort === "image_1"));
mergedReference.edges.push(edge("source", "images", "merge", "images"), edge("vehicle-process", "images", "merge", "images"), edge("merge", "images", "generate", "image_1"));
const beforeMerged = providerCalls.length;
assert.equal((await runGraph("ordinary-merged-missing", mergedReference)).nodes.get("generate").status, "blocked", "a surviving image from an intermediate node cannot hide a failed connected reference");
assert.equal(providerCalls.length, beforeMerged);
mergedReference.nodes.find((node) => node.id === "vehicle-process").executionMode = "disabled";
assert.equal((await runGraph("ordinary-merged-disabled", mergedReference)).nodes.get("generate").status, "completed", "an active intermediate may provide only its enabled references");
assert.equal(providerCalls.length, beforeMerged + 1);
const bypassReference = ordinaryReferenceGraph();
bypassReference.nodes.find((node) => node.id === "vehicle-process").executionMode = "bypass";
assert.equal((await runGraph("ordinary-bypass", bypassReference)).nodes.get("generate").status, "completed");
const batchGraph = ordinaryReferenceGraph(true);
const beforeBatch = providerCalls.length;
const batchFailure = await runGraph("ordinary-batch", batchGraph, { batchContext: { schemaVersion: 2, scheduleId: "fixture-schedule", mainTaskId: "main", childTaskId: "child", phase: "child" } });
assert.equal(batchFailure.nodes.get("generate").status, "blocked");
assert.equal(batchFailure.nodes.get("paint-process").status, "completed", batchFailure.nodes.get("paint-process").error);
assert.equal(providerCalls.length, beforeBatch);
batchGraph.nodes.find((node) => node.id === "vehicle-process").config.fixtureFailure = false;
const repaired = await runGraph("ordinary-batch", batchGraph, { retryNodeIds: ["vehicle-process", "generate"] });
assert.equal(repaired.nodes.get("generate").status, "completed");
assert.equal(repaired.nodes.get("paint-process").attempt, 1, "scoped retry retains the successful reference");
assert.equal(providerCalls.length, beforeBatch + 1);
const innerGraph = ordinaryReferenceGraph(true);
innerGraph.nodes[0] = makeNode("input.iteration-item", "source");
const beforeInner = providerCalls.length;
assert.equal((await runGraph("ordinary-inner", innerGraph, { iterationContext: { parentRunId: "parent", regionNodeId: "region", itemId: "missing", index: 0 }, iterationInputs: { images: { kind: "images", items: [{ url: "/media/item.png" }] } } })).nodes.get("generate").status, "blocked");
assert.equal(providerCalls.length, beforeInner);
for (const type of ["model.wonder-image", "model.qwen-image", "model.gpt-image-each", "utility.image-iterate"]) {
  const graph = ordinaryReferenceGraph(true, false, type);
  const definition = registry.getCanvasNodeDefinition(type, graph.nodes.find((node) => node.id === "generate").version);
  const imagePorts = definition.inputs.filter((port) => port.kind === "images");
  graph.edges = graph.edges.filter((item) => item.source !== "paint-process" || item.target !== "generate");
  graph.edges = graph.edges.filter((item) => item.target !== "generate" || definition.inputs.some((port) => port.id === item.targetPort) || item.source === "vehicle-process");
  graph.edges.find((item) => item.source === "vehicle-process" && item.target === "generate").targetPort = imagePorts[0].id;
  const before = providerCalls.length;
  const result = await runGraph(`ordinary-other-${type}`, graph);
  assert.equal(result.nodes.get("generate").status, "blocked");
  assert.match(result.nodes.get("generate").error, /参考图未准备好.*车型图处理/);
  assert.equal(providerCalls.length, before);
}
for (const type of ["model.gpt-image-each", "utility.image-iterate"]) {
  const graph = ordinaryReferenceGraph(true, false, type);
  graph.edges = graph.edges.filter((item) => item.target !== "generate");
  graph.edges.push(edge("source", "images", "generate", "images"), edge("vehicle-process", "images", "generate", "references"));
  if (type === "model.gpt-image-each") graph.edges.push(edge("prompt", "text", "generate", "prompt"));
  const result = await runGraph(`ordinary-shared-${type}`, graph);
  assert.equal(result.nodes.get("generate").status, "blocked");
  assert.match(result.nodes.get("generate").error, /车型图处理.*references/);
}
const fixture = mkdtempSync(path.join(os.tmpdir(), "fluxpost-reference-match-"));
try {
  const result = spawnSync(process.execPath, ["node_modules/tsx/dist/cli.mjs", ".trellis/verification/canvas_reference_match_runtime_check.ts"], { env: { ...process.env, DATABASE_URL: "", FLUXPOST_REFERENCE_MATCH_FIXTURE: fixture }, encoding: "utf8" });
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  process.stdout.write(result.stdout);
} finally { rmSync(fixture, { recursive: true, force: true }); }
console.log("AI reference matching and connected references: contracts, candidate choice, missing/empty/disabled references, legacy edges, intermediate/Switch paths, image models, iteration, batch retry ordering, isolated reuse and checkpoint recovery passed.");
import * as imageRequest from "../../src/lib/canvas/image-request.ts";
