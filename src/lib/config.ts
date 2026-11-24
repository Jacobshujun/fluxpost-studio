import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { legacyRouteRequestFormat, normalizeToApisRequestFormat } from "./image-model-options";
import { normalizeFeishuTableId } from "./feishu-table-id";
import { normalizeGeminiModel } from "./gemini-contract";
import type { ConfigStatus } from "./types";
import { getDatabaseRuntimeStatus } from "./database";
import { canvasRunConcurrencySetting, concurrencyConfig, imageConcurrencySetting } from "./concurrency";
import type { AdvancedConfigPatch, AdvancedConfigPatchValue, AdvancedConfigSnapshot } from "./types";
import { normalizeTextReasoningEffort, textReasoningEffortValues } from "./text-reasoning";
import { isObjectStorageConfigured, selectObjectStorageConfig } from "./object-storage-config";
import {
  IMAGE_PROVIDER_PROFILES,
  normalizeImageProviderProfile,
  resolveImageProviderProfile,
  type ImageProviderRoute,
  type ImageProviderRouteConfig,
} from "./image-providers/contracts";

export const defaultViralImageImitationPrompt =
  "参考图2的场景风格和美学，构图和角度可以变，同时使用图2的汽车漆面质感，为图1的车生成一张汽车美图，保持图1的汽车细节不要变，车牌黑底无字。";

type ConfigDefinition = {
  key: string;
  label: string;
  description: string;
  kind: "text" | "secret" | "number" | "boolean" | "select" | "textarea";
  category: string;
  required?: boolean;
  options?: string[];
  optionLabels?: Record<string, string>;
  read: () => string | undefined;
  configured?: () => boolean;
};

type ConfigDefinitionGroup = {
  id: string;
  title: string;
  description: string;
  fields: ConfigDefinition[];
};

const configuredEnvironmentFile = process.env.FLUXPOST_CONFIG_FILE?.trim();
const advancedEnvironmentFilePath = configuredEnvironmentFile
  ? path.resolve(configuredEnvironmentFile)
  : path.join(process.cwd(), ".env.local");

if (configuredEnvironmentFile) loadEnvironmentOverrides(advancedEnvironmentFilePath);

type AppConfigGlobalState = typeof globalThis & {
  __fluxpostAppConfig?: ReturnType<typeof readAppConfig>;
};

// Next.js can bundle this module separately for API routes and startup workers.
// Keep one object per process so every bundle, including retained references,
// observes configuration saves.
export const appConfig = ((globalThis as AppConfigGlobalState).__fluxpostAppConfig ??= readAppConfig());

function readAppConfig() {
  const imageProxy = readImageProxyConfig(process.env);
  return {
  ...readGeminiConfig(process.env),
  tikhubBaseUrl: process.env.TIKHUB_BASE_URL || "https://api.tikhub.io",
  tikhubApiKey: process.env.TIKHUB_API_KEY || "",
  openaiBaseUrl: normalizeBaseUrl(process.env.OPENAI_BASE_URL || "https://api.openai.com/v1"),
  openaiTextBaseUrl: normalizeBaseUrl(process.env.OPENAI_TEXT_BASE_URL || process.env.OPENAI_BASE_URL || "https://api.openai.com/v1"),
  openaiImageBaseUrl: normalizeBaseUrl(process.env.OPENAI_IMAGE_BASE_URL || process.env.OPENAI_BASE_URL || "https://api.openai.com/v1"),
  openaiImageBackupBaseUrl: normalizeOptionalBaseUrl(process.env.OPENAI_IMAGE_BACKUP_BASE_URL || ""),
  openaiApiKey: process.env.OPENAI_API_KEY || "",
  openaiImageApiKey: process.env.OPENAI_IMAGE_API_KEY || process.env.OPENAI_API_KEY || "",
  openaiImageBackupApiKey: process.env.OPENAI_IMAGE_BACKUP_API_KEY || "",
  openaiTextEndpoint: process.env.OPENAI_TEXT_ENDPOINT || "responses",
  magpieGatewayKey: process.env.MAGPIE_GATEWAY_KEY?.trim() || "",
  magpieWebSearchUrl: validateGeminiUrl(process.env.MAGPIE_WEB_SEARCH_URL?.trim() || "http://10.182.144.39:3425/mcp/magpie/web-search", "MAGPIE_WEB_SEARCH_URL"),
  openaiTextModel: process.env.OPENAI_TEXT_MODEL || "gpt-5.5",
  openaiTextReasoningEffort: normalizeTextReasoningEffort(process.env.OPENAI_TEXT_REASONING_EFFORT),
  openaiLibraryTaggingModel: process.env.OPENAI_LIBRARY_TAGGING_MODEL || process.env.OPENAI_TEXT_MODEL || "gpt-5.5",
  openaiImageEndpoint: normalizeImageEndpoint(process.env.OPENAI_IMAGE_ENDPOINT || "images"),
  openaiImageApiDialect: normalizeImageApiDialect(process.env.OPENAI_IMAGE_API_DIALECT || "auto"),
  openaiImageApiProfile: parseOptionalImageProviderProfile("OPENAI_IMAGE_API_PROFILE", process.env.OPENAI_IMAGE_API_PROFILE),
  openaiImageBackupApiProfile: parseOptionalImageProviderProfile("OPENAI_IMAGE_BACKUP_API_PROFILE", process.env.OPENAI_IMAGE_BACKUP_API_PROFILE),
  openaiImageToApisFormat: normalizeToApisRequestFormat(process.env.OPENAI_IMAGE_TOAPIS_FORMAT),
  openaiImageBackupToApisFormat: normalizeToApisRequestFormat(process.env.OPENAI_IMAGE_BACKUP_TOAPIS_FORMAT),
  openaiImageModel: process.env.OPENAI_IMAGE_MODEL || "gpt-image-2",
  openaiImageBackupModel: process.env.OPENAI_IMAGE_BACKUP_MODEL || process.env.OPENAI_IMAGE_MODEL || "gpt-image-2",
  imageOssReferenceDirectEnabled: booleanOrDefault(process.env.IMAGE_OSS_REFERENCE_DIRECT_ENABLED, false),
  ...imageProxy,
  openaiImageRequestTimeoutMs: numberOrDefault(process.env.OPENAI_IMAGE_REQUEST_TIMEOUT_MS, 180_000),
  viralImageImitationPrompt: stringOrDefault(process.env.VIRAL_IMAGE_IMITATION_PROMPT, defaultViralImageImitationPrompt),
  comfyUiKleinEnabled: booleanOrDefault(process.env.COMFYUI_KLEIN_ENABLED, false),
  comfyUiBaseUrl: normalizeBaseUrl(process.env.COMFYUI_BASE_URL || "http://127.0.0.1:8188"),
  comfyUiKleinWorkflowJson: process.env.COMFYUI_KLEIN_WORKFLOW_API_JSON || process.env.COMFYUI_KLEIN_WORKFLOW_JSON || "",
  comfyUiKleinWorkflowPath: process.env.COMFYUI_KLEIN_WORKFLOW_PATH || "",
  comfyUiKleinClientId: process.env.COMFYUI_KLEIN_CLIENT_ID || "fluxpost-studio",
  comfyUiKleinPromptNodeId: process.env.COMFYUI_KLEIN_PROMPT_NODE_ID || "39",
  comfyUiKleinImageNodeId: process.env.COMFYUI_KLEIN_IMAGE_NODE_ID || "44",
  comfyUiKleinStyleImageNodeId: process.env.COMFYUI_KLEIN_STYLE_IMAGE_NODE_ID || "",
  comfyUiKleinKSamplerNodeId: process.env.COMFYUI_KLEIN_KSAMPLER_NODE_ID || "28",
  comfyUiKleinSaveNodeId: process.env.COMFYUI_KLEIN_SAVE_NODE_ID || "43",
  comfyUiKleinUploadSubfolder: process.env.COMFYUI_KLEIN_UPLOAD_SUBFOLDER || "fluxpost",
  comfyUiKleinTimeoutMs: numberOrDefault(process.env.COMFYUI_KLEIN_TIMEOUT_MS, 240_000),
  comfyUiKleinPollIntervalMs: numberOrDefault(process.env.COMFYUI_KLEIN_POLL_INTERVAL_MS, 1_000),
  comfyUiKleinRandomizeSeed: booleanOrDefault(process.env.COMFYUI_KLEIN_RANDOMIZE_SEED, true),
  comfyUiKleinSeed: optionalNumber(process.env.COMFYUI_KLEIN_SEED),
  comfyUiKleinSteps: optionalNumber(process.env.COMFYUI_KLEIN_KSAMPLER_STEPS),
  comfyUiKleinCfg: optionalNumber(process.env.COMFYUI_KLEIN_KSAMPLER_CFG),
  comfyUiKleinSamplerName: process.env.COMFYUI_KLEIN_KSAMPLER_SAMPLER_NAME || "",
  comfyUiKleinScheduler: process.env.COMFYUI_KLEIN_KSAMPLER_SCHEDULER || "",
  comfyUiKleinDenoise: optionalNumber(process.env.COMFYUI_KLEIN_KSAMPLER_DENOISE),
  comfyUiKleinFailurePolicy: normalizeKleinFailurePolicy(process.env.COMFYUI_KLEIN_FAILURE_POLICY || "fallback_source"),
  feishuAppId: process.env.FEISHU_APP_ID || "",
  feishuAppSecret: process.env.FEISHU_APP_SECRET || "",
  feishuBrand: normalizeFeishuBrand(process.env.FEISHU_BRAND || "feishu"),
  feishuCliBin: process.env.FEISHU_CLI_BIN || "",
  feishuCliArgs: process.env.FEISHU_CLI_BITABLE_ARGS || "",
  feishuBitableAppToken: process.env.FEISHU_BITABLE_APP_TOKEN || "",
  feishuBitableTableId: normalizeFeishuTableId(process.env.FEISHU_BITABLE_TABLE_ID || ""),
  feishuBitableFieldMap: process.env.FEISHU_BITABLE_FIELD_MAP || "",
  feishuContentImportBaseToken: process.env.FEISHU_CONTENT_IMPORT_BASE_TOKEN || process.env.FEISHU_BITABLE_APP_TOKEN || "",
  feishuContentImportTableId: normalizeFeishuTableId(
    process.env.FEISHU_CONTENT_IMPORT_TABLE_ID || process.env.FEISHU_BITABLE_TABLE_ID || "",
  ),
  feishuContentImportFieldMap: process.env.FEISHU_CONTENT_IMPORT_FIELD_MAP || "",
  feishuDistributionCheckBaseToken: process.env.FEISHU_DISTRIBUTION_CHECK_BASE_TOKEN || "JbpPbSIMqaD75wsZ9fAcBy9mnEe",
  feishuDistributionCheckTableId: process.env.FEISHU_DISTRIBUTION_CHECK_TABLE_ID || "tblA0EfoAF9J4ffi",
  feishuDistributionCheckViewId: process.env.FEISHU_DISTRIBUTION_CHECK_VIEW_ID || "vewE44G31p",
  feishuDistributionCheckFieldMap: process.env.FEISHU_DISTRIBUTION_CHECK_FIELD_MAP || "",
  feishuNotifyChatId: process.env.FEISHU_NOTIFY_CHAT_ID || "",
  feishuNotifyUserId: process.env.FEISHU_NOTIFY_USER_ID || "",
  larkTaskChatIds: parseCsv(process.env.LARK_TASK_CHAT_IDS || process.env.FEISHU_TASK_CHAT_IDS || ""),
  larkTaskUserMap: parseKeyValueMap(process.env.LARK_TASK_USER_MAP || process.env.FEISHU_TASK_USER_MAP || ""),
  larkTaskDefaultPlatforms: parseCsv(process.env.LARK_TASK_DEFAULT_PLATFORMS || "douyin,xiaohongshu"),
  larkTaskDefaultCount: numberOrDefault(process.env.LARK_TASK_DEFAULT_COUNT, 3),
  larkTaskConfirmAbove: numberOrDefault(process.env.LARK_TASK_CONFIRM_ABOVE, 20),
  larkTaskApiToken: process.env.LARK_TASK_API_TOKEN || process.env.FEISHU_TASK_API_TOKEN || "",
  arkBaseUrl: normalizeBaseUrl(process.env.ARK_BASE_URL || "https://ark.cn-beijing.volces.com/api/v3"),
  arkApiKey: process.env.ARK_API_KEY || process.env.VOLCENGINE_ASR_APP_KEY || process.env.VOLCENGINE_ASR_API_KEY || "",
  arkSeedanceModel: process.env.ARK_SEEDANCE_MODEL || "doubao-seedance-2-5-260628",
  arkSeedanceRequestTimeoutMs: numberOrDefault(process.env.ARK_SEEDANCE_REQUEST_TIMEOUT_MS, 30_000),
  seedancePromptSkillPath: process.env.SEEDANCE_PROMPT_SKILL_PATH?.trim() || "",
  arkVideoTranscriptionModel: process.env.ARK_VIDEO_TRANSCRIPTION_MODEL || "doubao-seed-2-0-lite-260428",
  arkVideoTranscriptionPrompt: process.env.ARK_VIDEO_TRANSCRIPTION_PROMPT || "请识别音频中的内容，以文字形式返回识别结果。",
  canvasSubtitlePythonBin: process.env.CANVAS_SUBTITLE_PYTHON_BIN?.trim() || "python",
  canvasSubtitleWhisperModel: process.env.CANVAS_SUBTITLE_WHISPER_MODEL?.trim() || "Systran/faster-whisper-small",
  canvasSubtitleWhisperDevice: process.env.CANVAS_SUBTITLE_WHISPER_DEVICE?.trim() || "cpu",
  canvasSubtitleWhisperComputeType: process.env.CANVAS_SUBTITLE_WHISPER_COMPUTE_TYPE?.trim() || "int8",
  canvasSubtitleWhisperTimeoutMs: numberOrDefault(process.env.CANVAS_SUBTITLE_WHISPER_TIMEOUT_MS, 1_800_000),
  arkVideoTranscriptionAudioExtractTimeoutMs: numberOrDefault(process.env.ARK_VIDEO_TRANSCRIPTION_AUDIO_EXTRACT_TIMEOUT_MS, 120_000),
  arkVideoTranscriptionUploadTimeoutMs: numberOrDefault(process.env.ARK_VIDEO_TRANSCRIPTION_UPLOAD_TIMEOUT_MS, 300_000),
  arkVideoTranscriptionTimeoutMs: numberOrDefault(process.env.ARK_VIDEO_TRANSCRIPTION_TIMEOUT_MS || process.env.VOLCENGINE_ASR_TIMEOUT_MS, 120_000),
  arkVideoTranscriptionMaxAudioBytes: numberOrDefault(
    process.env.ARK_VIDEO_TRANSCRIPTION_MAX_AUDIO_BYTES || process.env.VOLCENGINE_ASR_MAX_AUDIO_BYTES,
    120 * 1024 * 1024,
  ),
  tosEnabled: booleanOrDefault(process.env.TOS_ENABLED, false),
  runtimeStorageProvider: process.env.RUNTIME_STORAGE_PROVIDER || "tos",
  ossEnabled: booleanOrDefault(process.env.OSS_ENABLED, false),
  ossAccessKeyId: process.env.OSS_ACCESS_KEY_ID || "",
  ossAccessKeySecret: process.env.OSS_ACCESS_KEY_SECRET || "",
  ossBucket: process.env.OSS_BUCKET || "",
  ossEndpoint: process.env.OSS_ENDPOINT || "",
  ossRegion: process.env.OSS_REGION || "oss-cn-guangzhou",
  ossPublicBaseUrl: process.env.OSS_PUBLIC_BASE_URL || "",
  ossObjectPrefix: process.env.OSS_OBJECT_PREFIX || "fluxpost/flux-lightmoment",
  tosAccessKeyId: process.env.TOS_ACCESS_KEY_ID || "",
  tosAccessKeySecret: process.env.TOS_ACCESS_KEY_SECRET || "",
  tosBucket: process.env.TOS_BUCKET || "",
  tosEndpoint: process.env.TOS_ENDPOINT || "",
  tosRegion: process.env.TOS_REGION || "cn-guangzhou",
  tosPublicBaseUrl: process.env.TOS_PUBLIC_BASE_URL || "",
  tosObjectPrefix: process.env.TOS_OBJECT_PREFIX || "fluxpost/flux-lightmoment",
  dongchediCookieEncryptionKey: process.env.DONGCHEDI_COOKIE_ENCRYPTION_KEY || "",
  };
}

export function reloadAppConfig() {
  Object.assign(appConfig, readAppConfig());
  return appConfig;
}

export function getConfigStatus(): ConfigStatus {
  const database = getDatabaseRuntimeStatus();
  const comfyUiKleinWorkflowConfigured = Boolean(appConfig.comfyUiKleinWorkflowJson.trim() || appConfig.comfyUiKleinWorkflowPath);
  return {
    tikhubConfigured: Boolean(appConfig.tikhubApiKey),
    openaiConfigured: Boolean(appConfig.openaiApiKey),
    openaiImageConfigured: Boolean(appConfig.openaiImageApiKey || (appConfig.openaiImageBackupBaseUrl && appConfig.openaiImageBackupApiKey)),
    openaiImageBackupConfigured: Boolean(appConfig.openaiImageBackupBaseUrl && appConfig.openaiImageBackupApiKey),
    feishuConfigured: Boolean(
      appConfig.feishuCliBin &&
        appConfig.feishuAppId &&
        appConfig.feishuAppSecret &&
        appConfig.feishuBitableAppToken &&
        appConfig.feishuBitableTableId,
    ),
    feishuContentImportConfigured: Boolean(
      appConfig.feishuCliBin &&
        appConfig.feishuAppId &&
        appConfig.feishuAppSecret &&
        appConfig.feishuContentImportBaseToken &&
        appConfig.feishuContentImportTableId,
    ),
    feishuDistributionCheckConfigured: Boolean(
      appConfig.feishuCliBin &&
        appConfig.feishuAppId &&
        appConfig.feishuAppSecret &&
        appConfig.feishuDistributionCheckBaseToken &&
        appConfig.feishuDistributionCheckTableId,
    ),
    databaseBackend: database.backend,
    postgresConfigured: database.postgresConfigured,
    textModel: appConfig.openaiTextModel,
    libraryTaggingModel: appConfig.openaiLibraryTaggingModel,
    openaiTextEndpoint: appConfig.openaiTextEndpoint,
    webSearchAvailable: Boolean(appConfig.magpieGatewayKey),
    imageModel: appConfig.openaiImageModel,
    imageProvider: appConfig.openaiImageEndpoint,
    openaiImageApiDialect: appConfig.openaiImageApiDialect,
    openaiImagePrimaryProfile: openaiImageRouteConfig("primary").profile,
    openaiImageBackupProfile: openaiImageRouteConfig("backup").profile,
    openaiImageBackupModel: appConfig.openaiImageBackupModel,
    openaiImageProxyConfigured: Boolean(appConfig.openaiImageProxyUrl),
    openaiImageRequestTimeoutMs: appConfig.openaiImageRequestTimeoutMs,
    openaiBaseUrl: appConfig.openaiBaseUrl,
    openaiTextBaseUrl: appConfig.openaiTextBaseUrl,
    openaiImageBaseUrl: appConfig.openaiImageBaseUrl,
    openaiImageBackupBaseUrl: appConfig.openaiImageBackupBaseUrl || undefined,
    comfyUiKleinEnabled: appConfig.comfyUiKleinEnabled,
    comfyUiKleinConfigured: Boolean(appConfig.comfyUiKleinEnabled && comfyUiKleinWorkflowConfigured),
    comfyUiKleinWorkflowConfigured,
    comfyUiKleinWorkflowJsonConfigured: Boolean(appConfig.comfyUiKleinWorkflowJson.trim()),
    comfyUiBaseUrl: appConfig.comfyUiBaseUrl,
    tikhubBaseUrl: appConfig.tikhubBaseUrl,
    feishuCliBin: appConfig.feishuCliBin || undefined,
    feishuNotifyConfigured: Boolean(appConfig.feishuNotifyChatId || appConfig.feishuNotifyUserId),
    volcengineAsrConfigured: Boolean(appConfig.arkApiKey),
    tosConfigured: isObjectStorageConfigured(appConfig),
    tosEnabled: selectObjectStorageConfig(appConfig).enabled,
  };
}

export function getAdvancedConfigSnapshot(): AdvancedConfigSnapshot {
  const groups = advancedConfigGroups.map((group) => ({
    ...group,
    fields: group.fields.map((field) => ({
      key: field.key,
      label: field.label,
      description: field.description,
      kind: field.kind,
      category: field.category,
      required: field.required,
      options: field.options,
      optionLabels: field.optionLabels,
      configured: field.configured ? field.configured() : Boolean(process.env[field.key]),
      value: field.kind === "secret" ? undefined : field.read() ?? "",
    })),
  }));
  return {
    groups,
    updatedAt: new Date().toISOString(),
  };
}

export function saveAdvancedConfigPatch(patch: AdvancedConfigPatch) {
  const values = normalizeAdvancedConfigPatch(patch);
  writeEnvironmentFile(values);
  for (const [key, value] of Object.entries(values)) {
    if (value === "") {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
  reloadAppConfig();
  return getAdvancedConfigSnapshot();
}

export function openaiUrl(path: string) {
  const cleanPath = path.startsWith("/") ? path.slice(1) : path;
  return `${appConfig.openaiBaseUrl}/${cleanPath}`;
}

export function openaiTextUrl(path: string) {
  const cleanPath = path.startsWith("/") ? path.slice(1) : path;
  return `${appConfig.openaiTextBaseUrl}/${cleanPath}`;
}

export type OpenaiImageApiRoute = ImageProviderRoute;
export type OpenaiImageApiDialect = "openai" | "toapis";

export function openaiImageUrl(path: string, route: OpenaiImageApiRoute = "primary") {
  const cleanPath = path.startsWith("/") ? path.slice(1) : path;
  return `${openaiImageRouteConfig(route).baseUrl}/${cleanPath}`;
}

export function openaiImageApiKey(route: OpenaiImageApiRoute = "primary") {
  return openaiImageRouteConfig(route).apiKey;
}

export function openaiImageApiDialect(route: OpenaiImageApiRoute = "primary"): OpenaiImageApiDialect {
  return openaiImageRouteConfig(route).profile === "toapis_async" ? "toapis" : "openai";
}

export function isOpenaiImageRouteConfigured(route: OpenaiImageApiRoute) {
  if (route === "backup") return Boolean(appConfig.openaiImageBackupBaseUrl && appConfig.openaiImageBackupApiKey);
  return Boolean(appConfig.openaiImageBaseUrl && appConfig.openaiImageApiKey);
}

export function openaiImageRouteConfig(route: OpenaiImageApiRoute = "primary"): ImageProviderRouteConfig {
  const baseUrl = openaiImageBaseUrlForRoute(route);
  const explicitProfile = route === "backup" ? appConfig.openaiImageBackupApiProfile : appConfig.openaiImageApiProfile;
  return {
    route,
    baseUrl,
    apiKey: route === "backup" ? appConfig.openaiImageBackupApiKey : appConfig.openaiImageApiKey,
    model: route === "backup" ? appConfig.openaiImageBackupModel : appConfig.openaiImageModel,
    toApisRequestFormat: (route === "backup" ? appConfig.openaiImageBackupToApisFormat : appConfig.openaiImageToApisFormat)
      ?? legacyRouteRequestFormat(route === "backup" ? appConfig.openaiImageBackupModel : appConfig.openaiImageModel),
    profile: resolveImageProviderProfile({
      explicitProfile,
      legacyDialect: appConfig.openaiImageApiDialect,
      baseUrl,
    }),
  };
}

function normalizeBaseUrl(value: string) {
  return value.trim().replace(/\/+$/, "");
}

function normalizeOptionalBaseUrl(value: string) {
  const trimmed = value.trim();
  return trimmed ? normalizeBaseUrl(trimmed) : "";
}

function readGeminiConfig(environment: NodeJS.ProcessEnv) {
  const geminiBaseUrl = validateGeminiUrl(environment.GEMINI_BASE_URL?.trim() || "https://generativelanguage.googleapis.com/v1beta", "GEMINI_BASE_URL");
  const geminiProxyUrl = environment.GEMINI_PROXY_URL?.trim() || "http://127.0.0.1:10808";
  validateGeminiUrl(geminiProxyUrl, "GEMINI_PROXY_URL");
  const proxyValue = environment.GEMINI_PROXY_ENABLED?.trim().toLowerCase();
  if (proxyValue && proxyValue !== "true" && proxyValue !== "false") throw new Error("GEMINI_PROXY_ENABLED must be true or false.");
  const geminiRequestTimeoutMs = Number(environment.GEMINI_REQUEST_TIMEOUT_MS || 180_000);
  if (!Number.isSafeInteger(geminiRequestTimeoutMs) || geminiRequestTimeoutMs < 1 || geminiRequestTimeoutMs > 2_147_483_647) {
    throw new Error("GEMINI_REQUEST_TIMEOUT_MS must be a positive integer below 2147483648.");
  }
  return {
    geminiApiKey: environment.GEMINI_API_KEY?.trim() || "",
    geminiBaseUrl,
    geminiModel: normalizeGeminiModel(environment.GEMINI_MODEL || ""),
    geminiProxyEnabled: proxyValue === "true",
    geminiProxyUrl,
    geminiRequestTimeoutMs,
  };
}

function validateGeminiUrl(value: string, key: string) {
  let parsed: URL;
  try { parsed = new URL(value); } catch { throw new Error(`${key} must be an HTTP(S) URL.`); }
  if (!["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new Error(`${key} must be an HTTP(S) URL without credentials, query or fragment.`);
  }
  if (key === "GEMINI_PROXY_URL" && parsed.pathname !== "/") throw new Error("GEMINI_PROXY_URL must not contain a path.");
  return parsed.toString().replace(/\/+$/, "");
}

function readImageProxyConfig(environment: NodeJS.ProcessEnv) {
  const openaiImageProxyUrl = normalizeImageProxyUrl(environment.OPENAI_IMAGE_PROXY_URL ?? (process.platform === "win32" ? "http://127.0.0.1:10808" : ""));
  const openaiImageProxyEnabled = booleanOrDefault(environment.OPENAI_IMAGE_PROXY_ENABLED, Boolean(openaiImageProxyUrl));
  if (openaiImageProxyEnabled && !openaiImageProxyUrl) throw new Error("开启 Xray 代理前请填写图片代理地址。");
  return { openaiImageProxyUrl, openaiImageProxyEnabled };
}

function normalizeImageProxyUrl(value: string) {
  const trimmed = value.trim();
  if (!trimmed) return "";
  const parsed = new URL(trimmed);
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("OPENAI_IMAGE_PROXY_URL must use http:// or https://.");
  }
  if (parsed.username || parsed.password) {
    throw new Error("OPENAI_IMAGE_PROXY_URL must not contain credentials.");
  }
  return parsed.toString().replace(/\/$/, "");
}

function openaiImageBaseUrlForRoute(route: OpenaiImageApiRoute) {
  if (route === "backup" && appConfig.openaiImageBackupBaseUrl) return appConfig.openaiImageBackupBaseUrl;
  return appConfig.openaiImageBaseUrl;
}

function normalizeImageEndpoint(value: string) {
  const endpoint = value.trim().toLowerCase();
  if (endpoint === "responses" || endpoint === "images") return endpoint;
  return "images";
}

function normalizeImageApiDialect(value: string): OpenaiImageApiDialect | "auto" {
  const dialect = value.trim().toLowerCase();
  if (dialect === "openai" || dialect === "toapis") return dialect;
  return "auto";
}

function parseOptionalImageProviderProfile(key: string, value?: string) {
  if (!value?.trim()) return undefined;
  const profile = normalizeImageProviderProfile(value);
  if (!profile) throw new Error(`${key} must be one of: ${IMAGE_PROVIDER_PROFILES.join(", ")}.`);
  return profile;
}

function normalizeKleinFailurePolicy(value: string) {
  const policy = value.trim().toLowerCase();
  if (policy === "fail") return "fail";
  return "fallback_source";
}

function normalizeFeishuBrand(value: string): "feishu" | "lark" {
  return value.trim().toLowerCase() === "lark" ? "lark" : "feishu";
}

function numberOrDefault(value: string | undefined, fallback: number) {
  const candidate = Number(value);
  return Number.isFinite(candidate) && candidate > 0 ? candidate : fallback;
}

function optionalNumber(value: string | undefined) {
  if (value === undefined || value.trim() === "") return undefined;
  const candidate = Number(value);
  return Number.isFinite(candidate) ? candidate : undefined;
}

function booleanOrDefault(value: string | undefined, fallback: boolean) {
  if (value === undefined || value.trim() === "") return fallback;
  return /^(1|true|yes|on)$/i.test(value.trim());
}

function stringOrDefault(value: string | undefined, fallback: string) {
  const trimmed = value?.trim();
  return trimmed || fallback;
}

function parseCsv(value: string) {
  return value
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

function parseKeyValueMap(value: string) {
  const result: Record<string, string> = {};
  for (const entry of parseCsv(value)) {
    const separatorIndex = entry.indexOf("=");
    if (separatorIndex <= 0) continue;
    const key = entry.slice(0, separatorIndex).trim();
    const mappedValue = entry.slice(separatorIndex + 1).trim();
    if (key && mappedValue) result[key] = mappedValue;
  }
  return result;
}

const advancedConfigGroups: ConfigDefinitionGroup[] = [
  {
    id: "workspace",
    title: "工作区访问",
    description: "小团队白名单、管理员名单和首次管理员初始化密钥。",
    fields: [
      configField("WORKSPACE_AUTH_MODE", "登录模式", "默认 whitelist；accounts 用于账号表模式。", "select", "workspace", {
        options: ["whitelist", "accounts"],
        read: () => process.env.WORKSPACE_AUTH_MODE || "whitelist",
      }),
      configField("WORKSPACE_ALLOWED_USERS", "白名单用户", "逗号分隔；可写成 username:显示名。", "textarea", "workspace"),
      configField("WORKSPACE_ADMIN_USERS", "管理员用户", "逗号分隔，必须是白名单用户的子集。", "textarea", "workspace"),
      configField("WORKSPACE_ACCESS_PASSWORD", "首次管理员密钥", "只用于初始化首个管理员；日常登录使用账号密码。", "secret", "workspace", {
        configured: () => Boolean(process.env.WORKSPACE_ACCESS_PASSWORD),
      }),
    ],
  },
  {
    id: "runtime",
    title: "运行时与队列",
    description: "数据库和本地任务并发限制；留空时使用代码默认值。",
    fields: [
      configField("DATABASE_URL", "PostgreSQL DATABASE_URL", "配置后使用 PostgreSQL；留空则使用本地 SQLite。", "secret", "runtime", {
        configured: () => Boolean(process.env.DATABASE_URL),
      }),
      configField("DATABASE_POOL_MAX", "数据库连接池上限", "PostgreSQL 连接池最大连接数。", "number", "runtime"),
      configField("SIMPLE_RUN_MAX_ITEMS", "简单任务最大条数", "简单模式单次任务允许处理的最大内容数。", "number", "runtime"),
      configField("SIMPLE_RUN_WORKER_CONCURRENCY", "简单任务 worker 并发", "后台简单任务队列并发。", "number", "runtime"),
      configField(canvasRunConcurrencySetting.key, "无限画布任务并发", `手动运行和批量子任务共享。填写正整数，保存即生效。清空恢复默认 ${canvasRunConcurrencySetting.defaultValue}。`, "number", "runtime", {
        read: () => String(concurrencyConfig.canvasRun),
      }),
      configField(imageConcurrencySetting.key, "云端生图并发", `共享云端生图请求池可同时处理的数量。填写正整数，保存即生效。清空恢复默认 ${imageConcurrencySetting.defaultValue}。`, "number", "runtime", {
        read: () => String(concurrencyConfig.image),
      }),
      configField("WORKER_ORIGINAL_BATCH_CONCURRENCY", "批量原创 worker 并发", "批量原创选题的后台并发，默认 2，最高 8。", "number", "runtime"),
      configField("WORKER_LOCAL_VIDEO_CONCURRENCY", "本地视频编码并发", "Canvas 本地 FFmpeg 视频编码并发，默认 1，最高 4。", "number", "runtime"),
      configField("FFMPEG_VIDEO_ENCODER", "本地视频编码器", "libx264 使用 CPU；h264_nvenc 使用 NVIDIA 显卡编码，需要兼容驱动。留空使用 CPU，切换后新编码生效。", "select", "runtime", {
        options: ["libx264", "h264_nvenc"],
      }),
      configField("FEISHU_PUBLISH_WORKER_CONCURRENCY", "飞书发布队列并发", "飞书记录写入 worker 并发。", "number", "runtime"),
      configField("WORKER_FEISHU_ATTACHMENT_CONCURRENCY", "飞书附件上传并发", "附件上传独立并发上限。", "number", "runtime"),
    ],
  },
  {
    id: "tos",
    title: "对象存储 TOS / OSS",
    description: "新增运行时图片、视频和视频帧的对象存储；默认关闭。",
    fields: [
      configField("RUNTIME_STORAGE_PROVIDER", "存储服务", "切换前须完成复制、校验及历史引用迁移；生产切换另行确认。", "select", "tos", {
        options: ["tos", "oss"], read: () => appConfig.runtimeStorageProvider,
      }),
      configField("OSS_ENABLED", "启用 OSS", "仅当存储服务选择 oss 时生效。", "boolean", "tos", { read: () => String(appConfig.ossEnabled) }),
      configField("OSS_ACCESS_KEY_ID", "OSS Access Key", "不会回显的 OSS 凭据。", "secret", "tos", { configured: () => Boolean(appConfig.ossAccessKeyId) }),
      configField("OSS_ACCESS_KEY_SECRET", "OSS Secret Key", "不会回显的 OSS 凭据。", "secret", "tos", { configured: () => Boolean(appConfig.ossAccessKeySecret) }),
      configField("OSS_BUCKET", "OSS Bucket", "迁移目标 xpai-imc。", "text", "tos", { read: () => appConfig.ossBucket }),
      configField("OSS_ENDPOINT", "OSS Endpoint", "HTTPS SDK endpoint，不使用自定义域名。", "text", "tos", { read: () => appConfig.ossEndpoint }),
      configField("OSS_REGION", "OSS Region", "广州使用 oss-cn-guangzhou。", "text", "tos", { read: () => appConfig.ossRegion }),
      configField("OSS_PUBLIC_BASE_URL", "OSS 公共域名", "必须验证证书、真实对象读取和预览。", "text", "tos", { read: () => appConfig.ossPublicBaseUrl }),
      configField("OSS_OBJECT_PREFIX", "OSS 对象前缀", "必须与迁移清单中的源前缀一致。", "text", "tos", { read: () => appConfig.ossObjectPrefix }),
      configField("TOS_ENABLED", "启用 TOS", "true 时新增运行时媒体上传到 TOS。", "boolean", "tos", {
        read: () => String(appConfig.tosEnabled),
      }),
      configField("TOS_ACCESS_KEY_ID", "TOS Access Key", "对象存储访问凭据，页面不会回显。", "secret", "tos", {
        configured: () => Boolean(appConfig.tosAccessKeyId),
      }),
      configField("TOS_ACCESS_KEY_SECRET", "TOS Secret Key", "对象存储秘密凭据，页面不会回显。", "secret", "tos", {
        configured: () => Boolean(appConfig.tosAccessKeySecret),
      }),
      configField("TOS_BUCKET", "Bucket", "FluxPost 运行时媒体目标 Bucket。", "text", "tos", {
        read: () => appConfig.tosBucket,
      }),
      configField("TOS_ENDPOINT", "Endpoint", "TOS 区域 Endpoint，可省略 https://。", "text", "tos", {
        read: () => appConfig.tosEndpoint,
      }),
      configField("TOS_REGION", "Region", "TOS 区域，当前部署使用 cn-guangzhou。", "text", "tos", {
        read: () => appConfig.tosRegion,
      }),
      configField("TOS_PUBLIC_BASE_URL", "Bucket 公共域名", "公共读对象使用的 HTTPS Bucket 域名。", "text", "tos", {
        read: () => appConfig.tosPublicBaseUrl,
      }),
      configField("TOS_OBJECT_PREFIX", "对象前缀", "当前部署固定为 fluxpost/flux-lightmoment。", "text", "tos", {
        read: () => appConfig.tosObjectPrefix,
      }),
    ],
  },
  {
    id: "tikhub",
    title: "TikHub 采集",
    description: "关键词采集和来源链接导入使用的 TikHub API。",
    fields: [
      configField("TIKHUB_BASE_URL", "TikHub Base URL", "TikHub API 根地址。", "text", "tikhub", {
        read: () => appConfig.tikhubBaseUrl,
      }),
      configField("TIKHUB_API_KEY", "TikHub API Key", "采集接口密钥。", "secret", "tikhub", {
        required: true,
        configured: () => Boolean(appConfig.tikhubApiKey),
      }),
    ],
  },
  {
    id: "openai-text",
    title: "文本模型",
    description: "正文生成、标签和审核使用的 OpenAI 兼容文本接口。",
    fields: [
      configField("OPENAI_BASE_URL", "通用 Base URL", "文本和图片接口的通用回退地址。", "text", "openai-text", {
        read: () => process.env.OPENAI_BASE_URL || appConfig.openaiBaseUrl,
      }),
      configField("OPENAI_TEXT_BASE_URL", "文本 Base URL", "仅文本模型接口使用；留空回退 OPENAI_BASE_URL。", "text", "openai-text", {
        read: () => appConfig.openaiTextBaseUrl,
      }),
      configField("OPENAI_API_KEY", "OpenAI API Key", "文本接口密钥，也可作为图片接口回退密钥。", "secret", "openai-text", {
        required: true,
        configured: () => Boolean(appConfig.openaiApiKey),
      }),
      configField("OPENAI_TEXT_MODEL", "文本模型", "用于内容生成、标签和审核。", "text", "openai-text", {
        read: () => appConfig.openaiTextModel,
      }),
      configField("OPENAI_TEXT_REASONING_EFFORT", "思考强度", "越高通常越慢、消耗更多 token，且不保证效果更好。支持范围取决于模型和服务商；“服务商默认”不等于关闭思考。", "select", "openai-text", {
        options: [...textReasoningEffortValues],
        optionLabels: {
          default: "服务商默认（不指定）",
          none: "关闭思考",
          minimal: "最低",
          low: "低",
          medium: "中",
          high: "高",
          xhigh: "超高",
          max: "最高",
        },
        read: () => appConfig.openaiTextReasoningEffort,
      }),
      configField("OPENAI_LIBRARY_TAGGING_MODEL", "参考图库打标模型", "仅用于参考图库的后台视觉打标；留空时使用文本模型。", "text", "openai-text", {
        read: () => appConfig.openaiLibraryTaggingModel,
      }),
      configField("OPENAI_TEXT_ENDPOINT", "文本接口形态", "选择 Responses 或 Chat Completions；联网搜索单独配置。", "select", "openai-text", {
        options: ["responses", "chat"],
        read: () => appConfig.openaiTextEndpoint,
      }),
    ],
  },
  {
    id: "magpie-search",
    title: "联网搜索",
    description: "原创内容启用联网搜索时，使用 Magpie 检索资料后交给文本模型创作。",
    fields: [
      configField("MAGPIE_GATEWAY_KEY", "Magpie API Key", "联网搜索网关密钥，保存后对后续任务生效，页面不会回显。", "secret", "magpie-search", {
        configured: () => Boolean(appConfig.magpieGatewayKey),
      }),
      configField("MAGPIE_WEB_SEARCH_URL", "Magpie 搜索地址", "运行应用的电脑需要能够访问此服务地址。", "text", "magpie-search", {
        read: () => appConfig.magpieWebSearchUrl,
      }),
    ],
  },
  {
    id: "gemini",
    title: "Gemini",
    description: "画布 Gemini 文本与图片理解，使用独立的原生接口配置。",
    fields: [
      configField("GEMINI_API_KEY", "Gemini API Key", "Gemini 原生接口密钥，页面不会回显。", "secret", "gemini", { configured: () => Boolean(appConfig.geminiApiKey) }),
      configField("GEMINI_BASE_URL", "Gemini Base URL", "原生 API 根地址，包含版本路径。", "text", "gemini", { read: () => appConfig.geminiBaseUrl }),
      configField("GEMINI_MODEL", "Gemini 默认模型", "填写服务支持的模型 ID；节点可单独覆盖。", "text", "gemini", { read: () => appConfig.geminiModel }),
      configField("GEMINI_PROXY_ENABLED", "Gemini 使用代理", "仅影响 Gemini 模型请求，保存后对后续请求生效。", "boolean", "gemini", { read: () => String(appConfig.geminiProxyEnabled) }),
      configField("GEMINI_PROXY_URL", "Gemini 代理地址", "独立的 HTTP(S) 代理地址。", "text", "gemini", { read: () => appConfig.geminiProxyUrl }),
      configField("GEMINI_REQUEST_TIMEOUT_MS", "Gemini 请求超时毫秒", "包含图片准备、排队和模型响应的总超时。", "number", "gemini", { read: () => String(appConfig.geminiRequestTimeoutMs) }),
    ],
  },
  {
    id: "openai-image",
    title: "图片模型",
    description: "图片生成、参考图编辑和备用图片通道。",
    fields: [
      configField("OPENAI_IMAGE_BASE_URL", "图片 Base URL", "图片接口主通道；留空回退 OPENAI_BASE_URL。", "text", "openai-image", {
        read: () => appConfig.openaiImageBaseUrl,
      }),
      configField("OPENAI_IMAGE_API_KEY", "图片 API Key", "图片接口主通道密钥；留空回退 OPENAI_API_KEY。", "secret", "openai-image", {
        configured: () => Boolean(process.env.OPENAI_IMAGE_API_KEY),
      }),
      configField("OPENAI_IMAGE_API_PROFILE", "主通道协议档案", "明确选择请求与响应协议；留空时兼容旧协议配置。", "select", "openai-image", {
        options: [...IMAGE_PROVIDER_PROFILES],
        optionLabels: { tuzi_async: "兔子异步（tuzi_async）" },
        read: () => openaiImageRouteConfig("primary").profile,
      }),
      configField("OPENAI_IMAGE_BACKUP_BASE_URL", "备用图片 Base URL", "主通道失败时使用。", "text", "openai-image", {
        read: () => appConfig.openaiImageBackupBaseUrl,
      }),
      configField("OPENAI_IMAGE_BACKUP_API_KEY", "备用图片 API Key", "备用图片通道密钥。", "secret", "openai-image", {
        configured: () => Boolean(appConfig.openaiImageBackupApiKey),
      }),
      configField("OPENAI_IMAGE_BACKUP_API_PROFILE", "备用通道协议档案", "备用通道独立选择协议；留空时兼容旧协议配置。", "select", "openai-image", {
        options: [...IMAGE_PROVIDER_PROFILES],
        optionLabels: { tuzi_async: "兔子异步（tuzi_async）" },
        read: () => openaiImageRouteConfig("backup").profile,
      }),
      configField("OPENAI_IMAGE_MODEL", "图片模型", "默认 gpt-image-2。", "text", "openai-image", {
        read: () => appConfig.openaiImageModel,
      }),
      configField("OPENAI_IMAGE_TOAPIS_FORMAT", "主通道 ToAPIs 请求格式", "ratio 为比例档位，pixels 为像素，legacy 为旧版。", "select", "openai-image", {
        options: ["ratio", "pixels", "legacy"], read: () => openaiImageRouteConfig("primary").toApisRequestFormat,
      }),
      configField("OPENAI_IMAGE_BACKUP_TOAPIS_FORMAT", "备用通道 ToAPIs 请求格式", "按服务商接口约定选择请求参数。", "select", "openai-image", {
        options: ["ratio", "pixels", "legacy"], read: () => openaiImageRouteConfig("backup").toApisRequestFormat,
      }),
      configField("OPENAI_IMAGE_BACKUP_MODEL", "备用图片模型", "留空时使用主通道图片模型。", "text", "openai-image", {
        read: () => appConfig.openaiImageBackupModel,
      }),
      configField("IMAGE_OSS_REFERENCE_DIRECT_ENABLED", "OSS 直传参考图", "默认关闭，参考图先在本地读取和准备。开启后，支持直传的生图通道直接读取 OSS 链接。保存后对后续请求生效。", "boolean", "openai-image", {
        read: () => String(appConfig.imageOssReferenceDirectEnabled),
      }),
      configField("OPENAI_IMAGE_PROXY_ENABLED", "使用 Xray 代理", "仅影响远程图片请求；关闭后直连并保留代理地址。保存后对后续请求生效，不会启动或关闭 Xray 程序。", "boolean", "openai-image", {
        read: () => String(appConfig.openaiImageProxyEnabled),
      }),
      configField("OPENAI_IMAGE_PROXY_URL", "图片代理地址", "开启代理时使用；Windows 本地默认 http://127.0.0.1:10808。关闭代理无需清空地址。", "text", "openai-image", {
        read: () => appConfig.openaiImageProxyUrl,
      }),
      configField("OPENAI_IMAGE_ENDPOINT", "图片接口形态", "images 为 Images API；responses 为兼容旧通道。", "select", "openai-image", {
        options: ["images", "responses"],
        read: () => appConfig.openaiImageEndpoint,
      }),
      configField("OPENAI_IMAGE_API_DIALECT", "图片接口协议", "auto 自动识别 ToAPIs；openai 使用标准 Images API；toapis 使用异步任务协议。", "select", "openai-image", {
        options: ["auto", "openai", "toapis"],
        read: () => appConfig.openaiImageApiDialect,
      }),
      configField("OPENAI_IMAGE_REQUEST_TIMEOUT_MS", "图片请求超时毫秒", "单次图片请求超时。", "number", "openai-image", {
        read: () => String(appConfig.openaiImageRequestTimeoutMs),
      }),
      configField("VIRAL_IMAGE_IMITATION_PROMPT", "爆款仿图系统提示词", "控制爆款图片模仿的全局提示词。", "textarea", "openai-image", {
        read: () => appConfig.viralImageImitationPrompt,
      }),
    ],
  },
  {
    id: "seedance",
    title: "Seedance 2.5 视频",
    description: "通过火山方舟 Content Generation API 生成或编辑视频，复用 Ark API Key。",
    fields: [
      configField("ARK_SEEDANCE_MODEL", "Seedance 模型", "模型 ID 或已开通的 Endpoint ID。", "text", "seedance", {
        read: () => appConfig.arkSeedanceModel,
      }),
      configField("ARK_SEEDANCE_REQUEST_TIMEOUT_MS", "请求超时毫秒", "单次任务创建或状态查询的 HTTP 等待上限。", "number", "seedance", {
        read: () => String(appConfig.arkSeedanceRequestTimeoutMs),
      }),
      configField("SEEDANCE_PROMPT_SKILL_PATH", "Prompt Skill 文件", "服务端运行时读取的 SKILL.md 路径；文件更新后下一次优化请求自动生效。", "text", "seedance", {
        read: () => appConfig.seedancePromptSkillPath,
      }),
    ],
  },
  {
    id: "comfyui",
    title: "ComfyUI Klein",
    description: "本地 Klein 工作流图片处理通道，默认关闭。",
    fields: [
      configField("COMFYUI_KLEIN_ENABLED", "启用 Klein", "true 时符合策略的图片任务可走本地 ComfyUI。", "boolean", "comfyui", {
        read: () => String(appConfig.comfyUiKleinEnabled),
      }),
      configField("COMFYUI_BASE_URL", "ComfyUI Base URL", "本地 ComfyUI 服务地址。", "text", "comfyui", {
        read: () => appConfig.comfyUiBaseUrl,
      }),
      configField("COMFYUI_KLEIN_WORKFLOW_PATH", "工作流文件路径", "本地 workflow JSON 文件路径。", "text", "comfyui"),
      configField("COMFYUI_KLEIN_WORKFLOW_API_JSON", "工作流 JSON", "可直接粘贴 API 格式 workflow JSON。", "textarea", "comfyui", {
        configured: () => Boolean(appConfig.comfyUiKleinWorkflowJson.trim()),
      }),
      configField("COMFYUI_KLEIN_FAILURE_POLICY", "失败策略", "fallback_source 失败回退源图；fail 直接失败。", "select", "comfyui", {
        options: ["fallback_source", "fail"],
        read: () => appConfig.comfyUiKleinFailurePolicy,
      }),
    ],
  },
  {
    id: "feishu-identity",
    title: "飞书应用身份",
    description: "配置飞书开放平台应用，并在发布前自动初始化 lark-cli Bot 身份。",
    fields: [
      configField("FEISHU_APP_ID", "飞书 App ID", "飞书开放平台应用的 App ID。", "text", "feishu", {
        read: () => appConfig.feishuAppId,
      }),
      configField("FEISHU_APP_SECRET", "飞书 App Secret", "仅通过 stdin 传递给 lark-cli，页面不会回显。", "secret", "feishu", {
        configured: () => Boolean(appConfig.feishuAppSecret),
      }),
      configField("FEISHU_BRAND", "飞书品牌", "中国版使用 feishu，国际版使用 lark。", "select", "feishu", {
        options: ["feishu", "lark"],
        read: () => appConfig.feishuBrand,
      }),
    ],
  },
  {
    id: "feishu",
    title: "飞书发布与导入",
    description: "飞书 CLI、Base 发布、内容导入、分发审核和通知。",
    fields: [
      configField("FEISHU_CLI_BIN", "Feishu CLI 路径", "lark-cli / feishu-cli 可执行文件路径或命令名。", "text", "feishu", {
        read: () => appConfig.feishuCliBin,
      }),
      configField("FEISHU_CLI_BITABLE_ARGS", "CLI Bitable 附加参数", "追加给 bitable 写入命令的参数。", "text", "feishu"),
      configField("FEISHU_BITABLE_APP_TOKEN", "发布 Base Token", "生成内容写入目标 Base。", "secret", "feishu", {
        configured: () => Boolean(appConfig.feishuBitableAppToken),
      }),
      configField("FEISHU_BITABLE_TABLE_ID", "发布 Table ID", "生成内容写入目标表。", "secret", "feishu", {
        configured: () => Boolean(appConfig.feishuBitableTableId),
      }),
      configField("FEISHU_BITABLE_FIELD_MAP", "发布字段映射", "JSON 或 key=value 格式字段映射。", "textarea", "feishu"),
      configField("FEISHU_CONTENT_IMPORT_BASE_TOKEN", "任务导入 Base Token", "留空时回退发布 Base。", "secret", "feishu", {
        configured: () => Boolean(process.env.FEISHU_CONTENT_IMPORT_BASE_TOKEN),
      }),
      configField("FEISHU_CONTENT_IMPORT_TABLE_ID", "任务导入 Table ID", "留空时回退发布表。", "secret", "feishu", {
        configured: () => Boolean(process.env.FEISHU_CONTENT_IMPORT_TABLE_ID),
      }),
      configField("FEISHU_CONTENT_IMPORT_FIELD_MAP", "任务导入字段映射", "任务编号、正文、素材和车型字段映射。", "textarea", "feishu"),
      configField("FEISHU_DISTRIBUTION_CHECK_BASE_TOKEN", "分发审核 Base Token", "分发审核读取和写回目标 Base。", "secret", "feishu", {
        configured: () => Boolean(process.env.FEISHU_DISTRIBUTION_CHECK_BASE_TOKEN),
      }),
      configField("FEISHU_DISTRIBUTION_CHECK_TABLE_ID", "分发审核 Table ID", "分发审核目标表。", "secret", "feishu", {
        configured: () => Boolean(process.env.FEISHU_DISTRIBUTION_CHECK_TABLE_ID),
      }),
      configField("FEISHU_DISTRIBUTION_CHECK_VIEW_ID", "分发审核 View ID", "分发审核读取视图。", "secret", "feishu", {
        configured: () => Boolean(process.env.FEISHU_DISTRIBUTION_CHECK_VIEW_ID),
      }),
      configField("FEISHU_DISTRIBUTION_CHECK_FIELD_MAP", "分发审核字段映射", "编号、正文、是否分发、评分等字段映射。", "textarea", "feishu"),
      configField("FEISHU_NOTIFY_CHAT_ID", "通知 Chat ID", "发布成功后通知群聊；与 User ID 二选一。", "secret", "feishu", {
        configured: () => Boolean(appConfig.feishuNotifyChatId),
      }),
      configField("FEISHU_NOTIFY_USER_ID", "通知 User ID", "发布成功后通知个人；与 Chat ID 二选一。", "secret", "feishu", {
        configured: () => Boolean(appConfig.feishuNotifyUserId),
      }),
    ],
  },
  {
    id: "lark-tasks",
    title: "飞书消息任务",
    description: "从飞书/Lark 群消息发起本地生产任务。",
    fields: [
      configField("LARK_TASK_CHAT_IDS", "监听 Chat IDs", "逗号分隔的群聊 ID。", "textarea", "lark-tasks"),
      configField("LARK_TASK_USER_MAP", "发送人账号映射", "open_id=workspace_username，逗号分隔。", "textarea", "lark-tasks"),
      configField("LARK_TASK_API_TOKEN", "任务 API Token", "飞书任务 runner 调用本地 API 的令牌。", "secret", "lark-tasks", {
        configured: () => Boolean(appConfig.larkTaskApiToken),
      }),
      configField("LARK_TASK_DEFAULT_PLATFORMS", "默认平台", "飞书消息任务默认平台列表。", "text", "lark-tasks", {
        read: () => appConfig.larkTaskDefaultPlatforms.join(","),
      }),
      configField("LARK_TASK_DEFAULT_COUNT", "默认条数", "飞书消息任务默认采集条数。", "number", "lark-tasks", {
        read: () => String(appConfig.larkTaskDefaultCount),
      }),
      configField("LARK_TASK_CONFIRM_ABOVE", "确认阈值", "超过该条数时需要确认。", "number", "lark-tasks", {
        read: () => String(appConfig.larkTaskConfirmAbove),
      }),
    ],
  },
  {
    id: "canvas-subtitles",
    title: "Canvas 本地字幕",
    description: "使用本地 Faster Whisper 生成声学时间轴，不调用 Ark 字幕模型。",
    fields: [
      configField("CANVAS_SUBTITLE_PYTHON_BIN", "Python 命令", "包含 faster-whisper 的 Python 可执行文件或命令名。", "text", "canvas-subtitles", {
        read: () => appConfig.canvasSubtitlePythonBin,
      }),
      configField("CANVAS_SUBTITLE_WHISPER_MODEL", "Whisper 模型", "必须已缓存到本机，运行时不会自动下载。", "text", "canvas-subtitles", {
        read: () => appConfig.canvasSubtitleWhisperModel,
      }),
      configField("CANVAS_SUBTITLE_WHISPER_DEVICE", "推理设备", "默认使用 CPU。", "text", "canvas-subtitles", {
        read: () => appConfig.canvasSubtitleWhisperDevice,
      }),
      configField("CANVAS_SUBTITLE_WHISPER_COMPUTE_TYPE", "计算精度", "CPU 默认 int8。", "text", "canvas-subtitles", {
        read: () => appConfig.canvasSubtitleWhisperComputeType,
      }),
      configField("CANVAS_SUBTITLE_WHISPER_TIMEOUT_MS", "识别超时毫秒", "单个 Canvas 字幕识别任务的最长运行时间。", "number", "canvas-subtitles", {
        read: () => String(appConfig.canvasSubtitleWhisperTimeoutMs),
      }),
    ],
  },
  {
    id: "ark",
    title: "视频转写",
    description: "Ark / 火山音频转写，用于视频内容补全文案。",
    fields: [
      configField("ARK_BASE_URL", "Ark Base URL", "Ark API 根地址。", "text", "ark", {
        read: () => appConfig.arkBaseUrl,
      }),
      configField("ARK_API_KEY", "Ark API Key", "视频转写与 Seedance 2.5 共用的接口密钥。", "secret", "ark", {
        configured: () => Boolean(process.env.ARK_API_KEY),
      }),
      configField("VOLCENGINE_ASR_APP_KEY", "火山 ASR 兼容 Key", "旧环境变量兼容别名。", "secret", "ark", {
        configured: () => Boolean(process.env.VOLCENGINE_ASR_APP_KEY),
      }),
      configField("ARK_VIDEO_TRANSCRIPTION_MODEL", "转写模型", "Ark Responses 音频输入模型。", "text", "ark", {
        read: () => appConfig.arkVideoTranscriptionModel,
      }),
      configField("ARK_VIDEO_TRANSCRIPTION_PROMPT", "转写提示词", "发送给转写模型的提示词。", "textarea", "ark", {
        read: () => appConfig.arkVideoTranscriptionPrompt,
      }),
      configField("ARK_VIDEO_TRANSCRIPTION_MAX_AUDIO_BYTES", "最大音频字节数", "超过该大小的音频不会上传。", "number", "ark", {
        read: () => String(appConfig.arkVideoTranscriptionMaxAudioBytes),
      }),
    ],
  },
];

function configField(
  key: string,
  label: string,
  description: string,
  kind: ConfigDefinition["kind"],
  category: string,
  options: Partial<ConfigDefinition> = {},
): ConfigDefinition {
  return {
    key,
    label,
    description,
    kind,
    category,
    read: () => process.env[key] || "",
    ...options,
  };
}

const advancedConfigByKey = new Map(advancedConfigGroups.flatMap((group) => group.fields.map((field) => [field.key, field])));

function normalizeAdvancedConfigPatch(patch: AdvancedConfigPatch) {
  if (!patch || typeof patch !== "object" || !patch.values || typeof patch.values !== "object") {
    throw new Error("Invalid advanced config payload.");
  }

  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(patch.values)) {
    const definition = advancedConfigByKey.get(key);
    if (!definition) throw new Error(`Unsupported config key: ${key}`);
    result[key] = normalizeAdvancedConfigValue(definition, value);
  }
  if ("OPENAI_IMAGE_PROXY_ENABLED" in result || "OPENAI_IMAGE_PROXY_URL" in result) {
    const environment = { ...process.env };
    for (const [key, value] of Object.entries(result)) {
      if (value === "") delete environment[key];
      else environment[key] = value;
    }
    readImageProxyConfig(environment);
  }
  if (Object.keys(result).some((key) => key.startsWith("GEMINI_"))) {
    const environment = { ...process.env };
    for (const [key, value] of Object.entries(result)) {
      if (value === "") delete environment[key];
      else environment[key] = value;
    }
    readGeminiConfig(environment);
  }
  return result;
}

function normalizeAdvancedConfigValue(definition: ConfigDefinition, value: AdvancedConfigPatchValue) {
  if (value === null) return "";
  if (definition.key === canvasRunConcurrencySetting.key || definition.key === imageConcurrencySetting.key) {
    if (typeof value === "string" && !value.trim()) return "";
    const candidate = typeof value === "number" || typeof value === "string" ? Number(value) : NaN;
    if (!Number.isSafeInteger(candidate) || candidate < 1) {
      throw new Error(`${definition.label}必须是 1 到 ${Number.MAX_SAFE_INTEGER} 之间的整数。`);
    }
    return String(candidate);
  }
  if (definition.kind === "boolean") {
    if (typeof value === "boolean") return value ? "true" : "false";
    const text = String(value).trim().toLowerCase();
    if (text === "true" || text === "1" || text === "yes" || text === "on") return "true";
    if (text === "false" || text === "0" || text === "no" || text === "off") return "false";
    throw new Error(`${definition.label} must be true or false.`);
  }

  const text = String(value ?? "").trim();
  if (!text) return "";
  if (definition.key === "MAGPIE_WEB_SEARCH_URL") return validateGeminiUrl(text, definition.key);
  if (definition.kind === "number") {
    const candidate = Number(text);
    if (!Number.isFinite(candidate) || candidate <= 0) throw new Error(`${definition.label} must be a positive number.`);
    return String(candidate);
  }
  if (definition.kind === "select" && definition.options?.length && !definition.options.includes(text)) {
    throw new Error(`${definition.label} has an unsupported value.`);
  }
  return text;
}

function writeEnvironmentFile(values: Record<string, string>) {
  const envPath = advancedEnvironmentFilePath;
  const persistEmptyValues = Boolean(configuredEnvironmentFile);
  const lines = existsSync(envPath) ? readFileSync(envPath, "utf8").split(/\r?\n/) : [];
  const handled = new Set<string>();
  const nextLines: string[] = [];

  for (const line of lines) {
    const match = line.match(/^([A-Za-z_][A-Za-z0-9_]*)\s*=/);
    if (!match) {
      nextLines.push(line);
      continue;
    }
    const key = match[1];
    if (!(key in values)) {
      nextLines.push(line);
      continue;
    }
    handled.add(key);
    if (values[key] !== "") {
      nextLines.push(`${key}=${formatEnvValue(values[key])}`);
    } else if (persistEmptyValues) {
      nextLines.push(`${key}=`);
    }
  }

  for (const [key, value] of Object.entries(values)) {
    if (handled.has(key)) continue;
    if (value !== "") {
      nextLines.push(`${key}=${formatEnvValue(value)}`);
    } else if (persistEmptyValues) {
      nextLines.push(`${key}=`);
    }
  }

  writeFileSync(envPath, `${trimTrailingBlankLines(nextLines).join("\n")}\n`, "utf8");
}

function loadEnvironmentOverrides(envPath: string) {
  if (!existsSync(envPath)) return;

  for (const line of readFileSync(envPath, "utf8").split(/\r?\n/)) {
    const match = line.match(/^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!match) continue;

    const [, key, rawValue] = match;
    const value = parseEnvironmentValue(rawValue);
    if (value === "") {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
}

function parseEnvironmentValue(rawValue: string) {
  const trimmed = rawValue.trim();
  if (!trimmed.startsWith('"')) return trimmed;

  const parsed: unknown = JSON.parse(trimmed);
  if (typeof parsed !== "string") throw new Error("Advanced config values must be strings.");
  return parsed;
}

function formatEnvValue(value: string) {
  if (/^[A-Za-z0-9_./:@-]+$/.test(value)) return value;
  return JSON.stringify(value);
}

function trimTrailingBlankLines(lines: string[]) {
  const next = [...lines];
  while (next.length && next[next.length - 1] === "") next.pop();
  return next;
}
