import { ImageProviderError, type NormalizedImageProviderResponse } from "./contracts";

type LingSuanTask = {
  task_id?: string;
  status?: string;
  image_url?: string;
  result?: NormalizedImageProviderResponse;
};

type StepResult = { taskId: string; status: string; images?: NormalizedImageProviderResponse };

export function requireLingSuanTaskId(task: LingSuanTask) {
  if (typeof task?.task_id !== "string" || !/^imgtask_[\w-]{1,160}$/.test(task.task_id)) throw new Error("LingSuan response missing a valid task ID.");
  return task.task_id;
}

function acceptedError(message: string) {
  return new ImageProviderError(message, { category: "provider", retryable: false, failoverAllowed: false, taskAccepted: true });
}

export async function runLingSuanStep(resumeId: string | undefined, io: {
  submit: () => Promise<LingSuanTask>;
  query: (taskId: string) => Promise<LingSuanTask | undefined>;
  save: (taskId: string, status: string) => Promise<void>;
}): Promise<StepResult> {
  const task = resumeId ? await io.query(resumeId) : await io.submit();
  if (resumeId && task === undefined) return { taskId: resumeId, status: "processing" };
  if (!task) throw new Error("LingSuan submission missing a task ID.");
  const taskId = requireLingSuanTaskId(task);
  if (resumeId && resumeId !== taskId) throw acceptedError("LingSuan status response returned a different task ID.");
  const status = task.status;
  const terminalFailure = status === "failed" || status === "expired" || status === "cancelled";
  await io.save(taskId, terminalFailure ? "failed" : status || "unknown");
  if (terminalFailure) throw acceptedError(`LingSuan image task ${taskId}: ${status}.`);
  if (status === "processing" || status === "pending" || status === "queued") return { taskId, status };
  if (status !== "completed") throw acceptedError(`LingSuan image task ${taskId}: unrecognized status.`);
  const result = task.result?.data;
  const items = Array.isArray(result) && result.length ? result : task.image_url ? [{ url: task.image_url }] : [];
  if (!items.length) throw acceptedError("LingSuan completed task did not contain a usable image.");
  const data = items.map((item) => {
    if (typeof item?.b64_json === "string" && item.b64_json) return { b64_json: item.b64_json };
    const url = typeof item?.url === "string" ? URL.parse(item.url) : null;
    if (url?.protocol === "https:" && !url.username && !url.password) return { url: url.href };
    throw acceptedError("LingSuan completed task did not contain a usable image.");
  });
  return { taskId, status, images: { data } };
}
