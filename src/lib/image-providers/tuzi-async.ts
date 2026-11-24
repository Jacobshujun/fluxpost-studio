import { ImageProviderError, type NormalizedImageProviderResponse } from "./contracts";

const receiptPrefix = "tuzi:";

export type TuziImageTask = {
  id?: string;
  task_id?: string;
  status?: string;
  video_url?: string;
  error?: { message?: string };
};

export function getTuziTask(task: TuziImageTask & { data?: TuziImageTask }) {
  return task?.data ?? task;
}

export function requireTuziTaskId(task: TuziImageTask) {
  const id = task?.id ?? task?.task_id;
  if (typeof id !== "string" || !/^[\w-]{1,160}$/.test(id)) throw new Error("Tuzi response missing a valid task ID.");
  return `${receiptPrefix}${id}`;
}

export function isTuziTaskReceipt(receipt: string) {
  return receipt.startsWith(receiptPrefix);
}

export function tuziTaskLookupId(receipt: string) {
  const id = receipt.slice(receiptPrefix.length);
  if (!isTuziTaskReceipt(receipt) || !/^[\w-]{1,160}$/.test(id)) throw new Error("Invalid Tuzi task receipt.");
  return id;
}

type StepResult = { taskId: string; status: string; images?: NormalizedImageProviderResponse };

export async function runTuziStep(resumeId: string | undefined, io: {
  submit: () => Promise<TuziImageTask>;
  query: (taskId: string) => Promise<TuziImageTask | undefined>;
  save: (taskId: string, status: string) => Promise<void>;
  redactError: (message: string) => string;
}): Promise<StepResult> {
  const task = resumeId ? await io.query(resumeId) : await io.submit();
  if (resumeId && task === undefined) return { taskId: resumeId, status: "processing" };
  if (!task) throw new Error("Tuzi submission missing a task ID.");
  const taskId = requireTuziTaskId(task);
  if (resumeId && taskId !== resumeId) throw acceptedError("Tuzi status response returned a different task ID.");
  const status = task.status;
  const failed = status === "failed" || status === "cancelled" || status === "expired";
  await io.save(taskId, failed ? "failed" : status || "unknown");
  if (failed) {
    const message = typeof task.error?.message === "string" ? io.redactError(task.error.message).slice(0, 240) : "";
    throw acceptedError(`Tuzi image task ${status}.${message ? ` ${message}` : ""}`);
  }
  if (status === "queued" || status === "in_progress" || status === "processing") return { taskId, status };
  if (status !== "completed") throw acceptedError("Tuzi image task returned an unrecognized status.");
  const url = typeof task.video_url === "string" ? URL.parse(task.video_url) : null;
  if (url?.protocol !== "https:" || url.username || url.password) throw acceptedError("Tuzi completed task did not contain a usable image URL.");
  return { taskId, status, images: { data: [{ url: url.href }] } };
}

function acceptedError(message: string) {
  return new ImageProviderError(message, { category: "provider", retryable: false, failoverAllowed: false, taskAccepted: true });
}
