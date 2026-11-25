import assert from "node:assert/strict";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import ts from "typescript";
import { trackCanvasImageSubmission, resumeCanvasImageRequest, recordCanvasImageRequest } from "../../src/lib/canvas/image-request.ts";

let checkpoint;
let posts = 0;
let history;
const save = async (state) => { checkpoint = structuredClone(state); history = recordCanvasImageRequest(history, state); };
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
const contractsSource = ts.createSourceFile("contracts.ts", readFileSync("src/lib/image-providers/contracts.ts", "utf8"), ts.ScriptTarget.Latest, true);
const errorDeclaration = contractsSource.statements.find((statement) => ts.isClassDeclaration(statement) && statement.name?.text === "ImageProviderError");
const errorImplementation = ts.transpileModule(errorDeclaration.getText(contractsSource).replace(/^export /, ""), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
const ImageProviderError = Function(`${errorImplementation}\nreturn ImageProviderError;`)();
const requestDeclaration = imageGenerationSource.statements.find((statement) => ts.isFunctionDeclaration(statement) && statement.name?.text === "requestTrackedCanvasImage" && statement.body);
const implementation = ts.transpileModule(requestDeclaration.getText(imageGenerationSource), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
const providerLogs = [];
const httpError = (_label, status, body) => new ImageProviderError(`HTTP ${status}: ${body}`, {
  category: "provider", retryable: [408, 409, 425, 429, 500, 502, 503, 504].includes(status), failoverAllowed: false,
});
const requestTracked = Function("trackCanvasImageSubmission", "imageRequestTimeoutMs", "fetchImageTransport", "isImageNetworkUnavailableError", "ImageProviderError", "toImageProviderHttpError", "recordExecutionLog", "maxImageAttempts", "getImageRetryDelayMs", "randomUUID", "imageTransportDiagnosticCode", `${implementation}\nreturn requestTrackedCanvasImage;`)(trackCanvasImageSubmission, 500, fetch, isNetworkError, ImageProviderError, httpError, async (entry) => { providerLogs.push(entry); }, 3, (attempt) => attempt === 1 ? 3500 : 9000, randomUUID, (error) => error.cause?.code);
let submissions = 0;
let responses = [];
let receivedClientId;
const server = createServer((request, response) => {
  assert.equal(request.method, "POST");
  receivedClientId = request.headers["x-client-request-id"];
  assert.match(receivedClientId, /^[a-f0-9-]{36}$/);
  assert.equal(checkpoint.clientRequestId, receivedClientId);
  assert.equal(checkpoint.phase, "request");
  submissions += 1;
  if (responses.length) {
    const [status, body] = responses.shift();
    response.writeHead(status, { "content-type": "application/json" });
    response.end(body);
    return;
  }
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
  assert.equal(checkpoint.phase, "response");
  assert.equal(checkpoint.httpStatus, 200);
  assert.equal(checkpoint.providerHost, `127.0.0.1:${server.address().port}`);
  assert.equal(checkpoint.clientRequestId, receivedClientId);
  assert.equal(checkpoint.failure, "timeout");
  const url = `http://127.0.0.1:${server.address().port}`;
  const parse = (_response, body) => JSON.parse(body);
  for (const status of [503, 429]) {
    checkpoint = undefined;
    responses = [[status, "busy"], [200, '{"ok":true}']];
    const before = Date.now();
    await assert.rejects(requestTracked(url, { method: "POST" }, "primary", { save }, parse, true));
    assert.equal(checkpoint.status, "retry_wait");
    assert.equal(checkpoint.httpStatus, status);
    assert.equal(checkpoint.providerAttempts, 1);
    assert.ok(Date.parse(checkpoint.retryAt) >= before + 3500);
    assert.deepEqual(await requestTracked(url, { method: "POST" }, "primary", { save, previous: checkpoint }, parse, true), { ok: true });
    assert.equal(checkpoint.phase, "received");
    assert.equal(checkpoint.httpStatus, 200);
  }
  checkpoint = { attempt: 9, status: "retry_wait", reason: "provider", providerAttempts: 1 };
  responses = [[503, "busy"], [503, "busy"]];
  await assert.rejects(requestTracked(url, { method: "POST" }, "primary", { save, previous: checkpoint }, parse, true));
  assert.equal(checkpoint.providerAttempts, 2);
  await assert.rejects(requestTracked(url, { method: "POST" }, "primary", { save, previous: checkpoint }, parse, true), /HTTP 503/);
  assert.equal(checkpoint.status, "failed");
  responses = [[400, "invalid"]];
  await assert.rejects(requestTracked(url, { method: "POST" }, "primary", { save }, parse, true), /HTTP 400/);
  assert.equal(checkpoint.status, "failed");
  responses = [[499, "connection closed"]];
  await assert.rejects(requestTracked(url, { method: "POST" }, "primary", { save }, parse, true));
  assert.equal(checkpoint.status, "uncertain");
  assert.equal(checkpoint.httpStatus, 499);
  responses = [[200, "invalid json"]];
  await assert.rejects(requestTracked(url, { method: "POST" }, "primary", { save }, parse, true));
  assert.equal(checkpoint.status, "uncertain");
  assert.equal(checkpoint.httpStatus, 200);
  assert.equal(checkpoint.phase, "parse");
  assert.equal(checkpoint.failure, "response");
  assert.equal(history.at(-1).phase, "parse");
  assert.equal(history.filter((entry) => entry.clientRequestId === checkpoint.clientRequestId).length, 1);
  responses = [[400, 'fixture-secret Bearer abcdef api_key=private https://provider.test/path?token=private']];
  await assert.rejects(requestTracked(`${url}/fixture-secret/v1/images/edits?token=private`, { method: "POST" }, "primary", { save }, parse, true));
  assert.equal(checkpoint.status, "failed");
  assert.equal(checkpoint.failure, "http");
  assert.equal(checkpoint.endpointPath, "/images/edits");
  assert.ok(!/fixture-secret|abcdef|private|provider\.test/.test(JSON.stringify(checkpoint)));
  const retained = JSON.parse(JSON.stringify(history));
  for (let index = 0; index < 25; index += 1) {
    history = recordCanvasImageRequest(history, { ...checkpoint, clientRequestId: `request-${index}` });
  }
  assert.equal(history.length, 20);
  assert.equal(history[0].clientRequestId, "request-5");
  assert.equal(retained.at(-1).clientRequestId, checkpoint.clientRequestId);
  responses = [[503, "busy"]];
  await assert.rejects(requestTracked(url, { method: "POST" }, "primary", { save }, parse));
  assert.equal(checkpoint.status, "uncertain");
  assert.equal(responses.length, 0);
  const controller = new AbortController();
  controller.abort();
  const beforeCancel = submissions;
  await assert.rejects(requestTracked(url, { method: "POST" }, "primary", { save, signal: controller.signal }, parse, true));
  assert.equal(submissions, beforeCancel);
  assert.ok(providerLogs.some((entry) => entry.details.status === 503));
  const refusedUrl = url;
  server.closeAllConnections();
  await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  await assert.rejects(requestTracked(refusedUrl, { method: "POST" }, "primary", { save }, parse, true));
  assert.equal(checkpoint.status, "retry_wait");
  assert.equal(checkpoint.phase, "request");
  assert.equal(checkpoint.httpStatus, undefined);
  assert.ok(checkpoint.errorCode);
  assert.equal(checkpoint.failure, "network");
} finally {
  server.closeAllConnections();
  if (server.listening) await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
}
console.log("Canvas image checkpoints, durable diagnostics/history, redaction, bounded HTTP retries, async errors, timeout, and cancellation passed.");
