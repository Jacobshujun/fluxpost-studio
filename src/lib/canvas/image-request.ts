import type { CanvasNodeRun } from "./types";

export type CanvasImageRequest = {
  status: "sending" | "retry_wait" | "uncertain" | "failed";
  attempt: number;
  startedAt: string;
  updatedAt: string;
  route?: "primary" | "backup";
  requestId?: string;
  retryAt?: string;
  reason?: "timeout" | "interrupted";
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
    super(state.status === "uncertain" ? uncertainImageRequestLabel : "未能连接到生图服务。", { cause });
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
) {
  control.signal?.throwIfAborted();
  const now = new Date().toISOString();
  let state: CanvasImageRequest = {
    status: "sending", attempt: (control.previous?.attempt ?? 0) + 1, startedAt: now, updatedAt: now, route,
  };
  await control.save(state);
  control.signal?.throwIfAborted();
  const markResponse = async (response: Response) => {
    const header = response.headers.get("x-request-id") || response.headers.get("request-id");
    const requestId = header && /^[\w.:-]{1,128}$/.test(header) ? header : undefined;
    const rejected = response.status >= 400 && response.status < 500 && ![408, 425, 499].includes(response.status);
    if (rejected || requestId) {
      state = { ...state, status: rejected ? "failed" : "sending", requestId, updatedAt: new Date().toISOString() };
      await control.save(state);
    }
  };
  try {
    return await send(markResponse);
  } catch (error) {
    if (state.status === "failed") throw error;
    const retry = !control.signal?.aborted && isNetworkError(error);
    state = {
      ...state,
      status: retry ? "retry_wait" : "uncertain",
      reason: !retry && error instanceof Error && /timeout|timed out/i.test(`${error.name} ${error.message}`) ? "timeout" : undefined,
      retryAt: retry ? new Date(Date.now() + 30_000).toISOString() : undefined,
      updatedAt: new Date().toISOString(),
    };
    await control.save(state);
    throw new CanvasImageSubmissionError(state, error);
  }
}

export function canvasImageRequestLabel(state: CanvasImageRequest) {
  if (state.status === "sending") return "正在生图";
  if (state.status === "retry_wait") return legacyImageNetworkWait;
  if (state.status === "uncertain") return state.reason === "timeout" ? "请求超时，结果待确认" : uncertainImageRequestLabel;
  return "生图请求失败";
}

export function canvasImageRequestRequiresConfirmation(state?: CanvasImageRequest, legacyWait?: string, providerTaskId?: string) {
  return !providerTaskId && (state?.status === "uncertain" || state?.status === "sending" || legacyWait === legacyImageNetworkWait);
}
