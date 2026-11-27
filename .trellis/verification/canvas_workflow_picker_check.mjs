import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import ts from "typescript";

const read = (file) => readFileSync(file, "utf8");
const transpile = (source) => ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText;
function load(file, dependencies = {}) {
  const loaded = { exports: {} };
  Function("module", "exports", "require", transpile(read(file)))(loaded, loaded.exports, (name) => {
    assert(name in dependencies, name);
    return dependencies[name];
  });
  return loaded.exports;
}

const postgres = process.argv.includes("--postgres");
const schema = `workflow_picker_${process.pid}_${Date.now()}`;
const sqlite = postgres ? undefined : new DatabaseSync(":memory:");
let control, pool, schemaCreated;
try {
  if (postgres) {
    const connectionString = process.env.DATABASE_URL;
    assert(connectionString && ["localhost", "127.0.0.1", "[::1]"].includes(new URL(connectionString).hostname), "Loopback PostgreSQL required");
    const { Pool } = await import("pg");
    control = new Pool({ connectionString, max: 1 });
    await control.query(`CREATE SCHEMA ${schema}`);
    schemaCreated = true;
    pool = new Pool({ connectionString, max: 2, options: `-c search_path=${schema} -c statement_timeout=10000` });
  } else {
    sqlite.exec("PRAGMA foreign_keys = ON");
  }
  const schemaSql = load("src/lib/canvas/workflow-favorite-schema.ts").canvasWorkflowFavoriteSchemaSql.trim();
  assert.equal(read("db/migrations/009_canvas_workflow_favorites.sql").replace(/\r\n/g, "\n").trim(), schemaSql);
  const source = read("src/lib/database.ts");
  assert.equal(source.match(/\$\{canvasWorkflowFavoriteSchemaSql\}/g)?.length, 2);
  const workflowSchema = read("db/migrations/002_canvas_workflows.sql").split("CREATE TABLE IF NOT EXISTS canvas_schedules")[0];
  const setup = `${workflowSchema}\n${schemaSql}`;
  if (postgres) await pool.query(setup);
  else sqlite.exec(setup);

  const query = load("src/lib/canvas/workflow-list-query.ts");
  const ast = ts.createSourceFile("database.ts", source, ts.ScriptTarget.Latest, true);
  const names = ["queryCanvasWorkflowSummariesFromDb", "setCanvasWorkflowFavoriteInDb"];
  const body = names.map((name) => ast.statements.find((node) => ts.isFunctionDeclaration(node) && node.name?.text === name)
    .getText(ast).replace(/^export /, "")).join("\n");
  const deps = {
    ensureDatabaseReady: async () => {},
    getDatabaseBackend: () => postgres ? "postgres" : "sqlite",
    getPostgresPool: () => pool,
    getSqliteDatabase: () => sqlite,
    canvasWorkflowListSql: query.canvasWorkflowListSql,
  };
  const database = Function(...Object.keys(deps), `${transpile(body)};return {${names.join(",")}}`)(...Object.values(deps));
  const run = async (sql, ...values) => postgres ? pool.query(sql, values) : sqlite.prepare(sql.replace(/\$\d+/g, "?")).run(...values);
  const rows = async (sql) => postgres ? (await pool.query(sql)).rows : sqlite.prepare(sql).all();
  const actor = { id: "one", role: "operator", displayName: "One" };
  const other = { ...actor, id: "two" };
  const admin = { ...actor, id: "admin", role: "admin" };
  const time = "2026-11-27T03:00:00.000Z";
  const graph = { nodes: [{ config: { text: "only-inside-the-graph" } }] };
  for (let index = 0; index < 63; index++) {
    const id = `flow-${String(index).padStart(2, "0")}`;
    const name = index === 0 ? "Alpha 中文 100%_!\\'" : index === 1 ? "aLPHA" : `Work ${index}`;
    await run("INSERT INTO canvas_workflows VALUES ($1,$2,$3,$4,$5,$6,$7,$8)", id, index < 61 ? actor.id : other.id, name, 7,
      postgres ? index === 1 : Number(index === 1), time, index === 1 ? "2026-11-27T04:00:00.000Z" : time, JSON.stringify({ graph }));
  }

  let account = actor;
  let legacyCalls = 0;
  const signInError = new Error("Sign in required");
  const routeDeps = {
    "next/server": { NextResponse: { json: (value, init) => Response.json(value, init) } },
    "@/lib/database": database,
    "@/lib/canvas/workflow-list-query": query,
    "@/lib/canvas/workflows": { listCanvasWorkflows: async () => { legacyCalls++; return [{ graph }]; } },
    "@/lib/canvas/templates": {},
    "@/lib/canvas/schedule-response": { canvasWorkflowResponse: (workflow) => workflow },
    "@/lib/workspace-accounts": {
      requireWorkspaceAccount: async () => { if (!account) throw signInError; return account; },
      isWorkspaceSignInError: (error) => error === signInError,
    },
  };
  const listRoute = load("src/app/api/canvas/workflows/route.ts", routeDeps);
  const favoriteRoute = load("src/app/api/canvas/workflows/[id]/favorite/route.ts", routeDeps);
  const list = (params = {}) => listRoute.GET(new Request(`http://localhost/api/canvas/workflows?${new URLSearchParams({ view: "summary", ...params })}`));
  const listData = async (params) => {
    const response = await list(params);
    const body = await response.json();
    assert.equal(response.status, 200, JSON.stringify(body));
    return body;
  };
  const favorite = (method, id = "flow-00") => favoriteRoute[method](new Request("http://localhost", { method }), { params: Promise.resolve({ id }) });
  const first = await listData();
  const second = await listData({ offset: 50 });
  assert.equal(first.total, 61);
  assert.equal(first.workflows.length, 50);
  assert.equal(second.workflows.length, 11);
  assert.equal(new Set([...first.workflows, ...second.workflows].map((item) => item.id)).size, 61);
  assert.deepEqual(first.workflows.slice(0, 3).map((item) => item.id), ["flow-01", "flow-00", "flow-02"]);
  assert.deepEqual(await listData({ offset: 100 }), { total: 61, workflows: [] });
  assert.deepEqual(Object.keys(first.workflows[0]).sort(), ["id", "isFavorite", "isTemplate", "name", "updatedAt"]);
  assert.deepEqual((await listData({ sort: "name", q: "  ALpHA\t" })).workflows.map((item) => item.id), ["flow-01", "flow-00"]);
  assert.deepEqual((await listData({ q: "中文 100%_!\\'" })).workflows.map((item) => item.id), ["flow-00"]);
  assert.equal((await listData({ q: "only-inside-the-graph" })).total, 0);
  assert.equal((await listData({ filter: "templates", q: "alpha" })).total, 1);
  for (const params of [{ limit: 0 }, { limit: 101 }, { offset: -1 }, { offset: "1.5" }, { filter: "bad" }, { sort: "bad" }]) {
    assert.equal((await list(params)).status, 400);
  }

  const before = await rows("SELECT * FROM canvas_workflows WHERE id='flow-00'");
  assert.deepEqual(await (await favorite("PUT")).json(), { isFavorite: true });
  const receipt = await rows("SELECT * FROM canvas_workflow_favorites");
  assert.equal((await favorite("PUT")).status, 200);
  assert.deepEqual(await rows("SELECT * FROM canvas_workflow_favorites"), receipt);
  assert.equal((await listData({ filter: "favorites", q: "中文" })).total, 1);
  account = other;
  assert.equal((await listData({ filter: "favorites" })).total, 0);
  assert.equal((await favorite("PUT")).status, 404);
  assert.equal((await favorite("DELETE")).status, 404);
  account = admin;
  assert.equal((await listData()).total, 63);
  assert.equal((await listData({ filter: "favorites" })).total, 0);
  assert.equal((await favorite("PUT")).status, 200);
  assert.equal((await listData({ filter: "favorites" })).total, 1);
  assert.deepEqual(await (await favorite("DELETE")).json(), { isFavorite: false });
  assert.equal((await favorite("DELETE")).status, 200);
  account = actor;
  assert.equal((await listData({ filter: "favorites" })).total, 1);
  assert.deepEqual(await rows("SELECT * FROM canvas_workflows WHERE id='flow-00'"), before);
  await run("DELETE FROM canvas_workflows WHERE id = $1", "flow-00");
  assert.equal((await rows("SELECT * FROM canvas_workflow_favorites")).length, 0);
  assert.equal((await favorite("PUT")).status, 404);
  assert.equal(legacyCalls, 0);
  const legacy = await listRoute.GET(new Request("http://localhost/api/canvas/workflows"));
  assert.deepEqual(await legacy.json(), { workflows: [{ graph }] });
  account = undefined;
  assert.equal((await list()).status, 401);
  assert.equal((await favorite("PUT")).status, 401);
  assert.equal((await favorite("DELETE")).status, 401);
  console.log(`Canvas workflow picker ${postgres ? "PostgreSQL" : "SQLite"} and API checks passed.`);
} finally {
  sqlite?.close();
  await pool?.end();
  if (schemaCreated) await control.query(`DROP SCHEMA ${schema} CASCADE`);
  await control?.end();
}
