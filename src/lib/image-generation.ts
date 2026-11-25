import { execFile } from "node:child_process";
import { access, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import path from "node:path";
import sharp from "sharp";
import { compactError, recordExecutionLog } from "./activity-log";
import { isComfyUiKleinConfigured, runComfyUiKleinImageTask } from "./comfyui-klein";
import { appConfig, isOpenaiImageRouteConfigured, openaiImageApiKey, openaiImageRouteConfig, openaiImageUrl, type OpenaiImageApiRoute } from "./config";
import { concurrencyConfig, mapWithConcurrency, runWithConcurrencyPool } from "./concurrency";
import { buildSingleImageTaskPrompt } from "./creation-controls";
import { sniffImageFormat } from "./image-format";
import { fetchImageTransport, imageTransportDiagnosticCode, isImageNetworkUnavailableError, toImageTransportUnavailableError } from "./image-transport";
import { trackCanvasImageSubmission, type CanvasImageSubmission } from "./canvas/image-request";
import { convertHeicBufferToJpeg, normalizeHeicFileToJpeg } from "./image-normalization";
import { defaultImageGenerationSize, normalizeImageGenerationSize } from "./image-size-options";
import { normalizeImageModel, normalizeToApisRequestFormat } from "./image-model-options";
import { buildMediaRequestHeaders } from "./media-request";
import { fetchOpenAiImageSse } from "./openai-image-sse";
import { isRuntimeMediaStorageEnabled, deleteRuntimeMediaObject, isTosRuntimeMediaConfigured, persistRuntimeMedia, persistTosProbeObject } from "./runtime-media-storage";
import {
  ImageProviderError,
  IMAGE_PROVIDER_CAPABILITIES,
  buildOpenAiJsonGenerationBody,
  parseOpenAiJsonImageResponse,
  supportsDirectOssReferences,
  type ImageProviderProfile,
  type NormalizedImageProviderResponse,
} from "./image-providers/contracts";
import { isDirectOssImageReference } from "./image-providers/oss-reference";
import { requireLingSuanTaskId, runLingSuanStep } from "./image-providers/lingsuan-async";
import { getTuziTask, isTuziTaskReceipt, requireTuziTaskId, runTuziStep, tuziTaskLookupId, type TuziImageTask } from "./image-providers/tuzi-async";
import {
  buildToApisGenerationBody,
  formatToApisTaskError,
  getToApisCompletedImageUrls,
  parseRetryAfterMs,
  requireToApisTaskId,
  shouldReturnPendingAfterToApisAcceptance,
  type ToApisImageTask,
} from "./toapis-image-api";
import type { ImageGenerationOptions, ImageProviderProbeResult, ImageProviderProbeStepResult, SourceImageTask } from "./types";

type ResponsesImageResponse = {
  output?: Array<{
    type?: string;
    result?: string;
  }>;
};

type ImagesApiResponse = NormalizedImageProviderResponse & { taskReceipt?: AsyncImageTaskState };
type ImagesApiEndpoint = "images/edits" | "images/generations" | "images/generations/async" | "videos";

type PreparedReferenceImage = {
  filePath: string;
  fileName: string;
  mimeType: string;
  bytes: number;
};

type PreparedReferenceEntry = {
  source: string;
  file?: PreparedReferenceImage;
  directUrl?: boolean;
};

export type ImageTaskGenerationResult = {
  taskId: string;
  taskLabel: string;
  status: "completed" | "needs_review" | "failed" | "skipped";
  endpointPath?: ImagesApiEndpoint | "responses" | "comfyui_klein";
  referenceImageCount: number;
  expectedReferenceImageCount?: number;
  fallbackUsed: boolean;
  message?: string;
};

const maxImageAttempts = 3;
const imageRequestTimeoutMs = appConfig.openaiImageRequestTimeoutMs;
const remoteReferenceTimeoutMs = 30_000;
const maxGeneratedImageUrlBytes = 30 * 1024 * 1024;
const referenceImageMaxSidePx = 2400;
const referenceImageNormalizeTimeoutMs = 60_000;
const toApisPollIntervalMs = 5_000;
const toApisPollJitterMaxMs = 750;
const retryableImageStatuses = new Set([408, 409, 425, 429, 500, 502, 503, 504]);
const defaultImageOptions: ImageGenerationOptions = {
  size: defaultImageGenerationSize,
  quality: "medium",
};
let activeStandardImagesApiRoute: OpenaiImageApiRoute = "primary";

type PreparedReferenceImages = {
  values: string[];
  fallbackValues: string[];
  files: PreparedReferenceImage[];
  entries: PreparedReferenceEntry[];
  toApisUrlsByRoute: Partial<Record<OpenaiImageApiRoute, string[]>>;
  localCount: number;
  remoteCount: number;
  encodedCount: number;
  mode: "url" | "base64" | "mixed" | "data_url" | "file" | "none";
};

type SelectedImageTaskResult = {
  imageUrls: string[];
  failedTask?: string;
  taskResult: ImageTaskGenerationResult;
};

type AsyncImageTaskState = {
  taskId: string;
  route: OpenaiImageApiRoute;
  status: string;
  waitingForNetwork?: boolean;
};

type AsyncImageTaskControl = {
  submission?: CanvasImageSubmission;
  resumeTaskId?: string;
  resumeTaskRoute?: OpenaiImageApiRoute;
  resumeStatus?: string;
  onTaskUpdate?: (state: AsyncImageTaskState) => Promise<void>;
  returnPendingOnTimeout?: boolean;
  returnPendingAfterAcceptance?: boolean;
};

class ImageProviderTaskPendingError extends Error {
  constructor(
    public readonly state: AsyncImageTaskState,
    message: string,
  ) {
    super(message);
    this.name = "ImageProviderTaskPendingError";
  }
}

export async function generateImagesFromPrompt(
  prompt: string,
  count = 1,
  imageTasks?: SourceImageTask[],
  options?: Partial<ImageGenerationOptions>,
) {
  const imageOptions = normalizeImageOptions(options);
  const providerPrompt = normalizeProviderPrompt(prompt);
  const selectedTasks = (imageTasks || []).filter((task) => task.selected);
  if (!selectedTasks.length && !isImageProviderConfigured()) {
    return {
      status: "needs_config" as const,
      imageUrls: [] as string[],
      message: "OPENAI_IMAGE_API_KEY or OPENAI_API_KEY is not configured.",
    };
  }

  if (selectedTasks.length) {
    const selectedTaskConcurrency = imageOptions.taskConcurrency || 1;
    if (selectedTaskConcurrency > 0) {
      const taskResults = await mapWithConcurrency(
        selectedTasks.map((task, index) => ({ task, index })),
        selectedTaskConcurrency,
        ({ task, index }) => runSelectedImageTask(providerPrompt, task, index, selectedTasks.length, imageOptions),
      );
      const imageUrls = taskResults.flatMap((result) => result.imageUrls);
      const failedTasks = taskResults.map((result) => result.failedTask).filter((item): item is string => Boolean(item));
      const taskResultsSummary = taskResults.map((result) => result.taskResult);
      const needsReviewTasks = taskResultsSummary.filter((result) => result.status === "needs_review");

      if (!imageUrls.length && failedTasks.length) {
        throw new Error(`All image tasks failed: ${failedTasks.join("; ")}`);
      }

      return {
        status: needsReviewTasks.length ? ("needs_review" as const) : ("completed" as const),
        imageUrls,
        taskResults: taskResultsSummary,
        message: needsReviewTasks.length
          ? `Image generation saved for review: ${needsReviewTasks.map((task) => `${task.taskLabel}: ${task.message || task.status}`).join("; ")}`
          : undefined,
      };
    }

    const imageUrls: string[] = [];
    const failedTasks: string[] = [];
    const taskResultsSummary: ImageTaskGenerationResult[] = [];
    for (const [index, task] of selectedTasks.entries()) {
      await recordExecutionLog({
        scope: "openai/image",
        action: "逐张图片任务开始",
        status: "running",
        message: `正在处理 ${task.label}，${index + 1}/${selectedTasks.length}`,
        details: {
          mode: task.mode,
          kind: task.kind,
          size: imageOptions.size,
          quality: imageOptions.quality,
        },
      });
      if (task.mode === "keep") {
        try {
          const sourceImageUrl = await resolveDirectSourceImageUrl(task.url);
          imageUrls.push(sourceImageUrl);
          taskResultsSummary.push(makeTaskGenerationResult(task, "skipped", {
            referenceImageCount: 1,
            fallbackUsed: false,
            message: "Keep-mode task used the source image without calling the image model.",
          }));
          await recordExecutionLog({
            scope: "openai/image",
            action: "Keep source image",
            status: "info",
            message: `${task.label} used the original source image without calling the image model.`,
            details: {
              label: task.label,
              kind: task.kind,
              sourceUrl: task.url,
              outputUrl: sourceImageUrl,
            },
          });
        } catch (error) {
          taskResultsSummary.push(await recordKeepTaskNeedsReview(task, compactError(error)));
        }
        continue;
      }

      const taskPrompt = buildSingleImageTaskPrompt(providerPrompt, task);
      try {
        const taskUrls = await runImageProviderTask(taskPrompt, task, imageOptions);
        imageUrls.push(...taskUrls);
        taskResultsSummary.push(makeTaskGenerationResult(task, "completed", {
          endpointPath: resolveTaskEndpointPath(task),
          referenceImageCount: getTaskReferenceImages(task).length,
          fallbackUsed: false,
        }));
      } catch (error) {
        const message = compactError(error);
        if (isStrictDualReferenceTask(task)) {
          taskResultsSummary.push(await recordStrictTaskNeedsReview(task, message, "Strict viral image task needs review"));
          continue;
        }
        if (imageOptions.allowSourceFallback !== false && isImageTaskSourceFallbackError(error)) {
          const fallback = await resolveSourceFallback(task, message);
          if (!fallback.ok) {
            taskResultsSummary.push(fallback.taskResult);
            continue;
          }
          const fallbackUrl = fallback.url;
          imageUrls.push(fallbackUrl);
          taskResultsSummary.push(makeTaskGenerationResult(task, "completed", {
            endpointPath: appConfig.openaiImageEndpoint === "images" ? "images/edits" : "responses",
            referenceImageCount: getTaskReferenceImages(task).length,
            fallbackUsed: true,
            message,
          }));
          await recordExecutionLog({
            scope: "openai/image",
            action: isImageTaskTimeoutError(error) ? "Image task timed out; using source image" : "Image task failed; using source image",
            status: "info",
            message: `${task.label} image provider failed temporarily, so the original source image is used for this slot: ${message}`,
            details: {
              label: task.label,
              mode: task.mode,
              kind: task.kind,
              fallbackUrl: task.url,
              outputUrl: fallbackUrl,
              error: message,
            },
          });
          continue;
        }

        failedTasks.push(`${task.label}: ${message}`);
        taskResultsSummary.push(makeTaskGenerationResult(task, "failed", {
          endpointPath: appConfig.openaiImageEndpoint === "images" ? "images/edits" : "responses",
          referenceImageCount: getTaskReferenceImages(task).length,
          fallbackUsed: false,
          message,
        }));
        await recordExecutionLog({
          scope: "openai/image",
          action: "Single image task failed",
          status: "error",
          message,
          details: {
            label: task.label,
            mode: task.mode,
            kind: task.kind,
          },
        });
      }
    }

    if (!imageUrls.length && failedTasks.length) {
      throw new Error(`All image tasks failed: ${failedTasks.join("; ")}`);
    }

    const needsReviewTasks = taskResultsSummary.filter((result) => result.status === "needs_review");
    return {
      status: needsReviewTasks.length ? ("needs_review" as const) : ("completed" as const),
      imageUrls,
      taskResults: taskResultsSummary,
      message: needsReviewTasks.length
        ? `Image generation saved for review: ${needsReviewTasks.map((task) => `${task.taskLabel}: ${task.message || task.status}`).join("; ")}`
        : undefined,
    };
  }

  if (!providerPrompt) {
    await recordExecutionLog({
      scope: "openai/image",
      action: "Image generation skipped",
      status: "info",
      message: "Image prompt is empty and no selected source image task is available, so no provider request was submitted.",
      details: {
        provider: appConfig.openaiImageEndpoint,
        count,
        selectedTaskCount: 0,
      },
    });
    return {
      status: "completed" as const,
      imageUrls: [] as string[],
      message: "Image prompt is empty; skipped image generation.",
    };
  }

  const imageUrls =
    appConfig.openaiImageEndpoint === "images"
      ? await callImagesApi(providerPrompt, count, imageOptions)
      : await callResponsesImageTool(providerPrompt, count, imageOptions);

  return {
    status: "completed" as const,
    imageUrls,
  };
}

export async function generateCanvasGptImages(
  prompt: string,
  count: number,
  referenceImages: string[],
  options?: Partial<ImageGenerationOptions>,
  asyncTask?: Omit<AsyncImageTaskControl, "returnPendingOnTimeout" | "returnPendingAfterAcceptance">,
) {
  if (!Number.isInteger(count) || count < 1 || count > 10) throw new Error("GPT-Image-2 output count must be an integer from 1 to 10.");
  const orderedReferences = Array.from(new Set(referenceImages.map((item) => item.trim()).filter(Boolean)));
  if (orderedReferences.length > 16) throw new Error(`GPT-Image-2 accepts at most 16 reference images; received ${orderedReferences.length}.`);
  if (appConfig.openaiImageEndpoint !== "images") {
    throw new Error("Canvas GPT-Image-2 requires OPENAI_IMAGE_ENDPOINT=images for generation and multi-image editing.");
  }
  if (!isImageProviderConfigured()) {
    return {
      status: "needs_config" as const,
      imageUrls: [] as string[],
      message: "OPENAI_IMAGE_API_KEY or OPENAI_API_KEY is not configured.",
    };
  }

  const imageOptions = normalizeImageOptions({ ...options, strictReferencePreparation: true });
  let imageUrls: string[];
  try {
    imageUrls = await callImagesApi(normalizeProviderPrompt(prompt), count, imageOptions, orderedReferences, undefined, {
      ...asyncTask,
      returnPendingOnTimeout: true,
      returnPendingAfterAcceptance: true,
    });
  } catch (error) {
    if (error instanceof ImageProviderTaskPendingError) {
      return {
        status: "pending" as const,
        imageUrls: [] as string[],
        providerTaskId: error.state.taskId,
        providerTaskRoute: error.state.route,
        providerStatus: error.state.status,
        waitingForNetwork: error.state.waitingForNetwork,
        message: error.message,
      };
    }
    throw error;
  }
  if (imageUrls.length !== count) {
    throw new Error(`GPT-Image-2 returned ${imageUrls.length} of ${count} requested images.`);
  }
  return { status: "completed" as const, imageUrls };
}

export async function runImageProviderProbe(route: OpenaiImageApiRoute): Promise<ImageProviderProbeResult> {
  if (!isOpenaiImageRouteConfigured(route)) throw new Error(`${route === "primary" ? "Primary" : "Backup"} image provider is not configured.`);
  const routeConfig = openaiImageRouteConfig(route);
  const fixture = await writeProbeReferenceFixture();
  let preparedReferences: PreparedReferenceImages | undefined;
  try {
    const generation = await runImageProviderProbeStep(route, routeConfig.profile, "generation", async () => {
      const response = await requestSingleProviderImageForProbe(route, "A simple studio product photograph of a white ceramic cube on a neutral background.", undefined);
      return verifyProbeImageResponse(response);
    });
    preparedReferences = await prepareReferenceImages([fixture], "1024x1024");
    const edit = await runImageProviderProbeStep(route, routeConfig.profile, "edit", async () => {
      const response = await requestSingleProviderImageForProbe(
        route,
        "Create a clean studio variation while preserving the main object.",
        preparedReferences?.files || [],
      );
      return verifyProbeImageResponse(response);
    });
    return {
      ok: generation.ok && edit.ok,
      route,
      profile: routeConfig.profile,
      model: routeConfig.model,
      generation,
      edit,
    };
  } finally {
    if (preparedReferences) await cleanupPreparedReferenceImages(preparedReferences);
    await rm(fixture, { force: true }).catch(() => undefined);
  }
}

async function requestSingleProviderImageForProbe(
  route: OpenaiImageApiRoute,
  prompt: string,
  referenceImages?: PreparedReferenceImage[],
) {
  const options: ImageGenerationOptions = { size: "1024x1024", quality: "low" };
  const startedAt = Date.now();
  const profile = openaiImageRouteConfig(route).profile;
  const preparedReferences = makeProbePreparedReferences(referenceImages || []);
  if (profile === "toapis_async") return requestSingleToApisImagesApiForRoute(route, prompt, 1, startedAt, { ...options, ratio: "1:1", resolution: "1k" }, preparedReferences);
  if (profile === "lingsuan_async" || profile === "tuzi_async") return requestAsyncImageTask(profile, route, prompt, 1, startedAt, options, preparedReferences);
  const endpointPath = referenceImages?.length ? "images/edits" : "images/generations";
  if (profile === "openai_json") return requestSingleOpenAiJsonImageForRoute(route, prompt, 1, startedAt, options, preparedReferences, endpointPath);
  return requestSingleStandardImagesApiWithRetryForRoute(route, prompt, 1, startedAt, options, preparedReferences, endpointPath);
}

function makeProbePreparedReferences(files: PreparedReferenceImage[]): PreparedReferenceImages {
  return {
    values: [],
    fallbackValues: [],
    files,
    entries: files.map((file) => ({ source: file.filePath, file })),
    toApisUrlsByRoute: {},
    localCount: files.length,
    remoteCount: 0,
    encodedCount: files.length,
    mode: files.length ? "file" : "none",
  };
}

function makeResumedTaskReferences(referenceImages: string[]): PreparedReferenceImages {
  return {
    values: [...referenceImages],
    fallbackValues: [],
    files: [],
    entries: referenceImages.map((source) => ({ source })),
    toApisUrlsByRoute: {},
    localCount: 0,
    remoteCount: referenceImages.length,
    encodedCount: 0,
    mode: referenceImages.length ? "url" : "none",
  };
}

async function runImageProviderProbeStep(
  _route: OpenaiImageApiRoute,
  _profile: string,
  _mode: "generation" | "edit",
  action: () => Promise<boolean>,
): Promise<ImageProviderProbeStepResult> {
  const startedAt = Date.now();
  try {
    const outputVerified = await action();
    return { ok: outputVerified, durationMs: Date.now() - startedAt, outputVerified, cleanupVerified: true };
  } catch (error) {
    return {
      ok: false,
      durationMs: Date.now() - startedAt,
      outputVerified: false,
      cleanupVerified: !(error instanceof ProbeCleanupError),
      error: sanitizeProbeError(error),
    };
  }
}

async function verifyProbeImageResponse(response: ImagesApiResponse) {
  const first = response.data?.[0];
  if (!first) throw new Error("Provider probe returned no image.");
  if (first.b64_json) {
    const buffer = Buffer.from(first.b64_json, "base64");
    return verifyProbeImageBytes(buffer);
  }
  if (!first.url) throw new Error("Provider probe returned neither image bytes nor a URL.");
  const downloadResponse = await fetchWithTimeout(first.url, { headers: buildMediaRequestHeaders(first.url) }, 30_000);
  if (!downloadResponse.ok) throw new Error(`Provider probe image URL returned HTTP ${downloadResponse.status}.`);
  const buffer = Buffer.from(await downloadResponse.arrayBuffer());
  return verifyProbeImageBytes(buffer);
}

async function verifyProbeImageBytes(buffer: Buffer) {
  const format = sniffImageFormat(buffer);
  if (!format?.modelSupported) throw new Error("Provider probe returned invalid image bytes.");
  if (!isRuntimeMediaStorageEnabled() || !isTosRuntimeMediaConfigured()) return true;

  const persisted = await persistTosProbeObject({
    objectKeySuffix: `image-provider-${Date.now()}-${randomUUID()}${format.extension}`,
    body: buffer,
    contentType: format.mimeType,
  });
  try {
    const response = await fetchWithTimeout(persisted.url, {}, 30_000);
    if (!response.ok) throw new Error(`Provider probe TOS verification returned HTTP ${response.status}.`);
    const persistedBytes = Buffer.from(await response.arrayBuffer());
    if (!persistedBytes.equals(buffer)) throw new Error("Provider probe TOS verification returned different bytes.");
  } finally {
    try {
      await deleteRuntimeMediaObject(persisted.objectKey);
    } catch (error) {
      throw new ProbeCleanupError("Provider probe TOS object cleanup failed.", { cause: error });
    }
  }
  return true;
}

async function writeProbeReferenceFixture() {
  const fixtureDir = path.join(/*turbopackIgnore: true*/ process.cwd(), "data", "image-provider-probes");
  await mkdir(fixtureDir, { recursive: true });
  const filePath = path.join(fixtureDir, `probe-${randomUUID()}.png`);
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
  await writeFile(filePath, png);
  return filePath;
}

function sanitizeProbeError(error: unknown) {
  return compactError(error).replace(/https?:\/\/\S+/g, "provider-url").slice(0, 240);
}

class ProbeCleanupError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "ProbeCleanupError";
  }
}

export async function generateImagesFromPromptList(prompts: string[], options?: Partial<ImageGenerationOptions>) {
  const imageOptions = normalizeImageOptions(options);
  const normalizedPrompts = prompts.map((prompt) => prompt.trim()).filter(Boolean).slice(0, 5);
  if (!normalizedPrompts.length) {
    return {
      status: "completed" as const,
      imageUrls: [] as string[],
      message: "No original-mode image prompts were requested.",
    };
  }

  const results = await mapWithConcurrency(normalizedPrompts, imageOptions.taskConcurrency || concurrencyConfig.image, async (prompt) =>
    generateImagesFromPrompt(prompt, 1, undefined, imageOptions),
  );
  const imageUrls = results.flatMap((result) => result.imageUrls).slice(0, 5);
  const failures = results.filter((result) => result.status !== "completed").map((result) => result.message || result.status);

  if (!imageUrls.length && failures.length) {
    return {
      status: results[0]?.status || ("needs_config" as const),
      imageUrls,
      message: failures.join("; "),
    };
  }

  return {
    status: "completed" as const,
    imageUrls,
    message: failures.length ? failures.join("; ") : undefined,
  };
}

async function runSelectedImageTask(
  prompt: string,
  task: SourceImageTask,
  index: number,
  total: number,
  imageOptions: ImageGenerationOptions,
): Promise<SelectedImageTaskResult> {
  await recordExecutionLog({
    scope: "openai/image",
    action: "Image task started",
    status: "running",
    message: `Processing ${task.label} (${index + 1}/${total})`,
    details: {
      mode: task.mode,
      kind: task.kind,
      size: imageOptions.size,
      quality: imageOptions.quality,
      taskConcurrency: imageOptions.taskConcurrency || 1,
    },
  });

  if (task.mode === "keep") {
    try {
      const sourceImageUrl = await resolveDirectSourceImageUrl(task.url);
      await recordExecutionLog({
        scope: "openai/image",
        action: "Keep source image",
        status: "info",
        message: `${task.label} uses the original source image without calling the image model.`,
        details: {
          label: task.label,
          kind: task.kind,
          sourceUrl: task.url,
          outputUrl: sourceImageUrl,
        },
      });
      return {
        imageUrls: [sourceImageUrl],
        taskResult: makeTaskGenerationResult(task, "skipped", {
          referenceImageCount: 1,
          fallbackUsed: false,
          message: "Keep-mode task used the source image without calling the image model.",
        }),
      };
    } catch (error) {
      return {
        imageUrls: [],
        taskResult: await recordKeepTaskNeedsReview(task, compactError(error)),
      };
    }
  }

  const taskPrompt = buildSingleImageTaskPrompt(prompt, task);
  try {
    const taskUrls = await runImageProviderTask(taskPrompt, task, imageOptions);
    return {
      imageUrls: taskUrls,
      taskResult: makeTaskGenerationResult(task, "completed", {
        endpointPath: resolveTaskEndpointPath(task),
        referenceImageCount: getTaskReferenceImages(task).length,
        fallbackUsed: false,
      }),
    };
  } catch (error) {
    const message = compactError(error);
    if (isStrictDualReferenceTask(task)) {
      return {
        imageUrls: [],
        taskResult: await recordStrictTaskNeedsReview(task, message, "Strict viral image task needs review"),
      };
    }
    if (imageOptions.allowSourceFallback !== false && shouldFallbackComfyUiKleinTask(task)) {
      const fallback = await resolveSourceFallback(task, message);
      if (!fallback.ok) {
        return { imageUrls: [], taskResult: fallback.taskResult };
      }
      const fallbackUrl = fallback.url;
      await recordExecutionLog({
        scope: "comfyui/klein",
        action: "ComfyUI Klein failed; using source image",
        status: "info",
        message: `${task.label} local Klein workflow failed, so the original source image is used for this slot: ${message}`,
        details: {
          label: task.label,
          mode: task.mode,
          kind: task.kind,
          strategyKey: task.strategyKey || null,
          fallbackUrl: task.url,
          outputUrl: fallbackUrl,
          error: message,
        },
      });
      return {
        imageUrls: [fallbackUrl],
        taskResult: makeTaskGenerationResult(task, "completed", {
          endpointPath: "images/edits",
          referenceImageCount: getTaskReferenceImages(task).length,
          fallbackUsed: true,
          message,
        }),
      };
    }

    if (imageOptions.allowSourceFallback !== false && isImageTaskSourceFallbackError(error)) {
      const fallbackTimeoutMs = resolveImageTaskFallbackTimeoutMs();
      const isTimeout = isImageTaskTimeoutError(error);
      const fallback = await resolveSourceFallback(task, message);
      if (!fallback.ok) {
        return { imageUrls: [], taskResult: fallback.taskResult };
      }
      const fallbackUrl = fallback.url;
      await recordExecutionLog({
        scope: "openai/image",
        action: isTimeout ? "Image task timed out; using source image" : "Image task failed; using source image",
        status: "info",
        message: isTimeout
          ? `${task.label} exceeded ${Math.round(fallbackTimeoutMs / 1000)} seconds, so the original source image is used for this slot.`
          : `${task.label} image provider failed temporarily, so the original source image is used for this slot: ${message}`,
        details: {
          label: task.label,
          mode: task.mode,
          kind: task.kind,
          fallbackUrl: task.url,
          outputUrl: fallbackUrl,
          ...(isTimeout ? { timeoutMs: fallbackTimeoutMs } : { error: message }),
        },
      });
      return {
        imageUrls: [fallbackUrl],
        taskResult: makeTaskGenerationResult(task, "completed", {
          endpointPath: appConfig.openaiImageEndpoint === "images" ? "images/edits" : "responses",
          referenceImageCount: getTaskReferenceImages(task).length,
          fallbackUsed: true,
          message,
        }),
      };
    }

    await recordExecutionLog({
      scope: "openai/image",
      action: "Image task failed",
      status: "error",
      message,
      details: {
        label: task.label,
        mode: task.mode,
        kind: task.kind,
      },
    });
    return {
      imageUrls: [],
      failedTask: `${task.label}: ${message}`,
      taskResult: makeTaskGenerationResult(task, "failed", {
        endpointPath: appConfig.openaiImageEndpoint === "images" ? "images/edits" : "responses",
        referenceImageCount: getTaskReferenceImages(task).length,
        fallbackUsed: false,
        message,
      }),
    };
  }
}

async function runImageProviderTask(taskPrompt: string, task: SourceImageTask, imageOptions: ImageGenerationOptions) {
  if (task.provider === "comfyui_klein" && isComfyUiKleinConfigured()) {
    return runComfyUiKleinImageTask({ prompt: taskPrompt, task });
  }

  if (isStrictDualReferenceTask(task) && appConfig.openaiImageEndpoint !== "images") {
    throw new Error("Strict viral image imitation requires OPENAI_IMAGE_ENDPOINT=images so reference images are sent through /images/edits.");
  }

  if (!isImageProviderConfigured()) {
    throw new Error("OPENAI_IMAGE_API_KEY or OPENAI_API_KEY is not configured.");
  }

  return appConfig.openaiImageEndpoint === "images"
    ? callImagesApi(taskPrompt, 1, imageOptions, getTaskReferenceImages(task), task)
    : callResponsesImageTool(taskPrompt, 1, imageOptions);
}

function getTaskReferenceImages(task: SourceImageTask) {
  return [task.url, ...(task.referenceUrls || [])].filter(Boolean);
}

function isStrictDualReferenceTask(task: SourceImageTask) {
  return task.referencePolicy === "strict_dual_reference";
}

function makeTaskGenerationResult(
  task: SourceImageTask,
  status: ImageTaskGenerationResult["status"],
  patch: Omit<Partial<ImageTaskGenerationResult>, "taskId" | "taskLabel" | "status">,
): ImageTaskGenerationResult {
  return {
    taskId: task.id,
    taskLabel: task.label,
    status,
    referenceImageCount: patch.referenceImageCount || 0,
    expectedReferenceImageCount: isStrictDualReferenceTask(task) ? 2 : patch.expectedReferenceImageCount,
    fallbackUsed: patch.fallbackUsed === true,
    endpointPath: patch.endpointPath,
    message: patch.message,
  };
}

function resolveTaskEndpointPath(task: SourceImageTask): ImageTaskGenerationResult["endpointPath"] {
  if (task.provider === "comfyui_klein" && isComfyUiKleinConfigured()) return "comfyui_klein";
  if (appConfig.openaiImageEndpoint !== "images") return "responses";
  const profile = openaiImageRouteConfig(resolveActiveStandardImagesApiRoute()).profile;
  if (profile === "tuzi_async") return "videos";
  if (profile === "lingsuan_async") return "images/generations/async";
  return profile === "toapis_async" ? "images/generations" : "images/edits";
}

async function recordStrictTaskNeedsReview(task: SourceImageTask, message: string, action: string) {
  const result = makeTaskGenerationResult(task, "needs_review", {
    endpointPath: resolveTaskEndpointPath(task),
    referenceImageCount: getTaskReferenceImages(task).length,
    fallbackUsed: false,
    message,
  });
  await recordExecutionLog({
    scope: "openai/image",
    action,
    status: "info",
    message: `${task.label} was saved for manual review instead of falling back to a non-viral-style image: ${message}`,
    details: {
      taskId: task.id,
      taskLabel: task.label,
      referencePolicy: task.referencePolicy || "best_effort",
      endpointPath: result.endpointPath || "unknown",
      referenceImageCount: result.referenceImageCount,
      expectedReferenceImageCount: result.expectedReferenceImageCount || 0,
      fallbackUsed: false,
      strategyKey: task.strategyKey || null,
    },
  });
  return result;
}

async function recordKeepTaskNeedsReview(task: SourceImageTask, message: string) {
  const result = makeTaskGenerationResult(task, "needs_review", {
    referenceImageCount: 1,
    fallbackUsed: false,
    message,
  });
  await recordExecutionLog({
    scope: "openai/image",
    action: "Keep source image needs review",
    status: "error",
    message: `${task.label} was not saved because the source image could not be normalized into browser-readable media: ${message}`,
    details: {
      taskId: task.id,
      taskLabel: task.label,
      sourceUrl: task.url,
      sourceKind: task.kind,
      fallbackUsed: false,
    },
  });
  return result;
}

async function resolveSourceFallback(task: SourceImageTask, providerMessage: string) {
  try {
    return { ok: true, url: await resolveDirectSourceImageUrl(task.url) } as const;
  } catch (error) {
    const sourceMessage = compactError(error);
    return {
      ok: false,
      taskResult: await recordKeepTaskNeedsReview(
        task,
        `Image provider fallback was required (${providerMessage}), but the source image was also unusable (${sourceMessage}).`,
      ),
    } as const;
  }
}

function shouldFallbackComfyUiKleinTask(task: SourceImageTask) {
  return task.provider === "comfyui_klein" && isComfyUiKleinConfigured() && appConfig.comfyUiKleinFailurePolicy === "fallback_source";
}

async function callResponsesImageTool(prompt: string, count: number, options: ImageGenerationOptions) {
  return runWithConcurrencyPool("image", () => callResponsesImageToolInPool(prompt, count, options));
}

async function callResponsesImageToolInPool(prompt: string, count: number, options: ImageGenerationOptions) {
  const startedAt = Date.now();
  const sizeConstrainedPrompt = buildImageSizeConstrainedPrompt(prompt, options.size);
  await recordExecutionLog({
    scope: "openai/image",
    action: "Request Responses image tool",
    status: "running",
    message: "Preparing to generate images through the image_generation tool",
    details: {
      model: options.model ?? appConfig.openaiImageModel,
      count,
      promptLength: sizeConstrainedPrompt.length,
      size: options.size,
      quality: options.quality,
    },
  });
  const response = await fetchWithTimeout(openaiImageUrl("responses"), {
    method: "POST",
    headers: openaiImageHeaders(),
    body: JSON.stringify({
      model: appConfig.openaiTextModel,
      input: sizeConstrainedPrompt,
      tools: [
        {
          type: "image_generation",
          model: options.model ?? appConfig.openaiImageModel,
          size: options.size,
        },
      ],
      tool_choice: { type: "image_generation" },
    }),
  });

  if (!response.ok) {
    const body = await response.text();
    const providerError = toImageProviderHttpError("Responses image tool", response.status, body);
    await recordExecutionLog({
      scope: "openai/image",
      action: "Responses image tool failed",
      status: "error",
      message: compactError(providerError.message),
      durationMs: Date.now() - startedAt,
      details: {
        status: response.status,
        model: options.model ?? appConfig.openaiImageModel,
      },
    });
    throw providerError;
  }

  const data = await readJsonResponse<ResponsesImageResponse>(response, "Responses image tool");
  const base64Images = (data.output || [])
    .filter((item) => item.type === "image_generation_call" && typeof item.result === "string")
    .map((item) => item.result as string)
    .slice(0, count);

  const imageUrls = await saveBase64Images(base64Images, options);
  await recordExecutionLog({
    scope: "openai/image",
    action: "Responses image tool completed",
    status: "success",
    message: `Image tool returned ${imageUrls.length} local images.`,
    durationMs: Date.now() - startedAt,
    details: {
      imageCount: imageUrls.length,
      model: options.model ?? appConfig.openaiImageModel,
    },
  });
  return imageUrls;
}

async function callImagesApi(
  prompt: string,
  count: number,
  options: ImageGenerationOptions,
  referenceImages: string[] = [],
  task?: SourceImageTask,
  asyncTask?: AsyncImageTaskControl,
) {
  return runWithConcurrencyPool("image", () => callImagesApiInPool(prompt, count, options, referenceImages, task, asyncTask));
}

async function callImagesApiInPool(
  prompt: string,
  count: number,
  options: ImageGenerationOptions,
  referenceImages: string[] = [],
  task?: SourceImageTask,
  asyncTask?: AsyncImageTaskControl,
) {
  if (referenceImages.length > 16) throw new Error(`Images API accepts at most 16 reference images; received ${referenceImages.length}.`);
  const startedAt = Date.now();
  const initialRoute = asyncTask?.resumeTaskRoute || (options.model !== undefined || options.toApisRequestFormat !== undefined ? "primary" : resolveActiveStandardImagesApiRoute());
  const initialProfile = openaiImageRouteConfig(initialRoute).profile;
  if (asyncTask?.resumeTaskId) {
    const acceptedProfile = isTuziTaskReceipt(asyncTask.resumeTaskId) ? "tuzi_async"
      : asyncTask.resumeTaskId.startsWith("imgtask_") ? "lingsuan_async" : "toapis_async";
    if (initialProfile !== acceptedProfile) {
      throw toAcceptedImageProviderError(`Accepted image task ${asyncTask.resumeTaskId} cannot resume because route ${initialRoute} no longer uses ${acceptedProfile}.`);
    }
  }
  if (initialProfile === "toapis_async" && !asyncTask?.resumeTaskId && !options.ratio && !options.resolution) {
    buildToApisGenerationBody({ model: options.model ?? openaiImageRouteConfig(initialRoute).model, requestFormat: options.toApisRequestFormat ?? openaiImageRouteConfig(initialRoute).toApisRequestFormat, prompt, count, requestedSize: options.size, background: options.background, outputFormat: options.outputFormat });
  }
  const preparedByTransport = new Map<boolean, PreparedReferenceImages>();
  const strictDual = task && isStrictDualReferenceTask(task);
  const prepareForRoute = async (route: OpenaiImageApiRoute) => {
    if (asyncTask?.resumeTaskId) return makeResumedTaskReferences(referenceImages);
    const routeConfig = openaiImageRouteConfig(route);
    const direct = supportsDirectOssReferences(routeConfig);
    let prepared = preparedByTransport.get(direct);
    if (!prepared) {
      prepared = await prepareReferenceImages(referenceImages, options.size, options.strictReferencePreparation === true, direct);
      preparedByTransport.set(direct, prepared);
    }
    const usableCount = routeConfig.profile === "toapis_async"
      ? prepared.entries.length
      : prepared.files.length + prepared.entries.filter((entry) => entry.directUrl).length;
    if (strictDual && (referenceImages.length !== 2 || usableCount !== 2)) {
      throw new Error(`Strict viral image imitation requires exactly 2 prepared reference images; prepared ${usableCount}/${referenceImages.length}.`);
    }
    if (options.strictReferencePreparation && usableCount !== referenceImages.length) {
      throw new Error(`GPT-Image-2 prepared ${usableCount}/${referenceImages.length} reference images.`);
    }
    return prepared;
  };
  let data: ImagesApiResponse;
  try {
    const preparedReferences = await prepareForRoute(initialRoute);
    const endpointPath = resolveImagesEndpointPath(initialProfile, preparedReferences);
    await recordExecutionLog({
      scope: "openai/image",
      action: "Request Images API",
      status: "running",
      message: `Preparing to generate images through ${endpointPath}`,
      details: {
        model: options.model ?? openaiImageRouteConfig(initialRoute).model,
        count,
        promptLength: prompt.length,
        endpointPath,
        profile: initialProfile,
        transport: IMAGE_PROVIDER_CAPABILITIES[initialProfile].transport,
        taskId: task?.id || null,
        taskLabel: task?.label || null,
        referencePolicy: task?.referencePolicy || "best_effort",
        referenceImageCount: preparedReferences.values.length,
        preparedReferenceFileCount: preparedReferences.files.length,
        directReferenceUrlCount: preparedReferences.entries.filter((entry) => entry.directUrl).length,
        expectedReferenceImageCount: strictDual ? 2 : referenceImages.length,
        localReferenceCount: preparedReferences.localCount,
        remoteReferenceCount: preparedReferences.remoteCount,
        encodedReferenceCount: preparedReferences.encodedCount,
        referenceMode: preparedReferences.mode,
        size: options.size,
        quality: options.quality,
      },
    });
    data = await requestSingleStandardImagesApiWithRetry(initialRoute, prompt, count, startedAt, options, preparedReferences, endpointPath, asyncTask, prepareForRoute);
  } finally {
    await Promise.all(Array.from(preparedByTransport.values(), cleanupPreparedReferenceImages));
  }
  const base64Images = (data.data || []).map((item) => item.b64_json).filter((item): item is string => Boolean(item));
  const remoteUrls = (data.data || []).map((item) => item.url).filter((item): item is string => Boolean(item));
  let imageUrls: string[];
  try {
    imageUrls = [...(await saveBase64Images(base64Images, options)), ...(await materializeGeneratedImageUrls(remoteUrls, options))].slice(0, count);
  } catch (error) {
    if (!data.taskReceipt) throw error;
    if (asyncTask?.returnPendingOnTimeout && isImageNetworkUnavailableError(error)) {
      throw new ImageProviderTaskPendingError({ ...data.taskReceipt, waitingForNetwork: true }, "Image result download interrupted; will query the original task again.");
    }
    throw toAcceptedImageProviderError(`Completed image task could not be saved: ${redactImageProviderMessage(compactError(error))}`);
  }
  await recordExecutionLog({
    scope: "openai/image",
    action: "Images API completed",
    status: "success",
    message: `Images API returned ${imageUrls.length} images.`,
    durationMs: Date.now() - startedAt,
    details: {
      imageCount: imageUrls.length,
      model: options.model ?? openaiImageRouteConfig(activeStandardImagesApiRoute).model,
      size: options.size,
      quality: options.quality,
    },
  });
  return imageUrls;
}

function resolveImagesEndpointPath(profile: ImageProviderProfile, references: PreparedReferenceImages): ImagesApiEndpoint {
  if (profile === "tuzi_async") return "videos";
  if (profile === "lingsuan_async") return "images/generations/async";
  if (profile === "toapis_async") return "images/generations";
  return references.files.length || references.entries.some((entry) => entry.directUrl) ? "images/edits" : "images/generations";
}

async function requestSingleStandardImagesApiWithRetry(
  route: OpenaiImageApiRoute,
  prompt: string,
  count: number,
  startedAt: number,
  options: ImageGenerationOptions,
  referenceImages: PreparedReferenceImages,
  endpointPath: ImagesApiEndpoint,
  asyncTask: AsyncImageTaskControl | undefined,
  prepareForRoute: (route: OpenaiImageApiRoute) => Promise<PreparedReferenceImages>,
): Promise<ImagesApiResponse> {
  const triedRoutes = new Set<OpenaiImageApiRoute>();

  while (true) {
    try {
      const response = await requestSingleStandardImagesApiWithRetryForRoute(route, prompt, count, Date.now(), options, referenceImages, endpointPath, asyncTask);
      if (options.model === undefined && options.toApisRequestFormat === undefined) activeStandardImagesApiRoute = route;
      return response;
    } catch (error) {
      triedRoutes.add(route);
      if (asyncTask?.submission || asyncTask?.resumeTaskId) throw error;
      if (options.model !== undefined || options.toApisRequestFormat !== undefined) throw error;
      const nextRoute = resolveNextStandardImagesApiRoute(route, triedRoutes, error);
      if (!nextRoute) {
        restorePrimaryStandardImagesApiRouteAfterBackupFailure(route, error);
        throw error;
      }

      await recordExecutionLog({
        scope: "openai/image",
        action: nextRoute === "backup" ? "Images API failover to backup" : "Images API failover to primary",
        status: "info",
        message:
          nextRoute === "backup"
            ? "Primary image API failed, so the next image request attempt will use the backup image API."
            : "Backup image API failed, so the next image request attempt will use the primary image API.",
        durationMs: Date.now() - startedAt,
        details: {
          failedRoute: route,
          nextRoute,
          endpointPath,
          error: compactError(error),
        },
      });

      activeStandardImagesApiRoute = nextRoute;
      route = nextRoute;
      referenceImages = await prepareForRoute(route);
      endpointPath = resolveImagesEndpointPath(openaiImageRouteConfig(route).profile, referenceImages);
    }
  }
}

async function requestSingleStandardImagesApiWithRetryForRoute(
  route: OpenaiImageApiRoute,
  prompt: string,
  count: number,
  startedAt: number,
  options: ImageGenerationOptions,
  referenceImages: PreparedReferenceImages,
  endpointPath: ImagesApiEndpoint,
  asyncTask?: AsyncImageTaskControl,
): Promise<ImagesApiResponse> {
  const routeConfig = openaiImageRouteConfig(route);
  const profile = routeConfig.profile;
  if (profile === "toapis_async") {
    return requestSingleToApisImagesApiForRoute(route, prompt, count, startedAt, options, referenceImages, asyncTask);
  }
  if (profile === "lingsuan_async" || profile === "tuzi_async") return requestAsyncImageTask(profile, route, prompt, count, startedAt, options, referenceImages, asyncTask);
  if (endpointPath === "images/generations/async" || endpointPath === "videos") throw new Error("Async image endpoint requires a task-based profile.");
  if (asyncTask?.submission) {
    const request = profile === "openai_json"
      ? await buildOpenAiJsonRequest(route, prompt, count, options, referenceImages.files, Boolean(options.quality), referenceImages.entries)
      : await buildStandardImagesApiRequest(route, buildImageSizeConstrainedPrompt(prompt, options.size), count, options, referenceImages.files, Boolean(options.quality), endpointPath === "images/edits");
    return requestTrackedCanvasImage(openaiImageUrl(endpointPath, route), request, route, asyncTask.submission,
      profile === "openai_json" ? (response, body) => parseOpenAiJsonImageResponse(body, response.headers.get("content-type") || "") : undefined,
      true);
  }
  if (profile === "openai_json") {
    return requestSingleOpenAiJsonImageForRoute(route, prompt, count, startedAt, options, referenceImages, endpointPath);
  }

  const sizeConstrainedPrompt = buildImageSizeConstrainedPrompt(prompt, options.size);
  let lastError = "";
  let lastProviderError: ImageProviderError | undefined;
  let sendQuality = Boolean(options.quality);
  let sendInputFidelity = endpointPath === "images/edits";
  const deadline = startedAt + imageRequestTimeoutMs;

  for (let attempt = 1; attempt <= maxImageAttempts; attempt += 1) {
    let responseResult: Awaited<ReturnType<typeof fetchOpenAiImageSse>>;
    try {
      responseResult = await fetchOpenAiImageSse(
        openaiImageUrl(endpointPath, route),
        await buildStandardImagesApiRequest(route, sizeConstrainedPrompt, count, options, referenceImages.files, sendQuality, sendInputFidelity),
        getRemainingTimeoutMs(deadline),
        fetchImageTransport,
      );
    } catch (error) {
      lastProviderError = toImageProviderTransportError(error);
      lastError = lastProviderError.message;
      const isTimeout = /request timed out|timed out after|time-?out|timeout|abort/i.test(lastError);
      const shouldRetryTransport = attempt < maxImageAttempts && hasRetryWindow(deadline) && isStandardImagesApiFailoverError(error);
      await recordExecutionLog({
        scope: "openai/image",
        action: shouldRetryTransport ? (isTimeout ? "Images API request timeout retry" : "Images API SSE retry queued") : isTimeout ? "Images API request timed out" : "Images API SSE failed",
        status: shouldRetryTransport ? "info" : "error",
        message: shouldRetryTransport ? `${lastError}; retrying ${attempt + 1}/${maxImageAttempts}.` : lastError,
        durationMs: Date.now() - startedAt,
        details: {
          status: 0,
          model: routeConfig.model,
          route,
          endpointPath,
          transport: "sse",
          attempt,
          size: options.size,
          quality: sendQuality ? options.quality : "omitted",
          referenceMode: referenceImages.mode,
        },
      });
      if (!shouldRetryTransport) throw lastProviderError;
      await sleepWithinDeadline(getImageRetryDelayMs(attempt), deadline);
      continue;
    }

    const { response } = responseResult;
    if (response.ok && responseResult.stream) {
      await recordExecutionLog({
        scope: "openai/image",
        action: "Images API SSE completed",
        status: "success",
        message: "OpenAI-compatible image SSE completed with a final image.",
        durationMs: Date.now() - startedAt,
        details: {
          model: routeConfig.model,
          route,
          endpointPath,
          transport: "sse",
          attempt,
          ...responseResult.stream.stats,
        },
      });
      return responseResult.stream.response;
    }

    const body = responseResult.body || "";

    lastProviderError = toImageProviderHttpError("OpenAI SSE image request", response.status, body);
    lastError = lastProviderError.message;
    const qualityRejected = sendQuality && isUnsupportedQualityError(response.status, body);
    const inputFidelityRejected = sendInputFidelity && isUnsupportedInputFidelityError(response.status, body);
    const uploadRejected = referenceImages.files.length > 0 && isImageUploadError(response.status, body);
    const shouldRetry = attempt < maxImageAttempts && hasRetryWindow(deadline) && isRetryableImageError(response.status, body);
    await recordExecutionLog({
      scope: "openai/image",
      action: inputFidelityRejected
        ? "Images edit fidelity parameter fallback"
        : uploadRejected
        ? "Images reference upload failed"
        : qualityRejected
        ? "Images quality parameter fallback"
        : shouldRetry
        ? "Images API retry queued"
        : "Images API failed",
      status: inputFidelityRejected || uploadRejected || qualityRejected || shouldRetry ? "info" : "error",
      message: inputFidelityRejected
        ? compactError(`${lastError}; retrying without input_fidelity.`)
        : qualityRejected
        ? compactError(`${lastError}; retrying without quality.`)
        : shouldRetry
        ? compactError(`${lastError}; retrying ${attempt + 1}/${maxImageAttempts}.`)
        : compactError(lastError),
      durationMs: Date.now() - startedAt,
      details: {
        status: response.status,
        model: routeConfig.model,
        route,
        endpointPath,
        attempt,
        size: options.size,
        quality: sendQuality ? options.quality : "omitted",
        referenceMode: referenceImages.mode,
      },
    });

    if (inputFidelityRejected) {
      sendInputFidelity = false;
      continue;
    }
    if (uploadRejected) throw lastProviderError;
    if (qualityRejected) {
      sendQuality = false;
      continue;
    }
    if (!shouldRetry) throw lastProviderError;
    await sleepWithinDeadline(getImageRetryDelayMs(attempt), deadline);
  }

  throw lastProviderError || new ImageProviderError(lastError || "OpenAI image request failed.", {
    category: "provider",
    retryable: false,
    failoverAllowed: true,
  });
}

async function requestSingleOpenAiJsonImageForRoute(
  route: OpenaiImageApiRoute,
  prompt: string,
  count: number,
  startedAt: number,
  options: ImageGenerationOptions,
  referenceImages: PreparedReferenceImages,
  endpointPath: "images/edits" | "images/generations",
): Promise<ImagesApiResponse> {
  const routeConfig = openaiImageRouteConfig(route);
  const deadline = startedAt + imageRequestTimeoutMs;
  let sendQuality = Boolean(options.quality);
  let lastError: ImageProviderError | undefined;

  for (let attempt = 1; attempt <= maxImageAttempts; attempt += 1) {
    let response: Response;
    try {
      response = await fetchWithTimeout(
        openaiImageUrl(endpointPath, route),
        await buildOpenAiJsonRequest(route, prompt, count, options, referenceImages.files, sendQuality, referenceImages.entries),
        getRemainingTimeoutMs(deadline),
      );
    } catch (error) {
      const providerError = toImageProviderTransportError(error);
      lastError = providerError;
      const shouldRetry = providerError.retryable && attempt < maxImageAttempts && hasRetryWindow(deadline);
      if (!shouldRetry) throw providerError;
      await sleepWithinDeadline(getImageRetryDelayMs(attempt), deadline);
      continue;
    }

    const body = await response.text();
    if (response.ok) {
      const parsed = parseOpenAiJsonImageResponse(body, response.headers.get("content-type") || "");
      await recordExecutionLog({
        scope: "openai/image",
        action: "Images API JSON completed",
        status: "success",
        message: "OpenAI-compatible JSON image request completed with a final image.",
        durationMs: Date.now() - startedAt,
        details: {
          model: routeConfig.model,
          route,
          endpointPath,
          profile: routeConfig.profile,
          attempt,
          size: options.size,
          quality: sendQuality ? options.quality : "omitted",
        },
      });
      return parsed;
    }

    const qualityRejected = sendQuality && isUnsupportedQualityError(response.status, body);
    const providerError = toImageProviderHttpError("OpenAI JSON image request", response.status, body);
    lastError = providerError;
    const shouldRetry = providerError.retryable && attempt < maxImageAttempts && hasRetryWindow(deadline);
    await recordExecutionLog({
      scope: "openai/image",
      action: qualityRejected ? "Images JSON quality parameter fallback" : shouldRetry ? "Images JSON retry queued" : "Images JSON failed",
      status: qualityRejected || shouldRetry ? "info" : "error",
      message: qualityRejected
        ? `OpenAI JSON image request rejected quality; retrying without it.`
        : shouldRetry
          ? `${providerError.message}; retrying ${attempt + 1}/${maxImageAttempts}.`
          : providerError.message,
      durationMs: Date.now() - startedAt,
      details: {
        status: response.status,
        model: routeConfig.model,
        route,
        endpointPath,
        profile: routeConfig.profile,
        attempt,
        size: options.size,
        quality: sendQuality ? options.quality : "omitted",
      },
    });
    if (qualityRejected) {
      sendQuality = false;
      continue;
    }
    if (!shouldRetry) throw providerError;
    await sleepWithinDeadline(getImageRetryDelayMs(attempt), deadline);
  }

  throw lastError || new ImageProviderError("OpenAI JSON image request failed.", {
    category: "provider",
    retryable: false,
    failoverAllowed: true,
  });
}

async function buildOpenAiJsonRequest(
  route: OpenaiImageApiRoute,
  prompt: string,
  count: number,
  options: ImageGenerationOptions,
  referenceImages: PreparedReferenceImage[],
  sendQuality: boolean,
  referenceEntries: PreparedReferenceEntry[] = [],
): Promise<RequestInit> {
  const routeConfig = openaiImageRouteConfig(route);
  const fields = buildOpenAiJsonGenerationBody({
    model: options.model ?? routeConfig.model,
    prompt,
    size: options.size,
    quality: sendQuality ? options.quality : undefined,
    count,
  });
  if (referenceEntries.some((entry) => entry.directUrl)) {
    const images = await buildJsonImageReferences(referenceEntries);
    return {
      method: "POST",
      headers: openaiImageHeaders(true, route),
      body: JSON.stringify({ ...fields, images }),
    };
  }
  if (!referenceImages.length) {
    return {
      method: "POST",
      headers: openaiImageHeaders(true, route),
      body: JSON.stringify(fields),
    };
  }

  const form = new FormData();
  form.append("model", fields.model);
  form.append("prompt", fields.prompt);
  form.append("n", String(fields.n));
  form.append("size", fields.size);
  if (fields.quality) form.append("quality", fields.quality);
  for (const referenceImage of referenceImages) {
    const file = await readFile(referenceImage.filePath);
    form.append("image[]", new Blob([new Uint8Array(file)], { type: referenceImage.mimeType }), referenceImage.fileName);
  }
  return {
    method: "POST",
    headers: openaiImageHeaders(false, route),
    body: form,
  };
}

async function buildJsonImageReferences(entries: PreparedReferenceEntry[]) {
  const images: { image_url: string }[] = [];
  for (const entry of entries) {
    if (entry.directUrl) images.push({ image_url: entry.source });
    else if (entry.file) {
      const bytes = await readFile(entry.file.filePath);
      images.push({ image_url: `data:${entry.file.mimeType};base64,${bytes.toString("base64")}` });
    }
  }
  return images;
}

async function buildTuziImageRequest(fields: ReturnType<typeof buildOpenAiJsonGenerationBody>, references: PreparedReferenceImage[], route: OpenaiImageApiRoute): Promise<RequestInit> {
  if (!references.length) return {
    method: "POST", headers: openaiImageHeaders(true, route), body: JSON.stringify({ ...fields, response_format: "url" }),
  };
  const form = new FormData();
  form.append("model", fields.model);
  form.append("prompt", fields.prompt);
  form.append("size", fields.size);
  if (fields.quality) form.append("quality", fields.quality);
  form.append("response_format", "url");
  for (const reference of references) {
    const bytes = await readFile(reference.filePath);
    form.append("input_reference", new Blob([new Uint8Array(bytes)], { type: reference.mimeType }), reference.fileName);
  }
  return { method: "POST", headers: openaiImageHeaders(false, route), body: form };
}

async function requestAsyncImageTask(
  profile: "lingsuan_async" | "tuzi_async",
  route: OpenaiImageApiRoute,
  prompt: string,
  count: number,
  startedAt: number,
  options: ImageGenerationOptions,
  referenceImages: PreparedReferenceImages,
  asyncTask?: AsyncImageTaskControl,
): Promise<ImagesApiResponse> {
  const { baseUrl, model } = openaiImageRouteConfig(route);
  const tuzi = profile === "tuzi_async";
  const provider = tuzi ? "Tuzi" : "LingSuan";
  if (tuzi && baseUrl !== "https://api.tu-zi.com/v1") {
    throw new ImageProviderError("Tuzi async requires https://api.tu-zi.com/v1.", { category: "input", retryable: false, failoverAllowed: false });
  }
  if (!tuzi) {
    const endpoint = URL.parse(baseUrl);
    if (endpoint?.protocol !== "https:" || endpoint.username || endpoint.password || endpoint.search || endpoint.hash) {
      throw new ImageProviderError("LingSuan async requires an HTTPS base URL without credentials, query parameters or fragments.", { category: "input", retryable: false, failoverAllowed: false });
    }
  }
  if (tuzi && count !== 1 && !asyncTask?.resumeTaskId) {
    throw new ImageProviderError("兔子异步生图每个任务仅支持 1 张输出。", { category: "input", retryable: false, failoverAllowed: false });
  }
  type Task = TuziImageTask & Parameters<typeof requireLingSuanTaskId>[0];
  const parseTask = (response: Response, body: string, action: string): Task => {
    const task = parseJsonResponse<Task & { data?: Task }>(body, response, `${provider} ${action}`);
    return tuzi ? getTuziTask(task) : task;
  };
  const deadline = startedAt + imageRequestTimeoutMs;
  let taskId = asyncTask?.resumeTaskId;
  const signal = asyncTask?.submission?.signal;
  const logQueryRetry = (id: string, reason: string) => recordExecutionLog({
    scope: "openai/image", action: `${provider} image status retry queued`, status: "info",
    message: reason, details: { taskId: id, route },
  });
  const io = {
    redactError: redactImageProviderMessage,
    submit: async () => {
      const fields = buildOpenAiJsonGenerationBody({ model: options.model ?? model, prompt, count, size: options.size, quality: options.quality });
      const url = openaiImageUrl(tuzi ? "videos" : "images/generations/async", route);
      const images = tuzi ? [] : await buildJsonImageReferences(referenceImages.entries);
      const request = tuzi ? await buildTuziImageRequest(fields, referenceImages.files, route)
        : { method: "POST", headers: openaiImageHeaders(true, route), body: JSON.stringify(images.length ? { ...fields, images } : fields) };
      const parse = (response: Response, body: string) => {
        const task = parseTask(response, body, "async submission");
        if (tuzi) requireTuziTaskId(task);
        else requireLingSuanTaskId(task);
        return task;
      };
      if (asyncTask?.submission) return requestTrackedCanvasImage(url, request, route, asyncTask.submission, parse);
      try {
        const response = await fetchImageTransport(url, { ...request, redirect: "error", signal: AbortSignal.timeout(getRemainingTimeoutMs(deadline)) });
        const body = await response.text();
        if (!response.ok) throw toImageProviderHttpError(`${provider} async submission`, response.status, body);
        return parse(response, body);
      } catch (error) {
        throw new ImageProviderError(`${provider} async submission did not return a usable receipt: ${redactImageProviderMessage(compactError(error))}`, {
          category: "provider", retryable: false, failoverAllowed: false, cause: error,
        });
      }
    },
    query: async (id: string) => {
      const lookupId = tuzi ? tuziTaskLookupId(id) : requireLingSuanTaskId({ task_id: id });
      const endpoint = tuzi ? "videos" : "images/tasks";
      const timeout = AbortSignal.timeout(getRemainingTimeoutMs(deadline, 15_000));
      let response: Response;
      let body: string;
      try {
        response = await fetchImageTransport(openaiImageUrl(`${endpoint}/${encodeURIComponent(lookupId)}`, route), {
          headers: openaiImageHeaders(false, route), redirect: "error", signal: signal ? AbortSignal.any([timeout, signal]) : timeout,
        });
        body = await response.text();
      } catch (error) {
        if (signal?.aborted) throw error;
        await logQueryRetry(id, "Status request interrupted; keeping the original task ID.");
        return undefined;
      }
      if (response.status === 429 || response.status >= 500) {
        await logQueryRetry(id, `Status request returned HTTP ${response.status}; keeping the original task ID.`);
        return undefined;
      }
      if (response.status === 404 || response.status === 410) {
        await io.save(id, "failed");
        throw toAcceptedImageProviderError(`${provider} task not found or expired (HTTP ${response.status}).`);
      }
      if (!response.ok) throw toAcceptedImageProviderError(toImageProviderHttpError(`${provider} image status`, response.status, body).message);
      return parseTask(response, body, "image status");
    },
    save: async (id: string, status: string) => {
      taskId = id;
      await asyncTask?.onTaskUpdate?.({ taskId: id, route, status });
    },
  };
  try {
    while (true) {
      const step = await (tuzi ? runTuziStep(taskId, io) : runLingSuanStep(taskId, io));
      const receipt = { taskId: step.taskId, route, status: step.status };
      if (step.images) return { ...step.images, taskReceipt: receipt };
      if (asyncTask?.returnPendingOnTimeout) {
        throw new ImageProviderTaskPendingError(receipt, `${provider} task is pending; status checks will resume without resubmission.`);
      }
      if (!hasRetryWindow(deadline)) throw toAcceptedImageProviderError(`${provider} image task ${step.taskId} is still processing.`, "timeout");
      await sleepWithinDeadline(toApisPollIntervalMs, deadline);
    }
  } catch (error) {
    if (!taskId || signal?.aborted || error instanceof ImageProviderTaskPendingError || error instanceof ImageProviderError && error.taskAccepted) throw error;
    throw toAcceptedImageProviderError(`${provider} accepted task could not be queried: ${redactImageProviderMessage(compactError(error))}`);
  }
}

async function requestSingleToApisImagesApiForRoute(
  route: OpenaiImageApiRoute,
  prompt: string,
  count: number,
  startedAt: number,
  options: ImageGenerationOptions,
  referenceImages: PreparedReferenceImages,
  asyncTask?: AsyncImageTaskControl,
): Promise<ImagesApiResponse> {
  const routeConfig = openaiImageRouteConfig(route);
  const deadline = startedAt + imageRequestTimeoutMs;
  if (asyncTask?.resumeTaskId) {
    const taskId = asyncTask.resumeTaskId;
    const status = normalizeToApisResumeStatus(asyncTask.resumeStatus);
    await recordExecutionLog({
      scope: "openai/image",
      action: "ToAPIs image task resumed",
      status: "running",
      message: "Resuming an accepted ToAPIs image task without submitting a new generation.",
      durationMs: Date.now() - startedAt,
      details: { taskId, route, status },
    });
    await asyncTask.onTaskUpdate?.({ taskId, route, status });
    return pollToApisImageTask(route, taskId, { id: taskId, status }, startedAt, asyncTask, true);
  }
  const requestBody = buildToApisGenerationBody({
    model: options.model ?? routeConfig.model,
    requestFormat: options.toApisRequestFormat ?? routeConfig.toApisRequestFormat,
    prompt,
    requestedSize: options.size,
    ratio: options.ratio,
    resolution: options.resolution,
    quality: options.quality,
    count,
    outputFormat: options.outputFormat,
    outputCompression: options.outputCompression,
    background: options.background,
  });
  const referenceUrls = await prepareToApisReferenceUrls(route, referenceImages, deadline);
  if (referenceUrls.length) {
    if ("reference_images" in requestBody) requestBody.reference_images = referenceUrls;
    else requestBody.image_urls = referenceUrls;
  }
  if (asyncTask?.submission) {
    const { task, taskId } = await requestTrackedCanvasImage(openaiImageUrl("images/generations", route), {
      method: "POST", headers: openaiImageHeaders(true, route), body: JSON.stringify(requestBody),
    }, route, asyncTask.submission, (response, body) => {
      const task = parseJsonResponse<ToApisImageTask>(body, response, "ToAPIs image submission");
      return { task, taskId: requireToApisTaskId(task) };
    });
    const status = normalizeToApisPendingStatus(task.status);
    await asyncTask.onTaskUpdate?.({ taskId, route, status });
    if (shouldReturnPendingAfterToApisAcceptance(status, asyncTask.returnPendingAfterAcceptance === true)) {
      return throwOrPreservePendingToApisTask(taskId, route, status, asyncTask);
    }
    return pollToApisImageTask(route, taskId, { ...task, status }, startedAt, asyncTask, false);
  }
  let task: ToApisImageTask | undefined;
  let lastError = "";
  let lastProviderError: ImageProviderError | undefined;

  for (let attempt = 1; attempt <= maxImageAttempts; attempt += 1) {
    let response: Response;
    try {
      response = await fetchWithTimeout(
        openaiImageUrl("images/generations", route),
        {
          method: "POST",
          headers: openaiImageHeaders(true, route),
          body: JSON.stringify(requestBody),
        },
        getRemainingTimeoutMs(deadline),
      );
    } catch (error) {
      lastProviderError = toImageProviderTransportError(error);
      lastError = lastProviderError.message;
      const shouldRetry = lastProviderError.retryable && attempt < maxImageAttempts && hasRetryWindow(deadline);
      if (!shouldRetry) throw lastProviderError;
      await sleepWithinDeadline(getImageRetryDelayMs(attempt), deadline);
      continue;
    }
    const body = await response.text();
    if (response.ok) {
      try {
        task = parseJsonResponse<ToApisImageTask>(body, response, "ToAPIs image submission");
      } catch (error) {
        throw new ImageProviderError("ToAPIs image submission returned an invalid response.", {
          category: "provider",
          retryable: false,
          failoverAllowed: true,
          cause: error,
        });
      }
      break;
    }

    lastProviderError = toImageProviderHttpError(`ToAPIs image submission (${requestBody.model}, ${options.resolution || "pixels"} ${options.ratio || requestBody.size}, size=${requestBody.size})`, response.status, body);
    lastError = lastProviderError.message;
    const shouldRetry = lastProviderError.retryable && attempt < maxImageAttempts && hasRetryWindow(deadline);
    await recordExecutionLog({
      scope: "openai/image",
      action: shouldRetry ? "ToAPIs image submission retry queued" : "ToAPIs image submission failed",
      status: shouldRetry ? "info" : "error",
      message: shouldRetry ? compactError(`${lastError}; retrying ${attempt + 1}/${maxImageAttempts}.`) : compactError(lastError),
      durationMs: Date.now() - startedAt,
      details: {
        status: response.status,
        model: requestBody.model,
        route,
        attempt,
        size: requestBody.size,
        ...("resolution" in requestBody ? { resolution: requestBody.resolution } : {}),
        referenceImageCount: referenceUrls.length,
      },
    });
    if (!shouldRetry) throw lastProviderError;
    const retryDelayMs = parseRetryAfterMs(response.headers.get("retry-after")) || getImageRetryDelayMs(attempt);
    await sleepWithinDeadline(retryDelayMs, deadline);
  }

  if (!task) {
    throw lastProviderError || new ImageProviderError(lastError || "ToAPIs image submission failed without a response.", {
      category: "provider",
      retryable: false,
      failoverAllowed: true,
    });
  }
  let taskId: string;
  try {
    taskId = requireToApisTaskId(task);
  } catch (error) {
    throw new ImageProviderError("ToAPIs image submission did not include a task id.", {
      category: "provider",
      retryable: false,
      failoverAllowed: true,
      cause: error,
    });
  }
  await recordExecutionLog({
    scope: "openai/image",
    action: "ToAPIs image task submitted",
    status: "running",
    message: "ToAPIs accepted an asynchronous image task.",
    durationMs: Date.now() - startedAt,
    details: {
      taskId,
      route,
      model: requestBody.model,
      size: requestBody.size,
      ...("resolution" in requestBody ? { resolution: requestBody.resolution } : {}),
      referenceImageCount: referenceUrls.length,
    },
  });
  const status = normalizeToApisPendingStatus(task.status);
  await asyncTask?.onTaskUpdate?.({ taskId, route, status });
  if (shouldReturnPendingAfterToApisAcceptance(status, asyncTask?.returnPendingAfterAcceptance === true)) {
    return throwOrPreservePendingToApisTask(taskId, route, status, asyncTask);
  }
  return pollToApisImageTask(route, taskId, { ...task, status }, startedAt, asyncTask, false);
}

function requestTrackedCanvasImage<T>(url: string, request: RequestInit, route: OpenaiImageApiRoute, submission: CanvasImageSubmission, parse: (response: Response, body: string) => T, retryProviderHttp?: boolean): Promise<T>;
function requestTrackedCanvasImage(url: string, request: RequestInit, route: OpenaiImageApiRoute, submission: CanvasImageSubmission, parse?: (response: Response, body: string) => ImagesApiResponse, retryProviderHttp?: boolean): Promise<ImagesApiResponse>;
function requestTrackedCanvasImage<T>(
  url: string,
  request: RequestInit,
  route: OpenaiImageApiRoute,
  submission: CanvasImageSubmission,
  parse?: (response: Response, body: string) => T,
  retryProviderHttp = false,
) {
  const endpoint = new URL(url);
  const clientRequestId = randomUUID();
  const control: CanvasImageSubmission = {
    ...submission,
    request: {
      clientRequestId,
      providerHost: endpoint.host,
      endpointPath: endpoint.pathname.match(/\/(?:images\/(?:edits|generations(?:\/async)?)|videos)$/)?.[0],
    },
    getErrorCode: imageTransportDiagnosticCode,
  };
  return trackCanvasImageSubmission<T | ImagesApiResponse>(control, route, async (markResponse, markParsing) => {
    const providerError = async (label: string, status: number, body: string) => {
      const error = toImageProviderHttpError(label, status, body);
      await recordExecutionLog({
        scope: "openai/image",
        action: "Canvas image submission failed",
        status: "error",
        message: error.message,
        details: { status, route },
      });
      return error;
    };
    const fetchResponse = async (input: string | URL | Request, init?: RequestInit) => {
      const signal = submission.signal && init?.signal ? AbortSignal.any([submission.signal, init.signal]) : submission.signal || init?.signal;
      const headers = new Headers(init?.headers);
      headers.set("X-Client-Request-Id", clientRequestId);
      const response = await fetchImageTransport(input, { ...init, headers, redirect: "error", signal });
      await markResponse(response);
      return response;
    };
    if (!parse) {
      const result = await fetchOpenAiImageSse(url, request, imageRequestTimeoutMs, fetchResponse);
      if (result.stream) return result.stream.response;
      throw await providerError("OpenAI SSE image request", result.response.status, result.body || "");
    }
    const response = await fetchResponse(url, { ...request, signal: AbortSignal.timeout(imageRequestTimeoutMs) });
    const body = await response.text();
    if (!response.ok) throw await providerError("OpenAI JSON image request", response.status, body);
    markParsing();
    return parse(response, body);
  }, (error) => !(error instanceof ImageProviderError) && (isImageNetworkUnavailableError(error) || error instanceof Error && (error.name === "TimeoutError" || /request timed out|timed out after/i.test(error.message))),
  retryProviderHttp ? (error, attempt) => {
    if (!(error instanceof ImageProviderError)) return undefined;
    if (error.retryable && attempt < maxImageAttempts) return { delayMs: getImageRetryDelayMs(attempt) };
    return "failed";
  } : undefined);
}

async function pollToApisImageTask(
  route: OpenaiImageApiRoute,
  taskId: string,
  initialTask: ToApisImageTask,
  startedAt: number,
  asyncTask: AsyncImageTaskControl | undefined,
  resumed: boolean,
): Promise<ImagesApiResponse> {
  const deadline = startedAt + imageRequestTimeoutMs;
  let task = initialTask;
  for (let pollAttempt = 0; ; pollAttempt += 1) {
    if (task.status === "completed") {
      const urls = getToApisCompletedImageUrls(task);
      if (!urls.length) throw toAcceptedImageProviderError("ToAPIs image task completed without a result URL.");
      return { data: urls.map((url) => ({ url })) };
    }
    if (task.status === "failed") throw toAcceptedImageProviderError(`上游 ToAPIs image task failed: ${redactImageProviderMessage(formatToApisTaskError(task))}`);
    if (task.status && !["pending", "queued", "in_progress"].includes(task.status)) {
      throw toAcceptedImageProviderError(`ToAPIs image task returned unsupported status: ${task.status}`);
    }
    if (!hasRetryWindow(deadline)) {
      return throwOrPreservePendingToApisTask(taskId, route, task.status, asyncTask);
    }

    if (!resumed) await sleepWithinDeadline(getToApisPollDelayMs(taskId, pollAttempt), deadline);
    if (!hasRetryWindow(deadline)) {
      return throwOrPreservePendingToApisTask(taskId, route, task.status, asyncTask);
    }
    let response: Response;
    try {
      response = await fetchWithTimeout(
        openaiImageUrl(`images/generations/${encodeURIComponent(taskId)}`, route),
        { headers: openaiImageHeaders(false, route) },
        getRemainingTimeoutMs(deadline),
      );
    } catch (error) {
      await recordExecutionLog({
        scope: "openai/image",
        action: "ToAPIs image status request retry queued",
        status: "info",
        message: compactError(error),
        durationMs: Date.now() - startedAt,
        details: { taskId, route },
      });
      if (resumed) return throwOrPreservePendingToApisTask(taskId, route, task.status, asyncTask, isImageNetworkUnavailableError(error));
      continue;
    }
    const body = await response.text();

    if (response.status === 429 || (response.status >= 500 && response.status <= 504)) {
      const retryDelayMs = parseRetryAfterMs(response.headers.get("retry-after")) || Math.min(toApisPollIntervalMs * 2 ** Math.min(pollAttempt, 3), 60_000);
      await recordExecutionLog({
        scope: "openai/image",
        action: "ToAPIs image status retry queued",
        status: "info",
        message: `ToAPIs status query returned HTTP ${response.status}; respecting provider retry guidance.`,
        durationMs: Date.now() - startedAt,
        details: { taskId, route, status: response.status, retryDelayMs },
      });
      if (resumed) return throwOrPreservePendingToApisTask(taskId, route, task.status, asyncTask);
      await sleepWithinDeadline(retryDelayMs, deadline);
      continue;
    }
    if (!response.ok) throw toAcceptedImageProviderError(toImageProviderHttpError("ToAPIs image status", response.status, body).message);
    try {
      task = parseJsonResponse<ToApisImageTask>(body, response, "ToAPIs image status");
    } catch (error) {
      throw new ImageProviderError("ToAPIs image status returned an invalid response.", {
        category: "provider",
        retryable: false,
        failoverAllowed: false,
        taskAccepted: true,
        cause: error,
      });
    }
    const status = normalizeToApisPendingStatus(task.status);
    task = { ...task, status };
    await asyncTask?.onTaskUpdate?.({ taskId, route, status });
    if (resumed && ["pending", "queued", "in_progress"].includes(status)) {
      return throwOrPreservePendingToApisTask(taskId, route, status, asyncTask);
    }
  }
}

function throwOrPreservePendingToApisTask(
  taskId: string,
  route: OpenaiImageApiRoute,
  status: string | undefined,
  asyncTask?: AsyncImageTaskControl,
  waitingForNetwork = false,
): never {
  const normalizedStatus = normalizeToApisPendingStatus(status);
  if (asyncTask?.returnPendingOnTimeout) {
    throw new ImageProviderTaskPendingError(
      { taskId, route, status: normalizedStatus, waitingForNetwork },
      `ToAPIs image task remains ${normalizedStatus}; polling will resume without resubmission.`,
    );
  }
  throw toAcceptedImageProviderError(`ToAPIs image task is still ${normalizedStatus} after the ${Math.round(imageRequestTimeoutMs / 1000)}s polling window.`, "timeout");
}

function normalizeToApisPendingStatus(status?: string) {
  return status && ["pending", "queued", "in_progress", "completed", "failed"].includes(status) ? status : "pending";
}

function normalizeToApisResumeStatus(status?: string) {
  return status && ["pending", "queued", "in_progress"].includes(status) ? status : "pending";
}

async function prepareToApisReferenceUrls(route: OpenaiImageApiRoute, referenceImages: PreparedReferenceImages, deadline: number) {
  const cached = referenceImages.toApisUrlsByRoute[route];
  if (cached) return cached;

  const urls: string[] = [];
  for (const entry of referenceImages.entries) {
    if (entry.file) {
      urls.push(await uploadToApisReferenceImage(route, entry.file, deadline));
    } else if (/^https?:\/\//i.test(entry.source)) {
      urls.push(entry.source);
    } else {
      throw new Error("ToAPIs reference images must be public HTTP URLs or readable local image files.");
    }
  }
  referenceImages.toApisUrlsByRoute[route] = urls;
  return urls;
}

async function uploadToApisReferenceImage(route: OpenaiImageApiRoute, image: PreparedReferenceImage, deadline: number) {
  if (image.bytes > 50 * 1024 * 1024) throw new Error(`ToAPIs reference upload exceeds the documented 50MB limit (${image.bytes} bytes).`);
  const form = new FormData();
  const file = await readFile(image.filePath);
  form.append("file", new Blob([new Uint8Array(file)], { type: image.mimeType }), image.fileName);
  form.append("purpose", "generation");
  const response = await fetchWithTimeout(
    openaiImageUrl("uploads/images", route),
    { method: "POST", headers: openaiImageHeaders(false, route), body: form },
    getRemainingTimeoutMs(deadline),
  );
  const body = await response.text();
  if (!response.ok) throw toImageProviderHttpError("ToAPIs image upload", response.status, body);
  const payload = parseJsonResponse<{ success?: boolean; message?: string; data?: { url?: string } }>(body, response, "ToAPIs image upload");
  if (payload.success !== true || !payload.data?.url) {
    const message = payload.message || "response did not include a public URL";
    const inputRejected = /image upload failed|check the image|invalid image|unsupported image|file (?:type|format|size)/i.test(message);
    throw new ImageProviderError(`上游 ToAPIs image upload failed: ${redactImageProviderMessage(message)}`, {
      category: inputRejected ? "input" : "capability",
      retryable: false,
      failoverAllowed: !inputRejected,
    });
  }
  await recordExecutionLog({
    scope: "openai/image",
    action: "ToAPIs reference image uploaded",
    status: "success",
    message: "A local reference image was uploaded for ToAPIs generation.",
    details: { route, fileName: image.fileName, bytes: image.bytes },
  });
  return payload.data.url;
}

function getToApisPollDelayMs(taskId: string, pollAttempt: number) {
  let hash = pollAttempt + 1;
  for (const char of taskId) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return toApisPollIntervalMs + (hash % (toApisPollJitterMaxMs + 1));
}

async function buildStandardImagesApiRequest(
  route: OpenaiImageApiRoute,
  prompt: string,
  count: number,
  options: ImageGenerationOptions,
  referenceImages: PreparedReferenceImage[],
  sendQuality: boolean,
  sendInputFidelity: boolean,
): Promise<RequestInit> {
  if (!referenceImages.length) {
    return {
      method: "POST",
      headers: openaiImageHeaders(true, route, true),
      body: JSON.stringify(buildStandardImagesGenerationBody(options.model ?? openaiImageRouteConfig(route).model, prompt, count, options, sendQuality)),
    };
  }

  const form = new FormData();
  form.append("model", options.model ?? openaiImageRouteConfig(route).model);
  form.append("prompt", prompt);
  form.append("n", String(count));
  form.append("size", options.size);
  form.append("output_format", options.outputFormat || "png");
  if ((options.outputFormat || "png") === "jpeg") form.append("output_compression", String(options.outputCompression ?? 100));
  form.append("response_format", "b64_json");
  form.append("stream", "true");
  if (sendQuality) form.append("quality", options.quality);
  if (sendInputFidelity) form.append("input_fidelity", "high");

  for (const referenceImage of referenceImages) {
    const file = await readFile(referenceImage.filePath);
    form.append("image[]", new Blob([new Uint8Array(file)], { type: referenceImage.mimeType }), referenceImage.fileName);
  }

  return {
    method: "POST",
    headers: openaiImageHeaders(false, route, true),
    body: form,
  };
}

function buildStandardImagesGenerationBody(model: string, prompt: string, count: number, options: ImageGenerationOptions, sendQuality: boolean) {
  return {
    model,
    prompt,
    n: count,
    size: options.size,
    ...(sendQuality ? { quality: options.quality } : {}),
    output_format: options.outputFormat || "png",
    ...((options.outputFormat || "png") === "jpeg" ? { output_compression: options.outputCompression ?? 100 } : {}),
    response_format: "b64_json",
    stream: true,
  };
}

async function readJsonResponse<T>(response: Response, label: string): Promise<T> {
  const contentType = response.headers.get("content-type") || "";
  const body = await response.text();
  return parseJsonResponse<T>(body, response, label, contentType);
}

function parseJsonResponse<T>(body: string, response: Response, label: string, contentType = response.headers.get("content-type") || ""): T {
  if (!contentType.toLowerCase().includes("application/json")) {
    throw new Error(`${label} returned non-JSON response: ${response.status} ${contentType}`);
  }

  try {
    return JSON.parse(body) as T;
  } catch (error) {
    throw new Error(`${label} returned invalid JSON.`, { cause: error });
  }
}

function toImageProviderTransportError(error: unknown) {
  if (error instanceof ImageProviderError) return error;
  if (isImageNetworkUnavailableError(error)) {
    return new ImageProviderError(toImageTransportUnavailableError(error).message, {
      category: "network",
      retryable: true,
      failoverAllowed: true,
      cause: error,
    });
  }
  const message = compactError(error);
  if (/Images API (?:returned non-SSE|SSE|stream)/i.test(message)) {
    return new ImageProviderError("Image provider returned an incompatible streaming response.", {
      category: "capability",
      retryable: false,
      failoverAllowed: true,
      cause: error,
    });
  }
  const timedOut = /timed out|time-?out|timeout|abort/i.test(message);
  return new ImageProviderError(timedOut ? "Image provider request timed out." : "Image provider network request failed.", {
    category: timedOut ? "timeout" : "network",
    retryable: true,
    failoverAllowed: true,
    cause: error,
  });
}

function redactImageProviderMessage(message: string) {
  let safe = message;
  for (const secret of [appConfig.openaiApiKey, appConfig.openaiImageApiKey, appConfig.openaiImageBackupApiKey]) {
    if (secret) safe = safe.split(secret).join("[redacted]");
  }
  return safe.replace(/Bearer\s+[^\s,;"'<>]+/gi, "Bearer [redacted]")
    .replace(/\bsk-[A-Za-z0-9_-]+/g, "[redacted]")
    .replace(/((?:api[_-]?key|token|authorization)\s*[=:]\s*)[^\s,;"'<>]+/gi, "$1[redacted]")
    .replace(/https?:\/\/\S+/g, "[provider-url]").slice(0, 1200);
}

function imageProviderErrorDetail(body: string) {
  let payload: unknown;
  try { payload = JSON.parse(body); } catch { return /^\s*</.test(body) ? "" : redactImageProviderMessage(body); }
  if (!payload || typeof payload !== "object") return "";
  const record = payload as Record<string, unknown>;
  const error = record.error && typeof record.error === "object" ? record.error as Record<string, unknown> : record;
  return redactImageProviderMessage([error.code, error.message, typeof record.error === "string" ? record.error : undefined]
    .filter((value) => typeof value === "string" || typeof value === "number").join(": "));
}

function toImageProviderHttpError(label: string, status: number, body: string) {
  const contentRejected = /cannot fulfill this request|content policy|safety|moderation/i.test(body);
  const inputRejected = /image upload failed|check the image|invalid image|failed to download|download image|(?:unsupported|invalid)[_ -](?:size|resolution)|(?:size|resolution).{0,30}(?:not supported|unsupported)/i.test(body);
  const capabilityRejected = status === 404 || isImageProviderCapabilityError(body);
  const authRejected = status === 401 || status === 403;
  const retryable = !contentRejected && !inputRejected && !capabilityRejected && retryableImageStatuses.has(status);
  const category = contentRejected
    ? "content"
    : inputRejected
      ? "input"
      : authRejected
        ? "auth"
        : capabilityRejected
          ? "capability"
          : status === 400
            ? "input"
          : status === 408
            ? "timeout"
            : "provider";
  const detail = imageProviderErrorDetail(body);
  return new ImageProviderError(`上游 ${redactImageProviderMessage(label)} failed with HTTP ${status}.${detail ? ` ${detail}` : ""}`, {
    category,
    retryable,
    failoverAllowed: !contentRejected && !inputRejected && !capabilityRejected && category !== "input" && (authRejected || retryableImageStatuses.has(status)),
  });
}

function toAcceptedImageProviderError(message: string, category: "provider" | "timeout" = "provider") {
  return new ImageProviderError(message, {
    category,
    retryable: false,
    failoverAllowed: false,
    taskAccepted: true,
  });
}

function isRetryableImageError(status: number, body: string) {
  if (/cannot fulfill this request/i.test(body)) return false;
  if (isImageProviderCapabilityError(body)) return false;
  if (retryableImageStatuses.has(status)) return true;
  return /upstream_error|excessive system load|overloaded|temporarily unavailable|timeout|rate limit/i.test(body);
}

function isUnsupportedQualityError(status: number, body: string) {
  return status === 400 && /quality/i.test(body) && /unknown parameter|unsupported|invalid.*parameter|unrecognized/i.test(body);
}

function isUnsupportedInputFidelityError(status: number, body: string) {
  return status === 400 && /input_fidelity|fidelity|unknown parameter|unsupported|invalid.*parameter|unrecognized/i.test(body);
}

function isImageUploadError(status: number, body: string) {
  return status === 400 && /image upload failed|check the image|invalid image|failed to download|download image/i.test(body);
}

function resolveActiveStandardImagesApiRoute(): OpenaiImageApiRoute {
  if (activeStandardImagesApiRoute === "backup" && isStandardImagesApiRouteConfigured("backup")) return "backup";
  if (isStandardImagesApiRouteConfigured("primary")) return "primary";
  if (isStandardImagesApiRouteConfigured("backup")) return "backup";
  return "primary";
}

function resolveNextStandardImagesApiRoute(
  currentRoute: OpenaiImageApiRoute,
  triedRoutes: Set<OpenaiImageApiRoute>,
  error: unknown,
): OpenaiImageApiRoute | null {
  if (!isStandardImagesApiFailoverError(error)) return null;
  const candidate: OpenaiImageApiRoute = currentRoute === "primary" ? "backup" : "primary";
  if (triedRoutes.has(candidate)) return null;
  return isStandardImagesApiRouteConfigured(candidate) ? candidate : null;
}

function restorePrimaryStandardImagesApiRouteAfterBackupFailure(route: OpenaiImageApiRoute, error: unknown) {
  if (route === "backup" && isStandardImagesApiFailoverError(error)) {
    activeStandardImagesApiRoute = "primary";
  }
}

function isStandardImagesApiRouteConfigured(route: OpenaiImageApiRoute) {
  return isOpenaiImageRouteConfigured(route);
}

function isStandardImagesApiFailoverError(error: unknown) {
  if (error instanceof ImageProviderError) return error.failoverAllowed && !error.taskAccepted;
  const message = compactError(error);
  if (/ToAPIs image (?:task|status)/i.test(message)) return false;
  if (/cannot fulfill this request|content policy|safety|moderation|image upload failed|check the image|invalid image|failed to download|download image/i.test(message)) {
    return false;
  }
  return (
    /(?:OpenAI image request failed:\s*|ToAPIs image submission failed:\s*HTTP\s*)(?:401|403|404|408|409|425|429|50[0234])\b/i.test(message) ||
    /Images API (?:returned non-SSE|SSE|stream)/i.test(message) ||
    /request timed out|timed out after|time-?out|timeout|abort|fetch failed|ECONNRESET|ENOTFOUND|ETIMEDOUT|ECONNREFUSED/i.test(message) ||
    /upstream_error|excessive system load|overloaded|temporarily unavailable|rate limit|Gateway Time-?out|Bad Gateway|Service Unavailable/i.test(message) ||
    isImageProviderCapabilityError(message)
  );
}

function openaiImageHeaders(json = true, route: OpenaiImageApiRoute = "primary", stream = false) {
  return {
    Authorization: `Bearer ${openaiImageApiKey(route)}`,
    ...(json ? { "Content-Type": "application/json" } : {}),
    ...(stream ? { Accept: "text/event-stream" } : {}),
  };
}

function isImageProviderConfigured() {
  if (appConfig.openaiImageEndpoint === "images") {
    return isStandardImagesApiRouteConfigured("primary") || isStandardImagesApiRouteConfigured("backup");
  }
  return Boolean(appConfig.openaiImageApiKey);
}

async function prepareReferenceImages(
  referenceImages: string[],
  requestedSize: ImageGenerationOptions["size"],
  strict = false,
  directOssReferences = false,
): Promise<PreparedReferenceImages> {
  const values: string[] = [];
  const fallbackValues: string[] = [];
  const files: PreparedReferenceImage[] = [];
  const entries: PreparedReferenceEntry[] = [];
  let localCount = 0;
  let remoteCount = 0;
  let encodedCount = 0;

  const orderedReferences = referenceImages.filter(Boolean);
  try {
    for (const [index, referenceImage] of orderedReferences.entries()) {
      try {
      if (directOssReferences && isDirectOssImageReference(referenceImage)) {
        values.push(referenceImage);
        entries.push({ source: referenceImage, directUrl: true });
        remoteCount += 1;
        continue;
      }
      const localFile = await resolveLocalReferenceFilePath(referenceImage);
      if (localFile) {
        const normalizedFile = await normalizeReferenceImageFile(localFile, requestedSize);
        const file = await readFile(normalizedFile);
        const base64 = file.toString("base64");
        const preparedFile = {
          filePath: normalizedFile,
          fileName: path.basename(normalizedFile),
          mimeType: getImageMimeType(normalizedFile),
          bytes: file.length,
        };
        values.push(base64);
        fallbackValues.push(`data:${getImageMimeType(normalizedFile)};base64,${base64}`);
        files.push(preparedFile);
        entries.push({ source: referenceImage, file: preparedFile });
        localCount += 1;
        encodedCount += 1;
        continue;
      }

      if (/^https?:\/\//i.test(referenceImage)) {
        const remoteFile = await materializeRemoteReferenceImage(referenceImage, requestedSize).catch(async (error) => {
          if (strict) throw new Error(`Reference image ${index + 1} could not be prepared: ${compactError(error)}`);
          await recordExecutionLog({
            scope: "openai/image",
            action: "Remote reference image resize skipped",
            status: "info",
            message: `Could not resize remote reference image before image-model request: ${compactError(error)}`,
            details: { referenceImage },
          });
          return null;
        });
        if (remoteFile) {
          const file = await readFile(remoteFile);
          const base64 = file.toString("base64");
          const preparedFile = {
            filePath: remoteFile,
            fileName: path.basename(remoteFile),
            mimeType: getImageMimeType(remoteFile),
            bytes: file.length,
          };
          values.push(base64);
          fallbackValues.push(`data:${getImageMimeType(remoteFile)};base64,${base64}`);
          files.push(preparedFile);
          entries.push({ source: referenceImage, file: preparedFile });
          remoteCount += 1;
          encodedCount += 1;
          continue;
        }
      }

      if (strict) throw new Error(`Reference image ${index + 1} is not a supported local path or HTTP URL.`);
      values.push(referenceImage);
      entries.push({ source: referenceImage });
      remoteCount += /^https?:\/\//i.test(referenceImage) ? 1 : 0;
      } catch (error) {
        const message = compactError(error);
        if (strict && !message.startsWith(`Reference image ${index + 1} `)) {
          throw new Error(`Reference image ${index + 1} could not be prepared: ${message}`);
        }
        throw error;
      }
    }
  } catch (error) {
    await Promise.all(files.map((file) => rm(file.filePath, { force: true }).catch(() => undefined)));
    throw error;
  }

  return {
    values,
    fallbackValues,
    files,
    entries,
    toApisUrlsByRoute: {},
    localCount,
    remoteCount,
    encodedCount,
    mode: files.length ? "file" : resolveReferenceMode(encodedCount, values.length - encodedCount),
  };
}

async function cleanupPreparedReferenceImages(referenceImages: PreparedReferenceImages) {
  await Promise.all(referenceImages.files.map((file) => rm(file.filePath, { force: true }).catch(() => undefined)));
}

function resolvePublicFilePath(value: string) {
  if (!value.startsWith("/")) return null;
  const cleanPath = decodeURIComponent(value.split("?")[0] || "").replace(/^\/+/, "");
  const publicRoot = path.resolve(process.cwd(), "public");
  const filePath = path.resolve(publicRoot, cleanPath);
  if (filePath !== publicRoot && filePath.startsWith(`${publicRoot}${path.sep}`)) return filePath;
  return null;
}

async function resolveLocalReferenceFilePath(value: string) {
  const publicFile = resolvePublicFilePath(value);
  if (publicFile) return publicFile;
  if (!path.isAbsolute(value)) return null;
  await access(value);
  return value;
}

function getImageMimeType(filePath: string) {
  const extension = path.extname(filePath).toLowerCase();
  if (extension === ".jpg" || extension === ".jpeg") return "image/jpeg";
  if (extension === ".webp") return "image/webp";
  if (extension === ".gif") return "image/gif";
  return "image/png";
}

async function materializeRemoteReferenceImage(url: string, requestedSize: ImageGenerationOptions["size"]) {
  const response = await fetchWithTimeout(
    url,
    {
      headers: buildMediaRequestHeaders(url),
    },
    remoteReferenceTimeoutMs,
  );
  if (!response.ok) {
    throw new Error(`remote image download failed: HTTP ${response.status}`);
  }

  const mimeType = normalizeMimeType(response.headers.get("content-type"), url);
  const buffer = Buffer.from(await response.arrayBuffer());
  if (!buffer.length) {
    throw new Error("remote image is empty");
  }
  if (buffer.length > 50 * 1024 * 1024) {
    throw new Error(`remote image is too large (${buffer.length} bytes)`);
  }
  const format = sniffImageFormat(buffer);
  if (!mimeType.startsWith("image/") && !format) {
    throw new Error(`remote file is not an image (${mimeType})`);
  }

  const rawFile = await writeReferenceInputBuffer(buffer, format?.mimeType || mimeType);
  try {
    return await normalizeReferenceImageFile(rawFile, requestedSize);
  } finally {
    await rm(rawFile, { force: true }).catch(() => undefined);
  }
}

async function resolveDirectSourceImageUrl(sourceUrl: string) {
  const localFile = resolvePublicFilePath(sourceUrl);
  if (localFile) {
    const format = await readFile(localFile).then((buffer) => sniffImageFormat(buffer));
    if (format?.mimeType === "image/heic") {
      await normalizeHeicFileToJpeg(localFile);
      return sourceUrl;
    }
    if (!format?.browserSupported) {
      throw new Error(`source image is not browser-readable (${format?.mimeType || "unknown format"})`);
    }
    if (format.mimeType === "image/webp") return convertSourceImageToJpeg(localFile, sourceUrl, "local");
    return sourceUrl;
  }

  if (!/^https?:\/\//i.test(sourceUrl)) throw new Error("source image URL is not supported");
  return materializeRemoteSourceImage(sourceUrl);
}

async function materializeRemoteSourceImage(url: string) {
  const response = await fetchWithTimeout(
    url,
    {
      headers: buildMediaRequestHeaders(url),
    },
    remoteReferenceTimeoutMs,
  );
  if (!response.ok) {
    throw new Error(`source image download failed: HTTP ${response.status}`);
  }

  const mimeType = normalizeMimeType(response.headers.get("content-type"), url);
  const contentLength = Number(response.headers.get("content-length") || 0);
  if (contentLength > 12 * 1024 * 1024) {
    throw new Error(`source image is too large (${contentLength} bytes)`);
  }
  const buffer = Buffer.from(await response.arrayBuffer());
  if (!buffer.length) {
    throw new Error("source image is empty");
  }
  if (buffer.length > 50 * 1024 * 1024) {
    throw new Error(`source image is too large (${buffer.length} bytes)`);
  }

  const format = sniffImageFormat(buffer);
  if (!format && !mimeType.startsWith("image/")) {
    throw new Error(`source image URL did not return recognizable image bytes (${mimeType})`);
  }
  if (format?.mimeType === "image/heic") {
    return persistConvertedSourceJpeg(await convertHeicBufferToJpeg(buffer), url, "HEIC");
  }
  if (!format?.browserSupported) {
    throw new Error(`source image is not browser-readable (${format?.mimeType || mimeType || "unknown format"})`);
  }
  if (format.mimeType !== "image/webp" && mimeType !== "image/webp") {
    return persistRemoteSourceImage(buffer, url, format.mimeType, format.extension);
  }

  const rawFile = await writeReferenceInputBuffer(buffer, format?.mimeType || mimeType);
  try {
    return await convertSourceImageToJpeg(rawFile, url, "remote");
  } finally {
    await rm(rawFile, { force: true }).catch(() => undefined);
  }
}

async function persistConvertedSourceJpeg(buffer: Buffer, sourceUrl: string, sourceFormat: string) {
  const startedAt = Date.now();
  const outputDir = path.join(process.cwd(), "public", "generated", "source-images");
  await mkdir(outputDir, { recursive: true });
  const outputFile = path.join(outputDir, `source-${Date.now()}-${randomUUID()}.jpg`);
  const outputUrl = `/generated/source-images/${path.basename(outputFile)}`;
  await writeFile(outputFile, buffer);

  await recordExecutionLog({
    scope: "openai/image",
    action: "Source image converted to JPG",
    status: "info",
    message: `Direct source-image use was converted from ${sourceFormat} to JPG before being returned.`,
    durationMs: Date.now() - startedAt,
    details: {
      sourceFormat,
      sourceName: path.basename(sourceUrl.split(/[?#]/)[0] || sourceUrl),
      outputFile: path.basename(outputFile),
    },
  });

  return persistRuntimeMedia({ filePath: outputFile, publicPath: outputUrl, contentType: "image/jpeg" });
}

async function persistRemoteSourceImage(buffer: Buffer, sourceUrl: string, contentType: string, extension: string) {
  const outputDir = path.join(process.cwd(), "public", "generated", "source-images");
  await mkdir(outputDir, { recursive: true });
  const safeExtension = extension.startsWith(".") ? extension : `.${extension}`;
  const outputFile = path.join(outputDir, `source-${Date.now()}-${randomUUID()}${safeExtension}`);
  const outputUrl = `/generated/source-images/${path.basename(outputFile)}`;
  await writeFile(outputFile, buffer);
  await recordExecutionLog({
    scope: "openai/image",
    action: "Remote source image persisted",
    status: "info",
    message: "Direct remote source-image use was persisted before being returned.",
    details: {
      contentType,
      sourceName: path.basename(sourceUrl.split(/[?#]/)[0] || sourceUrl),
      outputFile: path.basename(outputFile),
    },
  });
  return persistRuntimeMedia({ filePath: outputFile, publicPath: outputUrl, contentType });
}

async function convertSourceImageToJpeg(inputFile: string, sourceUrl: string, sourceKind: "local" | "remote") {
  const startedAt = Date.now();
  const outputDir = path.join(process.cwd(), "public", "generated", "source-images");
  await mkdir(outputDir, { recursive: true });
  const outputFile = path.join(outputDir, `source-${Date.now()}-${randomUUID()}.jpg`);
  const outputUrl = `/generated/source-images/${path.basename(outputFile)}`;

  try {
    await runImageTranscodeToJpeg(inputFile, outputFile);
  } catch (error) {
    await rm(outputFile, { force: true }).catch(() => undefined);
    throw new Error(`source WebP to JPG conversion failed: ${compactError(error)}`);
  }

  await recordExecutionLog({
    scope: "openai/image",
    action: "Source WebP converted to JPG",
    status: "info",
    message: "Direct source-image use was converted from WebP to JPG before being returned.",
    durationMs: Date.now() - startedAt,
    details: {
      sourceKind,
      sourceName: path.basename(sourceUrl.split(/[?#]/)[0] || sourceUrl),
      outputFile: path.basename(outputFile),
    },
  });

  return persistRuntimeMedia({ filePath: outputFile, publicPath: outputUrl, contentType: "image/jpeg" });
}

async function normalizeReferenceImageFile(filePath: string, requestedSize: ImageGenerationOptions["size"]) {
  const startedAt = Date.now();
  const outputDir = path.join(process.cwd(), "public", "generated", "image-inputs");
  await mkdir(outputDir, { recursive: true });

  const outputFile = path.join(outputDir, `reference-${Date.now()}-${randomUUID()}.jpg`);
  const target = parseRequestedPixelSize(requestedSize);
  try {
    await runImageResize(filePath, outputFile, target);
  } catch (error) {
    await rm(outputFile, { force: true }).catch(() => undefined);
    throw new Error(`reference image resize failed: ${compactError(error)}`);
  }

  await recordExecutionLog({
    scope: "openai/image",
    action: "Reference image resized",
    status: "info",
    message: target
      ? `Reference image normalized before model input to requested size ${target.width}x${target.height}.`
      : `Reference image normalized before model input; longest side is capped at ${referenceImageMaxSidePx}px.`,
    durationMs: Date.now() - startedAt,
    details: {
      inputFile: path.basename(filePath),
      outputFile: path.basename(outputFile),
      requestedSize,
      ...(target ? { width: target.width, height: target.height } : { maxSidePx: referenceImageMaxSidePx }),
    },
  });

  return outputFile;
}

async function writeReferenceInputBuffer(buffer: Buffer, mimeType: string) {
  const outputDir = path.join(process.cwd(), "public", "generated", "image-inputs");
  await mkdir(outputDir, { recursive: true });
  const filePath = path.join(outputDir, `remote-reference-${Date.now()}-${randomUUID()}.${extensionFromMimeType(mimeType)}`);
  await writeFile(filePath, buffer);
  return filePath;
}

function runImageTranscodeToJpeg(inputFile: string, outputFile: string) {
  return new Promise<void>((resolve, reject) => {
    const child = execFile(
      "ffmpeg",
      ["-y", "-hide_banner", "-loglevel", "error", "-i", inputFile, "-frames:v", "1", "-q:v", "2", outputFile],
      { timeout: referenceImageNormalizeTimeoutMs },
      (error, _stdout, stderr) => {
        if (error) {
          const detail = stderr?.toString().trim().split(/\r?\n/).slice(-2).join(" ") || error.message;
          reject(new Error(detail.slice(0, 240)));
          return;
        }
        resolve();
      },
    );
    child.on("error", reject);
  });
}

function runImageResize(inputFile: string, outputFile: string, target?: { width: number; height: number }) {
  return new Promise<void>((resolve, reject) => {
    const filter = target
      ? `scale=${target.width}:${target.height}:force_original_aspect_ratio=decrease,pad=${target.width}:${target.height}:(ow-iw)/2:(oh-ih)/2:color=white`
      : `scale=${referenceImageMaxSidePx}:${referenceImageMaxSidePx}:force_original_aspect_ratio=decrease`;
    const child = execFile(
      "ffmpeg",
      [
        "-y",
        "-hide_banner",
        "-loglevel",
        "error",
        "-i",
        inputFile,
        "-vf",
        filter,
        "-frames:v",
        "1",
        "-q:v",
        "2",
        outputFile,
      ],
      { timeout: referenceImageNormalizeTimeoutMs },
      (error, _stdout, stderr) => {
        if (error) {
          const detail = stderr?.toString().trim().split(/\r?\n/).slice(-2).join(" ") || error.message;
          reject(new Error(detail.slice(0, 240)));
          return;
        }
        resolve();
      },
    );
    child.on("error", reject);
  });
}

function extensionFromMimeType(mimeType: string) {
  if (mimeType === "image/jpeg" || mimeType === "image/jpg") return "jpg";
  if (mimeType === "image/webp") return "webp";
  if (mimeType === "image/gif") return "gif";
  return "png";
}

function normalizeMimeType(contentType: string | null, url: string) {
  const mimeType = contentType?.split(";")[0]?.trim().toLowerCase();
  if (mimeType) return mimeType;
  const cleanUrl = url.split("?")[0] || "";
  if (/\.jpe?g$/i.test(cleanUrl)) return "image/jpeg";
  if (/\.webp$/i.test(cleanUrl)) return "image/webp";
  if (/\.gif$/i.test(cleanUrl)) return "image/gif";
  return "image/png";
}

function resolveReferenceMode(encodedCount: number, urlCount: number): PreparedReferenceImages["mode"] {
  if (encodedCount && urlCount) return "mixed";
  if (encodedCount) return "base64";
  if (urlCount) return "url";
  return "none";
}

function normalizeImageOptions(options?: Partial<ImageGenerationOptions>): ImageGenerationOptions {
  return {
    model: options?.model === undefined ? undefined : normalizeImageModel(options.model),
    toApisRequestFormat: options?.toApisRequestFormat === undefined ? undefined : normalizeToApisRequestFormat(options.toApisRequestFormat),
    size: normalizeImageGenerationSize(options?.size),
    quality: normalizeImageQuality(options?.quality),
    background: options?.background,
    taskConcurrency: normalizeTaskConcurrency(options?.taskConcurrency),
    allowSourceFallback: options?.allowSourceFallback !== false,
    ratio: options?.ratio,
    resolution: options?.resolution,
    outputFormat: options?.outputFormat === "jpeg" ? "jpeg" : "png",
    outputCompression: normalizeOutputCompression(options?.outputCompression),
    strictReferencePreparation: options?.strictReferencePreparation === true,
  };
}

function normalizeOutputCompression(value?: number) {
  return Number.isInteger(value) && Number(value) >= 0 && Number(value) <= 100 ? Number(value) : 100;
}

function normalizeProviderPrompt(prompt: string) {
  return typeof prompt === "string" ? prompt.trim() : "";
}

function buildImageSizeConstrainedPrompt(prompt: string, requestedSize: ImageGenerationOptions["size"]) {
  const target = parseRequestedPixelSize(requestedSize);
  if (!target) return prompt;
  const instruction = [
    `请严格按照用户指定尺寸输出：${target.width}x${target.height} 像素。`,
    `最终画布比例必须匹配 ${target.width}:${target.height}，不要沿用参考图、视频帧或素材图的原始横竖比例。`,
    "不要在画面中加入边框、白边、黑边或留白来模拟尺寸；应直接以该尺寸和比例构图生成。",
  ].join("\n");
  return `${prompt.trim()}\n\n${instruction}`.trim();
}

function normalizeImageQuality(value?: string): ImageGenerationOptions["quality"] {
  return value === "low" || value === "medium" || value === "high" || value === "xhigh" || value === "max" ? value : defaultImageOptions.quality;
}

function normalizeTaskConcurrency(value?: number) {
  if (typeof value === "undefined") return 1;
  const candidate = Number(value);
  if (!Number.isFinite(candidate)) return 1;
  return Math.min(Math.max(Math.floor(candidate), 1), concurrencyConfig.image);
}

function getImageRetryDelayMs(attempt: number) {
  return attempt === 1 ? 3500 : 9000;
}

function isImageTaskTimeoutError(error: unknown) {
  const message = compactError(error);
  return /timed out after|request timed out|time-?out|timeout|abort/i.test(message);
}

function isImageTaskSourceFallbackError(error: unknown) {
  if (error instanceof ImageProviderError && (error.taskAccepted || error.category === "capability" || error.category === "input")) return false;
  if (/ToAPIs image/i.test(compactError(error))) return false;
  if (isImageProviderCapabilityError(error)) return false;
  if (isImageTaskTimeoutError(error)) return true;
  const message = compactError(error);
  return /\b(?:408|409|425|429|50[0234])\b|Gateway Time-?out|Bad Gateway|Service Unavailable|upstream_error|excessive system load|overloaded|temporarily unavailable|rate limit/i.test(message);
}

function resolveImageTaskFallbackTimeoutMs() {
  return imageRequestTimeoutMs;
}

function getRemainingTimeoutMs(deadline: number, capMs = imageRequestTimeoutMs, timeoutMsForMessage = imageRequestTimeoutMs) {
  const remaining = deadline - Date.now();
  if (remaining <= 0) {
    throw new Error(`Image task timed out after ${Math.round(timeoutMsForMessage / 1000)}s.`);
  }
  return Math.max(1, Math.min(capMs, remaining));
}

function hasRetryWindow(deadline: number) {
  return deadline - Date.now() > 1_000;
}

async function sleepWithinDeadline(ms: number, deadline: number) {
  if (!hasRetryWindow(deadline)) return;
  await sleep(Math.min(ms, Math.max(0, deadline - Date.now() - 250)));
}

async function fetchWithTimeout(url: string, init: RequestInit, timeoutMs = imageRequestTimeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchImageTransport(url, {
      ...init,
      signal: controller.signal,
    });
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") {
      throw toImageTransportUnavailableError(error, true);
    }
    throw toImageTransportUnavailableError(error);
  } finally {
    clearTimeout(timer);
  }
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function assertGeneratedImageSize(buffer: Buffer, options: ImageGenerationOptions) {
  if (options.ratio || options.resolution) return;
  const target = parseRequestedPixelSize(options.size);
  if (!target) return;
  const metadata = await sharp(buffer).metadata();
  if (metadata.width !== target.width || metadata.height !== target.height) {
    throw new ImageProviderError(
      `图片尺寸不符：要求 ${target.width}x${target.height}，接口实际返回 ${metadata.width ?? "未知"}x${metadata.height ?? "未知"}。该图片未保存为生成结果，也未自动缩放，请检查图片接口的尺寸支持。`,
      { category: "provider", retryable: false, failoverAllowed: false, taskAccepted: true },
    );
  }
}

async function saveBase64Images(base64Images: string[], options: ImageGenerationOptions) {
  const generatedDir = path.join(process.cwd(), "public", "generated");
  await mkdir(generatedDir, { recursive: true });

  const imageUrls: string[] = [];
  for (const [index, image] of base64Images.entries()) {
    const buffer = Buffer.from(image, "base64");
    await assertGeneratedImageSize(buffer, options);
    const fileName = `image-${Date.now()}-${randomUUID()}-${index + 1}.png`;
    const filePath = path.join(generatedDir, fileName);
    await writeFile(filePath, buffer);
    await recordExecutionLog({
      scope: "openai/image",
      action: "Generated image saved",
      status: "info",
      message: "Generated image saved from provider output without local resizing.",
      details: {
        fileName,
      },
    });
    imageUrls.push(
      await persistRuntimeMedia({
        filePath,
        publicPath: `/generated/${fileName}`,
        contentType: "image/png",
      }),
    );
  }

  return imageUrls;
}

function isImageProviderCapabilityError(error: unknown) {
  return /model_not_found|no available channel/i.test(compactError(error));
}

async function materializeGeneratedImageUrls(remoteUrls: string[], options: ImageGenerationOptions) {
  const imageUrls: string[] = [];
  for (const [index, remoteUrl] of remoteUrls.entries()) {
    imageUrls.push(await downloadGeneratedImageUrl(remoteUrl, index, options));
  }
  return imageUrls;
}

async function downloadGeneratedImageUrl(remoteUrl: string, index: number, options: ImageGenerationOptions) {
  const response = await fetchWithTimeout(remoteUrl, {
    headers: buildMediaRequestHeaders(remoteUrl),
  });
  if (!response.ok) {
    throw new Error(`generated image URL download failed: HTTP ${response.status}`);
  }

  const mimeType = normalizeMimeType(response.headers.get("content-type"), remoteUrl);
  if (!mimeType.startsWith("image/")) {
    throw new Error(`generated image URL did not return an image (${mimeType})`);
  }

  const buffer = Buffer.from(await response.arrayBuffer());
  if (!buffer.length) {
    throw new Error("generated image URL returned an empty image");
  }
  if (buffer.length > maxGeneratedImageUrlBytes) {
    throw new Error(`generated image URL returned an oversized image (${buffer.length} bytes)`);
  }
  await assertGeneratedImageSize(buffer, options);

  const generatedDir = path.join(process.cwd(), "public", "generated");
  await mkdir(generatedDir, { recursive: true });
  const fileName = `image-${Date.now()}-${randomUUID()}-${index + 1}.${extensionFromMimeType(mimeType)}`;
  const filePath = path.join(generatedDir, fileName);
  await writeFile(filePath, buffer);
  await recordExecutionLog({
    scope: "openai/image",
    action: "Generated image URL saved",
    status: "info",
    message: "Generated image URL output was saved locally without local resizing.",
    details: {
      fileName,
    },
  });
  return persistRuntimeMedia({
    filePath,
    publicPath: `/generated/${fileName}`,
    contentType: mimeType,
  });
}

function parseRequestedPixelSize(requestedSize: ImageGenerationOptions["size"]) {
  if (requestedSize === "auto") return undefined;
  const match = /^(\d{2,5})x(\d{2,5})$/.exec(requestedSize);
  if (!match) return undefined;

  const width = Number(match[1]);
  const height = Number(match[2]);
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 64 || height < 64 || width > 8192 || height > 8192) return undefined;
  return { width, height };
}
