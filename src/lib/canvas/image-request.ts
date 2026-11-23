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

const beforeSendCodes = new Set(["ENOTFOUND", "EAI_AGAIN", "ECONNREFUSED", "ENETUNREACH", "EHOSTUNREACH", "UND_ERR_CONNECT_TIMEOUT"]);

export class CanvasImageSubmissionError extends Error {
  readonly state: CanvasImageRequest;

  constructor(state: CanvasImageRequest, cause?: unknown) {
    super(state.status === "uncertain" ? uncertainImageRequestLabel : "未能连接到生图服务。", { cause });
    this.state = state;
  }
}

export function resumeCanvasImageRequest(state?: CanvasImageRequest, legacyWait?: string, startedAt?: string): CanvasImageRequest | undefined {
  if (state?.status === "sending") return { ...state, status: "uncertain", reason: "interrupted", updatedAt: new Date().toISOString() };
  if (state || legacyWait !== legacyImageNetworkWait) return state;
  const now = new Date().toISOString();
  return { status: "uncertain", reason: "interrupted", attempt: 1, startedAt: startedAt || now, updatedAt: now };
}

export async function trackCanvasImageSubmission<T>(
  control: CanvasImageSubmission,
  route: "primary" | "backup",
  send: (markResponse: (response: Response) => Promise<void>) => Promise<T>,
) {
  control.signal?.throwIfAborted();
  const now = new Date().toISOString();
  let state: CanvasImageRequest = {
    status: "sending", attempt: (control.previous?.attempt ?? 0) + 1, startedAt: now, updatedAt: now, route,
  };
  await control.save(state);
  control.signal?.throwIfAborted();
  let responseSeen = false;
  const markResponse = async (response: Response) => {
    responseSeen = true;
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
    const safe = !responseSeen && isBeforeSend(error);
    const delay = safe ? [30_000, 60_000][state.attempt - 1] : undefined;
    state = {
      ...state,
      status: delay ? "retry_wait" : safe ? "failed" : "uncertain",
      reason: !safe && error instanceof Error && /timeout|timed out/i.test(`${error.name} ${error.message}`) ? "timeout" : undefined,
      retryAt: delay ? new Date(Date.now() + delay).toISOString() : undefined,
      updatedAt: new Date().toISOString(),
    };
    await control.save(state);
    throw new CanvasImageSubmissionError(state, error);
  }
}

function isBeforeSend(error: unknown): boolean {
  for (let current = error, depth = 0; current && typeof current === "object" && depth < 8; depth += 1) {
    const cause = current as { code?: string; cause?: unknown; errors?: unknown[] };
    if (cause.errors) return cause.errors.length > 0 && cause.errors.every(isBeforeSend);
    if (cause.code && beforeSendCodes.has(cause.code)) return true;
    current = cause.cause;
  }
  return false;
}

export function canvasImageRequestLabel(state: CanvasImageRequest) {
  if (state.status === "sending") return "正在生图";
  if (state.status === "retry_wait") return "等待自动重试";
  if (state.status === "uncertain") return state.reason === "timeout" ? "请求超时，结果待确认" : uncertainImageRequestLabel;
  return "生图请求失败";
}

export function canvasImageRequestRequiresConfirmation(state?: CanvasImageRequest, legacyWait?: string, providerTaskId?: string) {
  return !providerTaskId && (state?.status === "uncertain" || state?.status === "sending" || legacyWait === legacyImageNetworkWait);
}
