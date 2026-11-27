import type { WorkspaceAccessActor } from "../workspace-ownership";
import type { CanvasWorkflowListQuery } from "./types";

export class CanvasWorkflowQueryError extends Error {}

export function parseCanvasWorkflowListQuery(params: URLSearchParams): CanvasWorkflowListQuery {
  const filter = params.get("filter") ?? "all";
  const sort = params.get("sort") ?? "updated";
  if (filter !== "all" && filter !== "favorites" && filter !== "templates") throw new CanvasWorkflowQueryError("工作流筛选参数无效。");
  if (sort !== "updated" && sort !== "name") throw new CanvasWorkflowQueryError("工作流排序参数无效。");
  const q = params.get("q")?.trim() ?? "";
  if (q.includes("\0")) throw new CanvasWorkflowQueryError("工作流搜索参数无效。");

  function integer(key: string, fallback: number, min: number, max: number) {
    const raw = params.get(key);
    if (raw === null) return fallback;
    const value = Number(raw);
    if (!/^\d+$/.test(raw) || !Number.isSafeInteger(value) || value < min || value > max) {
      throw new CanvasWorkflowQueryError(`${key} 参数无效。`);
    }
    return value;
  }

  return { q, filter, sort, limit: integer("limit", 50, 1, 100), offset: integer("offset", 0, 0, Number.MAX_SAFE_INTEGER) };
}

export function canvasWorkflowListSql(actor: WorkspaceAccessActor, query: CanvasWorkflowListQuery, postgres: boolean) {
  const values: (string | number)[] = [];
  const add = (value: string | number) => {
    values.push(value);
    return postgres ? `$${values.length}` : `?${values.length}`;
  };
  const actorParam = add(actor.id);
  const where = [];
  const collation = postgres ? '"C"' : "BINARY";
  const foldedName = `LOWER(name COLLATE ${collation})`;
  if (actor.role !== "admin") where.push(`w.owner_user_id = ${actorParam}`);
  if (query.filter === "favorites") where.push("f.workflow_id IS NOT NULL");
  if (query.filter === "templates") where.push("w.is_template");
  if (query.q) {
    const needle = query.q.replace(/[A-Z]/g, (letter) => letter.toLowerCase()).replace(/[!%_]/g, (character) => `!${character}`);
    where.push(`${foldedName} LIKE ${add(`%${needle}%`)} ESCAPE '!'`);
  }
  const order = query.sort === "name" ? `${foldedName} COLLATE ${collation} ASC` : "updated_at DESC";
  const orderBy = `${order}, id COLLATE ${collation} ASC`;
  const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";

  return {
    text: `WITH matches AS (
      SELECT w.id, w.name, w.is_template, w.updated_at, f.workflow_id IS NOT NULL AS is_favorite
      FROM canvas_workflows w
      LEFT JOIN canvas_workflow_favorites f ON f.workflow_id = w.id AND f.account_id = ${actorParam}
      ${whereSql}
    ), page AS (
      SELECT * FROM matches ORDER BY ${orderBy} LIMIT ${add(query.limit)} OFFSET ${add(query.offset)}
    )
    SELECT page.*, totals.total FROM (SELECT COUNT(*) AS total FROM matches) totals
    LEFT JOIN page ON TRUE ORDER BY ${orderBy}`,
    values,
  };
}
