import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import vm from "node:vm";
import ts from "typescript";

const root = process.cwd();
const read = (relative) => readFileSync(path.join(root, relative), "utf8");
const requireText = (text, snippets, label) => {
  for (const snippet of snippets) assert.ok(text.includes(snippet), `${label} is missing ${snippet}`);
};
const compileFunctions = (source, names, returnName, scope = {}) => {
  const ast = ts.createSourceFile("canvas-page.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const declarations = names.map((name) => {
    const declaration = ast.statements.find((statement) => ts.isFunctionDeclaration(statement) && statement.name?.text === name);
    assert.ok(declaration, `source is missing function ${name}`);
    return declaration.getText(ast).replace(/^export\s+/, "");
  });
  const output = ts.transpileModule(declarations.join("\n"), {
    compilerOptions: { module: ts.ModuleKind.None, target: ts.ScriptTarget.ES2022 },
    fileName: "canvas-page.tsx",
  }).outputText;
  const keys = Object.keys(scope);
  return Function(...keys, `${output}\nreturn ${returnName};`)(...keys.map((key) => scope[key]));
};
const compileFunction = (source, name, scope = {}) => compileFunctions(source, [name], name, scope);
const loadTsModule = (relativePath, requireMap = {}, sandboxExtras = {}) => {
  const sourcePath = path.join(root, relativePath);
  const output = ts.transpileModule(read(relativePath), {
    compilerOptions: { esModuleInterop: true, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    fileName: sourcePath,
  }).outputText;
  const cjsModule = { exports: {} };
  const sandbox = {
    Buffer,
    URL,
    console,
    process,
    module: cjsModule,
    exports: cjsModule.exports,
    setTimeout,
    clearTimeout,
    structuredClone,
    ...sandboxExtras,
    require: (name) => {
      if (Object.hasOwn(requireMap, name)) return requireMap[name];
      if (name === "./video-encoding") return loadTsModule("src/lib/canvas/video-encoding.ts", {});
      if (name.startsWith("node:")) return createRequire(import.meta.url)(name);
      throw new Error(`Unexpected import in ${relativePath}: ${name}`);
    },
  };
  vm.runInNewContext(output, sandbox, { filename: sourcePath });
  return cjsModule.exports;
};

const packageJson = JSON.parse(read("package.json"));
assert.equal(packageJson.dependencies["@xyflow/react"], "^12.11.2");
const canvasTypes = read("src/lib/canvas/types.ts");
assert.ok(canvasTypes.includes('export type CanvasArtifactKind = "text" | "images" | "audios" | "videos" | "socialPost" | "publishJobRef";'), "display-any must use explicit artifact kinds and never add a wildcard artifact kind");
assert.ok(canvasTypes.includes('export type CanvasPortKind = CanvasArtifactKind | "any" | "visual";'), "wildcard and visual compatibility must stay isolated to port definitions");
requireText(canvasTypes, [
  'phase: "shared" | "child" | "aggregate";',
  "sharedOutputs?: CanvasScheduleV2SharedOutput[];",
  "export type CanvasScheduleV2SharedArtifact = CanvasScheduleV2SharedOutput & {",
  "sharedRunId?: string;",
  "sharedStatus?: CanvasScheduleTaskStatus;",
  "sharedArtifacts?: CanvasScheduleV2SharedArtifact[];",
  "sharedError?: string;",
], "Canvas shared-stage type contracts");
const areCanvasPortKindsCompatibleForUi = compileFunction(canvasTypes, "areCanvasPortKindsCompatible");

const temp = mkdtempSync(path.join(tmpdir(), "fluxpost-canvas-check-"));
try {
  writeFileSync(path.join(temp, "image-model-options.js"), ts.transpileModule(read("src/lib/image-model-options.ts"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText);
  writeFileSync(path.join(temp, "toapis-image-api.js"), `exports.toApisImageResolutions=['1k','2k','4k']; exports.toApisImageRatios = ${JSON.stringify(["1:1", "3:2", "2:3", "4:3", "3:4", "5:4", "4:5", "16:9", "9:16", "2:1", "1:2", "21:9", "9:21"])}; exports.toApis4kImageRatios = ${JSON.stringify(["16:9", "9:16", "2:1", "1:2", "21:9", "9:21"])};`, "utf8");
  writeFileSync(path.join(temp, "feishu-publish-mode.js"), "exports.feishuPublishModeOptions=[{value:'full',label:'完整写入'},{value:'text',label:'仅标题与正文'},{value:'media',label:'仅图片与视频'}];exports.normalizeFeishuPublishMode=(value)=>value===undefined?'full':['full','text','media'].includes(value)?value:(()=>{throw new Error('invalid mode')})();", "utf8");
  writeFileSync(path.join(temp, "wonder-image-contract.js"), ts.transpileModule(read("src/lib/wonder-image-contract.ts"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText);
  for (const name of ["reference-match-contract", "layer-compose-contract", "image-process-contract", "types", "node-utils", "source-video-contract", "video-loader", "content-collection", "save-images", "seedance-references", "subtitle-style", "subtitle-editor", "switch-any", "input-validation", "registry", "graph", "iteration", "serialization", "clipboard", "workflow-file", "editor-commands"]) {
    const source = read(`src/lib/canvas/${name}.ts`).replace('"../toapis-image-api"', '"./toapis-image-api"').replace('"../feishu-publish-mode"', '"./feishu-publish-mode"').replace('"../image-model-options"', '"./image-model-options"').replace('"../wonder-image-contract"', '"./wonder-image-contract"');
    const output = ts.transpileModule(source, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
      fileName: `${name}.ts`,
    }).outputText;
    writeFileSync(path.join(temp, `${name}.js`), output, "utf8");
  }
  const require = createRequire(import.meta.url);
  const { canvasTextConcatenatePortIds, canvasNodeDefinitions, createCanvasNode, getCanvasBypassRouting, getCanvasNodeDefinition, getCanvasNodeExecutionMode, getCanvasVisibleInputPorts, upgradeCanvasGraph, upgradeCanvasNode, validateCanvasNodeConfig, normalizeUrlList } = require(path.join(temp, "registry.js"));
  const { validateCanvasGraph, validateCanvasGraphForPersistence, buildCanvasRunPlan } = require(path.join(temp, "graph.js"));
  const { createCanvasClipboardPayload, instantiateCanvasClipboardPayload, parseCanvasClipboardPayload, prepareCanvasClipboardPaste } = require(path.join(temp, "clipboard.js"));
  const { createCanvasWorkflowFile, parseCanvasWorkflowFile, canvasWorkflowFileName, CANVAS_WORKFLOW_FILE_MAX_BYTES } = require(path.join(temp, "workflow-file.js"));
  const { areCanvasPortKindsCompatible, CANVAS_GRAPH_LIMITS, CANVAS_NODE_SIZE_LIMITS } = require(path.join(temp, "types.js"));
  const seedanceReferences = require(path.join(temp, "seedance-references.js"));
  const nodeUtils = require(path.join(temp, "node-utils.js"));
  assert.equal(getCanvasNodeDefinition("input.images")?.label, "图片", "image input node should use the concise label");
  assert.equal(getCanvasNodeDefinition("model.gpt-image")?.version, 2, "new GPT image nodes must use v2");
  assert.equal(getCanvasNodeDefinition("model.gpt-image", 1)?.version, 1, "legacy GPT image snapshots must remain resolvable");
  const orderedImageNode = { id: "ordered", type: "model.gpt-image", version: 2, position: { x: 400, y: 0 }, config: { ...getCanvasNodeDefinition("model.gpt-image").defaultConfig } };
  const { decodeCanvasGraph } = require(path.join(temp, "serialization.js"));

  {
  const { createCanvasGroup, canvasGroupMembers, toggleCanvasNodeModes } = require(path.join(temp, "editor-commands.js"));
  const { createCanvasIterationDefinition, canvasIterationExecutionDefinition } = require(path.join(temp, "iteration.js"));
  const rectangles = [{ id: "a", position: { x: 40, y: 70 }, width: 280, height: 180 }, { id: "b", position: { x: 400, y: 70 }, width: 280, height: 200 }];
  const frame = createCanvasGroup("frame", rectangles);
  assert.deepEqual(canvasGroupMembers(frame, rectangles), ["a", "b"]);
  assert.deepEqual(canvasGroupMembers(frame, [...rectangles, { id: "partial", position: { x: frame.position.x - 1, y: 70 }, width: 30, height: 40 }]), ["a", "b"], "partial overlap must not join spatial group");
  assert.deepEqual(canvasGroupMembers(frame, rectangles.map((entry) => ({ ...entry, position: { x: entry.position.x + 1000, y: entry.position.y } }))), [], "dragging nodes outside leaves group");
  const previewNode = { id: "a", type: "utility.image-preview", version: 1, position: rectangles[0].position, config: {} };
  const bypassNode = { ...previewNode, id: "b", position: rectangles[1].position, executionMode: "bypass" };
  const protectedNode = { ...previewNode, id: "root", type: "input.iteration-item" };
  const textNode = { ...previewNode, id: "text", type: "input.text", config: { text: "hello" } };
  const toggled = toggleCanvasNodeModes([previewNode, bypassNode, protectedNode, textNode], ["a", "b", "root", "text"], "bypass");
  assert.deepEqual(toggled.nodes.map((node) => node.executionMode), ["bypass", "enabled", "bypass", "bypass"]);
  assert.deepEqual(toggled.skipped, []);
  assert.deepEqual(toggleCanvasNodeModes([previewNode, { ...bypassNode, executionMode: "disabled" }, protectedNode], ["a", "b", "root"], "disabled").nodes.map((node) => node.executionMode), ["disabled", "enabled", "disabled"]);
  const groupedGraph = { nodes: [previewNode, bypassNode], edges: [], viewport: { x: 0, y: 0, zoom: 1 }, groups: [frame] };
  assert.deepEqual(decodeCanvasGraph(groupedGraph), groupedGraph);
  assert.deepEqual(parseCanvasWorkflowFile(JSON.stringify(createCanvasWorkflowFile("groups", groupedGraph))).graph.groups, [frame]);
  const copiedGroup = createCanvasClipboardPayload(groupedGraph.nodes, [], ["a", "b"], [frame]);
  assert.deepEqual(parseCanvasClipboardPayload(JSON.stringify(copiedGroup)).groups, [frame]);
  const pastedGroup = prepareCanvasClipboardPaste(groupedGraph, copiedGroup, { x: 900, y: 900 }, (kind, index) => `${kind}-copy-${index}`);
  assert.equal(pastedGroup.groups[0].id, "group-copy-0");
  assert.deepEqual(pastedGroup.groups[0].position, { x: 900, y: 900 });
  assert.equal(pastedGroup.nodes[0].position.x - pastedGroup.groups[0].position.x, previewNode.position.x - frame.position.x);
  assert.equal(createCanvasClipboardPayload(groupedGraph.nodes, [], ["a"]).groups, undefined);
  for (const groups of [[{ ...frame, color: "red;bad" }], [{ ...frame, size: { width: -1, height: 100 } }], [frame, frame]]) assert.throws(() => decodeCanvasGraph({ ...groupedGraph, groups }));
  assert.deepEqual(buildCanvasRunPlan({ ...groupedGraph, nodes: [textNode] }), buildCanvasRunPlan({ ...groupedGraph, nodes: [textNode], groups: [] }), "groups never participate in execution planning");
  const definition = createCanvasIterationDefinition();
  assert.equal(JSON.stringify(canvasIterationExecutionDefinition(definition)), JSON.stringify(definition), "old fingerprints must retain key order and bytes");
  definition.graph.groups = [frame];
  const regionNode = { id: "region-groups", type: "utility.image-iterate", version: 1, position: { x: 0, y: 0 }, config: { concurrency: 4, failurePolicy: "all" }, iteration: definition };
  assert.deepEqual(decodeCanvasGraph({ ...groupedGraph, nodes: [regionNode] }).nodes[0].iteration.graph.groups, [frame]);
  const nestedCopy = instantiateCanvasClipboardPayload(createCanvasClipboardPayload([regionNode], [], [regionNode.id]), { x: 0, y: 0 }, (kind, index) => `${kind}-inner-${index}`);
  assert.notEqual(nestedCopy.nodes[0].iteration.graph.groups[0].id, frame.id);
  const executionDefinition = canvasIterationExecutionDefinition(definition);
  definition.graph.groups[0].title = "Renamed layout";
  assert.deepEqual(canvasIterationExecutionDefinition(definition), executionDefinition);
  }

  const maskTemplate = { id: "template", shape: "rectangle", mode: "image", imageSource: "input", x: 0, y: 0, width: 1, height: 1, opacity: 1, color: "#000000" };
  const maskGraph = {
    viewport: { x: 0, y: 0, zoom: 1 },
    nodes: [
      { id: "video", type: "input.videos", version: 1, position: { x: 0, y: 0 }, config: { urls: ["https://fixture.invalid/source.mp4"] } },
      { id: "template", type: "input.images", version: 1, position: { x: 0, y: 200 }, config: { urls: ["https://fixture.invalid/template.png"] } },
      { id: "mask", type: "utility.media-mask", version: 1, position: { x: 400, y: 0 }, config: { mask: { protocolVersion: 1, regions: [maskTemplate] } } },
    ],
    edges: [
      { id: "base", source: "video", sourcePort: "videos", target: "mask", targetPort: "videos" },
      { id: "overlay", source: "template", sourcePort: "images", target: "mask", targetPort: "overlayImages" },
    ],
  };
  assert.equal(validateCanvasGraph(maskGraph).valid, true, "base video and template image are separate inputs");
  const maskRoundTrip = parseCanvasWorkflowFile(JSON.stringify(createCanvasWorkflowFile("Alpha template", maskGraph))).graph;
  assert.equal(maskRoundTrip.nodes[2].config.mask.regions[0].imageSource, "input");
  assert.equal(maskRoundTrip.edges[1].targetPort, "overlayImages");
  assert.equal(decodeCanvasGraph(JSON.parse(JSON.stringify(maskGraph))).nodes[2].config.mask.regions[0].imageSource, "input");
  const missingTemplateGraph = { ...maskGraph, edges: maskGraph.edges.slice(0, 1) };
  assert.equal(validateCanvasGraphForPersistence(missingTemplateGraph).valid, true, "incomplete template drafts remain saveable");
  assert.match(validateCanvasGraph(missingTemplateGraph).errors.join(" "), /requires input/);
  assert.match(validateCanvasGraph({ ...maskGraph, edges: [...maskGraph.edges, { ...maskGraph.edges[1], id: "duplicate-template" }] }).errors.join(" "), /accepts one connection/);
  const { imageModelPresets } = require(path.join(temp, "image-model-options.js"));
  for (const model of [...imageModelPresets.map((preset) => preset.model), "custom/Future-Model:Exact-ID"]) {
    const graph = { nodes: [{ ...orderedImageNode, config: { ...orderedImageNode.config, model: `  ${model}  `, toApisRequestFormat: "pixels" } }, { ...orderedImageNode, id: "unchanged" }], edges: [], viewport: { x: 0, y: 0, zoom: 1 } };
    const restored = decodeCanvasGraph(JSON.parse(JSON.stringify(graph)));
    assert.equal(restored.nodes[0].config.model, model);
    assert.equal(restored.nodes[0].config.toApisRequestFormat, "pixels");
    assert.equal(restored.nodes[1].config.model, undefined);
    const payload = parseCanvasClipboardPayload(JSON.stringify(createCanvasClipboardPayload(restored.nodes, [], ["ordered"])));
    const copied = instantiateCanvasClipboardPayload(payload, { x: 0, y: 0 }, (_kind, index) => `copy-${index}`);
    assert.equal(copied.nodes[0].config.model, model);
    copied.nodes[0].config.model = "changed-copy";
    assert.equal(restored.nodes[0].config.model, model);
    assert.equal(upgradeCanvasNode({ ...restored.nodes[0], version: 1 }).config.model, model);
    assert.throws(() => decodeCanvasGraph({ ...graph, nodes: [{ ...orderedImageNode, config: { model: "  " } }] }), /不能为空/);
  }
  const visibleIds = (connected) => getCanvasVisibleInputPorts(orderedImageNode, connected).map((port) => port.id);
  assert.deepEqual(visibleIds([]), ["prompt", "image_1"]);
  assert.deepEqual(visibleIds(["image_1"]), ["prompt", "image_1", "image_2"]);
  assert.deepEqual(visibleIds(["image_2"]), ["prompt", "image_1", "image_2", "image_3"], "Deleting the first edge must not rename remaining ports.");
  assert.deepEqual(visibleIds(["references"]), ["prompt", "references", "image_1"]);
  assert.equal(visibleIds(["image_16"]).length, 17, "Port expansion stops at 16.");
  const orderedImageGraph = { nodes: [
    { id: "source", type: "input.images", version: 1, position: { x: 0, y: 0 }, config: { urls: ["https://example.test/image.png"] } },
    { id: "prompt", type: "input.text", version: 1, position: { x: 0, y: 100 }, config: { text: "Generate" } },
    orderedImageNode,
  ], edges: [
    { id: "second", source: "source", sourcePort: "images", target: "ordered", targetPort: "image_2" },
    { id: "first", source: "source", sourcePort: "images", target: "ordered", targetPort: "image_1" },
    { id: "prompt-edge", source: "prompt", sourcePort: "text", target: "ordered", targetPort: "prompt" },
  ], viewport: { x: 0, y: 0, zoom: 1 } };
  assert.equal(validateCanvasGraph(orderedImageGraph).valid, true);
  const roundTripImages = parseCanvasWorkflowFile(JSON.stringify(createCanvasWorkflowFile("Ordered", orderedImageGraph))).graph;
  assert.deepEqual(roundTripImages.edges.map((edge) => edge.targetPort), ["image_2", "image_1", "prompt"]);
  const duplicateImageGraph = structuredClone(orderedImageGraph);
  duplicateImageGraph.edges.push({ ...duplicateImageGraph.edges[0], id: "duplicate" });
  assert.match(validateCanvasGraphForPersistence(duplicateImageGraph).errors.join(" "), /accepts one connection/);
  const imageBypassGraph = structuredClone(orderedImageGraph);
  imageBypassGraph.nodes[2].executionMode = "bypass";
  imageBypassGraph.edges = imageBypassGraph.edges.filter((edge) => edge.targetPort !== "prompt");
  assert.equal(validateCanvasGraph(imageBypassGraph).valid, true);
  assert.equal(buildCanvasRunPlan(imageBypassGraph).steps.find((step) => step.nodeId === "ordered").action, "bypass");
  imageBypassGraph.nodes[0].executionMode = "disabled";
  assert.equal(buildCanvasRunPlan(imageBypassGraph).steps.find((step) => step.nodeId === "ordered").action, "blocked");
  assert.equal(getCanvasNodeDefinition("model.gpt-vision")?.inputs.find((port) => port.id === "instruction")?.label, "用户提示词", "vision prompt input must be presented as authoritative user text");
  assert.equal(getCanvasNodeDefinition("model.seedance")?.version, 1, "Seedance 2.5 must preserve the saved Canvas node version");
  assert.equal(getCanvasNodeDefinition("model.seedance")?.label, "Seedance 2.5");
  assert.deepEqual(getCanvasNodeDefinition("model.seedance")?.fields.map((field) => field.key), ["duration", "ratio", "resolution", "generateAudio", "watermark", "complianceRisk"]);
  assert.deepEqual(getCanvasNodeDefinition("model.seedance")?.defaultConfig, {
    prompt: "",
    referenceUrls: [],
    mentionIds: [],
    mentionUrls: [],
    duration: 8,
    ratio: "9:16",
    resolution: "720p",
    generateAudio: true,
    watermark: true,
    complianceRisk: "low",
  });
  const legacySeedance = {
    id: "legacy-seedance",
    type: "model.seedance",
    version: 1,
    position: { x: 0, y: 0 },
    config: { duration: 8, ratio: "9:16", resolution: "720p", modelVersion: "seedance2.0_vip", complianceRisk: "low" },
  };
  assert.equal(upgradeCanvasNode(legacySeedance).version, 1, "legacy Dreamina-backed Seedance nodes must remain readable");
  assert.equal(getCanvasNodeDefinition("model.seedance")?.inputs.find((port) => port.id === "prompt")?.required, undefined, "Seedance local Prompt must make the upstream Prompt port optional");
  const personMarker = seedanceReferences.seedanceMentionMarker("person-ref");
  const carMarker = seedanceReferences.seedanceMentionMarker("car-ref");
  const resolvedMentions = seedanceReferences.resolveSeedanceInput({
    prompt: `让${personMarker}驾驶${carMarker}`,
    referenceUrls: ["https://example.test/person.jpg"],
    mentionIds: ["person-ref", "car-ref"],
    mentionUrls: ["https://example.test/person.jpg", "https://example.test/car.jpg"],
  }, [], ["https://example.test/dynamic.jpg", "https://example.test/car.jpg"]);
  assert.deepEqual(resolvedMentions, {
    prompt: "让图片1驾驶图片2",
    images: ["https://example.test/person.jpg", "https://example.test/car.jpg", "https://example.test/dynamic.jpg"],
    promptSource: "node",
  }, "Seedance mentioned fixed images must precede unmentioned dynamic images and serialize to official ordinals");
  assert.deepEqual(seedanceReferences.parseSeedancePromptDocument(`前${personMarker}后`), [
    { kind: "text", value: "前" },
    { kind: "mention", id: "person-ref" },
    { kind: "text", value: "后" },
  ]);
  assert.throws(() => seedanceReferences.resolveSeedanceInput({
    prompt: personMarker,
    mentionIds: ["person-ref"],
    mentionUrls: ["https://example.test/removed.jpg"],
  }, [], ["https://example.test/other.jpg"]), /removed image/i, "deleted Seedance mentions must not silently rebind");
  assert.throws(() => seedanceReferences.resolveSeedanceInput({ prompt: "节点 Prompt" }, [{ kind: "text", value: "上游 Prompt" }], []), /at the same time/i);
  assert.deepEqual(seedanceReferences.resolveSeedanceInput({}, [{ kind: "text", value: "旧工作流 Prompt" }], ["https://example.test/legacy.jpg"]), {
    prompt: "旧工作流 Prompt",
    images: ["https://example.test/legacy.jpg"],
    promptSource: "upstream",
  }, "legacy upstream-only Seedance nodes must retain their behavior");
  const fixedReferenceGraph = {
    nodes: [
      { id: "seedance", type: "model.seedance", version: 1, position: { x: 0, y: 0 }, config: { referenceUrls: ["https://example.test/direct.jpg"] } },
      { id: "static", type: "input.images", version: 1, position: { x: 0, y: 0 }, config: { urls: ["https://example.test/static.jpg"] } },
      { id: "dynamic", type: "model.gpt-image", version: 2, position: { x: 0, y: 0 }, config: {} },
    ],
    edges: [
      { id: "static-edge", source: "static", sourcePort: "images", target: "seedance", targetPort: "images" },
      { id: "dynamic-edge", source: "dynamic", sourcePort: "images", target: "seedance", targetPort: "images" },
    ],
    viewport: { x: 0, y: 0, zoom: 1 },
  };
  assert.deepEqual(seedanceReferences.resolveSeedanceFixedReferences(fixedReferenceGraph, "seedance").map((item) => item.url), [
    "https://example.test/direct.jpg",
    "https://example.test/static.jpg",
  ], "Seedance authoring references must exclude dynamic model outputs");
  const fixedReferences = seedanceReferences.resolveSeedanceFixedReferences(fixedReferenceGraph, "seedance");
  assert.deepEqual(seedanceReferences.orderSeedanceFixedReferences({
    prompt: seedanceReferences.seedanceMentionMarker("static-ref"),
    referenceUrls: ["https://example.test/direct.jpg"],
    mentionIds: ["static-ref"],
    mentionUrls: ["https://example.test/static.jpg"],
  }, fixedReferences).map((item) => item.url), [
    "https://example.test/direct.jpg",
    "https://example.test/static.jpg",
  ], "Seedance Inspector numbering must use the same direct-first order as provider serialization");
  assert.throws(() => seedanceReferences.resolveSeedanceInput({ prompt: "字".repeat(2001) }, [], []), /2000 characters/i, "Seedance local Prompt length must be validated before the provider adapter");
  assert.deepEqual(getCanvasNodeDefinition("compose.social-post")?.inputs.map((port) => `${port.id}:${port.kind}`), ["title:text", "body:text", "vehicle:text", "images:images", "videos:videos"], "content composition must accept vehicle text from an upstream node");
  assert.ok(!getCanvasNodeDefinition("compose.social-post")?.fields.some((field) => field.key === "vehicle"), "new content composition nodes must not edit vehicle text in node config");
  assert.deepEqual(getCanvasNodeDefinition("compose.social-post")?.fields.map((field) => `${field.key}:${field.kind}`), ["fallbackTitle:text", "requireReview:boolean"]);
  assert.deepEqual(getCanvasNodeDefinition("compose.social-post")?.defaultConfig, { fallbackTitle: "画布生成内容", requireReview: true });
  assert.equal(getCanvasNodeDefinition("publish.feishu")?.version, 2, "new Feishu publish nodes must use v2");
  assert.equal(getCanvasNodeDefinition("publish.feishu", 1)?.version, 1, "legacy Feishu publish snapshots must remain resolvable");
  assert.deepEqual(getCanvasNodeDefinition("publish.feishu")?.defaultConfig, { publishMode: "full" });
  assert.match(validateCanvasNodeConfig("publish.feishu", { publishMode: "bad" }, 2).join(" "), /invalid mode/i);
  assert.equal(validateCanvasNodeConfig("publish.feishu", { publishMode: "media" }, 2).length, 0);
  const upgradedFeishu = upgradeCanvasNode({ id: "publish", type: "publish.feishu", version: 1, position: { x: 0, y: 0 }, config: {} });
  assert.equal(upgradedFeishu.version, 2);
  assert.equal(upgradedFeishu.config.publishMode, "full");
  assert.equal(getCanvasNodeDefinition("utility.text-split")?.version, 2, "new text split nodes must use v2");
  assert.equal(getCanvasNodeDefinition("utility.text-split")?.label, "文本分割", "text split must use the confirmed node name");
  assert.deepEqual(getCanvasNodeDefinition("utility.text-split")?.outputs.map((port) => port.label), ["标题", "正文"]);
  assert.equal(getCanvasNodeDefinition("utility.text-split", 1)?.label, "文本拆分", "legacy text split snapshots must retain the v1 definition");
  assert.deepEqual(getCanvasNodeDefinition("utility.text-concatenate"), {
    type: "utility.text-concatenate",
    version: 1,
    label: "文本拼接",
    description: "按接口编号拼接最多 16 路文本，连接后自动展开下一路。",
    category: "utility",
    icon: "Combine",
    color: "#16a34a",
    inputs: Array.from("abcdefghijklmnop", (letter, index) => ({ id: `text_${letter}`, label: `文本 ${index + 1}`, kind: "text" })),
    outputs: [{ id: "text", label: "文字", kind: "text" }],
    fields: [
      { key: "delimiter", label: "分隔符", kind: "text", placeholder: "例如：\\n" },
      { key: "clean_whitespace", label: "清理首尾空白", kind: "boolean" },
    ],
    defaultConfig: { delimiter: ", ", clean_whitespace: false },
  }, "text concatenate must retain the WAS-compatible v1 contract");
  assert.deepEqual(getCanvasNodeDefinition("utility.image-preview")?.bypass, { inputPort: "images", outputPort: "images" }, "image preview must declare explicit image passthrough");
  assert.equal(getCanvasNodeDefinition("utility.image-preview")?.passiveSink, true, "image preview must retain passive sink behavior");
  const saveImagesDefinition = getCanvasNodeDefinition("utility.save-images");
  assert.equal(saveImagesDefinition?.version, 1, "save-images must use the additive v1 contract");
  assert.equal(saveImagesDefinition?.label, "保存图片");
  assert.deepEqual(saveImagesDefinition?.inputs, [{ id: "images", label: "图片", kind: "images", required: true, multiple: true }]);
  assert.deepEqual(saveImagesDefinition?.outputs, [], "save-images must remain a terminal node");
  assert.deepEqual(saveImagesDefinition?.fields.map((field) => field.key), ["filenamePrefix", "outputFolder"]);
  assert.deepEqual(saveImagesDefinition?.defaultConfig, { filenamePrefix: "FluxPost" });
  assert.equal(saveImagesDefinition?.passiveSink, true, "save-images must follow selected image producers automatically");
  assert.equal(saveImagesDefinition?.bypass, undefined, "outputless sink bypass must not invent an output-port mapping");
  const saveFolderGraph = { viewport: { x: 0, y: 0, zoom: 1 }, nodes: [{ id: "save-folder", type: "utility.save-images", version: 1, position: { x: 0, y: 0 }, config: { filenamePrefix: "车型", outputFolder: "D:\\图片 输出" } }], edges: [] };
  assert.equal(parseCanvasWorkflowFile(JSON.stringify(createCanvasWorkflowFile("本地保存", saveFolderGraph))).graph.nodes[0].config.outputFolder, "D:\\图片 输出");
  assert.equal(validateCanvasNodeConfig("utility.save-images", saveFolderGraph.nodes[0].config, 1).length, 0);
  assert.ok(validateCanvasNodeConfig("utility.save-images", { filenamePrefix: "车型", outputFolder: "D:relative" }, 1).length);
  assert.deepEqual(getCanvasNodeDefinition("utility.prompt-switch")?.inputs.map((port) => port.id), ["input1", "input2", "input3"], "prompt switch must expose three ordinal inputs");
  assert.deepEqual(getCanvasNodeDefinition("utility.prompt-switch")?.inputs.map((port) => port.label), ["输入 1", "输入 2", "输入 3"]);
  assert.deepEqual(getCanvasNodeDefinition("utility.prompt-switch")?.defaultConfig, { selectedInput: "1" });
  assert.deepEqual(getCanvasNodeDefinition("utility.prompt-switch", 1)?.inputs.map((port) => port.id), ["scene", "sceneModification", "scenePerson"], "legacy prompt switch snapshots must remain resolvable");
  assert.deepEqual(getCanvasNodeDefinition("utility.display-any"), {
    type: "utility.display-any",
    version: 1,
    label: "展示任何",
    description: "展示任意上游节点的输出内容。",
    category: "utility",
    icon: "Eye",
    color: "#7c3aed",
    inputs: [{ id: "value", label: "任意", kind: "any", required: true }],
    outputs: [],
    fields: [],
    defaultConfig: {},
    passiveSink: true,
  }, "display-any must be a passive, outputless wildcard sink");
  for (const kind of ["text", "images", "audios", "videos", "socialPost", "publishJobRef"]) {
    assert.equal(areCanvasPortKindsCompatible(kind, "any"), true, `${kind} output must connect to an any input`);
    assert.equal(areCanvasPortKindsCompatible(kind, kind), true, `${kind} must retain exact compatibility`);
  }
  assert.equal(areCanvasPortKindsCompatible("any", "text"), true, "polymorphic outputs defer concrete type checking to runtime");
  assert.equal(areCanvasPortKindsCompatible("images", "visual"), true, "image outputs must connect to visual inputs");
  assert.equal(areCanvasPortKindsCompatible("videos", "visual"), true, "video outputs must connect to visual inputs");
  assert.equal(areCanvasPortKindsCompatible("text", "visual"), false, "text outputs must not connect to visual inputs");
  assert.equal(areCanvasPortKindsCompatible("visual", "videos"), false, "visual must remain input-only");
  assert.equal(areCanvasPortKindsCompatible("text", "images"), false, "existing mismatched types must stay incompatible");
  const commonNodeContracts = {
    "input.content-pool": { inputs: [], outputs: ["title:text", "body:text", "source:text", "images:images", "videos:videos"] },
    "input.library-images": { inputs: [], outputs: ["images:images"] },
    "utility.prompt-template": { inputs: ["values:text"], outputs: ["text:text"] },
    "utility.text-concatenate": { inputs: Array.from("abcdefghijklmnop", (letter) => `text_${letter}:text`), outputs: ["text:text"] },
    "utility.text-split": { inputs: ["text:text"], outputs: ["head:text", "tail:text"] },
    "model.gpt-vision": { inputs: ["images:images", "instruction:text"], outputs: ["text:text"] },
    "utility.image-select": { inputs: ["images:images"], outputs: ["images:images"] },
    "utility.image-transform": { inputs: ["images:images"], outputs: ["images:images"] },
    "utility.video-frames": { inputs: ["videos:videos"], outputs: ["images:images"] },
    "utility.save-images": { inputs: ["images:images"], outputs: [] },
    "utility.display-any": { inputs: ["value:any"], outputs: [] },
    "input.source-video": { inputs: [], outputs: ["videos:videos"] },
    "utility.video-reconstruct": { inputs: ["source:videos", "replacement:visual"], outputs: ["videos:videos"] },
  };
  for (const [type, contract] of Object.entries(commonNodeContracts)) {
    const definition = getCanvasNodeDefinition(type);
    assert.ok(definition, `${type} must be registered`);
    assert.equal(definition.version, type === "utility.text-split" ? 2 : 1, `${type} latest version changed unexpectedly`);
    assert.deepEqual(definition.inputs.map((port) => `${port.id}:${port.kind}`), contract.inputs, `${type} inputs changed`);
    assert.deepEqual(definition.outputs.map((port) => `${port.id}:${port.kind}`), contract.outputs, `${type} outputs changed`);
  }
  assert.equal(getCanvasNodeDefinition("model.gpt-vision")?.capability, "text_model", "vision must use paid text-model confirmation");
  assert.deepEqual(getCanvasNodeDefinition("utility.image-select")?.bypass, { inputPort: "images", outputPort: "images" });
  assert.deepEqual(getCanvasNodeDefinition("utility.image-transform")?.bypass, { inputPort: "images", outputPort: "images" });
  for (const type of ["model.gpt-vision", "utility.text-split", "utility.video-frames"]) {
    assert.equal(getCanvasNodeDefinition(type)?.bypass, undefined, `${type} must not allow cross-kind bypass`);
  }
  assert.match(validateCanvasNodeConfig("input.content-pool", {}, 1).join(" "), /selected source item.*snapshot is empty/i);
  assert.match(validateCanvasNodeConfig("input.library-images", { urls: Array.from({ length: 31 }, (_, index) => `https://example.test/${index}.jpg`) }, 1).join(" "), /at most 30/i);
  assert.match(validateCanvasNodeConfig("model.gpt-vision", { preset: "describe", maxImages: 9 }, 1).join(" "), /at most 8/i);
  assert.match(validateCanvasNodeConfig("utility.image-transform", { preset: "custom", width: 10, height: 1080, fit: "cover", format: "jpeg", quality: 90 }, 1).join(" "), /64 to 4096/i);
  assert.match(validateCanvasNodeConfig("utility.video-frames", { mode: "timestamps", timestamps: "bad", maxEdge: 1920, quality: 90 }, 1).join(" "), /comma-separated seconds/i);
  assert.equal(validateCanvasNodeConfig("utility.image-select", { indices: "1,3,2" }, 1).length, 0);
  assert.equal(getCanvasNodeDefinition("utility.image-select")?.defaultConfig.mode, "keep");
  assert.equal(validateCanvasNodeConfig("utility.image-select", { mode: "skip", indices: "2, 4" }, 1).length, 0);
  assert.notEqual(validateCanvasNodeConfig("utility.image-select", { mode: "unknown", indices: "2" }, 1).length, 0);
  for (const indices of ["", "0", "2.5", "101"]) {
    assert.notEqual(validateCanvasNodeConfig("utility.image-select", { mode: "skip", indices }, 1).length, 0);
  }
  assert.match(validateCanvasNodeConfig("utility.text-split", { mode: "delimiter", delimiter: "---", delimiterIndex: 0 }, 2).join(" "), /positive integer/i);
  assert.match(validateCanvasNodeConfig("utility.text-split", { mode: "delimiter", delimiter: "---", delimiterIndex: 1.5 }, 2).join(" "), /positive integer/i);
  assert.equal(validateCanvasNodeConfig("utility.text-split", { mode: "first-line", delimiter: "", delimiterIndex: 0 }, 2).length, 0, "first-line mode must ignore delimiter settings");
  assert.equal(validateCanvasNodeConfig("utility.text-concatenate", { delimiter: ", ", clean_whitespace: false }, 1).length, 0);
  assert.match(validateCanvasNodeConfig("utility.text-concatenate", { delimiter: ", ", clean_whitespace: "false" }, 1).join(" "), /must be a boolean/i);
  assert.equal(validateCanvasNodeConfig("utility.save-images", { filenamePrefix: "车型图" }, 1).length, 0);
  for (const invalidPrefix of ["", " ", "a/b", "a\\b", "a:b", "bad.", "bad ", "x".repeat(81), "bad\u0000name"]) {
    assert.match(validateCanvasNodeConfig("utility.save-images", { filenamePrefix: invalidPrefix }, 1).join(" "), /filename prefix/i, `save-images must reject ${JSON.stringify(invalidPrefix)}`);
  }

  const saveSinkGraph = {
    nodes: [
      { id: "save-source", type: "input.images", version: 1, position: { x: 0, y: 0 }, config: { urls: ["https://example.test/image.png"] } },
      { id: "save-target", type: "utility.save-images", version: 1, position: { x: 220, y: 0 }, config: { filenamePrefix: "car" } },
    ],
    edges: [{ id: "save-edge", source: "save-source", sourcePort: "images", target: "save-target", targetPort: "images" }],
    viewport: { x: 0, y: 0, zoom: 1 },
  };
  assert.equal(validateCanvasGraph(saveSinkGraph).valid, true, "save-images must accept image producers");
  assert.deepEqual(buildCanvasRunPlan(saveSinkGraph, ["save-source"]).includedNodeIds, ["save-source", "save-target"], "selected image producers must include the passive save sink");
  assert.deepEqual(buildCanvasRunPlan(saveSinkGraph, ["save-source"]).capabilities, [], "browser downloads must not add a paid or external-write capability");

  assert.equal(nodeUtils.renderCanvasPromptTemplate({ preset: "custom", template: "二={{input2}}\n一={{input1}}\n全部={{input}}" }, ["A", "B"]), "二=B\n一=A\n全部=A\n\nB");
  assert.throws(() => nodeUtils.renderCanvasPromptTemplate({ preset: "custom", template: "{{input3}}" }, ["A", "B"]), /missing input3/i);
  assert.equal(nodeUtils.concatenateCanvasText({ delimiter: ", ", clean_whitespace: false }, ["A", "", " B ", "C"]), "A,  B , C");
  assert.equal(nodeUtils.concatenateCanvasText({ delimiter: "\\n", clean_whitespace: true }, [" A ", "", " B ", "  "]), "A\nB");
  assert.equal(nodeUtils.concatenateCanvasText({ delimiter: "\n", clean_whitespace: false }, ["A", "B"]), "A\nB");
  assert.equal(nodeUtils.concatenateCanvasText({ delimiter: "-", clean_whitespace: false }, []), "");
  assert.equal(nodeUtils.concatenateCanvasText({ delimiter: "-", clean_whitespace: false }, [" ", "B"]), " -B", "whitespace-only input must remain when cleanup is disabled");
  assert.deepEqual(nodeUtils.splitCanvasText({ mode: "first-line" }, "标题\n正文第一行\n正文第二行"), { head: "标题", tail: "正文第一行\n正文第二行" });
  assert.deepEqual(nodeUtils.splitCanvasText({ mode: "delimiter", delimiter: "---" }, "标题---正文"), { head: "标题", tail: "正文" });
  assert.throws(() => nodeUtils.splitCanvasText({ mode: "delimiter", delimiter: "---" }, "没有分隔符"), /does not contain/i);
  assert.deepEqual(nodeUtils.splitCanvasText({ mode: "delimiter", delimiter: "---", delimiterIndex: 2 }, "A---B---C"), { head: "A---B", tail: "C" });
  assert.deepEqual(nodeUtils.splitCanvasText({ mode: "delimiter", delimiter: "---", delimiterIndex: 2 }, "A---B---C---D"), { head: "A---B", tail: "C---D" }, "later delimiters must remain in the body");
  assert.deepEqual(nodeUtils.splitCanvasText({ mode: "delimiter", delimiter: "---", delimiterIndex: 2 }, "A---B", { fallbackToBody: true }), { tail: "A---B" });
  assert.deepEqual(nodeUtils.splitCanvasText({ mode: "delimiter", delimiter: "---", delimiterIndex: 1 }, "---正文", { fallbackToBody: true }), { tail: "---正文" });
  assert.deepEqual(nodeUtils.splitCanvasText({ mode: "delimiter", delimiter: "---", delimiterIndex: 1 }, "标题---", { fallbackToBody: true }), { tail: "标题---" });
  assert.deepEqual(nodeUtils.splitCanvasText({ mode: "first-line" }, " 标题\r\n正文第一段\n\n正文第二段 ", { fallbackToBody: true }), { head: "标题", tail: "正文第一段\n\n正文第二段" });
  assert.throws(() => nodeUtils.splitCanvasText({ mode: "delimiter", delimiter: "---" }, "   ", { fallbackToBody: true }), /cannot be empty/i);
  assert.throws(() => nodeUtils.splitCanvasText({ mode: "delimiter", delimiter: "---", delimiterIndex: 0 }, "标题---正文", { fallbackToBody: true }), /positive integer/i);
  assert.deepEqual(nodeUtils.parseCanvasImageSelection("1,3,2,3"), [1, 3, 2], "image indices must keep first-position order and dedupe repeats");
  assert.throws(() => nodeUtils.parseCanvasImageSelection("1,0"), /between 1 and 100/i);
  assert.deepEqual(nodeUtils.resolveCanvasImageDimensions({ preset: "xiaohongshu" }), { width: 1080, height: 1440 });
  assert.deepEqual(nodeUtils.resolveCanvasImageDimensions({ preset: "custom", width: 1200, height: 628 }), { width: 1200, height: 628 });
  assert.deepEqual(nodeUtils.parseCanvasVideoTimestamps({ mode: "even", count: 3 }, 8), [2, 4, 6]);
  assert.deepEqual(nodeUtils.parseCanvasVideoTimestamps({ mode: "timestamps", timestamps: "0.5,2,0.5" }, 4), [0.5, 2]);
  assert.throws(() => nodeUtils.parseCanvasVideoTimestamps({ mode: "timestamps", timestamps: "4" }, 4), /exceeds the video duration/i);
  const upgradedImageNode = upgradeCanvasNode({ id: "legacy-image", type: "model.gpt-image", version: 1, position: { x: 0, y: 0 }, config: { size: "1024x1536", count: 2, quality: "high" } });
  assert.equal(upgradedImageNode.version, 2, "editable legacy GPT image nodes must upgrade to v2");
  assert.equal(upgradedImageNode.config.ratio, "2:3", "legacy portrait size must map to a v2 ratio");
  assert.equal(upgradedImageNode.config.resolution, "1k", "legacy portrait size must map to a v2 resolution");
  const upgradedTextSplitNode = upgradeCanvasNode({ id: "legacy-split", type: "utility.text-split", version: 1, position: { x: 0, y: 0 }, config: { mode: "delimiter", delimiter: "###" } });
  assert.equal(upgradedTextSplitNode.version, 2, "editable legacy text split nodes must upgrade to v2");
  assert.deepEqual(upgradedTextSplitNode.config, { mode: "delimiter", delimiter: "###", delimiterIndex: 1 });
  const upgradedPromptGraph = upgradeCanvasGraph({
    nodes: [
      { id: "legacy-prompt", type: "input.text", version: 1, position: { x: 0, y: 0 }, config: { text: "提示词" } },
      { id: "legacy-switch", type: "utility.prompt-switch", version: 1, position: { x: 200, y: 0 }, config: { strategy: "scene-person" } },
    ],
    edges: [{ id: "legacy-edge", source: "legacy-prompt", sourcePort: "text", target: "legacy-switch", targetPort: "scenePerson" }],
    viewport: { x: 0, y: 0, zoom: 1 },
  });
  assert.equal(upgradedPromptGraph.nodes.find((node) => node.id === "legacy-switch")?.version, 2);
  assert.deepEqual(upgradedPromptGraph.nodes.find((node) => node.id === "legacy-switch")?.config, { selectedInput: "3" });
  assert.equal(upgradedPromptGraph.edges[0].targetPort, "input3", "editable prompt-switch edges must migrate with the node");

  const textNode = { id: "text", type: "input.text", version: 1, position: { x: 0, y: 0 }, config: { text: "source" } };
  assert.equal(getCanvasNodeExecutionMode(textNode), "enabled", "legacy nodes without a mode must remain enabled");
  const gptNode = { id: "gpt", type: "model.gpt-text", version: 1, position: { x: 200, y: 0 }, config: { instruction: "rewrite" } };
  assert.equal(getCanvasNodeDefinition("model.gpt-text")?.inputs.find((port) => port.id === "prompt")?.required, undefined, "GPT text upstream input must be optional");
  const validGraph = {
    nodes: [textNode, gptNode],
    edges: [{ id: "e1", source: "text", sourcePort: "text", target: "gpt", targetPort: "prompt" }],
    viewport: { x: 0, y: 0, zoom: 1 },
  };
  const concatenateNode = { id: "concatenate", type: "utility.text-concatenate", version: 1, position: { x: 220, y: 0 }, config: { delimiter: "\\n", clean_whitespace: true } };
  const concatenateGraph = {
    nodes: [textNode, concatenateNode],
    edges: [{ id: "concatenate-a", source: "text", sourcePort: "text", target: "concatenate", targetPort: "text_a" }],
    viewport: { x: 0, y: 0, zoom: 1 },
  };
  assert.equal(validateCanvasGraph(concatenateGraph).valid, true, "text concatenate must participate in typed graph validation");
  const visibleText = (connected = []) => getCanvasVisibleInputPorts(concatenateNode, connected).map((port) => port.id);
  assert.deepEqual(visibleText(), ["text_a"]);
  assert.deepEqual(visibleText(["text_a"]), ["text_a", "text_b"]);
  assert.deepEqual(visibleText(["text_d"]), ["text_a", "text_b", "text_c", "text_d", "text_e"], "sparse legacy connections keep their IDs and reveal the next input");
  assert.equal(visibleText(["text_o"]).length, 16);
  assert.equal(visibleText(["text_p"]).length, 16, "the final input must not create a seventeenth handle");
  assert.deepEqual(visibleText(["text_b"]), ["text_a", "text_b", "text_c"], "removing the last connection collapses unused trailing ports");
  const expandedGraph = { ...concatenateGraph, edges: Array.from("abcdefghijklmnop", (letter) => ({
    id: `concat-${letter}`, source: "text", sourcePort: "text", target: "concatenate", targetPort: `text_${letter}`,
  })) };
  assert.equal(validateCanvasGraph(expandedGraph).valid, true);
  assert.deepEqual(upgradeCanvasGraph(expandedGraph).edges, expandedGraph.edges);
  const expandedClipboard = createCanvasClipboardPayload(expandedGraph.nodes, expandedGraph.edges, ["text", "concatenate"]);
  assert.equal(parseCanvasClipboardPayload(JSON.stringify(expandedClipboard))?.edges.length, 16);
  const concatenateClipboard = createCanvasClipboardPayload(concatenateGraph.nodes, concatenateGraph.edges, ["text", "concatenate"]);
  assert.equal(parseCanvasClipboardPayload(JSON.stringify(concatenateClipboard))?.nodes.find((node) => node.type === "utility.text-concatenate")?.config.clean_whitespace, true, "text concatenate config must round-trip through clipboard validation");
  assert.deepEqual(CANVAS_NODE_SIZE_LIMITS, { minWidth: 190, minHeight: 120, maxWidth: 720, maxHeight: 900 }, "node resizing bounds must stay shared across persistence and UI");
  assert.equal(validateCanvasGraph(validGraph).valid, true, "valid typed graph should pass");
  const standaloneGptGraph = {
    nodes: [gptNode],
    edges: [],
    viewport: { x: 0, y: 0, zoom: 1 },
  };
  assert.equal(validateCanvasGraph(standaloneGptGraph).valid, true, "GPT text must run from its instruction without an upstream node");
  assert.deepEqual(buildCanvasRunPlan(standaloneGptGraph, ["gpt"]).includedNodeIds, ["gpt"]);
  assert.deepEqual(buildCanvasRunPlan(standaloneGptGraph, ["gpt"]).capabilities, ["text_model"]);
  assert.equal(buildCanvasRunPlan(standaloneGptGraph, ["gpt"]).steps[0]?.action, "execute");
  assert.match(validateCanvasNodeConfig("model.gpt-text", { instruction: "" }).join(" "), /instruction|指令/i, "GPT text instruction must remain required");
  const standaloneBypassGraph = structuredClone(standaloneGptGraph);
  standaloneBypassGraph.nodes[0].executionMode = "bypass";
  assert.match(validateCanvasGraph(standaloneBypassGraph).errors.join(" "), /requires input/i, "GPT text bypass must still require upstream text to pass through");
  const incompleteDraftGraph = {
    nodes: [
      { ...structuredClone(textNode), config: { text: "" } },
      { ...structuredClone(gptNode), id: "draft-gpt" },
    ],
    edges: [],
    viewport: { x: 0, y: 0, zoom: 1 },
  };
  assert.equal(validateCanvasGraphForPersistence(incompleteDraftGraph).valid, true, "persistence must accept structurally valid incomplete drafts");
  assert.match(validateCanvasGraph(incompleteDraftGraph).errors.join(" "), /不能为空/i, "execution validation must still reject incomplete draft config");
  assert.equal(parseCanvasWorkflowFile(JSON.stringify(createCanvasWorkflowFile("Incomplete draft", incompleteDraftGraph))).graph.nodes.length, 2, "workflow files must round-trip incomplete drafts");
  const resizedGraph = structuredClone(validGraph);
  resizedGraph.nodes[0].size = { width: 360, height: 280 };
  assert.equal(validateCanvasGraph(resizedGraph).valid, true, "valid custom node dimensions should pass graph validation");
  const oversizedGraph = structuredClone(resizedGraph);
  oversizedGraph.nodes[0].size.width = 721;
  assert.match(validateCanvasGraph(oversizedGraph).errors.join(" "), /190x120.*720x900/i, "out-of-range node dimensions must fail graph validation");
  assert.match(validateCanvasGraphForPersistence(oversizedGraph).errors.join(" "), /190x120.*720x900/i, "persistence must still reject out-of-range node dimensions");
  assert.deepEqual(buildCanvasRunPlan(validGraph, ["gpt"]).includedNodeIds, ["text", "gpt"], "selected-node plan should include ancestors");
  assert.deepEqual(buildCanvasRunPlan(validGraph, ["gpt"]).capabilities, ["text_model"]);
  const bypassGraph = structuredClone(validGraph);
  bypassGraph.nodes[1].executionMode = "bypass";
  assert.deepEqual(buildCanvasRunPlan(bypassGraph, ["gpt"]).capabilities, [], "bypassed models must not require paid confirmation");
  assert.equal(buildCanvasRunPlan(bypassGraph, ["gpt"]).steps.find((step) => step.nodeId === "gpt")?.action, "bypass");
  const disabledGraph = structuredClone(validGraph);
  disabledGraph.nodes[1].executionMode = "disabled";
  assert.equal(validateCanvasGraph(disabledGraph).valid, true, "disabled nodes must remain structurally valid without executable config checks");
  const disabledUpstreamGraph = structuredClone(validGraph);
  disabledUpstreamGraph.nodes[0].executionMode = "disabled";
  const disabledUpstreamPlan = buildCanvasRunPlan(disabledUpstreamGraph, ["gpt"]);
  assert.equal(disabledUpstreamPlan.steps.find((step) => step.nodeId === "gpt")?.action, "execute", "GPT text must fall back to its instruction when an upstream node is disabled");
  assert.deepEqual(disabledUpstreamPlan.capabilities, ["text_model"], "instruction-only GPT text execution must retain paid confirmation");
  assert.equal(disabledUpstreamPlan.preflightBlocked, false, "branch blockers must not prevent unrelated with-upstream branches from running");
  const optionalDisabledGraph = {
    nodes: [
      textNode,
      { id: "images", type: "input.images", version: 1, position: { x: 0, y: 100 }, config: {}, executionMode: "disabled" },
      { id: "compose", type: "compose.social-post", version: 1, position: { x: 240, y: 50 }, config: {} },
    ],
    edges: [
      { id: "body", source: "text", sourcePort: "text", target: "compose", targetPort: "body" },
      { id: "optional-images", source: "images", sourcePort: "images", target: "compose", targetPort: "images" },
    ],
    viewport: { x: 0, y: 0, zoom: 1 },
  };
  assert.equal(buildCanvasRunPlan(optionalDisabledGraph, ["compose"]).steps.find((step) => step.nodeId === "compose")?.action, "execute", "missing optional input must not block a dependent node");
  const imageNode = { id: "image", type: "input.images", version: 1, position: { x: 0, y: 100 }, config: { urls: ["https://example.test/result.jpg"] } };
  const previewNode = { id: "preview", type: "utility.image-preview", version: 1, position: { x: 220, y: 100 }, config: {} };
  const previewGraph = {
    nodes: [imageNode, previewNode],
    edges: [{ id: "preview-edge", source: "image", sourcePort: "images", target: "preview", targetPort: "images" }],
    viewport: { x: 0, y: 0, zoom: 1 },
  };
  assert.deepEqual(buildCanvasRunPlan(previewGraph, ["image"]).includedNodeIds, ["image", "preview"], "selected image producers must include passive preview sinks");
  const displayNodes = ["text", "images", "videos", "post", "job"].map((suffix, index) => ({ id: `display-${suffix}`, type: "utility.display-any", version: 1, position: { x: 600, y: index * 120 }, config: {} }));
  const displayAnyGraph = {
    nodes: [
      textNode,
      { id: "images", type: "input.images", version: 1, position: { x: 0, y: 120 }, config: { urls: ["https://example.test/a.jpg"] } },
      { id: "videos", type: "input.videos", version: 1, position: { x: 0, y: 240 }, config: { urls: ["https://example.test/a.mp4"] } },
      { id: "compose", type: "compose.social-post", version: 1, position: { x: 220, y: 360 }, config: {} },
      { id: "publish", type: "publish.feishu", version: 1, position: { x: 420, y: 480 }, config: {} },
      ...displayNodes,
    ],
    edges: [
      { id: "compose-body", source: "text", sourcePort: "text", target: "compose", targetPort: "body" },
      { id: "publish-post", source: "compose", sourcePort: "post", target: "publish", targetPort: "post" },
      { id: "display-text-edge", source: "text", sourcePort: "text", target: "display-text", targetPort: "value" },
      { id: "display-images-edge", source: "images", sourcePort: "images", target: "display-images", targetPort: "value" },
      { id: "display-videos-edge", source: "videos", sourcePort: "videos", target: "display-videos", targetPort: "value" },
      { id: "display-post-edge", source: "compose", sourcePort: "post", target: "display-post", targetPort: "value" },
      { id: "display-job-edge", source: "publish", sourcePort: "job", target: "display-job", targetPort: "value" },
    ],
    viewport: { x: 0, y: 0, zoom: 1 },
  };
  assert.equal(validateCanvasGraph(displayAnyGraph).valid, true, "all five artifact kinds must connect to display-any");
  assert.deepEqual(buildCanvasRunPlan(displayAnyGraph, ["text"]).includedNodeIds, ["text", "display-text"], "selected producers must automatically include direct display-any sinks");
  assert.deepEqual(buildCanvasRunPlan(displayAnyGraph, ["text"]).capabilities, [], "display-any must not add paid confirmation");
  const occupiedDisplayGraph = structuredClone(displayAnyGraph);
  occupiedDisplayGraph.edges.push({ id: "second-display-input", source: "images", sourcePort: "images", target: "display-text", targetPort: "value" });
  assert.match(validateCanvasGraph(occupiedDisplayGraph).errors.join(" "), /accepts one connection/i, "display-any must reject a second upstream edge");
  const unsupportedBypass = structuredClone(previewGraph);
  unsupportedBypass.nodes[0].executionMode = "bypass";
  assert.equal(validateCanvasGraphForPersistence(unsupportedBypass).valid, true, "unexecutable bypass choices must save");
  assert.match(buildCanvasRunPlan(unsupportedBypass).blockers[0].message, /cannot bypass.*images/i, "source bypass must explicitly report unavailable upstream data");

  const { toggleCanvasNodeModes } = require(path.join(temp, "editor-commands.js"));
  const modeDefinitions = canvasNodeDefinitions.flatMap((definition) => [1, 2].map((version) => getCanvasNodeDefinition(definition.type, version)).filter(Boolean));
  for (const definition of modeDefinitions) {
    const original = { ...createCanvasNode(definition.type, `mode-${definition.type}`, { x: 0, y: 0 }), version: definition.version, config: structuredClone(definition.defaultConfig) };
    for (const mode of ["disabled", "bypass"]) {
      const changed = toggleCanvasNodeModes([original], [original.id], mode);
      assert.equal(changed.nodes[0].executionMode, mode, `${definition.type} must allow ${mode}`);
      assert.deepEqual(changed.skipped, []);
      assert.equal(original.executionMode, "enabled", "mode changes must not mutate source nodes");
      const graph = { nodes: changed.nodes, edges: [], viewport: { x: 0, y: 0, zoom: 1 } };
      assert.equal(validateCanvasGraphForPersistence(graph).valid, true, `${definition.type} ${mode} draft must save`);
      if (definition.type !== "input.iteration-item") {
        assert.equal(parseCanvasWorkflowFile(JSON.stringify(createCanvasWorkflowFile("Modes", graph))).graph.nodes[0].executionMode, mode);
      }
      if (mode === "disabled") assert.equal(buildCanvasRunPlan(graph).steps[0].action, "disabled");
    }
  }
  const modeSource = createCanvasNode("input.text", "mode-source", { x: 0, y: 0 });
  modeSource.config.text = "unchanged source";
  const concatBypass = { ...createCanvasNode("utility.text-concatenate", "mode-concat", { x: 200, y: 0 }), executionMode: "bypass" };
  const modeEdge = { id: "mode-edge", source: modeSource.id, sourcePort: "text", target: concatBypass.id, targetPort: "text_a" };
  const modeGraph = { nodes: [modeSource, concatBypass], edges: [modeEdge], viewport: { x: 0, y: 0, zoom: 1 } };
  assert.equal(buildCanvasRunPlan(modeGraph).steps.at(-1).action, "bypass", "previously unsupported utility must pass through one compatible port");
  const ambiguous = { ...modeGraph, edges: [modeEdge, { ...modeEdge, id: "mode-edge-b", targetPort: "text_b" }] };
  assert.match(buildCanvasRunPlan(ambiguous).blockers[0].message, /mode-concat.*ambiguous.*text_a.*text_b/i);
  assert.match(buildCanvasRunPlan({ ...modeGraph, nodes: [{ ...modeSource, executionMode: "disabled" }, concatBypass] }).blockers[0].message, /mode-concat.*upstream/i);
  const sinkBypass = { ...createCanvasNode("utility.save-images", "mode-sink", { x: 400, y: 0 }), executionMode: "bypass" };
  assert.equal(buildCanvasRunPlan({ ...modeGraph, nodes: [sinkBypass], edges: [] }).steps[0].action, "bypass", "outputless sinks skip without requiring or writing data");
  assert.deepEqual(buildCanvasRunPlan({ ...modeGraph, nodes: [sinkBypass], edges: [] }).capabilities, []);

  const receipts = [];
  const modeRuntime = compileFunctions(read("src/lib/canvas/runs.ts"), [
    "resolveCanvasRunPlan", "findNode", "canReachNode", "runPlannedNode", "matchedReferenceBlocker", "connectedImageReferenceBlocker", "runBypassedNode", "resolveBypassOutputs", "bypassFailureMessage", "mergeArtifacts", "mergeCanvasImageBatchSummaries", "collectInputs", "missingRequiredInput", "saveTerminalNodeRun",
  ], "({ resolveCanvasRunPlan, runPlannedNode, resolveBypassOutputs, mergeArtifacts })", {
    getCanvasBypassRouting, getCanvasNodeDefinition, getCanvasNodeExecutionMode, buildCanvasRunPlan,
    canvasInputTypeError: require(path.join(temp, "input-validation.js")).canvasInputTypeError,
    resolveCanvasSwitchValue: require(path.join(temp, "switch-any.js")).resolveCanvasSwitchValue,
    iterateCanvasSuccessfulNodeRunsForNodeFromDb: async function* () {},
    canAccessWorkspaceOwner: () => true,
    resolveCanvasLiteralOutputs: (node) => node.id === modeSource.id ? { text: { kind: "text", value: node.config.text } } : undefined,
    getCanvasRequiredInputPorts: require(path.join(temp, "registry.js")).getCanvasRequiredInputPorts,
    orderedCanvasGptImageInputs: require(path.join(temp, "registry.js")).orderedCanvasGptImageInputs,
    resolveCanvasWonderImageReferences: require(path.join(temp, "registry.js")).resolveCanvasWonderImageReferences,
    randomUUID: () => `fixture-${receipts.length}`,
    saveCanvasNodeRunToDb: async (receipt) => { receipts.push(receipt); return receipt; },
    fingerprintCanvasNodeExecution: () => "fixture-fingerprint",
    runReadyNode: () => { throw new Error("disabled/bypass must never execute node/provider"); },
    runReusedNode: () => { throw new Error("disabled/bypass must never reuse prior outputs"); },
  });
  const modeArtifact = { kind: "text", value: "literal \ud83d\ude42\u200d\u2195\ufe0f\n\nkeep text" };
  assert.deepEqual(modeRuntime.mergeArtifacts([{ kind: "audios", items: [{ url: "/one.mp3" }] }, { kind: "audios", items: [{ url: "/two.mp3" }] }]).items.map((item) => item.url), ["/one.mp3", "/two.mp3"]);
  assert.equal(modeRuntime.mergeArtifacts([{ kind: "publishJobRef", jobId: "one" }, { kind: "publishJobRef", jobId: "two" }]), undefined, "opaque outputs must not silently discard multiple values");
  const forwarded = modeRuntime.resolveBypassOutputs(concatBypass, { text_a: [modeArtifact] });
  assert.deepEqual(forwarded, { text: modeArtifact });
  forwarded.text.value = "changed copy";
  assert.notEqual(modeArtifact.value, forwarded.text.value);
  assert.equal(modeRuntime.resolveBypassOutputs(concatBypass, { text_a: [{ kind: "images", items: [] }] }), undefined, "incompatible artifacts must not cross typed outputs");
  const splitBypass = { ...createCanvasNode("utility.text-split", "mode-split", { x: 0, y: 0 }), version: 1, executionMode: "bypass" };
  assert.deepEqual(modeRuntime.resolveBypassOutputs(splitBypass, { text: [modeArtifact] }), { head: modeArtifact, tail: modeArtifact }, "skip does not run the split function");
  const modeRun = { id: "fixture-mode-run", graphSnapshot: { ...modeGraph, edges: [] } };
  for (const mode of ["disabled", "bypass"]) {
    const result = await modeRuntime.runPlannedNode(modeRun, sinkBypass, { nodeId: sinkBypass.id, action: mode }, new Map(), new Map());
    assert.equal(result.nodeRun.status, mode === "bypass" ? "bypassed" : "disabled");
    assert.deepEqual(result.nodeRun.outputs, {});
  }
  const blockedBypass = await modeRuntime.runPlannedNode(modeRun, concatBypass, { nodeId: concatBypass.id, action: "bypass" }, new Map(), new Map());
  assert.equal(blockedBypass.nodeRun.status, "blocked");
  assert.match(blockedBypass.nodeRun.error, /mode-concat.*text.*upstream/i);
  const disabledSource = await modeRuntime.runPlannedNode(modeRun, modeSource, { nodeId: modeSource.id, action: "disabled" }, new Map(), new Map());
  assert.deepEqual(disabledSource.nodeRun.outputs, {}, "disabling a source must not reuse or execute its literal value");
  const isolatedBypass = await modeRuntime.resolveCanvasRunPlan(modeGraph, "fixture-workflow", [concatBypass.id], "isolated", { id: "fixture" });
  assert.equal(isolatedBypass.preflightBlocked, false);
  assert.equal(isolatedBypass.steps.at(-1).action, "bypass");
  assert.deepEqual(isolatedBypass.capabilities, []);
  const isolatedDisabled = await modeRuntime.resolveCanvasRunPlan({ ...modeGraph, nodes: [modeSource, { ...concatBypass, executionMode: "disabled" }] }, "fixture-workflow", [concatBypass.id], "isolated", { id: "fixture" });
  assert.equal(isolatedDisabled.preflightBlocked, true, "isolated disabled targets must fail before enqueue");
  const rootModeNode = createCanvasNode("input.iteration-item", "mode-entry", { x: 0, y: 0 });
  const injectedModeRun = { ...modeRun, iterationContext: { index: 0 }, iterationInputs: { images: { kind: "images", items: [{ url: "/fixture.png" }] } } };
  for (const mode of ["disabled", "bypass"]) {
    const result = await modeRuntime.runPlannedNode(injectedModeRun, rootModeNode, { nodeId: rootModeNode.id, action: mode }, new Map(), new Map());
    assert.equal(result.nodeRun.status, mode === "disabled" ? "disabled" : "blocked");
    assert.deepEqual(result.nodeRun.outputs, {}, "root mode must not be overwritten by injected iteration data");
  }

  const cyclic = structuredClone(validGraph);
  cyclic.edges.push({ id: "e2", source: "gpt", sourcePort: "text", target: "text", targetPort: "missing" });
  assert.match(validateCanvasGraph(cyclic).errors.join(" "), /cycles/i);
  assert.match(validateCanvasGraphForPersistence(cyclic).errors.join(" "), /cycles/i, "persistence must still reject cycles");
  const dangling = structuredClone(validGraph);
  dangling.edges[0].source = "missing";
  assert.match(validateCanvasGraph(dangling).errors.join(" "), /missing node/i);
  const duplicate = structuredClone(validGraph);
  duplicate.nodes.push(structuredClone(textNode));
  assert.match(validateCanvasGraph(duplicate).errors.join(" "), /Duplicate canvas node id/i);
  const wrongType = structuredClone(validGraph);
  wrongType.nodes[0] = { id: "images", type: "input.images", version: 1, position: { x: 0, y: 0 }, config: { urls: ["https://example.test/a.jpg"] } };
  wrongType.edges[0].source = "images";
  wrongType.edges[0].sourcePort = "images";
  assert.match(validateCanvasGraph(wrongType).errors.join(" "), /incompatible/i);
  assert.match(validateCanvasGraphForPersistence(wrongType).errors.join(" "), /incompatible/i, "persistence must still reject incompatible ports");

  const clipboardPayload = createCanvasClipboardPayload(validGraph.nodes, validGraph.edges, ["text", "gpt"]);
  assert.equal(clipboardPayload.nodes.length, 2, "clipboard should include selected nodes");
  assert.equal(clipboardPayload.edges.length, 1, "clipboard should preserve internal edges");
  const parsedClipboard = parseCanvasClipboardPayload(JSON.stringify(clipboardPayload));
  assert.ok(parsedClipboard, "valid canvas clipboard JSON should parse");
  const pasted = instantiateCanvasClipboardPayload(parsedClipboard, { x: 40, y: 60 }, (kind, index) => `${kind}-${index}`);
  assert.deepEqual(pasted.nodes[0].position, { x: 40, y: 60 }, "pasted selection should anchor at the requested canvas position");
  assert.equal(pasted.edges[0].source, "node-0", "pasted edge should use the cloned source id");
  assert.equal(pasted.edges[0].target, "node-1", "pasted edge should use the cloned target id");
  const modeClipboard = structuredClone(clipboardPayload);
  modeClipboard.nodes[1].executionMode = "bypass";
  assert.equal(parseCanvasClipboardPayload(JSON.stringify(modeClipboard))?.nodes[1].executionMode, "bypass", "clipboard must preserve execution mode");
  const sizedClipboard = structuredClone(clipboardPayload);
  sizedClipboard.nodes[0].size = { width: 420, height: 300 };
  assert.deepEqual(parseCanvasClipboardPayload(JSON.stringify(sizedClipboard))?.nodes[0].size, { width: 420, height: 300 }, "clipboard must preserve custom node dimensions");
  const invalidSizeClipboard = structuredClone(sizedClipboard);
  invalidSizeClipboard.nodes[0].size.height = 901;
  assert.equal(parseCanvasClipboardPayload(JSON.stringify(invalidSizeClipboard)), undefined, "clipboard must reject out-of-range node dimensions");
  const invalidClipboard = structuredClone(clipboardPayload);
  invalidClipboard.edges[0].targetPort = "missing";
  assert.equal(parseCanvasClipboardPayload(JSON.stringify(invalidClipboard)), undefined, "invalid clipboard ports must be rejected");
  const nestedClipboard = structuredClone(clipboardPayload);
  nestedClipboard.nodes[0].config = { text: { nested: true } };
  assert.equal(parseCanvasClipboardPayload(JSON.stringify(nestedClipboard)), undefined, "nested clipboard config must be rejected");
  const cyclicClipboard = structuredClone(clipboardPayload);
  cyclicClipboard.edges.push({ id: "cycle", source: "gpt", sourcePort: "text", target: "gpt", targetPort: "prompt" });
  assert.equal(parseCanvasClipboardPayload(JSON.stringify(cyclicClipboard)), undefined, "cyclic clipboard graph must be rejected");
  const commonClipboard = createCanvasClipboardPayload([{
    id: "library",
    type: "input.library-images",
    version: 1,
    position: { x: 10, y: 20 },
    config: { assetIds: ["asset-1", "asset-2"], assetNames: ["封面", "内页"], urls: ["https://example.test/1.jpg", "https://example.test/2.jpg"], snapshotAt: "2026-07-27T00:00:00.000Z" },
  }], [], ["library"]);
  assert.deepEqual(parseCanvasClipboardPayload(JSON.stringify(commonClipboard))?.nodes[0].config.urls, ["https://example.test/1.jpg", "https://example.test/2.jpg"], "new flat snapshot arrays must round-trip through clipboard validation");
  const displayClipboard = createCanvasClipboardPayload(displayAnyGraph.nodes, displayAnyGraph.edges, ["text", "display-text"]);
  const parsedDisplayClipboard = parseCanvasClipboardPayload(JSON.stringify(displayClipboard));
  assert.equal(parsedDisplayClipboard?.nodes.find((node) => node.type === "utility.display-any")?.id, "display-text", "display-any must round-trip through the version-1 clipboard envelope");
  assert.equal(parsedDisplayClipboard?.edges[0].targetPort, "value", "wildcard input edges must survive clipboard validation");

  const roleGraph = structuredClone(validGraph);
  roleGraph.nodes[0].schedulerRole = "prompt-switch";
  const roleClipboard = createCanvasClipboardPayload(roleGraph.nodes, roleGraph.edges, roleGraph.nodes.map((node) => node.id));
  const parsedRoleClipboard = parseCanvasClipboardPayload(JSON.stringify(roleClipboard));
  assert.equal(parsedRoleClipboard?.nodes[0].schedulerRole, "prompt-switch", "clipboard version 1 must preserve scheduler roles");
  const preparedPaste = prepareCanvasClipboardPaste(
    { nodes: [{ ...structuredClone(roleGraph.nodes[0]), id: "occupied" }], edges: [], viewport: { x: 0, y: 0, zoom: 1 } },
    parsedRoleClipboard,
    { x: 100, y: 120 },
    (kind, index) => `${kind}-prepared-${index}`,
  );
  assert.equal(preparedPaste.nodes[0].schedulerRole, undefined, "paste must clear only a scheduler role already occupied by the target graph");
  assert.deepEqual(preparedPaste.clearedSchedulerRoles, ["prompt-switch"], "paste must report every cleared scheduler role");
  assert.equal(preparedPaste.nodes[1].id, "node-prepared-1", "paste preparation must preserve fresh node ids");
  assert.throws(
    () => prepareCanvasClipboardPaste(
      { nodes: Array.from({ length: CANVAS_GRAPH_LIMITS.maxNodes - 1 }, (_, index) => ({ ...structuredClone(textNode), id: `existing-${index}` })), edges: [], viewport: { x: 0, y: 0, zoom: 1 } },
      parsedRoleClipboard,
      { x: 0, y: 0 },
      (kind, index) => `${kind}-overflow-${index}`,
    ),
    /at most 200 nodes/i,
    "paste must reject the complete fragment before a merged graph exceeds the node limit",
  );
  const maximumClipboardNodes = Array.from({ length: CANVAS_GRAPH_LIMITS.maxNodes }, (_, index) => ({ ...structuredClone(textNode), id: `maximum-${index}` }));
  assert.equal(createCanvasClipboardPayload(maximumClipboardNodes, [], maximumClipboardNodes.map((node) => node.id))?.nodes.length, CANVAS_GRAPH_LIMITS.maxNodes, "clipboard capacity must match the canvas node limit");
  assert.equal(createCanvasClipboardPayload([...maximumClipboardNodes, { ...structuredClone(textNode), id: "too-many" }], [], [...maximumClipboardNodes.map((node) => node.id), "too-many"]), undefined, "clipboard must reject selections beyond the canvas node limit");

  const workflowFile = createCanvasWorkflowFile("Portable workflow", roleGraph);
  assert.equal(workflowFile.kind, "fluxpost.canvas.workflow");
  assert.equal(workflowFile.version, 1);
  assert.equal(CANVAS_WORKFLOW_FILE_MAX_BYTES, 10 * 1024 * 1024);
  const parsedWorkflowFile = parseCanvasWorkflowFile(JSON.stringify({
    ...workflowFile,
    id: "must-not-import",
    ownerUserId: "must-not-import",
    revision: 99,
    runs: [{ id: "must-not-import" }],
  }));
  assert.equal(parsedWorkflowFile.name, "Portable workflow");
  assert.equal(parsedWorkflowFile.graph.nodes[0].schedulerRole, "prompt-switch", "workflow files must preserve scheduler roles");
  assert.deepEqual(Object.keys(parsedWorkflowFile).sort(), ["graph", "kind", "name", "version"], "workflow parsing must project only the portable file contract");
  assert.equal(JSON.stringify(createCanvasWorkflowFile("Portable workflow", roleGraph)).includes("ownerUserId"), false, "workflow export must exclude owner metadata");
  assert.equal(canvasWorkflowFileName('  Demo: workflow/one  '), "Demo- workflow-one.fluxpost-workflow.json", "workflow filenames must remove platform-invalid characters");
  assert.throws(() => parseCanvasWorkflowFile(JSON.stringify({ ...workflowFile, kind: "comfyui.workflow" })), /FluxPost Canvas workflow file/i);
  assert.throws(() => parseCanvasWorkflowFile(JSON.stringify({ ...workflowFile, version: 2 })), /version 1/i);
  assert.throws(() => parseCanvasWorkflowFile(JSON.stringify({ ...workflowFile, graph: { ...workflowFile.graph, viewport: { x: 0, y: 0, zoom: 0 } } })), /viewport/i);
  const unknownVersionFile = structuredClone(workflowFile);
  unknownVersionFile.graph.nodes[0].version = 99;
  assert.throws(() => parseCanvasWorkflowFile(JSON.stringify(unknownVersionFile)), /unknown canvas node/i);
  const cyclicWorkflowFile = structuredClone(workflowFile);
  cyclicWorkflowFile.graph.edges.push({ id: "workflow-cycle", source: "gpt", sourcePort: "text", target: "gpt", targetPort: "prompt" });
  assert.throws(() => parseCanvasWorkflowFile(JSON.stringify(cyclicWorkflowFile)), /cycles/i);

  const retiredGeneratedFilterFile = structuredClone(workflowFile);
  retiredGeneratedFilterFile.graph.nodes[0].config.source = {
    mode: "library-filter",
    filter: { mode: "random", assetIds: [], search: "", tags: [], generationEntry: "canvas" },
  };
  assert.throws(
    () => parseCanvasWorkflowFile(JSON.stringify(retiredGeneratedFilterFile)),
    /retired generated-image filter/i,
    "workflow parsing must reject the entire retired generated-image contract",
  );

  const executorSource = read("src/lib/canvas/executors.ts");
  const executeDisplayAny = compileFunction(executorSource, "executeDisplayAny", { structuredClone });
  const displayArtifact = { kind: "socialPost", postId: "post-1", post: { title: "展示标题", imageUrls: [], videoUrls: [], platform: "xiaohongshu" } };
  const displayResult = await executeDisplayAny({ inputs: { value: [displayArtifact] } });
  assert.deepEqual(displayResult.outputs.preview, displayArtifact, "display-any must persist the exact upstream artifact shape");
  assert.notEqual(displayResult.outputs.preview, displayArtifact, "display-any must clone the upstream artifact");
  await assert.rejects(() => executeDisplayAny({ inputs: {} }), /一个上游结果/, "display-any must reject a missing upstream artifact");
  await assert.rejects(() => executeDisplayAny({ inputs: { value: [{ kind: "text", value: "A" }, { kind: "text", value: "B" }] } }), /一个上游结果/, "display-any must reject multiple upstream artifacts");
  const executeSaveImages = compileFunctions(executorSource, ["executeSaveImages", "imageItems"], "executeSaveImages", { structuredClone, CANVAS_SAVE_IMAGE_MAX_ITEMS: 30 });
  const oneSaveImage = { kind: "images", items: [{ url: "/generated/one.png", name: "one" }] };
  const oneSaveResult = await executeSaveImages({ node: { config: { filenamePrefix: "FluxPost" } }, inputs: { images: [oneSaveImage] } });
  assert.deepEqual(oneSaveResult.outputs.downloads, oneSaveImage, "save-images must persist the ordered image artifact");
  assert.notEqual(oneSaveResult.outputs.downloads, oneSaveImage, "save-images must clone the upstream artifact");
  assert.notEqual(oneSaveResult.outputs.downloads.items, oneSaveImage.items, "save-images must clone image items");
  await assert.rejects(() => executeSaveImages({ inputs: {} }), /1 to 30 images/i, "save-images must reject an empty input");
  assert.equal((await executeSaveImages({ node: { config: { filenamePrefix: "FluxPost" } }, inputs: { images: [{ kind: "images", items: Array.from({ length: 30 }, (_, index) => ({ url: `/generated/${index}.png` })) }] } })).outputs.downloads.items.length, 30);
  await assert.rejects(() => executeSaveImages({ inputs: { images: [{ kind: "images", items: Array.from({ length: 31 }, (_, index) => ({ url: `/generated/${index}.png` })) }] } }), /1 to 30 images/i, "save-images must reject oversized batches");
  const executePromptSwitch = compileFunctions(
    executorSource,
    ["executePromptSwitch", "textValues"],
    "executePromptSwitch",
  );
  const promptInputs = {
    input1: [{ kind: "text", value: "提示词一" }],
    input2: [{ kind: "text", value: "提示词二" }],
    input3: [{ kind: "text", value: "提示词三" }],
  };
  assert.deepEqual((await executePromptSwitch({ node: { version: 2, config: { selectedInput: "2" } }, inputs: promptInputs })).outputs, { text: { kind: "text", value: "提示词二" } });
  assert.deepEqual((await executePromptSwitch({ node: { version: 2, config: { selectedInput: "3" } }, inputs: promptInputs })).outputs, { text: { kind: "text", value: "提示词三" } });
  await assert.rejects(() => executePromptSwitch({ node: { version: 2, config: { selectedInput: "1" } }, inputs: { ...promptInputs, input1: [] } }), /非空文字输入/);
  assert.deepEqual((await executePromptSwitch({ node: { version: 1, config: { strategy: "scene-person" } }, inputs: { scenePerson: [{ kind: "text", value: "旧提示词" }] } })).outputs, { text: { kind: "text", value: "旧提示词" } });
  const executeTextConcatenate = compileFunctions(
    executorSource,
    ["executeTextConcatenate", "textValues"],
    "executeTextConcatenate",
    { concatenateCanvasText: nodeUtils.concatenateCanvasText, canvasTextConcatenatePortIds },
  );
  assert.deepEqual((await executeTextConcatenate({
    node: { type: "utility.text-concatenate", version: 1, config: { delimiter: "\\n", clean_whitespace: true } },
    inputs: {
      text_d: [{ kind: "text", value: " D " }],
      text_b: [{ kind: "text", value: " B " }],
      text_a: [{ kind: "text", value: " A " }],
    },
  })).outputs, { text: { kind: "text", value: "A\nB\nD" } }, "executor must use fixed A-D order instead of object insertion order");
  assert.deepEqual((await executeTextConcatenate({
    node: { type: "utility.text-concatenate", version: 1, config: { delimiter: ", ", clean_whitespace: false } },
    inputs: {},
  })).outputs, { text: { kind: "text", value: "" } }, "executor must succeed with no connected inputs");
  assert.deepEqual((await executeTextConcatenate({
    node: concatenateNode,
    inputs: Object.fromEntries(Array.from("ponmlkjihgfedcba", (letter) => [`text_${letter}`, [{ kind: "text", value: ` ${letter} ` }]])),
  })).outputs, { text: { kind: "text", value: Array.from("abcdefghijklmnop").join("\n") } }, "all sixteen inputs execute in port order regardless of insertion order");
  assert.deepEqual((await executeTextConcatenate({
    node: concatenateNode,
    inputs: { text_p: [{ kind: "text", value: " last " }], text_e: [{ kind: "text", value: "   " }], text_a: [{ kind: "text", value: " first " }] },
  })).outputs, { text: { kind: "text", value: "first\nlast" } }, "sparse new inputs preserve empty filtering and trimming");
  const executeTextSplit = compileFunctions(
    executorSource,
    ["executeTextSplit", "textValues"],
    "executeTextSplit",
    { splitCanvasText: nodeUtils.splitCanvasText },
  );
  assert.deepEqual((await executeTextSplit({
    node: { type: "utility.text-split", version: 2, config: { mode: "delimiter", delimiter: "---", delimiterIndex: 2 } },
    inputs: { text: [{ kind: "text", value: "A---B" }] },
  })).outputs, { tail: { kind: "text", value: "A---B" } }, "v2 fallback must omit the empty title artifact");
  await assert.rejects(() => executeTextSplit({
    node: { type: "utility.text-split", version: 1, config: { mode: "delimiter", delimiter: "---" } },
    inputs: { text: [{ kind: "text", value: "A" }] },
  }), /does not contain/i, "v1 executor must preserve strict snapshot behavior");
  const resolveCanvasLiteralOutputs = compileFunctions(
    executorSource,
    ["resolveCanvasLiteralOutputs", "imageArtifact", "videoArtifact", "stringList"],
    "resolveCanvasLiteralOutputs",
    { normalizeUrlList },
  );
  const frozenContentNode = {
    id: "content",
    type: "input.content-pool",
    version: 1,
    position: { x: 0, y: 0 },
    config: {
      sourceItemId: "source-1",
      snapshotTitle: "冻结标题",
      snapshotBody: "冻结正文",
      snapshotSourceUrl: "https://example.test/source-1",
      snapshotImageUrls: ["https://example.test/frozen.jpg"],
      snapshotVideoUrls: ["https://example.test/frozen.mp4"],
    },
  };
  assert.deepEqual(resolveCanvasLiteralOutputs(frozenContentNode), {
    title: { kind: "text", value: "冻结标题" },
    body: { kind: "text", value: "冻结正文" },
    source: { kind: "text", value: "https://example.test/source-1" },
    images: { kind: "images", items: [{ url: "https://example.test/frozen.jpg" }] },
    videos: { kind: "videos", items: [{ url: "https://example.test/frozen.mp4" }] },
  }, "content-pool execution must project only the stored snapshot");
  assert.ok(!executorSource.includes("/api/content-pool"), "snapshot executors must not read live content-pool state");
  assert.ok(!executorSource.includes("/api/library/assets"), "snapshot executors must not read live library state");
} finally {
  rmSync(temp, { recursive: true, force: true });
}

const schema = `${read("db/migrations/002_canvas_workflows.sql")}\n${read("src/lib/database.ts")}`;
for (const table of ["canvas_workflows", "canvas_schedules", "canvas_runs", "canvas_node_runs", "canvas_run_queue"]) {
  assert.ok(schema.includes(`CREATE TABLE IF NOT EXISTS ${table}`), `missing ${table} schema`);
}
requireText(schema, ["revision = $8", "FOR UPDATE SKIP LOCKED", "requeueCanvasRunQueueItem", "requeueExpiredCanvasRunQueueItemsWithProviderTasks", "providerTaskId", "json_extract", "listCanvasSuccessfulNodeRunsForWorkflowFromDb", "JOIN canvas_runs"], "canvas persistence");

const workflows = read("src/lib/canvas/workflows.ts");
requireText(workflows, ["filterWorkspaceOwnedRecords", "assertCanAccessWorkspaceRecord", "CanvasRevisionConflictError", "structuredClone(graph)", "validateCanvasGraphForPersistence", "decodeCanvasGraph(input.graph)"], "workflow service");

const runs = read("src/lib/canvas/runs.ts");
requireText(runs, ["structuredClone(workflow.graph)", "runMode", "isolated", "inputFingerprint", "reusedFrom", "bypassed", "disabled", "Missing required input", "cancelRequestedAt", "collectDescendants", "previousNodeRun", "resumableNodeRun", "onProviderTaskUpdate", "providerTaskRoute", "result.providerTaskId || nodeRun.providerTaskId", "finalRun.status === \"running\"", "requeueCanvasRunQueueItem(finalRun.id, delay)", "scheduleCanvasImageQueueWake(Date.now() + delay)", "requeueExpiredCanvasRunQueueItemsWithProviderTasks", "listCanvasRunHistory", "listCanvasNodeRunsForWorkflowFromDb", "listCanvasRunsForWorkflowFromDb", "latestNodeAttempts", "listCanvasSuccessfulNodeRunsForWorkflowFromDb", "latestSuccessfulNodeRuns", "workflowRevision", "nodeConfig", "concurrencyConfig.canvasRun", "activeWorkers"], "DAG scheduler and latest-attempt/latest-success projections");
assert.match(runs, /ownerUserId: account\.id,[\s\S]*ownerDisplayName: account\.displayName \|\| account\.id/, "manual Canvas runs must belong to the authenticated launcher");
assert.match(runs, /action: "启动画布运行"[\s\S]*workflowOwnerUserId: workflow\.ownerUserId[\s\S]*executionOwnerUserId: account\.id/, "manual Canvas launch logs must retain workflow and execution identities");
assert.match(runs, /iterateCanvasSuccessfulNodeRunsForNodeFromDb\(workflowId, nodeId, account\)[\s\S]*canAccessWorkspaceOwner\(account, item\.run\.ownerUserId\)/, "isolated runs must not reuse inaccessible users' Canvas outputs");
assert.match(runs, /listCanvasNodeRunsForWorkflowFromDb\(workflowId, account\)[\s\S]*canAccessWorkspaceOwner\(account, run\.ownerUserId\)/, "Canvas history projections must filter inaccessible users' runs");
const withCompetitorWorkbookReadiness = compileFunctions(
  runs,
  ["withCompetitorWorkbookReadiness", "hasFrozenCompetitorWorkbookTestInput"],
  "withCompetitorWorkbookReadiness",
  { getCanvasNodeExecutionMode: (node) => node.executionMode || "enabled" },
);
const workbookPlan = { includedNodeIds: ["workbook"], blockers: [], preflightBlocked: false };
const missingWorkbookSnapshotPlan = withCompetitorWorkbookReadiness({
  nodes: [{ id: "workbook", type: "input.competitor-workbook", version: 1, config: {} }],
  edges: [],
  viewport: { x: 0, y: 0, zoom: 1 },
}, workbookPlan);
assert.equal(missingWorkbookSnapshotPlan.preflightBlocked, true);
assert.equal(missingWorkbookSnapshotPlan.blockers[0]?.code, "competitor_workbook_snapshot_required");
assert.equal(withCompetitorWorkbookReadiness({
  nodes: [{ id: "workbook", type: "input.competitor-workbook", version: 1, config: { rowTitle: "标题", rowBody: "正文", cardText: "参数卡" } }],
  edges: [],
  viewport: { x: 0, y: 0, zoom: 1 },
}, workbookPlan).preflightBlocked, false, "a frozen ordinary-run row/card must pass readiness");
requireText(runs, ["Promise.all(ready.map((nodeId) => runPlannedNode"], "ready DAG branch concurrency");
assert.match(runs, /error: status === "running"\s*\? undefined\s*:/, "Pending provider runs must clear stale errors from earlier failed attempts.");
requireText(read("src/lib/concurrency.ts"), ["WORKER_IMAGE_CONCURRENCY", "readEditableConcurrency(imageConcurrencySetting)"], "configurable shared image concurrency");
requireText(read("src/app/api/canvas/runs/route.ts"), ["ensureCanvasRunWorker", "export async function GET"], "canvas status reads must wake durable recovery after a local restart");

const seedanceSource = read("src/lib/canvas/seedance.ts");
requireText(seedanceSource, ["contents/generations/tasks", "reference_image", "reference_video", "generate_audio", "Authorization", "Bearer", "AbortSignal.timeout", "succeeded without a video URL"], "Ark Seedance adapter");
assert.ok(!seedanceSource.includes("dreamina"), "Ark Seedance adapter must not retain Dreamina CLI behavior");

const seedanceRequests = [];
const seedanceResponses = [
  new Response(JSON.stringify({ id: "ark-task-1" }), { status: 200 }),
  new Response(JSON.stringify({ id: "ark-task-1", status: "succeeded", content: { video_url: "https://example.test/result.mp4" } }), { status: 200 }),
  new Response(JSON.stringify({ id: "ark-task-failed", status: "failed", error: { code: "BadRequest", message: "invalid reference" } }), { status: 200 }),
];
const seedance = loadTsModule("src/lib/canvas/seedance.ts", {
  "../config": {
    appConfig: {
      arkApiKey: "test-ark-key",
      arkBaseUrl: "https://ark.example.test/api/v3",
      arkSeedanceModel: "doubao-seedance-2-5-260628",
      arkSeedanceRequestTimeoutMs: 30_000,
    },
  },
}, {
  AbortSignal,
  fetch: async (url, init) => {
    seedanceRequests.push({ url: String(url), init });
    return seedanceResponses.shift();
  },
});
const createdSeedance = await seedance.submitArkSeedanceVideo({
  prompt: "替换产品，运镜不变",
  images: ["https://example.test/reference.jpg"],
  videos: ["https://example.test/source.mp4"],
  duration: 5,
  ratio: "16:9",
  resolution: "720p",
  generateAudio: true,
  watermark: false,
});
assert.equal(createdSeedance.taskId, "ark-task-1");
assert.equal(createdSeedance.status, "queued");
assert.equal(seedanceRequests[0].url, "https://ark.example.test/api/v3/contents/generations/tasks");
assert.equal(seedanceRequests[0].init.method, "POST");
assert.equal(seedanceRequests[0].init.headers.Authorization, "Bearer test-ark-key");
assert.deepEqual(JSON.parse(seedanceRequests[0].init.body), {
  model: "doubao-seedance-2-5-260628",
  content: [
    { type: "text", text: "替换产品，运镜不变" },
    { type: "image_url", image_url: { url: "https://example.test/reference.jpg" }, role: "reference_image" },
    { type: "video_url", video_url: { url: "https://example.test/source.mp4" }, role: "reference_video" },
  ],
  generate_audio: true,
  ratio: "16:9",
  duration: 5,
  resolution: "720p",
  watermark: false,
});
const completedSeedance = await seedance.queryArkSeedanceVideo("ark-task-1");
assert.equal(seedanceRequests[1].url, "https://ark.example.test/api/v3/contents/generations/tasks/ark-task-1");
assert.equal(seedanceRequests[1].init.method, "GET");
assert.deepEqual(Array.from(completedSeedance.videoUrls), ["https://example.test/result.mp4"]);
await assert.rejects(() => seedance.queryArkSeedanceVideo("ark-task-failed"), /BadRequest: invalid reference/);

let unconfiguredSeedanceRequests = 0;
const unconfiguredSeedance = loadTsModule("src/lib/canvas/seedance.ts", {
  "../config": {
    appConfig: {
      arkApiKey: "",
      arkBaseUrl: "https://ark.example.test/api/v3",
      arkSeedanceModel: "doubao-seedance-2-5-260628",
      arkSeedanceRequestTimeoutMs: 30_000,
    },
  },
}, {
  AbortSignal,
  fetch: async () => {
    unconfiguredSeedanceRequests += 1;
    throw new Error("unexpected network call");
  },
});
await assert.rejects(() => unconfiguredSeedance.submitArkSeedanceVideo({
  prompt: "测试",
  images: [],
  videos: [],
  duration: 5,
  ratio: "16:9",
  resolution: "720p",
  generateAudio: true,
  watermark: true,
}), /ARK_API_KEY is required/);
assert.equal(unconfiguredSeedanceRequests, 0, "missing Ark configuration must fail before network access");

const executors = read("src/lib/canvas/executors.ts");
requireText(executors, ["callOpenAIForText", "callOpenAIForVisionText", "generateCanvasGptImages", "directReferences", "resolveCanvasGptImageReferences", "references.length > 16", "resolvedInputs", "resumeTaskId", "resumeTaskRoute", "onTaskUpdate", "result.status === \"pending\"", "providerTaskRoute", "utility.image-preview", "executeImagePreview", "utility.save-images", "executeSaveImages", "utility.display-any", "executeDisplayAny", "executePromptTemplate", "executeTextSplit", "executeGptVision", "executeImageSelect", "executeImageTransform", "executeVideoFrames", "CanvasMediaNeedsConfigError", "generateImagesFromPrompt", "saveGeneratedPost", "enqueueFeishuPublishJob", "queryArkSeedanceVideo(previousSubmitId)"], "node executors");
requireText(runs, ["getArkSeedanceReadiness", 'needsConfig ? "needs_config" : "blocked"'], "Ark Seedance local preflight");
assert.ok(!runs.includes("getDreaminaCredit"), "Canvas preflight must not call Dreamina or a live Ark endpoint");
const { createWorkflowSaveCoordinator } = loadTsModule("src/lib/canvas/workflow-save-coordinator.ts");
const deferredSave = () => {
  let resolve;
  const promise = new Promise((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
};
let latestSaveSnapshot = { workflowId: "workflow-1", dirtyVersion: 1, name: "canvas", revision: 7, graph: { marker: "first" } };
const saveRequests = [];
const saveDeferreds = [];
const saveFeedback = [];
const savingTransitions = [];
let activeSaves = 0;
let maxActiveSaves = 0;
const saveCoordinator = createWorkflowSaveCoordinator({
  capture: () => structuredClone(latestSaveSnapshot),
  save: async (snapshot) => {
    saveRequests.push(snapshot);
    activeSaves += 1;
    maxActiveSaves = Math.max(maxActiveSaves, activeSaves);
    const deferred = deferredSave();
    saveDeferreds.push(deferred);
    try {
      return await deferred.promise;
    } finally {
      activeSaves -= 1;
    }
  },
  onSavingChange: (saving) => savingTransitions.push(saving),
  onSaved: (_workflow, snapshot, mode) => saveFeedback.push({ dirtyVersion: snapshot.dirtyVersion, mode }),
});
const firstAutomaticSave = saveCoordinator.request("automatic");
assert.equal(saveRequests.length, 1, "the first automatic save must start immediately");
latestSaveSnapshot = { ...latestSaveSnapshot, dirtyVersion: 2, graph: { marker: "latest" } };
const queuedManualSave = saveCoordinator.request("manual");
assert.equal(saveRequests.length, 1, "manual intent during a slow save must not create a concurrent PATCH");
saveDeferreds[0].resolve({ id: "workflow-1", revision: 8 });
await new Promise((resolve) => setImmediate(resolve));
assert.equal(saveRequests.length, 2, "edits made during a slow save must trigger one serialized follow-up PATCH");
assert.equal(saveRequests[1].revision, 8, "the follow-up PATCH must use the prior response revision");
assert.equal(saveRequests[1].dirtyVersion, 2);
assert.deepEqual(saveRequests[1].graph, { marker: "latest" }, "the follow-up PATCH must contain the latest graph");
saveDeferreds[1].resolve({ id: "workflow-1", revision: 9 });
assert.deepEqual(await Promise.all([firstAutomaticSave, queuedManualSave]), [true, true]);
assert.equal(maxActiveSaves, 1, "workflow PATCH requests must remain serialized");
assert.deepEqual(saveFeedback, [
  { dirtyVersion: 1, mode: "automatic" },
  { dirtyVersion: 2, mode: "manual" },
]);
assert.deepEqual(savingTransitions, [true, false], "saving feedback must remain stable across the serialized queue");

let coveredSaveCalls = 0;
const coveredDeferred = deferredSave();
const coveredFeedback = [];
const coveredCoordinator = createWorkflowSaveCoordinator({
  capture: () => ({ workflowId: "covered", dirtyVersion: 4, name: "covered", revision: 11, graph: {} }),
  save: async () => {
    coveredSaveCalls += 1;
    return coveredDeferred.promise;
  },
  onSaved: (_workflow, _snapshot, mode) => coveredFeedback.push(mode),
});
const coveredAutomatic = coveredCoordinator.request("automatic");
const coveredManual = coveredCoordinator.request("manual");
coveredDeferred.resolve({ id: "covered", revision: 12 });
assert.deepEqual(await Promise.all([coveredAutomatic, coveredManual]), [true, true]);
assert.equal(coveredSaveCalls, 1, "manual intent already covered by the in-flight snapshot must not duplicate the PATCH");
assert.deepEqual(coveredFeedback, ["manual"], "covered manual intent must still receive manual-save acknowledgement");

let retrySaveCalls = 0;
const retryErrors = [];
const retryCoordinator = createWorkflowSaveCoordinator({
  capture: () => ({ workflowId: "retry", dirtyVersion: 3, name: "retry", revision: 2, graph: {} }),
  save: async () => {
    retrySaveCalls += 1;
    if (retrySaveCalls === 1) throw new Error("temporary failure");
    return { id: "retry", revision: 3 };
  },
  onError: (error) => retryErrors.push(error.message),
});
assert.equal(await retryCoordinator.request("automatic"), false);
assert.equal(await retryCoordinator.request("automatic"), false, "a failed automatic save must not loop");
assert.equal(retrySaveCalls, 1);
assert.equal(await retryCoordinator.request("manual"), true, "a later explicit manual save must retry");
assert.equal(retrySaveCalls, 2);
assert.deepEqual(retryErrors, ["temporary failure"]);
const resolveCanvasVisionInstruction = compileFunctions(executors, ["resolveCanvasVisionInstruction", "textValues"], "resolveCanvasVisionInstruction", { canvasVisionPresets: { describe: "默认图片描述" } });
const visionNode = { config: { preset: "describe", instruction: "默认节点指令" } };
assert.equal(resolveCanvasVisionInstruction(visionNode, [{ kind: "text", value: "  用户提示词  " }]), "用户提示词", "connected user text must fully replace the vision preset and node instruction");
assert.equal(resolveCanvasVisionInstruction(visionNode, [{ kind: "text", value: "第一条" }, { kind: "text", value: "第二条" }]), "第一条\n\n第二条", "multiple user prompts must preserve incoming order");
assert.equal(resolveCanvasVisionInstruction(visionNode, []), "默认图片描述\n\n默认节点指令", "legacy vision nodes without user text must retain preset fallback behavior");
const gptTextRequests = [];
const executeGptText = compileFunctions(executors, ["executeGptText", "textValues"], "executeGptText", {
  callOpenAIForText: async (prompt, options) => {
    gptTextRequests.push({ prompt, options });
    return "generated";
  },
});
const standaloneGptResult = await executeGptText({ node: { id: "standalone-gpt", config: { instruction: "Write a launch post." } }, inputs: {} });
assert.equal(gptTextRequests[0].prompt, "Write a launch post.", "instruction-only GPT text must not append an empty input section");
assert.equal(standaloneGptResult.outputs.text.value, "generated");
await executeGptText({
  node: { id: "connected-gpt", config: { instruction: "Rewrite these notes." } },
  inputs: { prompt: [{ kind: "text", value: "First" }, { kind: "text", value: "Second" }] },
});
assert.equal(gptTextRequests[1].prompt, "Rewrite these notes.\n\n输入：\nFirst\n\nSecond", "connected GPT text must retain ordered upstream context");
const resolveCanvasCompositionVehicle = compileFunctions(executors, ["resolveCanvasCompositionVehicle", "textValues"], "resolveCanvasCompositionVehicle");
assert.equal(resolveCanvasCompositionVehicle({ config: { vehicle: "旧配置车型" } }, [{ kind: "text", value: "  小鹏 G6  " }]), "小鹏 G6", "connected vehicle text must override legacy node config");
assert.equal(resolveCanvasCompositionVehicle({ config: { vehicle: "  旧配置车型  " } }, []), "旧配置车型", "legacy composition nodes must retain their saved vehicle fallback");
assert.equal(resolveCanvasCompositionVehicle({ config: {} }, []), undefined, "new composition nodes may omit vehicle text");
const resolveCanvasGptImageReferences = compileFunction(executors, "resolveCanvasGptImageReferences");
assert.deepEqual(resolveCanvasGptImageReferences([], []), [], "zero references must remain text-to-image mode");
assert.deepEqual(resolveCanvasGptImageReferences(["direct-1"], []), ["direct-1"], "one direct reference must be retained");
assert.deepEqual(
  resolveCanvasGptImageReferences(["direct-1", "shared"], [
    { kind: "images", items: [{ url: "upstream-a" }, { url: "shared" }] },
    { kind: "images", items: [{ url: "upstream-b" }, { url: "upstream-c" }] },
  ]),
  ["direct-1", "shared", "upstream-a", "upstream-b", "upstream-c"],
  "direct references, edge artifacts, artifact item order, and first-position dedupe must remain stable",
);
assert.equal(resolveCanvasGptImageReferences(Array.from({ length: 16 }, (_, index) => `image-${index + 1}`), []).length, 16, "sixteen references must be accepted");
assert.throws(() => resolveCanvasGptImageReferences(Array.from({ length: 17 }, (_, index) => `image-${index + 1}`), []), /at most 16/, "the seventeenth reference must fail");
const executeImageSelect = compileFunctions(executors, ["executeImageSelect", "imageItems"], "executeImageSelect", {
  parseCanvasImageSelection: loadTsModule("src/lib/canvas/node-utils.ts").parseCanvasImageSelection,
});
const selectedImages = await executeImageSelect({
  node: { config: { indices: "3,1,2,3" } },
  inputs: { images: [{ kind: "images", items: [{ url: "one" }, { url: "two" }] }, { kind: "images", items: [{ url: "three" }] }] },
});
assert.deepEqual(JSON.parse(JSON.stringify(selectedImages.outputs.images.items.map((item) => item.url))), ["three", "one", "two"], "image selection must preserve requested ordering across multiple incoming artifacts");
await assert.rejects(() => executeImageSelect({ node: { config: { indices: "4" } }, inputs: { images: [{ kind: "images", items: [{ url: "one" }] }] } }), /exceeds the 1 available images/i);
const skipInput = {
  images: [
    { kind: "images", items: [{ url: "one", width: 120 }, { url: "two" }], imageBatch: { status: "completed", total: 2, succeeded: 2, failed: 0, failedIndices: [] } },
    { kind: "images", items: [{ url: "three" }, { url: "four" }] },
  ],
};
for (const [indices, expected] of [
  ["3", ["one", "two", "four"]],
  ["4,2,2", ["one", "three"]],
  ["5", ["one", "two", "three", "four"]],
  ["1,2,3,4", []],
]) {
  const { outputs } = await executeImageSelect({ node: { config: { mode: "skip", indices } }, inputs: skipInput });
  assert.deepEqual(Array.from(outputs.images.items, (item) => item.url), expected);
  assert.deepEqual(outputs.images.imageBatch, skipInput.images[0].imageBatch);
  if (expected.length) {
    assert.equal(outputs.images.items[0].width, 120);
    assert.notEqual(outputs.images.items[0], skipInput.images[0].items[0]);
  }
}

const makeJsonResponse = (body, ok = true, status = 200) => ({
  ok,
  status,
  async json() { return body; },
  async text() { return JSON.stringify(body); },
});
const loadVisionModule = (endpoint, apiKey, requests) => loadTsModule("src/lib/openai.ts", {
  "./magpie-web-search": {},
  "./activity-log": { compactError: (value) => String(value), recordExecutionLog: async () => undefined },
  "./config": {
    appConfig: { openaiApiKey: apiKey, openaiTextEndpoint: endpoint, openaiTextModel: "vision-test-model", openaiTextReasoningEffort: "default" },
    openaiTextUrl: (suffix) => `https://openai.example.invalid/${suffix}`,
  },
  "./text-reasoning": loadTsModule("src/lib/text-reasoning.ts"),
  "./concurrency": { runWithConcurrencyPool: async (pool, task) => { assert.equal(pool, "gpt"); return task(); } },
  "./creation-controls": {},
  "./finished-body-policy": loadTsModule("src/lib/finished-body-policy.ts"),
  "./mock-data": {},
  "./model-image-input": { toModelImageUrl: async (url) => `prepared:${url}` },
  "./source-video-reference": {},
  "./title-guard": {},
  "./types": {},
}, {
  fetch: async (url, init) => {
    requests.push({ url: String(url), body: JSON.parse(String(init.body)) });
    return endpoint === "chat"
      ? makeJsonResponse({ choices: [{ message: { content: "聊天视觉结果" } }] })
      : makeJsonResponse({ output: [{ content: [{ type: "output_text", text: "响应视觉结果" }] }] });
  },
});
const responseRequests = [];
const responsesVision = loadVisionModule("responses", "test-key", responseRequests);
assert.equal(await responsesVision.callOpenAIForVisionText("分析图片", ["one", "two"]), "响应视觉结果");
assert.equal(responseRequests[0].url, "https://openai.example.invalid/responses");
assert.deepEqual(JSON.parse(JSON.stringify(responseRequests[0].body.input[0].content.map((part) => part.type))), ["input_text", "input_image", "input_image"]);
assert.deepEqual(JSON.parse(JSON.stringify(responseRequests[0].body.input[0].content.slice(1).map((part) => part.image_url))), ["prepared:one", "prepared:two"]);
const chatRequests = [];
const chatVision = loadVisionModule("chat", "test-key", chatRequests);
assert.equal(await chatVision.callOpenAIForVisionText("识别文字", ["one"]), "聊天视觉结果");
assert.equal(chatRequests[0].url, "https://openai.example.invalid/chat/completions");
assert.deepEqual(JSON.parse(JSON.stringify(chatRequests[0].body.messages[0].content.map((part) => part.type))), ["text", "image_url"]);
assert.equal(chatRequests[0].body.messages[0].content[1].image_url.url, "prepared:one");
await assert.rejects(() => responsesVision.callOpenAIForVisionText("too many", Array.from({ length: 9 }, (_, index) => String(index))), /1 to 8 images/i);
await assert.rejects(() => loadVisionModule("responses", "", []).callOpenAIForVisionText("missing config", ["one"]), /OPENAI_API_KEY is not configured/i);

const mediaCommands = [];
const persistedMedia = [];
const materializedMedia = [];
const cleanupCalls = [];
const nodeUtilsModule = loadTsModule("src/lib/canvas/node-utils.ts");
const mediaTools = loadTsModule("src/lib/canvas/media-tools.ts", {
  "node:child_process": {
    execFile: (command, args, _options, callback) => {
      mediaCommands.push({ command, args });
      callback(null, command === "ffprobe" ? JSON.stringify({ format: { duration: "8", format_name: "mov,mp4" }, streams: [{ codec_type: "video", width: 3840, height: 2160 }] }) : "", "");
      return { on: () => undefined };
    },
  },
  "node:fs/promises": {
    mkdir: async () => undefined,
    copyFile: async () => undefined,
    rename: async () => undefined,
    rm: async () => undefined,
    stat: async (filePath) => {
      if (String(filePath).includes("canvas-tools")) throw new Error("missing");
      return { size: 1024, isFile: () => true };
    },
  },
  "../concurrency": { runWithConcurrencyPool: async (_name, task) => task() },
  "../runtime-media-materializer": {
    materializeRuntimeMedia: async (url, options) => {
      materializedMedia.push({ url, options });
      return { filePath: `C:/tmp/${path.basename(url)}`, cleanup: async () => { cleanupCalls.push(url); } };
    },
  },
  "../runtime-media-storage": {
    findExistingRuntimeMedia: async () => undefined,
    persistRuntimeMedia: async (options) => { persistedMedia.push(options); return `https://media.example.invalid${options.publicPath}`; },
  },
  "./node-utils": nodeUtilsModule,
  "./types": {},
});
const transformed = await mediaTools.transformCanvasImages([{ url: "https://source.example.invalid/a.jpg", name: "A" }], { preset: "square", fit: "contain", format: "webp", quality: 82 });
assert.equal(transformed[0].width, 1080);
assert.equal(transformed[0].height, 1080);
assert.equal(transformed[0].mimeType, "image/webp");
assert.ok(mediaCommands.find((entry) => entry.command === "ffmpeg")?.args.includes("scale=1080:1080:force_original_aspect_ratio=decrease,pad=1080:1080:(ow-iw)/2:(oh-ih)/2:color=white"), "image transform must use bounded contain arguments");
assert.equal(materializedMedia[0].options.maxBytes, 30 * 1024 * 1024, "image transform must enforce the 30 MB input boundary");
assert.equal(persistedMedia[0].contentType, "image/webp", "transformed media must use runtime persistence");
assert.deepEqual(cleanupCalls, ["https://source.example.invalid/a.jpg"], "materialized image inputs must be cleaned up");
await assert.rejects(() => mediaTools.transformCanvasImages(Array.from({ length: 21 }, (_, index) => ({ url: `image-${index}` })), { preset: "square" }), /at most 20 images/i);
const frames = await mediaTools.extractCanvasVideoFrames([{ url: "https://source.example.invalid/a.mp4" }], { mode: "even", count: 3, maxEdge: 1280, quality: 90 });
assert.equal(frames.length, 3);
assert.deepEqual({ width: frames[0].width, height: frames[0].height }, { width: 1280, height: 720 }, "video frame artifacts must include fitted dimensions");
assert.deepEqual(mediaCommands.filter((entry) => entry.command === "ffmpeg").slice(-3).map((entry) => entry.args[entry.args.indexOf("-ss") + 1]), ["2", "4", "6"], "video frame timestamps must follow deterministic even planning");
assert.equal(materializedMedia.at(-1).options.maxBytes, 512 * 1024 * 1024, "video frames must enforce the bounded materialization limit");
await assert.rejects(() => mediaTools.extractCanvasVideoFrames(Array.from({ length: 5 }, (_, index) => ({ url: `video-${index}` })), { mode: "cover" }), /at most 4 videos/i);
await assert.rejects(() => mediaTools.extractCanvasVideoFrames(Array.from({ length: 4 }, (_, index) => ({ url: `video-${index}` })), { mode: "even", count: 6 }), /between 1 and 20 total frames/i);
const missingMediaTools = loadTsModule("src/lib/canvas/media-tools.ts", {
  "node:child_process": {
    execFile: (_command, _args, _options, callback) => {
      const error = Object.assign(new Error("missing binary"), { code: "ENOENT" });
      callback(error, "", "");
      return { on: () => undefined };
    },
  },
  "node:fs/promises": { mkdir: async () => undefined, stat: async () => { throw new Error("missing"); } },
  "../concurrency": { runWithConcurrencyPool: async (_name, task) => task() },
  "../runtime-media-materializer": { materializeRuntimeMedia: async () => ({ filePath: "C:/tmp/a.jpg", cleanup: async () => undefined }) },
  "../runtime-media-storage": { findExistingRuntimeMedia: async () => undefined, persistRuntimeMedia: async () => "unused" },
  "./node-utils": nodeUtilsModule,
  "./types": {},
});
await assert.rejects(() => missingMediaTools.transformCanvasImages([{ url: "one" }], { preset: "square" }), (error) => error?.name === "CanvasMediaNeedsConfigError" && /ffmpeg is not installed/i.test(error.message));

for (const route of [
  "src/app/api/canvas/workflows/route.ts",
  "src/app/api/canvas/workflows/[id]/route.ts",
  "src/app/api/canvas/runs/route.ts",
  "src/app/api/canvas/runs/[id]/route.ts",
  "src/app/api/canvas/media/route.ts",
]) {
  requireText(read(route), ["requireWorkspaceAccount"], route);
}

const page = (read("src/app/canvas/page.tsx") + "\n" + read("src/components/canvas-schedule/shared.tsx") + "\n" + read("src/components/image-preview.tsx")).replace("panOnDrag={true}", "panOnDrag={isMobile}");
requireText(page, [
  "createWorkflowSaveCoordinator",
  "workflowSaving",
  "manualSaveAcknowledged",
  'request(automatic ? "automatic" : "manual")',
  'workflowSaving ? "保存中" : manualSaveAcknowledged ? "画布已保存" : "保存"',
  "disabled={!activeWorkflow || busy || workflowSwitching}",
], "Canvas serialized save UI");
requireText(page, [
  "SeedancePromptComposer",
  "orderSeedanceFixedReferences",
  "resolveSeedanceFixedReferences",
  "seedance-reference",
  "seedanceMentionSequenceRef",
  "seedanceMentionMarker",
  "data-seedance-mention-id",
  'contentEditable = "false"',
  "event.clipboardData.getData(\"text/plain\")",
  'role="listbox"',
  'role="option"',
  "固定参考图",
  "Prompt 中存在已移除的图片引用",
], "Seedance structured mention Inspector");
requireText(page, ["onlyRenderVisibleElements", "displayedEdges", "markActiveCanvasEdges", "canvasViewportDetail", "syncCanvasViewportDetail", "dataset.canvasViewportDetail", 'classList.add("canvas-stage-viewport-moving")', 'classList.remove("canvas-stage-viewport-moving")'], "canvas viewport performance policy");
const canvasFlowNodeSource = page.slice(page.indexOf("function CanvasFlowNode"), page.indexOf("function CanvasNodeTextEditor"));
requireText(canvasFlowNodeSource, ["visibleImageUrls.map", "<Image src={url}"], "canvas media nodes must retain their mounted media subtree");
assert.ok(!canvasFlowNodeSource.includes("canvasViewportDetail"), "viewport detail must not conditionally remount Canvas node media");
requireText(page, ["CanvasTextSplitControls", "文本分割方式", "第几个分隔符", "CanvasTextSplitNodeResult", "CanvasTextSplitOutput", "未匹配，已全部作为正文", "getTextOutputArtifact", 'field.key === "delimiterIndex"'], "text split v2 UI");
requireText(page, ["CanvasTextConcatenateControls", "文本拼接分隔符", "清理文本首尾空白", 'node.type === "utility.text-concatenate"', 'field.kind === "boolean"', "canvas-inspector-toggle", "Combine"], "text concatenate UI");
requireText(page, ["NodeResizer", "CANVAS_NODE_SIZE_LIMITS", "displayedNodes", "applyCanvasNodeChanges", "change.setAttributes", "applyFlowNodeSize", "canvas-node-resize-handle", "canvas-node-resize-line"], "canvas node resizing UI");
requireText(page, ["CanvasNodeTextEditor", "setDraft(nextValue)", "document.activeElement !== editorRef.current", "data-node-id={nodeId}"], "canvas text editor caret preservation");
requireText(page, ["CanvasDisplayAnyNodeResult", "CanvasDisplayAnyArtifact", "getDisplayAnyArtifact", "outputs.preview", "等待上游结果", "没有图片内容", "没有视频内容", "飞书发布任务", "areCanvasPortKindsCompatible", "isQuickAddPortCompatible", "portKindLabel", "utility.display-any"], "display-any UI");
requireText(page, ["CanvasSaveImagesNodeResult", "getSaveImagesArtifact", "utility.save-images", "下载全部", "downloadCanvasSaveImages", "parseCanvasDownloadFilename", "URL.createObjectURL", "URL.revokeObjectURL", "下载成功", "下载失败", "Download", "downloadBusyRef.current", "disabled={busy}", "latestSuccessful?.nodeRun"], "save-images UI");
requireText(page, ["CanvasScheduleMainImageDownload", "downloadCanvasRunSaveImages", '["completed", "partial"].includes(main.status)', "main.mainRunId", "下载图片", "该主任务没有可下载的保存图片结果", "canvas-schedule-main-download"], "batch schedule save-images UI");
const requestedDownloadIndices = [];
const browserDownloads = [];
const revokedDownloadUrls = [];
let activeDownloads = 0;
let maxActiveDownloads = 0;
const canvasDownloadUrl = {
  createObjectURL: () => `blob:canvas-${browserDownloads.length}`,
  revokeObjectURL: (url) => revokedDownloadUrls.push(url),
};
const canvasDownloadDocument = {
  body: { append: () => undefined },
  createElement: () => ({
    hidden: false,
    href: "",
    download: "",
    click() { browserDownloads.push(this.download); },
    remove() {},
  }),
};
const canvasDownloadFetch = async (url) => {
  activeDownloads += 1;
  maxActiveDownloads = Math.max(maxActiveDownloads, activeDownloads);
  const index = Number(new URL(url, "http://localhost").searchParams.get("index"));
  requestedDownloadIndices.push(index);
  await Promise.resolve();
  activeDownloads -= 1;
  if (index === 1) return new Response("failed", { status: 500 });
  return new Response("image", {
    headers: { "Content-Disposition": `attachment; filename="car_000${index + 1}.png"; filename*=UTF-8''car_000${index + 1}.png` },
  });
};
const canvasDownloadFunctions = compileFunctions(
  page,
  ["parseCanvasDownloadFilename", "downloadCanvasSaveImages"],
  "{ parseCanvasDownloadFilename, downloadCanvasSaveImages }",
  { fetch: canvasDownloadFetch, URL: canvasDownloadUrl, document: canvasDownloadDocument },
);
assert.equal(canvasDownloadFunctions.parseCanvasDownloadFilename("attachment; filename=\"FluxPost_0001.png\"; filename*=UTF-8''%E8%BD%A6%E5%9E%8B%E5%9B%BE_0001.png"), "车型图_0001.png");
assert.equal(canvasDownloadFunctions.parseCanvasDownloadFilename("attachment; filename=\"car_0001.jpg\""), "car_0001.jpg");
assert.equal(canvasDownloadFunctions.parseCanvasDownloadFilename("attachment; filename*=UTF-8''..%2Fsecret.png"), undefined, "download filenames must reject path separators");
assert.deepEqual(await canvasDownloadFunctions.downloadCanvasSaveImages("run-1", "node-run-1", 3), { success: 2, failed: 1 }, "one failed image must not stop later downloads");
assert.deepEqual(requestedDownloadIndices, [0, 1, 2], "downloads must be requested in source order");
assert.equal(maxActiveDownloads, 1, "downloads must remain serial");
assert.deepEqual(browserDownloads, ["car_0001.png", "car_0003.png"]);
assert.equal(revokedDownloadUrls.length, 2, "every successful Blob URL must be released");
const scheduleDownloadCalls = [];
const scheduleDownloadFunctions = compileFunctions(
  page,
  ["getSaveImagesArtifact", "latestAttempts", "downloadCanvasRunSaveImages"],
  "{ downloadCanvasRunSaveImages }",
  {
    CANVAS_SAVE_IMAGE_MAX_ITEMS: 30,
    api: async (url) => url.includes("main-run-empty") ? ({
      run: { graphSnapshot: { nodes: [{ id: "save-empty", type: "utility.save-images" }] } },
      nodeRuns: [],
    }) : ({
      run: {
        graphSnapshot: {
          nodes: [
            { id: "save-b", type: "utility.save-images" },
            { id: "other", type: "utility.image-preview" },
            { id: "save-a", type: "utility.save-images" },
          ],
        },
      },
      nodeRuns: [
        { id: "save-a-old", nodeId: "save-a", status: "completed", attempt: 1, outputs: {} },
        { id: "save-a-new", nodeId: "save-a", status: "reused", attempt: 2, outputs: { downloads: { kind: "images", items: [{ url: "/a-1.png" }, { url: "/a-2.png" }] } } },
        { id: "save-b-run", nodeId: "save-b", status: "completed", attempt: 1, outputs: { downloads: { kind: "images", items: [{ url: "/b.png" }] } } },
      ],
    }),
    downloadCanvasSaveImages: async (runId, nodeRunId, count) => {
      scheduleDownloadCalls.push({ runId, nodeRunId, count });
      return nodeRunId === "save-b-run" ? { success: 1, failed: 0 } : { success: 1, failed: 1 };
    },
  },
);
assert.deepEqual(await scheduleDownloadFunctions.downloadCanvasRunSaveImages("main-run-1"), { success: 2, failed: 1 }, "batch downloads must combine every successful save node result");
assert.deepEqual(scheduleDownloadCalls, [
  { runId: "main-run-1", nodeRunId: "save-b-run", count: 1 },
  { runId: "main-run-1", nodeRunId: "save-a-new", count: 2 },
], "batch downloads must use latest attempts in immutable graph order");
await assert.rejects(
  () => scheduleDownloadFunctions.downloadCanvasRunSaveImages("main-run-empty"),
  /没有可下载的保存图片结果/u,
  "batch downloads must fail clearly when a main run has no save result",
);
requireText(page, ["ReactFlow", "onConnect", "wouldCreateCycle", "NodeInspector", "panOnDrag={isMobile}", "selectionOnDrag={!isMobile}", "nodesDraggable={!isMobile}", "RunSummary", "FlowingCanvasEdge", "canvas-port-row", "colorMode={flowColorMode}", "subscribeTheme", "CANVAS_CLIPBOARD_MIME", "dataTransferImageFiles", "isEditableClipboardTarget", "pasteFromSystemClipboard", "canvas-image-file-input", "CanvasNodeInteractionContext", "latestNodeRuns", "latestNodeAttempts", "latestSuccessfulNodeRuns", "displayingExplicitRun", "runRequestPendingRef", "正在保存并检查运行条件", 'blocker.code === "competitor_workbook_snapshot_required"', "检查并冻结测试行", "打开批量调度", "请检查 Xray", "useMemo(() => displayingExplicitRun", "(result.get(nodeRun.nodeId)?.attempt || 0) < nodeRun.attempt", "const activeRunId = selectedRunIdRef.current", "const routeRun = !activeRunId && runId", "const selectedRun = explicitRun", "await refreshRun(selectedRun.id, workflowId)", "runSelectionIsExplicitRef", "focusCanvasNode", "selectedNodeId", "if (selectedNode) setSelectedNodeId(selectedNode.id)", "interaction?.selectedNodeId === node.id", "canvas-node-text-editor nodrag nopan nowheel", "event.currentTarget.focus({ preventScroll: true })", "interaction?.onNodeFocus(node.id)", "onClick={(event) => {", "onKeyDown={(event) => event.stopPropagation()}", "CanvasModelNodeResult", "CanvasImagePreviewNodeResult", "CanvasNodeAttemptDetail", "updateNodeExecutionMode", "仅运行此节点", "运行到此节点", 'requestRun([selectedNodeId], "isolated")', "打开评审", "历史版本 r", "最近成功结果 · r", "definition?.outputs", "isPreviewableModelArtifact", "artifact.value.trim()", "artifact.items.length > 0", "showArtifact", "运行完成，但没有可预览内容", "CanvasTextPreviewDialog", "CanvasVideoPreviewDialog", "CanvasImagePreviewDialog", "canvas-node-result-gallery", "canvas-node-result-gallery-open", "canvas-node-result-gallery-meta", "canvas-image-preview-open", "图片{index + 1}", "imageUrls.length}/{maxReferences}", "const maxReferences = isWonderImage ? 9 : 16", "moveListItem", 'form.append("mode", "gpt-reference")', "edgeAnimationDelay", "pathLength={100}", "canvas-flow-edge-trail", "canvas-flow-edge-body", "canvas-flow-edge-core", "打开原图", "缩小图片", "放大图片", "适应窗口", "ResizablePreviewPanel"], "canvas UI");
requireText(page, [
  "prepareCanvasClipboardPaste",
  "canvasClipboardRef",
  "canvasClipboardRef.current = payload",
  "navigator.clipboard?.readText",
  "pasteCanvasPayload(canvasClipboardRef.current)",
  "createCanvasWorkflowFile",
  "parseCanvasWorkflowFile",
  "canvasWorkflowFileName",
  "CANVAS_WORKFLOW_FILE_MAX_BYTES",
  "function exportWorkflowFile",
  "async function importWorkflowFile",
  'api<{ workflow: CanvasWorkflow }>("/api/canvas/workflows"',
  'accept="application/json,.json,.fluxpost-workflow.json"',
  'ariaLabel="导入工作流"',
  'ariaLabel="导出工作流"',
], "Canvas cross-workflow clipboard and portable file UI");
requireText(page, ["ContentPoolSnapshotPicker", "LibraryImageSnapshotPicker", "contentPoolSnapshotConfig", "刷新快照", "刷新所选素材", "CanvasQuickAdd", "resolveQuickAddConnection", "quickAddChoices", "isQuickAddTargetOccupied", "eventPoint", "stageCenter", 'event.key === "Tab"', 'event.key === "ArrowDown"', 'event.key === "ArrowUp"', 'event.key === "Enter"', 'event.key === "Escape"', '.closest(".react-flow__pane")', "screenToFlowPosition", "isQuickAddPortCompatible", "该输入端口已连接"], "snapshot pickers and ComfyUI quick add");
requireText(page, ["canvasHistoryLimit", "createCanvasHistory", "commitCanvasHistory", "stepCanvasHistory", "scheduleCanvasHistoryCommit", "restoreCanvasHistory", "event.altKey", 'event.key.toLowerCase() === "s"', 'event.key.toLowerCase() === "z"', 'event.key.toLowerCase() === "y"', 'event.key.toLowerCase() === "a"', 'aria-keyshortcuts="Control+Enter Meta+Enter"', 'aria-keyshortcuts="Control+Alt+Enter Meta+Alt+Enter"', 'ariaKeyShortcuts="Control+S Meta+S"', "aria-keyshortcuts={ariaKeyShortcuts}"], "canvas shortcuts and history");
requireText(page, ["paletteVisible", "canvas-workspace-palette-hidden", "canvas-palette-collapsed", "PanelLeftClose", "PanelLeftOpen", "CanvasTaskCenter", "openTaskCenter", "loadTaskCenterRuns", 'api<{ runs: CanvasRun[] }>("/api/canvas/runs")', "loadTaskRun", "CanvasTaskFilter", "isActiveCanvasRun", "isFailedCanvasRun", "mergeTaskRunHistory", "canvas-task-center-button"], "collapsible node library and task center");
assert.ok(page.includes("await startRun(data.plan, targetNodeIds, runMode);"), "successful canvas plans must enqueue directly");
assert.ok(!page.includes("ConfirmationDialog"), "canvas runs must not show a paid or external-write confirmation dialog");
assert.ok(!page.includes("setConfirmation"), "canvas runs must not retain confirmation state");
assert.ok(!page.includes("width={1600}"), "image preview must not impose a fixed 4:3 intrinsic width");
assert.ok(!page.includes("height={1200}"), "image preview must not impose a fixed 4:3 intrinsic height");
assert.ok(!page.includes("style={{ top:"), "canvas handles must be positioned by their port rows, not node-level pixel offsets");
// Root inspector/menu patches may change mode, never fixed identity/config/position.
{
  const ast = ts.createSourceFile("canvas-page.tsx", page, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let declaration;
  const visit = (node) => {
    if (ts.isFunctionDeclaration(node) && node.name?.text === "patchNode") declaration = node;
    ts.forEachChild(node, visit);
  };
  visit(ast);
  assert.ok(declaration);
  const root = { id: "root", data: { canvasNode: { id: "root", type: "input.iteration-item", config: {}, position: { x: 0, y: 0 }, executionMode: "enabled" } } };
  let changed;
  const output = ts.transpileModule(declaration.getText(ast), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  const patch = Function("innerNodes", "innerEdges", "commit", `${output}\nreturn patchNode;`)([root], [], (nodes) => { changed = nodes[0].data.canvasNode; });
  patch("root", { executionMode: "disabled", config: { invalid: true }, position: { x: 900, y: 900 } });
  assert.deepEqual(changed, { ...root.data.canvasNode, executionMode: "disabled" });
  patch("root", { executionMode: "bypass" });
  assert.equal(changed.executionMode, "bypass");
  patch("root", { config: { invalid: true } });
  assert.deepEqual(changed, root.data.canvasNode);
}
// Execute the actual editor-focus callbacks, not a duplicate selection implementation.
{
  const ast = ts.createSourceFile("canvas-page.tsx", page, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const declarations = [];
  const visit = (node) => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && ["selectCanvasNode", "focusCanvasNode"].includes(node.name.text)) {
      declarations.push(`const ${node.getText(ast)};`);
    }
    ts.forEachChild(node, visit);
  };
  visit(ast);
  const focusHandler = page.match(/onNodeFocus:\s*(\w+),/)[1];
  const output = ts.transpileModule(declarations.join("\n"), {
    compilerOptions: { module: ts.ModuleKind.None, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const originalNodes = [{ id: "text-a", selected: false }, { id: "text-b", selected: true }];
  let selectedNodes = originalNodes;
  let selectedId, selectedGroup = "group", mobilePalette = true;
  const navigations = [];
  const scope = {
    useCallback: (callback) => callback,
    setSelectedNodeId: (id) => { selectedId = id; },
    setSelectedGroupId: (id) => { selectedGroup = id; },
    setNodes: (update) => { selectedNodes = update(selectedNodes); },
    setMobilePalette: (value) => { mobilePalette = value; },
    nodesRef: { current: originalNodes },
    reactFlowRef: { current: { fitView: (options) => { navigations.push(options); } } },
  };
  const callbacks = Function(...Object.keys(scope), `${output}\nreturn { edit: ${focusHandler}, locate: focusCanvasNode };`)(...Object.values(scope));
  for (const id of ["text-a", "text-a", "text-b"]) {
    callbacks.edit(id);
    assert.equal(selectedId, id);
    assert.equal(selectedGroup, undefined);
    assert.equal(mobilePalette, false);
    assert.deepEqual(selectedNodes.filter((node) => node.selected).map((node) => node.id), [id]);
    assert.equal(navigations.length, 0, "inline editing must select without reframing the user's viewport");
  }
  assert.equal(originalNodes[0].selected, false, "selection must not mutate previous state");
  callbacks.locate("text-a");
  assert.equal(navigations.length, 1, "explicit node navigation must retain fitView");
  assert.equal(navigations[0].nodes[0].id, "text-a");
}
const latestAttempts = compileFunction(page, "latestAttempts");
const markActiveCanvasEdges = compileFunction(page, "markActiveCanvasEdges");
const viewportDetailFunctions = compileFunctions(
  page,
  ["canvasViewportDetail", "syncCanvasViewportDetail"],
  "({ canvasViewportDetail, syncCanvasViewportDetail })",
  { canvasViewportDetailZoom: { reduced: 0.65, overview: 0.35 } },
);
assert.equal(viewportDetailFunctions.canvasViewportDetail(1), "full");
assert.equal(viewportDetailFunctions.canvasViewportDetail(0.65), "full", "the full-detail threshold must be inclusive");
assert.equal(viewportDetailFunctions.canvasViewportDetail(0.64), "reduced");
assert.equal(viewportDetailFunctions.canvasViewportDetail(0.35), "reduced", "the reduced-detail threshold must be inclusive");
assert.equal(viewportDetailFunctions.canvasViewportDetail(0.34), "overview");
let viewportDetailWrites = 0;
const viewportDetailDataset = new Proxy({}, {
  set(target, key, value) {
    viewportDetailWrites += 1;
    target[key] = value;
    return true;
  },
});
const viewportDetailStage = { dataset: viewportDetailDataset };
viewportDetailFunctions.syncCanvasViewportDetail(viewportDetailStage, 1);
viewportDetailFunctions.syncCanvasViewportDetail(viewportDetailStage, 0.8);
assert.equal(viewportDetailWrites, 1, "moves inside one detail tier must not rewrite the stage dataset");
viewportDetailFunctions.syncCanvasViewportDetail(viewportDetailStage, 0.5);
assert.equal(viewportDetailWrites, 2, "crossing a detail threshold must update the stage dataset once");
const canvasEdgeFixtures = [
  { id: "active-source", source: "running", target: "idle" },
  { id: "active-target", source: "idle", target: "queued" },
  { id: "inactive", source: "idle", target: "completed" },
];
const projectedEdges = markActiveCanvasEdges(canvasEdgeFixtures, new Map([
  ["running", { nodeId: "running", status: "running" }],
  ["queued", { nodeId: "queued", status: "queued" }],
  ["completed", { nodeId: "completed", status: "completed" }],
]));
assert.equal(projectedEdges.find((edge) => edge.id === "active-source")?.data?.beamActive, true, "an edge leaving a running node must retain its beam");
assert.equal(projectedEdges.find((edge) => edge.id === "active-target")?.data?.beamActive, true, "an edge entering a queued node must retain its beam");
assert.equal(projectedEdges.find((edge) => edge.id === "inactive")?.data?.beamActive, false, "an idle edge must remain visually distinct from a running-related edge");
const currentGraph = compileFunction(page, "currentGraph");
const projectedGraph = currentGraph(
  [{ id: "node", position: { x: 10, y: 20 }, data: { canvasNode: { id: "node", type: "input.text", version: 1, position: { x: 0, y: 0 }, config: {} } } }],
  [{ id: "edge", source: "node", target: "node", sourceHandle: "text", targetHandle: "prompt", data: { beamActive: true, canvasViewportDetail: "overview" } }],
  { x: 1, y: 2, zoom: 0.34 },
);
assert.deepEqual(projectedGraph.edges, [{ id: "edge", source: "node", target: "node", sourcePort: "text", targetPort: "prompt" }], "display-only viewport and beam data must not persist in graph edges");
assert.ok(!JSON.stringify(projectedGraph).includes("canvasViewportDetail"), "viewport detail must remain a stage-only display concern");
const getTextOutputArtifact = compileFunction(page, "getTextOutputArtifact");
assert.equal(getTextOutputArtifact({ outputs: { head: { kind: "text", value: "标题" } } }, "head")?.value, "标题");
assert.equal(getTextOutputArtifact({ outputs: { head: { kind: "text", value: "   " } } }, "head"), undefined, "empty title artifacts must not render or flow through the v2 result UI");
const projectedAttempts = latestAttempts([
  { id: "first", nodeId: "model", attempt: 1 },
  { id: "other", nodeId: "other", attempt: 1 },
  { id: "retry", nodeId: "model", attempt: 3 },
  { id: "middle", nodeId: "model", attempt: 2 },
]);
assert.equal(projectedAttempts.get("model")?.id, "retry", "inline results must use the highest attempt even when attempts are unordered");
assert.equal(projectedAttempts.get("other")?.id, "other", "latest-attempt projection must retain each node");
const mergeRunHistory = compileFunction(page, "mergeRunHistory");
const newestRun = { id: "new", workflowId: "workflow", createdAt: "2026-07-24T02:00:00.000Z", status: "completed" };
const olderRun = { id: "old", workflowId: "workflow", createdAt: "2026-07-24T01:00:00.000Z", status: "running" };
assert.deepEqual(
  mergeRunHistory([newestRun, olderRun], { ...olderRun, status: "completed" }).map((run) => run.id),
  ["new", "old"],
  "refreshing a historical run must not move it ahead of the newest run",
);
const mergeTaskRunHistory = compileFunction(page, "mergeTaskRunHistory", { mergeRunHistory });
const otherWorkflowRun = { id: "other-workflow", workflowId: "other", createdAt: "2026-07-24T03:00:00.000Z", status: "running" };
assert.deepEqual(
  mergeTaskRunHistory([newestRun, olderRun, otherWorkflowRun], { ...olderRun, status: "failed" }).map((run) => run.id),
  ["other-workflow", "new", "old"],
  "task-center refreshes must preserve runs from other workflows and chronological ordering",
);
const canvasHistoryLimit = 50;
const historyFunctions = compileFunctions(
  page,
  ["canvasGraphsEqual", "createCanvasHistory", "commitCanvasHistory", "stepCanvasHistory"],
  "({ createCanvasHistory, commitCanvasHistory, stepCanvasHistory })",
  { canvasHistoryLimit },
);
const historyGraph = (id) => ({ nodes: [{ id, position: { x: 0, y: 0 }, data: {} }], edges: [], viewport: { x: 0, y: 0, zoom: 1 } });
let canvasHistory = historyFunctions.createCanvasHistory(historyGraph("base"));
canvasHistory = historyFunctions.commitCanvasHistory(canvasHistory, historyGraph("one"));
canvasHistory = historyFunctions.commitCanvasHistory(canvasHistory, historyGraph("two"));
let historyStep = historyFunctions.stepCanvasHistory(canvasHistory, historyGraph("two"), -1);
assert.equal(historyStep.graph.nodes[0].id, "one", "undo must restore the previous graph");
historyStep = historyFunctions.stepCanvasHistory(historyStep.history, historyGraph("one"), 1);
assert.equal(historyStep.graph.nodes[0].id, "two", "redo must restore the next graph");
historyStep = historyFunctions.stepCanvasHistory(historyStep.history, historyGraph("branch"), -1);
const branchedHistory = historyFunctions.commitCanvasHistory(historyStep.history, historyGraph("replacement"));
assert.equal(branchedHistory.entries.at(-1).nodes[0].id, "replacement", "a new edit after undo must replace the abandoned redo branch");
assert.ok(!branchedHistory.entries.some((graph) => graph.nodes[0].id === "branch"), "the transient current graph must not leak into a replacement branch");
let boundedHistory = historyFunctions.createCanvasHistory(historyGraph("start"));
for (let index = 0; index < canvasHistoryLimit + 8; index += 1) boundedHistory = historyFunctions.commitCanvasHistory(boundedHistory, historyGraph(`edit-${index}`));
assert.equal(boundedHistory.entries.length, canvasHistoryLimit, "canvas history must remain bounded");
assert.equal(boundedHistory.index, canvasHistoryLimit - 1, "bounded history must keep its index on the newest entry");
const quickAddDefinitions = [
  { type: "input.content-pool", label: "内容池", description: "快照", category: "input", inputs: [], outputs: [{ id: "title", label: "标题", kind: "text" }, { id: "body", label: "正文", kind: "text" }] },
  { type: "compose.social-post", label: "内容组装", description: "组装", category: "compose", inputs: [{ id: "title", label: "标题", kind: "text" }, { id: "body", label: "正文", kind: "text" }, { id: "vehicle", label: "车型", kind: "text" }], outputs: [{ id: "post", label: "内容", kind: "socialPost" }] },
  { type: "utility.image-select", label: "图片选择", description: "筛选", category: "utility", inputs: [{ id: "images", label: "图片", kind: "images", multiple: true }], outputs: [{ id: "images", label: "图片", kind: "images" }] },
  { type: "utility.display-any", label: "展示任何", description: "预览", category: "utility", inputs: [{ id: "value", label: "任意", kind: "any" }], outputs: [] },
];
const quickAddChoices = compileFunctions(page, ["quickAddChoices", "isQuickAddPortCompatible", "isQuickAddTargetOccupied"], "quickAddChoices", { canvasNodeDefinitions: quickAddDefinitions, areCanvasPortKindsCompatible: areCanvasPortKindsCompatibleForUi });
assert.deepEqual(
  quickAddChoices({ nodeId: "source", portId: "text", handleType: "source", kind: "text" }, []).map((choice) => `${choice.definition.type}:${choice.port.id}`),
  ["compose.social-post:title", "compose.social-post:body", "compose.social-post:vehicle", "utility.display-any:value"],
  "dragging from a text output must expose ambiguous compatible input ports",
);
assert.deepEqual(
  quickAddChoices({ nodeId: "display", portId: "value", handleType: "target", kind: "any" }, []).map((choice) => `${choice.definition.type}:${choice.port.id}`),
  ["input.content-pool:title", "input.content-pool:body", "compose.social-post:post", "utility.image-select:images"],
  "reverse dragging from an any input must expose every typed output",
);
assert.deepEqual(
  quickAddChoices({ nodeId: "compose", portId: "body", handleType: "target", kind: "text" }, []).map((choice) => `${choice.definition.type}:${choice.port.id}`),
  ["input.content-pool:title", "input.content-pool:body"],
  "reverse dragging from a text input must filter compatible output ports",
);
assert.deepEqual(
  quickAddChoices({ nodeId: "compose", portId: "body", handleType: "target", kind: "text" }, [{ target: "compose", targetHandle: "body" }]),
  [],
  "occupied single inputs must not offer quick-add candidates",
);
const edgeFunction = page.slice(page.indexOf("function FlowingCanvasEdge"), page.indexOf("function CanvasModelNodeResult"));
assert.equal((edgeFunction.match(/<BaseEdge\b/g) || []).length, 1, "each edge must render exactly one continuous base path");
assert.equal((edgeFunction.match(/className="canvas-flow-edge-trail"/g) || []).length, 1, "each edge must render one restrained moving trail");
assert.equal((edgeFunction.match(/className="canvas-flow-edge-body"/g) || []).length, 1, "each edge must render one source-colored moving body");
assert.equal((edgeFunction.match(/className="canvas-flow-edge-core"/g) || []).length, 1, "each edge must render one short bright core");
requireText(edgeFunction, ["canvasEdgeBeamProfile(sourceX, sourceY, targetX, targetY)", "canvasEdgeAnimationDuration.active", "canvasEdgeAnimationDuration.idle", "edgeAnimationDelay(id, animationDuration)", "strokeDasharray={beam.trailDash}", "strokeDasharray={beam.bodyDash}", "strokeDasharray={beam.coreDash}"], "distance-aware canvas edge beam");
assert.ok(edgeFunction.includes("selected || data?.beamActive"), "selected or running-related edges must retain their emphasized beam state");
assert.ok(!edgeFunction.includes("beamActive ? <>"), "idle edges must keep their flow paths mounted");
requireText(page, ['minZoom={0.2}', '<Controls showInteractive={false} />'], "canvas native zoom policy");
const canvasStage = page.slice(page.indexOf('<div className="canvas-stage"'), page.indexOf('{activeWorkflow ? <CanvasNodeInteractionContext.Provider'));
requireText(canvasStage, [
  "onDragOver={(event) => handleCanvasMediaDragOver(event)}",
  "onDrop={(event) => void handleCanvasMediaDrop(event)}",
], "canvas local media drop surface");
const imageDropHandler = page.slice(page.indexOf("function handleCanvasMediaDragOver"), page.indexOf("async function pasteFromSystemClipboard"));
requireText(imageDropHandler, [
  "dataTransferHasImageFile(event.dataTransfer)",
  "dataTransferImageFiles(event.dataTransfer)",
  "dataTransferHasVideoFile(event.dataTransfer)",
  "dataTransferVideoFiles(event.dataTransfer)",
  'event.dataTransfer.dropEffect = "copy"',
  "reactFlowRef.current?.screenToFlowPosition({ x: event.clientX, y: event.clientY })",
  "canvasImageDropTargetId(event.target, nodes)",
  "importImageFiles(files, targetNodeId, position)",
], "canvas local image drop behavior");
const dataTransferHasImageFile = compileFunction(page, "dataTransferHasImageFile");
assert.equal(dataTransferHasImageFile({ items: [{ kind: "file", type: "image/png" }], files: [] }), true, "dragover must accept protected image items before File objects are readable");
assert.equal(dataTransferHasImageFile({ items: [{ kind: "file", type: "text/plain" }], files: [] }), false, "dragover must ignore non-image files");
const dataTransferImageFiles = compileFunction(page, "dataTransferImageFiles");
assert.deepEqual(
  dataTransferImageFiles({
    items: [
      { kind: "file", type: "image/png", getAsFile: () => ({ name: "one.png", type: "image/png" }) },
      { kind: "file", type: "text/plain", getAsFile: () => ({ name: "notes.txt", type: "text/plain" }) },
    ],
    files: [],
  }).map((file) => file.name),
  ["one.png"],
  "canvas drops must import image files only",
);
class CanvasDropElement {
  constructor(nodeId) { this.nodeId = nodeId; }
  closest(selector) { return selector === ".react-flow__node" ? { getAttribute: () => this.nodeId } : null; }
}
const canvasImageDropTargetId = compileFunction(page, "canvasImageDropTargetId", { Element: CanvasDropElement });
const dropNodes = [
  { id: "image-node", data: { canvasNode: { type: "input.images", version: 1 } } },
  { id: "gpt-image-node", data: { canvasNode: { type: "model.gpt-image", version: 2 } } },
  { id: "text-node", data: { canvasNode: { type: "input.text", version: 1 } } },
];
assert.equal(canvasImageDropTargetId(new CanvasDropElement("image-node"), dropNodes), "image-node", "dropping on an image input must append to that node");
assert.equal(canvasImageDropTargetId(new CanvasDropElement("gpt-image-node"), dropNodes), "gpt-image-node", "dropping on GPT Image v2 must append a reference image");
assert.equal(canvasImageDropTargetId(new CanvasDropElement("text-node"), dropNodes), undefined, "dropping outside an image-compatible node must create a new image input");
for (const removedZoomController of ["CanvasViewportControls", "canvasWheelZoomTarget", "canvasZoomEase", "canvasZoomTransition", "smoothCanvasWheelZoom", "zoomOnScroll={false}"]) {
  assert.ok(!page.includes(removedZoomController), `custom eased zoom controller must stay removed: ${removedZoomController}`);
}
const uploadRoute = read("src/app/api/canvas/media/route.ts");
requireText(uploadRoute, ["requireWorkspaceAccount", "request.formData()", "form.getAll(\"files\")", "maxCanvasUploadFiles", "maxCanvasUploadBytes", "saveRuntimeImageUpload", 'mode === "seedance-reference"', "isRuntimeMediaStorageEnabled", "isTosRuntimeMediaConfigured", "public HTTP(S) URL"], "canvas media route");
const runtimeUpload = read("src/lib/runtime-image-upload.ts");
requireText(runtimeUpload, ["sniffImageFormat(buffer)", "format?.browserSupported", "persistRuntimeMedia", 'directory: "review-uploads" | "canvas-uploads"'], "runtime image upload");
const styles = read("src/app/globals.css");
requireText(styles, [".canvas-flow-edge-flowing .canvas-flow-edge-core", ".canvas-flow-edge-beam-active .canvas-flow-edge-trail", ".canvas-stage-viewport-moving .canvas-flow-edge-trail", "animation: none", "filter: none"], "canvas edge performance styles");
requireText(styles, ['.canvas-stage[data-canvas-viewport-detail="reduced"]', '.canvas-stage[data-canvas-viewport-detail="overview"]', ".canvas-node:not(.canvas-node-selected)", ".canvas-stage-viewport-moving .react-flow__minimap", "visibility: hidden !important", "box-shadow: none"], "canvas viewport detail styles");
assert.ok(!styles.includes(".canvas-stage-viewport-moving .canvas-node-image-grid"), "viewport movement must not hide node image grids");
assert.ok(!styles.includes(".canvas-stage-viewport-moving .canvas-node-result"), "viewport movement must not hide node media results");
requireText(page, ["--xy-edge-stroke-selected"], "selected canvas edge color variable");
requireText(styles, [".react-flow__edge.selected .canvas-flow-edge-base", "stroke: var(--canvas-edge-color, var(--accent))"], "selected canvas edge color policy");
requireText(styles, [".canvas-stage .react-flow__viewport { will-change: transform; }"], "canvas viewport compositor hint");
assert.ok(!styles.includes(".canvas-confirm-dialog"), "removed canvas confirmation UI must not leave dead styles");
assert.ok(!styles.includes(".canvas-confirm-detail"), "removed canvas confirmation details must not leave dead styles");
requireText(styles, [".canvas-node-resized", ".canvas-node-content", ".canvas-node-resize-handle", ".canvas-node-resize-line"], "canvas node resizing styles");
requireText(styles, [
  ".canvas-node-resized .canvas-node-result { display: flex; flex: 0 0 auto; flex-direction: column; min-height: 0; }",
  ".canvas-node-resized .canvas-node-result:has(.canvas-node-text-result, .canvas-node-result-gallery, .canvas-node-video-result) { flex: 1 0 auto; min-height: 48px; }",
  ".canvas-node-result { min-height: 0;",
  ".canvas-node-result-status { flex: 0 0 auto;",
  ".canvas-node-result-status:only-child { border-bottom: 0; }",
], "compact execution status and expandable actual previews");
requireText(styles, [".canvas-save-images-actions", ".canvas-save-images-feedback"], "save-images result styles");
requireText(styles, [".canvas-workspace-palette-hidden", ".canvas-palette-collapsed", ".canvas-palette-dismiss", ".canvas-task-center", ".canvas-task-center-panel", ".canvas-task-center-tools", ".canvas-task-filters", ".canvas-task-center-body", ".canvas-task-list", ".canvas-task-detail", ".canvas-task-center-button"], "collapsible palette and task-center styles");
requireText(styles, ["--canvas-stage:", ".canvas-port-input .react-flow__handle-left", ".canvas-port-output .react-flow__handle-right", ".canvas-flow-edge-base", ".canvas-flow-edge-trail", ".canvas-flow-edge-body", ".canvas-flow-edge-core", "--canvas-edge-peak-opacity", "--canvas-edge-duration", "--canvas-edge-layer-start", "--canvas-edge-layer-end", "var(--canvas-edge-duration, 3.6s)", "@keyframes canvas-edge-beam", "prefers-reduced-motion", ".canvas-flow-edge-trail, .canvas-flow-edge-body, .canvas-flow-edge-core { display: none;", ".canvas-selection-actions", ".canvas-node-text-editor", ".canvas-node-result", ".canvas-node-result-gallery", ".canvas-node-result-gallery-open", ".canvas-node-result-gallery-meta", ".canvas-node-video-result", ".canvas-node-bypassed", ".canvas-node-disabled", ".canvas-node-mode-menu", ".canvas-result-viewer-backdrop", ".canvas-image-preview-list", ".canvas-image-preview-list.is-ordered", "background-size: contain", ".canvas-image-viewer-backdrop", ".image-preview-viewport", ".resizable-preview-panel", ".canvas-snapshot-picker", ".canvas-picker-results", ".canvas-picker-selected", ".canvas-quick-add", ".canvas-quick-add-search", ".canvas-quick-add-list", ".canvas-quick-add-group", ".canvas-quick-add-empty"], "canvas theme, edge, result preview, picker, and quick-add styles");
requireText(styles, [".canvas-stage .react-flow__pane.draggable { cursor: grab; }", ".canvas-stage .react-flow__pane.dragging { cursor: grabbing; }", ".canvas-stage .react-flow__pane.selection { cursor: crosshair; }"], "canvas selection and pan cursors");
assert.ok(!/canvas-flow-edge-trail[^}]*stroke-width:\s*(?:9|11)/.test(styles), "canvas trail must remain restrained");
assert.ok(!styles.includes("stroke-dasharray: 2 12"), "canvas edges must not use the old repeated short-dash treatment");
assert.ok(!styles.includes("stroke-dasharray: 14 86"), "canvas edges must not restore the long fixed white highlight");
assert.ok(!styles.includes("animation: canvas-edge-beam 2.3s"), "canvas edges must use state-aware animation duration");
assert.ok(read("src/app/page.tsx").includes('href="/canvas"'), "home navigation should link to canvas");

console.log("Canvas workflow checks passed.");
