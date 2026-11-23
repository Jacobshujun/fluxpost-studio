import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { runLingSuanStep } = require("tsx/cjs/api").require("../../src/lib/image-providers/lingsuan-async.ts", import.meta.url);
const id = "imgtask_fixture";
const completed = { task_id: id, status: "completed", image_url: "https://example.invalid/result.png" };
const requests = [];
let saved;
const io = (reply) => ({
  submit: async () => { requests.push("POST"); return { task_id: id, status: "processing" }; },
  query: async (taskId) => { requests.push(`GET ${taskId}`); return reply; },
  save: async (taskId, status) => { saved = { taskId, status }; },
});
assert.deepEqual(await runLingSuanStep(undefined, io()), { taskId: id, status: "processing" });
assert.deepEqual(saved, { taskId: id, status: "processing" });
for (const reply of [undefined, { task_id: id, status: "processing" }]) {
  const receipt = structuredClone(saved);
  assert.equal((await runLingSuanStep(receipt.taskId, io(reply))).taskId, id);
}
assert.deepEqual((await runLingSuanStep(saved.taskId, io(completed))).images, { data: [{ url: completed.image_url }] });
assert.deepEqual(requests, ["POST", `GET ${id}`, `GET ${id}`, `GET ${id}`]);
for (const reply of [{ task_id: id, status: "expired" }, { task_id: id, status: "failed" }, { ...completed, task_id: "imgtask_different" }, { task_id: id, status: "completed" }, { task_id: id, status: "unknown" }]) {
  await assert.rejects(runLingSuanStep(id, io(reply)));
}
await assert.rejects(runLingSuanStep(undefined, { ...io(), submit: async () => ({ status: "processing" }) }), /ID/);
await assert.rejects(runLingSuanStep(id, { ...io(), submit: assert.fail, query: async () => { throw new Error("HTTP 410"); } }), /410/);
assert.equal(requests.filter((method) => method === "POST").length, 1);
console.log("LingSuan receipt, GET-only recovery, completed image, expired and malformed responses passed.");
