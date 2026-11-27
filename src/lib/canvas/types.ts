import type { LibraryAssetSort, ContentPoolSelectionFilter, ContentTag, GeneratedPost, Platform, SourceMediaType, SourceUsageStatus } from "../types";
import type { CompetitorWorkbookCardSnapshot, CompetitorWorkbookRowSnapshot, CompetitorWorkbookSnapshot } from "../competitor-workbook";
import type { ImageProcessingReport } from "./image-process-contract";
import type { ComposeInputBinding, LayerComposeConfig } from "./layer-compose-contract";
import type { ReferenceMatchMetadata } from "./reference-match-contract";

export type CanvasArtifactKind = "text" | "images" | "audios" | "videos" | "socialPost" | "publishJobRef";
export type CanvasPortKind = CanvasArtifactKind | "any" | "visual";

export function areCanvasPortKindsCompatible(outputKind: CanvasPortKind, inputKind: CanvasPortKind) {
  if (outputKind === "visual") return false;
  if (outputKind === "any") return true;
  return inputKind === "any"
    || outputKind === inputKind
    || (inputKind === "visual" && (outputKind === "images" || outputKind === "videos"));
}

export type CanvasSourceVideoSnapshot = {
  id: string;
  projectName: string;
  sourceUrl: string;
  platform: Platform;
  title?: string;
  url: string;
  durationSeconds: number;
  width: number;
  height: number;
  resolvedAt: string;
};

export type CanvasMediaReference = {
  composeBinding?: ComposeInputBinding;
  hasAudio?: boolean;
  layerComposition?: { configKey: string; hasAudio: boolean };
  imageProcessing?: ImageProcessingReport;
  url: string;
  name?: string;
  mimeType?: string;
  width?: number;
  height?: number;
  durationSeconds?: number;
  sha256?: string;
  localPath?: string;
};

export type CanvasMaskKeyframe = {
  timeMs: number;
  x: number;
  y: number;
  width: number;
  height: number;
};

export type CanvasMaskRegion = {
  id: string;
  shape: "rectangle" | "rounded-rectangle";
  mode: "solid" | "blur" | "mosaic" | "image";
  x: number;
  y: number;
  width: number;
  height: number;
  opacity: number;
  color: string;
  imageUrl?: string;
  imageSource?: "url" | "input";
  startMs?: number;
  endMs?: number;
  radius?: number;
  feather?: number;
  keyframes?: CanvasMaskKeyframe[];
};

export type CanvasMediaMaskConfig = {
  protocolVersion: 1;
  regions: CanvasMaskRegion[];
  itemOverrides?: Record<string, CanvasMaskRegion[]>;
};

export const defaultCanvasMediaMaskConfig: CanvasMediaMaskConfig = {
  protocolVersion: 1,
  regions: [],
};

export function normalizeCanvasMediaMaskConfig(value: unknown): CanvasMediaMaskConfig {
  const source = value && typeof value === "object" && !Array.isArray(value) ? value as Partial<CanvasMediaMaskConfig> : {};
  const regions = Array.isArray(source.regions) ? source.regions : [];
  const normalizeRegion = (region: unknown, index: number): CanvasMaskRegion => {
    const item = region && typeof region === "object" && !Array.isArray(region) ? region as Partial<CanvasMaskRegion> : {};
    return {
      id: String(item.id || `mask-${index + 1}`),
      shape: item.shape === "rounded-rectangle" ? "rounded-rectangle" : "rectangle",
      mode: item.mode === "blur" || item.mode === "mosaic" || item.mode === "image" ? item.mode : "solid",
      x: Number(item.x ?? 0.72), y: Number(item.y ?? 0.04), width: Number(item.width ?? 0.22), height: Number(item.height ?? 0.08),
      opacity: Number(item.opacity ?? 1), color: String(item.color || "#000000"),
      ...(item.imageUrl ? { imageUrl: String(item.imageUrl) } : {}),
      ...(item.imageSource !== undefined ? { imageSource: item.imageSource } : {}),
      ...(item.startMs !== undefined ? { startMs: Number(item.startMs) } : {}),
      ...(item.endMs !== undefined ? { endMs: Number(item.endMs) } : {}),
      ...(item.radius !== undefined ? { radius: Number(item.radius) } : {}),
      ...(item.feather !== undefined ? { feather: Number(item.feather) } : {}),
      ...(Array.isArray(item.keyframes) ? { keyframes: item.keyframes.map((frame) => ({
        timeMs: Number(frame?.timeMs), x: Number(frame?.x), y: Number(frame?.y), width: Number(frame?.width), height: Number(frame?.height),
      })) } : {}),
    };
  };
  const itemOverrides = source.itemOverrides && typeof source.itemOverrides === "object" && !Array.isArray(source.itemOverrides)
    ? Object.fromEntries(Object.entries(source.itemOverrides).map(([key, list]) => [key, Array.isArray(list) ? list.map(normalizeRegion) : []]))
    : undefined;
  return { protocolVersion: 1, regions: regions.map(normalizeRegion), ...(itemOverrides ? { itemOverrides } : {}) };
}

export function validateCanvasMediaMaskConfig(value: unknown): string[] {
  const config = normalizeCanvasMediaMaskConfig(value);
  const errors: string[] = [];
  if (config.protocolVersion !== 1) errors.push("Media mask protocol version is unsupported.");
  const validateRegions = (regions: CanvasMaskRegion[], prefix: string) => {
    if (!regions.length) { errors.push(`${prefix} must contain at least one region.`); return; }
    const ids = new Set<string>();
    for (const [index, region] of regions.entries()) {
      const label = `${prefix} region ${index + 1}`;
      if (!region.id.trim() || ids.has(region.id)) errors.push(`${label} id must be unique and non-empty.`);
      ids.add(region.id);
      if (!["rectangle", "rounded-rectangle"].includes(region.shape)) errors.push(`${label} shape is invalid.`);
      if (!["solid", "blur", "mosaic", "image"].includes(region.mode)) errors.push(`${label} mode is invalid.`);
      for (const [key, number] of [["x", region.x], ["y", region.y], ["width", region.width], ["height", region.height], ["opacity", region.opacity]] as const) {
        if (!Number.isFinite(number)) errors.push(`${label} ${key} must be finite.`);
      }
      if (region.x < 0 || region.y < 0 || region.width <= 0 || region.height <= 0 || region.x + region.width > 1 || region.y + region.height > 1) errors.push(`${label} must fit inside normalized 0..1 bounds.`);
      if (region.opacity < 0 || region.opacity > 1) errors.push(`${label} opacity must be between 0 and 1.`);
      if (!/^#[0-9a-f]{6}(?:[0-9a-f]{2})?$/i.test(region.color)) errors.push(`${label} color must be a hex color.`);
      if (region.imageSource !== undefined && region.imageSource !== "url" && region.imageSource !== "input") errors.push(`${label} imageSource is invalid.`);
      if (region.mode === "image" && region.imageSource !== "input" && !region.imageUrl?.trim()) errors.push(`${label} image mode requires imageUrl.`);
      if (region.startMs !== undefined && (!Number.isFinite(region.startMs) || region.startMs < 0)) errors.push(`${label} startMs is invalid.`);
      if (region.endMs !== undefined && (!Number.isFinite(region.endMs) || region.endMs < 0)) errors.push(`${label} endMs is invalid.`);
      if (region.startMs !== undefined && region.endMs !== undefined && region.endMs <= region.startMs) errors.push(`${label} endMs must be greater than startMs.`);
      if (region.radius !== undefined && (!Number.isFinite(region.radius) || region.radius < 0 || region.radius > 1)) errors.push(`${label} radius is invalid.`);
      if (region.feather !== undefined && (!Number.isFinite(region.feather) || region.feather < 0 || region.feather > 1)) errors.push(`${label} feather is invalid.`);
      let previousTime = -1;
      for (const [frameIndex, frame] of (region.keyframes || []).entries()) {
        if (!Number.isFinite(frame.timeMs) || frame.timeMs < 0 || frame.timeMs <= previousTime) errors.push(`${label} keyframe ${frameIndex + 1} time must be ascending.`);
        previousTime = frame.timeMs;
        if (![frame.x, frame.y, frame.width, frame.height].every(Number.isFinite)) errors.push(`${label} keyframe ${frameIndex + 1} geometry must be finite.`);
        if (frame.x < 0 || frame.y < 0 || frame.width <= 0 || frame.height <= 0 || frame.x + frame.width > 1 || frame.y + frame.height > 1) errors.push(`${label} keyframe ${frameIndex + 1} must fit inside normalized bounds.`);
      }
    }
  };
  validateRegions(config.regions, "Media mask config");
  for (const [key, regions] of Object.entries(config.itemOverrides || {})) validateRegions(regions, `Media mask override ${key}`);
  return errors;
}

export function canvasMediaMaskUsesImageInput(value: unknown): boolean {
  const config = normalizeCanvasMediaMaskConfig(value);
  return [...config.regions, ...Object.values(config.itemOverrides || {}).flat()]
    .some((region) => region.mode === "image" && region.imageSource === "input");
}

export type CanvasDirectoryMediaKind = "image" | "audio" | "video";
export type CanvasDirectoryMedia = CanvasMediaReference & {
  id: string;
  kind: CanvasDirectoryMediaKind;
  absolutePath: string;
  relativePath: string;
  bytes: number;
  modifiedAt: string;
};
export type CanvasDirectoryGroup = {
  id: string;
  snapshotId?: string;
  name: string;
  images: CanvasDirectoryMedia[];
  audios: CanvasDirectoryMedia[];
  videos: CanvasDirectoryMedia[];
  valid: boolean;
  errors: string[];
};
export type CanvasDirectorySnapshot = {
  id: string;
  ownerUserId: string;
  rootPath: string;
  scannedAt: string;
  groups: CanvasDirectoryGroup[];
  report: { files: number; groups: number; truncated: boolean; errors: string[] };
};
export type CanvasSlideshowTextStyle = {
  x: number; y: number; width: number;
  fontFamily: string; fontWeight: number; fontSize: number; autoScale: boolean;
  lineHeight: number; align: "left" | "center" | "right"; color: string;
  outlineColor: string; outlineWidth: number; shadow: boolean;
  backgroundColor: string; backgroundOpacity: number; padding: number;
};

export type CanvasVideoSnapshot = {
  id: string;
  filename: string;
  url: string;
  mimeType: "video/mp4" | "video/quicktime" | "video/webm";
  bytes: number;
  durationSeconds: number;
  width: number;
  height: number;
  hasAudio: boolean;
  uploadedAt: string;
};

export type CanvasSubtitleSegment = {
  startMs: number;
  endMs: number;
  text: string;
};

export type CanvasSubtitleRevisionSnapshot = {
  protocolVersion: 1;
  revisionId: string;
  revision: number;
  videoSha256: string;
  segments: CanvasSubtitleSegment[];
};

export type CanvasSubtitleRunMetadata = {
  protocolVersion: 1;
  timelineProtocolVersion: number;
  videoSha256: string;
  durationMs: number;
  source: CanvasMediaReference;
  segments: CanvasSubtitleSegment[];
};

export type CanvasSubtitleRevision = {
  id: string;
  ownerUserId: string;
  ownerDisplayName: string;
  workflowId: string;
  nodeId: string;
  videoSha256: string;
  durationMs: number;
  timelineProtocolVersion: number;
  revision: number;
  source: CanvasMediaReference;
  originalSegments: CanvasSubtitleSegment[];
  segments: CanvasSubtitleSegment[];
  createdAt: string;
  updatedAt: string;
};

export type CanvasSubtitleWaveform = {
  protocolVersion: 1;
  ownerUserId: string;
  videoSha256: string;
  durationMs: number;
  pointsPerSecond: 50;
  peaks: Array<[number, number]>;
  createdAt: string;
  updatedAt: string;
};

export type CanvasSubtitleStyle = {
  fontFamily: string;
  fontSizePercent: number;
  bold: boolean;
  textColor: string;
  outlineColor: string;
  outlineWidthPercent: number;
  backgroundEnabled: boolean;
  backgroundColor: string;
  backgroundOpacity: number;
  verticalPosition: "top" | "middle" | "bottom";
  horizontalAlign: "left" | "center" | "right";
  verticalMarginPercent: number;
  maxCharsPerLine: number;
};

export type CanvasSubtitlePreset = {
  id: string;
  ownerUserId: string;
  ownerDisplayName: string;
  name: string;
  normalizedName: string;
  revision: number;
  style: CanvasSubtitleStyle;
  builtIn?: boolean;
  createdAt: string;
  updatedAt: string;
};

export type CanvasSubtitleTranscriptCacheEntry = {
  id: string;
  ownerUserId: string;
  videoSha256: string;
  engine: "faster-whisper";
  model: string;
  settingsHash: string;
  protocolVersion: number;
  segments: CanvasSubtitleSegment[];
  createdAt: string;
  updatedAt: string;
};

export type CanvasArtifact =
  | { kind: "text"; value: string }
  | { kind: "images"; items: CanvasMediaReference[]; imageBatch?: CanvasImageBatchSummary }
  | { kind: "audios"; items: CanvasMediaReference[]; jobId?: string; status?: string }
  | { kind: "videos"; items: CanvasMediaReference[]; providerTaskId?: string; providerStatus?: string }
  | { kind: "socialPost"; postId: string; post: GeneratedPost }
  | { kind: "publishJobRef"; jobId: string; status: string };

export type CanvasNodeType =
  | "utility.reference-match"
  | "utility.image-iterate"
  | "input.iteration-item"
  | "input.text"
  | "input.images"
  | "input.local-directory"
  | "input.videos"
  | "input.video-loader"
  | "input.source-video"
  | "input.content-pool"
  | "input.content-collection"
  | "input.library-images"
  | "input.copy-library"
  | "input.competitor-workbook"
  | "model.gpt-text"
  | "model.gemini"
  | "model.qwen-image"
  | "model.wonder-image"
  | "model.gpt-image"
  | "model.gpt-image-each"
  | "model.gpt-vision"
  | "model.seedance"
  | "utility.image-preview"
  | "utility.save-images"
  | "utility.display-any"
  | "utility.video-reconstruct"
  | "utility.image-slideshow"
  | "utility.video-subtitles"
  | "utility.prompt-template"
  | "utility.text-concatenate"
  | "utility.switch-any"
  | "utility.prompt-switch"
  | "utility.text-split"
  | "utility.image-select"
  | "utility.image-transform"
  | "utility.image-process"
  | "utility.layer-compose"
  | "utility.video-frames"
  | "utility.media-mask"
  | "compose.social-post"
  | "publish.feishu";

export type CanvasNodeExecutionMode = "enabled" | "bypass" | "disabled";
export type CanvasRunMode = "with-upstream" | "isolated";
export type CanvasPromptStrategy = "input-1" | "input-2" | "input-3";
export type CanvasRequiredSchedulerRole = "scene-input" | "vehicle-input" | "prompt-switch" | "image-target" | "content-target";
export type CanvasSchedulerRole = CanvasRequiredSchedulerRole | "copy-input";

export const CANVAS_REQUIRED_SCHEDULER_ROLES = ["scene-input", "vehicle-input", "prompt-switch", "image-target", "content-target"] as const satisfies readonly CanvasRequiredSchedulerRole[];
export const CANVAS_SCHEDULER_ROLES = [...CANVAS_REQUIRED_SCHEDULER_ROLES, "copy-input"] as const satisfies readonly CanvasSchedulerRole[];

export const CANVAS_SCHEDULER_ROLE_LABELS: Record<CanvasSchedulerRole, string> = {
  "scene-input": "场景素材输入",
  "vehicle-input": "车型素材输入",
  "prompt-switch": "提示词 Switch",
  "image-target": "图片生成目标",
  "content-target": "最终内容目标",
  "copy-input": "文案库输入",
};

export type CanvasConfigValue = string | number | boolean | string[] | CanvasVideoSnapshot[] | CanvasSubtitleRevisionSnapshot | CanvasImageBatchSummary | CompetitorWorkbookSnapshot | CompetitorWorkbookRowSnapshot | CompetitorWorkbookCardSnapshot | CanvasMediaMaskConfig | CanvasMaskRegion[] | Record<string, CanvasMaskRegion[]> | LayerComposeConfig | null | undefined;
export type CanvasNodeConfig = Record<string, CanvasConfigValue>;

export type CanvasPosition = { x: number; y: number };
export type CanvasViewport = { x: number; y: number; zoom: number };
export type CanvasNodeSize = { width: number; height: number };

export const CANVAS_GRAPH_LIMITS = {
  maxNodes: 200,
  maxEdges: 600,
} as const;

export const CANVAS_NODE_SIZE_LIMITS = {
  minWidth: 190,
  minHeight: 120,
  maxWidth: 720,
  maxHeight: 900,
} as const;

export function isCanvasNodeSize(value: unknown): value is CanvasNodeSize {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const size = value as Partial<CanvasNodeSize>;
  return typeof size.width === "number"
    && Number.isFinite(size.width)
    && size.width >= CANVAS_NODE_SIZE_LIMITS.minWidth
    && size.width <= CANVAS_NODE_SIZE_LIMITS.maxWidth
    && typeof size.height === "number"
    && Number.isFinite(size.height)
    && size.height >= CANVAS_NODE_SIZE_LIMITS.minHeight
    && size.height <= CANVAS_NODE_SIZE_LIMITS.maxHeight;
}

export type CanvasNode = {
  id: string;
  type: CanvasNodeType;
  version: 1 | 2;
  position: CanvasPosition;
  config: CanvasNodeConfig;
  size?: CanvasNodeSize;
  label?: string;
  executionMode?: CanvasNodeExecutionMode;
  schedulerRole?: CanvasSchedulerRole;
  iteration?: CanvasIterationDefinition;
  frozenOutputs?: Partial<Record<"text" | "images", CanvasArtifact>>;
};

export type CanvasIterationDefinition = {
  graph: CanvasGraph;
  outputs: Partial<Record<"text" | "images", { nodeId: string; outputPort: string }>>;
};

export type CanvasIterationItem = {
  id: string;
  index: number;
  source: CanvasMediaReference;
  runId: string;
  status: CanvasRunStatus;
  outputs?: Partial<Record<"text" | "images", CanvasArtifact>>;
  error?: string;
};

export type CanvasIterationRunMetadata = {
  schemaVersion: 1;
  inputFingerprint: string;
  items: CanvasIterationItem[];
  revision: number;
  deliveredRevision?: number;
  downstreamStale?: boolean;
  outputFingerprint?: string;
};

export type CanvasEdge = {
  id: string;
  source: string;
  sourcePort: string;
  target: string;
  targetPort: string;
};

export type CanvasGroup = {
  id: string;
  title: string;
  color: string;
  position: CanvasPosition;
  size: CanvasNodeSize;
};

export type CanvasGraph = {
  nodes: CanvasNode[];
  edges: CanvasEdge[];
  viewport: CanvasViewport;
  groups?: CanvasGroup[];
};

export type CanvasWorkflowSummary = {
  id: string;
  name: string;
  isTemplate: boolean;
  updatedAt: string;
  isFavorite: boolean;
};

export type CanvasWorkflowListQuery = {
  q: string;
  filter: "all" | "favorites" | "templates";
  sort: "updated" | "name";
  limit: number;
  offset: number;
};

export type CanvasWorkflowListResult = { workflows: CanvasWorkflowSummary[]; total: number };

export type CanvasWorkflow = {
  id: string;
  ownerUserId: string;
  ownerDisplayName: string;
  name: string;
  revision: number;
  graph: CanvasGraph;
  isTemplate: boolean;
  sourceWorkflowId?: string;
  createdAt: string;
  updatedAt: string;
};

export type CanvasRunStatus = "queued" | "running" | "completed" | "partial" | "failed" | "cancelled";
export type CanvasNodeRunStatus = "queued" | "running" | "completed" | "partial" | "reused" | "bypassed" | "disabled" | "failed" | "blocked" | "cancelled" | "needs_config";

export type CanvasImageEachChildStatus = "queued" | "running" | "pending" | "completed" | "failed" | "needs_config" | "cancelled";

export type CanvasImageEachChild = {
  imageRequest?: import("./image-request").CanvasImageRequest;
  imageRequestHistory?: import("./image-request").CanvasImageRequest[];
  id: string;
  index: number;
  source: CanvasMediaReference;
  fingerprint: string;
  status: CanvasImageEachChildStatus;
  attempt: number;
  outputUrl?: string;
  error?: string;
  waitReason?: string;
  providerTaskId?: string;
  providerTaskRoute?: "primary" | "backup";
  providerStatus?: string;
  updatedAt: string;
};

export type CanvasImageBatchSummary = {
  status: "completed" | "partial";
  total: number;
  succeeded: number;
  failed: number;
  failedIndices: number[];
};

type CanvasImageEachRunMetadataBase = {
  inputFingerprint: string;
  status: "running" | "completed" | "partial";
  total: number;
  succeeded: number;
  failed: number;
  failedIndices: number[];
  pending: number;
  concurrency: number;
  children: CanvasImageEachChild[];
};

export type CanvasImageEachRunMetadata = CanvasImageEachRunMetadataBase & (
  | { schemaVersion: 1 }
  | { schemaVersion: 2; sharedReferenceCount: number; referencesPerRequest: number[] }
);

export type CanvasSavedImage = {
  url: string;
  status: "pending" | "saved" | "failed";
  filePath?: string;
  sha256?: string;
  claimed?: boolean;
  error?: string;
};

export type CanvasSaveImagesMetadata = {
  runId: string;
  nodeId: string;
  outputFolder: string;
  filenamePrefix: string;
  items: CanvasSavedImage[];
};

export type CanvasNodeRunInternalMetadata = {
  referenceMatch?: ReferenceMatchMetadata;
  saveImages?: CanvasSaveImagesMetadata;
  iteration?: CanvasIterationRunMetadata;
  subtitle?: CanvasSubtitleRunMetadata;
  imageEach?: CanvasImageEachRunMetadata;
};

export type CanvasRunStepAction = "execute" | "reuse" | "bypass" | "disabled" | "blocked";

export type CanvasRunPlanStep = {
  nodeId: string;
  action: CanvasRunStepAction;
  message?: string;
  sourceRunId?: string;
  sourceNodeRunId?: string;
};

export type CanvasRunConfirmation = {
  confirmedAt: string;
  nodeIds: string[];
  capabilities: Array<"text_model" | "image_model" | "video_model" | "external_write">;
};

export type CanvasRun = {
  imageRequest?: import("./image-request").CanvasImageRequest;
  imageRetryAt?: string;
  imageRetryBaseline?: Record<string, string>;
  id: string;
  workflowId: string;
  workflowRevision: number;
  ownerUserId: string;
  ownerDisplayName: string;
  status: CanvasRunStatus;
  graphSnapshot: CanvasGraph;
  runMode?: CanvasRunMode;
  steps?: CanvasRunPlanStep[];
  targetNodeIds?: string[];
  retryNodeIds?: string[];
  iterationContext?: { parentRunId: string; regionNodeId: string; itemId: string; index: number };
  iterationWaiting?: boolean;
  iterationInputs?: Record<string, CanvasArtifact>;
  iterationAdmissionPending?: boolean;
  iterationRepairing?: boolean;
  iterationRefreshRegionIds?: string[];
  batchContext?: {
    schemaVersion?: 1;
    scheduleId: string;
    batchId: string;
    contentTaskId: string;
    imageTaskId?: string;
    phase: "image" | "finalize";
  } | {
    schemaVersion: 2;
    scheduleId: string;
    mainTaskId: string;
    childTaskId?: string;
    phase: "shared" | "child" | "aggregate";
  };
  confirmation: CanvasRunConfirmation;
  cancelRequestedAt?: string;
  error?: string;
  waitReason?: string;
  createdAt: string;
  updatedAt: string;
  startedAt?: string;
  completedAt?: string;
};

export type CanvasNodeRun = {
  imageRequest?: import("./image-request").CanvasImageRequest;
  imageRequestHistory?: import("./image-request").CanvasImageRequest[];
  id: string;
  runId: string;
  nodeId: string;
  nodeType: CanvasNodeType;
  attempt: number;
  status: CanvasNodeRunStatus;
  inputs: Record<string, CanvasArtifact[]>;
  outputs: Record<string, CanvasArtifact>;
  internalMetadata?: CanvasNodeRunInternalMetadata;
  providerTaskId?: string;
  providerTaskRoute?: "primary" | "backup";
  providerStatus?: string;
  inputFingerprint?: string;
  reusedFrom?: {
    runId: string;
    nodeRunId: string;
    workflowRevision: number;
  };
  error?: string;
  waitReason?: string;
  createdAt: string;
  updatedAt: string;
  startedAt?: string;
  completedAt?: string;
};

export type CanvasRunQueueItem = {
  id: string;
  runId: string;
  status: "queued" | "running" | "waiting" | "completed" | "failed" | "cancelled";
  priority: number;
  attempts: number;
  maxAttempts: number;
  runAfter: string;
  lockedBy?: string;
  lockedUntil?: string;
  error?: string;
  createdAt: string;
  updatedAt: string;
  startedAt?: string;
  completedAt?: string;
};

export type CanvasPortDefinition = {
  id: string;
  label: string;
  kind: CanvasPortKind;
  required?: boolean;
  multiple?: boolean;
};

export type CanvasConfigFieldDefinition = {
  key: string;
  label: string;
  kind: "text" | "textarea" | "number" | "boolean" | "select" | "url-list" | "content-pool-picker" | "library-image-picker" | "library-scope-picker" | "copy-library-picker";
  placeholder?: string;
  min?: number;
  max?: number;
  options?: Array<{ value: string; label: string }>;
};

export type CanvasNodeCapability = "text_model" | "image_model" | "video_model" | "external_write";

export type CanvasNodeDefinition = {
  type: CanvasNodeType;
  version: 1 | 2;
  label: string;
  description: string;
  category: "input" | "model" | "utility" | "compose" | "publish";
  icon: string;
  color: string;
  inputs: CanvasPortDefinition[];
  outputs: CanvasPortDefinition[];
  fields: CanvasConfigFieldDefinition[];
  defaultConfig: CanvasNodeConfig;
  capability?: CanvasNodeCapability;
  bypass?: { inputPort: string; outputPort: string };
  passiveSink?: boolean;
};

export type CanvasGraphValidation = {
  valid: boolean;
  errors: string[];
  order: string[];
};

export type CanvasRunPlan = {
  order: string[];
  includedNodeIds: string[];
  confirmationNodeIds: string[];
  capabilities: CanvasNodeCapability[];
  steps: CanvasRunPlanStep[];
  blockers: Array<{
    nodeId: string;
    message: string;
    code?: "competitor_workbook_snapshot_required";
  }>;
  confirmationDetails?: Array<{
    nodeId: string;
    label: string;
    model?: string;
    resolution?: string;
    durationSeconds?: number;
    credit?: number;
    status?: "ready" | "needs_config" | "blocked";
    message?: string;
  }>;
  preflightBlocked?: boolean;
};

export type CanvasRunWithNodes = {
  run: CanvasRun;
  nodeRuns: CanvasNodeRun[];
};

export type CanvasLatestNodeAttempt = {
  runId: string;
  workflowRevision: number;
  runCreatedAt: string;
  nodeVersion: 1 | 2;
  nodeConfig: CanvasNodeConfig;
  nodeRun: CanvasNodeRun;
};

export type CanvasLatestSuccessfulNodeRun = CanvasLatestNodeAttempt;

export type CanvasScheduleStatus = "draft" | "ready" | "queued" | "running" | "paused" | "completed" | "partial" | "failed" | "cancelled";
export type CanvasScheduleTaskStatus = "pending" | "queued" | "running" | "completed" | "partial" | "failed" | "cancelled";
export type CanvasScheduleLeafStatus = Exclude<CanvasScheduleTaskStatus, "partial">;
export type CanvasScheduleResultSummary = { produced: number; failed: number };

export type CanvasScheduleAssetFilter = {
  sort?: LibraryAssetSort;
  randomSeed?: string;
  color?: string;
  mode: "manual" | "random";
  assetIds: string[];
  search: string;
  collectionId?: string;
  includeDescendants?: boolean;
  smartFolderId?: string;
  tags: string[];
};

export type CanvasScheduleAssetSnapshot = CanvasMediaReference & {
  id: string;
};

export type CanvasScheduleCopyFilter = {
  mode: "manual" | "tags";
  entryIds: string[];
  search: string;
  tags: string[];
};

export type CanvasScheduleCopySnapshot = {
  id: string;
  title: string;
  body: string;
  tags: string[];
  updatedAt: string;
};

export type CanvasScheduleContentPoolFilter = Omit<ContentPoolSelectionFilter, "projectId"> & {
  mode: "manual" | "match";
  itemIds: string[];
  projectId?: string;
  platforms: Platform[];
  statuses: SourceUsageStatus[];
  mediaTypes: SourceMediaType[];
  contentTags: ContentTag[];
};

export type CanvasScheduleContentPoolSnapshot = {
  id: string;
  projectId: string;
  projectName: string;
  platform: Platform;
  title: string;
  body: string;
  sourceUrl: string;
  imageUrls: string[];
  videoUrls: string[];
  snapshotAt: string;
};

export type CanvasScheduleParameterType = "image" | "image-group" | "directory-group" | "video" | "source-video" | "content-pool" | "text" | "copy" | "number" | "boolean" | "enum";
export type CanvasScheduleParameterScope = "main" | "child";
export type CanvasScheduleExpansionMode = "cartesian" | "zip";
export type CanvasScheduleAggregationPolicy = "at-least-one" | "all";

export type CanvasScheduleParameterValue =
  | string
  | number
  | boolean
  | CanvasScheduleAssetSnapshot
  | CanvasScheduleAssetSnapshot[]
  | CanvasScheduleCopySnapshot
  | CanvasScheduleContentPoolSnapshot
  | CanvasVideoSnapshot
  | CanvasSourceVideoSnapshot
  | CanvasDirectoryGroup;

export type CanvasScheduleParameterSource =
  | { mode: "fixed" | "manual-list"; values: CanvasScheduleParameterValue[]; listSeparator?: "line" | "delimiter" }
  | { mode: "library-filter"; filter: CanvasScheduleAssetFilter }
  | { mode: "copy-filter"; filter: CanvasScheduleCopyFilter }
  | { mode: "content-pool-filter"; filter: CanvasScheduleContentPoolFilter }
  | { mode: "video-loader-queue"; nodeId: string }
  | { mode: "source-video-links"; links: string[]; projectName: string }
  | {
      mode: "competitor-workbook";
      filePath?: string;
      worksheet: string;
      rowStart?: number;
      rowEnd?: number;
      snapshot?: CompetitorWorkbookSnapshot;
      field: "title" | "body" | "card";
    };


export type CanvasScheduleParameterBinding = {
  nodeId: string;
  /** Inner node within the image-iteration region identified by nodeId. */
  innerNodeId?: string;
  fieldKey: string;
};

export type CanvasScheduleSampleCount =
  | { mode: "exact"; value: number }
  | { mode: "range"; min: number; max: number };

export type CanvasScheduleParameter = {
  id: string;
  enabled?: boolean;
  excludedImageKeys?: string[];
  name: string;
  scope: CanvasScheduleParameterScope;
  valueType: CanvasScheduleParameterType;
  source: CanvasScheduleParameterSource;
  expansion: "fixed" | "each" | "random";
  sampleCount?: CanvasScheduleSampleCount;
  /** Compatibility reader for V2 definitions saved before range sampling. */
  randomCount?: number;
  binding: CanvasScheduleParameterBinding;
};

export type CanvasScheduleV2Definition = {
  parameters: CanvasScheduleParameter[];
  inputControls?: CanvasScheduleInputControl[];
  allowTextOnlyNodeKeys?: string[];
  expansion: Record<CanvasScheduleParameterScope, CanvasScheduleExpansionMode>;
  sharedOutputs?: CanvasScheduleV2SharedOutput[];
  childResult: {
    nodeId: string;
    outputPort: string;
    artifactKind: "text" | "images" | "videos";
  };
  mainTargetNodeId?: string;
  aggregationPolicy: CanvasScheduleAggregationPolicy;
};

/** Task-local controls. An edge control affects only that connection. */
export type CanvasScheduleInputControl = {
  nodeId: string;
  innerNodeId?: string;
  edgeId?: string;
  enabled?: boolean;
  excludedImageKeys?: string[];
};

export type CanvasScheduleAggregateArtifact = Extract<CanvasArtifact, { kind: "text" | "images" | "videos" }>;

export type CanvasScheduleV2SharedOutput = {
  nodeId: string;
  outputPort: string;
  artifactKind: CanvasScheduleAggregateArtifact["kind"];
};

export type CanvasScheduleV2SharedArtifact = CanvasScheduleV2SharedOutput & {
  artifact: CanvasScheduleAggregateArtifact;
};

export type CanvasScheduleV2ChildTask = {
  imageRequest?: import("./image-request").CanvasImageRequest;
  imageRepairable?: boolean;
  retryImageRepair?: { nodeId: string; attemptId?: string; confirmed: boolean };
  iterationSummary?: CanvasScheduleIterationSummary[];
  retryIterationNodeId?: string;
  iterationDeliveredRevisions?: Record<string, number>;
  id: string;
  parameterValues: Record<string, CanvasScheduleParameterValue>;
  status: CanvasScheduleLeafStatus;
  /** Set during schedule reconciliation when the persisted Canvas run has a safe retry target. */
  retryable?: boolean;
  resultSummary?: CanvasScheduleResultSummary;
  runId?: string;
  resultArtifacts: CanvasScheduleAggregateArtifact[];
  error?: string;
  retryPending?: boolean;
  createdAt: string;
  updatedAt: string;
  workbookCard?: CompetitorWorkbookCardSnapshot;
};

export type CanvasScheduleV2MainTask = {
  aggregateImageRequest?: import("./image-request").CanvasImageRequest;
  aggregateImageRetryAttemptId?: string;
  uncertainAggregateImageAttemptId?: string;
  aggregateRetryable?: boolean;
  aggregateRetryPending?: boolean;
  aggregateFailedNodeLabel?: string;
  sharedIterationSummary?: CanvasScheduleIterationSummary[];
  id: string;
  parameterValues: Record<string, CanvasScheduleParameterValue>;
  childTasks: CanvasScheduleV2ChildTask[];
  status: CanvasScheduleTaskStatus;
  sharedRunId?: string;
  sharedStatus?: CanvasScheduleTaskStatus;
  sharedArtifacts?: CanvasScheduleV2SharedArtifact[];
  sharedError?: string;
  mainRunId?: string;
  resultArtifacts: CanvasArtifact[];
  generatedPostId?: string;
  generatedPostUpdatedAt?: string;
  candidateFingerprint?: string;
  pendingCandidateSync?: boolean;
  error?: string;
  createdAt: string;
  updatedAt: string;
  workbookRow?: CompetitorWorkbookRowSnapshot;
};

export type CanvasScheduleIterationSummary = {
  nodeId: string;
  label: string;
  policy: "all" | "at-least-one";
  total: number;
  completed: number;
  failed: number;
  pending: number;
  failures: Array<{ index: number; error?: string }>;
};

export type CanvasScheduleIterationDetails = {
  runId: string;
  runStatus: CanvasRunStatus;
  regions: Array<CanvasScheduleIterationSummary & {
    items: Array<{ index: number; status: CanvasRunStatus; sourceUrl: string; error?: string; failedNodeLabel?: string }>;
  }>;
};

export type CanvasBatchBindingAdapter = "config-value" | "image-input" | "video-input" | "copy-input" | "source-video-input" | "content-pool-input" | "directory-group-input";

export type CanvasBatchBindableField = {
  key: string;
  label: string;
  parameterTypes: CanvasScheduleParameterType[];
  adapter: CanvasBatchBindingAdapter;
};

export type CanvasScheduleImageTask = {
  id: string;
  vehicle: CanvasScheduleAssetSnapshot;
  status: CanvasScheduleLeafStatus;
  runId?: string;
  imageUrls: string[];
  resultSummary?: CanvasScheduleResultSummary;
  retryable?: boolean;
  error?: string;
  createdAt: string;
  updatedAt: string;
};

export type CanvasScheduleContentTask = {
  id: string;
  scene: CanvasScheduleAssetSnapshot;
  vehicles: CanvasScheduleAssetSnapshot[];
  imageTasks: CanvasScheduleImageTask[];
  copy?: CanvasScheduleCopySnapshot;
  status: CanvasScheduleTaskStatus;
  finalRunId?: string;
  generatedPostId?: string;
  generatedPostUpdatedAt?: string;
  candidateImageUrls: string[];
  assemblyFingerprint?: string;
  pendingCandidateSync?: boolean;
  error?: string;
  createdAt: string;
  updatedAt: string;
};

export type CanvasScheduleBatch = {
  id: string;
  name: string;
  strategy: CanvasPromptStrategy;
  sceneFilter: CanvasScheduleAssetFilter;
  sceneCount: number;
  vehicleFilter: CanvasScheduleAssetFilter;
  vehicleCountMin: number;
  vehicleCountMax: number;
  copyFilter?: CanvasScheduleCopyFilter;
  status: CanvasScheduleStatus;
  contentTasks: CanvasScheduleContentTask[];
  error?: string;
  createdAt: string;
  updatedAt: string;
};

export type CanvasScheduleBindings = Record<CanvasRequiredSchedulerRole, string> & Partial<Record<"copy-input", string>>;

export type CanvasSchedule = {
  imageRepair?: { count: number; uncertainCount: number; token: string };
  id: string;
  ownerUserId: string;
  ownerDisplayName: string;
  createdByUserId?: string;
  createdByDisplayName?: string;
  executionOwnerUserId?: string;
  executionOwnerDisplayName?: string;
  name: string;
  revision: number;
  workflowId: string;
  workflowRevision: number;
  workflowSnapshot?: CanvasGraph;
  /** Unmodified preflight graph for task-local Canvas controls and historical display. */
  workflowSourceSnapshot?: CanvasGraph;
  status: CanvasScheduleStatus;
  batches: CanvasScheduleBatch[];
  schemaVersion?: 1 | 2;
  definition?: CanvasScheduleV2Definition;
  mainTasks?: CanvasScheduleV2MainTask[];
  totalMainTasks?: number;
  totalChildTasks?: number;
  bindings?: CanvasScheduleBindings;
  previewRevision?: string;
  totalContentTasks: number;
  totalImageTasks: number;
  error?: string;
  createdAt: string;
  updatedAt: string;
  launchedAt?: string;
  completedAt?: string;
  taskConcurrency?: number;
};

export type CanvasScheduleFavorite = {
  alias: string;
  note: string;
  createdAt: string;
  updatedAt: string;
};

export type CanvasScheduleSummary = Pick<CanvasSchedule,
  "id" | "name" | "workflowId" | "schemaVersion" | "status" | "updatedAt" |
  "totalMainTasks" | "totalChildTasks" | "totalContentTasks" | "totalImageTasks"
> & {
  workflowName?: string;
  workflowAvailable: boolean;
  favorite: CanvasScheduleFavorite | null;
};

export type CanvasScheduleListQuery = {
  q?: string;
  workflowId?: string;
  favorite?: boolean;
  scheduleId?: string;
  limit: number;
  offset: number;
};

export type CanvasScheduleListResult = {
  schedules: CanvasScheduleSummary[];
  total: number;
  limit: number;
  offset: number;
};
