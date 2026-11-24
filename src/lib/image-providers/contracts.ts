import type { ImageGenerationBackground } from "../types";
import { isImageGenerationSize, normalizeImageGenerationSize } from "../image-size-options";

export const IMAGE_PROVIDER_PROFILES = ["openai_json", "openai_sse", "toapis_async", "lingsuan_async", "tuzi_async"] as const;

export type ImageProviderProfile = (typeof IMAGE_PROVIDER_PROFILES)[number];
export type ImageProviderRoute = "primary" | "backup";
export type ImageProviderErrorCategory = "auth" | "capability" | "content" | "input" | "network" | "provider" | "timeout";

export type ImageProviderRouteConfig = {
  route: ImageProviderRoute;
  baseUrl: string;
  apiKey: string;
  model: string;
  profile: ImageProviderProfile;
  toApisRequestFormat?: import("../image-model-options").ToApisRequestFormat;
};

export type ImageProviderCapabilities = {
  transport: "json" | "sse" | "task_polling";
  referenceInput: "multipart" | "url_upload" | "url_or_data_url";
  acceptsCustomPixelSizes: boolean;
  taskBased: boolean;
};

export const IMAGE_PROVIDER_CAPABILITIES: Record<ImageProviderProfile, ImageProviderCapabilities> = {
  openai_json: { transport: "json", referenceInput: "multipart", acceptsCustomPixelSizes: false, taskBased: false },
  openai_sse: { transport: "sse", referenceInput: "multipart", acceptsCustomPixelSizes: true, taskBased: false },
  toapis_async: { transport: "task_polling", referenceInput: "url_upload", acceptsCustomPixelSizes: false, taskBased: true },
  lingsuan_async: { transport: "task_polling", referenceInput: "url_or_data_url", acceptsCustomPixelSizes: true, taskBased: true },
  tuzi_async: { transport: "task_polling", referenceInput: "multipart", acceptsCustomPixelSizes: true, taskBased: true },
};

export function supportsDirectOssReferences(route: Pick<ImageProviderRouteConfig, "profile" | "baseUrl">): boolean {
  if (route.profile === "toapis_async") return true;
  if (route.profile === "lingsuan_async") return route.baseUrl === "https://lingsuan.org/v1";
  if (route.profile !== "openai_json") return false;
  const origin = URL.parse(route.baseUrl)?.origin;
  return origin === "https://lingsuan.org" || origin === "https://api.openai.com";
}

export type NormalizedImageProviderResponse = {
  data?: Array<{
    b64_json?: string;
    url?: string;
  }>;
};

export class ImageProviderError extends Error {
  readonly category: ImageProviderErrorCategory;
  readonly retryable: boolean;
  readonly failoverAllowed: boolean;
  readonly taskAccepted: boolean;

  constructor(
    message: string,
    options: {
      category: ImageProviderErrorCategory;
      retryable: boolean;
      failoverAllowed: boolean;
      taskAccepted?: boolean;
      cause?: unknown;
    },
  ) {
    super(message, { cause: options.cause });
    this.name = "ImageProviderError";
    this.category = options.category;
    this.retryable = options.retryable;
    this.failoverAllowed = options.failoverAllowed;
    this.taskAccepted = options.taskAccepted === true;
  }
}

export function normalizeImageProviderProfile(value?: string): ImageProviderProfile | undefined {
  const normalized = value?.trim().toLowerCase();
  return IMAGE_PROVIDER_PROFILES.find((profile) => profile === normalized);
}

export function resolveImageProviderProfile(input: {
  explicitProfile?: string;
  legacyDialect?: string;
  baseUrl: string;
}): ImageProviderProfile {
  const explicit = normalizeImageProviderProfile(input.explicitProfile);
  if (explicit) return explicit;

  const legacy = input.legacyDialect?.trim().toLowerCase();
  if (legacy === "openai") return "openai_sse";
  if (legacy === "toapis") return "toapis_async";

  const hostname = new URL(input.baseUrl).hostname.toLowerCase();
  const isToApis = ["toapis.com", "toapis.cn"].some((domain) => hostname === domain || hostname.endsWith(`.${domain}`));
  return isToApis ? "toapis_async" : "openai_sse";
}

export function validateImageBackground(background: unknown, outputFormat?: string): ImageGenerationBackground | undefined {
  if (background === undefined) return undefined;
  if (background !== "auto" && background !== "transparent" && background !== "opaque") {
    throw new ImageProviderError("图片背景无效，请选择自动、透明或不透明。", {
      category: "input", retryable: false, failoverAllowed: false,
    });
  }
  if (background === "transparent" && outputFormat === "jpeg") {
    throw new ImageProviderError("透明背景不支持 JPEG，请使用 PNG。", {
      category: "input", retryable: false, failoverAllowed: false,
    });
  }
  return background;
}

export function buildOpenAiJsonGenerationBody(input: {
  model: string;
  prompt: string;
  size: string;
  quality?: string;
  count?: number;
}) {
  assertOpenAiJsonSize(input.size);
  return {
    model: input.model,
    prompt: input.prompt,
    n: input.count || 1,
    size: normalizeImageGenerationSize(input.size),
    ...(input.quality ? { quality: input.quality } : {}),
  };
}

export function assertOpenAiJsonSize(size: string) {
  if (!isImageGenerationSize(size)) {
    throw new ImageProviderError("图片尺寸无效，请使用 auto 或宽高均在 64–8192 范围内的整数像素尺寸。", {
      category: "input",
      retryable: false,
      failoverAllowed: false,
    });
  }
}

export function parseOpenAiJsonImageResponse(body: string, contentType: string): NormalizedImageProviderResponse {
  if (!contentType.toLowerCase().includes("application/json")) {
    throw new ImageProviderError(`OpenAI JSON profile returned non-JSON response: ${contentType || "unknown content type"}.`, {
      category: "provider",
      retryable: false,
      failoverAllowed: true,
    });
  }

  let payload: unknown;
  try {
    payload = JSON.parse(body);
  } catch (error) {
    throw new ImageProviderError("OpenAI JSON profile returned invalid JSON.", {
      category: "provider",
      retryable: false,
      failoverAllowed: true,
      cause: error,
    });
  }

  const data = isObject(payload) && Array.isArray(payload.data) ? payload.data : [];
  const images = data.flatMap((item) => {
    if (!isObject(item)) return [];
    const b64Json = typeof item.b64_json === "string" && item.b64_json ? item.b64_json : undefined;
    const url = typeof item.url === "string" && item.url ? item.url : undefined;
    return b64Json || url ? [{ ...(b64Json ? { b64_json: b64Json } : {}), ...(url ? { url } : {}) }] : [];
  });
  if (!images.length) {
    throw new ImageProviderError("OpenAI JSON profile response did not contain an image.", {
      category: "provider",
      retryable: false,
      failoverAllowed: true,
    });
  }
  return { data: images };
}

function isObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}
