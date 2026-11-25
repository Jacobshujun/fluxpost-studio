import type { CanvasNodeRun } from "./types";

export type CanvasImageRequest = {
  status: "sending" | "retry_wait" | "uncertain" | "failed";
  attempt: number;
  startedAt: string;
  updatedAt: string;
  route?: "primary" | "backup";
  requestId?: string;
  httpStatus?: number;
  providerAttempts?: number;
  retryAt?: string;
  reason?: "timeout" | "interrupted" | "provider";
};

export type CanvasImageSubmission = {
  previous?: CanvasImageRequest;
  save: (state: CanvasImageRequest) => Promise<void>;
  signal?: AbortSignal;
};

export const legacyImageNetworkWait = "等待图片网络恢复";
export const uncertainImageRequestLabel = "生图请求结果待确认";

export class CanvasImageSubmissionError extends Error {
  readonly state: CanvasImageRequest;

  constructor(state: CanvasImageRequest, cause?: unknown) {
    super(canvasImageRequestLabel(state), { cause });
    this.state = state;
  }
}

export function resumeCanvasImageRequest(state?: CanvasImageRequest): CanvasImageRequest | undefined {
  if (state?.status === "sending") return { ...state, status: "uncertain", reason: "interrupted", updatedAt: new Date().toISOString() };
  return state;
}

export function canvasImageRetryBaseline(retryNodeIds: string[], attempts: ReadonlyMap<string, CanvasNodeRun>) {
  return Object.fromEntries(retryNodeIds.flatMap((id) => {
    const prior = attempts.get(id);
    return prior && ["model.gpt-image", "model.gpt-image-each"].includes(prior.nodeType) ? [[id, prior.id]] : [];
  }));
}

export async function trackCanvasImageSubmission<T>(
  control: CanvasImageSubmission,
  route: "primary" | "backup",
  send: (markResponse: (response: Response) => Promise<void>) => Promise<T>,
  isNetworkError: (error: unknown) => boolean,
  providerRetry?: (error: unknown, attempt: number) => { delayMs: number } | "failed" | undefined,
) {
  control.signal?.throwIfAborted();
  const now = new Date().toISOString();
  let state: CanvasImageRequest = {
    status: "sending", attempt: (control.previous?.attempt ?? 0) + 1, startedAt: now, updatedAt: now, route,
    providerAttempts: control.previous?.providerAttempts,
  };
  await control.save(state);
  control.signal?.throwIfAborted();
  const markResponse = async (response: Response) => {
    const header = response.headers.get("x-request-id") || response.headers.get("request-id");
    const requestId = header && /^[\w.:-]{1,128}$/.test(header) ? header : undefined;
    const rejected = response.status >= 400 && response.status < 500 && ![408, 425, 499].includes(response.status);
    state = { ...state, status: rejected ? "failed" : "sending", requestId, httpStatus: response.status, updatedAt: new Date().toISOString() };
    if (!response.ok || requestId) await control.save(state);
  };
  try {
    return await send(markResponse);
  } catch (error) {
    const providerAttempts = (state.providerAttempts ?? 0) + 1;
    const canRetry = !control.signal?.aborted;
    const providerResult = canRetry && state.httpStatus && state.httpStatus >= 400 && state.httpStatus !== 499
      ? providerRetry?.(error, providerAttempts)
      : undefined;
    if (providerResult === "failed") {
      state = { ...state, status: "failed", retryAt: undefined, updatedAt: new Date().toISOString() };
      await control.save(state);
      throw error;
    }
    const networkRetry = canRetry && !providerResult && state.status !== "failed" && isNetworkError(error);
    const delayMs = providerResult?.delayMs ?? (networkRetry ? 30_000 : undefined);
    if (state.status === "failed" && !delayMs) throw error;
    state = {
      ...state,
      status: delayMs ? "retry_wait" : "uncertain",
      providerAttempts: providerResult ? providerAttempts : state.providerAttempts,
      reason: providerResult ? "provider" : !delayMs && error instanceof Error && /timeout|timed out/i.test(`${error.name} ${error.message}`) ? "timeout" : undefined,
      retryAt: delayMs ? new Date(Date.now() + delayMs).toISOString() : undefined,
      updatedAt: new Date().toISOString(),
    };
    await control.save(state);
    throw new CanvasImageSubmissionError(state, error);
  }
}

export function canvasImageRequestLabel(state: CanvasImageRequest) {
  if (state.status === "sending") return "正在生图";
  if (state.status === "retry_wait") return state.reason === "provider" ? `上游 HTTP ${state.httpStatus}，等待自动重试` : legacyImageNetworkWait;
  if (state.status === "uncertain") {
    if (state.reason === "timeout") return "请求超时，结果待确认";
    if (state.httpStatus && state.httpStatus >= 400) return `${uncertainImageRequestLabel}（上游 HTTP ${state.httpStatus}）`;
    if (state.httpStatus && state.httpStatus >= 200 && state.httpStatus < 300 && state.reason !== "interrupted") return `${uncertainImageRequestLabel}（上游响应未能读取或解析）`;
    return uncertainImageRequestLabel;
  }
  return state.httpStatus && state.httpStatus >= 400 ? `生图请求失败（上游 HTTP ${state.httpStatus}）` : "生图请求失败";
}

export function canvasImageRequestRequiresConfirmation(state?: CanvasImageRequest, legacyWait?: string, providerTaskId?: string) {
  return !providerTaskId && (state?.status === "uncertain" || state?.status === "sending" || legacyWait === legacyImageNetworkWait);
}
