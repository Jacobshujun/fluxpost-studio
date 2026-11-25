import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { promisify } from "node:util";
import vm from "node:vm";

const require = createRequire(import.meta.url);
const ts = require("typescript");
const root = process.cwd();
const cliSource = read("src/lib/feishu-cli.ts");
const mode = loadModule("src/lib/feishu-publish-mode.ts");
const batching = loadModule("src/lib/feishu-publish-batching.ts");
const verification = loadModule("src/lib/feishu-record-verification.ts");
const firstDay = Date.parse("2026-11-25T00:00:00+08:00");
const secondDay = Date.parse("2026-11-26T00:00:00+08:00");

for (const publishMode of ["full", "text", "media"]) {
  const fixture = createFixture();
  const posts = Array.from({ length: 11 }, (_, index) => makePost(`post-${index}`));
  const snapshots = [];
  const result = await fixture.publish(posts, {
    publishMode,
    writeMaterialDate: true,
    onChunkComplete: async (chunk) => {
      snapshots.push(chunk);
      fixture.setClock("2026-11-26T00:01:00+08:00");
    },
  });
  assert.equal(result.status, "published", JSON.stringify(result.recordFailures));
  assert.equal(snapshots.length, 2);
  assert.equal(result.recordMappings.length, 11);
  assert.equal(fixture.records.size, 11);
  for (const record of fixture.records.values()) {
    assert.equal(record["素材日期"], firstDay, "A batch must freeze its date across midnight and chunks.");
    if (publishMode === "media") assert.equal(Object.hasOwn(record, "动态标题"), false);
    if (publishMode === "text") assert.equal(Object.hasOwn(record, "内容标签"), false);
  }
  const repeatedPost = { ...posts[0], feishu: result.postStates[0].feishu };
  const createsBeforeRepeat = fixture.commands.filter((command) => command === "+record-batch-create").length;
  const repeated = await fixture.publish([repeatedPost], { publishMode, writeMaterialDate: true });
  assert.equal(repeated.status, "published", JSON.stringify(repeated.recordFailures));
  assert.equal(repeated.recordMappings[0].recordId, result.recordMappings[0].recordId);
  assert.equal(fixture.records.size, 11, "Repeated publishing must update the existing row.");
  assert.equal(fixture.records.get(repeated.recordMappings[0].recordId)["素材日期"], secondDay);
  assert.equal(fixture.commands.filter((command) => command === "+record-batch-create").length, createsBeforeRepeat);

  const historical = createFixture();
  const historicalResult = await historical.publish([makePost("historical")], { publishMode });
  assert.equal(historicalResult.status, "published");
  assert.equal(Object.hasOwn([...historical.records.values()][0], "素材日期"), false);
  if (publishMode === "media") assert.equal(historical.commands.includes("+record-upsert"), false);

  const missing = createFixture();
  const replacement = await missing.publish([
    { ...makePost("stale"), feishu: { recordId: "rec-missing", attachmentStatus: "uploaded", attachmentFileCount: 1 } },
  ], { publishMode, writeMaterialDate: true });
  assert.equal(replacement.status, "published", JSON.stringify(replacement.recordFailures));
  assert.notEqual(replacement.recordMappings[0].recordId, "rec-missing");
  assert.equal([...missing.records.values()][0]["素材日期"], firstDay);

  for (const fault of ["writeFailure", "wrongDate", "omittedDate"]) {
    const failed = createFixture({ fault });
    const failure = await failed.publish([makePost("failed")], { publishMode, writeMaterialDate: true });
    assert.equal(failure.status, "record_failed", `${publishMode} ${fault} must fail.`);
    assert.equal(failure.recordFailures.length, 1);
    assert.match(failure.recordFailures[0].error, /素材日期/);
    assert.ok(failure.recordFailures[0].recordId);
    assert.equal(failed.commands.includes("+record-upload-attachment"), false);
    if (publishMode === "media") {
      assert.equal(failure.postStates[0].feishu.attachmentStatus, "failed");
    }
  }
}

const mapped = createFixture({ fieldMap: { materialDate: "写入日期" } });
const mappedResult = await mapped.publish([makePost("mapped")], { publishMode: "text", writeMaterialDate: true });
assert.equal(mappedResult.status, "published");
assert.equal([...mapped.records.values()][0]["写入日期"], firstDay);
const disabled = createFixture({ fieldMap: { materialDate: "" } });
const disabledResult = await disabled.publish([makePost("disabled")], { publishMode: "media", writeMaterialDate: true });
assert.equal(disabledResult.status, "needs_config");
assert.equal(disabled.commands.length, 0);

const getDate = extractFunctions(cliSource, ["getFeishuMaterialDate"]).getFeishuMaterialDate;
assert.equal(getDate(new Date("2026-11-25T15:59:59.999Z")), firstDay);
assert.equal(getDate(new Date("2026-11-25T16:00:00.000Z")), secondDay);
assert.equal(getDate(new Date("2026-12-31T16:00:00.000Z")), Date.parse("2027-01-01T00:00:00+08:00"));

const dateExpectation = [{ recordId: "rec-date", fields: { "素材日期": firstDay }, dateFields: ["素材日期"] }];
for (const actual of [firstDay, "2026-11-25T00:00:00.000+08:00", "2026-11-24T16:00:00.000Z"]) {
  assert.equal(verification.verifyFeishuRecordFields(readBack(actual), dateExpectation).length, 0);
}
for (const actual of [null, "", "invalid", secondDay, "2026-11-25T00:00:00.000Z", "2026-11-24T16:00:00.000"]) {
  assert.equal(verification.verifyFeishuRecordFields(readBack(actual), dateExpectation).length, 1);
}
assert.equal(verification.verifyFeishuRecordFields(readBack(String(firstDay)), [
  { recordId: "rec-date", fields: { "素材日期": firstDay } },
]).length, 1, "Unmarked numeric fields must retain strict equality.");

const recovery = createFixture();
const recoveryOptions = { publishMode: "media", writeMaterialDate: true };
const recoveryPost = makePost("media-retry");
const original = await recovery.publish([recoveryPost], recoveryOptions);
recovery.setClock("2026-11-26T00:01:00+08:00");
recovery.setFault("writeFailure");
const failedRepeat = await recovery.publish([{ ...recoveryPost, feishu: original.postStates[0].feishu }], recoveryOptions);
assert.equal(failedRepeat.status, "record_failed");
assert.equal(failedRepeat.postStates[0].feishu.attachmentStatus, "uploaded");
const { persistPublishedPosts } = extractFunctions(read("src/lib/feishu-publish-queue.ts"), [
  "persistPublishedPosts", "isPostFullyPublished",
], { persistPostsSerially: async (posts) => posts });
const pendingPosts = await persistPublishedPosts([recoveryPost], failedRepeat, "media");
assert.equal(pendingPosts[0].status, "approved", "A failed date update must not count as published.");
recovery.setFault(undefined);
const retried = await recovery.publish(pendingPosts, recoveryOptions);
assert.equal(retried.status, "published");
assert.equal(recovery.commands.filter((command) => command === "+record-upload-attachment").length, 1);

await verifyQueueFlag();
console.log("Feishu material date check passed (3 modes, batch midnight, repeat, replacement, failures, mapping and queue persistence).");

function read(relativePath) {
  return readFileSync(path.join(root, relativePath), "utf8");
}

function loadModule(relativePath, mocks = {}, globals = {}) {
  const loadedModule = { exports: {} };
  const output = ts.transpileModule(read(relativePath), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
    fileName: relativePath,
  }).outputText;
  const context = vm.createContext({
    module: loadedModule,
    exports: loadedModule.exports,
    require: (id) => {
      if (Object.hasOwn(mocks, id)) return mocks[id];
      if (id.startsWith("node:")) return require(id);
      throw new Error(`Unmocked import ${id} in ${relativePath}`);
    },
    process: { cwd: () => root, env: {}, platform: process.platform, execPath: process.execPath },
    Error,
    ...globals,
  });
  vm.runInContext(output, context, { filename: relativePath });
  return loadedModule.exports;
}

function extractFunctions(source, names, globals = {}) {
  const parsed = ts.createSourceFile("fixture.ts", source, ts.ScriptTarget.Latest, true);
  const functions = parsed.statements.filter((node) => ts.isFunctionDeclaration(node) && names.includes(node.name?.text));
  assert.equal(functions.length, names.length);
  const output = ts.transpileModule(functions.map((node) => node.getText(parsed).replace(/^export /, "")).join("\n"), {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText;
  return vm.runInNewContext(`(function(){${output}\nreturn {${names.join(",")}};})()`, globals);
}

function makePost(id) {
  return {
    id, title: `Title ${id}`, body: `Body ${id}`, imageUrls: ["/generated/fixture.jpg"],
    contentTags: ["Tag"], ownerDisplayName: "Fixture Owner", taskKeyword: "Fixture Vehicle",
  };
}

function readBack(value) {
  return JSON.stringify({ fields: ["素材日期"], record_id_list: ["rec-date"], data: [[value]] });
}

function createFixture({ fault, fieldMap = {} } = {}) {
  let clock = Date.parse("2026-11-25T23:59:00+08:00");
  class FixtureDate extends Date {
    constructor(...values) {
      super(...(values.length ? values : [clock]));
    }
    static now() { return clock; }
  }
  const files = new Map();
  const records = new Map();
  const commands = [];
  const dateField = fieldMap.materialDate ?? "素材日期";
  let sequence = 0;
  const createRecord = (fields) => {
    const recordId = `rec-${++sequence}`;
    records.set(recordId, fields);
    return recordId;
  };
  const execFile = () => { throw new Error("Synchronous subprocess execution is forbidden in this fixture."); };
  execFile[promisify.custom] = async (_file, args) => {
    const command = args[1];
    commands.push(command);
    const argument = (name) => args[args.indexOf(name) + 1];
    const json = () => JSON.parse(files.get(path.resolve(root, argument("--json").slice(1))));
    let response = {};
    switch (command) {
      case "+record-batch-create": {
        const payload = json();
        response = { record_id_list: payload.rows.map((row) => createRecord(Object.fromEntries(
          payload.fields.map((name, index) => [name, row[index]]),
        ))) };
        break;
      }
      case "+record-upsert": {
        if (fault === "writeFailure") throw new Error("素材日期 write rejected");
        const recordId = args.includes("--record-id") ? argument("--record-id") : undefined;
        if (recordId && !records.has(recordId)) throw new Error('{"code":800030302,"message":"not_found"}');
        if (recordId) records.set(recordId, { ...records.get(recordId), ...json() });
        else response = { record_id_list: [createRecord(json())] };
        break;
      }
      case "+record-get": {
        const recordIds = args.flatMap((value, index) => value === "--record-id" ? [args[index + 1]] : []);
        const fields = args.flatMap((value, index) => value === "--field-id" ? [args[index + 1]] : []);
        response = {
          fields, record_id_list: recordIds,
          data: recordIds.map((recordId) => fields.map((name) => {
            const value = records.get(recordId)?.[name];
            if (name !== dateField) return value;
            if (fault === "omittedDate") return null;
            return new Date(fault === "wrongDate" ? secondDay : value).toISOString();
          })),
        };
        break;
      }
      case "+record-upload-attachment": break;
      default: throw new Error(`Unexpected CLI command ${command}`);
    }
    return { stdout: JSON.stringify(response), stderr: "" };
  };
  const service = loadModule("src/lib/feishu-cli.ts", {
    "node:child_process": { execFile },
    "node:fs": { existsSync: () => false },
    "node:fs/promises": {
      mkdir: async () => undefined,
      writeFile: async (filePath, contents) => { files.set(path.resolve(filePath), contents); },
    },
    "./config": { appConfig: {
      feishuCliBin: "fixture-cli.exe", feishuCliArgs: "", feishuAppId: "fixture-app", feishuAppSecret: "fixture-secret",
      feishuBitableAppToken: "fixture-token", feishuBitableTableId: "tbl-fixture", feishuBitableFieldMap: JSON.stringify(fieldMap),
      feishuNotifyChatId: "", feishuNotifyUserId: "",
    } },
    "./activity-log": { recordExecutionLog: async () => undefined },
    "./concurrency": {
      concurrencyConfig: { feishuAttachment: 1, media: 1 },
      mapWithConcurrency: async (items, _limit, operation) => Promise.all(items.map(operation)),
      runWithConcurrencyPool: async (_pool, operation) => operation(),
    },
    "./feishu-publish-batching": batching,
    "./feishu-cli-identity": { ensureFeishuCliIdentity: async () => undefined },
    "./feishu-publish-mode": mode,
    "./feishu-record-verification": verification,
    "./runtime-media-materializer": { materializeRuntimeMedia: async () => ({
      filePath: path.join(root, "data/feishu-outbox/fixture.jpg"), cleanup: async () => undefined,
    }) },
  }, { Date: FixtureDate });
  return {
    records, commands, publish: service.publishPostsToFeishu,
    setClock: (value) => { clock = Date.parse(value); },
    setFault: (value) => { fault = value; },
  };
}

async function verifyQueueFlag() {
  const jobs = [];
  const queue = extractFunctions(read("src/lib/feishu-publish-queue.ts"), [
    "enqueueFeishuPublishJob", "normalizePosts", "findEquivalentQueuedJob", "sortIds",
  ], {
    defaultOwnerUserId: "fixture-owner",
    randomUUID: () => `${jobs.length}-fixture`,
    normalizeFeishuPublishMode: mode.normalizeFeishuPublishMode,
    readFeishuPublishJobsFromDb: async () => JSON.parse(JSON.stringify(jobs)),
    saveFeishuPublishJobToDb: async (job) => { jobs.push(JSON.parse(JSON.stringify(job))); },
    ensureFeishuPublishQueueWorker: () => undefined,
    recordExecutionLog: async () => undefined,
    buildPublishProgress: () => ({}),
  });
  const posts = [makePost("queue")];
  const historical = await queue.enqueueFeishuPublishJob(posts);
  delete jobs[0].writeMaterialDate;
  assert.equal((await queue.enqueueFeishuPublishJob(posts)).id, historical.id);
  const dated = await queue.enqueueFeishuPublishJob(posts, { writeMaterialDate: true });
  assert.equal(jobs.length, 2, "A review job must not deduplicate against an undated historical job.");
  assert.equal(jobs[1].writeMaterialDate, true, "The date flag must survive JSON persistence.");
  assert.equal((await queue.enqueueFeishuPublishJob(posts, { writeMaterialDate: true })).id, dated.id);
  jobs[1].status = "completed";
  const repeated = await queue.enqueueFeishuPublishJob(posts, { writeMaterialDate: true });
  assert.notEqual(repeated.id, dated.id);
  assert.equal(jobs.length, 3);
}
