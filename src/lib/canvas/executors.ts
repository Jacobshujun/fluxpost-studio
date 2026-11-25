import { canvasInputTypeError } from "./input-validation";
import { resolveCanvasSwitchValue } from "./switch-any";
import { matchCanvasReferences } from "./reference-match";
import { createHash, randomUUID } from "node:crypto";
import { mapWithConcurrency } from "../concurrency";
import { enqueueFeishuPublishJob, ensureFeishuPublishQueueWorker } from "../feishu-publish-queue";
import { normalizeFeishuPublishMode } from "../feishu-publish-mode";
import { FINISHED_BODY_POLICY_VERSION, truncateFinishedBody } from "../finished-body-policy";
import { getGeneratedPost, saveGeneratedPost, updateGeneratedPost } from "../generated-posts";
import { generateCanvasGptImages, generateImagesFromPrompt } from "../image-generation";
import { normalizeImageModel, normalizeToApisRequestFormat } from "../image-model-options";
import { validateImageBackground } from "../image-providers/contracts";
import { IMAGE_NETWORK_WAIT_REASON, isImageNetworkUnavailableError } from "../image-transport";
import { CanvasImageSubmissionError, recordCanvasImageRequest, resumeCanvasImageRequest, type CanvasImageRequest, type CanvasImageSubmission } from "./image-request";
import { callOpenAIForText, callOpenAIForVisionText } from "../openai";
import { callGeminiForText, GeminiNeedsConfigError } from "../gemini";
import type { GeneratedPost, ImageGenerationQuality, SourceImageTask } from "../types";
import type { WorkspaceAccessActor } from "../workspace-ownership";
import { ArkSeedanceNeedsConfigError, queryArkSeedanceVideo, submitArkSeedanceVideo } from "./seedance";
import { resolveSeedanceInput } from "./seedance-references";
import { CanvasMediaNeedsConfigError, extractCanvasVideoFrames, reconstructCanvasVideo, transformCanvasImages, renderCanvasImageSlideshow, maskCanvasMedia } from "./media-tools";
import { revalidateCanvasDirectoryGroup } from "./directory-snapshots";
import { canvasVisionPresets, concatenateCanvasText, parseCanvasImageSelection, renderCanvasPromptTemplate, splitCanvasText } from "./node-utils";
import { pixelSizeForRatio } from "../gpt-image-dimensions";
import { canvasGptImageReferencePortIds, canvasTextConcatenatePortIds, normalizeUrlList, orderedCanvasGptImageInputs, resolveCanvasWonderImageReferences } from "./registry";
import { CANVAS_SAVE_IMAGE_MAX_ITEMS } from "./save-images";
import { saveCanvasImagesToFolder } from "./local-image-save";
import { processCanvasImages } from "./image-process";
import { renderLayerComposition } from "./layer-compose";
import { composeSources } from "./layer-compose-contract";
import { canvasSourceVideoSnapshotFromConfig, isCanvasSourceVideoSnapshotCurrent } from "./source-video-contract";
import { canvasSubtitleStyleFromConfig } from "./subtitle-style";
import { decodeCanvasSubtitleRevisionSnapshot } from "./subtitle-editor";
import type {
  CanvasArtifact,
  CanvasImageBatchSummary,
  CanvasImageEachChild,
  CanvasImageEachRunMetadata,
  CanvasMediaMaskConfig,
  CanvasMediaReference,
  CanvasNode,
  CanvasNodeRun,
  CanvasNodeRunInternalMetadata,
  CanvasSlideshowTextStyle,
} from "./types";
import { addCanvasVideoSubtitles } from "./video-subtitles";
import { selectedCanvasVideo } from "./video-loader";
import { collectCanvasContent } from "./content-collection-service";

export class CanvasNeedsConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CanvasNeedsConfigError";
  }
}

export type CanvasNodeExecutionContext = {
  signal?: AbortSignal;
  onImageRequestUpdate?: (state: CanvasImageRequest) => Promise<void>;
  iterationRefresh?: boolean;
  runId: string;
  node: CanvasNode;
  inputs: Record<string, CanvasArtifact[]>;
  account: WorkspaceAccessActor;
  previousNodeRun?: CanvasNodeRun;
  onProviderTaskUpdate?: (state: {
    taskId: string;
    route: "primary" | "backup";
    status: string;
    resolvedInputs?: Record<string, CanvasArtifact[]>;
  }) => Promise<void>;
  onInternalMetadataUpdate?: (
    metadata: CanvasNodeRunInternalMetadata,
    providerState?: { taskId: string; route: "primary" | "backup"; status: string },
  ) => Promise<void>;
};

export type CanvasNodeExecutionResult = {
  failure?: string;
  outputs: Record<string, CanvasArtifact>;
  internalMetadata?: CanvasNodeRunInternalMetadata;
  resolvedInputs?: Record<string, CanvasArtifact[]>;
  providerTaskId?: string;
  providerTaskRoute?: "primary" | "backup";
  providerStatus?: string;
  pending?: boolean;
  partial?: boolean;
  waitReason?: string;
};

type CanvasNodeExecutor = (context: CanvasNodeExecutionContext) => Promise<CanvasNodeExecutionResult>;

const executors: Record<CanvasNode["type"], CanvasNodeExecutor> = {
  "utility.reference-match": async (context) => {
    try { return await matchCanvasReferences(context); }
    catch (error) {
      if (error instanceof Error && /OPENAI_API_KEY is not configured/i.test(error.message)) throw new CanvasNeedsConfigError(error.message);
      throw error;
    }
  },
  "utility.image-iterate": async () => { throw new Error("Iteration regions require a durable Canvas run."); },
  "input.iteration-item": async () => { throw new Error("Iteration input requires its owning item run."); },
  "input.text": executeLiteralNode,
  "input.images": executeLiteralNode,
  "input.local-directory": executeLocalDirectory,
  "input.videos": executeLiteralNode,
  "input.video-loader": executeLiteralNode,
  "input.source-video": executeLiteralNode,
  "input.content-pool": executeLiteralNode,
  "input.content-collection": async ({ node, account }) => ({ outputs: await collectCanvasContent(node, account) }),
  "input.library-images": executeLiteralNode,
  "input.copy-library": executeLiteralNode,
  "input.competitor-workbook": executeLiteralNode,
  "model.gpt-text": executeGptText,
  "model.gemini": executeGemini,
  "model.qwen-image": executeQwenImage,
  "model.wonder-image": executeWonderImage,
  "model.gpt-image": executeGptImage,
  "model.gpt-image-each": executeGptImageEach,
  "model.gpt-vision": executeGptVision,
  "model.seedance": executeSeedance,
  "utility.image-preview": executeImagePreview,
  "utility.save-images": executeSaveImages,
  "utility.display-any": executeDisplayAny,
  "utility.video-reconstruct": executeVideoReconstruct,
  "utility.image-slideshow": executeImageSlideshow,
  "utility.video-subtitles": executeVideoSubtitles,
  "utility.prompt-template": executePromptTemplate,
  "utility.text-concatenate": executeTextConcatenate,
  "utility.switch-any": async ({ node, inputs }) => {
    const selection = resolveCanvasSwitchValue(node, inputs);
    if (selection.error !== undefined) throw new Error(selection.error);
    return { outputs: { value: selection.artifact } };
  },
  "utility.prompt-switch": executePromptSwitch,
  "utility.text-split": executeTextSplit,
  "utility.image-select": executeImageSelect,
  "utility.image-transform": executeImageTransform,
  "utility.image-process": executeImageProcess,
  "utility.layer-compose": async ({ node, inputs, account }) => {
    try {
      const result = await renderLayerComposition(node.config.composition, composeSources(imageItems(inputs.images), videoItems(inputs.videos)), account.id);
      return { outputs: { [result.kind]: { kind: result.kind, items: [result.item] } } };
    } catch (error) {
      if (error instanceof CanvasMediaNeedsConfigError) throw new CanvasNeedsConfigError(error.message);
      throw error;
    }
  },
  "utility.video-frames": executeVideoFrames,
  "utility.media-mask": executeMediaMask,
  "compose.social-post": executeComposition,
  "publish.feishu": executeFeishuPublish,
};

export async function executeCanvasNode(context: CanvasNodeExecutionContext) {
  const typeError = canvasInputTypeError(context.node, context.inputs);
  if (typeError) throw new Error(typeError);
  return executors[context.node.type](context);
}

async function executeLiteralNode({ node }: CanvasNodeExecutionContext) {
  const outputs = resolveCanvasLiteralOutputs(node);
  if (!outputs) throw new Error(`Canvas node ${node.type} is not a literal input.`);
  return { outputs };
}

export function resolveCanvasLiteralOutputs(node: CanvasNode): Record<string, CanvasArtifact> | undefined {
  if (node.type === "input.text") return { text: { kind: "text", value: String(node.config.text || "").trim() } };
  if (node.type === "input.images") return { images: imageArtifact(normalizeUrlList(node.config.urls), decodeCanvasImageBatch(node.config.imageBatch)) };
  if (node.type === "input.local-directory") throw new Error("Local directory input must be scanned before execution.");
  if (node.type === "input.videos") return { videos: videoArtifact(normalizeUrlList(node.config.urls)) };
  if (node.type === "input.video-loader") {
    const video = selectedCanvasVideo(node.config);
    if (!video) throw new Error("视频加载节点没有有效的当前视频。");
    return { videos: { kind: "videos", items: [{ url: video.url, name: video.filename, mimeType: video.mimeType, width: video.width, height: video.height, durationSeconds: video.durationSeconds, hasAudio: video.hasAudio }] } };
  }
  if (node.type === "input.source-video") {
    const source = canvasSourceVideoSnapshotFromConfig(node.config);
    if (!source || !isCanvasSourceVideoSnapshotCurrent(node.config)) throw new Error("Source video snapshot is missing or stale. Resolve the source link again.");
    return { videos: { kind: "videos", items: [{ url: source.url, name: source.title, width: source.width, height: source.height, durationSeconds: source.durationSeconds }] } };
  }
  if (node.type === "input.library-images") {
    const names = stringList(node.config.assetNames);
    return { images: { kind: "images", items: normalizeUrlList(node.config.urls).map((url, index) => ({ url, name: names[index] })) } };
  }
  if (node.type === "input.content-pool") {
    const outputs: Record<string, CanvasArtifact> = {};
    const title = String(node.config.snapshotTitle || "").trim();
    const body = String(node.config.snapshotBody || "").trim();
    const source = String(node.config.snapshotSourceUrl || "").trim();
    const images = normalizeUrlList(node.config.snapshotImageUrls);
    const videos = normalizeUrlList(node.config.snapshotVideoUrls);
    if (title) outputs.title = { kind: "text", value: title };
    if (body) outputs.body = { kind: "text", value: body };
    if (source) outputs.source = { kind: "text", value: source };
    if (images.length) outputs.images = imageArtifact(images);
    if (videos.length) outputs.videos = videoArtifact(videos);
    return outputs;
  }
  if (node.type === "input.copy-library") {
    return {
      title: { kind: "text", value: String(node.config.snapshotTitle || "").trim() },
      body: { kind: "text", value: String(node.config.snapshotBody || "").trim() },
    };
  }
  if (node.type === "input.competitor-workbook") {
    const configuredTitle = String(node.config.rowTitle || "").trim();
    const configuredBody = String(node.config.rowBody || "").trim();
    const configuredCard = String(node.config.cardText || "").trim();
    if (configuredTitle || configuredBody || configuredCard) {
      return {
        title: { kind: "text", value: configuredTitle },
        body: { kind: "text", value: configuredBody },
        card: { kind: "text", value: configuredCard },
      };
    }
    const snapshot = node.config.snapshot;
    if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot) || !("rows" in snapshot)) {
      throw new Error("Competitor workbook input requires an administrator-frozen snapshot.");
    }
    const rows = Array.isArray(snapshot.rows) ? snapshot.rows : [];
    const requestedRow = Number(node.config.rowNumber || 2);
    const row = rows.find((candidate) => candidate && typeof candidate === "object" && Number((candidate as { excelRowNumber?: number }).excelRowNumber) === requestedRow)
      || rows[0];
    if (!row || typeof row !== "object") throw new Error("Competitor workbook snapshot has no selected row.");
    const rowValue = row as { title?: string; body?: string; cards?: Array<{ cardIndex?: number; text?: string }> };
    const cardIndex = Number(node.config.cardIndex || 1);
    const card = Array.isArray(rowValue.cards) ? rowValue.cards.find((candidate) => Number(candidate.cardIndex) === cardIndex) : undefined;
    if (!card?.text) throw new Error(`Competitor workbook card ${cardIndex} is empty.`);
    return {
      title: { kind: "text", value: String(rowValue.title || "") },
      body: { kind: "text", value: String(rowValue.body || "") },
      card: { kind: "text", value: card.text },
    };
  }
  return undefined;
}

async function executeLocalDirectory({ node, account }: CanvasNodeExecutionContext): Promise<CanvasNodeExecutionResult> {
  const snapshotId = String(node.config.snapshotId || "");
  const groupId = String(node.config.groupId || "");
  if (!snapshotId || !groupId) throw new Error("Local directory node snapshot is incomplete.");
  const group = await revalidateCanvasDirectoryGroup(snapshotId, groupId, account.id);
  const selectedAudioId = String(node.config.selectedAudioId || group.audios[0]?.id || "");
  const audio = group.audios.find((item) => item.id === selectedAudioId) || group.audios[0];
  if (!audio) throw new Error("Selected directory group has no audio.");
  return {
    outputs: {
      images: { kind: "images", items: group.images.map((item) => ({ ...item, url: `/api/canvas/local-directory/media?snapshot=${encodeURIComponent(snapshotId)}&media=${encodeURIComponent(item.id)}`, localPath: item.absolutePath })) },
      audios: { kind: "audios", items: [{ ...audio, url: `/api/canvas/local-directory/media?snapshot=${encodeURIComponent(snapshotId)}&media=${encodeURIComponent(audio.id)}`, localPath: audio.absolutePath }] },
      videos: { kind: "videos", items: group.videos.map((item) => ({ ...item, url: `/api/canvas/local-directory/media?snapshot=${encodeURIComponent(snapshotId)}&media=${encodeURIComponent(item.id)}`, localPath: item.absolutePath })) },
    },
  };
}

async function executeImageSlideshow({ node, inputs }: CanvasNodeExecutionContext): Promise<CanvasNodeExecutionResult> {
  const images = imageItems(inputs.images);
  const audios = (inputs.audio || []).flatMap((artifact) => artifact.kind === "audios" ? artifact.items : []);
  if (!images.length || images.length > 250) throw new Error("Image slideshow requires 1-250 images.");
  if (audios.length !== 1) throw new Error("Image slideshow requires exactly one audio track.");
  const title = textValues(inputs.title)[0] || String(node.config.titleText || "");
  const body = textValues(inputs.body)[0] || String(node.config.bodyText || "");
  const sharedStyle = { fontFamily: String(node.config.fontFamily || "Microsoft YaHei"), fontWeight: Number(node.config.fontWeight || 700), autoScale: node.config.autoScale !== false, lineHeight: Number(node.config.lineHeight || 1.2), align: String(node.config.textAlign || "center") as CanvasSlideshowTextStyle["align"], color: String(node.config.textColor || "#ffffff"), outlineColor: String(node.config.outlineColor || "#000000"), outlineWidth: Number(node.config.outlineWidth || 4), shadow: node.config.shadow !== false, backgroundColor: String(node.config.backgroundColor || "#000000"), backgroundOpacity: Number(node.config.backgroundOpacity || 0), padding: Number(node.config.textPadding || 16) };
  const result = await renderCanvasImageSlideshow({ images, audio: audios[0], title, body, durationSeconds: Number(node.config.duration || 10), ratio: String(node.config.ratio || "9:16") as "9:16" | "3:4" | "1:1" | "16:9", transition: String(node.config.transition || "beat") as "beat" | "smooth" | "none", motion: node.config.motion !== false, seed: node.id, titleStyle: { ...sharedStyle, x: Number(node.config.titleX || 0.5), y: Number(node.config.titleY || 0.1), width: Number(node.config.titleWidth || 0.9), fontSize: Number(node.config.titleFontSize || 64) }, bodyStyle: { ...sharedStyle, x: Number(node.config.bodyX || 0.5), y: Number(node.config.bodyY || 0.72), width: Number(node.config.bodyWidth || 0.9), fontSize: Number(node.config.bodyFontSize || 42) } });
  const { beatFallback, ...video } = result;
  return { outputs: { videos: { kind: "videos", items: [video] } }, ...(beatFallback ? { providerStatus: "Beat analysis failed; used uniform transition points." } : {}) };
}

async function executeImagePreview({ inputs }: CanvasNodeExecutionContext) {
  const items = (inputs.images || []).flatMap((artifact) => artifact.kind === "images" ? artifact.items : []);
  if (!items.length) throw new Error("Image preview requires a successful upstream image result.");
  const imageBatch = inputs.images?.flatMap((artifact) => artifact.kind === "images" && artifact.imageBatch ? [artifact.imageBatch] : [])[0];
  return { outputs: { images: { kind: "images" as const, items: structuredClone(items), ...(imageBatch ? { imageBatch } : {}) } } };
}

async function executeSaveImages({ inputs, node, runId, previousNodeRun, onInternalMetadataUpdate }: CanvasNodeExecutionContext): Promise<CanvasNodeExecutionResult> {
  const items = imageItems(inputs.images);
  if (!items.length || items.length > CANVAS_SAVE_IMAGE_MAX_ITEMS) {
    throw new Error(`Save images requires 1 to ${CANVAS_SAVE_IMAGE_MAX_ITEMS} images.`);
  }
  const outputs = { downloads: { kind: "images" as const, items: structuredClone(items) } };
  const outputFolder = String(node.config.outputFolder || "").trim();
  if (!outputFolder) return { outputs };
  const saveImages = await saveCanvasImagesToFolder({
    runId, nodeId: node.id, outputFolder, filenamePrefix: String(node.config.filenamePrefix),
    urls: items.map((item) => item.url), previous: previousNodeRun?.internalMetadata?.saveImages,
    checkpoint: async (metadata) => { await onInternalMetadataUpdate?.({ saveImages: metadata }); },
  });
  const failed = saveImages.items.filter((item) => item.status !== "saved").length;
  return {
    outputs, internalMetadata: { saveImages },
    ...(failed ? { failure: `本地保存成功 ${items.length - failed} 张，失败 ${failed} 张。${saveImages.items.find((item) => item.error)?.error || ""}` } : {}),
  };
}

async function executeDisplayAny({ inputs }: CanvasNodeExecutionContext) {
  const artifacts = inputs.value || [];
  if (artifacts.length !== 1) throw new Error("展示任何需要且仅允许一个上游结果。");
  return { outputs: { preview: structuredClone(artifacts[0]) } };
}

async function executeVideoReconstruct({ inputs }: CanvasNodeExecutionContext) {
  const sourceItems = (inputs.source || []).flatMap((artifact) => artifact.kind === "videos" ? artifact.items : []);
  const replacements: Array<{ item: CanvasMediaReference; kind: "image" | "video" }> = [];
  for (const artifact of inputs.replacement || []) {
    if (artifact.kind === "images") replacements.push(...artifact.items.map((item) => ({ item, kind: "image" as const })));
    if (artifact.kind === "videos") replacements.push(...artifact.items.map((item) => ({ item, kind: "video" as const })));
  }
  if (sourceItems.length !== 1) throw new Error(`Video reconstruction requires exactly one source video; resolved ${sourceItems.length}.`);
  if (replacements.length !== 1) throw new Error(`Video reconstruction requires exactly one replacement image or video; resolved ${replacements.length}.`);
  const replacement = replacements[0];
  const output = await reconstructCanvasVideo({ source: sourceItems[0], replacement: replacement.item, replacementKind: replacement.kind });
  return { outputs: { videos: { kind: "videos" as const, items: [output] } } };
}

async function executeVideoSubtitles({ node, inputs, account }: CanvasNodeExecutionContext) {
  const items = videoItems(inputs.videos);
  if (items.length !== 1) throw new Error(`Video subtitles requires exactly one source video; resolved ${items.length}.`);
  try {
    const result = await addCanvasVideoSubtitles({
      source: items[0],
      style: canvasSubtitleStyleFromConfig(node.config),
      ownerUserId: account.id,
      revisionSnapshot: decodeCanvasSubtitleRevisionSnapshot(node.config.revisionSnapshot),
    });
    return {
      outputs: {
        videos: { kind: "videos" as const, items: [result.video] },
        text: { kind: "text" as const, value: result.text },
      },
      internalMetadata: { subtitle: result.internalMetadata },
    };
  } catch (error) {
    if (error instanceof CanvasMediaNeedsConfigError) {
      throw new CanvasNeedsConfigError(error.message);
    }
    throw error;
  }
}

async function executePromptTemplate({ node, inputs }: CanvasNodeExecutionContext) {
  const value = renderCanvasPromptTemplate(node.config, textValues(inputs.values));
  return { outputs: { text: { kind: "text" as const, value } } };
}

async function executeTextConcatenate({ node, inputs }: CanvasNodeExecutionContext) {
  const values = canvasTextConcatenatePortIds.flatMap((port) => textValues(inputs[port]));
  const value = concatenateCanvasText(node.config, values);
  return { outputs: { text: { kind: "text" as const, value } } };
}

async function executePromptSwitch({ node, inputs }: CanvasNodeExecutionContext) {
  const port = node.version === 1
    ? node.config.strategy === "scene-modification" ? "sceneModification" : node.config.strategy === "scene-person" ? "scenePerson" : "scene"
    : `input${String(node.config.selectedInput || "1")}`;
  const values = textValues(inputs[port]);
  if (values.length !== 1 || !values[0].trim()) throw new Error("提示词 Switch 所选输入需要且仅允许一个非空文字输入。");
  return { outputs: { text: { kind: "text" as const, value: values[0].trim() } } };
}

async function executeTextSplit({ node, inputs }: CanvasNodeExecutionContext) {
  const value = splitCanvasText(node.config, textValues(inputs.text).join("\n\n"), { fallbackToBody: node.version >= 2 });
  const outputs: Record<string, CanvasArtifact> = { tail: { kind: "text", value: value.tail } };
  if (value.head !== undefined) outputs.head = { kind: "text", value: value.head };
  return { outputs };
}

async function executeImageSelect({ node, inputs }: CanvasNodeExecutionContext) {
  const items = imageItems(inputs.images);
  const indices = parseCanvasImageSelection(node.config.indices);
  let selected;
  if (node.config.mode === "skip") {
    const skipped = new Set(indices);
    selected = items.filter((_, position) => !skipped.has(position + 1));
  } else {
    const invalid = indices.find((index) => index > items.length);
    if (invalid !== undefined) throw new Error(`Image selection index ${invalid} exceeds the ${items.length} available images.`);
    selected = indices.map((index) => items[index - 1]);
  }
  const imageBatch = inputs.images?.flatMap((artifact) => artifact.kind === "images" && artifact.imageBatch ? [artifact.imageBatch] : [])[0];
  return { outputs: { images: { kind: "images" as const, items: selected.map((item) => structuredClone(item)), ...(imageBatch ? { imageBatch } : {}) } } };
}

async function executeImageTransform({ node, inputs }: CanvasNodeExecutionContext) {
  try {
    const items = await transformCanvasImages(imageItems(inputs.images), node.config);
    const imageBatch = inputs.images?.flatMap((artifact) => artifact.kind === "images" && artifact.imageBatch ? [artifact.imageBatch] : [])[0];
    return { outputs: { images: { kind: "images" as const, items, ...(imageBatch ? { imageBatch } : {}) } } };
  } catch (error) {
    if (error instanceof CanvasMediaNeedsConfigError) throw new CanvasNeedsConfigError(error.message);
    throw error;
  }
}

async function executeVideoFrames({ node, inputs }: CanvasNodeExecutionContext) {
  try {
    const items = await extractCanvasVideoFrames(videoItems(inputs.videos), node.config);
    return { outputs: { images: { kind: "images" as const, items } } };
  } catch (error) {
    if (error instanceof CanvasMediaNeedsConfigError) throw new CanvasNeedsConfigError(error.message);
    throw error;
  }
}

async function executeGptText({ node, inputs }: CanvasNodeExecutionContext) {
  const source = textValues(inputs.prompt).join("\n\n");
  const instruction = String(node.config.instruction || "").trim();
  const prompt = source ? `${instruction}\n\n输入：\n${source}` : instruction;
  const value = await callOpenAIForText(prompt, { logLabel: `Canvas GPT text node ${node.id}` });
  return { outputs: { text: { kind: "text" as const, value } } };
}

async function executeQwenImage({ node, inputs, account, signal, runId }: CanvasNodeExecutionContext): Promise<CanvasNodeExecutionResult> {
  const { generateQwenImages } = await import("../qwen-image");
  const { qwenCredentialForRun, QwenCredentialError } = await import("./qwen-credentials");
  try {
    const credentials = await qwenCredentialForRun(runId, node, account);
    const items = await generateQwenImages({
      ...credentials, account, signal,
      prompt: [...textValues(inputs.prompt), String(node.config.prompt || "")].filter(Boolean).join("\n\n"),
      images: imageItems(inputs.references),
      count: Number(node.config.count), size: String(node.config.size || ""),
      promptExtend: node.config.promptExtend === true,
    });
    return { outputs: { images: { kind: "images", items } } };
  } catch (error) {
    if (error instanceof QwenCredentialError) throw new CanvasNeedsConfigError(error.message);
    throw error;
  }
}

async function executeWonderImage({ node, inputs, account, signal, runId, previousNodeRun, onProviderTaskUpdate }: CanvasNodeExecutionContext): Promise<CanvasNodeExecutionResult> {
  const { generateWonderImages } = await import("../wonder-image");
  const { wonderCredentialForRun, WonderCredentialError } = await import("./wonder-credentials");
  try {
    const images = resolveCanvasWonderImageReferences(node, inputs);
    const credentials = await wonderCredentialForRun(runId, node, account);
    const result = await generateWonderImages({
      ...credentials, account, signal,
      prompt: [...textValues(inputs.prompt), String(node.config.prompt || "")].filter(Boolean).join("\n\n"),
      images,
      model: String(node.config.model || ""), count: Number(node.config.count),
      resolution: String(node.config.resolution || ""), aspectRatio: String(node.config.aspectRatio || ""),
      resumeJobId: previousNodeRun?.providerTaskId,
    });
    if (result.pending) {
      if (!previousNodeRun?.providerTaskId) await onProviderTaskUpdate?.({ taskId: result.jobId, route: "primary", status: result.status });
      return { outputs: {}, providerTaskId: result.jobId, providerTaskRoute: "primary", providerStatus: result.status, pending: true };
    }
    return { outputs: { images: { kind: "images", items: result.items } }, providerTaskId: result.jobId, providerTaskRoute: "primary", providerStatus: result.status };
  } catch (error) {
    if (error instanceof WonderCredentialError) throw new CanvasNeedsConfigError(error.message);
    throw error;
  }
}

async function executeGemini({ node, inputs, account, signal }: CanvasNodeExecutionContext) {
  const prompt = [String(node.config.instruction || "").trim(), ...textValues(inputs.prompt)].filter(Boolean).join("\n\n");
  try {
    const value = await callGeminiForText({ prompt, images: imageItems(inputs.images), model: String(node.config.model || ""), account, signal });
    return { outputs: { text: { kind: "text" as const, value } } };
  } catch (error) {
    if (error instanceof GeminiNeedsConfigError) throw new CanvasNeedsConfigError(error.message);
    throw error;
  }
}

async function executeImageProcess({ node, inputs, account, signal }: CanvasNodeExecutionContext): Promise<CanvasNodeExecutionResult> {
  const items = await processCanvasImages(imageItems(inputs.images), node.config, account.id, signal);
  const imageBatch = inputs.images?.flatMap((artifact) => artifact.kind === "images" && artifact.imageBatch ? [artifact.imageBatch] : [])[0];
  return { outputs: { images: { kind: "images", items, ...(imageBatch ? { imageBatch } : {}) } } };
}

async function executeMediaMask({ node, inputs }: CanvasNodeExecutionContext): Promise<CanvasNodeExecutionResult> {
  const imageArtifacts = (inputs.images || []).filter((artifact) => artifact.kind === "images");
  const videoArtifacts = (inputs.videos || []).filter((artifact) => artifact.kind === "videos");
  if (imageArtifacts.length && videoArtifacts.length) throw new CanvasNeedsConfigError("遮罩节点只能连接图片或视频中的一种输入。");
  const images = imageArtifacts.flatMap((artifact) => artifact.kind === "images" ? artifact.items : []);
  const videos = videoArtifacts.flatMap((artifact) => artifact.kind === "videos" ? artifact.items : []);
  const overlayImages = imageItems(inputs.overlayImages);
  if (overlayImages.length > 1) throw new CanvasNeedsConfigError("遮罩图片输入只接受一张图片，请先选择一张模板。");
  const overlayImage = overlayImages[0];
  if (!images.length && !videos.length) throw new CanvasNeedsConfigError("遮罩节点需要连接图片或视频输入。");
  try {
    const config = (node.config.mask && typeof node.config.mask === "object" && !Array.isArray(node.config.mask) ? node.config.mask : undefined) as CanvasMediaMaskConfig | undefined;
    if (images.length) return { outputs: { images: { kind: "images" as const, items: await maskCanvasMedia({ kind: "image", items: images, overlayImage, config: config || { protocolVersion: 1, regions: [] } }) } } };
    return { outputs: { videos: { kind: "videos" as const, items: await maskCanvasMedia({ kind: "video", items: videos, overlayImage, config: config || { protocolVersion: 1, regions: [] } }) } } };
  } catch (error) {
    if (error instanceof CanvasMediaNeedsConfigError) throw new CanvasNeedsConfigError(error.message);
    throw error;
  }
}

async function executeGptVision({ node, inputs }: CanvasNodeExecutionContext) {
  const items = imageItems(inputs.images);
  const maxImages = Number(node.config.maxImages || 8);
  if (!items.length || items.length > maxImages || items.length > 8) throw new Error(`Vision analysis accepts 1 to ${Math.min(maxImages, 8)} images.`);
  const instruction = resolveCanvasVisionInstruction(node, inputs.instruction);
  try {
    const value = await callOpenAIForVisionText(instruction, items.map((item) => item.url), { logLabel: `Canvas GPT vision node ${node.id}` });
    return { outputs: { text: { kind: "text" as const, value } } };
  } catch (error) {
    if (error instanceof Error && /OPENAI_API_KEY is not configured/i.test(error.message)) throw new CanvasNeedsConfigError(error.message);
    throw error;
  }
}

function resolveCanvasVisionInstruction(node: CanvasNode, artifacts: CanvasArtifact[] | undefined) {
  const userInstruction = textValues(artifacts).map((value) => value.trim()).filter(Boolean).join("\n\n");
  if (userInstruction) return userInstruction;
  const preset = String(node.config.preset || "describe") as keyof typeof canvasVisionPresets;
  return [canvasVisionPresets[preset], String(node.config.instruction || "").trim()].filter(Boolean).join("\n\n");
}

async function executeGptImage(context: CanvasNodeExecutionContext): Promise<CanvasNodeExecutionResult> {
  if (context.node.version === 1) return executeLegacyGptImage(context);
  const { node, inputs, previousNodeRun, onProviderTaskUpdate } = context;
  const prompt = textValues(inputs.prompt).join("\n\n").trim();
  const directReferences = normalizeUrlList(node.config.referenceUrls);
  const references = resolveCanvasGptImageReferences(directReferences, orderedCanvasGptImageInputs(inputs));
  // Numbered inputs must retain their port identities during async resume and reuse.
  const resolvedInputs = canvasGptImageReferencePortIds.some((id) => inputs[id]?.length) ? inputs : {
    ...inputs,
    references: [{ kind: "images" as const, items: references.map((url, index) => ({ url, name: `reference ${index + 1}` })) }],
  };
  const resumableTask = previousNodeRun?.providerTaskId && previousNodeRun.providerStatus !== "failed"
    ? previousNodeRun
    : undefined;
  const ratio = String(node.config.ratio || "1:1");
  const resolution = String(node.config.resolution || "1k") as "1k" | "2k" | "4k";
  const result = await generateCanvasGptImages(prompt, Number(node.config.count || 1), references, {
    model: node.config.model === undefined ? undefined : normalizeImageModel(node.config.model),
    toApisRequestFormat: node.config.toApisRequestFormat === undefined ? undefined : normalizeToApisRequestFormat(node.config.toApisRequestFormat),
    size: pixelSizeForRatio(ratio, resolution),
    ratio,
    resolution,
    quality: String(node.config.quality || "medium") as ImageGenerationQuality,
    background: node.config.background === undefined ? undefined : validateImageBackground(node.config.background, String(node.config.outputFormat || "png")),
    outputFormat: node.config.outputFormat === "jpeg" ? "jpeg" : "png",
    outputCompression: Number(node.config.outputCompression ?? 100),
  }, {
    resumeTaskId: resumableTask?.providerTaskId,
    resumeTaskRoute: resumableTask?.providerTaskRoute,
    resumeStatus: resumableTask?.providerStatus,
    onTaskUpdate: onProviderTaskUpdate,
    submission: await canvasImageSubmission(previousNodeRun?.status === "running" ? previousNodeRun : undefined, context.onImageRequestUpdate, context.signal, resumableTask?.providerTaskId),
  });
  if (result.status === "needs_config") throw new CanvasNeedsConfigError(result.message || "GPT-Image-2 is not configured.");
  if (result.status === "pending") {
    return {
      resolvedInputs,
      outputs: {},
      providerTaskId: result.providerTaskId,
      providerTaskRoute: result.providerTaskRoute,
      providerStatus: result.providerStatus,
      pending: true,
      waitReason: result.waitingForNetwork ? IMAGE_NETWORK_WAIT_REASON : undefined,
    };
  }
  return {
    resolvedInputs,
    outputs: { images: { kind: "images" as const, items: result.imageUrls.map((url) => ({ url })) } },
  };
}

const canvasImageEachMaxImages = 18;
const canvasImageEachMaxSharedReferences = 15;

async function executeGptImageEach(context: CanvasNodeExecutionContext): Promise<CanvasNodeExecutionResult> {
  const { node, inputs, previousNodeRun, onInternalMetadataUpdate } = context;
  const sources = imageItems(inputs.images);
  const sharedReferences = node.version >= 2
    ? Array.from(new Set(imageItems(inputs.references).map((item) => item.url.trim()).filter(Boolean)))
    : [];
  const prompt = textValues(inputs.prompt).join("\n\n").trim();
  const concurrency = Number(node.config.concurrency ?? 8);
  if (!prompt) throw new Error("逐图 GPT 重构需要非空共享提示词。");
  if (!sources.length || sources.length > canvasImageEachMaxImages) {
    throw new Error(`逐图 GPT 重构仅接受 1 到 ${canvasImageEachMaxImages} 张图片；当前为 ${sources.length} 张。`);
  }
  if (sharedReferences.length > canvasImageEachMaxSharedReferences) {
    throw new Error(`逐图 GPT 重构最多接受 ${canvasImageEachMaxSharedReferences} 张共享参考图；当前为 ${sharedReferences.length} 张。`);
  }
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 20) {
    throw new Error("逐图 GPT 重构并发数必须是 1 到 20 的整数。");
  }

  const metadataSchemaVersion = node.version >= 2 ? 2 : 1;
  const inputFingerprint = hashCanvasImageEachInput(node, prompt, sources, sharedReferences);
  const previous = previousNodeRun?.internalMetadata?.imageEach;
  const canResume = previous?.schemaVersion === metadataSchemaVersion && previous.inputFingerprint === inputFingerprint;
  const retryFailures = canResume && previousNodeRun?.status !== "running";
  const previousChildren = new Map((canResume ? previous.children : []).map((child) => [child.fingerprint, child]));
  const now = new Date().toISOString();
  const children: CanvasImageEachChild[] = sources.map((source, index) => {
    const fingerprint = hashValue({ index, url: source.url });
    const stored = previousChildren.get(fingerprint);
    if (!stored) return { id: `image-${index + 1}-${fingerprint.slice(0, 10)}`, index, source: structuredClone(source), fingerprint, status: "queued", attempt: 0, updatedAt: now };
    if (retryFailures && (!stored.providerTaskId || stored.providerStatus === "failed") && stored.status !== "completed") {
      return { ...structuredClone(stored), source: structuredClone(source), status: "queued", error: undefined, imageRequest: undefined, waitReason: undefined, providerTaskId: undefined, providerTaskRoute: undefined, providerStatus: undefined, updatedAt: now };
    }
    return { ...structuredClone(stored), source: structuredClone(source) };
  });
  let metadata = summarizeCanvasImageEach(inputFingerprint, concurrency, children, "running", metadataSchemaVersion, sharedReferences);
  const persistMetadata = async (providerState?: { taskId: string; route: "primary" | "backup"; status: string }) => {
    metadata = summarizeCanvasImageEach(inputFingerprint, concurrency, children, "running", metadataSchemaVersion, sharedReferences);
    await onInternalMetadataUpdate?.({ imageEach: structuredClone(metadata) }, providerState);
  };
  await persistMetadata();

  const runnable = children.filter((child) => child.status === "queued" || child.status === "running" || child.status === "pending");
  await mapWithConcurrency(runnable, concurrency, async (child) => {
    const resumeTask = child.providerTaskId && child.providerStatus !== "failed" ? child : undefined;
    if (child.imageRequest?.status === "retry_wait" && Date.parse(child.imageRequest.retryAt || "") > Date.now()) return;
    child.status = "running";
    if (!resumeTask) child.attempt += 1;
    child.error = undefined;
    child.updatedAt = new Date().toISOString();
    await persistMetadata(resumeTask?.providerTaskId && resumeTask.providerTaskRoute
      ? { taskId: resumeTask.providerTaskId, route: resumeTask.providerTaskRoute, status: resumeTask.providerStatus || "running" }
      : undefined);
    try {
      context.signal?.throwIfAborted();
      const ratio = String(node.config.ratio || "1:1");
      const resolution = String(node.config.resolution || "1k") as "1k" | "2k" | "4k";
      const result = await generateCanvasGptImages(prompt, 1, canvasImageEachRequestReferences(child.source.url, sharedReferences), {
        model: node.config.model === undefined ? undefined : normalizeImageModel(node.config.model),
        toApisRequestFormat: node.config.toApisRequestFormat === undefined ? undefined : normalizeToApisRequestFormat(node.config.toApisRequestFormat),
        size: pixelSizeForRatio(ratio, resolution),
        ratio,
        resolution,
        quality: String(node.config.quality || "medium") as ImageGenerationQuality,
        background: node.config.background === undefined ? undefined : validateImageBackground(node.config.background, String(node.config.outputFormat || "png")),
        outputFormat: node.config.outputFormat === "jpeg" ? "jpeg" : "png",
        outputCompression: Number(node.config.outputCompression ?? 100),
      }, {
        resumeTaskId: resumeTask?.providerTaskId,
        resumeTaskRoute: resumeTask?.providerTaskRoute,
        resumeStatus: resumeTask?.providerStatus,
        onTaskUpdate: async (state) => {
          child.providerTaskId = state.taskId;
          child.providerTaskRoute = state.route;
          child.providerStatus = state.status;
          child.status = "pending";
          child.updatedAt = new Date().toISOString();
          await persistMetadata(state);
        },
        submission: await canvasImageSubmission(child, onInternalMetadataUpdate ? async (state) => {
          child.imageRequest = state;
          child.imageRequestHistory = recordCanvasImageRequest(child.imageRequestHistory, state);
          child.updatedAt = state.updatedAt;
          await persistMetadata();
        } : undefined, context.signal, resumeTask?.providerTaskId),
      });
      child.waitReason = undefined;
      if (result.status === "needs_config") {
        child.status = "needs_config";
        child.error = result.message || "GPT-Image-2 未配置。";
      } else if (result.status === "pending") {
        child.status = "pending";
        child.providerTaskId = result.providerTaskId;
        child.providerTaskRoute = result.providerTaskRoute;
        child.providerStatus = result.providerStatus;
        child.waitReason = result.waitingForNetwork ? IMAGE_NETWORK_WAIT_REASON : undefined;
      } else {
        child.status = "completed";
        child.outputUrl = result.imageUrls[0];
        child.providerStatus = "completed";
        child.imageRequest = undefined;
      }
    } catch (error) {
      if (error instanceof CanvasImageSubmissionError && error.state.status === "retry_wait") {
        child.status = "queued";
        child.error = undefined;
        child.waitReason = error.message;
        await persistMetadata();
        return;
      }
      if (!context.signal?.aborted && !(error instanceof CanvasImageSubmissionError)
        && child.imageRequest?.status !== "failed" && isImageNetworkUnavailableError(error)) {
        child.status = child.providerTaskId ? "pending" : "queued";
        child.error = undefined;
        child.waitReason = IMAGE_NETWORK_WAIT_REASON;
        child.providerStatus = child.providerTaskId ? child.providerStatus : "waiting_for_network";
        child.updatedAt = new Date().toISOString();
        await persistMetadata(child.providerTaskId && child.providerTaskRoute
          ? { taskId: child.providerTaskId, route: child.providerTaskRoute, status: child.providerStatus || "pending" }
          : undefined);
        return;
      }
      if (!child.providerTaskId && child.imageRequest?.status === "sending") {
        child.imageRequest = resumeCanvasImageRequest(child.imageRequest);
        if (child.imageRequest?.clientRequestId) child.imageRequestHistory = recordCanvasImageRequest(child.imageRequestHistory, child.imageRequest);
      }
      child.status = "failed";
      child.error = error instanceof Error ? error.message : "逐图重构失败。";
      child.waitReason = undefined;
      child.providerStatus = "failed";
    }
    child.updatedAt = new Date().toISOString();
    await persistMetadata(child.providerTaskId && child.providerTaskRoute
      ? { taskId: child.providerTaskId, route: child.providerTaskRoute, status: child.providerStatus || child.status }
      : undefined);
  });

  const pendingChild = children.find((child) => child.status === "pending" || child.status === "running" || child.status === "queued");
  if (pendingChild) {
    metadata = summarizeCanvasImageEach(inputFingerprint, concurrency, children, "running", metadataSchemaVersion, sharedReferences);
    return {
      outputs: {},
      internalMetadata: { imageEach: metadata },
      providerTaskId: pendingChild.providerTaskId,
      providerTaskRoute: pendingChild.providerTaskRoute,
      providerStatus: pendingChild.providerStatus || pendingChild.status,
      pending: true,
      waitReason: children.some((child) => child.waitReason === IMAGE_NETWORK_WAIT_REASON) ? IMAGE_NETWORK_WAIT_REASON : pendingChild.waitReason,
    };
  }

  const successful = children.filter((child): child is CanvasImageEachChild & { outputUrl: string } => child.status === "completed" && Boolean(child.outputUrl));
  const needsConfig = children.filter((child) => child.status === "needs_config");
  const terminalStatus = successful.length === children.length ? "completed" : "partial";
  metadata = summarizeCanvasImageEach(inputFingerprint, concurrency, children, terminalStatus, metadataSchemaVersion, sharedReferences);
  await onInternalMetadataUpdate?.({ imageEach: structuredClone(metadata) });
  if (!successful.length) {
    if (needsConfig.length) throw new CanvasNeedsConfigError(needsConfig[0].error || "GPT-Image-2 未配置。");
    throw new Error(buildCanvasImageEachReport(metadata));
  }
  const imageBatch: CanvasImageBatchSummary = {
    status: terminalStatus,
    total: metadata.total,
    succeeded: metadata.succeeded,
    failed: metadata.failed,
    failedIndices: metadata.failedIndices,
  };
  return {
    outputs: {
      images: {
        kind: "images",
        items: successful.sort((left, right) => left.index - right.index).map((child) => ({ url: child.outputUrl, name: child.source.name || `重构图片 ${child.index + 1}` })),
        imageBatch,
      },
      report: { kind: "text", value: buildCanvasImageEachReport(metadata) },
    },
    internalMetadata: { imageEach: metadata },
    partial: terminalStatus === "partial",
  };
}

async function canvasImageSubmission(
  prior: { imageRequest?: CanvasImageRequest } | undefined,
  save: CanvasImageSubmission["save"] | undefined,
  signal: AbortSignal | undefined,
  taskId?: string,
): Promise<CanvasImageSubmission | undefined> {
  if (!save) return undefined;
  const previous = taskId ? undefined : resumeCanvasImageRequest(prior?.imageRequest);
  if (previous?.status === "uncertain" || previous?.status === "failed"
    || (previous?.status === "retry_wait" && Date.parse(previous.retryAt || "") > Date.now())) {
    await save(previous);
    throw new CanvasImageSubmissionError(previous);
  }
  return { previous, save, signal };
}

function summarizeCanvasImageEach(
  inputFingerprint: string,
  concurrency: number,
  children: CanvasImageEachChild[],
  status: CanvasImageEachRunMetadata["status"],
  schemaVersion: CanvasImageEachRunMetadata["schemaVersion"],
  sharedReferences: string[],
): CanvasImageEachRunMetadata {
  const succeeded = children.filter((child) => child.status === "completed" && child.outputUrl).length;
  const failedChildren = children.filter((child) => child.status === "failed" || child.status === "needs_config" || child.status === "cancelled");
  const summary = {
    inputFingerprint,
    status,
    total: children.length,
    succeeded,
    failed: failedChildren.length,
    failedIndices: failedChildren.map((child) => child.index + 1),
    pending: children.length - succeeded - failedChildren.length,
    concurrency,
    children: structuredClone(children),
  };
  return schemaVersion === 2
    ? {
      ...summary,
      schemaVersion: 2,
      sharedReferenceCount: sharedReferences.length,
      referencesPerRequest: children.map((child) => canvasImageEachRequestReferences(child.source.url, sharedReferences).length),
    }
    : { ...summary, schemaVersion: 1 };
}

function buildCanvasImageEachReport(metadata: CanvasImageEachRunMetadata) {
  const failed = metadata.failedIndices.length ? `；失败序号：${metadata.failedIndices.join("、")}` : "";
  return `逐图重构完成：成功 ${metadata.succeeded}/${metadata.total}，失败 ${metadata.failed}${failed}。`;
}

function hashCanvasImageEachInput(node: CanvasNode, prompt: string, sources: CanvasMediaReference[], sharedReferences: string[]) {
  const value = {
    prompt,
    sources: sources.map((source, index) => ({ index, url: source.url })),
    config: {
      ...(node.config.model !== undefined ? { model: normalizeImageModel(node.config.model) } : {}),
      ...(node.config.toApisRequestFormat ? { toApisRequestFormat: node.config.toApisRequestFormat } : {}),
      ratio: node.config.ratio,
      resolution: node.config.resolution,
      quality: node.config.quality,
      ...(node.config.background && node.config.background !== "auto" ? { background: node.config.background } : {}),
      outputFormat: node.config.outputFormat,
      outputCompression: node.config.outputCompression,
    },
  };
  return hashValue(node.version >= 2 ? { ...value, version: node.version, sharedReferences } : value);
}

function canvasImageEachRequestReferences(sourceUrl: string, sharedReferences: string[]) {
  return [sourceUrl, ...sharedReferences.filter((url) => url !== sourceUrl)];
}

function hashValue(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function resolveCanvasGptImageReferences(directReferences: string[], upstreamArtifacts: CanvasArtifact[]) {
  const ordered = [
    ...directReferences,
    ...upstreamArtifacts.flatMap((artifact) => artifact.kind === "images" ? artifact.items.map((item) => item.url) : []),
  ].map((url) => url.trim()).filter(Boolean);
  const references = Array.from(new Set(ordered));
  if (references.length > 16) throw new Error(`GPT-Image-2 accepts at most 16 reference images; resolved ${references.length}.`);
  return references;
}

async function executeLegacyGptImage({ node, inputs }: CanvasNodeExecutionContext) {
  const prompt = textValues(inputs.prompt).join("\n\n").trim();
  const references = mediaUrls(inputs.references, "images");
  const tasks: SourceImageTask[] = references.map((url, index) => ({
    id: `canvas-reference-${index + 1}`,
    url,
    kind: "source_image",
    label: `画布参考图 ${index + 1}`,
    selected: true,
    mode: "reconstruct",
    prompt,
  }));
  const result = await generateImagesFromPrompt(prompt, Number(node.config.count || 1), tasks, {
    allowSourceFallback: node.config.model === undefined ? undefined : false,
    model: node.config.model === undefined ? undefined : normalizeImageModel(node.config.model),
    toApisRequestFormat: node.config.toApisRequestFormat === undefined ? undefined : normalizeToApisRequestFormat(node.config.toApisRequestFormat),
    size: String(node.config.size || "1024x1024"),
    quality: String(node.config.quality || "medium") as ImageGenerationQuality,
    taskConcurrency: 1,
  });
  if (result.status === "needs_config") throw new CanvasNeedsConfigError(result.message || "GPT-Image-2 is not configured.");
  return { outputs: { images: { kind: "images" as const, items: result.imageUrls.map((url) => ({ url })) } } };
}

async function executeSeedance({ node, inputs, previousNodeRun, onProviderTaskUpdate }: CanvasNodeExecutionContext) {
  try {
    const previousSubmitId = previousNodeRun?.providerTaskId;
    let resolvedInputs: Record<string, CanvasArtifact[]> | undefined;
    let submission;
    if (previousSubmitId) {
      submission = await queryArkSeedanceVideo(previousSubmitId);
    } else {
      const resolved = resolveSeedanceInput(node.config, inputs.prompt, mediaUrls(inputs.images, "images"));
      resolvedInputs = {
        ...inputs,
        prompt: [{ kind: "text", value: resolved.prompt }],
        images: [{ kind: "images", items: resolved.images.map((url, index) => ({ url, name: `图片${index + 1}` })) }],
      };
      submission = await submitArkSeedanceVideo({
          prompt: resolved.prompt,
          images: resolved.images,
          videos: mediaUrls(inputs.videos, "videos"),
          duration: Number(node.config.duration),
          ratio: String(node.config.ratio),
          resolution: String(node.config.resolution),
          generateAudio: typeof node.config.generateAudio === "boolean" ? node.config.generateAudio : true,
          watermark: typeof node.config.watermark === "boolean" ? node.config.watermark : true,
      });
      await onProviderTaskUpdate?.({ taskId: submission.taskId, route: "primary", status: submission.status, resolvedInputs });
    }
    const pending = !["success", "succeeded", "completed"].includes(submission.status) || submission.videoUrls.length === 0;
    return {
      outputs: {
        videos: {
          kind: "videos" as const,
          items: submission.videoUrls.map((url) => ({ url })),
          providerTaskId: submission.taskId,
          providerStatus: submission.status,
        },
      },
      providerTaskId: submission.taskId,
      providerStatus: submission.status,
      ...(resolvedInputs ? { resolvedInputs } : {}),
      pending,
    };
  } catch (error) {
    if (error instanceof ArkSeedanceNeedsConfigError) throw new CanvasNeedsConfigError(error.message);
    throw error;
  }
}

async function executeComposition({ node, inputs, runId, account, previousNodeRun, iterationRefresh }: CanvasNodeExecutionContext) {
  const bodies = textValues(inputs.body);
  const titles = textValues(inputs.title);
  const imageUrls = mediaUrls(inputs.images, "images");
  const videoUrls = mediaUrls(inputs.videos, "videos");
  const requireReview = node.config.requireReview !== false;
  const now = new Date().toISOString();
  const previousArtifact = previousNodeRun ? Object.values(previousNodeRun.outputs)
    .find((artifact): artifact is Extract<CanvasArtifact, { kind: "socialPost" }> => artifact.kind === "socialPost") : undefined;
  const previousPost = previousArtifact ? await getGeneratedPost(previousArtifact.postId, account) : undefined;
  if (previousPost) {
    if (iterationRefresh && previousPost.status === "published") throw new Error("Published content cannot be replaced by iteration refresh. Create a new run.");
    const saved = await updateGeneratedPost(previousPost.id, {
      ...(iterationRefresh ? { title: titles.join(" ").trim() || String(node.config.fallbackTitle || "画布生成内容"), body: truncateFinishedBody(bodies.join("\n\n")) } : {}),
      imageUrls,
      videoUrls,
      ...(previousPost.status === "published" ? {} : { status: requireReview ? "draft" : "approved" }),
      aiNotes: Array.from(new Set([...previousPost.aiNotes, `由无限画布运行 ${runId} 更新图片结果`])),
    }, account);
    return { outputs: { post: { kind: "socialPost" as const, postId: saved.id, post: saved } } };
  }
  const post: GeneratedPost = {
    id: `canvas-post-${Date.now()}-${randomUUID().slice(0, 8)}`,
    ownerUserId: account.id,
    ownerDisplayName: account.displayName || account.id,
    sourceItemId: `canvas:${runId}:${node.id}`,
    createdAt: now,
    title: titles.join(" ").trim() || String(node.config.fallbackTitle || "画布生成内容"),
    body: truncateFinishedBody(bodies.join("\n\n")),
    bodyPolicyVersion: FINISHED_BODY_POLICY_VERSION,
    taskKeyword: "无限画布",
    feishuVehicle: resolveCanvasCompositionVehicle(node, inputs.vehicle),
    platform: "original",
    imagePrompt: "",
    imageUrls,
    videoUrls,
    materialPaths: [],
    status: requireReview ? "draft" : "approved",
    aiNotes: [`由无限画布运行 ${runId} 组装`],
    updatedAt: now,
  };
  const saved = await saveGeneratedPost(post, account);
  return { outputs: { post: { kind: "socialPost" as const, postId: saved.id, post: saved } } };
}

function resolveCanvasCompositionVehicle(node: CanvasNode, artifacts: CanvasArtifact[] | undefined) {
  return textValues(artifacts).join(" ").trim() || String(node.config.vehicle || "").trim() || undefined;
}

async function executeFeishuPublish({ node, inputs, runId, account }: CanvasNodeExecutionContext) {
  const artifacts = (inputs.post || []).filter((artifact): artifact is Extract<CanvasArtifact, { kind: "socialPost" }> => artifact.kind === "socialPost");
  if (!artifacts.length) throw new Error("Feishu publish requires a social post artifact.");
  const publishMode = normalizeFeishuPublishMode(node.config.publishMode);
  const job = await enqueueFeishuPublishJob(artifacts.map((artifact) => artifact.post), {
    ownerUserId: account.id,
    ownerDisplayName: account.displayName,
    source: "manual",
    sourceRunId: runId,
    publishMode,
  });
  ensureFeishuPublishQueueWorker();
  return { outputs: { job: { kind: "publishJobRef" as const, jobId: job.id, status: job.status } } };
}

function textValues(artifacts: CanvasArtifact[] | undefined) {
  return (artifacts || []).filter((artifact): artifact is Extract<CanvasArtifact, { kind: "text" }> => artifact.kind === "text").map((artifact) => artifact.value);
}

function mediaUrls(artifacts: CanvasArtifact[] | undefined, kind: "images" | "videos") {
  return (artifacts || []).flatMap((artifact) => {
    if (kind === "images" && artifact.kind === "images") return artifact.items.map((item) => item.url);
    if (kind === "videos" && artifact.kind === "videos") return artifact.items.map((item) => item.url);
    return [];
  });
}

function imageItems(artifacts: CanvasArtifact[] | undefined) {
  return (artifacts || []).flatMap((artifact) => artifact.kind === "images" ? artifact.items : []);
}

function videoItems(artifacts: CanvasArtifact[] | undefined) {
  return (artifacts || []).flatMap((artifact) => artifact.kind === "videos" ? artifact.items : []);
}

function imageArtifact(urls: string[], imageBatch?: CanvasImageBatchSummary): Extract<CanvasArtifact, { kind: "images" }> {
  return { kind: "images", items: urls.map((url) => ({ url })), ...(imageBatch ? { imageBatch } : {}) };
}

function decodeCanvasImageBatch(value: unknown): CanvasImageBatchSummary | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const batch = value as Partial<CanvasImageBatchSummary>;
  if ((batch.status !== "completed" && batch.status !== "partial")
    || !Number.isInteger(batch.total) || Number(batch.total) < 1
    || !Number.isInteger(batch.succeeded) || Number(batch.succeeded) < 0
    || !Number.isInteger(batch.failed) || Number(batch.failed) < 0
    || !Array.isArray(batch.failedIndices) || !batch.failedIndices.every((index) => Number.isInteger(index) && index > 0)) return undefined;
  return {
    status: batch.status,
    total: Number(batch.total),
    succeeded: Number(batch.succeeded),
    failed: Number(batch.failed),
    failedIndices: [...batch.failedIndices],
  };
}

function videoArtifact(urls: string[]): Extract<CanvasArtifact, { kind: "videos" }> {
  return { kind: "videos", items: urls.map((url) => ({ url })) };
}

function stringList(value: CanvasNode["config"][string]) {
  return Array.isArray(value) ? value.map(String) : [];
}
