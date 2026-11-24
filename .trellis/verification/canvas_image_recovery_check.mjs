import assert from "node:assert/strict";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import ts from "typescript";
import { trackCanvasImageSubmission, resumeCanvasImageRequest } from "../../src/lib/canvas/image-request.ts";

let checkpoint;
let posts = 0;
const save = async (state) => { checkpoint = state; };
const isNetworkError = (error) => error instanceof Error && (error.name === "TimeoutError" || Boolean(error.cause?.code));
const refuse = async () => {
  posts += 1;
  assert.equal(checkpoint.status, "sending");
  throw new Error("fetch failed", { cause: Object.assign(new Error("connection refused"), { code: "ECONNREFUSED" }) });
};

for (const attempt of [1, 2, 3, 4, 5]) {
  const before = Date.now();
  await assert.rejects(trackCanvasImageSubmission({ previous: checkpoint, save }, "primary", refuse, isNetworkError));
  assert.equal(checkpoint.attempt, attempt);
  assert.equal(checkpoint.status, "retry_wait");
  assert.ok(Date.parse(checkpoint.retryAt) >= before + 30_000);
}
assert.equal(posts, 5);

checkpoint = undefined;
await assert.rejects(trackCanvasImageSubmission({ save }, "primary", async (markResponse) => {
  assert.equal(checkpoint.status, "sending");
  await markResponse(new Response(null, { headers: { "x-request-id": "image-request-42" } }));
  throw new DOMException("Deadline exceeded", "TimeoutError");
}, isNetworkError));
assert.equal(checkpoint.status, "retry_wait");
assert.equal(checkpoint.requestId, "image-request-42");
assert.equal(resumeCanvasImageRequest({ ...checkpoint, status: "sending" })?.status, "uncertain");
assert.equal(resumeCanvasImageRequest(undefined), undefined);
assert.equal(resumeCanvasImageRequest({ ...checkpoint, status: "failed" })?.status, "failed");

const imageGenerationSource = ts.createSourceFile("image-generation.ts", readFileSync("src/lib/image-generation.ts", "utf8"), ts.ScriptTarget.Latest, true);
const requestDeclaration = imageGenerationSource.statements.find((statement) => ts.isFunctionDeclaration(statement) && statement.name?.text === "requestTrackedCanvasImage" && statement.body);
const implementation = ts.transpileModule(requestDeclaration.getText(imageGenerationSource), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
const requestTracked = Function("trackCanvasImageSubmission", "imageRequestTimeoutMs", "fetchImageTransport", "isImageNetworkUnavailableError", `${implementation}\nreturn requestTrackedCanvasImage;`)(trackCanvasImageSubmission, 500, fetch, isNetworkError);
let submissions = 0;
const server = createServer((request, response) => {
  assert.equal(request.method, "POST");
  submissions += 1;
  response.writeHead(200, { "x-request-id": "body-stalled" });
  response.flushHeaders();
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
try {
  checkpoint = undefined;
  await assert.rejects(requestTracked(`http://127.0.0.1:${server.address().port}`, { method: "POST" }, "primary", { save }, (_response, body) => JSON.parse(body)));
  assert.equal(submissions, 1);
  assert.equal(checkpoint.status, "retry_wait");
  assert.equal(checkpoint.requestId, "body-stalled");
} finally {
  server.closeAllConnections();
  await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
}
console.log("Canvas image submission checkpoints, repeated network retries, timeout and restart classification passed.");
