import { readFileSync } from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import ts from "typescript";
import vm from "node:vm";

const projectRoot = process.cwd();

function read(relativePath) {
  return readFileSync(path.join(projectRoot, relativePath), "utf8");
}

function assertContains(source, pattern, message) {
  if (!pattern.test(source)) {
    throw new Error(message);
  }
}

const concurrency = read("src/lib/concurrency.ts");
const imageGeneration = read("src/lib/image-generation.ts");
const openai = read("src/lib/openai.ts");
const sourceTagging = read("src/lib/source-tagging.ts");
const tikhub = read("src/lib/tikhub.ts");
const mediaCache = read("src/lib/media-cache.ts");
const feishu = read("src/lib/feishu-cli.ts");
const simpleRuns = read("src/lib/simple-runs.ts");

assertContains(concurrency, /crawl:\s*readConcurrencyEnv\("WORKER_CRAWL_CONCURRENCY",\s*12,\s*50\)/, "Crawl pool must default to 12 and cap at 50.");
assertContains(concurrency, /media:\s*readConcurrencyEnv\("WORKER_MEDIA_CONCURRENCY",\s*30,\s*100\)/, "Media pool must default to 30 and cap at 100.");
assertContains(concurrency, /gpt:\s*readConcurrencyEnv\("WORKER_GPT_CONCURRENCY",\s*50,\s*50\)/, "GPT pool must default to 50 and cap at 50.");
assertContains(
  concurrency,
  /localImage:\s*readConcurrencyEnv\("WORKER_LOCAL_IMAGE_CONCURRENCY",\s*1,\s*1\)/,
  "Local image workflow pool must stay serialized for single-GPU ComfyUI workflows.",
);
assertContains(
  concurrency,
  /libraryThumbnail:\s*readConcurrencyEnv\("WORKER_LIBRARY_THUMBNAIL_CONCURRENCY",\s*4,\s*4\)/,
  "Library thumbnail generation must use a dedicated four-slot pool.",
);
assertContains(
  concurrency,
  /localVideo:\s*readConcurrencyEnv\("WORKER_LOCAL_VIDEO_CONCURRENCY",\s*1,\s*4\)/,
  "Local video encoding must default to one worker and have a hard cap of four.",
);
assertContains(
  concurrency,
  /feishu:\s*readConcurrencyEnv\("WORKER_FEISHU_CONCURRENCY",\s*50,\s*50\)/,
  "Feishu pool must default to 50 and cap at 50.",
);
assertContains(
  concurrency,
  /feishuAttachment:\s*readConcurrencyEnv\("WORKER_FEISHU_ATTACHMENT_CONCURRENCY",\s*3,\s*10\)/,
  "Feishu attachment pool must default to 3 and cap at 10.",
);
assertContains(concurrency, /production:\s*readConcurrencyEnv\("WORKER_PRODUCTION_CONCURRENCY",\s*30,\s*50\)/, "Production pool must default to 30 and cap at 50.");
assertContains(concurrency, /distributionRecord:\s*readConcurrencyEnv\("WORKER_DISTRIBUTION_RECORD_CONCURRENCY",\s*2,\s*10\)/, "Distribution record pool must default to 2 and cap at 10.");
assertContains(concurrency, /distributionGpt:\s*readConcurrencyEnv\("WORKER_DISTRIBUTION_GPT_CONCURRENCY",\s*6,\s*15\)/, "Distribution GPT pool must be isolated from main generation.");
assertContains(concurrency, /distributionFeishuRead:\s*readConcurrencyEnv\("WORKER_DISTRIBUTION_FEISHU_READ_CONCURRENCY",\s*2,\s*10\)/, "Distribution Feishu read pool must stay conservative.");
assertContains(concurrency, /distributionFeishuWrite:\s*readConcurrencyEnv\("WORKER_DISTRIBUTION_FEISHU_WRITE_CONCURRENCY",\s*1,\s*3\)/, "Distribution Feishu write pool must stay serialized by default.");
assertContains(concurrency, /runWithConcurrencyPool/, "Global concurrency runner must be exported.");
assertContains(concurrency, /mapWithConcurrency/, "Shared bounded mapper must be exported.");

assertContains(openai, /runWithConcurrencyPool\("gpt"/, "Text generation must use the GPT concurrency pool.");
assertContains(sourceTagging, /runWithConcurrencyPool\("gpt"/, "Source tagging model calls must use the GPT concurrency pool.");
assertContains(sourceTagging, /mapWithConcurrency\(items,\s*concurrencyConfig\.gpt/, "Source tagging item fan-out must be bounded by GPT concurrency.");

assertContains(imageGeneration, /runWithConcurrencyPool\("image"/, "Image generation calls must use the image concurrency pool.");
assertContains(imageGeneration, /runComfyUiKleinImageTask/, "Klein-routed image tasks must use the local ComfyUI image path.");
assertContains(read("src/lib/comfyui-klein.ts"), /runWithConcurrencyPool\("localImage"/, "ComfyUI Klein must use the serialized local image pool.");
assertContains(read("src/lib/canvas/media-tools.ts"), /runWithConcurrencyPool\("localVideo"/, "Canvas FFmpeg reconstruction must use the local video pool.");
assertContains(
  imageGeneration,
  /Math\.min\(Math\.max\(Math\.floor\(candidate\),\s*1\),\s*concurrencyConfig\.image\)/,
  "Image task concurrency must be capped by the global image pool limit.",
);

assertContains(tikhub, /runWithConcurrencyPool\("crawl"/, "TikHub HTTP calls must use the crawl concurrency pool.");
assertContains(mediaCache, /mapWithConcurrency\(items,\s*concurrencyConfig\.media/, "Media cache fan-out must use the media concurrency setting.");

assertContains(feishu, /runWithConcurrencyPool\("feishu"/, "Feishu CLI invocations must use the Feishu concurrency pool.");
assertContains(
  feishu,
  /mapWithConcurrency\(posts,\s*concurrencyConfig\.feishuAttachment/,
  "Feishu attachment uploads must be bounded by the lower attachment concurrency.",
);

assertContains(simpleRuns, /mapWithConcurrency\(normalizedInput\.platforms,\s*concurrencyConfig\.crawl/, "Simple-mode platform crawling must be concurrent and bounded.");
assertContains(simpleRuns, /const productionConcurrency = isSimpleRunDongchediPageMode\(normalizedInput\) \? 1 : concurrencyConfig\.production/, "Simple-mode production must keep global concurrency while Dongchedi page tasks remain serial.");
assertContains(simpleRuns, /mapWithConcurrency\(productionItems,\s*productionConcurrency/, "Simple-mode production must use the selected bounded concurrency.");
assertContains(simpleRuns, /runWithConcurrencyPool\("production"/, "Simple-mode post production must use the production pool.");
assertContains(simpleRuns, /taskConcurrency:\s*isSimpleRunDongchediPageMode\(normalizedInput\) \? 1 : concurrencyConfig\.image/, "Simple-mode image tasks must retain the global cap while Dongchedi page image work remains serial.");
assertContains(simpleRuns, /createRunUpdateQueue/, "Simple-mode concurrent progress writes must use a serialized run update queue.");

const canvasRuns = read("src/lib/canvas/runs.ts");
assertContains(canvasRuns, /concurrencyConfig\.canvasRun/, "Canvas queue consumers must use bounded worker concurrency.");
assertContains(canvasRuns, /activeWorkers/, "Canvas queue worker state must track parallel consumers.");

console.log("Concurrency pool integration check passed.");

const compiled = ts.transpileModule(concurrency, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
for (const [value, expected] of [[undefined, 32], ["", 32], ["invalid", 32], ["Infinity", 32], ["1", 1], ["8", 8], ["32", 32], ["64", 64], ["100", 100], ["300", 300], ["0", 32], ["-5", 32], ["20.9", 32]]) {
  const instance = { exports: {} };
  vm.runInNewContext(compiled, { module: instance, exports: instance.exports, process: { env: value === undefined ? {} : { WORKER_CANVAS_RUN_CONCURRENCY: value } } });
  assert.equal(instance.exports.concurrencyConfig.canvasRun, expected, `Canvas configuration ${value}`);
  assert.equal(instance.exports.concurrencyConfig.image, 100, "Image pool remains unchanged");
}

await checkLiveCanvasWorkerLimit();
await checkLiveImageWorkerLimit();

async function checkLiveCanvasWorkerLimit() {
  const processFixture = { pid: 1, env: { WORKER_CANVAS_RUN_CONCURRENCY: "48" } };
  const limits = { exports: {} };
  vm.runInNewContext(compiled, { module: limits, exports: limits.exports, process: processFixture });
  const queued = Array.from({ length: 301 }, (_, index) => `run-${index}`);
  const callbacks = [];
  const holding = new Map();
  const claimedBy = [];
  const completed = [];
  const sharedGlobal = {};
  const database = {
    recoverCanvasIterationRuns: async () => {},
    requeueExpiredCanvasRunQueueItemsWithProviderTasks: async () => {},
    getNextCanvasImageQueueWakeAt: async () => undefined,
    countReadyCanvasRunQueueItems: async (limit) => Math.min(queued.length, limit),
    claimNextCanvasRunQueueItem: async (workerId) => {
      const runId = queued.shift();
      if (!runId) return undefined;
      claimedBy.push(workerId);
      return { id: runId, runId };
    },
    getCanvasRunFromDb: async (id) => ({ id }),
    saveCanvasRunToDb: async (run) => {
      if (run.status === "running") await new Promise((resolve) => holding.set(run.id, resolve));
      return run;
    },
    listCanvasNodeRunsFromDb: async () => [],
    finishCanvasRunQueueItem: async (id, _workerId, status) => {
      assert.equal(status, "completed");
      holding.delete(id);
      completed.push(id);
    },
  };
  const workerCode = ts.transpileModule(canvasRuns, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const loadWorker = () => {
    const worker = { exports: {} };
    vm.runInNewContext(workerCode, {
      module: worker, exports: worker.exports, globalThis: sharedGlobal, process: processFixture, AbortController,
      setTimeout: (callback) => callbacks.push(callback), setInterval: () => 0, clearInterval: () => {},
      require: (name) => {
        if (name === "../concurrency") return limits.exports;
        if (name === "../database") return database;
        if (name === "./graph") return { buildCanvasRunPlan: () => ({ steps: [], includedNodeIds: [] }) };
        return {};
      },
    });
    return worker.exports.ensureCanvasRunWorker;
  };
  const flush = async () => {
    for (const callback of callbacks.splice(0)) callback();
    await new Promise(setImmediate);
  };
  const startupKick = loadWorker();
  const configKick = loadWorker();
  processFixture.env.FLUXPOST_DISABLE_BACKGROUND_WORKERS = "1";
  startupKick();
  assert.equal(callbacks.length, 0);
  delete processFixture.env.FLUXPOST_DISABLE_BACKGROUND_WORKERS;
  startupKick();
  startupKick();
  await flush();
  assert.equal(holding.size, 48);

  processFixture.env.WORKER_CANVAS_RUN_CONCURRENCY = "300";
  configKick();
  startupKick();
  await flush();
  assert.equal(holding.size, 300);
  assert.equal(new Set(claimedBy).size, 300, "Workers have independent lease identities");

  processFixture.env.WORKER_CANVAS_RUN_CONCURRENCY = "32";
  for (const releaseRun of [...holding.values()].slice(0, 268)) releaseRun();
  await flush();
  assert.equal(completed.length, 268);
  assert.equal(holding.size, 32);
  assert.equal(claimedBy.length, 300, "Excess workers must retire before claiming again");
  assert.equal(sharedGlobal.__fluxpostCanvasQueue.activeWorkers.size, 32);

  holding.values().next().value();
  await flush();
  assert.equal(holding.size, 32);
  assert.equal(claimedBy.length, 301, "Remaining workers continue to claim queued jobs");
  for (const releaseRun of holding.values()) releaseRun();
  await flush();
  assert.equal(completed.length, 301);
  assert.equal(sharedGlobal.__fluxpostCanvasQueue.activeWorkers.size, 0, "Settled workers release their slots");
  processFixture.env.WORKER_CANVAS_RUN_CONCURRENCY = String(Number.MAX_SAFE_INTEGER);
  startupKick();
  await flush();
  assert.equal(sharedGlobal.__fluxpostCanvasQueue.sequence, 300, "Empty queues do not allocate workers for configured slots");
  queued.push("extra");
  startupKick();
  await flush();
  assert.equal(sharedGlobal.__fluxpostCanvasQueue.sequence, 301, "Start only as many workers as there is ready work");
  holding.values().next().value();
  await flush();
}

async function checkLiveImageWorkerLimit() {
  const processFixture = { env: { WORKER_IMAGE_CONCURRENCY: "2" } };
  const sharedGlobal = {};
  const loadPoolModule = () => {
    const instance = { exports: {} };
    vm.runInNewContext(compiled, { module: instance, exports: instance.exports, globalThis: sharedGlobal, process: processFixture });
    return instance.exports;
  };
  const worker = loadPoolModule();
  const api = loadPoolModule();
  const inFlight = new Map();
  const requests = Array.from({ length: 305 }, (_, index) => worker.runWithConcurrencyPool("image", () => new Promise((resolve) => inFlight.set(index, resolve))));
  await Promise.resolve();
  assert.equal(inFlight.size, 2);
  processFixture.env.WORKER_IMAGE_CONCURRENCY = "300";
  api.refreshImageConcurrency();
  await Promise.resolve();
  assert.equal(inFlight.size, 300);
  processFixture.env.WORKER_IMAGE_CONCURRENCY = "1";
  api.refreshImageConcurrency();
  for (const release of [...inFlight.values()].slice(0, 299)) release();
  await new Promise(setImmediate);
  assert.equal(inFlight.size, 300);
  assert.equal(worker.getConcurrencySnapshot().image.active, 1);
  for (let index = 299; index < 305; index += 1) {
    inFlight.get(index)();
    await new Promise(setImmediate);
  }
  await Promise.all(requests);
  assert.equal(worker.getConcurrencySnapshot().image.queued, 0);
}
const loaded = { exports: {} };
Function("module", "exports", compiled)(loaded, loaded.exports);
const { runWithConcurrencyPool, getConcurrencySnapshot } = loaded.exports;
let release;
let started;
const entered = new Promise((resolve) => { started = resolve; });
const holding = new Promise((resolve) => { release = resolve; });
const first = runWithConcurrencyPool("localImage", async () => { started(); await holding; });
await entered;
const controller = new AbortController();
let cancelledCallback = false;
const waiter = runWithConcurrencyPool("localImage", async () => { cancelledCallback = true; }, { signal: controller.signal });
assert.equal(getConcurrencySnapshot().localImage.queued, 1);
const reason = new Error("Cancelled while waiting for image resource");
controller.abort(reason);
await assert.rejects(waiter, (error) => error === reason);
assert.deepEqual(getConcurrencySnapshot().localImage, { limit: 1, active: 1, queued: 0 });
assert.equal(cancelledCallback, false);
let nextRan = false;
const next = runWithConcurrencyPool("localImage", async () => { nextRan = true; });
assert.equal(getConcurrencySnapshot().localImage.queued, 1);
release();
await Promise.all([first, next]);
assert.equal(nextRan, true);
assert.deepEqual(getConcurrencySnapshot().localImage, { limit: 1, active: 0, queued: 0 });
await assert.rejects(runWithConcurrencyPool("localImage", async () => { throw new Error("Must not start"); }, { signal: controller.signal }), (error) => error === reason);
assert.deepEqual(getConcurrencySnapshot().localImage, { limit: 1, active: 0, queued: 0 });
console.log("Concurrency cancellation: aborted waiters leave the queue, preserve occupied capacity and admit later work.");
