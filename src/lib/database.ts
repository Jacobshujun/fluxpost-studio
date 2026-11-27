import { libraryAssetOrderDescending, normalizeLibraryRandomSeed } from "./library-asset-order";
import { canvasScheduleFavoriteSchemaSql } from "./canvas/schedule-favorite-schema";
import { canvasWorkflowFavoriteSchemaSql } from "./canvas/workflow-favorite-schema";
import { canvasWorkflowListSql } from "./canvas/workflow-list-query";
import type { CanvasWorkflowListQuery, CanvasWorkflowListResult } from "./canvas/types";
import { contentPoolReadQuery } from "./content-pool-read-query";
import { canvasScheduleListSql } from "./canvas/schedule-list-query";
import type { CanvasScheduleFavorite, CanvasScheduleListQuery, CanvasScheduleListResult, CanvasScheduleSummary } from "./canvas/types";
import { canvasHistoryPageSize, canvasHistoryQuery, type CanvasHistoryCursor } from "./canvas/history-query";
import type { WorkspaceAccessActor } from "./workspace-ownership";
import { libraryColorSchemaSql } from "./library-color-schema";
import { hexToLab, libraryColorVersion, libraryColorMinCoverage, libraryColorDistance } from "./library-color";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import { Pool, type PoolClient } from "pg";
import type { CanvasDirectorySnapshot, CanvasNodeRun, CanvasRun, CanvasRunQueueItem, CanvasSchedule, CanvasSubtitlePreset, CanvasSubtitleRevision, CanvasSubtitleTranscriptCacheEntry, CanvasSubtitleWaveform, CanvasWorkflow } from "./canvas/types";
import type {
  ContentPoolCollection,
  ContentPoolCollectionMembership,
  ContentPoolTag,
  ContentProject,
  CopyLibraryEntry,
  CrawlJob,
  DistributionCheckJob,
  ExecutionLogEntry,
  FeishuPublishJob,
  GeneratedPost,
  ImageGenerationQueueJob,
  LarkTaskLaunch,
  LibraryAsset,
  LibraryCollection,
  LibrarySmartFolder,
  LibraryTaggingJob,
  OriginalBatch,
  OriginalBatchItem,
  OriginalBatchQueueItem,
  SimpleRun,
  SimpleRunQueueItem,
  WorkspaceAccountRecord,
  WorkspaceSession,
} from "./types";
import { normalizeFeishuPublishMode } from "./feishu-publish-mode";
import { getLibraryUnifiedTagsForAsset } from "./library-tags";
import type { LibraryAssetFilters, LibraryAssetSort } from "./types";

type SqliteStatement = {
  all: (...params: unknown[]) => unknown[];
  get: (...params: unknown[]) => unknown;
  run: (...params: unknown[]) => unknown;
};

type SqliteDatabase = {
  function: (name: string, options: { deterministic: boolean }, fn: (value: string) => string) => void;
  close: () => void;
  exec: (sql: string) => unknown;
  prepare: (sql: string) => SqliteStatement;
};

type DatabaseSyncConstructor = new (location: string, options?: Record<string, unknown>) => SqliteDatabase;

type JsonRow = {
  data_json: unknown;
};

type CountRow = {
  count: number;
};

export type LibraryDatabaseCursor = { value: string; id: string };

export type LibraryDatabaseQuery = {
  actorId: string;
  isAdmin: boolean;
  filters: LibraryAssetFilters;
  smartFolder?: LibrarySmartFolder;
  cursor?: LibraryDatabaseCursor;
  includeTotal?: boolean;
};

type SimpleRunQueueRow = {
  id: string;
  run_id: string;
  status: SimpleRunQueueItem["status"];
  priority: number;
  attempts: number;
  max_attempts: number;
  run_after: string;
  locked_by?: string | null;
  locked_until?: string | null;
  created_at: string;
  updated_at: string;
  started_at?: string | null;
  completed_at?: string | null;
  error?: string | null;
};

type OriginalBatchQueueRow = {
  id: string;
  batch_id: string;
  item_id: string;
  owner_user_id: string;
  status: OriginalBatchQueueItem["status"];
  priority: number;
  attempts: number;
  max_attempts: number;
  run_after: string;
  locked_by?: string | null;
  locked_until?: string | null;
  created_at: string;
  updated_at: string;
  started_at?: string | null;
  completed_at?: string | null;
  error?: string | null;
  data_json: unknown;
};

type ExpiredOriginalBatchQueueRow = { item_id: string; batch_id: string };

type FeishuPublishQueueRow = {
  id: string;
  owner_user_id: string;
  source: FeishuPublishJob["source"];
  source_run_id?: string | null;
  status: FeishuPublishJob["status"];
  priority: number;
  attempts: number;
  max_attempts: number;
  run_after: string;
  locked_by?: string | null;
  locked_until?: string | null;
  created_at: string;
  updated_at: string;
  started_at?: string | null;
  completed_at?: string | null;
  error?: string | null;
  data_json: unknown;
};

type DistributionCheckJobRow = {
  id: string;
  owner_user_id: string;
  status: DistributionCheckJob["status"];
  priority: number;
  attempts: number;
  max_attempts: number;
  run_after: string;
  locked_by?: string | null;
  locked_until?: string | null;
  created_at: string;
  updated_at: string;
  started_at?: string | null;
  completed_at?: string | null;
  error?: string | null;
  data_json: unknown;
};

type ImageGenerationQueueRow = {
  id: string;
  provider: ImageGenerationQueueJob["provider"];
  status: ImageGenerationQueueJob["status"];
  priority: number;
  attempts: number;
  max_attempts: number;
  run_after: string;
  locked_by?: string | null;
  locked_until?: string | null;
  created_at: string;
  updated_at: string;
  started_at?: string | null;
  completed_at?: string | null;
  error?: string | null;
  data_json: unknown;
};

type LarkTaskLaunchRow = {
  id: string;
  message_id: string;
  chat_id: string;
  sender_id: string;
  owner_user_id?: string | null;
  run_id?: string | null;
  status: LarkTaskLaunch["status"];
  created_at: string;
  updated_at: string;
  error?: string | null;
  data_json: unknown;
};

type WorkspaceAccountRow = {
  id: string;
  username: string;
  display_name: string;
  password_hash: string;
  role: WorkspaceAccountRecord["role"];
  status: WorkspaceAccountRecord["status"];
  created_at: string;
  updated_at: string;
  last_login_at?: string | null;
  data_json: unknown;
};

type WorkspaceSessionRow = {
  id: string;
  account_id: string;
  token_hash: string;
  created_at: string;
  expires_at: string;
  last_seen_at?: string | null;
  revoked_at?: string | null;
  data_json: unknown;
};

type LibraryTaggingJobRow = {
  id: string;
  asset_id: string;
  owner_user_id: string;
  status: LibraryTaggingJob["status"];
  attempts: number;
  max_attempts: number;
  run_after: string;
  locked_by?: string | null;
  locked_until?: string | null;
  created_at: string;
  updated_at: string;
  started_at?: string | null;
  completed_at?: string | null;
  error?: string | null;
  data_json: unknown;
};

type CanvasRunQueueRow = {
  id: string;
  run_id: string;
  status: CanvasRunQueueItem["status"];
  priority: number;
  attempts: number;
  max_attempts: number;
  run_after: string;
  locked_by?: string | null;
  locked_until?: string | null;
  created_at: string;
  updated_at: string;
  started_at?: string | null;
  completed_at?: string | null;
  error?: string | null;
  data_json: unknown;
};

type StoreTable =
  | "workspace_accounts"
  | "workspace_sessions"
  | "content_projects"
  | "generated_posts"
  | "batch_jobs"
  | "execution_logs"
  | "crawl_jobs"
  | "runtime_posts"
  | "simple_runs"
  | "simple_run_queue"
  | "image_generation_queue"
  | "feishu_publish_queue"
  | "distribution_check_jobs"
  | "lark_task_launches";

export type DatabaseBackend = "sqlite" | "postgres";

const dataDir = path.join(/*turbopackIgnore: true*/ process.cwd(), "data");
export const sqliteStorePath = path.join(dataDir, "fluxpost.db");

let sqliteDatabase: SqliteDatabase | undefined;
let postgresPool: Pool | undefined;
let initializationBackend: DatabaseBackend | undefined;
let initializationPromise: Promise<void> | undefined;

export function getDatabaseBackend(): DatabaseBackend {
  return process.env.DATABASE_URL ? "postgres" : "sqlite";
}

export function getDatabaseRuntimeStatus() {
  const backend = getDatabaseBackend();
  return {
    backend,
    sqliteStorePath,
    postgresConfigured: backend === "postgres",
  };
}

export async function listLibraryAssetsFromDb(): Promise<LibraryAsset[]> {
  await ensureDatabaseReady();
  if (getDatabaseBackend() === "postgres") {
    const result = await getPostgresPool().query<JsonRow & { id: string; collection_ids: string[] }>(
      `SELECT a.id, a.data_json, COALESCE(array_agg(ca.collection_id) FILTER (WHERE ca.collection_id IS NOT NULL), ARRAY[]::text[]) collection_ids
       FROM library_assets a LEFT JOIN library_collection_assets ca ON ca.asset_id=a.id
       WHERE a.deleted_at IS NULL GROUP BY a.id ORDER BY a.created_at DESC, a.id DESC`,
    );
    return attachLibraryPalettes(result.rows.map((row) => fromLibraryAssetJson(row.data_json, row.collection_ids)));
  }
  const rows = getSqliteDatabase().prepare(
    `SELECT a.data_json, COALESCE(group_concat(ca.collection_id, char(31)), '') collection_ids
     FROM library_assets a LEFT JOIN library_collection_assets ca ON ca.asset_id=a.id
     WHERE a.deleted_at IS NULL GROUP BY a.id ORDER BY a.created_at DESC, a.id DESC`,
  ).all() as Array<JsonRow & { collection_ids: string }>;
  return attachLibraryPalettes(rows.map((row) => fromLibraryAssetJson(row.data_json, splitSqliteIds(row.collection_ids))));
}

export async function queryLibraryAssetsFromDb(input: LibraryDatabaseQuery) {
  await ensureDatabaseReady();
  const postgres = getDatabaseBackend() === "postgres";
  const compiled = compileLibraryAssetQuery(input, postgres);
  const countSql = `${compiled.cte} SELECT COUNT(*) count FROM library_assets a WHERE ${compiled.where.join(" AND ")}`;
  const countValues = [...compiled.params.values];
  const cursorWhere = [...compiled.where];
  const sort = input.filters.sort || "newest";
  const sortColumn = librarySortColumn(input.filters, compiled.params);
  addLibraryCursorPredicate(cursorWhere, compiled.params, sort, sortColumn, input.cursor);
  const limit = Math.max(1, Math.min(100, Math.floor(input.filters.limit || 60)));
  const limitPlaceholder = compiled.params.add(limit + 1);
  const collectionProjection = postgres
    ? "ARRAY(SELECT ca.collection_id FROM library_collection_assets ca WHERE ca.asset_id=a.id ORDER BY ca.collection_id) collection_ids"
    : "COALESCE((SELECT group_concat(ca.collection_id, char(31)) FROM library_collection_assets ca WHERE ca.asset_id=a.id ORDER BY ca.collection_id), '') collection_ids";
  const favoriteProjection = `EXISTS (SELECT 1 FROM library_asset_favorites fav WHERE fav.asset_id=a.id AND fav.owner_user_id=${compiled.params.add(input.actorId)}) favorite`;
  const listSql = `${compiled.cte} SELECT a.data_json, ${collectionProjection}, ${favoriteProjection}
    FROM library_assets a WHERE ${cursorWhere.join(" AND ")}
    ORDER BY ${libraryOrderSql(sort, sortColumn)} LIMIT ${limitPlaceholder}`;

  let total: number | undefined;
  let rows: Array<JsonRow & { collection_ids: string[] | string; favorite: boolean | number }>;
  if (postgres) {
    const listPromise = getPostgresPool().query<JsonRow & { collection_ids: string[]; favorite: boolean }>(listSql, compiled.params.values);
    if (input.includeTotal === false) {
      rows = (await listPromise).rows;
    } else {
      const [countResult, listResult] = await Promise.all([
        getPostgresPool().query<{ count: string }>(countSql, countValues),
        listPromise,
      ]);
      total = Number(countResult.rows[0]?.count || 0);
      rows = listResult.rows;
    }
  } else {
    if (input.includeTotal !== false) {
      const count = getSqliteDatabase().prepare(countSql).get(...countValues) as { count: number };
      total = Number(count?.count || 0);
    }
    rows = getSqliteDatabase().prepare(listSql).all(...compiled.params.values) as typeof rows;
  }
  const pageRows = rows.slice(0, limit);
  return {
    assets: await attachLibraryPalettes(pageRows.map((row) => ({
      ...fromLibraryAssetJson(row.data_json, Array.isArray(row.collection_ids) ? row.collection_ids : splitSqliteIds(row.collection_ids)),
      favorite: Boolean(row.favorite),
    }))),
    total,
    hasMore: rows.length > limit,
  };
}

export async function queryLibraryAssetIdsFromDb(input: LibraryDatabaseQuery, excludedAssetIds: string[] = [], includedAssetIds?: string[]) {
  await ensureDatabaseReady();
  const postgres = getDatabaseBackend() === "postgres";
  const compiled = compileLibraryAssetQuery(input, postgres);
  if (excludedAssetIds.length) {
    const placeholders = excludedAssetIds.map((id) => compiled.params.add(id));
    compiled.where.push(`a.id NOT IN (${placeholders.join(",")})`);
  }
  if (includedAssetIds) {
    if (!includedAssetIds.length) return [];
    compiled.where.push(`a.id IN (${includedAssetIds.map((id) => compiled.params.add(id)).join(",")})`);
  }
  const sortColumn = librarySortColumn(input.filters, compiled.params);
  const sql = `${compiled.cte} SELECT a.id FROM library_assets a WHERE ${compiled.where.join(" AND ")} ORDER BY ${libraryOrderSql(input.filters.sort || "newest", sortColumn)}`;
  if (postgres) return (await getPostgresPool().query<{ id: string }>(sql, compiled.params.values)).rows.map((row) => row.id);
  return (getSqliteDatabase().prepare(sql).all(...compiled.params.values) as Array<{ id: string }>).map((row) => row.id);
}

export async function queryLibraryTagSuggestionsFromDb(input: { actorId: string; isAdmin: boolean; query?: string; limit?: number }) {
  await ensureDatabaseReady();
  const postgres = getDatabaseBackend() === "postgres";
  const params = new LibrarySqlParams(postgres);
  const where = ["a.deleted_at IS NULL", "label.dimension='unified'"];
  if (!input.isAdmin) where.push(`(a.owner_user_id=${params.add(input.actorId)} OR a.visibility='team')`);
  if (input.query?.trim()) where.push(`LOWER(label.value) LIKE ${params.add(`%${input.query.trim().toLocaleLowerCase()}%`)}`);
  const limit = params.add(Math.max(1, Math.min(50, Math.floor(input.limit || 20))));
  const sql = `SELECT MIN(label.value) label, COUNT(DISTINCT label.asset_id) count
    FROM library_asset_labels label JOIN library_assets a ON a.id=label.asset_id
    WHERE ${where.join(" AND ")} GROUP BY LOWER(label.value)
    ORDER BY count DESC, MIN(label.value) ASC LIMIT ${limit}`;
  const rows = postgres
    ? (await getPostgresPool().query<{ label: string; count: string }>(sql, params.values)).rows
    : getSqliteDatabase().prepare(sql).all(...params.values) as Array<{ label: string; count: number }>;
  return rows.map((row) => ({ label: row.label, count: Number(row.count) }));
}

class LibrarySqlParams {
  readonly values: unknown[] = [];
  constructor(readonly postgres: boolean) {}
  add(value: unknown) {
    this.values.push(value);
    return this.postgres ? `$${this.values.length}` : `?${this.values.length}`;
  }
}

function compileLibraryAssetQuery(input: LibraryDatabaseQuery, postgres: boolean) {
  const params = new LibrarySqlParams(postgres);
  const where = ["a.deleted_at IS NULL"];
  if (!input.isAdmin) where.push(`(a.owner_user_id=${params.add(input.actorId)} OR a.visibility='team')`);
  const filters = input.filters;
  if (filters.search?.trim()) {
    const pattern = `%${filters.search.trim().toLocaleLowerCase()}%`;
    const p1 = params.add(pattern); const p2 = params.add(pattern); const p3 = params.add(pattern); const p4 = params.add(pattern);
    const fullText = postgres ? `a.search_vector @@ plainto_tsquery('simple', ${params.add(filters.search.trim())}) OR ` : "";
    where.push(`(${fullText}LOWER(a.name) LIKE ${p1} OR LOWER(a.original_name) LIKE ${p2} OR LOWER(a.note) LIKE ${p3}
      OR EXISTS (SELECT 1 FROM library_asset_labels search_label WHERE search_label.asset_id=a.id AND LOWER(search_label.value) LIKE ${p4}))`);
  }
  if (filters.color) {
    const lab = hexToLab(filters.color);
    const distance = (column: string, value: number) => `(c.${column}-${params.add(value)})*(c.${column}-${params.add(value)})`;
    const bounds = lab.map((v, i) => `c.${["l", "a", "b"][i]} BETWEEN ${params.add(v - libraryColorDistance)} AND ${params.add(v + libraryColorDistance)}`);
    const squared = lab.map((v, i) => distance(["l", "a", "b"][i], v));
    const version = params.add(libraryColorVersion); const coverage = params.add(libraryColorMinCoverage);
    // Predicate placeholder order must match SQLite's anonymous parameter order.
    where.push(`EXISTS (SELECT 1 FROM library_asset_colors c JOIN library_asset_palettes p ON p.asset_id=c.asset_id
      WHERE c.asset_id=a.id AND ${bounds.join(" AND ")} AND ${squared.join("+")}<=${libraryColorDistance ** 2}
      AND p.version=${version} AND c.coverage>=${coverage} AND p.sha256=a.sha256 AND p.status='completed')`);
  }
  if (filters.collectionId) where.push(collectionPredicate(params, filters.collectionId, filters.includeDescendants !== false));
  if (filters.uncategorized) where.push("NOT EXISTS (SELECT 1 FROM library_collection_assets uncategorized_ca WHERE uncategorized_ca.asset_id=a.id)");
  if (filters.favorite) where.push(`EXISTS (SELECT 1 FROM library_asset_favorites favorite_filter WHERE favorite_filter.asset_id=a.id AND favorite_filter.owner_user_id=${params.add(input.actorId)})`);
  if (filters.visibility) where.push(`a.visibility=${params.add(filters.visibility)}`);
  if (filters.taggingStatus) where.push(`a.tagging_status=${params.add(filters.taggingStatus)}`);
  if (filters.addedFrom) where.push(`a.created_at>=${params.add(filters.addedFrom)}`);
  if (filters.addedBefore) where.push(`a.created_at<${params.add(filters.addedBefore)}`);
  addNumberRange(where, params, "a.width", filters.minWidth, filters.maxWidth);
  addNumberRange(where, params, "a.height", filters.minHeight, filters.maxHeight);
  addNumberRange(where, params, "a.byte_size", filters.minByteSize, filters.maxByteSize);
  addInPredicate(where, params, "a.owner_user_id", filters.ownerIds);
  addLabelDimension(where, params, "imageType", filters.imageTypes);
  addLabelDimension(where, params, "scenes", filters.scenes);
  addLabelDimension(where, params, "vehicleModels", filters.vehicleModels);
  addLabelDimension(where, params, "vehicleColors", filters.vehicleColors);
  addLabelDimension(where, params, "angles", filters.angles);
  addLabelDimension(where, params, "people", filters.people);
  addLabelDimension(where, params, "customTags", filters.customTags);
  for (const tag of filters.tags || []) {
    where.push(`EXISTS (SELECT 1 FROM library_asset_labels tag_filter WHERE tag_filter.asset_id=a.id AND tag_filter.dimension='unified' AND LOWER(tag_filter.value)=${params.add(tag.trim().toLocaleLowerCase())})`);
  }
  if (input.smartFolder?.conditions.length) {
    const predicates = input.smartFolder.conditions.map((condition) => smartFolderPredicate(condition, params, input.actorId));
    where.push(`(${predicates.join(input.smartFolder.match === "any" ? " OR " : " AND ")})`);
  }
  return { cte: "", params, where };
}

function collectionPredicate(params: LibrarySqlParams, collectionId: string, includeDescendants: boolean) {
  if (!includeDescendants) return `EXISTS (SELECT 1 FROM library_collection_assets ca WHERE ca.asset_id=a.id AND ca.collection_id=${params.add(collectionId)})`;
  const root = params.add(collectionId);
  return `EXISTS (WITH RECURSIVE collection_tree(id) AS (
    SELECT id FROM library_collections WHERE id=${root}
    UNION ALL SELECT child.id FROM library_collections child JOIN collection_tree parent ON child.parent_id=parent.id
  ) SELECT 1 FROM library_collection_assets ca JOIN collection_tree tree ON tree.id=ca.collection_id WHERE ca.asset_id=a.id)`;
}

function addLabelDimension(where: string[], params: LibrarySqlParams, dimension: string, values?: string[]) {
  if (!values?.length) return;
  const placeholders = values.map((value) => params.add(value.trim().toLocaleLowerCase()));
  where.push(`EXISTS (SELECT 1 FROM library_asset_labels dimension_filter WHERE dimension_filter.asset_id=a.id
    AND dimension_filter.dimension=${params.add(dimension)} AND LOWER(dimension_filter.value) IN (${placeholders.join(",")}))`);
}

function addInPredicate(where: string[], params: LibrarySqlParams, column: string, values?: string[]) {
  if (!values?.length) return;
  where.push(`${column} IN (${values.map((value) => params.add(value)).join(",")})`);
}

function addNumberRange(where: string[], params: LibrarySqlParams, column: string, min?: number, max?: number) {
  if (Number.isFinite(min)) where.push(`${column}>=${params.add(min)}`);
  if (Number.isFinite(max)) where.push(`${column}<=${params.add(max)}`);
}

function smartFolderPredicate(condition: LibrarySmartFolder["conditions"][number], params: LibrarySqlParams, actorId: string) {
  const values = Array.isArray(condition.value) ? condition.value : [condition.value];
  const first = values[0];
  if (condition.field === "collection" && typeof first === "string") {
    const exists = collectionPredicate(params, first, condition.includeDescendants !== false);
    return condition.operator === "not_contains" ? `NOT (${exists})` : exists;
  }
  if (condition.field === "tag") {
    const exists = `EXISTS (SELECT 1 FROM library_asset_labels smart_tag WHERE smart_tag.asset_id=a.id AND smart_tag.dimension='unified' AND LOWER(smart_tag.value) IN (${values.map((value) => params.add(String(value).toLocaleLowerCase())).join(",")}))`;
    return condition.operator === "not_contains" ? `NOT ${exists}` : exists;
  }
  if (condition.field === "text") {
    const pattern = `%${String(first || "").toLocaleLowerCase()}%`;
    const matches = `(LOWER(a.name) LIKE ${params.add(pattern)} OR LOWER(a.original_name) LIKE ${params.add(pattern)} OR LOWER(a.note) LIKE ${params.add(pattern)})`;
    return condition.operator === "not_contains" ? `NOT ${matches}` : matches;
  }
  if (condition.field === "favorite") {
    const exists = `EXISTS (SELECT 1 FROM library_asset_favorites smart_favorite WHERE smart_favorite.asset_id=a.id AND smart_favorite.owner_user_id=${params.add(actorId)})`;
    return Boolean(first) ? exists : `NOT ${exists}`;
  }
  if (condition.field === "imageType") {
    const placeholders = values.map((value) => params.add(String(value).toLocaleLowerCase()));
    const exists = `EXISTS (SELECT 1 FROM library_asset_labels smart_type WHERE smart_type.asset_id=a.id AND smart_type.dimension='imageType' AND LOWER(smart_type.value) IN (${placeholders.join(",")}))`;
    return condition.operator === "not_contains" ? `NOT ${exists}` : exists;
  }
  const columns: Partial<Record<LibrarySmartFolder["conditions"][number]["field"], string>> = {
    owner: "a.owner_user_id",
    visibility: "a.visibility",
    width: "a.width",
    height: "a.height",
    byteSize: "a.byte_size",
    createdAt: "a.created_at",
    taggingStatus: "a.tagging_status",
  };
  const column = columns[condition.field];
  if (!column) return "1=0";
  if (condition.operator === "one_of") return `${column} IN (${values.map((value) => params.add(value)).join(",")})`;
  const operator = condition.operator === "gte" || condition.operator === "after" ? ">=" : condition.operator === "lte" || condition.operator === "before" ? "<=" : "=";
  return `${column}${operator}${params.add(first)}`;
}

function libraryOwnerSortColumn(postgres: boolean) {
  return postgres
    ? "LOWER(COALESCE(a.data_json->>'ownerDisplayName', a.owner_user_id))"
    : "LOWER(COALESCE(json_extract(a.data_json, '$.ownerDisplayName'), a.owner_user_id))";
}

function librarySortColumn(filters: LibraryAssetFilters, params: LibrarySqlParams) {
  const sort = filters.sort || "newest";
  if (sort === "random") {
    const seed = normalizeLibraryRandomSeed(filters.randomSeed, sort);
    return `md5(${params.add(seed + ":")} || a.id)`;
  }
  if (sort.startsWith("updated-")) return "a.updated_at";
  if (sort.startsWith("name-")) return "LOWER(a.name)";
  if (sort.startsWith("owner-")) return libraryOwnerSortColumn(params.postgres);
  return "a.created_at";
}

function libraryOrderSql(sort: LibraryAssetSort, column: string) {
  const direction = libraryAssetOrderDescending(sort) ? "DESC" : "ASC";
  return `${column} ${direction}, a.id ${direction}`;
}

function addLibraryCursorPredicate(where: string[], params: LibrarySqlParams, sort: LibraryAssetSort, column: string, cursor?: LibraryDatabaseCursor) {
  if (!cursor) return;
  const descending = libraryAssetOrderDescending(sort);
  const value = params.add(cursor.value);
  const id = params.add(cursor.id);
  where.push(`(${column} ${descending ? "<" : ">"} ${value} OR (${column}=${value} AND a.id ${descending ? "<" : ">"} ${id}))`);
}

export async function getLibraryAssetFromDb(assetId: string, includeDeleted = false) {
  await ensureDatabaseReady();
  const deletedClause = includeDeleted ? "" : " AND deleted_at IS NULL";
  if (getDatabaseBackend() === "postgres") {
    const result = await getPostgresPool().query<JsonRow & { collection_ids: string[] }>(
      `SELECT a.data_json, COALESCE(array_agg(ca.collection_id) FILTER (WHERE ca.collection_id IS NOT NULL), ARRAY[]::text[]) collection_ids
       FROM library_assets a LEFT JOIN library_collection_assets ca ON ca.asset_id=a.id
       WHERE a.id = $1${deletedClause} GROUP BY a.id`, [assetId],
    );
    return result.rows[0] ? (await attachLibraryPalettes([fromLibraryAssetJson(result.rows[0].data_json, result.rows[0].collection_ids)]))[0] : undefined;
  }
  const row = getSqliteDatabase().prepare(
    `SELECT a.data_json, COALESCE(group_concat(ca.collection_id, char(31)), '') collection_ids
     FROM library_assets a LEFT JOIN library_collection_assets ca ON ca.asset_id=a.id
     WHERE a.id = ?${deletedClause} GROUP BY a.id`,
  ).get(assetId) as (JsonRow & { collection_ids: string }) | undefined;
  return row ? (await attachLibraryPalettes([fromLibraryAssetJson(row.data_json, splitSqliteIds(row.collection_ids))]))[0] : undefined;
}

export async function findLibraryAssetByOwnerHashFromDb(ownerUserId: string, sha256: string) {
  await ensureDatabaseReady();
  if (getDatabaseBackend() === "postgres") {
    const result = await getPostgresPool().query<JsonRow>(
      "SELECT data_json FROM library_assets WHERE owner_user_id = $1 AND sha256 = $2 AND deleted_at IS NULL LIMIT 1",
      [ownerUserId, sha256],
    );
    const asset = result.rows[0] ? fromLibraryAssetJson(result.rows[0].data_json) : undefined;
    return asset ? getLibraryAssetFromDb(asset.id) : undefined;
  }
  const row = getSqliteDatabase().prepare(
    "SELECT data_json FROM library_assets WHERE owner_user_id = ? AND sha256 = ? AND deleted_at IS NULL LIMIT 1",
  ).get(ownerUserId, sha256) as JsonRow | undefined;
  const asset = row ? fromLibraryAssetJson(row.data_json) : undefined;
  return asset ? getLibraryAssetFromDb(asset.id) : undefined;
}

type LibraryColorCommand = { query: string; values: unknown[] };
type LibraryColorRows = Record<string, unknown>[];
export type LibraryColorSql = <T extends Record<string, unknown> = Record<string, unknown>>(sql: string, values?: unknown[]) => Generator<LibraryColorCommand, T[], LibraryColorRows>;

// Generators keep SQLite transactions fully synchronous while PostgreSQL awaits I/O.
export async function withLibraryColorDatabase<T>(operation: (sql: LibraryColorSql, postgres: boolean) => Generator<LibraryColorCommand, T, LibraryColorRows>, transaction = false): Promise<T> {
  await ensureDatabaseReady();
  const sql: LibraryColorSql = function* <R extends Record<string, unknown>>(query: string, values: unknown[] = []): Generator<LibraryColorCommand, R[], LibraryColorRows> {
    return (yield { query, values }) as R[];
  };
  if (getDatabaseBackend() === "postgres") {
    const client = await getPostgresPool().connect();
    try {
      if (transaction) await client.query("BEGIN");
      const iterator = operation(sql, true);
      let step = iterator.next();
      while (!step.done) {
        const result = await client.query(step.value.query, step.value.values);
        step = iterator.next(result.rows);
      }
      if (transaction) await client.query("COMMIT");
      return step.value;
    } catch (error) {
      if (transaction) await client.query("ROLLBACK");
      throw error;
    } finally { client.release(); }
  }
  const db = getSqliteDatabase();
  if (transaction) db.exec("BEGIN IMMEDIATE");
  try {
    const iterator = operation(sql, false);
    let step = iterator.next();
    while (!step.done) {
      const ordered: unknown[] = [];
      const command = step.value;
      const prepared = command.query.replace(/\$(\d+)/g, (_, index) => { ordered.push(command.values[Number(index) - 1]); return "?"; });
      step = iterator.next(db.prepare(prepared).all(...ordered) as LibraryColorRows);
    }
    if (transaction) db.exec("COMMIT");
    return step.value;
  } catch (error) {
    if (transaction) db.exec("ROLLBACK");
    throw error;
  }
}

async function attachLibraryPalettes(assets: LibraryAsset[]): Promise<LibraryAsset[]> {
  if (!assets.length) return assets;
  return withLibraryColorDatabase(function* (sql) {
    const rows = yield* sql<{ asset_id: string; data_json: string }>(`SELECT asset_id,data_json FROM library_asset_palettes WHERE asset_id IN (${assets.map((_, i) => `$${i + 1}`).join(",")})`, assets.map((a) => a.id));
    const palettes = new Map(rows.map((row) => [row.asset_id, fromJson<NonNullable<LibraryAsset["palette"]>>(row.data_json)]));
    return assets.map((asset) => {
      const palette = palettes.get(asset.id);
      return { ...asset, palette: palette?.sha256 === asset.sha256 && palette.version === libraryColorVersion ? palette : undefined };
    });
  });
}

function fromLibraryAssetJson(value: unknown, collectionIds: string[] = []): LibraryAsset {
  const stored = fromJson<LibraryAsset & { roles?: unknown; roleAddedAt?: unknown }>(value);
  const { roles: _roles, roleAddedAt: _roleAddedAt, ...asset } = stored;
  return {
    ...asset,
    note: typeof asset.note === "string" ? asset.note : "",
    collectionIds,
    taggingStatus: asset.taggingStatus || "idle",
  };
}

function splitSqliteIds(value: string) {
  return value ? value.split(String.fromCharCode(31)).filter(Boolean) : [];
}

export async function saveLibraryAssetToDb(asset: LibraryAsset) {
  await ensureDatabaseReady();
  if (getDatabaseBackend() === "postgres") {
    const client = await getPostgresPool().connect();
    try {
      await client.query("BEGIN");
      await saveLibraryAssetPostgres(client, asset);
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
    return asset;
  }
  const db = getSqliteDatabase();
  runSqliteTransaction(db, () => saveLibraryAssetSqlite(db, asset));
  return asset;
}

export async function saveLibraryAssetAndTaggingJobToDb(asset: LibraryAsset, job: LibraryTaggingJob) {
  await ensureDatabaseReady();
  if (getDatabaseBackend() === "postgres") {
    const client = await getPostgresPool().connect();
    try {
      await client.query("BEGIN");
      await saveLibraryAssetPostgres(client, asset);
      await saveLibraryTaggingJobPostgres(client, job);
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
    return { asset, job };
  }
  const db = getSqliteDatabase();
  runSqliteTransaction(db, () => {
    saveLibraryAssetSqlite(db, asset);
    saveLibraryTaggingJobSqlite(db, job);
  });
  return { asset, job };
}

export async function deleteLibraryAssetFromDb(assetId: string) {
  await ensureDatabaseReady();
  if (getDatabaseBackend() === "postgres") {
    await getPostgresPool().query("DELETE FROM library_assets WHERE id = $1", [assetId]);
    return;
  }
  getSqliteDatabase().prepare("DELETE FROM library_assets WHERE id = ?").run(assetId);
}

export async function listCopyLibraryEntriesFromDb(): Promise<CopyLibraryEntry[]> {
  await ensureDatabaseReady();
  if (getDatabaseBackend() === "postgres") {
    const result = await getPostgresPool().query<JsonRow>("SELECT data_json FROM copy_library_entries ORDER BY updated_at DESC, id DESC");
    return result.rows.map((row) => fromJson<CopyLibraryEntry>(row.data_json));
  }
  const rows = getSqliteDatabase().prepare("SELECT data_json FROM copy_library_entries ORDER BY updated_at DESC, id DESC").all() as JsonRow[];
  return rows.map((row) => fromJson<CopyLibraryEntry>(row.data_json));
}

export async function getCopyLibraryEntryFromDb(entryId: string) {
  await ensureDatabaseReady();
  if (getDatabaseBackend() === "postgres") {
    const result = await getPostgresPool().query<JsonRow>("SELECT data_json FROM copy_library_entries WHERE id = $1", [entryId]);
    return result.rows[0] ? fromJson<CopyLibraryEntry>(result.rows[0].data_json) : undefined;
  }
  const row = getSqliteDatabase().prepare("SELECT data_json FROM copy_library_entries WHERE id = ?").get(entryId) as JsonRow | undefined;
  return row ? fromJson<CopyLibraryEntry>(row.data_json) : undefined;
}

export async function saveCopyLibraryEntryToDb(entry: CopyLibraryEntry) {
  await ensureDatabaseReady();
  const values = [entry.id, entry.ownerUserId, entry.visibility, entry.title, entry.createdAt, entry.updatedAt, toJson(entry)];
  if (getDatabaseBackend() === "postgres") {
    await getPostgresPool().query(
      `INSERT INTO copy_library_entries (id, owner_user_id, visibility, title, created_at, updated_at, data_json)
       VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb)
       ON CONFLICT(id) DO UPDATE SET owner_user_id=excluded.owner_user_id, visibility=excluded.visibility,
         title=excluded.title, updated_at=excluded.updated_at, data_json=excluded.data_json`,
      values,
    );
    return entry;
  }
  getSqliteDatabase().prepare(
    `INSERT INTO copy_library_entries (id, owner_user_id, visibility, title, created_at, updated_at, data_json)
     VALUES (?,?,?,?,?,?,?)
     ON CONFLICT(id) DO UPDATE SET owner_user_id=excluded.owner_user_id, visibility=excluded.visibility,
       title=excluded.title, updated_at=excluded.updated_at, data_json=excluded.data_json`,
  ).run(...values);
  return entry;
}

export async function deleteCopyLibraryEntryFromDb(entryId: string) {
  await ensureDatabaseReady();
  if (getDatabaseBackend() === "postgres") {
    await getPostgresPool().query("DELETE FROM copy_library_entries WHERE id = $1", [entryId]);
    return;
  }
  getSqliteDatabase().prepare("DELETE FROM copy_library_entries WHERE id = ?").run(entryId);
}

export async function listLibraryCollectionsFromDb(): Promise<LibraryCollection[]> {
  await ensureDatabaseReady();
  if (getDatabaseBackend() === "postgres") {
    const result = await getPostgresPool().query<JsonRow>("SELECT data_json FROM library_collections ORDER BY created_at ASC, id ASC");
    return result.rows.map((row) => fromLibraryCollectionJson(row.data_json));
  }
  const rows = getSqliteDatabase().prepare("SELECT data_json FROM library_collections ORDER BY created_at ASC, id ASC").all() as JsonRow[];
  return rows.map((row) => fromLibraryCollectionJson(row.data_json));
}

function fromLibraryCollectionJson(value: unknown): LibraryCollection {
  const stored = fromJson<LibraryCollection & { role?: unknown }>(value);
  const { role: _role, ...collection } = stored;
  return {
    ...collection,
    visibility: collection.visibility === "team" ? "team" : "private",
    kind: "folder",
  };
}

export async function saveLibraryCollectionToDb(collection: LibraryCollection) {
  await ensureDatabaseReady();
  const values = [collection.id, collection.ownerUserId, collection.visibility, collection.kind, collection.parentId || null, collection.name, collection.relativePath || null, collection.createdAt, collection.updatedAt, toJson(collection)];
  if (getDatabaseBackend() === "postgres") {
    await getPostgresPool().query(
      `INSERT INTO library_collections (id, owner_user_id, visibility, kind, parent_id, name, relative_path, created_at, updated_at, data_json)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb)
       ON CONFLICT(id) DO UPDATE SET owner_user_id=excluded.owner_user_id, visibility=excluded.visibility, kind=excluded.kind, parent_id=excluded.parent_id,
       name=excluded.name, relative_path=excluded.relative_path, updated_at=excluded.updated_at, data_json=excluded.data_json`,
      values,
    );
    return collection;
  }
  getSqliteDatabase().prepare(
    `INSERT INTO library_collections (id, owner_user_id, visibility, kind, parent_id, name, relative_path, created_at, updated_at, data_json)
     VALUES (?,?,?,?,?,?,?,?,?,?)
     ON CONFLICT(id) DO UPDATE SET owner_user_id=excluded.owner_user_id, visibility=excluded.visibility, kind=excluded.kind, parent_id=excluded.parent_id,
     name=excluded.name, relative_path=excluded.relative_path, updated_at=excluded.updated_at, data_json=excluded.data_json`,
  ).run(...values);
  return collection;
}

export async function deleteLibraryCollectionFromDb(collectionId: string) {
  await ensureDatabaseReady();
  if (getDatabaseBackend() === "postgres") {
    const client = await getPostgresPool().connect();
    try {
      await client.query("BEGIN");
      const row = await client.query<{ parent_id?: string | null }>("SELECT parent_id FROM library_collections WHERE id=$1 FOR UPDATE", [collectionId]);
      if (!row.rows[0]) throw new Error("Library collection not found.");
      await client.query("UPDATE library_collections SET parent_id=$1 WHERE parent_id=$2", [row.rows[0].parent_id || null, collectionId]);
      await client.query("DELETE FROM library_collections WHERE id=$1", [collectionId]);
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
    return;
  }
  const db = getSqliteDatabase();
  runSqliteTransaction(db, () => {
    const row = db.prepare("SELECT parent_id FROM library_collections WHERE id=?").get(collectionId) as { parent_id?: string | null } | undefined;
    if (!row) throw new Error("Library collection not found.");
    db.prepare("UPDATE library_collections SET parent_id=? WHERE parent_id=?").run(row.parent_id || null, collectionId);
    db.prepare("DELETE FROM library_collections WHERE id=?").run(collectionId);
  });
}

export async function replaceLibraryAssetCollectionsFromDb(assetId: string, collectionIds: string[], createdAt = new Date().toISOString()) {
  await ensureDatabaseReady();
  const ids = Array.from(new Set(collectionIds));
  if (getDatabaseBackend() === "postgres") {
    const client = await getPostgresPool().connect();
    try {
      await client.query("BEGIN");
      await client.query("DELETE FROM library_collection_assets WHERE asset_id=$1", [assetId]);
      for (const collectionId of ids) await client.query(
        "INSERT INTO library_collection_assets (collection_id, asset_id, created_at) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING",
        [collectionId, assetId, createdAt],
      );
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  } else {
    const db = getSqliteDatabase();
    runSqliteTransaction(db, () => {
      db.prepare("DELETE FROM library_collection_assets WHERE asset_id=?").run(assetId);
      const insert = db.prepare("INSERT INTO library_collection_assets (collection_id, asset_id, created_at) VALUES (?,?,?) ON CONFLICT DO NOTHING");
      ids.forEach((collectionId) => insert.run(collectionId, assetId, createdAt));
    });
  }
}

export async function listLibrarySmartFoldersFromDb(): Promise<LibrarySmartFolder[]> {
  await ensureDatabaseReady();
  if (getDatabaseBackend() === "postgres") {
    const result = await getPostgresPool().query<JsonRow>("SELECT data_json FROM library_smart_folders ORDER BY name ASC, id ASC");
    return result.rows.map((row) => fromJson<LibrarySmartFolder>(row.data_json));
  }
  const rows = getSqliteDatabase().prepare("SELECT data_json FROM library_smart_folders ORDER BY name ASC, id ASC").all() as JsonRow[];
  return rows.map((row) => fromJson<LibrarySmartFolder>(row.data_json));
}

export async function saveLibrarySmartFolderToDb(folder: LibrarySmartFolder) {
  await ensureDatabaseReady();
  const values = [folder.id, folder.ownerUserId, folder.visibility, folder.name, folder.createdAt, folder.updatedAt, toJson(folder)];
  if (getDatabaseBackend() === "postgres") {
    await getPostgresPool().query(
      `INSERT INTO library_smart_folders (id, owner_user_id, visibility, name, created_at, updated_at, data_json)
       VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb) ON CONFLICT(id) DO UPDATE SET visibility=excluded.visibility,
       name=excluded.name, updated_at=excluded.updated_at, data_json=excluded.data_json`, values,
    );
  } else {
    getSqliteDatabase().prepare(
      `INSERT INTO library_smart_folders (id, owner_user_id, visibility, name, created_at, updated_at, data_json)
       VALUES (?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET visibility=excluded.visibility,
       name=excluded.name, updated_at=excluded.updated_at, data_json=excluded.data_json`,
    ).run(...values);
  }
  return folder;
}

export async function deleteLibrarySmartFolderFromDb(folderId: string) {
  await ensureDatabaseReady();
  if (getDatabaseBackend() === "postgres") await getPostgresPool().query("DELETE FROM library_smart_folders WHERE id=$1", [folderId]);
  else getSqliteDatabase().prepare("DELETE FROM library_smart_folders WHERE id=?").run(folderId);
}

export async function setLibraryAssetFavoriteInDb(ownerUserId: string, assetId: string, favorite: boolean) {
  await ensureDatabaseReady();
  if (getDatabaseBackend() === "postgres") {
    if (favorite) await getPostgresPool().query(
      "INSERT INTO library_asset_favorites (owner_user_id, asset_id, created_at) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING",
      [ownerUserId, assetId, new Date().toISOString()],
    );
    else await getPostgresPool().query("DELETE FROM library_asset_favorites WHERE owner_user_id=$1 AND asset_id=$2", [ownerUserId, assetId]);
  } else if (favorite) {
    getSqliteDatabase().prepare("INSERT INTO library_asset_favorites (owner_user_id, asset_id, created_at) VALUES (?,?,?) ON CONFLICT DO NOTHING")
      .run(ownerUserId, assetId, new Date().toISOString());
  } else {
    getSqliteDatabase().prepare("DELETE FROM library_asset_favorites WHERE owner_user_id=? AND asset_id=?").run(ownerUserId, assetId);
  }
}

export async function isLibraryAssetFavoriteInDb(ownerUserId: string, assetId: string) {
  await ensureDatabaseReady();
  if (getDatabaseBackend() === "postgres") {
    const result = await getPostgresPool().query("SELECT 1 FROM library_asset_favorites WHERE owner_user_id=$1 AND asset_id=$2", [ownerUserId, assetId]);
    return Boolean(result.rows[0]);
  }
  return Boolean(getSqliteDatabase().prepare("SELECT 1 FROM library_asset_favorites WHERE owner_user_id=? AND asset_id=?").get(ownerUserId, assetId));
}

export async function saveLibraryTaggingJobToDb(job: LibraryTaggingJob) {
  await ensureDatabaseReady();
  if (getDatabaseBackend() === "postgres") {
    const client = await getPostgresPool().connect();
    try {
      await saveLibraryTaggingJobPostgres(client, job);
    } finally {
      client.release();
    }
    return job;
  }
  saveLibraryTaggingJobSqlite(getSqliteDatabase(), job);
  return job;
}

export async function listLibraryTaggingJobsFromDb(ownerUserId?: string, limit = 100): Promise<LibraryTaggingJob[]> {
  await ensureDatabaseReady();
  if (getDatabaseBackend() === "postgres") {
    const result = ownerUserId
      ? await getPostgresPool().query<LibraryTaggingJobRow>("SELECT * FROM library_tagging_jobs WHERE owner_user_id = $1 ORDER BY created_at DESC LIMIT $2", [ownerUserId, limit])
      : await getPostgresPool().query<LibraryTaggingJobRow>("SELECT * FROM library_tagging_jobs ORDER BY created_at DESC LIMIT $1", [limit]);
    return result.rows.map(fromLibraryTaggingJobRow);
  }
  const rows = ownerUserId
    ? getSqliteDatabase().prepare("SELECT * FROM library_tagging_jobs WHERE owner_user_id = ? ORDER BY created_at DESC LIMIT ?").all(ownerUserId, limit)
    : getSqliteDatabase().prepare("SELECT * FROM library_tagging_jobs ORDER BY created_at DESC LIMIT ?").all(limit);
  return (rows as LibraryTaggingJobRow[]).map(fromLibraryTaggingJobRow);
}

export async function claimNextLibraryTaggingJob(workerId: string, lockMs = 5 * 60_000) {
  await ensureDatabaseReady();
  const now = new Date();
  const nowIso = now.toISOString();
  const lockedUntil = new Date(now.getTime() + lockMs).toISOString();
  if (getDatabaseBackend() === "postgres") {
    const result = await getPostgresPool().query<LibraryTaggingJobRow>(
      `WITH next_item AS (
         SELECT id FROM library_tagging_jobs
         WHERE ((status='queued' AND run_after <= $1) OR (status='running' AND locked_until <= $1))
           AND attempts < max_attempts
         ORDER BY created_at ASC LIMIT 1 FOR UPDATE SKIP LOCKED
       )
       UPDATE library_tagging_jobs queue SET status='running', attempts=queue.attempts+1, locked_by=$2,
         locked_until=$3, started_at=COALESCE(queue.started_at,$1), updated_at=$1
       FROM next_item WHERE queue.id=next_item.id RETURNING queue.*`,
      [nowIso, workerId, lockedUntil],
    );
    return result.rows[0] ? fromLibraryTaggingJobRow(result.rows[0]) : undefined;
  }
  const db = getSqliteDatabase();
  let claimed: LibraryTaggingJob | undefined;
  runSqliteTransaction(db, () => {
    const row = db.prepare(
      `SELECT * FROM library_tagging_jobs
       WHERE ((status='queued' AND run_after <= ?) OR (status='running' AND locked_until <= ?)) AND attempts < max_attempts
       ORDER BY created_at ASC LIMIT 1`,
    ).get(nowIso, nowIso) as LibraryTaggingJobRow | undefined;
    if (!row) return;
    db.prepare(
      `UPDATE library_tagging_jobs SET status='running', attempts=attempts+1, locked_by=?, locked_until=?,
       started_at=COALESCE(started_at,?), updated_at=? WHERE id=?`,
    ).run(workerId, lockedUntil, nowIso, nowIso, row.id);
    claimed = fromLibraryTaggingJobRow(db.prepare("SELECT * FROM library_tagging_jobs WHERE id=?").get(row.id) as LibraryTaggingJobRow);
  });
  return claimed;
}

export async function readContentProjectsFromDb(): Promise<ContentProject[]> {
  return readJsonRows<ContentProject>("content_projects");
}

export async function writeContentProjectsToDb(projects: ContentProject[]) {
  await ensureDatabaseReady();
  if (getDatabaseBackend() === "postgres") {
    const client = await getPostgresPool().connect();
    try {
      await client.query("BEGIN");
      for (const project of projects) {
        await client.query(
          `
            INSERT INTO content_projects (id, normalized_query, query, created_at, updated_at, last_crawled_at, data_json)
            VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)
            ON CONFLICT(id) DO UPDATE SET
              normalized_query = excluded.normalized_query,
              query = excluded.query,
              created_at = content_projects.created_at,
              updated_at = excluded.updated_at,
              last_crawled_at = excluded.last_crawled_at,
              data_json = excluded.data_json
          `,
          [
            project.id,
            project.normalizedQuery,
            project.query,
            project.createdAt,
            project.updatedAt,
            project.lastCrawledAt || null,
            toJson(project),
          ],
        );
      }
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
    return;
  }

  const db = getSqliteDatabase();
  runSqliteTransaction(db, () => {
    const insert = db.prepare(`
      INSERT INTO content_projects (id, normalized_query, query, created_at, updated_at, last_crawled_at, data_json)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        normalized_query = excluded.normalized_query,
        query = excluded.query,
        created_at = content_projects.created_at,
        updated_at = excluded.updated_at,
        last_crawled_at = excluded.last_crawled_at,
        data_json = excluded.data_json
    `);
    projects.forEach((project) => {
      insert.run(
        project.id,
        project.normalizedQuery,
        project.query,
        project.createdAt,
        project.updatedAt,
        project.lastCrawledAt || null,
        toJson(project),
      );
    });
  });
}

export async function readGeneratedPostsFromDb(): Promise<GeneratedPost[]> {
  return readJsonRows<GeneratedPost>("generated_posts", "updated_at DESC");
}

export async function getGeneratedPostFromDb(id: string) {
  return readJsonRowById<GeneratedPost>("generated_posts", id);
}

export async function getGeneratedPostsByIdsFromDb(ids: string[]): Promise<GeneratedPost[]> {
  if (!ids.length) return [];
  await ensureDatabaseReady();
  const rows = getDatabaseBackend() === "postgres"
    ? (await getPostgresPool().query<JsonRow>("SELECT data_json FROM generated_posts WHERE id = ANY($1::text[])", [ids])).rows
    : getSqliteDatabase().prepare(`SELECT data_json FROM generated_posts WHERE id IN (${ids.map(() => "?").join(",")})`).all(...ids) as JsonRow[];
  return rows.map((row) => fromJson<GeneratedPost>(row.data_json));
}

// SQL is built exclusively by the review query module; values always use parameters.
export async function queryReviewRowsFromDb<T>(sql: string, values: unknown[]): Promise<T[]> {
  await ensureDatabaseReady();
  if (getDatabaseBackend() === "postgres") return (await getPostgresPool().query(sql, values)).rows as T[];
  return getSqliteDatabase().prepare(sql).all(...values) as T[];
}

export async function mutateSourceProjectsInDb(sourceItemId: string, mutate: (project: ContentProject) => ContentProject | undefined) {
  await ensureDatabaseReady();
  if (getDatabaseBackend() === "postgres") {
    const client = await getPostgresPool().connect();
    try {
      await client.query("BEGIN");
      const rows = await client.query<JsonRow>(
        "SELECT data_json FROM content_projects WHERE data_json @> $1::jsonb ORDER BY id FOR UPDATE",
        [JSON.stringify({ items: [{ id: sourceItemId }] })],
      );
      for (const row of rows.rows) {
        const next = mutate(fromJson<ContentProject>(row.data_json));
        if (next) await client.query("UPDATE content_projects SET updated_at=$1, data_json=$2::jsonb WHERE id=$3", [next.updatedAt, toJson(next), next.id]);
      }
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally { client.release(); }
    return;
  }
  const db = getSqliteDatabase();
  runSqliteTransaction(db, () => {
    const rows = db.prepare("SELECT data_json FROM content_projects WHERE EXISTS (SELECT 1 FROM json_each(data_json, '$.items') WHERE json_extract(value, '$.id')=?) ORDER BY id").all(sourceItemId) as JsonRow[];
    for (const row of rows) {
      const next = mutate(fromJson<ContentProject>(row.data_json));
      if (next) db.prepare("UPDATE content_projects SET updated_at=?, data_json=? WHERE id=?").run(next.updatedAt, toJson(next), next.id);
    }
  });
}

export async function mutateAllSourceProjectsInDb(mutate: (project: ContentProject) => ContentProject | undefined) {
  await ensureDatabaseReady();
  if (getDatabaseBackend() === "postgres") {
    const client = await getPostgresPool().connect();
    let changed = 0;
    try {
      await client.query("BEGIN");
      const rows = await client.query<JsonRow>("SELECT data_json FROM content_projects ORDER BY id FOR UPDATE");
      for (const row of rows.rows) {
        const next = mutate(fromJson<ContentProject>(row.data_json));
        if (!next) continue;
        await client.query("UPDATE content_projects SET updated_at=$1, data_json=$2::jsonb WHERE id=$3", [next.updatedAt, toJson(next), next.id]);
        changed += 1;
      }
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally { client.release(); }
    return changed;
  }
  const db = getSqliteDatabase();
  let changed = 0;
  runSqliteTransaction(db, () => {
    const rows = db.prepare("SELECT data_json FROM content_projects ORDER BY id").all() as JsonRow[];
    for (const row of rows) {
      const next = mutate(fromJson<ContentProject>(row.data_json));
      if (!next) continue;
      db.prepare("UPDATE content_projects SET updated_at=?, data_json=? WHERE id=?").run(next.updatedAt, toJson(next), next.id);
      changed += 1;
    }
  });
  return changed;
}

export async function readContentProjectsForItemIdsFromDb(itemIds: string[]): Promise<ContentProject[]> {
  const ids = Array.from(new Set(itemIds.map((id) => id.trim()).filter(Boolean)));
  if (!ids.length) return [];
  await ensureDatabaseReady();
  const projectIds = await findContentProjectIdsForItemIdsFromDb(ids);
  return readContentProjectsByIdsFromDb(projectIds);
}

export async function mutateContentProjectsForItemIdsInDb(
  itemIds: string[],
  scope: { ownerUserId?: string } | undefined,
  mutate: (project: ContentProject) => ContentProject | undefined,
): Promise<number> {
  const ids = Array.from(new Set(itemIds.map((id) => id.trim()).filter(Boolean)));
  if (!ids.length) return 0;
  const projectIds = await findContentProjectIdsForItemIdsFromDb(ids);
  if (!projectIds.length) return 0;
  const ownerUserId = scope?.ownerUserId;
  let changed = 0;

  await ensureDatabaseReady();
  if (getDatabaseBackend() === "postgres") {
    const client = await getPostgresPool().connect();
    try {
      await client.query("BEGIN");
      const rows = await client.query<{ id: string; data_json: unknown }>(
        `SELECT id, data_json FROM content_projects
         WHERE id = ANY($1::text[])${ownerUserId ? " AND (data_json->>'ownerUserId' = $2 OR data_json->>'ownerUserId' IS NULL)" : ""}
         ORDER BY id FOR UPDATE`,
        ownerUserId ? [projectIds, ownerUserId] : [projectIds],
      );
      for (const row of rows.rows) {
        const next = mutate(fromJson<ContentProject>(row.data_json));
        if (!next) continue;
        await client.query(
          "UPDATE content_projects SET query=$1, updated_at=$2, last_crawled_at=$3, data_json=$4::jsonb WHERE id=$5",
          [next.query, next.updatedAt, next.lastCrawledAt || null, toJson(next), row.id],
        );
        changed += 1;
      }
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
    return changed;
  }

  const db = getSqliteDatabase();
  runSqliteTransaction(db, () => {
    const placeholders = projectIds.map(() => "?").join(",");
    const rows = db.prepare(
      `SELECT id, data_json FROM content_projects WHERE id IN (${placeholders})${ownerUserId ? " AND (json_extract(data_json,'$.ownerUserId') = ? OR json_extract(data_json,'$.ownerUserId') IS NULL)" : ""} ORDER BY id`,
    ).all(...(ownerUserId ? [...projectIds, ownerUserId] : projectIds)) as Array<{ id: string; data_json: unknown }>;
    for (const row of rows) {
      const next = mutate(fromJson<ContentProject>(row.data_json));
      if (!next) continue;
      db.prepare("UPDATE content_projects SET query=?, updated_at=?, last_crawled_at=?, data_json=? WHERE id=?")
        .run(next.query, next.updatedAt, next.lastCrawledAt || null, toJson(next), row.id);
      changed += 1;
    }
  });
  return changed;
}

export async function mutateContentProjectByNormalizedQueryInDb(
  normalizedQuery: string,
  create: () => ContentProject,
  mutate: (project: ContentProject) => ContentProject,
): Promise<ContentProject> {
  await ensureDatabaseReady();
  if (getDatabaseBackend() === "postgres") {
    const client = await getPostgresPool().connect();
    try {
      await client.query("BEGIN");
      let next = await mutateContentProjectByNormalizedQueryPostgres(client, normalizedQuery, mutate);
      if (!next) {
        next = mutate(create());
        const inserted = await client.query(
          `INSERT INTO content_projects (id, normalized_query, query, created_at, updated_at, last_crawled_at, data_json)
           VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)
           ON CONFLICT DO NOTHING
           RETURNING id`,
          [next.id, next.normalizedQuery, next.query, next.createdAt, next.updatedAt, next.lastCrawledAt || null, toJson(next)],
        );
        if (!inserted.rowCount) {
          next = await mutateContentProjectByNormalizedQueryPostgres(client, normalizedQuery, mutate);
          if (!next) throw new Error("Content project could not be created.");
        }
      }
      await client.query("COMMIT");
      return next;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  const db = getSqliteDatabase();
  let next: ContentProject | undefined;
  runSqliteTransaction(db, () => {
    const row = db.prepare("SELECT id, data_json FROM content_projects WHERE normalized_query = ?").get(normalizedQuery) as { id: string; data_json: unknown } | undefined;
    if (row) {
      next = mutate(fromJson<ContentProject>(row.data_json));
      updateContentProjectByRowIdSqlite(db, row.id, next);
      return;
    }
    next = mutate(create());
    const inserted = db.prepare(
      `INSERT INTO content_projects (id, normalized_query, query, created_at, updated_at, last_crawled_at, data_json)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT DO NOTHING`,
    ).run(next.id, next.normalizedQuery, next.query, next.createdAt, next.updatedAt, next.lastCrawledAt || null, toJson(next)) as { changes?: number };
    if (Number(inserted.changes || 0) > 0) return;
    const winner = db.prepare("SELECT id, data_json FROM content_projects WHERE normalized_query = ?").get(normalizedQuery) as { id: string; data_json: unknown } | undefined;
    if (!winner) throw new Error("Content project could not be created.");
    next = mutate(fromJson<ContentProject>(winner.data_json));
    updateContentProjectByRowIdSqlite(db, winner.id, next);
  });
  if (!next) throw new Error("Content project could not be mutated.");
  return next;
}

async function mutateContentProjectByNormalizedQueryPostgres(
  client: PoolClient,
  normalizedQuery: string,
  mutate: (project: ContentProject) => ContentProject,
): Promise<ContentProject | undefined> {
  const result = await client.query<{ id: string; data_json: unknown }>(
    "SELECT id, data_json FROM content_projects WHERE normalized_query = $1 FOR UPDATE",
    [normalizedQuery],
  );
  const row = result.rows[0];
  if (!row) return undefined;
  const next = mutate(fromJson<ContentProject>(row.data_json));
  await client.query(
    "UPDATE content_projects SET query=$1, updated_at=$2, last_crawled_at=$3, data_json=$4::jsonb WHERE id=$5",
    [next.query, next.updatedAt, next.lastCrawledAt || null, toJson(next), row.id],
  );
  return next;
}

function updateContentProjectByRowIdSqlite(db: SqliteDatabase, rowId: string, project: ContentProject) {
  db.prepare("UPDATE content_projects SET query=?, updated_at=?, last_crawled_at=?, data_json=? WHERE id=?")
    .run(project.query, project.updatedAt, project.lastCrawledAt || null, toJson(project), rowId);
}

export async function listContentPoolCollectionsFromDb(): Promise<ContentPoolCollection[]> {
  await ensureDatabaseReady();
  const rows = getDatabaseBackend() === "postgres"
    ? (await getPostgresPool().query<JsonRow>("SELECT data_json FROM content_pool_collections ORDER BY created_at ASC, id ASC")).rows
    : getSqliteDatabase().prepare("SELECT data_json FROM content_pool_collections ORDER BY created_at ASC, id ASC").all() as JsonRow[];
  return rows.map((row) => fromContentPoolCollectionJson(row.data_json));
}

export async function saveContentPoolCollectionToDb(collection: ContentPoolCollection) {
  await ensureDatabaseReady();
  const stored = {
    id: collection.id,
    ownerUserId: collection.ownerUserId,
    ownerDisplayName: collection.ownerDisplayName,
    name: collection.name,
    parentId: collection.parentId,
    relativePath: collection.relativePath,
    createdAt: collection.createdAt,
    updatedAt: collection.updatedAt,
  };
  const values = [stored.id, stored.ownerUserId, stored.parentId || null, stored.name, stored.relativePath || null, stored.createdAt, stored.updatedAt, toJson(stored)];
  if (getDatabaseBackend() === "postgres") {
    await getPostgresPool().query(
      `INSERT INTO content_pool_collections (id, owner_user_id, parent_id, name, relative_path, created_at, updated_at, data_json)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb)
       ON CONFLICT(id) DO UPDATE SET owner_user_id=excluded.owner_user_id, parent_id=excluded.parent_id, name=excluded.name,
       relative_path=excluded.relative_path, updated_at=excluded.updated_at, data_json=excluded.data_json`,
      values,
    );
    return collection;
  }
  getSqliteDatabase().prepare(
    `INSERT INTO content_pool_collections (id, owner_user_id, parent_id, name, relative_path, created_at, updated_at, data_json)
     VALUES (?,?,?,?,?,?,?,?)
     ON CONFLICT(id) DO UPDATE SET owner_user_id=excluded.owner_user_id, parent_id=excluded.parent_id, name=excluded.name,
     relative_path=excluded.relative_path, updated_at=excluded.updated_at, data_json=excluded.data_json`,
  ).run(...values);
  return collection;
}

function fromContentPoolCollectionJson(value: unknown): ContentPoolCollection {
  const stored = fromJson<Omit<ContentPoolCollection, "itemCount" | "canEdit">>(value);
  return { ...stored, itemCount: 0, canEdit: false };
}

export async function deleteContentPoolCollectionFromDb(collectionId: string) {
  await ensureDatabaseReady();
  if (getDatabaseBackend() === "postgres") {
    const client = await getPostgresPool().connect();
    try {
      await client.query("BEGIN");
      const row = await client.query<{ parent_id?: string | null }>("SELECT parent_id FROM content_pool_collections WHERE id=$1 FOR UPDATE", [collectionId]);
      if (!row.rows[0]) throw new Error("Content-pool collection not found.");
      await client.query("UPDATE content_pool_collections SET parent_id=$1 WHERE parent_id=$2", [row.rows[0].parent_id || null, collectionId]);
      await client.query("DELETE FROM content_pool_collections WHERE id=$1", [collectionId]);
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally { client.release(); }
    return;
  }
  const db = getSqliteDatabase();
  runSqliteTransaction(db, () => {
    const row = db.prepare("SELECT parent_id FROM content_pool_collections WHERE id=?").get(collectionId) as { parent_id?: string | null } | undefined;
    if (!row) throw new Error("Content-pool collection not found.");
    db.prepare("UPDATE content_pool_collections SET parent_id=? WHERE parent_id=?").run(row.parent_id || null, collectionId);
    db.prepare("DELETE FROM content_pool_collections WHERE id=?").run(collectionId);
  });
}

export async function listContentPoolCollectionItemsFromDb(): Promise<ContentPoolCollectionMembership[]> {
  await ensureDatabaseReady();
  const rows = getDatabaseBackend() === "postgres"
    ? (await getPostgresPool().query<{ collection_id: string; owner_user_id: string; item_id: string }>(
      `SELECT i.collection_id, c.owner_user_id, i.item_id
       FROM content_pool_collection_items i
       INNER JOIN content_pool_collections c ON c.id = i.collection_id
       ORDER BY i.created_at ASC, i.item_id ASC`,
    )).rows
    : getSqliteDatabase().prepare(
      `SELECT i.collection_id, c.owner_user_id, i.item_id
       FROM content_pool_collection_items i
       INNER JOIN content_pool_collections c ON c.id = i.collection_id
       ORDER BY i.created_at ASC, i.item_id ASC`,
    ).all() as Array<{ collection_id: string; owner_user_id: string; item_id: string }>;
  return rows.map((row) => ({ collectionId: row.collection_id, ownerUserId: row.owner_user_id, itemId: row.item_id }));
}

export type ContentPoolItemOwnerRef = {
  id: string;
  ownerUserId?: string;
};

export async function getContentPoolItemOwnersByIdsFromDb(ids: string[]): Promise<ContentPoolItemOwnerRef[]> {
  await ensureDatabaseReady();
  const wanted = Array.from(new Set(ids.map((id) => id.trim()).filter(Boolean)));
  if (!wanted.length) return [];

  const projectIds = await findContentProjectIdsForItemIdsFromDb(wanted);
  if (!projectIds.length) return [];

  const projects = await readContentProjectsByIdsFromDb(projectIds);
  const wantedSet = new Set(wanted);
  const seen = new Set<string>();
  const owners: ContentPoolItemOwnerRef[] = [];
  for (const project of [...projects].sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))) {
    for (const item of project.items) {
      if (!item?.id || !wantedSet.has(item.id) || seen.has(item.id)) continue;
      seen.add(item.id);
      owners.push({ id: item.id, ownerUserId: item.ownerUserId });
    }
  }
  return owners;
}

export async function listContentPoolCollectionItemsForItemIdsFromDb(itemIds: string[]): Promise<ContentPoolCollectionMembership[]> {
  await ensureDatabaseReady();
  const ids = Array.from(new Set(itemIds.map((id) => id.trim()).filter(Boolean)));
  if (!ids.length) return [];

  if (getDatabaseBackend() === "postgres") {
    const rows = (await getPostgresPool().query<{ collection_id: string; owner_user_id: string; item_id: string }>(
      `SELECT i.collection_id, c.owner_user_id, i.item_id
       FROM content_pool_collection_items i
       INNER JOIN content_pool_collections c ON c.id = i.collection_id
       WHERE i.item_id = ANY($1::text[])
       ORDER BY i.created_at ASC, i.item_id ASC`,
      [ids],
    )).rows;
    return rows.map((row) => ({ collectionId: row.collection_id, ownerUserId: row.owner_user_id, itemId: row.item_id }));
  }

  const db = getSqliteDatabase();
  const memberships: ContentPoolCollectionMembership[] = [];
  for (const chunk of chunkValues(ids, 500)) {
    const placeholders = chunk.map(() => "?").join(",");
    const rows = db.prepare(
      `SELECT i.collection_id, c.owner_user_id, i.item_id
       FROM content_pool_collection_items i
       INNER JOIN content_pool_collections c ON c.id = i.collection_id
       WHERE i.item_id IN (${placeholders})
       ORDER BY i.created_at ASC, i.item_id ASC`,
    ).all(...chunk) as Array<{ collection_id: string; owner_user_id: string; item_id: string }>;
    memberships.push(...rows.map((row) => ({ collectionId: row.collection_id, ownerUserId: row.owner_user_id, itemId: row.item_id })));
  }
  return memberships;
}

export async function countContentPoolCollectionItemsByCollectionFromDb(): Promise<Array<{ collectionId: string; count: number }>> {
  await ensureDatabaseReady();
  const rows = getDatabaseBackend() === "postgres"
    ? (await getPostgresPool().query<{ collection_id: string; count: number | string }>(
      "SELECT collection_id, count(*)::int AS count FROM content_pool_collection_items GROUP BY collection_id",
    )).rows
    : getSqliteDatabase().prepare(
      "SELECT collection_id, COUNT(*) AS count FROM content_pool_collection_items GROUP BY collection_id",
    ).all() as Array<{ collection_id: string; count: number | string }>;
  return rows.map((row) => ({ collectionId: row.collection_id, count: Number(row.count || 0) }));
}

async function findContentProjectIdsForItemIdsFromDb(itemIds: string[]): Promise<string[]> {
  if (getDatabaseBackend() === "postgres") {
    const concurrency = Math.max(1, Math.min(20, Math.trunc(Number(process.env.DATABASE_POOL_MAX || 10)) || 10));
    const groups = await mapWithConcurrency(itemIds, concurrency, async (itemId) => {
      const result = await getPostgresPool().query<{ id: string }>(
        "SELECT id FROM content_projects WHERE data_json @> $1::jsonb",
        [JSON.stringify({ items: [{ id: itemId }] })],
      );
      return result.rows.map((row) => row.id);
    });
    return Array.from(new Set(groups.flat()));
  }

  const db = getSqliteDatabase();
  const projectIds = new Set<string>();
  for (const itemId of itemIds) {
    const rows = db.prepare(
      `SELECT id FROM content_projects
       WHERE EXISTS (SELECT 1 FROM json_each(content_projects.data_json, '$.items') WHERE json_extract(value, '$.id') = ?)`,
    ).all(itemId) as Array<{ id: string }>;
    for (const row of rows) projectIds.add(row.id);
  }
  return [...projectIds];
}

async function readContentProjectsByIdsFromDb(ids: string[]): Promise<ContentProject[]> {
  if (!ids.length) return [];
  const rows = getDatabaseBackend() === "postgres"
    ? (await getPostgresPool().query<JsonRow>("SELECT data_json FROM content_projects WHERE id = ANY($1::text[])", [ids])).rows
    : getSqliteDatabase().prepare(
      `SELECT data_json FROM content_projects WHERE id IN (${ids.map(() => "?").join(",")})`,
    ).all(...ids) as JsonRow[];
  return rows.map((row) => fromJson<ContentProject>(row.data_json));
}

async function mapWithConcurrency<T, R>(items: T[], limit: number, worker: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIndex = 0;
  let failure: unknown;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (true) {
      const index = nextIndex;
      nextIndex += 1;
      if (index >= items.length) return;
      try {
        results[index] = await worker(items[index]);
      } catch (error) {
        failure = error;
        return;
      }
    }
  });
  await Promise.all(runners);
  if (failure) throw failure;
  return results;
}

function chunkValues<T>(values: T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let index = 0; index < values.length; index += size) chunks.push(values.slice(index, index + size));
  return chunks;
}

export type ContentPoolDeskLightRow = {
  projectId: string;
  projectName: string;
  projectUpdatedAt: string;
  projectLastCrawledAt?: string;
  ownerUserId?: string;
  normalizedQuery: string;
  createdAt: string;
  item: unknown;
};

export async function readContentPoolSelectionRowsFromDb(ownerUserId?: string): Promise<ContentPoolDeskLightRow[]> {
  return readContentPoolRowsFromDb({ projection: "selection", ownerUserId });
}

export async function readContentPoolItemRowsFromDb(itemIds: string[] | undefined, ownerUserId?: string, projectId?: string): Promise<ContentPoolDeskLightRow[]> {
  if (itemIds && !itemIds.length) return [];
  return readContentPoolRowsFromDb({ projection: "items", itemIds, ownerUserId, projectId });
}

async function readContentPoolRowsFromDb(input: Omit<Parameters<typeof contentPoolReadQuery>[0], "backend">): Promise<ContentPoolDeskLightRow[]> {
  await ensureDatabaseReady();
  const { sql, values } = contentPoolReadQuery({ ...input, backend: getDatabaseBackend() });
  const rows = getDatabaseBackend() === "postgres"
    ? (await getPostgresPool().query(sql, values)).rows
    : getSqliteDatabase().prepare(sql).all(...values);
  return (rows as Array<{
    project_id: string; project_name: string; project_updated_at: unknown;
    project_last_crawled_at: unknown; owner_user_id?: string | null;
    normalized_query: string; created_at: unknown; item: unknown;
  }>).map((row) => ({
    projectId: row.project_id,
    projectName: row.project_name,
    projectUpdatedAt: toIsoTimestamp(row.project_updated_at),
    projectLastCrawledAt: row.project_last_crawled_at ? toIsoTimestamp(row.project_last_crawled_at) : undefined,
    ownerUserId: row.owner_user_id || undefined,
    normalizedQuery: row.normalized_query,
    createdAt: toIsoTimestamp(row.created_at),
    item: fromJson<unknown>(row.item),
  }));
}

export async function readContentPoolDeskRowsFromDb(ownerUserId?: string): Promise<ContentPoolDeskLightRow[]> {
  await ensureDatabaseReady();
  if (getDatabaseBackend() === "postgres") {
    const sql = `WITH projects AS MATERIALIZED (
        SELECT p.id, p.query, p.updated_at, p.last_crawled_at, p.normalized_query, p.created_at,
               p.data_json->>'ownerUserId' AS owner_user_id, p.data_json
        FROM content_projects p
        ${ownerUserId ? "WHERE p.data_json->>'ownerUserId' = $1" : ""}
      )
      SELECT p.id AS project_id, p.query AS project_name, p.updated_at AS project_updated_at,
             p.last_crawled_at AS project_last_crawled_at, p.owner_user_id,
             p.normalized_query, p.created_at, item - 'raw' AS item
      FROM projects p
      CROSS JOIN LATERAL jsonb_array_elements(COALESCE(p.data_json->'items','[]'::jsonb)) item`;
    const rows = (await getPostgresPool().query(sql, ownerUserId ? [ownerUserId] : [])).rows as Array<{
      project_id: string;
      project_name: string;
      project_updated_at: unknown;
      project_last_crawled_at: unknown;
      owner_user_id?: string | null;
      normalized_query: string;
      created_at: unknown;
      item: unknown;
    }>;
    return rows.map((row) => ({
      projectId: row.project_id,
      projectName: row.project_name,
      projectUpdatedAt: toIsoTimestamp(row.project_updated_at),
      projectLastCrawledAt: row.project_last_crawled_at ? toIsoTimestamp(row.project_last_crawled_at) : undefined,
      ownerUserId: row.owner_user_id || undefined,
      normalizedQuery: row.normalized_query,
      createdAt: toIsoTimestamp(row.created_at),
      item: fromJson<unknown>(row.item),
    }));
  }

  const db = getSqliteDatabase();
  const sql = `WITH projects AS (
      SELECT p.id, p.query, p.updated_at, p.last_crawled_at, p.normalized_query, p.created_at,
             json_extract(p.data_json,'$.ownerUserId') AS owner_user_id, p.data_json
      FROM content_projects p
      ${ownerUserId ? "WHERE json_extract(p.data_json,'$.ownerUserId') = ?" : ""}
    )
    SELECT p.id AS project_id, p.query AS project_name, p.updated_at AS project_updated_at,
           p.last_crawled_at AS project_last_crawled_at, p.owner_user_id,
           p.normalized_query, p.created_at, json_remove(item.value,'$.raw') AS item
    FROM projects p, json_each(p.data_json, '$.items') item`;
  const rows = db.prepare(sql).all(...(ownerUserId ? [ownerUserId] : [])) as Array<{
    project_id: string;
    project_name: string;
    project_updated_at: string;
    project_last_crawled_at?: string | null;
    owner_user_id?: string | null;
    normalized_query: string;
    created_at: string;
    item: unknown;
  }>;
  return rows.map((row) => ({
    projectId: row.project_id,
    projectName: row.project_name,
    projectUpdatedAt: row.project_updated_at,
    projectLastCrawledAt: row.project_last_crawled_at || undefined,
    ownerUserId: row.owner_user_id || undefined,
    normalizedQuery: row.normalized_query,
    createdAt: row.created_at,
    item: fromJson<unknown>(row.item),
  }));
}

function toIsoTimestamp(value: unknown) {
  if (value instanceof Date) return value.toISOString();
  return String(value || "");
}

export async function applyContentPoolCollectionMembershipChangesFromDb(input: {
  additions: Array<{ collectionId: string; itemId: string }>;
  removals: Array<{ collectionId: string; itemId: string }>;
  clearItems: Array<{ ownerUserId: string; itemId: string }>;
  createdAt?: string;
}) {
  await ensureDatabaseReady();
  const createdAt = input.createdAt || new Date().toISOString();
  const additions = uniqueMembershipChanges(input.additions);
  const removals = uniqueMembershipChanges(input.removals);
  const clearItems = Array.from(new Map(input.clearItems.map((item) => [`${item.ownerUserId}\u0000${item.itemId}`, item])).values());
  if (getDatabaseBackend() === "postgres") {
    const client = await getPostgresPool().connect();
    try {
      await client.query("BEGIN");
      for (const item of removals) await client.query(
        "DELETE FROM content_pool_collection_items WHERE collection_id=$1 AND item_id=$2",
        [item.collectionId, item.itemId],
      );
      for (const item of clearItems) await client.query(
        `DELETE FROM content_pool_collection_items WHERE item_id=$1
         AND collection_id IN (SELECT id FROM content_pool_collections WHERE owner_user_id=$2)`,
        [item.itemId, item.ownerUserId],
      );
      for (const item of additions) await client.query(
        "INSERT INTO content_pool_collection_items (collection_id, item_id, created_at) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING",
        [item.collectionId, item.itemId, createdAt],
      );
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally { client.release(); }
    return;
  }
  const db = getSqliteDatabase();
  runSqliteTransaction(db, () => {
    const remove = db.prepare("DELETE FROM content_pool_collection_items WHERE collection_id=? AND item_id=?");
    removals.forEach((item) => remove.run(item.collectionId, item.itemId));
    const clear = db.prepare(
      `DELETE FROM content_pool_collection_items WHERE item_id=?
       AND collection_id IN (SELECT id FROM content_pool_collections WHERE owner_user_id=?)`,
    );
    clearItems.forEach((item) => clear.run(item.itemId, item.ownerUserId));
    const insert = db.prepare("INSERT INTO content_pool_collection_items (collection_id, item_id, created_at) VALUES (?,?,?) ON CONFLICT DO NOTHING");
    additions.forEach((item) => insert.run(item.collectionId, item.itemId, createdAt));
  });
}

export async function deleteContentPoolCollectionItemsForItemsFromDb(items: Array<{ ownerUserId?: string; itemId: string }>) {
  await ensureDatabaseReady();
  const unique = Array.from(new Map(items.map((item) => [`${item.ownerUserId || ""}\u0000${item.itemId}`, item])).values());
  if (!unique.length) return;
  if (getDatabaseBackend() === "postgres") {
    const client = await getPostgresPool().connect();
    try {
      await client.query("BEGIN");
      for (const item of unique) {
        if (item.ownerUserId) await client.query(
          `DELETE FROM content_pool_collection_items WHERE item_id=$1
           AND collection_id IN (SELECT id FROM content_pool_collections WHERE owner_user_id=$2)`,
          [item.itemId, item.ownerUserId],
        );
        else await client.query("DELETE FROM content_pool_collection_items WHERE item_id=$1", [item.itemId]);
      }
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally { client.release(); }
    return;
  }
  const db = getSqliteDatabase();
  runSqliteTransaction(db, () => {
    const scoped = db.prepare(
      `DELETE FROM content_pool_collection_items WHERE item_id=?
       AND collection_id IN (SELECT id FROM content_pool_collections WHERE owner_user_id=?)`,
    );
    const bare = db.prepare("DELETE FROM content_pool_collection_items WHERE item_id=?");
    unique.forEach((item) => item.ownerUserId ? scoped.run(item.itemId, item.ownerUserId) : bare.run(item.itemId));
  });
}

export async function listContentPoolTagsFromDb(): Promise<ContentPoolTag[]> {
  await ensureDatabaseReady();
  const rows = getDatabaseBackend() === "postgres"
    ? (await getPostgresPool().query<ContentPoolTagRow>(
      "SELECT id, owner_user_id, tag_key, label, color, created_at, updated_at FROM content_pool_tags ORDER BY updated_at ASC, id ASC",
    )).rows
    : getSqliteDatabase().prepare(
      "SELECT id, owner_user_id, tag_key, label, color, created_at, updated_at FROM content_pool_tags ORDER BY updated_at ASC, id ASC",
    ).all() as ContentPoolTagRow[];
  return rows.map((row) => ({
    id: row.id,
    ownerUserId: row.owner_user_id,
    tagKey: row.tag_key,
    label: row.label,
    color: row.color === "mint" || row.color === "cyan" || row.color === "amber" || row.color === "rose" || row.color === "violet" || row.color === "blue" || row.color === "lime" || row.color === "slate" ? row.color : "",
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }));
}

type ContentPoolTagRow = {
  id: string;
  owner_user_id: string;
  tag_key: string;
  label: string;
  color: string;
  created_at: string;
  updated_at: string;
};

export async function saveContentPoolTagToDb(tag: ContentPoolTag) {
  await ensureDatabaseReady();
  const values = [tag.id, tag.ownerUserId, tag.tagKey, tag.label, tag.color || "", tag.createdAt, tag.updatedAt, toJson(tag)];
  if (getDatabaseBackend() === "postgres") {
    await getPostgresPool().query(
      `INSERT INTO content_pool_tags (id, owner_user_id, tag_key, label, color, created_at, updated_at, data_json)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb)
       ON CONFLICT(owner_user_id, tag_key) DO UPDATE SET label=excluded.label, color=excluded.color,
       updated_at=excluded.updated_at, data_json=excluded.data_json`,
      values,
    );
    return tag;
  }
  getSqliteDatabase().prepare(
    `INSERT INTO content_pool_tags (id, owner_user_id, tag_key, label, color, created_at, updated_at, data_json)
     VALUES (?,?,?,?,?,?,?,?)
     ON CONFLICT(owner_user_id, tag_key) DO UPDATE SET label=excluded.label, color=excluded.color,
     updated_at=excluded.updated_at, data_json=excluded.data_json`,
  ).run(...values);
  return tag;
}

export async function deleteContentPoolTagFromDb(ownerUserId: string, tagKey: string) {
  await ensureDatabaseReady();
  if (getDatabaseBackend() === "postgres") {
    await getPostgresPool().query("DELETE FROM content_pool_tags WHERE owner_user_id=$1 AND tag_key=$2", [ownerUserId, tagKey]);
    return;
  }
  getSqliteDatabase().prepare("DELETE FROM content_pool_tags WHERE owner_user_id=? AND tag_key=?").run(ownerUserId, tagKey);
}

function uniqueMembershipChanges(items: Array<{ collectionId: string; itemId: string }>) {
  return Array.from(new Map(items.map((item) => [`${item.collectionId}\u0000${item.itemId}`, item])).values());
}

export async function writeGeneratedPostsToDb(posts: GeneratedPost[]) {
  await replaceJsonRows("generated_posts", posts, (post) => [
    post.id,
    post.sourceItemId,
    post.platform,
    post.status,
    post.createdAt || post.updatedAt,
    post.updatedAt,
    toJson(post),
  ]);
}

export async function saveGeneratedPostToDb(post: GeneratedPost) {
  await ensureDatabaseReady();
  if (getDatabaseBackend() === "postgres") {
    await getPostgresPool().query(
      `
        INSERT INTO generated_posts (id, source_item_id, platform, status, created_at, updated_at, data_json)
        VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)
        ON CONFLICT(id) DO UPDATE SET
          source_item_id = excluded.source_item_id,
          platform = excluded.platform,
          status = excluded.status,
          created_at = generated_posts.created_at,
          updated_at = excluded.updated_at,
          data_json = excluded.data_json
      `,
      [post.id, post.sourceItemId, post.platform, post.status, post.createdAt || post.updatedAt, post.updatedAt, toJson(post)],
    );
    return post;
  }

  getSqliteDatabase().prepare(`
    INSERT INTO generated_posts (id, source_item_id, platform, status, created_at, updated_at, data_json)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      source_item_id = excluded.source_item_id,
      platform = excluded.platform,
      status = excluded.status,
      created_at = generated_posts.created_at,
      updated_at = excluded.updated_at,
      data_json = excluded.data_json
  `).run(post.id, post.sourceItemId, post.platform, post.status, post.createdAt || post.updatedAt, post.updatedAt, toJson(post));
  return post;
}

export async function deleteGeneratedPostFromDb(postId: string) {
  await ensureDatabaseReady();
  if (getDatabaseBackend() === "postgres") {
    await getPostgresPool().query("DELETE FROM generated_posts WHERE id = $1", [postId]);
    return;
  }

  getSqliteDatabase().prepare("DELETE FROM generated_posts WHERE id = ?").run(postId);
}

export async function deleteGeneratedPostsFromDb(postIds: string[]) {
  const ids = Array.from(new Set(postIds.map((id) => id.trim()).filter(Boolean)));
  if (!ids.length) return;

  await ensureDatabaseReady();
  if (getDatabaseBackend() === "postgres") {
    await getPostgresPool().query("DELETE FROM generated_posts WHERE id = ANY($1::text[])", [ids]);
    return;
  }

  const db = getSqliteDatabase();
  runSqliteTransaction(db, () => {
    const statement = db.prepare("DELETE FROM generated_posts WHERE id = ?");
    ids.forEach((id) => statement.run(id));
  });
}

export async function readExecutionLogsFromDb(limit?: number): Promise<ExecutionLogEntry[]> {
  return readJsonRows<ExecutionLogEntry>("execution_logs", "created_at DESC", limit);
}

export async function readSimpleRunsFromDb(limit = 30): Promise<SimpleRun[]> {
  return (await readJsonRows<SimpleRun>("simple_runs", "created_at DESC", limit)).map(normalizeStoredSimpleRun);
}

export async function getSimpleRunFromDb(runId: string) {
  const run = await readJsonRowById<SimpleRun>("simple_runs", runId);
  return run ? normalizeStoredSimpleRun(run) : undefined;
}

export async function saveSimpleRunToDb(run: SimpleRun) {
  await ensureDatabaseReady();
  if (getDatabaseBackend() === "postgres") {
    await getPostgresPool().query(
      `
        INSERT INTO simple_runs (id, status, keyword, created_at, updated_at, data_json)
        VALUES ($1, $2, $3, $4, $5, $6::jsonb)
        ON CONFLICT(id) DO UPDATE SET
          status = excluded.status,
          keyword = excluded.keyword,
          updated_at = excluded.updated_at,
          data_json = excluded.data_json
      `,
      [run.id, run.status, run.input.keyword, run.createdAt, run.updatedAt, toJson(run)],
    );
    return run;
  }

  getSqliteDatabase().prepare(`
    INSERT INTO simple_runs (id, status, keyword, created_at, updated_at, data_json)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      status = excluded.status,
      keyword = excluded.keyword,
      updated_at = excluded.updated_at,
      data_json = excluded.data_json
  `).run(run.id, run.status, run.input.keyword, run.createdAt, run.updatedAt, toJson(run));
  return run;
}

export async function enqueueSimpleRunQueueItem(run: SimpleRun) {
  const now = new Date().toISOString();
  const item: SimpleRunQueueItem = {
    id: `simple-queue-${run.id}`,
    runId: run.id,
    status: "queued",
    priority: 0,
    attempts: 0,
    maxAttempts: 1,
    runAfter: now,
    createdAt: now,
    updatedAt: now,
  };

  await ensureDatabaseReady();
  if (getDatabaseBackend() === "postgres") {
    await getPostgresPool().query(
      `
        INSERT INTO simple_run_queue (
          id, run_id, status, priority, attempts, max_attempts, run_after,
          locked_by, locked_until, created_at, updated_at, started_at,
          completed_at, error, data_json
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, NULL, NULL, $8, $9, NULL, NULL, NULL, $10::jsonb)
        ON CONFLICT(run_id) DO UPDATE SET
          status = CASE
            WHEN simple_run_queue.status IN ('completed', 'failed') THEN simple_run_queue.status
            ELSE excluded.status
          END,
          priority = excluded.priority,
          run_after = excluded.run_after,
          locked_by = NULL,
          locked_until = NULL,
          updated_at = excluded.updated_at,
          data_json = excluded.data_json
      `,
      [item.id, item.runId, item.status, item.priority, item.attempts, item.maxAttempts, item.runAfter, item.createdAt, item.updatedAt, toJson(item)],
    );
    return item;
  }

  getSqliteDatabase().prepare(`
    INSERT INTO simple_run_queue (
      id, run_id, status, priority, attempts, max_attempts, run_after,
      locked_by, locked_until, created_at, updated_at, started_at,
      completed_at, error, data_json
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?, NULL, NULL, NULL, ?)
    ON CONFLICT(run_id) DO UPDATE SET
      status = CASE
        WHEN simple_run_queue.status IN ('completed', 'failed') THEN simple_run_queue.status
        ELSE excluded.status
      END,
      priority = excluded.priority,
      run_after = excluded.run_after,
      locked_by = NULL,
      locked_until = NULL,
      updated_at = excluded.updated_at,
      data_json = excluded.data_json
  `).run(
    item.id,
    item.runId,
    item.status,
    item.priority,
    item.attempts,
    item.maxAttempts,
    item.runAfter,
    item.createdAt,
    item.updatedAt,
    toJson(item),
  );
  return item;
}

export async function getSimpleRunQueueItemByRunId(runId: string) {
  await ensureDatabaseReady();
  if (getDatabaseBackend() === "postgres") {
    const result = await getPostgresPool().query<SimpleRunQueueRow>("SELECT * FROM simple_run_queue WHERE run_id = $1", [runId]);
    return result.rows[0] ? fromSimpleRunQueueRow(result.rows[0]) : undefined;
  }

  const row = getSqliteDatabase().prepare("SELECT * FROM simple_run_queue WHERE run_id = ?").get(runId) as SimpleRunQueueRow | undefined;
  return row ? fromSimpleRunQueueRow(row) : undefined;
}

export async function claimNextSimpleRunQueueItem(workerId: string, lockMs = 5 * 60_000) {
  await ensureDatabaseReady();
  const now = new Date();
  const nowIso = now.toISOString();
  const lockedUntil = new Date(now.getTime() + lockMs).toISOString();

  if (getDatabaseBackend() === "postgres") {
    const result = await getPostgresPool().query<SimpleRunQueueRow>(
      `
        WITH next_item AS (
          SELECT id
          FROM simple_run_queue
          WHERE status = 'queued'
            AND run_after <= $1
            AND attempts < max_attempts
          ORDER BY priority DESC, created_at ASC
          LIMIT 1
          FOR UPDATE SKIP LOCKED
        )
        UPDATE simple_run_queue queue
        SET
          status = 'running',
          attempts = queue.attempts + 1,
          locked_by = $2,
          locked_until = $3,
          started_at = COALESCE(queue.started_at, $1),
          updated_at = $1
        FROM next_item
        WHERE queue.id = next_item.id
        RETURNING queue.*
      `,
      [nowIso, workerId, lockedUntil],
    );
    return result.rows[0] ? fromSimpleRunQueueRow(result.rows[0]) : undefined;
  }

  const db = getSqliteDatabase();
  let claimed: SimpleRunQueueItem | undefined;
  runSqliteTransaction(db, () => {
    const row = db.prepare(`
      SELECT *
      FROM simple_run_queue
      WHERE status = 'queued'
        AND run_after <= ?
        AND attempts < max_attempts
      ORDER BY priority DESC, created_at ASC
      LIMIT 1
    `).get(nowIso) as SimpleRunQueueRow | undefined;
    if (!row) return;
    db.prepare(`
      UPDATE simple_run_queue
      SET status = 'running',
          attempts = attempts + 1,
          locked_by = ?,
          locked_until = ?,
          started_at = COALESCE(started_at, ?),
          updated_at = ?
      WHERE id = ?
    `).run(workerId, lockedUntil, nowIso, nowIso, row.id);
    const nextRow = db.prepare("SELECT * FROM simple_run_queue WHERE id = ?").get(row.id) as SimpleRunQueueRow;
    claimed = fromSimpleRunQueueRow(nextRow);
  });
  return claimed;
}

export async function heartbeatSimpleRunQueueItem(queueId: string, workerId: string, lockMs = 5 * 60_000) {
  await ensureDatabaseReady();
  const now = new Date();
  const lockedUntil = new Date(now.getTime() + lockMs).toISOString();
  const nowIso = now.toISOString();

  if (getDatabaseBackend() === "postgres") {
    await getPostgresPool().query(
      `
        UPDATE simple_run_queue
        SET locked_until = $1, updated_at = $2
        WHERE id = $3 AND locked_by = $4 AND status = 'running'
      `,
      [lockedUntil, nowIso, queueId, workerId],
    );
    return;
  }

  getSqliteDatabase().prepare(`
    UPDATE simple_run_queue
    SET locked_until = ?, updated_at = ?
    WHERE id = ? AND locked_by = ? AND status = 'running'
  `).run(lockedUntil, nowIso, queueId, workerId);
}

export async function completeSimpleRunQueueItem(queueId: string, workerId: string) {
  await updateSimpleRunQueueTerminalStatus(queueId, workerId, "completed");
}

export async function failSimpleRunQueueItem(queueId: string, workerId: string, error: string) {
  await updateSimpleRunQueueTerminalStatus(queueId, workerId, "failed", error);
}

export async function failSimpleRunQueueItemByRunId(runId: string, error: string) {
  await ensureDatabaseReady();
  const now = new Date().toISOString();

  if (getDatabaseBackend() === "postgres") {
    await getPostgresPool().query(
      `
        UPDATE simple_run_queue
        SET status = 'failed',
            locked_by = NULL,
            locked_until = NULL,
            completed_at = $1,
            updated_at = $1,
            error = $2
        WHERE run_id = $3 AND status IN ('queued', 'running', 'paused')
      `,
      [now, error, runId],
    );
    return;
  }

  getSqliteDatabase().prepare(`
    UPDATE simple_run_queue
    SET status = 'failed',
        locked_by = NULL,
        locked_until = NULL,
        completed_at = ?,
        updated_at = ?,
        error = ?
    WHERE run_id = ? AND status IN ('queued', 'running', 'paused')
  `).run(now, now, error, runId);
}

export async function pauseQueuedSimpleRunQueueItemByRunId(runId: string) {
  await ensureDatabaseReady();
  const now = new Date().toISOString();
  if (getDatabaseBackend() === "postgres") {
    await getPostgresPool().query(
      `UPDATE simple_run_queue SET status='paused',updated_at=$1 WHERE run_id=$2 AND status='queued'`,
      [now, runId],
    );
    return;
  }
  getSqliteDatabase().prepare("UPDATE simple_run_queue SET status='paused',updated_at=? WHERE run_id=? AND status='queued'").run(now, runId);
}

export async function pauseClaimedSimpleRunQueueItem(queueId: string, workerId: string) {
  await ensureDatabaseReady();
  const now = new Date().toISOString();
  if (getDatabaseBackend() === "postgres") {
    await getPostgresPool().query(
      `UPDATE simple_run_queue SET status='paused',locked_by=NULL,locked_until=NULL,updated_at=$1 WHERE id=$2 AND locked_by=$3 AND status='running'`,
      [now, queueId, workerId],
    );
    return;
  }
  getSqliteDatabase().prepare(
    "UPDATE simple_run_queue SET status='paused',locked_by=NULL,locked_until=NULL,updated_at=? WHERE id=? AND locked_by=? AND status='running'",
  ).run(now, queueId, workerId);
}

export async function resumeSimpleRunQueueItemByRunId(runId: string) {
  await ensureDatabaseReady();
  const now = new Date().toISOString();
  if (getDatabaseBackend() === "postgres") {
    const result = await getPostgresPool().query(
      `UPDATE simple_run_queue SET status='queued',attempts=0,run_after=$1,locked_by=NULL,locked_until=NULL,completed_at=NULL,error=NULL,updated_at=$1 WHERE run_id=$2 AND status='paused'`,
      [now, runId],
    );
    if (!result.rowCount) throw new Error(`Simple run ${runId} does not have paused queue work.`);
    return;
  }
  const result = getSqliteDatabase().prepare(
    "UPDATE simple_run_queue SET status='queued',attempts=0,run_after=?,locked_by=NULL,locked_until=NULL,completed_at=NULL,error=NULL,updated_at=? WHERE run_id=? AND status='paused'",
  ).run(now, now, runId) as { changes: number };
  if (!result.changes) throw new Error(`Simple run ${runId} does not have paused queue work.`);
}

export async function createOriginalBatchRecords(batch: OriginalBatch, items: OriginalBatchItem[], queueItems: OriginalBatchQueueItem[]) {
  await ensureDatabaseReady();
  if (items.length !== queueItems.length) throw new Error("Original batch items and queue items must have equal length.");
  if (getDatabaseBackend() === "postgres") {
    const client = await getPostgresPool().connect();
    try {
      await client.query("BEGIN");
      await client.query(
        `INSERT INTO original_batches (id, owner_user_id, status, created_at, updated_at, data_json)
         VALUES ($1,$2,$3,$4,$5,$6::jsonb)`,
        [batch.id, batch.ownerUserId, batch.status, batch.createdAt, batch.updatedAt, toJson(batch)],
      );
      for (const item of items) {
        await client.query(
          `INSERT INTO original_batch_items (id, batch_id, owner_user_id, ordinal, status, created_at, updated_at, data_json)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb)`,
          [item.id, item.batchId, item.ownerUserId, item.ordinal, item.status, item.createdAt, item.updatedAt, toJson(item)],
        );
      }
      for (const queueItem of queueItems) {
        await client.query(
          `INSERT INTO original_batch_queue (
             id,batch_id,item_id,owner_user_id,status,priority,attempts,max_attempts,run_after,
             locked_by,locked_until,created_at,updated_at,started_at,completed_at,error,data_json
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,NULL,NULL,$10,$11,NULL,NULL,NULL,$12::jsonb)`,
          [queueItem.id, queueItem.batchId, queueItem.itemId, queueItem.ownerUserId, queueItem.status, queueItem.priority, queueItem.attempts, queueItem.maxAttempts, queueItem.runAfter, queueItem.createdAt, queueItem.updatedAt, toJson(queueItem)],
        );
      }
      await client.query("COMMIT");
      return;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  const db = getSqliteDatabase();
  runSqliteTransaction(db, () => {
    db.prepare("INSERT INTO original_batches (id,owner_user_id,status,created_at,updated_at,data_json) VALUES (?,?,?,?,?,?)")
      .run(batch.id, batch.ownerUserId, batch.status, batch.createdAt, batch.updatedAt, toJson(batch));
    const itemStatement = db.prepare("INSERT INTO original_batch_items (id,batch_id,owner_user_id,ordinal,status,created_at,updated_at,data_json) VALUES (?,?,?,?,?,?,?,?)");
    items.forEach((item) => itemStatement.run(item.id, item.batchId, item.ownerUserId, item.ordinal, item.status, item.createdAt, item.updatedAt, toJson(item)));
    const queueStatement = db.prepare(`INSERT INTO original_batch_queue (
      id,batch_id,item_id,owner_user_id,status,priority,attempts,max_attempts,run_after,
      locked_by,locked_until,created_at,updated_at,started_at,completed_at,error,data_json
    ) VALUES (?,?,?,?,?,?,?,?,?,NULL,NULL,?,?,NULL,NULL,NULL,?)`);
    queueItems.forEach((item) => queueStatement.run(item.id, item.batchId, item.itemId, item.ownerUserId, item.status, item.priority, item.attempts, item.maxAttempts, item.runAfter, item.createdAt, item.updatedAt, toJson(item)));
  });
}

export async function listOriginalBatchesFromDb(limit = 30, offset = 0) {
  await ensureDatabaseReady();
  if (getDatabaseBackend() === "postgres") {
    const result = await getPostgresPool().query<JsonRow>("SELECT data_json FROM original_batches ORDER BY created_at DESC LIMIT $1 OFFSET $2", [limit, offset]);
    return result.rows.map((row) => fromJson<OriginalBatch>(row.data_json));
  }
  const rows = getSqliteDatabase().prepare("SELECT data_json FROM original_batches ORDER BY created_at DESC LIMIT ? OFFSET ?").all(limit, offset) as JsonRow[];
  return rows.map((row) => fromJson<OriginalBatch>(row.data_json));
}

export async function getOriginalBatchFromDb(batchId: string) {
  await ensureDatabaseReady();
  const row = getDatabaseBackend() === "postgres"
    ? (await getPostgresPool().query<JsonRow>("SELECT data_json FROM original_batches WHERE id = $1", [batchId])).rows[0]
    : getSqliteDatabase().prepare("SELECT data_json FROM original_batches WHERE id = ?").get(batchId) as JsonRow | undefined;
  return row ? fromJson<OriginalBatch>(row.data_json) : undefined;
}

export async function listOriginalBatchItemsFromDb(batchId: string) {
  await ensureDatabaseReady();
  const rows = getDatabaseBackend() === "postgres"
    ? (await getPostgresPool().query<JsonRow>("SELECT data_json FROM original_batch_items WHERE batch_id = $1 ORDER BY ordinal ASC", [batchId])).rows
    : getSqliteDatabase().prepare("SELECT data_json FROM original_batch_items WHERE batch_id = ? ORDER BY ordinal ASC").all(batchId) as JsonRow[];
  return rows.map((row) => fromJson<OriginalBatchItem>(row.data_json));
}

export async function getOriginalBatchItemFromDb(itemId: string) {
  await ensureDatabaseReady();
  const row = getDatabaseBackend() === "postgres"
    ? (await getPostgresPool().query<JsonRow>("SELECT data_json FROM original_batch_items WHERE id = $1", [itemId])).rows[0]
    : getSqliteDatabase().prepare("SELECT data_json FROM original_batch_items WHERE id = ?").get(itemId) as JsonRow | undefined;
  return row ? fromJson<OriginalBatchItem>(row.data_json) : undefined;
}

export async function saveOriginalBatchToDb(batch: OriginalBatch) {
  await ensureDatabaseReady();
  if (getDatabaseBackend() === "postgres") {
    await getPostgresPool().query(
      `INSERT INTO original_batches (id,owner_user_id,status,created_at,updated_at,data_json)
       VALUES ($1,$2,$3,$4,$5,$6::jsonb)
       ON CONFLICT(id) DO UPDATE SET status=excluded.status,updated_at=excluded.updated_at,data_json=excluded.data_json`,
      [batch.id, batch.ownerUserId, batch.status, batch.createdAt, batch.updatedAt, toJson(batch)],
    );
  } else {
    getSqliteDatabase().prepare(`INSERT INTO original_batches (id,owner_user_id,status,created_at,updated_at,data_json)
      VALUES (?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET status=excluded.status,updated_at=excluded.updated_at,data_json=excluded.data_json`)
      .run(batch.id, batch.ownerUserId, batch.status, batch.createdAt, batch.updatedAt, toJson(batch));
  }
  return batch;
}

export async function saveOriginalBatchItemToDb(item: OriginalBatchItem) {
  await ensureDatabaseReady();
  if (getDatabaseBackend() === "postgres") {
    await getPostgresPool().query(
      `INSERT INTO original_batch_items (id,batch_id,owner_user_id,ordinal,status,created_at,updated_at,data_json)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb)
       ON CONFLICT(id) DO UPDATE SET status=excluded.status,updated_at=excluded.updated_at,data_json=excluded.data_json`,
      [item.id, item.batchId, item.ownerUserId, item.ordinal, item.status, item.createdAt, item.updatedAt, toJson(item)],
    );
  } else {
    getSqliteDatabase().prepare(`INSERT INTO original_batch_items (id,batch_id,owner_user_id,ordinal,status,created_at,updated_at,data_json)
      VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET status=excluded.status,updated_at=excluded.updated_at,data_json=excluded.data_json`)
      .run(item.id, item.batchId, item.ownerUserId, item.ordinal, item.status, item.createdAt, item.updatedAt, toJson(item));
  }
  return item;
}

export async function claimNextOriginalBatchQueueItem(workerId: string, lockMs = 5 * 60_000) {
  await ensureDatabaseReady();
  const now = new Date();
  const nowIso = now.toISOString();
  const lockedUntil = new Date(now.getTime() + lockMs).toISOString();
  if (getDatabaseBackend() === "postgres") {
    const result = await getPostgresPool().query<OriginalBatchQueueRow>(
      `WITH next_item AS (
         SELECT queue.id FROM original_batch_queue queue
         JOIN original_batches batch ON batch.id = queue.batch_id
         WHERE queue.status='queued' AND queue.run_after <= $1 AND queue.attempts < queue.max_attempts
           AND batch.status IN ('queued','running')
         ORDER BY queue.priority DESC, queue.created_at ASC LIMIT 1 FOR UPDATE OF queue SKIP LOCKED
       )
       UPDATE original_batch_queue queue SET status='running',attempts=queue.attempts+1,locked_by=$2,locked_until=$3,
         started_at=COALESCE(queue.started_at,$1),updated_at=$1
       FROM next_item WHERE queue.id=next_item.id RETURNING queue.*`,
      [nowIso, workerId, lockedUntil],
    );
    return result.rows[0] ? fromOriginalBatchQueueRow(result.rows[0]) : undefined;
  }
  const db = getSqliteDatabase();
  let claimed: OriginalBatchQueueItem | undefined;
  runSqliteTransaction(db, () => {
    const row = db.prepare(`SELECT queue.* FROM original_batch_queue queue
      JOIN original_batches batch ON batch.id=queue.batch_id
      WHERE queue.status='queued' AND queue.run_after <= ? AND queue.attempts < queue.max_attempts
        AND batch.status IN ('queued','running')
      ORDER BY queue.priority DESC,queue.created_at ASC LIMIT 1`).get(nowIso) as OriginalBatchQueueRow | undefined;
    if (!row) return;
    db.prepare(`UPDATE original_batch_queue SET status='running',attempts=attempts+1,locked_by=?,locked_until=?,
      started_at=COALESCE(started_at,?),updated_at=? WHERE id=?`).run(workerId, lockedUntil, nowIso, nowIso, row.id);
    const next = db.prepare("SELECT * FROM original_batch_queue WHERE id=?").get(row.id) as OriginalBatchQueueRow;
    claimed = fromOriginalBatchQueueRow(next);
  });
  return claimed;
}

export async function heartbeatOriginalBatchQueueItem(queueId: string, workerId: string, lockMs = 5 * 60_000) {
  await ensureDatabaseReady();
  const now = new Date();
  const nowIso = now.toISOString();
  const lockedUntil = new Date(now.getTime() + lockMs).toISOString();
  if (getDatabaseBackend() === "postgres") {
    await getPostgresPool().query("UPDATE original_batch_queue SET locked_until=$1,updated_at=$2 WHERE id=$3 AND locked_by=$4 AND status='running'", [lockedUntil, nowIso, queueId, workerId]);
  } else {
    getSqliteDatabase().prepare("UPDATE original_batch_queue SET locked_until=?,updated_at=? WHERE id=? AND locked_by=? AND status='running'").run(lockedUntil, nowIso, queueId, workerId);
  }
}

export async function completeOriginalBatchQueueItem(queueId: string, workerId: string) {
  return updateOriginalBatchQueueTerminalStatus(queueId, workerId, "completed");
}

export async function failOriginalBatchQueueItem(queueId: string, workerId: string, error: string) {
  return updateOriginalBatchQueueTerminalStatus(queueId, workerId, "failed", error);
}

export async function cancelOriginalBatchQueueItem(queueId: string, workerId: string) {
  return updateOriginalBatchQueueTerminalStatus(queueId, workerId, "cancelled", "Batch cancelled");
}

export async function cancelOriginalBatchQueuedItems(batchId: string) {
  await ensureDatabaseReady();
  const now = new Date().toISOString();
  if (getDatabaseBackend() === "postgres") {
    await getPostgresPool().query("UPDATE original_batch_queue SET status='cancelled',completed_at=$1,updated_at=$1,error='Batch cancelled' WHERE batch_id=$2 AND status='queued'", [now, batchId]);
  } else {
    getSqliteDatabase().prepare("UPDATE original_batch_queue SET status='cancelled',completed_at=?,updated_at=?,error='Batch cancelled' WHERE batch_id=? AND status='queued'").run(now, now, batchId);
  }
}

export async function requeueOriginalBatchItem(itemId: string, delayMs = 0) {
  await ensureDatabaseReady();
  const now = new Date().toISOString();
  const runAfter = new Date(Date.now() + delayMs).toISOString();
  if (getDatabaseBackend() === "postgres") {
    await getPostgresPool().query(`UPDATE original_batch_queue SET status='queued',attempts=0,run_after=$1,locked_by=NULL,locked_until=NULL,
      started_at=NULL,completed_at=NULL,updated_at=$2,error=NULL WHERE item_id=$3`, [runAfter, now, itemId]);
  } else {
    getSqliteDatabase().prepare(`UPDATE original_batch_queue SET status='queued',attempts=0,run_after=?,locked_by=NULL,locked_until=NULL,
      started_at=NULL,completed_at=NULL,updated_at=?,error=NULL WHERE item_id=?`).run(runAfter, now, itemId);
  }
}

export async function requeueExpiredOriginalBatchQueueItemsWithProviderTasks() {
  await ensureDatabaseReady();
  const now = new Date().toISOString();
  if (getDatabaseBackend() === "postgres") {
    const result = await getPostgresPool().query(
      `UPDATE original_batch_queue queue
       SET status='queued',attempts=0,run_after=$1,locked_by=NULL,locked_until=NULL,
           completed_at=NULL,updated_at=$1,error=NULL
       WHERE queue.status='running' AND queue.locked_until < $1
         AND EXISTS (
           SELECT 1
           FROM original_batch_items item,
             LATERAL jsonb_array_elements(COALESCE(item.data_json->'series'->'cards', '[]'::jsonb)) card
           WHERE item.id=queue.item_id
             AND COALESCE(card->>'providerTaskId', '') <> ''
             AND COALESCE(card->>'providerStatus', 'pending') IN ('pending','queued','in_progress')
         )`,
      [now],
    );
    return Number(result.rowCount || 0);
  }
  const result = getSqliteDatabase().prepare(
    `UPDATE original_batch_queue
     SET status='queued',attempts=0,run_after=?,locked_by=NULL,locked_until=NULL,
         completed_at=NULL,updated_at=?,error=NULL
     WHERE status='running' AND locked_until < ?
       AND EXISTS (
         SELECT 1
         FROM original_batch_items item, json_each(item.data_json, '$.series.cards') card
         WHERE item.id=original_batch_queue.item_id
           AND COALESCE(json_extract(card.value, '$.providerTaskId'), '') <> ''
           AND COALESCE(json_extract(card.value, '$.providerStatus'), 'pending') IN ('pending','queued','in_progress')
       )`,
  ).run(now, now, now) as { changes?: number };
  return Number(result.changes || 0);
}

export async function failExpiredOriginalBatchQueueItems() {
  await ensureDatabaseReady();
  const now = new Date().toISOString();
  const error = "Worker lock expired after an ambiguous provider boundary; explicit retry is required.";
  if (getDatabaseBackend() === "postgres") {
    const result = await getPostgresPool().query<ExpiredOriginalBatchQueueRow>(
      `UPDATE original_batch_queue SET status='failed',locked_by=NULL,locked_until=NULL,completed_at=$1,updated_at=$1,error=$2
       WHERE status='running' AND locked_until < $1 RETURNING item_id,batch_id`,
      [now, error],
    );
    return result.rows.map((row) => ({ itemId: row.item_id, batchId: row.batch_id, error }));
  }
  const db = getSqliteDatabase();
  let rows: ExpiredOriginalBatchQueueRow[] = [];
  runSqliteTransaction(db, () => {
    rows = db.prepare("SELECT item_id,batch_id FROM original_batch_queue WHERE status='running' AND locked_until < ?").all(now) as ExpiredOriginalBatchQueueRow[];
    db.prepare(`UPDATE original_batch_queue SET status='failed',locked_by=NULL,locked_until=NULL,completed_at=?,updated_at=?,error=?
      WHERE status='running' AND locked_until < ?`).run(now, now, error, now);
  });
  return rows.map((row) => ({ itemId: row.item_id, batchId: row.batch_id, error }));
}

export async function saveImageGenerationQueueJobToDb(job: ImageGenerationQueueJob) {
  await ensureDatabaseReady();
  if (getDatabaseBackend() === "postgres") {
    await getPostgresPool().query(
      `
        INSERT INTO image_generation_queue (
          id, provider, status, priority, attempts, max_attempts, run_after,
          locked_by, locked_until, created_at, updated_at, started_at,
          completed_at, error, data_json
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15::jsonb)
        ON CONFLICT(id) DO UPDATE SET
          provider = excluded.provider,
          status = excluded.status,
          priority = excluded.priority,
          attempts = excluded.attempts,
          max_attempts = excluded.max_attempts,
          run_after = excluded.run_after,
          locked_by = excluded.locked_by,
          locked_until = excluded.locked_until,
          created_at = image_generation_queue.created_at,
          updated_at = excluded.updated_at,
          started_at = excluded.started_at,
          completed_at = excluded.completed_at,
          error = excluded.error,
          data_json = excluded.data_json
      `,
      [
        job.id,
        job.provider,
        job.status,
        job.priority,
        job.attempts,
        job.maxAttempts,
        job.runAfter,
        job.lockedBy || null,
        job.lockedUntil || null,
        job.createdAt,
        job.updatedAt,
        job.startedAt || null,
        job.completedAt || null,
        job.error || null,
        toJson(job),
      ],
    );
    return job;
  }

  getSqliteDatabase().prepare(`
    INSERT INTO image_generation_queue (
      id, provider, status, priority, attempts, max_attempts, run_after,
      locked_by, locked_until, created_at, updated_at, started_at,
      completed_at, error, data_json
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      provider = excluded.provider,
      status = excluded.status,
      priority = excluded.priority,
      attempts = excluded.attempts,
      max_attempts = excluded.max_attempts,
      run_after = excluded.run_after,
      locked_by = excluded.locked_by,
      locked_until = excluded.locked_until,
      created_at = image_generation_queue.created_at,
      updated_at = excluded.updated_at,
      started_at = excluded.started_at,
      completed_at = excluded.completed_at,
      error = excluded.error,
      data_json = excluded.data_json
  `).run(
    job.id,
    job.provider,
    job.status,
    job.priority,
    job.attempts,
    job.maxAttempts,
    job.runAfter,
    job.lockedBy || null,
    job.lockedUntil || null,
    job.createdAt,
    job.updatedAt,
    job.startedAt || null,
    job.completedAt || null,
    job.error || null,
    toJson(job),
  );
  return job;
}

export async function getImageGenerationQueueJobFromDb(jobId: string) {
  await ensureDatabaseReady();
  if (getDatabaseBackend() === "postgres") {
    const result = await getPostgresPool().query<ImageGenerationQueueRow>("SELECT * FROM image_generation_queue WHERE id = $1", [jobId]);
    return result.rows[0] ? fromImageGenerationQueueRow(result.rows[0]) : undefined;
  }

  const row = getSqliteDatabase().prepare("SELECT * FROM image_generation_queue WHERE id = ?").get(jobId) as ImageGenerationQueueRow | undefined;
  return row ? fromImageGenerationQueueRow(row) : undefined;
}

export async function getLarkTaskLaunchByMessageId(messageId: string) {
  await ensureDatabaseReady();
  if (getDatabaseBackend() === "postgres") {
    const result = await getPostgresPool().query<LarkTaskLaunchRow>("SELECT * FROM lark_task_launches WHERE message_id = $1", [messageId]);
    return result.rows[0] ? fromLarkTaskLaunchRow(result.rows[0]) : undefined;
  }

  const row = getSqliteDatabase().prepare("SELECT * FROM lark_task_launches WHERE message_id = ?").get(messageId) as LarkTaskLaunchRow | undefined;
  return row ? fromLarkTaskLaunchRow(row) : undefined;
}

export async function saveLarkTaskLaunchToDb(launch: LarkTaskLaunch) {
  await ensureDatabaseReady();
  if (getDatabaseBackend() === "postgres") {
    await getPostgresPool().query(
      `
        INSERT INTO lark_task_launches (
          id, message_id, chat_id, sender_id, owner_user_id, run_id,
          status, created_at, updated_at, error, data_json
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb)
        ON CONFLICT(message_id) DO UPDATE SET
          chat_id = excluded.chat_id,
          sender_id = excluded.sender_id,
          owner_user_id = excluded.owner_user_id,
          run_id = COALESCE(lark_task_launches.run_id, excluded.run_id),
          status = excluded.status,
          updated_at = excluded.updated_at,
          error = excluded.error,
          data_json = excluded.data_json
      `,
      [
        launch.id,
        launch.messageId,
        launch.chatId,
        launch.senderId,
        launch.ownerUserId || null,
        launch.runId || null,
        launch.status,
        launch.createdAt,
        launch.updatedAt,
        launch.error || null,
        toJson(launch),
      ],
    );
    return launch;
  }

  getSqliteDatabase().prepare(`
    INSERT INTO lark_task_launches (
      id, message_id, chat_id, sender_id, owner_user_id, run_id,
      status, created_at, updated_at, error, data_json
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(message_id) DO UPDATE SET
      chat_id = excluded.chat_id,
      sender_id = excluded.sender_id,
      owner_user_id = excluded.owner_user_id,
      run_id = COALESCE(lark_task_launches.run_id, excluded.run_id),
      status = excluded.status,
      updated_at = excluded.updated_at,
      error = excluded.error,
      data_json = excluded.data_json
  `).run(
    launch.id,
    launch.messageId,
    launch.chatId,
    launch.senderId,
    launch.ownerUserId || null,
    launch.runId || null,
    launch.status,
    launch.createdAt,
    launch.updatedAt,
    launch.error || null,
    toJson(launch),
  );
  return launch;
}

export async function saveFeishuPublishJobToDb(job: FeishuPublishJob) {
  await ensureDatabaseReady();
  if (getDatabaseBackend() === "postgres") {
    await getPostgresPool().query(
      `
        INSERT INTO feishu_publish_queue (
          id, owner_user_id, source, source_run_id, status, priority,
          attempts, max_attempts, run_after, locked_by, locked_until,
          created_at, updated_at, started_at, completed_at, error, data_json
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17::jsonb)
        ON CONFLICT(id) DO UPDATE SET
          owner_user_id = excluded.owner_user_id,
          source = excluded.source,
          source_run_id = excluded.source_run_id,
          status = excluded.status,
          priority = excluded.priority,
          attempts = excluded.attempts,
          max_attempts = excluded.max_attempts,
          run_after = excluded.run_after,
          locked_by = excluded.locked_by,
          locked_until = excluded.locked_until,
          created_at = feishu_publish_queue.created_at,
          updated_at = excluded.updated_at,
          started_at = excluded.started_at,
          completed_at = excluded.completed_at,
          error = excluded.error,
          data_json = excluded.data_json
      `,
      [
        job.id,
        job.ownerUserId,
        job.source,
        job.sourceRunId || null,
        job.status,
        job.priority,
        job.attempts,
        job.maxAttempts,
        job.runAfter,
        job.lockedBy || null,
        job.lockedUntil || null,
        job.createdAt,
        job.updatedAt,
        job.startedAt || null,
        job.completedAt || null,
        job.error || null,
        toJson(job),
      ],
    );
    return job;
  }

  getSqliteDatabase().prepare(`
    INSERT INTO feishu_publish_queue (
      id, owner_user_id, source, source_run_id, status, priority,
      attempts, max_attempts, run_after, locked_by, locked_until,
      created_at, updated_at, started_at, completed_at, error, data_json
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      owner_user_id = excluded.owner_user_id,
      source = excluded.source,
      source_run_id = excluded.source_run_id,
      status = excluded.status,
      priority = excluded.priority,
      attempts = excluded.attempts,
      max_attempts = excluded.max_attempts,
      run_after = excluded.run_after,
      locked_by = excluded.locked_by,
      locked_until = excluded.locked_until,
      created_at = feishu_publish_queue.created_at,
      updated_at = excluded.updated_at,
      started_at = excluded.started_at,
      completed_at = excluded.completed_at,
      error = excluded.error,
      data_json = excluded.data_json
  `).run(
    job.id,
    job.ownerUserId,
    job.source,
    job.sourceRunId || null,
    job.status,
    job.priority,
    job.attempts,
    job.maxAttempts,
    job.runAfter,
    job.lockedBy || null,
    job.lockedUntil || null,
    job.createdAt,
    job.updatedAt,
    job.startedAt || null,
    job.completedAt || null,
    job.error || null,
    toJson(job),
  );
  return job;
}

export async function readFeishuPublishJobsFromDb(limit = 50) {
  await ensureDatabaseReady();
  if (getDatabaseBackend() === "postgres") {
    const result = await getPostgresPool().query<FeishuPublishQueueRow>(
      `
        SELECT *
        FROM feishu_publish_queue
        ORDER BY created_at DESC
        LIMIT $1
      `,
      [limit],
    );
    return result.rows.map(fromFeishuPublishQueueRow);
  }

  const rows = getSqliteDatabase().prepare(`
    SELECT *
    FROM feishu_publish_queue
    ORDER BY created_at DESC
    LIMIT ?
  `).all(limit) as FeishuPublishQueueRow[];
  return rows.map(fromFeishuPublishQueueRow);
}

export async function getFeishuPublishJobFromDb(jobId: string) {
  await ensureDatabaseReady();
  if (getDatabaseBackend() === "postgres") {
    const result = await getPostgresPool().query<FeishuPublishQueueRow>("SELECT * FROM feishu_publish_queue WHERE id = $1", [jobId]);
    return result.rows[0] ? fromFeishuPublishQueueRow(result.rows[0]) : undefined;
  }

  const row = getSqliteDatabase().prepare("SELECT * FROM feishu_publish_queue WHERE id = ?").get(jobId) as FeishuPublishQueueRow | undefined;
  return row ? fromFeishuPublishQueueRow(row) : undefined;
}

export async function getFeishuPublishQueueContextFromDb(jobId: string) {
  await ensureDatabaseReady();
  const nowIso = new Date().toISOString();

  if (getDatabaseBackend() === "postgres") {
    const result = await getPostgresPool().query<{ queue_ahead: number; active_job_id: string | null }>(
      `
        WITH target AS (
          SELECT owner_user_id, status, priority, created_at
          FROM feishu_publish_queue
          WHERE id = $1
        )
        SELECT
          count(*) FILTER (
            WHERE queue_item.id <> $1
              AND (
                (
                  queue_item.status = 'running'
                  AND (queue_item.locked_until IS NULL OR queue_item.locked_until > $2)
                )
                OR (
                  target.status = 'queued'
                  AND queue_item.status = 'queued'
                  AND (
                    queue_item.priority > target.priority
                    OR (queue_item.priority = target.priority AND queue_item.created_at < target.created_at)
                  )
                )
              )
          )::int AS queue_ahead,
          min(queue_item.id) FILTER (
            WHERE queue_item.status = 'running'
              AND (queue_item.locked_until IS NULL OR queue_item.locked_until > $2)
          ) AS active_job_id
        FROM target
        LEFT JOIN feishu_publish_queue queue_item ON queue_item.owner_user_id = target.owner_user_id
        GROUP BY target.status, target.priority, target.created_at
      `,
      [jobId, nowIso],
    );
    return {
      queueAhead: Number(result.rows[0]?.queue_ahead || 0),
      activeJobId: result.rows[0]?.active_job_id || undefined,
    };
  }

  const db = getSqliteDatabase();
  const target = db.prepare("SELECT * FROM feishu_publish_queue WHERE id = ?").get(jobId) as FeishuPublishQueueRow | undefined;
  if (!target) return { queueAhead: 0, activeJobId: undefined };
  const rows = db.prepare("SELECT * FROM feishu_publish_queue WHERE owner_user_id = ?").all(target.owner_user_id) as FeishuPublishQueueRow[];
  const activeJob = rows
    .filter((row) => row.status === "running" && (!row.locked_until || row.locked_until > nowIso))
    .sort((left, right) => left.created_at.localeCompare(right.created_at))[0];
  const queuedAhead =
    target.status === "queued"
      ? rows.filter(
          (row) =>
            row.id !== jobId &&
            row.status === "queued" &&
            (row.priority > target.priority || (row.priority === target.priority && row.created_at < target.created_at)),
        ).length
      : 0;
  return {
    queueAhead: queuedAhead + (activeJob && activeJob.id !== jobId ? 1 : 0),
    activeJobId: activeJob?.id,
  };
}

export async function claimNextFeishuPublishQueueItem(workerId: string, lockMs = 10 * 60_000) {
  await ensureDatabaseReady();
  const now = new Date();
  const nowIso = now.toISOString();
  const lockedUntil = new Date(now.getTime() + lockMs).toISOString();

  if (getDatabaseBackend() === "postgres") {
    const result = await getPostgresPool().query<FeishuPublishQueueRow>(
      `
        WITH next_item AS (
          SELECT id
          FROM feishu_publish_queue
          WHERE status = 'queued'
            AND run_after <= $1
            AND attempts < max_attempts
            AND NOT EXISTS (
              SELECT 1
              FROM feishu_publish_queue running
              WHERE running.owner_user_id = feishu_publish_queue.owner_user_id
                AND running.status = 'running'
                AND (running.locked_until IS NULL OR running.locked_until > $1)
            )
          ORDER BY priority DESC, created_at ASC
          LIMIT 1
          FOR UPDATE SKIP LOCKED
        )
        UPDATE feishu_publish_queue queue
        SET
          status = 'running',
          attempts = queue.attempts + 1,
          locked_by = $2,
          locked_until = $3,
          started_at = COALESCE(queue.started_at, $1),
          updated_at = $1
        FROM next_item
        WHERE queue.id = next_item.id
        RETURNING queue.*
      `,
      [nowIso, workerId, lockedUntil],
    );
    return result.rows[0] ? fromFeishuPublishQueueRow(result.rows[0]) : undefined;
  }

  const db = getSqliteDatabase();
  let claimed: FeishuPublishJob | undefined;
  runSqliteTransaction(db, () => {
    const row = db.prepare(`
      SELECT *
      FROM feishu_publish_queue
      WHERE status = 'queued'
        AND run_after <= ?
        AND attempts < max_attempts
        AND NOT EXISTS (
          SELECT 1
          FROM feishu_publish_queue running
          WHERE running.owner_user_id = feishu_publish_queue.owner_user_id
            AND running.status = 'running'
            AND (running.locked_until IS NULL OR running.locked_until > ?)
        )
      ORDER BY priority DESC, created_at ASC
      LIMIT 1
    `).get(nowIso, nowIso) as FeishuPublishQueueRow | undefined;
    if (!row) return;
    db.prepare(`
      UPDATE feishu_publish_queue
      SET status = 'running',
          attempts = attempts + 1,
          locked_by = ?,
          locked_until = ?,
          started_at = COALESCE(started_at, ?),
          updated_at = ?
      WHERE id = ?
    `).run(workerId, lockedUntil, nowIso, nowIso, row.id);
    const nextRow = db.prepare("SELECT * FROM feishu_publish_queue WHERE id = ?").get(row.id) as FeishuPublishQueueRow;
    claimed = fromFeishuPublishQueueRow(nextRow);
  });
  return claimed;
}

export async function heartbeatFeishuPublishQueueItem(queueId: string, workerId: string, lockMs = 10 * 60_000) {
  await ensureDatabaseReady();
  const now = new Date();
  const lockedUntil = new Date(now.getTime() + lockMs).toISOString();
  const nowIso = now.toISOString();

  if (getDatabaseBackend() === "postgres") {
    await getPostgresPool().query(
      `
        UPDATE feishu_publish_queue
        SET locked_until = $1, updated_at = $2
        WHERE id = $3 AND locked_by = $4 AND status = 'running'
      `,
      [lockedUntil, nowIso, queueId, workerId],
    );
    return;
  }

  getSqliteDatabase().prepare(`
    UPDATE feishu_publish_queue
    SET locked_until = ?, updated_at = ?
    WHERE id = ? AND locked_by = ? AND status = 'running'
  `).run(lockedUntil, nowIso, queueId, workerId);
}

export async function saveDistributionCheckJobToDb(job: DistributionCheckJob) {
  await ensureDatabaseReady();
  if (getDatabaseBackend() === "postgres") {
    await getPostgresPool().query(
      `
        INSERT INTO distribution_check_jobs (
          id, owner_user_id, status, priority, attempts, max_attempts,
          run_after, locked_by, locked_until, created_at, updated_at,
          started_at, completed_at, error, data_json
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15::jsonb)
        ON CONFLICT(id) DO UPDATE SET
          owner_user_id = excluded.owner_user_id,
          status = excluded.status,
          priority = excluded.priority,
          attempts = excluded.attempts,
          max_attempts = excluded.max_attempts,
          run_after = excluded.run_after,
          locked_by = excluded.locked_by,
          locked_until = excluded.locked_until,
          created_at = distribution_check_jobs.created_at,
          updated_at = excluded.updated_at,
          started_at = excluded.started_at,
          completed_at = excluded.completed_at,
          error = excluded.error,
          data_json = excluded.data_json
      `,
      [
        job.id,
        job.ownerUserId,
        job.status,
        job.priority,
        job.attempts,
        job.maxAttempts,
        job.runAfter,
        job.lockedBy || null,
        job.lockedUntil || null,
        job.createdAt,
        job.updatedAt,
        job.startedAt || null,
        job.completedAt || null,
        job.error || null,
        toJson(job),
      ],
    );
    return job;
  }

  getSqliteDatabase().prepare(`
    INSERT INTO distribution_check_jobs (
      id, owner_user_id, status, priority, attempts, max_attempts,
      run_after, locked_by, locked_until, created_at, updated_at,
      started_at, completed_at, error, data_json
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      owner_user_id = excluded.owner_user_id,
      status = excluded.status,
      priority = excluded.priority,
      attempts = excluded.attempts,
      max_attempts = excluded.max_attempts,
      run_after = excluded.run_after,
      locked_by = excluded.locked_by,
      locked_until = excluded.locked_until,
      created_at = distribution_check_jobs.created_at,
      updated_at = excluded.updated_at,
      started_at = excluded.started_at,
      completed_at = excluded.completed_at,
      error = excluded.error,
      data_json = excluded.data_json
  `).run(
    job.id,
    job.ownerUserId,
    job.status,
    job.priority,
    job.attempts,
    job.maxAttempts,
    job.runAfter,
    job.lockedBy || null,
    job.lockedUntil || null,
    job.createdAt,
    job.updatedAt,
    job.startedAt || null,
    job.completedAt || null,
    job.error || null,
    toJson(job),
  );
  return job;
}

export async function readDistributionCheckJobsFromDb(limit = 30) {
  await ensureDatabaseReady();
  if (getDatabaseBackend() === "postgres") {
    const result = await getPostgresPool().query<DistributionCheckJobRow>(
      `
        SELECT *
        FROM distribution_check_jobs
        ORDER BY created_at DESC
        LIMIT $1
      `,
      [limit],
    );
    return result.rows.map(fromDistributionCheckJobRow);
  }

  const rows = getSqliteDatabase().prepare(`
    SELECT *
    FROM distribution_check_jobs
    ORDER BY created_at DESC
    LIMIT ?
  `).all(limit) as DistributionCheckJobRow[];
  return rows.map(fromDistributionCheckJobRow);
}

export async function getDistributionCheckJobFromDb(jobId: string) {
  await ensureDatabaseReady();
  if (getDatabaseBackend() === "postgres") {
    const result = await getPostgresPool().query<DistributionCheckJobRow>("SELECT * FROM distribution_check_jobs WHERE id = $1", [jobId]);
    return result.rows[0] ? fromDistributionCheckJobRow(result.rows[0]) : undefined;
  }

  const row = getSqliteDatabase().prepare("SELECT * FROM distribution_check_jobs WHERE id = ?").get(jobId) as DistributionCheckJobRow | undefined;
  return row ? fromDistributionCheckJobRow(row) : undefined;
}

export async function claimNextDistributionCheckJob(workerId: string, lockMs = 10 * 60_000) {
  await ensureDatabaseReady();
  const now = new Date();
  const nowIso = now.toISOString();
  const lockedUntil = new Date(now.getTime() + lockMs).toISOString();

  if (getDatabaseBackend() === "postgres") {
    const result = await getPostgresPool().query<DistributionCheckJobRow>(
      `
        WITH next_item AS (
          SELECT id
          FROM distribution_check_jobs
          WHERE status = 'queued'
            AND run_after <= $1
            AND attempts < max_attempts
          ORDER BY priority DESC, created_at ASC
          LIMIT 1
          FOR UPDATE SKIP LOCKED
        )
        UPDATE distribution_check_jobs queue
        SET
          status = 'running',
          attempts = queue.attempts + 1,
          locked_by = $2,
          locked_until = $3,
          started_at = COALESCE(queue.started_at, $1),
          updated_at = $1
        FROM next_item
        WHERE queue.id = next_item.id
        RETURNING queue.*
      `,
      [nowIso, workerId, lockedUntil],
    );
    return result.rows[0] ? fromDistributionCheckJobRow(result.rows[0]) : undefined;
  }

  const db = getSqliteDatabase();
  let claimed: DistributionCheckJob | undefined;
  runSqliteTransaction(db, () => {
    const row = db.prepare(`
      SELECT *
      FROM distribution_check_jobs
      WHERE status = 'queued'
        AND run_after <= ?
        AND attempts < max_attempts
      ORDER BY priority DESC, created_at ASC
      LIMIT 1
    `).get(nowIso) as DistributionCheckJobRow | undefined;
    if (!row) return;
    db.prepare(`
      UPDATE distribution_check_jobs
      SET status = 'running',
          attempts = attempts + 1,
          locked_by = ?,
          locked_until = ?,
          started_at = COALESCE(started_at, ?),
          updated_at = ?
      WHERE id = ?
    `).run(workerId, lockedUntil, nowIso, nowIso, row.id);
    const nextRow = db.prepare("SELECT * FROM distribution_check_jobs WHERE id = ?").get(row.id) as DistributionCheckJobRow;
    claimed = fromDistributionCheckJobRow(nextRow);
  });
  return claimed;
}

export async function heartbeatDistributionCheckJob(queueId: string, workerId: string, lockMs = 10 * 60_000) {
  await ensureDatabaseReady();
  const now = new Date();
  const lockedUntil = new Date(now.getTime() + lockMs).toISOString();
  const nowIso = now.toISOString();

  if (getDatabaseBackend() === "postgres") {
    await getPostgresPool().query(
      `
        UPDATE distribution_check_jobs
        SET locked_until = $1, updated_at = $2
        WHERE id = $3 AND locked_by = $4 AND status = 'running'
      `,
      [lockedUntil, nowIso, queueId, workerId],
    );
    return;
  }

  getSqliteDatabase().prepare(`
    UPDATE distribution_check_jobs
    SET locked_until = ?, updated_at = ?
    WHERE id = ? AND locked_by = ? AND status = 'running'
  `).run(lockedUntil, nowIso, queueId, workerId);
}

export async function countWorkspaceAccountsInDb() {
  await ensureDatabaseReady();
  if (getDatabaseBackend() === "postgres") {
    const result = await getPostgresPool().query<CountRow>("SELECT COUNT(*)::int AS count FROM workspace_accounts");
    return Number(result.rows[0]?.count || 0);
  }

  const row = getSqliteDatabase().prepare("SELECT COUNT(*) AS count FROM workspace_accounts").get() as CountRow | undefined;
  return Number(row?.count || 0);
}

export async function readWorkspaceAccountsFromDb(): Promise<WorkspaceAccountRecord[]> {
  await ensureDatabaseReady();
  if (getDatabaseBackend() === "postgres") {
    const result = await getPostgresPool().query<WorkspaceAccountRow>("SELECT * FROM workspace_accounts ORDER BY created_at ASC");
    return result.rows.map(fromWorkspaceAccountRow);
  }

  const rows = getSqliteDatabase().prepare("SELECT * FROM workspace_accounts ORDER BY created_at ASC").all() as WorkspaceAccountRow[];
  return rows.map(fromWorkspaceAccountRow);
}

export async function getWorkspaceAccountByIdFromDb(accountId: string) {
  await ensureDatabaseReady();
  if (getDatabaseBackend() === "postgres") {
    const result = await getPostgresPool().query<WorkspaceAccountRow>("SELECT * FROM workspace_accounts WHERE id = $1", [accountId]);
    return result.rows[0] ? fromWorkspaceAccountRow(result.rows[0]) : undefined;
  }

  const row = getSqliteDatabase().prepare("SELECT * FROM workspace_accounts WHERE id = ?").get(accountId) as WorkspaceAccountRow | undefined;
  return row ? fromWorkspaceAccountRow(row) : undefined;
}

export async function getWorkspaceAccountByUsernameFromDb(username: string) {
  await ensureDatabaseReady();
  if (getDatabaseBackend() === "postgres") {
    const result = await getPostgresPool().query<WorkspaceAccountRow>("SELECT * FROM workspace_accounts WHERE username = $1", [username]);
    return result.rows[0] ? fromWorkspaceAccountRow(result.rows[0]) : undefined;
  }

  const row = getSqliteDatabase().prepare("SELECT * FROM workspace_accounts WHERE username = ?").get(username) as WorkspaceAccountRow | undefined;
  return row ? fromWorkspaceAccountRow(row) : undefined;
}

export async function saveWorkspaceAccountToDb(account: WorkspaceAccountRecord) {
  await ensureDatabaseReady();
  if (getDatabaseBackend() === "postgres") {
    await getPostgresPool().query(
      `
        INSERT INTO workspace_accounts (
          id, username, display_name, password_hash, role, status,
          created_at, updated_at, last_login_at, data_json
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb)
        ON CONFLICT(id) DO UPDATE SET
          username = excluded.username,
          display_name = excluded.display_name,
          password_hash = excluded.password_hash,
          role = excluded.role,
          status = excluded.status,
          created_at = workspace_accounts.created_at,
          updated_at = excluded.updated_at,
          last_login_at = excluded.last_login_at,
          data_json = excluded.data_json
      `,
      [
        account.id,
        account.username,
        account.displayName,
        account.passwordHash,
        account.role,
        account.status,
        account.createdAt,
        account.updatedAt,
        account.lastLoginAt || null,
        toJson(account),
      ],
    );
    return account;
  }

  getSqliteDatabase().prepare(`
    INSERT INTO workspace_accounts (
      id, username, display_name, password_hash, role, status,
      created_at, updated_at, last_login_at, data_json
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      username = excluded.username,
      display_name = excluded.display_name,
      password_hash = excluded.password_hash,
      role = excluded.role,
      status = excluded.status,
      created_at = workspace_accounts.created_at,
      updated_at = excluded.updated_at,
      last_login_at = excluded.last_login_at,
      data_json = excluded.data_json
  `).run(
    account.id,
    account.username,
    account.displayName,
    account.passwordHash,
    account.role,
    account.status,
    account.createdAt,
    account.updatedAt,
    account.lastLoginAt || null,
    toJson(account),
  );
  return account;
}

export async function saveWorkspaceSessionToDb(session: WorkspaceSession) {
  await ensureDatabaseReady();
  if (getDatabaseBackend() === "postgres") {
    await getPostgresPool().query(
      `
        INSERT INTO workspace_sessions (
          id, account_id, token_hash, created_at, expires_at,
          last_seen_at, revoked_at, data_json
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb)
        ON CONFLICT(id) DO UPDATE SET
          account_id = excluded.account_id,
          token_hash = excluded.token_hash,
          expires_at = excluded.expires_at,
          last_seen_at = excluded.last_seen_at,
          revoked_at = excluded.revoked_at,
          data_json = excluded.data_json
      `,
      [
        session.id,
        session.accountId,
        session.tokenHash,
        session.createdAt,
        session.expiresAt,
        session.lastSeenAt || null,
        session.revokedAt || null,
        toJson(session),
      ],
    );
    return session;
  }

  getSqliteDatabase().prepare(`
    INSERT INTO workspace_sessions (
      id, account_id, token_hash, created_at, expires_at,
      last_seen_at, revoked_at, data_json
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      account_id = excluded.account_id,
      token_hash = excluded.token_hash,
      expires_at = excluded.expires_at,
      last_seen_at = excluded.last_seen_at,
      revoked_at = excluded.revoked_at,
      data_json = excluded.data_json
  `).run(
    session.id,
    session.accountId,
    session.tokenHash,
    session.createdAt,
    session.expiresAt,
    session.lastSeenAt || null,
    session.revokedAt || null,
    toJson(session),
  );
  return session;
}

export async function getWorkspaceSessionByTokenHashFromDb(tokenHash: string) {
  await ensureDatabaseReady();
  if (getDatabaseBackend() === "postgres") {
    const result = await getPostgresPool().query<WorkspaceSessionRow>("SELECT * FROM workspace_sessions WHERE token_hash = $1", [tokenHash]);
    return result.rows[0] ? fromWorkspaceSessionRow(result.rows[0]) : undefined;
  }

  const row = getSqliteDatabase().prepare("SELECT * FROM workspace_sessions WHERE token_hash = ?").get(tokenHash) as WorkspaceSessionRow | undefined;
  return row ? fromWorkspaceSessionRow(row) : undefined;
}

export async function touchWorkspaceSessionInDb(sessionId: string) {
  await ensureDatabaseReady();
  const now = new Date().toISOString();
  if (getDatabaseBackend() === "postgres") {
    await getPostgresPool().query(
      `
        UPDATE workspace_sessions
        SET last_seen_at = $1,
            data_json = jsonb_set(data_json, '{lastSeenAt}', to_jsonb($2::text), true)
        WHERE id = $3 AND revoked_at IS NULL
      `,
      [now, now, sessionId],
    );
    return;
  }

  const session = getSqliteDatabase().prepare("SELECT * FROM workspace_sessions WHERE id = ?").get(sessionId) as WorkspaceSessionRow | undefined;
  if (!session || session.revoked_at) return;
  const data = {
    ...fromWorkspaceSessionRow(session),
    lastSeenAt: now,
  };
  getSqliteDatabase().prepare(`
    UPDATE workspace_sessions
    SET last_seen_at = ?, data_json = ?
    WHERE id = ? AND revoked_at IS NULL
  `).run(now, toJson(data), sessionId);
}

export async function revokeWorkspaceSessionByTokenHashInDb(tokenHash: string) {
  await ensureDatabaseReady();
  const now = new Date().toISOString();
  if (getDatabaseBackend() === "postgres") {
    await getPostgresPool().query(
      `
        UPDATE workspace_sessions
        SET revoked_at = $1,
            data_json = jsonb_set(data_json, '{revokedAt}', to_jsonb($2::text), true)
        WHERE token_hash = $3 AND revoked_at IS NULL
      `,
      [now, now, tokenHash],
    );
    return;
  }

  const session = getSqliteDatabase().prepare("SELECT * FROM workspace_sessions WHERE token_hash = ?").get(tokenHash) as WorkspaceSessionRow | undefined;
  if (!session || session.revoked_at) return;
  const data = {
    ...fromWorkspaceSessionRow(session),
    revokedAt: now,
  };
  getSqliteDatabase().prepare(`
    UPDATE workspace_sessions
    SET revoked_at = ?, data_json = ?
    WHERE token_hash = ? AND revoked_at IS NULL
  `).run(now, toJson(data), tokenHash);
}

export async function revokeWorkspaceSessionsByAccountIdInDb(accountId: string) {
  await ensureDatabaseReady();
  const now = new Date().toISOString();
  if (getDatabaseBackend() === "postgres") {
    await getPostgresPool().query(
      `
        UPDATE workspace_sessions
        SET revoked_at = $1,
            data_json = jsonb_set(data_json, '{revokedAt}', to_jsonb($2::text), true)
        WHERE account_id = $3 AND revoked_at IS NULL
      `,
      [now, now, accountId],
    );
    return;
  }

  const rows = getSqliteDatabase()
    .prepare("SELECT * FROM workspace_sessions WHERE account_id = ? AND revoked_at IS NULL")
    .all(accountId) as WorkspaceSessionRow[];
  if (!rows.length) return;
  const update = getSqliteDatabase().prepare(`
    UPDATE workspace_sessions
    SET revoked_at = ?, data_json = ?
    WHERE id = ? AND revoked_at IS NULL
  `);
  rows.forEach((session) => {
    update.run(
      now,
      toJson({
        ...fromWorkspaceSessionRow(session),
        revokedAt: now,
      }),
      session.id,
    );
  });
}

export async function readAppMetaValue(key: string) {
  await ensureDatabaseReady();
  if (getDatabaseBackend() === "postgres") {
    const result = await getPostgresPool().query<{ value?: string }>("SELECT value FROM app_meta WHERE key = $1", [key]);
    return result.rows[0]?.value;
  }
  return getSqliteMeta(getSqliteDatabase(), key);
}

export async function writeAppMetaValue(key: string, value: string) {
  await ensureDatabaseReady();
  if (getDatabaseBackend() === "postgres") {
    await getPostgresPool().query(
      `
        INSERT INTO app_meta (key, value, updated_at)
        VALUES ($1, $2, $3)
        ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
      `,
      [key, value, new Date().toISOString()],
    );
    return;
  }
  setSqliteMeta(getSqliteDatabase(), key, value);
}

export async function compareAndSetAppMetaValue(key: string, expectedValue: string | undefined, value: string) {
  await ensureDatabaseReady();
  const updatedAt = new Date().toISOString();
  if (getDatabaseBackend() === "postgres") {
    if (expectedValue === undefined) {
      const result = await getPostgresPool().query(
        `INSERT INTO app_meta (key, value, updated_at) VALUES ($1, $2, $3) ON CONFLICT(key) DO NOTHING`,
        [key, value, updatedAt],
      );
      return Number(result.rowCount || 0) === 1;
    }
    const result = await getPostgresPool().query(
      `UPDATE app_meta SET value = $1, updated_at = $2 WHERE key = $3 AND value = $4`,
      [value, updatedAt, key, expectedValue],
    );
    return Number(result.rowCount || 0) === 1;
  }
  const db = getSqliteDatabase();
  if (expectedValue === undefined) {
    const result = db.prepare(`INSERT OR IGNORE INTO app_meta (key, value, updated_at) VALUES (?, ?, ?)`)
      .run(key, value, updatedAt) as { changes?: number };
    return Number(result.changes || 0) === 1;
  }
  const result = db.prepare(`UPDATE app_meta SET value = ?, updated_at = ? WHERE key = ? AND value = ?`)
    .run(value, updatedAt, key, expectedValue) as { changes?: number };
  return Number(result.changes || 0) === 1;
}

export async function writeExecutionLogsToDb(entries: ExecutionLogEntry[]) {
  await replaceJsonRows("execution_logs", entries, (entry) => [
    entry.id,
    entry.scope,
    entry.action,
    entry.status,
    entry.createdAt,
    toJson(entry),
  ]);
}

export async function appendExecutionLogToDb(entry: ExecutionLogEntry, limit = 300) {
  await ensureDatabaseReady();
  const maxRows = Math.max(1, Math.floor(limit));

  if (getDatabaseBackend() === "postgres") {
    const client = await getPostgresPool().connect();
    try {
      await client.query("BEGIN");
      await client.query(
        `
          INSERT INTO execution_logs (id, scope, action, status, created_at, data_json)
          VALUES ($1, $2, $3, $4, $5, $6::jsonb)
          ON CONFLICT(id) DO NOTHING
        `,
        [entry.id, entry.scope, entry.action, entry.status, entry.createdAt, toJson(entry)],
      );
      await client.query(
        `
          DELETE FROM execution_logs
          WHERE id IN (
            SELECT id
            FROM execution_logs
            ORDER BY created_at DESC, id DESC
            OFFSET $1
          )
        `,
        [maxRows],
      );
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
    return;
  }

  const db = getSqliteDatabase();
  runSqliteTransaction(db, () => {
    db.prepare(`
      INSERT OR IGNORE INTO execution_logs (id, scope, action, status, created_at, data_json)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(entry.id, entry.scope, entry.action, entry.status, entry.createdAt, toJson(entry));
    db.prepare(`
      DELETE FROM execution_logs
      WHERE id IN (
        SELECT id
        FROM execution_logs
        ORDER BY created_at DESC, id DESC
        LIMIT -1 OFFSET ?
      )
    `).run(maxRows);
  });
}

export async function saveCrawlJobToDb(job: CrawlJob) {
  await ensureDatabaseReady();
  if (getDatabaseBackend() === "postgres") {
    await getPostgresPool().query(
      `
        INSERT INTO crawl_jobs (id, status, platform, query, created_at, updated_at, data_json)
        VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)
        ON CONFLICT(id) DO UPDATE SET
          status = excluded.status,
          platform = excluded.platform,
          query = excluded.query,
          updated_at = excluded.updated_at,
          data_json = excluded.data_json
      `,
      [job.id, job.status, job.input.platform, job.input.query, job.createdAt, job.updatedAt, toJson(job)],
    );
    return job;
  }

  getSqliteDatabase().prepare(`
    INSERT INTO crawl_jobs (id, status, platform, query, created_at, updated_at, data_json)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      status = excluded.status,
      platform = excluded.platform,
      query = excluded.query,
      updated_at = excluded.updated_at,
      data_json = excluded.data_json
  `).run(job.id, job.status, job.input.platform, job.input.query, job.createdAt, job.updatedAt, toJson(job));
  return job;
}

export async function getCrawlJobFromDb(jobId: string) {
  return readJsonRowById<CrawlJob>("crawl_jobs", jobId);
}

export async function listCrawlJobsFromDb() {
  return readJsonRows<CrawlJob>("crawl_jobs", "created_at DESC");
}

export async function saveRuntimePostToDb(post: GeneratedPost) {
  await ensureDatabaseReady();
  if (getDatabaseBackend() === "postgres") {
    await getPostgresPool().query(
      `
        INSERT INTO runtime_posts (id, source_item_id, platform, status, updated_at, data_json)
        VALUES ($1, $2, $3, $4, $5, $6::jsonb)
        ON CONFLICT(id) DO UPDATE SET
          source_item_id = excluded.source_item_id,
          platform = excluded.platform,
          status = excluded.status,
          updated_at = excluded.updated_at,
          data_json = excluded.data_json
      `,
      [post.id, post.sourceItemId, post.platform, post.status, post.updatedAt, toJson(post)],
    );
    return post;
  }

  getSqliteDatabase().prepare(`
    INSERT INTO runtime_posts (id, source_item_id, platform, status, updated_at, data_json)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      source_item_id = excluded.source_item_id,
      platform = excluded.platform,
      status = excluded.status,
      updated_at = excluded.updated_at,
      data_json = excluded.data_json
  `).run(post.id, post.sourceItemId, post.platform, post.status, post.updatedAt, toJson(post));
  return post;
}

export async function getRuntimePostFromDb(postId: string) {
  return readJsonRowById<GeneratedPost>("runtime_posts", postId);
}

export async function listRuntimePostsFromDb() {
  return readJsonRows<GeneratedPost>("runtime_posts", "updated_at DESC");
}

export async function listCanvasWorkflowsFromDb() {
  await ensureDatabaseReady();
  if (getDatabaseBackend() === "postgres") {
    const result = await getPostgresPool().query<JsonRow>("SELECT data_json FROM canvas_workflows ORDER BY updated_at DESC");
    return result.rows.map((row) => fromJson<CanvasWorkflow>(row.data_json));
  }
  const rows = getSqliteDatabase().prepare("SELECT data_json FROM canvas_workflows ORDER BY updated_at DESC").all() as JsonRow[];
  return rows.map((row) => fromJson<CanvasWorkflow>(row.data_json));
}

export async function queryCanvasWorkflowSummariesFromDb(actor: WorkspaceAccessActor, query: CanvasWorkflowListQuery): Promise<CanvasWorkflowListResult> {
  await ensureDatabaseReady();
  const postgres = getDatabaseBackend() === "postgres";
  const { text, values } = canvasWorkflowListSql(actor, query, postgres);
  type SummaryRow = {
    id: string; name: string; is_template: boolean | number; updated_at: string | Date; is_favorite: boolean | number;
  };
  type Row = (SummaryRow | { id: null }) & { total: number | string };
  const rows = postgres
    ? (await getPostgresPool().query<Row>(text, values)).rows
    : getSqliteDatabase().prepare(text).all(...values) as Row[];
  return {
    total: Number(rows[0].total),
    workflows: rows.flatMap((row) => row.id === null ? [] : [{
      id: row.id,
      name: row.name,
      isTemplate: Boolean(row.is_template),
      updatedAt: row.updated_at instanceof Date ? row.updated_at.toISOString() : row.updated_at,
      isFavorite: Boolean(row.is_favorite),
    }]),
  };
}

export async function setCanvasWorkflowFavoriteInDb(actor: WorkspaceAccessActor, workflowId: string, favorite: boolean) {
  await ensureDatabaseReady();
  if (getDatabaseBackend() === "postgres") {
    const write = favorite
      ? `INSERT INTO canvas_workflow_favorites (account_id, workflow_id, created_at)
         SELECT $2, id, $4 FROM accessible ON CONFLICT (account_id, workflow_id) DO NOTHING`
      : `DELETE FROM canvas_workflow_favorites USING accessible
         WHERE account_id = $2 AND workflow_id = accessible.id`;
    const { rows } = await getPostgresPool().query<{ accessible: boolean }>(
      `WITH accessible AS (
         SELECT id FROM canvas_workflows WHERE id = $1 AND (owner_user_id = $2 OR $3::boolean) FOR SHARE
       ), changed AS (${write}) SELECT EXISTS (SELECT 1 FROM accessible) AS accessible`,
      [workflowId, actor.id, actor.role === "admin", ...(favorite ? [new Date().toISOString()] : [])],
    );
    return rows[0].accessible;
  }
  const db = getSqliteDatabase();
  db.exec("BEGIN IMMEDIATE");
  try {
    const accessible = Boolean(db.prepare("SELECT id FROM canvas_workflows WHERE id = ? AND (owner_user_id = ? OR ?)")
      .get(workflowId, actor.id, Number(actor.role === "admin")));
    if (accessible && favorite) {
      db.prepare(`INSERT INTO canvas_workflow_favorites (account_id, workflow_id, created_at) VALUES (?, ?, ?)
        ON CONFLICT (account_id, workflow_id) DO NOTHING`).run(actor.id, workflowId, new Date().toISOString());
    } else if (accessible) {
      db.prepare("DELETE FROM canvas_workflow_favorites WHERE account_id = ? AND workflow_id = ?").run(actor.id, workflowId);
    }
    db.exec("COMMIT");
    return accessible;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export async function getCanvasWorkflowFromDb(workflowId: string) {
  await ensureDatabaseReady();
  if (getDatabaseBackend() === "postgres") {
    const result = await getPostgresPool().query<JsonRow>("SELECT data_json FROM canvas_workflows WHERE id = $1", [workflowId]);
    return result.rows[0] ? fromJson<CanvasWorkflow>(result.rows[0].data_json) : undefined;
  }
  const row = getSqliteDatabase().prepare("SELECT data_json FROM canvas_workflows WHERE id = ?").get(workflowId) as JsonRow | undefined;
  return row ? fromJson<CanvasWorkflow>(row.data_json) : undefined;
}

export async function createCanvasWorkflowInDb(workflow: CanvasWorkflow) {
  await ensureDatabaseReady();
  if (getDatabaseBackend() === "postgres") {
    await getPostgresPool().query(
      `INSERT INTO canvas_workflows (id, owner_user_id, name, revision, is_template, created_at, updated_at, data_json)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb)`,
      [workflow.id, workflow.ownerUserId, workflow.name, workflow.revision, workflow.isTemplate, workflow.createdAt, workflow.updatedAt, toJson(workflow)],
    );
    return workflow;
  }
  getSqliteDatabase().prepare(`
    INSERT INTO canvas_workflows (id, owner_user_id, name, revision, is_template, created_at, updated_at, data_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(workflow.id, workflow.ownerUserId, workflow.name, workflow.revision, workflow.isTemplate ? 1 : 0, workflow.createdAt, workflow.updatedAt, toJson(workflow));
  return workflow;
}

export async function updateCanvasWorkflowInDb(workflow: CanvasWorkflow, expectedRevision: number) {
  await ensureDatabaseReady();
  if (getDatabaseBackend() === "postgres") {
    const result = await getPostgresPool().query(
      `UPDATE canvas_workflows
       SET name = $1, revision = $2, is_template = $3, updated_at = $4, data_json = $5::jsonb
       WHERE id = $6 AND owner_user_id = $7 AND revision = $8`,
      [workflow.name, workflow.revision, workflow.isTemplate, workflow.updatedAt, toJson(workflow), workflow.id, workflow.ownerUserId, expectedRevision],
    );
    return Number(result.rowCount || 0) === 1;
  }
  const result = getSqliteDatabase().prepare(`
    UPDATE canvas_workflows
    SET name = ?, revision = ?, is_template = ?, updated_at = ?, data_json = ?
    WHERE id = ? AND owner_user_id = ? AND revision = ?
  `).run(workflow.name, workflow.revision, workflow.isTemplate ? 1 : 0, workflow.updatedAt, toJson(workflow), workflow.id, workflow.ownerUserId, expectedRevision) as { changes?: number };
  return Number(result.changes || 0) === 1;
}

export async function deleteCanvasWorkflowFromDb(workflowId: string, ownerUserId: string) {
  await ensureDatabaseReady();
  if (getDatabaseBackend() === "postgres") {
    const client = await getPostgresPool().connect();
    try {
      await client.query("BEGIN");
      await client.query("DELETE FROM canvas_subtitle_revisions WHERE workflow_id = $1 AND owner_user_id = $2", [workflowId, ownerUserId]);
      const result = await client.query("DELETE FROM canvas_workflows WHERE id = $1 AND owner_user_id = $2", [workflowId, ownerUserId]);
      await client.query("COMMIT");
      return Number(result.rowCount || 0) === 1;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }
  const db = getSqliteDatabase();
  db.exec("BEGIN IMMEDIATE");
  try {
    db.prepare("DELETE FROM canvas_subtitle_revisions WHERE workflow_id = ? AND owner_user_id = ?").run(workflowId, ownerUserId);
    const result = db.prepare("DELETE FROM canvas_workflows WHERE id = ? AND owner_user_id = ?").run(workflowId, ownerUserId) as { changes?: number };
    db.exec("COMMIT");
    return Number(result.changes || 0) === 1;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export async function createCanvasDirectorySnapshotInDb(snapshot: CanvasDirectorySnapshot) {
  await ensureDatabaseReady();
  if (getDatabaseBackend() === "postgres") {
    await getPostgresPool().query(
      `INSERT INTO canvas_directory_snapshots (id, owner_user_id, root_path, scanned_at, data_json) VALUES ($1, $2, $3, $4, $5::jsonb)`,
      [snapshot.id, snapshot.ownerUserId, snapshot.rootPath, snapshot.scannedAt, toJson(snapshot)],
    );
  } else {
    getSqliteDatabase().prepare(`INSERT INTO canvas_directory_snapshots (id, owner_user_id, root_path, scanned_at, data_json) VALUES (?, ?, ?, ?, ?)`)
      .run(snapshot.id, snapshot.ownerUserId, snapshot.rootPath, snapshot.scannedAt, toJson(snapshot));
  }
  return snapshot;
}

export async function getCanvasDirectorySnapshotFromDb(snapshotId: string, ownerUserId: string) {
  await ensureDatabaseReady();
  if (getDatabaseBackend() === "postgres") {
    const result = await getPostgresPool().query<JsonRow>("SELECT data_json FROM canvas_directory_snapshots WHERE id = $1 AND owner_user_id = $2", [snapshotId, ownerUserId]);
    return result.rows[0] ? fromJson<CanvasDirectorySnapshot>(result.rows[0].data_json) : undefined;
  }
  const row = getSqliteDatabase().prepare("SELECT data_json FROM canvas_directory_snapshots WHERE id = ? AND owner_user_id = ?").get(snapshotId, ownerUserId) as JsonRow | undefined;
  return row ? fromJson<CanvasDirectorySnapshot>(row.data_json) : undefined;
}

export async function queryCanvasScheduleSummariesFromDb(actor: WorkspaceAccessActor, query: CanvasScheduleListQuery): Promise<CanvasScheduleListResult> {
  await ensureDatabaseReady();
  const postgres = getDatabaseBackend() === "postgres";
  const sql = canvasScheduleListSql(actor, query, postgres);
  type SummaryRow = {
    id: string; name: string; workflow_id: string; status: CanvasSchedule["status"]; updated_at: string | Date;
    schemaVersion: string | number | null; totalMainTasks: string | number | null; totalChildTasks: string | number | null;
    totalContentTasks: string | number | null; totalImageTasks: string | number | null;
    workflow_name: string | null; alias: string | null; note: string | null;
    favorite_created_at: string | null; favorite_updated_at: string | null;
  };
  let rows: SummaryRow[];
  let total: number;
  if (postgres) {
    const [count, list] = await Promise.all([
      getPostgresPool().query<{ total: string }>(sql.countSql, sql.countValues),
      getPostgresPool().query<SummaryRow>(sql.listSql, sql.values),
    ]);
    total = Number(count.rows[0].total);
    rows = list.rows;
  } else {
    total = Number((getSqliteDatabase().prepare(sql.countSql).get(...sql.countValues) as { total: number }).total);
    rows = getSqliteDatabase().prepare(sql.listSql).all(...sql.values) as SummaryRow[];
  }
  const schedules: CanvasScheduleSummary[] = rows.map((row) => ({
    id: row.id, name: row.name, workflowId: row.workflow_id, status: row.status,
    updatedAt: row.updated_at instanceof Date ? row.updated_at.toISOString() : row.updated_at,
    schemaVersion: Number(row.schemaVersion) === 2 ? 2 : 1,
    totalMainTasks: Number(row.totalMainTasks || 0), totalChildTasks: Number(row.totalChildTasks || 0),
    totalContentTasks: Number(row.totalContentTasks || 0), totalImageTasks: Number(row.totalImageTasks || 0),
    workflowName: row.workflow_name ?? undefined, workflowAvailable: row.workflow_name !== null,
    favorite: row.alias === null ? null : {
      alias: row.alias, note: row.note!, createdAt: row.favorite_created_at!, updatedAt: row.favorite_updated_at!,
    },
  }));
  return { schedules, total, limit: query.limit, offset: query.offset };
}

export async function putCanvasScheduleFavoriteInDb(actorId: string, scheduleId: string, alias: string, note: string): Promise<CanvasScheduleFavorite> {
  await ensureDatabaseReady();
  const now = new Date().toISOString();
  const postgres = getDatabaseBackend() === "postgres";
  const marks = Array.from({ length: 6 }, (_, i) => postgres ? `$${i + 1}` : "?").join(",");
  const sql = `INSERT INTO canvas_schedule_favorites (owner_user_id, schedule_id, alias, note, created_at, updated_at)
    VALUES (${marks}) ON CONFLICT (owner_user_id, schedule_id) DO UPDATE SET
    alias=excluded.alias, note=excluded.note, updated_at=excluded.updated_at
    RETURNING alias, note, created_at, updated_at`;
  const values = [actorId, scheduleId, alias, note, now, now];
  type Row = { alias: string; note: string; created_at: string; updated_at: string };
  const row = postgres ? (await getPostgresPool().query<Row>(sql, values)).rows[0]
    : getSqliteDatabase().prepare(sql).get(...values) as Row;
  return { alias: row.alias, note: row.note, createdAt: row.created_at, updatedAt: row.updated_at };
}

export async function deleteCanvasScheduleFavoriteFromDb(actorId: string, scheduleId: string) {
  await ensureDatabaseReady();
  if (getDatabaseBackend() === "postgres") {
    await getPostgresPool().query("DELETE FROM canvas_schedule_favorites WHERE owner_user_id=$1 AND schedule_id=$2", [actorId, scheduleId]);
  } else {
    getSqliteDatabase().prepare("DELETE FROM canvas_schedule_favorites WHERE owner_user_id=? AND schedule_id=?").run(actorId, scheduleId);
  }
}

export async function listCanvasSchedulesFromDb(limit = 100) {
  await ensureDatabaseReady();
  if (getDatabaseBackend() === "postgres") {
    const result = await getPostgresPool().query<JsonRow>("SELECT data_json FROM canvas_schedules ORDER BY updated_at DESC LIMIT $1", [limit]);
    return result.rows.map((row) => fromJson<CanvasSchedule>(row.data_json));
  }
  const rows = getSqliteDatabase().prepare("SELECT data_json FROM canvas_schedules ORDER BY updated_at DESC LIMIT ?").all(limit) as JsonRow[];
  return rows.map((row) => fromJson<CanvasSchedule>(row.data_json));
}

export async function getCanvasScheduleFromDb(scheduleId: string) {
  await ensureDatabaseReady();
  if (getDatabaseBackend() === "postgres") {
    const result = await getPostgresPool().query<JsonRow>("SELECT data_json FROM canvas_schedules WHERE id = $1", [scheduleId]);
    return result.rows[0] ? fromJson<CanvasSchedule>(result.rows[0].data_json) : undefined;
  }
  const row = getSqliteDatabase().prepare("SELECT data_json FROM canvas_schedules WHERE id = ?").get(scheduleId) as JsonRow | undefined;
  return row ? fromJson<CanvasSchedule>(row.data_json) : undefined;
}

export async function createCanvasScheduleInDb(schedule: CanvasSchedule) {
  await ensureDatabaseReady();
  if (getDatabaseBackend() === "postgres") {
    await getPostgresPool().query(
      `INSERT INTO canvas_schedules (id, owner_user_id, workflow_id, status, revision, created_at, updated_at, data_json)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb)`,
      [schedule.id, schedule.ownerUserId, schedule.workflowId, schedule.status, schedule.revision, schedule.createdAt, schedule.updatedAt, toJson(schedule)],
    );
    return schedule;
  }
  getSqliteDatabase().prepare(`
    INSERT INTO canvas_schedules (id, owner_user_id, workflow_id, status, revision, created_at, updated_at, data_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(schedule.id, schedule.ownerUserId, schedule.workflowId, schedule.status, schedule.revision, schedule.createdAt, schedule.updatedAt, toJson(schedule));
  return schedule;
}

export async function updateCanvasScheduleInDb(schedule: CanvasSchedule, expectedRevision: number, options: { resetCancellation?: boolean } = {}) {
  await ensureDatabaseReady();
  if (options.resetCancellation && !["queued", "running", "paused"].includes(schedule.status)) throw new Error("Schedule cancellation may only be reset for an explicit retry.");
  if (getDatabaseBackend() === "postgres") {
    const result = await getPostgresPool().query(
      `UPDATE canvas_schedules SET owner_user_id = $1, status = $2, revision = $3, updated_at = $4, data_json = $5::jsonb
       WHERE id = $6 AND revision = $7 AND (status <> 'cancelled' OR $2 = 'cancelled' OR $8)`,
      [schedule.ownerUserId, schedule.status, schedule.revision, schedule.updatedAt, toJson(schedule), schedule.id, expectedRevision, Boolean(options.resetCancellation)],
    );
    return Number(result.rowCount || 0) === 1;
  }
  const result = getSqliteDatabase().prepare(`
    UPDATE canvas_schedules SET owner_user_id = ?, status = ?, revision = ?, updated_at = ?, data_json = ?
    WHERE id = ? AND revision = ? AND (status <> 'cancelled' OR ? = 'cancelled' OR ? = 1)
  `).run(schedule.ownerUserId, schedule.status, schedule.revision, schedule.updatedAt, toJson(schedule), schedule.id, expectedRevision, schedule.status, Number(Boolean(options.resetCancellation))) as { changes?: number };
  return Number(result.changes || 0) === 1;
}

export async function launchCanvasScheduleInDb(schedule: CanvasSchedule, expectedRevision: number, runs: CanvasRun[]) {
  await ensureDatabaseReady();
  if (getDatabaseBackend() === "postgres") {
    const client = await getPostgresPool().connect();
    try {
      await client.query("BEGIN");
      const updated = await client.query(
        `UPDATE canvas_schedules SET owner_user_id = $1, status = $2, revision = $3, updated_at = $4, data_json = $5::jsonb
         WHERE id = $6 AND revision = $7 AND status <> 'cancelled'`,
        [schedule.ownerUserId, schedule.status, schedule.revision, schedule.updatedAt, toJson(schedule), schedule.id, expectedRevision],
      );
      if (Number(updated.rowCount || 0) !== 1) throw new Error("Canvas schedule revision conflict");
      for (const run of runs) {
        const item = canvasRunQueueItem(run);
        await client.query(
          `INSERT INTO canvas_runs (id, workflow_id, owner_user_id, status, created_at, updated_at, data_json)
           VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb)`,
          [run.id, run.workflowId, run.ownerUserId, run.status, run.createdAt, run.updatedAt, toJson(run)],
        );
        await client.query(
          `INSERT INTO canvas_run_queue (id, run_id, status, priority, attempts, max_attempts, run_after, created_at, updated_at, data_json)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
          [item.id, item.runId, item.status, item.priority, item.attempts, item.maxAttempts, item.runAfter, item.createdAt, item.updatedAt, toJson(item)],
        );
      }
      await client.query("COMMIT");
      return schedule;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }
  const db = getSqliteDatabase();
  runSqliteTransaction(db, () => {
    const updated = db.prepare(`
      UPDATE canvas_schedules SET owner_user_id = ?, status = ?, revision = ?, updated_at = ?, data_json = ?
      WHERE id = ? AND revision = ? AND status <> 'cancelled'
    `).run(schedule.ownerUserId, schedule.status, schedule.revision, schedule.updatedAt, toJson(schedule), schedule.id, expectedRevision) as { changes?: number };
    if (Number(updated.changes || 0) !== 1) throw new Error("Canvas schedule revision conflict");
    const insertRun = db.prepare(`
      INSERT INTO canvas_runs (id, workflow_id, owner_user_id, status, created_at, updated_at, data_json)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    const insertQueue = db.prepare(`
      INSERT INTO canvas_run_queue (id, run_id, status, priority, attempts, max_attempts, run_after, created_at, updated_at, data_json)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const run of runs) {
      const item = canvasRunQueueItem(run);
      insertRun.run(run.id, run.workflowId, run.ownerUserId, run.status, run.createdAt, run.updatedAt, toJson(run));
      insertQueue.run(item.id, item.runId, item.status, item.priority, item.attempts, item.maxAttempts, item.runAfter, item.createdAt, item.updatedAt, toJson(item));
    }
  });
  return schedule;
}

export async function fanOutCanvasScheduleV2ChildrenInDb(schedule: CanvasSchedule, expectedRevision: number, runs: CanvasRun[]) {
  await ensureDatabaseReady();
  if (getDatabaseBackend() === "postgres") {
    const client = await getPostgresPool().connect();
    try {
      await client.query("BEGIN");
      const updated = await client.query(
        `UPDATE canvas_schedules SET owner_user_id = $1, status = $2, revision = $3, updated_at = $4, data_json = $5::jsonb
         WHERE id = $6 AND revision = $7 AND status <> 'cancelled'`,
        [schedule.ownerUserId, schedule.status, schedule.revision, schedule.updatedAt, toJson(schedule), schedule.id, expectedRevision],
      );
      if (Number(updated.rowCount || 0) !== 1) throw new Error("Canvas schedule revision conflict");
      for (const run of runs) {
        const item = canvasRunQueueItem(run);
        await client.query(
          `INSERT INTO canvas_runs (id, workflow_id, owner_user_id, status, created_at, updated_at, data_json)
           VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb)
           ON CONFLICT(id) DO NOTHING`,
          [run.id, run.workflowId, run.ownerUserId, run.status, run.createdAt, run.updatedAt, toJson(run)],
        );
        await client.query(
          `INSERT INTO canvas_run_queue (id, run_id, status, priority, attempts, max_attempts, run_after, created_at, updated_at, data_json)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb)
           ON CONFLICT(run_id) DO NOTHING`,
          [item.id, item.runId, item.status, item.priority, item.attempts, item.maxAttempts, item.runAfter, item.createdAt, item.updatedAt, toJson(item)],
        );
      }
      await client.query("COMMIT");
      return schedule;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }
  const db = getSqliteDatabase();
  runSqliteTransaction(db, () => {
    const updated = db.prepare(`
      UPDATE canvas_schedules SET owner_user_id = ?, status = ?, revision = ?, updated_at = ?, data_json = ?
      WHERE id = ? AND revision = ? AND status <> 'cancelled'
    `).run(schedule.ownerUserId, schedule.status, schedule.revision, schedule.updatedAt, toJson(schedule), schedule.id, expectedRevision) as { changes?: number };
    if (Number(updated.changes || 0) !== 1) throw new Error("Canvas schedule revision conflict");
    const insertRun = db.prepare(`
      INSERT OR IGNORE INTO canvas_runs (id, workflow_id, owner_user_id, status, created_at, updated_at, data_json)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    const insertQueue = db.prepare(`
      INSERT OR IGNORE INTO canvas_run_queue (id, run_id, status, priority, attempts, max_attempts, run_after, created_at, updated_at, data_json)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const run of runs) {
      const item = canvasRunQueueItem(run);
      insertRun.run(run.id, run.workflowId, run.ownerUserId, run.status, run.createdAt, run.updatedAt, toJson(run));
      insertQueue.run(item.id, item.runId, item.status, item.priority, item.attempts, item.maxAttempts, item.runAfter, item.createdAt, item.updatedAt, toJson(item));
    }
  });
  return schedule;
}

export async function deferCanvasRunQueueItems(runIds: string[], deferred: boolean) {
  await ensureDatabaseReady();
  const ids = Array.from(new Set(runIds.filter(Boolean)));
  if (!ids.length) return 0;
  const runAfter = deferred ? "9999-12-31T23:59:59.999Z" : new Date().toISOString();
  if (getDatabaseBackend() === "postgres") {
    const result = await getPostgresPool().query(
      `UPDATE canvas_run_queue SET run_after = $1, updated_at = $2
       WHERE run_id = ANY($3::text[]) AND status = 'queued'`,
      [runAfter, new Date().toISOString(), ids],
    );
    return Number(result.rowCount || 0);
  }
  const placeholders = ids.map(() => "?").join(",");
  const result = getSqliteDatabase().prepare(
    `UPDATE canvas_run_queue SET run_after = ?, updated_at = ? WHERE run_id IN (${placeholders}) AND status = 'queued'`,
  ).run(runAfter, new Date().toISOString(), ...ids) as { changes?: number };
  return Number(result.changes || 0);
}

export async function deleteCanvasScheduleFromDb(scheduleId: string, ownerUserId: string) {
  await ensureDatabaseReady();
  if (getDatabaseBackend() === "postgres") {
    const result = await getPostgresPool().query("DELETE FROM canvas_schedules WHERE id = $1 AND owner_user_id = $2", [scheduleId, ownerUserId]);
    return Number(result.rowCount || 0) === 1;
  }
  const result = getSqliteDatabase().prepare("DELETE FROM canvas_schedules WHERE id = ? AND owner_user_id = ?").run(scheduleId, ownerUserId) as { changes?: number };
  return Number(result.changes || 0) === 1;
}

export async function listCanvasRunsFromDb(limit = 40) {
  await ensureDatabaseReady();
  if (getDatabaseBackend() === "postgres") {
    const result = await getPostgresPool().query<JsonRow>("SELECT data_json FROM canvas_runs WHERE data_json->>'iterationContext' IS NULL ORDER BY created_at DESC LIMIT $1", [limit]);
    return result.rows.map((row) => fromJson<CanvasRun>(row.data_json));
  }
  const rows = getSqliteDatabase().prepare("SELECT data_json FROM canvas_runs WHERE json_extract(data_json, '$.iterationContext') IS NULL ORDER BY created_at DESC LIMIT ?").all(limit) as JsonRow[];
  return rows.map((row) => fromJson<CanvasRun>(row.data_json));
}

export async function listCanvasRunsForWorkflowFromDb(workflowId: string, limit = 40) {
  await ensureDatabaseReady();
  if (getDatabaseBackend() === "postgres") {
    const result = await getPostgresPool().query<JsonRow>(
      "SELECT data_json FROM canvas_runs WHERE workflow_id = $1 AND data_json->>'iterationContext' IS NULL ORDER BY created_at DESC LIMIT $2",
      [workflowId, limit],
    );
    return result.rows.map((row) => fromJson<CanvasRun>(row.data_json));
  }
  const rows = getSqliteDatabase().prepare(
    "SELECT data_json FROM canvas_runs WHERE workflow_id = ? AND json_extract(data_json, '$.iterationContext') IS NULL ORDER BY created_at DESC LIMIT ?",
  ).all(workflowId, limit) as JsonRow[];
  return rows.map((row) => fromJson<CanvasRun>(row.data_json));
}

async function readCanvasHistorySelection(input: Parameters<typeof canvasHistoryQuery>[1]) {
  await ensureDatabaseReady();
  const postgres = getDatabaseBackend() === "postgres";
  const { sql, values } = canvasHistoryQuery(postgres, input);
  type HistoryRow = { node_run_json: unknown; run_json: unknown };
  const rows = postgres
    ? (await getPostgresPool().query<HistoryRow>(sql, values)).rows
    : getSqliteDatabase().prepare(sql).all(...values) as HistoryRow[];
  return rows.map((row) => ({
    run: fromJson<CanvasRun>(row.run_json),
    nodeRun: fromJson<CanvasNodeRun>(row.node_run_json),
  }));
}

export async function listCanvasNodeRunsForWorkflowFromDb(workflowId: string, account: WorkspaceAccessActor) {
  return readCanvasHistorySelection({ workflowId, account, selection: "attempt" });
}

export async function listCanvasSuccessfulNodeRunsForWorkflowFromDb(workflowId: string, account: WorkspaceAccessActor) {
  return readCanvasHistorySelection({ workflowId, account, selection: "success" });
}

export async function* iterateCanvasSuccessfulNodeRunsForNodeFromDb(workflowId: string, nodeId: string, account: WorkspaceAccessActor) {
  let cursor: CanvasHistoryCursor | undefined;
  while (true) {
    const page = await readCanvasHistorySelection({ workflowId, nodeId, account, selection: "reuse", cursor });
    for (const candidate of page) yield candidate;
    if (page.length < canvasHistoryPageSize) return;
    const last = page[page.length - 1];
    cursor = { createdAt: last.run.createdAt, attempt: last.nodeRun.attempt, id: last.nodeRun.id };
  }
}

export async function getCanvasRunFromDb(runId: string) {
  await ensureDatabaseReady();
  if (getDatabaseBackend() === "postgres") {
    const result = await getPostgresPool().query<JsonRow>("SELECT data_json FROM canvas_runs WHERE id = $1", [runId]);
    return result.rows[0] ? fromJson<CanvasRun>(result.rows[0].data_json) : undefined;
  }
  const row = getSqliteDatabase().prepare("SELECT data_json FROM canvas_runs WHERE id = ?").get(runId) as JsonRow | undefined;
  return row ? fromJson<CanvasRun>(row.data_json) : undefined;
}

export async function cancelCanvasRunInDb(runId: string): Promise<CanvasRun | undefined> {
  await ensureDatabaseReady();
  const now = new Date().toISOString();
  if (getDatabaseBackend() === "postgres") {
    const client = await getPostgresPool().connect();
    try {
      await client.query("BEGIN");
      const selected = await client.query<JsonRow>("SELECT data_json FROM canvas_runs WHERE id = $1 FOR UPDATE", [runId]);
      const current = selected.rows[0] ? fromJson<CanvasRun>(selected.rows[0].data_json) : undefined;
      if (!current || ["completed", "partial", "failed"].includes(current.status)) {
        await client.query("COMMIT");
        return current;
      }
      const cancelled: CanvasRun = { ...current, status: "cancelled", cancelRequestedAt: current.cancelRequestedAt || now, completedAt: current.completedAt || now, updatedAt: now };
      await client.query("UPDATE canvas_runs SET status = 'cancelled', updated_at = $1, data_json = $2::jsonb WHERE id = $3", [now, toJson(cancelled), runId]);
      await client.query(
        `UPDATE canvas_node_runs SET status = 'cancelled', updated_at = $1::timestamptz,
          data_json = data_json || jsonb_build_object('status', 'cancelled', 'updatedAt', $1::text, 'completedAt', $1::text)
         WHERE run_id = $2 AND status IN ('queued', 'running')`, [now, runId],
      );
      await client.query(
        `UPDATE canvas_run_queue SET status = 'cancelled', locked_by = NULL, locked_until = NULL,
          completed_at = $1::timestamptz, updated_at = $1::timestamptz,
          data_json = (data_json - 'lockedBy' - 'lockedUntil') || jsonb_build_object('status', 'cancelled', 'updatedAt', $1::text, 'completedAt', $1::text)
         WHERE run_id = $2 AND status IN ('queued', 'running', 'waiting')`, [now, runId],
      );
      await client.query("COMMIT");
      return cancelled;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }
  const db = getSqliteDatabase();
  let cancelled: CanvasRun | undefined;
  runSqliteTransaction(db, () => {
    const selected = db.prepare("SELECT data_json FROM canvas_runs WHERE id = ?").get(runId) as JsonRow | undefined;
    const current = selected ? fromJson<CanvasRun>(selected.data_json) : undefined;
    if (!current || ["completed", "partial", "failed"].includes(current.status)) { cancelled = current; return; }
    cancelled = { ...current, status: "cancelled", cancelRequestedAt: current.cancelRequestedAt || now, completedAt: current.completedAt || now, updatedAt: now };
    db.prepare("UPDATE canvas_runs SET status = 'cancelled', updated_at = ?, data_json = ? WHERE id = ?").run(now, toJson(cancelled), runId);
    db.prepare(`UPDATE canvas_node_runs SET status = 'cancelled', updated_at = ?,
      data_json = json_set(data_json, '$.status', 'cancelled', '$.updatedAt', ?, '$.completedAt', ?)
      WHERE run_id = ? AND status IN ('queued', 'running')`).run(now, now, now, runId);
    db.prepare(`UPDATE canvas_run_queue SET status = 'cancelled', locked_by = NULL, locked_until = NULL,
      completed_at = ?, updated_at = ?,
      data_json = json_set(json_remove(data_json, '$.lockedBy', '$.lockedUntil'), '$.status', 'cancelled', '$.updatedAt', ?, '$.completedAt', ?)
      WHERE run_id = ? AND status IN ('queued', 'running', 'waiting')`).run(now, now, now, now, runId);
  });
  return cancelled;
}

export async function saveCanvasRunToDb(run: CanvasRun, options: { resetCancellation?: boolean; requireActiveSchedule?: boolean } = {}) {
  await ensureDatabaseReady();
  if (options.resetCancellation && (run.status !== "queued" || run.cancelRequestedAt)) throw new Error("Cancellation may only be reset for an explicit queued retry.");
  const scheduleId = options.requireActiveSchedule ? run.batchContext?.scheduleId : undefined;
  if (getDatabaseBackend() === "postgres") {
    const result = await getPostgresPool().query<JsonRow>(
      `${scheduleId ? "WITH schedule_fence AS MATERIALIZED (SELECT status FROM canvas_schedules WHERE id = $9 FOR SHARE)" : ""}
       INSERT INTO canvas_runs (id, workflow_id, owner_user_id, status, created_at, updated_at, data_json)
       ${scheduleId ? `SELECT $1, $2, $3,
         CASE WHEN EXISTS (SELECT 1 FROM schedule_fence WHERE status = 'cancelled') THEN 'cancelled' ELSE $4 END, $5::timestamptz, $6::timestamptz,
         CASE WHEN EXISTS (SELECT 1 FROM schedule_fence WHERE status = 'cancelled')
           THEN $7::jsonb || jsonb_build_object('status', 'cancelled', 'cancelRequestedAt', $6::text, 'completedAt', $6::text) ELSE $7::jsonb END`
        : "VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)"}
       ON CONFLICT(id) DO UPDATE SET
         status = CASE WHEN NOT $8 AND (canvas_runs.status = 'cancelled' OR
           (COALESCE(canvas_runs.data_json->>'cancelRequestedAt', '') <> '' AND excluded.status IN ('completed', 'failed', 'partial')))
           THEN 'cancelled' ELSE excluded.status END,
         updated_at = excluded.updated_at,
         data_json = CASE WHEN NOT $8 AND canvas_runs.status = 'cancelled'
           THEN canvas_runs.data_json || jsonb_build_object('status', 'cancelled', 'cancelRequestedAt', COALESCE(canvas_runs.data_json->>'cancelRequestedAt', canvas_runs.updated_at::text))
           WHEN NOT $8 AND COALESCE(canvas_runs.data_json->>'cancelRequestedAt', '') <> ''
           THEN excluded.data_json || jsonb_build_object(
             'cancelRequestedAt', COALESCE(canvas_runs.data_json->>'cancelRequestedAt', canvas_runs.updated_at::text),
             'status', CASE WHEN canvas_runs.status = 'cancelled' OR excluded.status IN ('completed', 'failed', 'partial') THEN 'cancelled' ELSE excluded.status END)
           ELSE excluded.data_json END
       RETURNING data_json`,
      [run.id, run.workflowId, run.ownerUserId, run.status, run.createdAt, run.updatedAt, toJson(run), Boolean(options.resetCancellation), ...(scheduleId ? [scheduleId] : [])],
    );
    return fromJson<CanvasRun>(result.rows[0].data_json);
  }
  const row = getSqliteDatabase().prepare(`
    INSERT INTO canvas_runs (id, workflow_id, owner_user_id, status, created_at, updated_at, data_json)
    ${scheduleId ? `SELECT ?, ?, ?,
      CASE WHEN EXISTS (SELECT 1 FROM canvas_schedules WHERE id = ? AND status = 'cancelled') THEN 'cancelled' ELSE ? END, ?, ?,
      CASE WHEN EXISTS (SELECT 1 FROM canvas_schedules WHERE id = ? AND status = 'cancelled')
        THEN json_set(?, '$.status', 'cancelled', '$.cancelRequestedAt', ?, '$.completedAt', ?) ELSE ? END WHERE true`
      : "VALUES (?, ?, ?, ?, ?, ?, ?)"}
    ON CONFLICT(id) DO UPDATE SET
      status = CASE WHEN ? = 0 AND (canvas_runs.status = 'cancelled' OR
        (COALESCE(json_extract(canvas_runs.data_json, '$.cancelRequestedAt'), '') <> '' AND excluded.status IN ('completed', 'failed', 'partial')))
        THEN 'cancelled' ELSE excluded.status END,
      updated_at = excluded.updated_at,
      data_json = CASE WHEN ? = 0 AND canvas_runs.status = 'cancelled'
        THEN json_set(canvas_runs.data_json, '$.status', 'cancelled', '$.cancelRequestedAt', COALESCE(json_extract(canvas_runs.data_json, '$.cancelRequestedAt'), canvas_runs.updated_at))
        WHEN ? = 0 AND COALESCE(json_extract(canvas_runs.data_json, '$.cancelRequestedAt'), '') <> ''
        THEN json_set(excluded.data_json,
          '$.cancelRequestedAt', COALESCE(json_extract(canvas_runs.data_json, '$.cancelRequestedAt'), canvas_runs.updated_at),
          '$.status', CASE WHEN canvas_runs.status = 'cancelled' OR excluded.status IN ('completed', 'failed', 'partial') THEN 'cancelled' ELSE excluded.status END)
        ELSE excluded.data_json END
    RETURNING data_json
  `).get(...(scheduleId
    ? [run.id, run.workflowId, run.ownerUserId, scheduleId, run.status, run.createdAt, run.updatedAt, scheduleId, toJson(run), run.updatedAt, run.updatedAt, toJson(run)]
    : [run.id, run.workflowId, run.ownerUserId, run.status, run.createdAt, run.updatedAt, toJson(run)]),
  Number(Boolean(options.resetCancellation)), Number(Boolean(options.resetCancellation)), Number(Boolean(options.resetCancellation))) as JsonRow;
  return fromJson<CanvasRun>(row.data_json);
}

export async function listCanvasNodeRunsFromDb(runId: string) {
  await ensureDatabaseReady();
  if (getDatabaseBackend() === "postgres") {
    const result = await getPostgresPool().query<JsonRow>("SELECT data_json FROM canvas_node_runs WHERE run_id = $1 ORDER BY node_id ASC, attempt ASC", [runId]);
    return result.rows.map((row) => fromJson<CanvasNodeRun>(row.data_json));
  }
  const rows = getSqliteDatabase().prepare("SELECT data_json FROM canvas_node_runs WHERE run_id = ? ORDER BY node_id ASC, attempt ASC").all(runId) as JsonRow[];
  return rows.map((row) => fromJson<CanvasNodeRun>(row.data_json));
}

export async function getCanvasNodeRunFromDb(nodeRunId: string) {
  await ensureDatabaseReady();
  if (getDatabaseBackend() === "postgres") {
    const result = await getPostgresPool().query<JsonRow>("SELECT data_json FROM canvas_node_runs WHERE id = $1", [nodeRunId]);
    return result.rows[0] ? fromJson<CanvasNodeRun>(result.rows[0].data_json) : undefined;
  }
  const row = getSqliteDatabase().prepare("SELECT data_json FROM canvas_node_runs WHERE id = ?").get(nodeRunId) as JsonRow | undefined;
  return row ? fromJson<CanvasNodeRun>(row.data_json) : undefined;
}

export async function saveCanvasNodeRunToDb(nodeRun: CanvasNodeRun) {
  await ensureDatabaseReady();
  if (getDatabaseBackend() === "postgres") {
    const result = await getPostgresPool().query<JsonRow>(
      `WITH owner AS MATERIALIZED (
         SELECT status, data_json FROM canvas_runs WHERE id = $2 FOR UPDATE
       ), payload AS (
         SELECT status = 'cancelled' OR COALESCE(data_json->>'cancelRequestedAt', '') <> '' AS cancelled,
           COALESCE(data_json->>'completedAt', data_json->>'cancelRequestedAt', $8::text) AS cancelled_at FROM owner
       )
       INSERT INTO canvas_node_runs (id, run_id, node_id, node_type, attempt, status, created_at, updated_at, data_json)
       SELECT $1, $2, $3, $4, $5, CASE WHEN cancelled THEN 'cancelled' ELSE $6 END, $7::timestamptz, $8::timestamptz,
         CASE WHEN cancelled THEN $9::jsonb || jsonb_build_object('status', 'cancelled', 'completedAt', cancelled_at) ELSE $9::jsonb END
       FROM payload
       ON CONFLICT(id) DO UPDATE SET status = excluded.status, updated_at = excluded.updated_at, data_json = excluded.data_json
       WHERE canvas_node_runs.status <> 'cancelled'
         AND NOT (excluded.status = 'cancelled' AND canvas_node_runs.status NOT IN ('queued', 'running')) RETURNING data_json`,
      [nodeRun.id, nodeRun.runId, nodeRun.nodeId, nodeRun.nodeType, nodeRun.attempt, nodeRun.status, nodeRun.createdAt, nodeRun.updatedAt, toJson(nodeRun)],
    );
    if (result.rows[0]) return fromJson<CanvasNodeRun>(result.rows[0].data_json);
    const existing = await getCanvasNodeRunFromDb(nodeRun.id);
    if (!existing) throw new Error("Canvas node run owner not found");
    return existing;
  }
  const row = getSqliteDatabase().prepare(`
    INSERT INTO canvas_node_runs (id, run_id, node_id, node_type, attempt, status, created_at, updated_at, data_json)
    SELECT ?, ?, ?, ?, ?,
      CASE WHEN status = 'cancelled' OR COALESCE(json_extract(data_json, '$.cancelRequestedAt'), '') <> '' THEN 'cancelled' ELSE ? END, ?, ?,
      CASE WHEN status = 'cancelled' OR COALESCE(json_extract(data_json, '$.cancelRequestedAt'), '') <> ''
        THEN json_set(?, '$.status', 'cancelled', '$.completedAt', COALESCE(json_extract(data_json, '$.completedAt'), json_extract(data_json, '$.cancelRequestedAt'), ?)) ELSE ? END
    FROM canvas_runs WHERE id = ?
    ON CONFLICT(id) DO UPDATE SET status = excluded.status, updated_at = excluded.updated_at, data_json = excluded.data_json
    WHERE canvas_node_runs.status <> 'cancelled'
      AND NOT (excluded.status = 'cancelled' AND canvas_node_runs.status NOT IN ('queued', 'running')) RETURNING data_json
  `).get(nodeRun.id, nodeRun.runId, nodeRun.nodeId, nodeRun.nodeType, nodeRun.attempt, nodeRun.status, nodeRun.createdAt, nodeRun.updatedAt, toJson(nodeRun), nodeRun.updatedAt, toJson(nodeRun), nodeRun.runId) as JsonRow | undefined;
  if (row) return fromJson<CanvasNodeRun>(row.data_json);
  const existing = await getCanvasNodeRunFromDb(nodeRun.id);
  if (!existing) throw new Error("Canvas node run owner not found");
  return existing;
}

// External work can acknowledge a submission after cancellation. Keep only its
// receipts on the original cancelled attempt; never reopen it or deliver output.
export async function saveCancelledCanvasNodeReceiptInDb(nodeRun: CanvasNodeRun) {
  const outputs = Object.fromEntries(Object.entries(nodeRun.outputs).filter(([, artifact]) =>
    nodeRun.nodeType === "publish.feishu" && artifact.kind === "publishJobRef"));
  const internalMetadata = {
    ...(nodeRun.internalMetadata?.imageEach ? { imageEach: nodeRun.internalMetadata.imageEach } : {}),
    ...(nodeRun.internalMetadata?.saveImages ? { saveImages: nodeRun.internalMetadata.saveImages } : {}),
  };
  const receipt = {
    ...(nodeRun.providerTaskId ? { providerTaskId: nodeRun.providerTaskId,
      ...(nodeRun.providerTaskRoute ? { providerTaskRoute: nodeRun.providerTaskRoute } : {}),
      ...(nodeRun.providerStatus ? { providerStatus: nodeRun.providerStatus } : {}) } : {}),
    ...(Object.keys(internalMetadata).length ? { internalMetadata } : {}),
  };
  if (!Object.keys(receipt).length && !Object.keys(outputs).length) return;
  await ensureDatabaseReady();
  if (getDatabaseBackend() === "postgres") {
    await getPostgresPool().query(
      `UPDATE canvas_node_runs SET data_json = data_json || $1::jsonb ||
        CASE WHEN $2::jsonb <> '{}'::jsonb THEN jsonb_build_object('outputs', $2::jsonb || COALESCE(data_json->'outputs', '{}'::jsonb)) ELSE '{}'::jsonb END
       WHERE id = $3 AND run_id = $4 AND status = 'cancelled'`,
      [toJson(receipt), toJson(outputs), nodeRun.id, nodeRun.runId],
    );
    return;
  }
  getSqliteDatabase().prepare(`UPDATE canvas_node_runs SET data_json =
    CASE WHEN ? <> '{}' THEN json_set(json_patch(data_json, ?), '$.outputs', json_patch(?, COALESCE(json_extract(data_json, '$.outputs'), '{}')))
      ELSE json_patch(data_json, ?) END
    WHERE id = ? AND run_id = ? AND status = 'cancelled'
  `).run(toJson(outputs), toJson(receipt), toJson(outputs), toJson(receipt), nodeRun.id, nodeRun.runId);
}

export async function enqueueCanvasRunQueueItem(run: CanvasRun, options: { requireActiveRun?: boolean } = {}) {
  const item = canvasRunQueueItem(run);
  await ensureDatabaseReady();
  if (getDatabaseBackend() === "postgres") {
    await getPostgresPool().query(
      `INSERT INTO canvas_run_queue (id, run_id, status, priority, attempts, max_attempts, run_after, created_at, updated_at, data_json)
       ${options.requireActiveRun ? `SELECT $1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb
         FROM canvas_runs WHERE id = $2 AND status IN ('queued', 'running') AND COALESCE(data_json->>'cancelRequestedAt', '') = '' FOR SHARE`
        : "VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb)"}
       ON CONFLICT(run_id) DO NOTHING`,
      [item.id, item.runId, item.status, item.priority, item.attempts, item.maxAttempts, item.runAfter, item.createdAt, item.updatedAt, toJson(item)],
    );
    return item;
  }
  getSqliteDatabase().prepare(`
    INSERT OR IGNORE INTO canvas_run_queue (id, run_id, status, priority, attempts, max_attempts, run_after, created_at, updated_at, data_json)
    ${options.requireActiveRun ? `SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ? FROM canvas_runs
      WHERE id = ? AND status IN ('queued', 'running') AND COALESCE(json_extract(data_json, '$.cancelRequestedAt'), '') = ''`
      : "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"}
  `).run(item.id, item.runId, item.status, item.priority, item.attempts, item.maxAttempts, item.runAfter, item.createdAt, item.updatedAt, toJson(item), ...(options.requireActiveRun ? [run.id] : []));
  return item;
}

function canvasRunQueueItem(run: CanvasRun): CanvasRunQueueItem {
  return {
    id: `canvas-queue-${run.id}`,
    runId: run.id,
    status: "queued",
    priority: 0,
    attempts: 0,
    maxAttempts: 1,
    runAfter: run.createdAt,
    createdAt: run.createdAt,
    updatedAt: run.createdAt,
  };
}

export async function saveCanvasRunImageRequestInDb(runId: string, state: NonNullable<CanvasRun["imageRequest"]>) {
  await ensureDatabaseReady();
  if (getDatabaseBackend() === "postgres") {
    await getPostgresPool().query(`UPDATE canvas_runs SET data_json = jsonb_set(data_json, '{imageRequest}', $2::jsonb)
      WHERE id = $1 AND status = 'running'`, [runId, toJson(state)]);
    return;
  }
  getSqliteDatabase().prepare(`UPDATE canvas_runs SET data_json = json_set(data_json, '$.imageRequest', json(?))
    WHERE id = ? AND status = 'running'`).run(toJson(state), runId);
}

export async function enqueueCanvasImageRepairInDb(run: CanvasRun, previousUpdatedAt: string) {
  await ensureDatabaseReady();
  const scheduleId = run.batchContext?.scheduleId;
  if (!scheduleId || run.status !== "queued") throw new Error("Invalid Canvas image repair run.");
  const queueUpdate = `status = 'queued', attempts = 0, locked_by = NULL, locked_until = NULL,
    completed_at = NULL, error = NULL`;
  if (getDatabaseBackend() === "postgres") {
    const result = await getPostgresPool().query(
      `WITH schedule AS MATERIALIZED (SELECT id FROM canvas_schedules WHERE id = $1 AND status IN ('queued', 'running') FOR SHARE),
       owner AS MATERIALIZED (SELECT id FROM canvas_runs WHERE id = $2 AND updated_at = $3 AND status IN ('failed', 'partial', 'cancelled')
         AND EXISTS (SELECT 1 FROM schedule) FOR UPDATE),
       ready AS (UPDATE canvas_run_queue SET ${queueUpdate}, run_after = $4, updated_at = $4
         WHERE run_id IN (SELECT id FROM owner) AND status IN ('failed', 'cancelled') RETURNING run_id)
       UPDATE canvas_runs SET status = 'queued', updated_at = $4, data_json = $5::jsonb WHERE id IN (SELECT run_id FROM ready)`,
      [scheduleId, run.id, previousUpdatedAt, run.updatedAt, toJson(run)],
    );
    return result.rowCount === 1;
  }
  const db = getSqliteDatabase();
  let enqueued = false;
  runSqliteTransaction(db, () => {
    const ready = db.prepare(`UPDATE canvas_run_queue SET ${queueUpdate}, run_after = ?, updated_at = ?
      WHERE run_id = ? AND status IN ('failed', 'cancelled') AND EXISTS (SELECT 1 FROM canvas_schedules WHERE id = ? AND status IN ('queued', 'running'))
      AND EXISTS (SELECT 1 FROM canvas_runs WHERE id = ? AND updated_at = ? AND status IN ('failed', 'partial', 'cancelled'))`).run(run.updatedAt, run.updatedAt, run.id, scheduleId, run.id, previousUpdatedAt) as { changes: number };
    if (!ready.changes) return;
    db.prepare("UPDATE canvas_runs SET status = 'queued', updated_at = ?, data_json = ? WHERE id = ?").run(run.updatedAt, toJson(run), run.id);
    enqueued = true;
  });
  return enqueued;
}

function canvasImageQueueRecoveryPredicate(sqlite: boolean) {
  const field = (name: string) => sqlite ? `json_extract(node_run.data_json, '$.${name}')` : `node_run.data_json #>> '{${name.replaceAll(".", ",")}}'`;
  return `EXISTS (SELECT 1 FROM canvas_node_runs node_run
    WHERE node_run.run_id = queue.run_id
      AND (node_run.status = 'running' AND COALESCE(${field("providerTaskId")}, '') <> ''
        OR node_run.node_type IN ('model.gpt-image', 'model.gpt-image-each')
          AND node_run.status IN ('running', 'failed', 'partial')
          AND (${field("imageRequest.status")} IS NOT NULL OR ${field("internalMetadata.imageEach.status")} IS NOT NULL
            OR ${field("providerStatus")} = 'waiting_for_network')))`;
}

export async function getNextCanvasImageQueueWakeAt() {
  await ensureDatabaseReady();
  const now = new Date().toISOString();
  const backend = getDatabaseBackend();
  const sql = (time: string, sqlite: boolean) => `SELECT MIN(CASE WHEN queue.status = 'queued' THEN queue.run_after ELSE queue.locked_until END) AS wake_at
    FROM canvas_run_queue queue WHERE (queue.status = 'queued' AND queue.run_after > ${time} AND queue.attempts < queue.max_attempts)
       OR (queue.status = 'running' AND queue.locked_until > ${time} AND ${canvasImageQueueRecoveryPredicate(sqlite)})`;
  if (backend === "postgres") {
    const result = await getPostgresPool().query<{ wake_at: Date | null }>(sql("$1", false), [now]);
    return result.rows[0].wake_at?.toISOString();
  }
  const row = getSqliteDatabase().prepare(sql("?", true)).get(now, now) as { wake_at: string | null };
  return row.wake_at || undefined;
}

export async function requeueExpiredCanvasRunQueueItemsWithProviderTasks() {
  await ensureDatabaseReady();
  const now = new Date().toISOString();
  if (getDatabaseBackend() === "postgres") {
    const result = await getPostgresPool().query(
      `UPDATE canvas_run_queue queue
       SET status = 'queued', attempts = 0, run_after = $1, locked_by = NULL, locked_until = NULL,
           completed_at = NULL, error = NULL, updated_at = $1
       WHERE queue.status = 'running' AND queue.locked_until <= $1
         AND ${canvasImageQueueRecoveryPredicate(false)}`,
      [now],
    );
    return Number(result.rowCount || 0);
  }
  const result = getSqliteDatabase().prepare(
    `UPDATE canvas_run_queue AS queue
     SET status = 'queued', attempts = 0, run_after = ?, locked_by = NULL, locked_until = NULL,
         completed_at = NULL, error = NULL, updated_at = ?
     WHERE status = 'running' AND locked_until <= ?
       AND ${canvasImageQueueRecoveryPredicate(true)}`,
  ).run(now, now, now) as { changes?: number };
  return Number(result.changes || 0);
}

export async function countReadyCanvasRunQueueItems(limit: number) {
  await ensureDatabaseReady();
  const now = new Date().toISOString();
  if (getDatabaseBackend() === "postgres") {
    const result = await getPostgresPool().query<{ count: number }>(
      `SELECT count(*)::int AS count FROM (
         SELECT 1 FROM canvas_run_queue WHERE status = 'queued' AND run_after <= $1 AND attempts < max_attempts LIMIT $2
       ) AS ready`,
      [now, limit],
    );
    return result.rows[0].count;
  }
  const row = getSqliteDatabase().prepare(`SELECT count(*) AS count FROM (
    SELECT 1 FROM canvas_run_queue WHERE status = 'queued' AND run_after <= ? AND attempts < max_attempts LIMIT ?
  ) AS ready`).get(now, limit) as { count: number };
  return row.count;
}

export async function claimNextCanvasRunQueueItem(workerId: string, lockMs = 10 * 60_000) {
  await ensureDatabaseReady();
  const now = new Date();
  const nowIso = now.toISOString();
  const lockedUntil = new Date(now.getTime() + lockMs).toISOString();
  if (getDatabaseBackend() === "postgres") {
    const result = await getPostgresPool().query<CanvasRunQueueRow>(
      `WITH next_item AS (
         SELECT id FROM canvas_run_queue
         WHERE status = 'queued' AND run_after <= $1 AND attempts < max_attempts
         ORDER BY priority DESC, created_at ASC LIMIT 1 FOR UPDATE SKIP LOCKED
       )
       UPDATE canvas_run_queue queue
       SET status = 'running', attempts = queue.attempts + 1, locked_by = $2, locked_until = $3,
           started_at = COALESCE(queue.started_at, $1), updated_at = $1
       FROM next_item WHERE queue.id = next_item.id RETURNING queue.*`,
      [nowIso, workerId, lockedUntil],
    );
    return result.rows[0] ? fromCanvasRunQueueRow(result.rows[0]) : undefined;
  }
  const db = getSqliteDatabase();
  let claimed: CanvasRunQueueItem | undefined;
  runSqliteTransaction(db, () => {
    const row = db.prepare(`SELECT * FROM canvas_run_queue WHERE status = 'queued' AND run_after <= ? AND attempts < max_attempts ORDER BY priority DESC, created_at ASC LIMIT 1`).get(nowIso) as CanvasRunQueueRow | undefined;
    if (!row) return;
    db.prepare(`UPDATE canvas_run_queue SET status = 'running', attempts = attempts + 1, locked_by = ?, locked_until = ?, started_at = COALESCE(started_at, ?), updated_at = ? WHERE id = ?`).run(workerId, lockedUntil, nowIso, nowIso, row.id);
    claimed = fromCanvasRunQueueRow(db.prepare("SELECT * FROM canvas_run_queue WHERE id = ?").get(row.id) as CanvasRunQueueRow);
  });
  return claimed;
}

export async function heartbeatCanvasRunQueueItem(queueId: string, workerId: string, lockMs = 10 * 60_000) {
  await ensureDatabaseReady();
  const now = new Date();
  const nowIso = now.toISOString();
  const lockedUntil = new Date(now.getTime() + lockMs).toISOString();
  if (getDatabaseBackend() === "postgres") {
    await getPostgresPool().query("UPDATE canvas_run_queue SET locked_until = $1, updated_at = $2 WHERE id = $3 AND locked_by = $4 AND status = 'running'", [lockedUntil, nowIso, queueId, workerId]);
    return;
  }
  getSqliteDatabase().prepare("UPDATE canvas_run_queue SET locked_until = ?, updated_at = ? WHERE id = ? AND locked_by = ? AND status = 'running'").run(lockedUntil, nowIso, queueId, workerId);
}

export async function finishCanvasRunQueueItem(queueId: string, workerId: string, status: "completed" | "failed" | "cancelled", error?: string) {
  await ensureDatabaseReady();
  const now = new Date().toISOString();
  if (getDatabaseBackend() === "postgres") {
    await getPostgresPool().query(
      `WITH finished AS (
        UPDATE canvas_run_queue SET status = $1, locked_by = NULL, locked_until = NULL,
          completed_at = $2, updated_at = $2, error = $3
        WHERE id = $4 AND locked_by = $5 AND status = 'running' RETURNING run_id
      ) ${canvasIterationParentWakePostgresSql("$2")}`,
      [status, now, error || null, queueId, workerId],
    );
    return;
  }
  const db = getSqliteDatabase();
  runSqliteTransaction(db, () => {
    const finished = db.prepare(`UPDATE canvas_run_queue SET status = ?, locked_by = NULL, locked_until = NULL,
      completed_at = ?, updated_at = ?, error = ? WHERE id = ? AND locked_by = ? AND status = 'running'
      RETURNING run_id`).get(status, now, now, error || null, queueId, workerId) as { run_id: string } | undefined;
    if (finished) wakeCanvasIterationParentSqlite(db, finished.run_id, now);
  });
}

function canvasIterationParentWakePostgresSql(nowParameter: "$1" | "$2") {
  return `UPDATE canvas_run_queue parent_queue SET
    data_json = jsonb_set(parent_queue.data_json, '{iterationWake}', 'true'::jsonb),
    status = CASE WHEN parent_queue.status = 'running' THEN 'running' ELSE 'queued' END,
    attempts = CASE WHEN parent_queue.status = 'running' THEN parent_queue.attempts ELSE 0 END,
    locked_by = CASE WHEN parent_queue.status = 'running' THEN parent_queue.locked_by ELSE NULL END,
    locked_until = CASE WHEN parent_queue.status = 'running' THEN parent_queue.locked_until ELSE NULL END,
    completed_at = NULL, error = NULL, run_after = ${nowParameter}, updated_at = ${nowParameter}
    WHERE parent_queue.status IN ('queued', 'running', 'waiting') AND parent_queue.run_id IN (
      SELECT parent.id FROM finished JOIN canvas_runs child ON child.id = finished.run_id
      JOIN canvas_runs parent ON parent.id = child.data_json->'iterationContext'->>'parentRunId'
        AND parent.owner_user_id = child.owner_user_id
      WHERE parent.status IN ('queued', 'running')
        AND COALESCE(parent.data_json->>'iterationAdmissionPending', 'false') <> 'true'
    )`;
}

function wakeCanvasIterationParentSqlite(db: SqliteDatabase, childRunId: string, now: string) {
  db.prepare(`UPDATE canvas_run_queue SET
    data_json = json_set(data_json, '$.iterationWake', json('true')),
    status = CASE WHEN status = 'running' THEN 'running' ELSE 'queued' END,
    attempts = CASE WHEN status = 'running' THEN attempts ELSE 0 END,
    locked_by = CASE WHEN status = 'running' THEN locked_by ELSE NULL END,
    locked_until = CASE WHEN status = 'running' THEN locked_until ELSE NULL END,
    completed_at = NULL, error = NULL, run_after = ?, updated_at = ?
    WHERE status IN ('queued', 'running', 'waiting') AND run_id IN (
      SELECT parent.id FROM canvas_runs child JOIN canvas_runs parent
        ON parent.id = json_extract(child.data_json, '$.iterationContext.parentRunId')
        AND parent.owner_user_id = child.owner_user_id
      WHERE child.id = ? AND parent.status IN ('queued', 'running')
        AND COALESCE(json_extract(parent.data_json, '$.iterationAdmissionPending'), 0) <> 1
    )`).run(now, now, childRunId);
}

export async function requeueCanvasRunQueueItem(runId: string, delayMs = 0) {
  await ensureDatabaseReady();
  const nowDate = new Date();
  const now = nowDate.toISOString();
  const runAfter = new Date(nowDate.getTime() + Math.max(0, delayMs)).toISOString();
  if (getDatabaseBackend() === "postgres") {
    const result = await getPostgresPool().query(
      `WITH owner AS MATERIALIZED (
         SELECT id FROM canvas_runs WHERE id = $2 AND status IN ('queued', 'running')
           AND COALESCE(data_json->>'cancelRequestedAt', '') = '' FOR UPDATE
       ) UPDATE canvas_run_queue SET status = 'queued', attempts = 0, run_after = $1, locked_by = NULL,
       locked_until = NULL, completed_at = NULL, error = NULL, updated_at = $1 WHERE run_id = $2
       AND run_id IN (SELECT id FROM owner)`,
      [runAfter, runId],
    );
    return Number(result.rowCount || 0) === 1;
  }
  const result = getSqliteDatabase().prepare(
    `UPDATE canvas_run_queue SET status = 'queued', attempts = 0, run_after = ?, locked_by = NULL,
       locked_until = NULL, completed_at = NULL, error = NULL, updated_at = ? WHERE run_id = ?
       AND EXISTS (SELECT 1 FROM canvas_runs WHERE id = canvas_run_queue.run_id AND status IN ('queued', 'running') AND COALESCE(json_extract(data_json, '$.cancelRequestedAt'), '') = '')`,
  ).run(runAfter, now, runId) as { changes?: number };
  return Number(result.changes || 0) === 1;
}

async function ensureDatabaseReady() {
  const backend = getDatabaseBackend();
  if (initializationBackend === backend && initializationPromise) return initializationPromise;

  initializationBackend = backend;
  initializationPromise = backend === "postgres" ? initializePostgres() : Promise.resolve(initializeSqlite());
  return initializationPromise;
}

function initializeSqlite() {
  getSqliteDatabase();
}

function getSqliteDatabase() {
  if (sqliteDatabase) return sqliteDatabase;

  mkdirSync(dataDir, { recursive: true });
  const { DatabaseSync } = getNodeSqlite();
  sqliteDatabase = new DatabaseSync(sqliteStorePath);
  sqliteDatabase.function("md5", { deterministic: true }, (value) => createHash("md5").update(value).digest("hex"));
  configureSqliteDatabase(sqliteDatabase);
  prepareUnifiedLibrarySqliteColumns(sqliteDatabase);
  createSqliteSchema(sqliteDatabase);
  sqliteDatabase.exec(libraryColorSchemaSql);
  migrateUnifiedLibrarySqlite(sqliteDatabase);
  retireLegacyMaterialLibrarySqlite(sqliteDatabase);
  migrateLegacyJsonToSqlite(sqliteDatabase);
  return sqliteDatabase;
}

function getNodeSqlite() {
  const getBuiltinModule = (process as typeof process & { getBuiltinModule?: (name: string) => unknown }).getBuiltinModule;
  const sqlite = getBuiltinModule?.("node:sqlite") as { DatabaseSync?: DatabaseSyncConstructor } | undefined;
  if (!sqlite?.DatabaseSync) {
    throw new Error("Node built-in SQLite is unavailable. Use Node.js 24+ or configure DATABASE_URL for PostgreSQL.");
  }
  return { DatabaseSync: sqlite.DatabaseSync };
}

function getPostgresPool() {
  if (postgresPool) return postgresPool;
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) throw new Error("DATABASE_URL is required for PostgreSQL storage.");
  postgresPool = new Pool({
    connectionString,
    max: Number(process.env.DATABASE_POOL_MAX || 10),
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
  });
  return postgresPool;
}

async function initializePostgres() {
  await prepareUnifiedLibraryPostgresColumns();
  await getPostgresPool().query(postgresSchemaSql);
  await getPostgresPool().query(libraryColorSchemaSql);
  await migrateUnifiedLibraryPostgres();
  await retireLegacyMaterialLibraryPostgres();
  await migrateLegacyJsonToPostgres();
}

function retireLegacyMaterialLibrarySqlite(db: SqliteDatabase) {
  db.exec("DROP TABLE IF EXISTS material_assets; DROP TABLE IF EXISTS material_folders;");
}

async function retireLegacyMaterialLibraryPostgres() {
  await getPostgresPool().query("DROP TABLE IF EXISTS material_assets; DROP TABLE IF EXISTS material_folders;");
}

async function readJsonRows<T>(table: StoreTable, orderBy?: string, limit?: number): Promise<T[]> {
  await ensureDatabaseReady();
  assertStoreTable(table);

  if (getDatabaseBackend() === "postgres") {
    const sql = [
      `SELECT data_json FROM ${table}`,
      orderBy ? `ORDER BY ${orderBy}` : "",
      typeof limit === "number" ? "LIMIT $1" : "",
    ].filter(Boolean).join(" ");
    const result = await getPostgresPool().query<JsonRow>(sql, typeof limit === "number" ? [limit] : []);
    return result.rows.map((row) => fromJson<T>(row.data_json));
  }

  const sql = [
    `SELECT data_json FROM ${table}`,
    orderBy ? `ORDER BY ${orderBy}` : "",
    typeof limit === "number" ? "LIMIT ?" : "",
  ].filter(Boolean).join(" ");
  const rows = getSqliteDatabase().prepare(sql).all(...(typeof limit === "number" ? [limit] : [])) as JsonRow[];
  return rows.map((row) => fromJson<T>(row.data_json));
}

async function readJsonRowById<T>(table: StoreTable, id: string) {
  await ensureDatabaseReady();
  assertStoreTable(table);

  if (getDatabaseBackend() === "postgres") {
    const result = await getPostgresPool().query<JsonRow>(`SELECT data_json FROM ${table} WHERE id = $1`, [id]);
    return result.rows[0] ? fromJson<T>(result.rows[0].data_json) : undefined;
  }

  const row = getSqliteDatabase().prepare(`SELECT data_json FROM ${table} WHERE id = ?`).get(id) as JsonRow | undefined;
  return row ? fromJson<T>(row.data_json) : undefined;
}

async function replaceJsonRows<T>(table: StoreTable, values: T[], bind: (value: T) => unknown[]) {
  await ensureDatabaseReady();
  assertStoreTable(table);

  if (getDatabaseBackend() === "postgres") {
    await replacePostgresRows(table, values, bind);
    return;
  }

  const db = getSqliteDatabase();
  runSqliteTransaction(db, () => {
    db.prepare(`DELETE FROM ${table}`).run();
    const insert = db.prepare(resolveSqliteInsertSql(table));
    values.forEach((value) => insert.run(...bind(value)));
  });
}

async function replacePostgresRows<T>(table: StoreTable, values: T[], bind: (value: T) => unknown[]) {
  const client = await getPostgresPool().connect();
  try {
    await client.query("BEGIN");
    await client.query(`DELETE FROM ${table}`);
    const insertSql = resolvePostgresInsertSql(table);
    for (const value of values) {
      await client.query(insertSql, bind(value));
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

async function updateSimpleRunQueueTerminalStatus(
  queueId: string,
  workerId: string,
  status: Extract<SimpleRunQueueItem["status"], "completed" | "failed">,
  error?: string,
) {
  await ensureDatabaseReady();
  const now = new Date().toISOString();

  if (getDatabaseBackend() === "postgres") {
    await getPostgresPool().query(
      `
        UPDATE simple_run_queue
        SET status = $1,
            locked_by = NULL,
            locked_until = NULL,
            completed_at = $2,
            updated_at = $2,
            error = $3
        WHERE id = $4 AND locked_by = $5
      `,
      [status, now, error || null, queueId, workerId],
    );
    return;
  }

  getSqliteDatabase().prepare(`
    UPDATE simple_run_queue
    SET status = ?,
        locked_by = NULL,
        locked_until = NULL,
        completed_at = ?,
        updated_at = ?,
        error = ?
    WHERE id = ? AND locked_by = ?
  `).run(status, now, now, error || null, queueId, workerId);
}

function configureSqliteDatabase(db: SqliteDatabase) {
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;
  `);
}

function createSqliteSchema(db: SqliteDatabase) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS app_meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS workspace_accounts (
      id TEXT PRIMARY KEY,
      username TEXT NOT NULL UNIQUE,
      display_name TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL,
      status TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      last_login_at TEXT,
      data_json TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_workspace_accounts_status ON workspace_accounts(status, created_at ASC);

    CREATE TABLE IF NOT EXISTS workspace_sessions (
      id TEXT PRIMARY KEY,
      account_id TEXT NOT NULL,
      token_hash TEXT NOT NULL UNIQUE,
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      last_seen_at TEXT,
      revoked_at TEXT,
      data_json TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_workspace_sessions_account_id ON workspace_sessions(account_id);
    CREATE INDEX IF NOT EXISTS idx_workspace_sessions_expires_at ON workspace_sessions(expires_at);

    CREATE TABLE IF NOT EXISTS content_projects (
      id TEXT PRIMARY KEY,
      normalized_query TEXT NOT NULL UNIQUE,
      query TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      last_crawled_at TEXT,
      data_json TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_content_projects_updated_at ON content_projects(updated_at DESC);

    CREATE TABLE IF NOT EXISTS content_pool_collections (
      id TEXT PRIMARY KEY,
      owner_user_id TEXT NOT NULL,
      parent_id TEXT,
      name TEXT NOT NULL,
      relative_path TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      data_json TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_content_pool_collections_owner_parent ON content_pool_collections(owner_user_id, parent_id, name);
    CREATE INDEX IF NOT EXISTS idx_content_pool_collections_owner_path ON content_pool_collections(owner_user_id, relative_path);

    CREATE TABLE IF NOT EXISTS content_pool_collection_items (
      collection_id TEXT NOT NULL,
      item_id TEXT NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY(collection_id, item_id),
      FOREIGN KEY(collection_id) REFERENCES content_pool_collections(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_content_pool_collection_items_item ON content_pool_collection_items(item_id, collection_id);

    CREATE TABLE IF NOT EXISTS content_pool_tags (
      id TEXT PRIMARY KEY,
      owner_user_id TEXT NOT NULL,
      tag_key TEXT NOT NULL,
      label TEXT NOT NULL,
      color TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      data_json TEXT NOT NULL,
      UNIQUE(owner_user_id, tag_key)
    );
    CREATE INDEX IF NOT EXISTS idx_content_pool_tags_owner_key ON content_pool_tags(owner_user_id, tag_key);

    CREATE TABLE IF NOT EXISTS generated_posts (
      id TEXT PRIMARY KEY,
      source_item_id TEXT NOT NULL,
      platform TEXT NOT NULL,
      status TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      data_json TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_generated_posts_updated_at ON generated_posts(updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_generated_posts_source_item_id ON generated_posts(source_item_id);
    CREATE INDEX IF NOT EXISTS idx_review_owner_updated ON generated_posts(json_extract(data_json, '$.ownerUserId'), updated_at DESC, id DESC);
    CREATE INDEX IF NOT EXISTS idx_review_owner_status_updated ON generated_posts(json_extract(data_json, '$.ownerUserId'), status, updated_at DESC, id DESC);
    CREATE INDEX IF NOT EXISTS idx_review_batch_updated ON generated_posts(json_extract(data_json, '$.sourceBatchId'), updated_at DESC, id DESC);
    CREATE INDEX IF NOT EXISTS idx_review_updated_id ON generated_posts(updated_at DESC, id DESC);


    CREATE TABLE IF NOT EXISTS batch_jobs (
      id TEXT PRIMARY KEY,
      status TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      data_json TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_batch_jobs_created_at ON batch_jobs(created_at DESC);

    CREATE TABLE IF NOT EXISTS original_batches (
      id TEXT PRIMARY KEY,
      owner_user_id TEXT NOT NULL,
      status TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      data_json TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_original_batches_owner_created ON original_batches(owner_user_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_original_batches_status_updated ON original_batches(status, updated_at ASC);

    CREATE TABLE IF NOT EXISTS original_batch_items (
      id TEXT PRIMARY KEY,
      batch_id TEXT NOT NULL,
      owner_user_id TEXT NOT NULL,
      ordinal INTEGER NOT NULL,
      status TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      data_json TEXT NOT NULL,
      UNIQUE(batch_id, ordinal)
    );
    CREATE INDEX IF NOT EXISTS idx_original_batch_items_batch_ordinal ON original_batch_items(batch_id, ordinal ASC);
    CREATE INDEX IF NOT EXISTS idx_original_batch_items_owner_status ON original_batch_items(owner_user_id, status, updated_at ASC);

    CREATE TABLE IF NOT EXISTS original_batch_queue (
      id TEXT PRIMARY KEY,
      batch_id TEXT NOT NULL,
      item_id TEXT NOT NULL UNIQUE,
      owner_user_id TEXT NOT NULL,
      status TEXT NOT NULL,
      priority INTEGER NOT NULL DEFAULT 0,
      attempts INTEGER NOT NULL DEFAULT 0,
      max_attempts INTEGER NOT NULL DEFAULT 1,
      run_after TEXT NOT NULL,
      locked_by TEXT,
      locked_until TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      started_at TEXT,
      completed_at TEXT,
      error TEXT,
      data_json TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_original_batch_queue_ready ON original_batch_queue(status, run_after, priority DESC, created_at ASC);
    CREATE INDEX IF NOT EXISTS idx_original_batch_queue_batch ON original_batch_queue(batch_id, status);


    CREATE TABLE IF NOT EXISTS execution_logs (
      id TEXT PRIMARY KEY,
      scope TEXT NOT NULL,
      action TEXT NOT NULL,
      status TEXT NOT NULL,
      created_at TEXT NOT NULL,
      data_json TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_execution_logs_created_at ON execution_logs(created_at DESC);

    CREATE TABLE IF NOT EXISTS crawl_jobs (
      id TEXT PRIMARY KEY,
      status TEXT NOT NULL,
      platform TEXT NOT NULL,
      query TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      data_json TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_crawl_jobs_created_at ON crawl_jobs(created_at DESC);

    CREATE TABLE IF NOT EXISTS runtime_posts (
      id TEXT PRIMARY KEY,
      source_item_id TEXT NOT NULL,
      platform TEXT NOT NULL,
      status TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      data_json TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_runtime_posts_updated_at ON runtime_posts(updated_at DESC);

    CREATE TABLE IF NOT EXISTS simple_runs (
      id TEXT PRIMARY KEY,
      status TEXT NOT NULL,
      keyword TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      data_json TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_simple_runs_created_at ON simple_runs(created_at DESC);

    CREATE TABLE IF NOT EXISTS simple_run_queue (
      id TEXT PRIMARY KEY,
      run_id TEXT NOT NULL UNIQUE,
      status TEXT NOT NULL,
      priority INTEGER NOT NULL DEFAULT 0,
      attempts INTEGER NOT NULL DEFAULT 0,
      max_attempts INTEGER NOT NULL DEFAULT 1,
      run_after TEXT NOT NULL,
      locked_by TEXT,
      locked_until TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      started_at TEXT,
      completed_at TEXT,
      error TEXT,
      data_json TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_simple_run_queue_ready ON simple_run_queue(status, run_after, priority DESC, created_at ASC);
    CREATE INDEX IF NOT EXISTS idx_simple_run_queue_run_id ON simple_run_queue(run_id);

    CREATE TABLE IF NOT EXISTS image_generation_queue (
      id TEXT PRIMARY KEY,
      provider TEXT NOT NULL,
      status TEXT NOT NULL,
      priority INTEGER NOT NULL DEFAULT 0,
      attempts INTEGER NOT NULL DEFAULT 0,
      max_attempts INTEGER NOT NULL DEFAULT 1,
      run_after TEXT NOT NULL,
      locked_by TEXT,
      locked_until TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      started_at TEXT,
      completed_at TEXT,
      error TEXT,
      data_json TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_image_generation_queue_ready ON image_generation_queue(status, run_after, priority DESC, created_at ASC);
    CREATE INDEX IF NOT EXISTS idx_image_generation_queue_provider_status ON image_generation_queue(provider, status, created_at ASC);

    CREATE TABLE IF NOT EXISTS feishu_publish_queue (
      id TEXT PRIMARY KEY,
      owner_user_id TEXT NOT NULL,
      source TEXT NOT NULL,
      source_run_id TEXT,
      status TEXT NOT NULL,
      priority INTEGER NOT NULL DEFAULT 0,
      attempts INTEGER NOT NULL DEFAULT 0,
      max_attempts INTEGER NOT NULL DEFAULT 1,
      run_after TEXT NOT NULL,
      locked_by TEXT,
      locked_until TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      started_at TEXT,
      completed_at TEXT,
      error TEXT,
      data_json TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_feishu_publish_queue_ready ON feishu_publish_queue(status, run_after, priority DESC, created_at ASC);
    CREATE INDEX IF NOT EXISTS idx_feishu_publish_queue_owner_status ON feishu_publish_queue(owner_user_id, status, created_at ASC);
    CREATE INDEX IF NOT EXISTS idx_feishu_publish_queue_source_run_id ON feishu_publish_queue(source_run_id);

    CREATE TABLE IF NOT EXISTS distribution_check_jobs (
      id TEXT PRIMARY KEY,
      owner_user_id TEXT NOT NULL,
      status TEXT NOT NULL,
      priority INTEGER NOT NULL DEFAULT 0,
      attempts INTEGER NOT NULL DEFAULT 0,
      max_attempts INTEGER NOT NULL DEFAULT 1,
      run_after TEXT NOT NULL,
      locked_by TEXT,
      locked_until TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      started_at TEXT,
      completed_at TEXT,
      error TEXT,
      data_json TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_distribution_check_jobs_ready ON distribution_check_jobs(status, run_after, priority DESC, created_at ASC);
    CREATE INDEX IF NOT EXISTS idx_distribution_check_jobs_owner_status ON distribution_check_jobs(owner_user_id, status, created_at ASC);

    CREATE TABLE IF NOT EXISTS lark_task_launches (
      id TEXT PRIMARY KEY,
      message_id TEXT NOT NULL UNIQUE,
      chat_id TEXT NOT NULL,
      sender_id TEXT NOT NULL,
      owner_user_id TEXT,
      run_id TEXT,
      status TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      error TEXT,
      data_json TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_lark_task_launches_message_id ON lark_task_launches(message_id);
    CREATE INDEX IF NOT EXISTS idx_lark_task_launches_run_id ON lark_task_launches(run_id);
    CREATE INDEX IF NOT EXISTS idx_lark_task_launches_created_at ON lark_task_launches(created_at DESC);

    CREATE TABLE IF NOT EXISTS canvas_directory_snapshots (
      id TEXT PRIMARY KEY,
      owner_user_id TEXT NOT NULL,
      root_path TEXT NOT NULL,
      scanned_at TEXT NOT NULL,
      data_json TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_canvas_directory_snapshots_owner_scanned ON canvas_directory_snapshots(owner_user_id, scanned_at DESC);

    CREATE TABLE IF NOT EXISTS canvas_workflows (
      id TEXT PRIMARY KEY,
      owner_user_id TEXT NOT NULL,
      name TEXT NOT NULL,
      revision INTEGER NOT NULL,
      is_template INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      data_json TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_canvas_workflows_owner_updated ON canvas_workflows(owner_user_id, updated_at DESC);

    CREATE TABLE IF NOT EXISTS canvas_subtitle_presets (
      id TEXT PRIMARY KEY,
      owner_user_id TEXT NOT NULL,
      normalized_name TEXT NOT NULL,
      revision INTEGER NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      data_json TEXT NOT NULL,
      UNIQUE(owner_user_id, normalized_name)
    );
    CREATE INDEX IF NOT EXISTS idx_canvas_subtitle_presets_owner_updated ON canvas_subtitle_presets(owner_user_id, updated_at DESC);

    CREATE TABLE IF NOT EXISTS canvas_subtitle_transcript_cache (
      id TEXT PRIMARY KEY,
      owner_user_id TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      data_json TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_canvas_subtitle_transcript_cache_owner_updated ON canvas_subtitle_transcript_cache(owner_user_id, updated_at DESC);

    CREATE TABLE IF NOT EXISTS canvas_subtitle_revisions (
      id TEXT PRIMARY KEY,
      owner_user_id TEXT NOT NULL,
      workflow_id TEXT NOT NULL,
      node_id TEXT NOT NULL,
      video_sha256 TEXT NOT NULL,
      revision INTEGER NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      data_json TEXT NOT NULL,
      UNIQUE(owner_user_id, workflow_id, node_id, video_sha256)
    );
    CREATE INDEX IF NOT EXISTS idx_canvas_subtitle_revisions_workflow_node ON canvas_subtitle_revisions(workflow_id, node_id, updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_canvas_subtitle_revisions_owner_video ON canvas_subtitle_revisions(owner_user_id, video_sha256, updated_at DESC);

    CREATE TABLE IF NOT EXISTS canvas_subtitle_waveform_cache (
      id TEXT PRIMARY KEY,
      owner_user_id TEXT NOT NULL,
      video_sha256 TEXT NOT NULL,
      protocol_version INTEGER NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      data_json TEXT NOT NULL,
      UNIQUE(owner_user_id, video_sha256, protocol_version)
    );
    CREATE INDEX IF NOT EXISTS idx_canvas_subtitle_waveform_owner_video ON canvas_subtitle_waveform_cache(owner_user_id, video_sha256, protocol_version);

    CREATE TABLE IF NOT EXISTS canvas_schedules (
      id TEXT PRIMARY KEY,
      owner_user_id TEXT NOT NULL,
      workflow_id TEXT NOT NULL,
      status TEXT NOT NULL,
      revision INTEGER NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      data_json TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_canvas_schedules_owner_updated ON canvas_schedules(owner_user_id, updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_canvas_schedules_status_updated ON canvas_schedules(status, updated_at ASC);
    ${canvasScheduleFavoriteSchemaSql}
    ${canvasWorkflowFavoriteSchemaSql}

    CREATE TABLE IF NOT EXISTS canvas_runs (
      id TEXT PRIMARY KEY,
      workflow_id TEXT NOT NULL,
      owner_user_id TEXT NOT NULL,
      status TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      data_json TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_canvas_runs_owner_created ON canvas_runs(owner_user_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_canvas_runs_workflow_created ON canvas_runs(workflow_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS canvas_node_runs (
      id TEXT PRIMARY KEY,
      run_id TEXT NOT NULL,
      node_id TEXT NOT NULL,
      node_type TEXT NOT NULL,
      attempt INTEGER NOT NULL,
      status TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      data_json TEXT NOT NULL,
      UNIQUE(run_id, node_id, attempt)
    );
    CREATE INDEX IF NOT EXISTS idx_canvas_node_runs_run_node ON canvas_node_runs(run_id, node_id, attempt ASC);

    CREATE TABLE IF NOT EXISTS canvas_run_queue (
      id TEXT PRIMARY KEY,
      run_id TEXT NOT NULL UNIQUE,
      status TEXT NOT NULL,
      priority INTEGER NOT NULL DEFAULT 0,
      attempts INTEGER NOT NULL DEFAULT 0,
      max_attempts INTEGER NOT NULL DEFAULT 1,
      run_after TEXT NOT NULL,
      locked_by TEXT,
      locked_until TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      started_at TEXT,
      completed_at TEXT,
      error TEXT,
      data_json TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_canvas_run_queue_ready ON canvas_run_queue(status, run_after, priority DESC, created_at ASC);

    CREATE TABLE IF NOT EXISTS library_assets (
      id TEXT PRIMARY KEY,
      owner_user_id TEXT NOT NULL,
      name TEXT NOT NULL,
      original_name TEXT NOT NULL,
      note TEXT NOT NULL DEFAULT '',
      visibility TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      width INTEGER,
      height INTEGER,
      byte_size INTEGER NOT NULL,
      sha256 TEXT NOT NULL,
      object_key TEXT NOT NULL UNIQUE,
      public_url TEXT NOT NULL,
      tagging_status TEXT NOT NULL,
      cleanup_status TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      deleted_at TEXT,
      data_json TEXT NOT NULL,
      UNIQUE(owner_user_id, sha256)
    );
    CREATE INDEX IF NOT EXISTS idx_library_assets_owner_created ON library_assets(owner_user_id, created_at DESC, id DESC);
    CREATE INDEX IF NOT EXISTS idx_library_assets_visibility_created ON library_assets(visibility, created_at DESC, id DESC);
    CREATE INDEX IF NOT EXISTS idx_library_assets_tagging_status ON library_assets(tagging_status, updated_at DESC);

    CREATE INDEX IF NOT EXISTS idx_library_assets_name ON library_assets(name, id);
    CREATE INDEX IF NOT EXISTS idx_library_assets_dimensions ON library_assets(width, height, byte_size, id);

    CREATE TABLE IF NOT EXISTS library_collections (
      id TEXT PRIMARY KEY,
      owner_user_id TEXT NOT NULL,
      visibility TEXT NOT NULL,
      kind TEXT NOT NULL,
      parent_id TEXT,
      name TEXT NOT NULL,
      relative_path TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      data_json TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_library_collections_owner_parent ON library_collections(owner_user_id, parent_id, name);
    CREATE INDEX IF NOT EXISTS idx_library_collections_visibility ON library_collections(visibility, owner_user_id, parent_id);

    CREATE TABLE IF NOT EXISTS library_collection_assets (
      collection_id TEXT NOT NULL,
      asset_id TEXT NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY(collection_id, asset_id),
      FOREIGN KEY(collection_id) REFERENCES library_collections(id) ON DELETE CASCADE,
      FOREIGN KEY(asset_id) REFERENCES library_assets(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_library_collection_assets_asset ON library_collection_assets(asset_id, collection_id);

    CREATE TABLE IF NOT EXISTS library_asset_labels (
      asset_id TEXT NOT NULL,
      dimension TEXT NOT NULL,
      value TEXT NOT NULL,
      source TEXT NOT NULL,
      confidence REAL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY(asset_id, dimension, value),
      FOREIGN KEY(asset_id) REFERENCES library_assets(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_library_asset_labels_filter ON library_asset_labels(dimension, value, asset_id);
    CREATE INDEX IF NOT EXISTS idx_library_asset_labels_filter_lower ON library_asset_labels(dimension, lower(value), asset_id);

    CREATE TABLE IF NOT EXISTS library_smart_folders (
      id TEXT PRIMARY KEY,
      owner_user_id TEXT NOT NULL,
      visibility TEXT NOT NULL,
      name TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      data_json TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_library_smart_folders_owner_name ON library_smart_folders(owner_user_id, name, id);
    CREATE INDEX IF NOT EXISTS idx_library_smart_folders_visibility ON library_smart_folders(visibility, owner_user_id, name);

    CREATE TABLE IF NOT EXISTS library_asset_favorites (
      owner_user_id TEXT NOT NULL,
      asset_id TEXT NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY(owner_user_id, asset_id),
      FOREIGN KEY(asset_id) REFERENCES library_assets(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_library_asset_favorites_asset ON library_asset_favorites(asset_id, owner_user_id);

    CREATE TABLE IF NOT EXISTS library_tagging_jobs (
      id TEXT PRIMARY KEY,
      asset_id TEXT NOT NULL,
      owner_user_id TEXT NOT NULL,
      status TEXT NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0,
      max_attempts INTEGER NOT NULL DEFAULT 3,
      run_after TEXT NOT NULL,
      locked_by TEXT,
      locked_until TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      started_at TEXT,
      completed_at TEXT,
      error TEXT,
      data_json TEXT NOT NULL,
      FOREIGN KEY(asset_id) REFERENCES library_assets(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_library_tagging_jobs_ready ON library_tagging_jobs(status, run_after, created_at ASC);
    CREATE INDEX IF NOT EXISTS idx_library_tagging_jobs_asset ON library_tagging_jobs(asset_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS copy_library_entries (
      id TEXT PRIMARY KEY,
      owner_user_id TEXT NOT NULL,
      visibility TEXT NOT NULL,
      title TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      data_json TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_copy_library_entries_owner_updated ON copy_library_entries(owner_user_id, updated_at DESC, id DESC);
    CREATE INDEX IF NOT EXISTS idx_copy_library_entries_visibility_updated ON copy_library_entries(visibility, updated_at DESC, id DESC);
  `);
}

const postgresSchemaSql = `
  CREATE TABLE IF NOT EXISTS app_meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL
  );

  CREATE TABLE IF NOT EXISTS workspace_accounts (
    id TEXT PRIMARY KEY,
    username TEXT NOT NULL UNIQUE,
    display_name TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL,
    status TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL,
    last_login_at TIMESTAMPTZ,
    data_json JSONB NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_workspace_accounts_status ON workspace_accounts(status, created_at ASC);

  CREATE TABLE IF NOT EXISTS workspace_sessions (
    id TEXT PRIMARY KEY,
    account_id TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    created_at TIMESTAMPTZ NOT NULL,
    expires_at TIMESTAMPTZ NOT NULL,
    last_seen_at TIMESTAMPTZ,
    revoked_at TIMESTAMPTZ,
    data_json JSONB NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_workspace_sessions_account_id ON workspace_sessions(account_id);
  CREATE INDEX IF NOT EXISTS idx_workspace_sessions_expires_at ON workspace_sessions(expires_at);

  CREATE TABLE IF NOT EXISTS content_projects (
    id TEXT PRIMARY KEY,
    normalized_query TEXT NOT NULL UNIQUE,
    query TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL,
    last_crawled_at TIMESTAMPTZ,
    data_json JSONB NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_content_projects_updated_at ON content_projects(updated_at DESC);

  CREATE TABLE IF NOT EXISTS content_pool_collections (
    id TEXT PRIMARY KEY,
    owner_user_id TEXT NOT NULL,
    parent_id TEXT,
    name TEXT NOT NULL,
    relative_path TEXT,
    created_at TIMESTAMPTZ NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL,
    data_json JSONB NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_content_pool_collections_owner_parent ON content_pool_collections(owner_user_id, parent_id, name);
  CREATE INDEX IF NOT EXISTS idx_content_pool_collections_owner_path ON content_pool_collections(owner_user_id, relative_path);

  CREATE TABLE IF NOT EXISTS content_pool_collection_items (
    collection_id TEXT NOT NULL REFERENCES content_pool_collections(id) ON DELETE CASCADE,
    item_id TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL,
    PRIMARY KEY(collection_id, item_id)
  );
  CREATE INDEX IF NOT EXISTS idx_content_pool_collection_items_item ON content_pool_collection_items(item_id, collection_id);

  CREATE TABLE IF NOT EXISTS content_pool_tags (
    id TEXT PRIMARY KEY,
    owner_user_id TEXT NOT NULL,
    tag_key TEXT NOT NULL,
    label TEXT NOT NULL,
    color TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL,
    data_json JSONB NOT NULL,
    UNIQUE(owner_user_id, tag_key)
  );
  CREATE INDEX IF NOT EXISTS idx_content_pool_tags_owner_key ON content_pool_tags(owner_user_id, tag_key);

  CREATE TABLE IF NOT EXISTS generated_posts (
    id TEXT PRIMARY KEY,
    source_item_id TEXT NOT NULL,
    platform TEXT NOT NULL,
    status TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL,
    data_json JSONB NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_generated_posts_updated_at ON generated_posts(updated_at DESC);
  CREATE INDEX IF NOT EXISTS idx_generated_posts_source_item_id ON generated_posts(source_item_id);
    CREATE INDEX IF NOT EXISTS idx_review_owner_updated ON generated_posts((data_json->>'ownerUserId'), updated_at DESC, id DESC);
    CREATE INDEX IF NOT EXISTS idx_review_owner_status_updated ON generated_posts((data_json->>'ownerUserId'), status, updated_at DESC, id DESC);
    CREATE INDEX IF NOT EXISTS idx_review_batch_updated ON generated_posts((data_json->>'sourceBatchId'), updated_at DESC, id DESC);
    CREATE INDEX IF NOT EXISTS idx_review_updated_id ON generated_posts(updated_at DESC, id DESC);
    CREATE INDEX IF NOT EXISTS idx_review_source_items ON content_projects USING GIN(data_json jsonb_path_ops);


  CREATE TABLE IF NOT EXISTS batch_jobs (
    id TEXT PRIMARY KEY,
    status TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL,
    data_json JSONB NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_batch_jobs_created_at ON batch_jobs(created_at DESC);

  CREATE TABLE IF NOT EXISTS original_batches (
    id TEXT PRIMARY KEY,
    owner_user_id TEXT NOT NULL,
    status TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL,
    data_json JSONB NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_original_batches_owner_created ON original_batches(owner_user_id, created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_original_batches_status_updated ON original_batches(status, updated_at ASC);

  CREATE TABLE IF NOT EXISTS original_batch_items (
    id TEXT PRIMARY KEY,
    batch_id TEXT NOT NULL,
    owner_user_id TEXT NOT NULL,
    ordinal INTEGER NOT NULL,
    status TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL,
    data_json JSONB NOT NULL,
    UNIQUE(batch_id, ordinal)
  );
  CREATE INDEX IF NOT EXISTS idx_original_batch_items_batch_ordinal ON original_batch_items(batch_id, ordinal ASC);
  CREATE INDEX IF NOT EXISTS idx_original_batch_items_owner_status ON original_batch_items(owner_user_id, status, updated_at ASC);

  CREATE TABLE IF NOT EXISTS original_batch_queue (
    id TEXT PRIMARY KEY,
    batch_id TEXT NOT NULL,
    item_id TEXT NOT NULL UNIQUE,
    owner_user_id TEXT NOT NULL,
    status TEXT NOT NULL,
    priority INTEGER NOT NULL DEFAULT 0,
    attempts INTEGER NOT NULL DEFAULT 0,
    max_attempts INTEGER NOT NULL DEFAULT 1,
    run_after TIMESTAMPTZ NOT NULL,
    locked_by TEXT,
    locked_until TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL,
    started_at TIMESTAMPTZ,
    completed_at TIMESTAMPTZ,
    error TEXT,
    data_json JSONB NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_original_batch_queue_ready ON original_batch_queue(status, run_after, priority DESC, created_at ASC);
  CREATE INDEX IF NOT EXISTS idx_original_batch_queue_batch ON original_batch_queue(batch_id, status);


  CREATE TABLE IF NOT EXISTS execution_logs (
    id TEXT PRIMARY KEY,
    scope TEXT NOT NULL,
    action TEXT NOT NULL,
    status TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL,
    data_json JSONB NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_execution_logs_created_at ON execution_logs(created_at DESC);

  CREATE TABLE IF NOT EXISTS crawl_jobs (
    id TEXT PRIMARY KEY,
    status TEXT NOT NULL,
    platform TEXT NOT NULL,
    query TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL,
    data_json JSONB NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_crawl_jobs_created_at ON crawl_jobs(created_at DESC);

  CREATE TABLE IF NOT EXISTS runtime_posts (
    id TEXT PRIMARY KEY,
    source_item_id TEXT NOT NULL,
    platform TEXT NOT NULL,
    status TEXT NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL,
    data_json JSONB NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_runtime_posts_updated_at ON runtime_posts(updated_at DESC);

  CREATE TABLE IF NOT EXISTS simple_runs (
    id TEXT PRIMARY KEY,
    status TEXT NOT NULL,
    keyword TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL,
    data_json JSONB NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_simple_runs_created_at ON simple_runs(created_at DESC);

  CREATE TABLE IF NOT EXISTS simple_run_queue (
    id TEXT PRIMARY KEY,
    run_id TEXT NOT NULL UNIQUE,
    status TEXT NOT NULL,
    priority INTEGER NOT NULL DEFAULT 0,
    attempts INTEGER NOT NULL DEFAULT 0,
    max_attempts INTEGER NOT NULL DEFAULT 1,
    run_after TIMESTAMPTZ NOT NULL,
    locked_by TEXT,
    locked_until TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL,
    started_at TIMESTAMPTZ,
    completed_at TIMESTAMPTZ,
    error TEXT,
    data_json JSONB NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_simple_run_queue_ready ON simple_run_queue(status, run_after, priority DESC, created_at ASC);
  CREATE INDEX IF NOT EXISTS idx_simple_run_queue_run_id ON simple_run_queue(run_id);

  CREATE TABLE IF NOT EXISTS image_generation_queue (
    id TEXT PRIMARY KEY,
    provider TEXT NOT NULL,
    status TEXT NOT NULL,
    priority INTEGER NOT NULL DEFAULT 0,
    attempts INTEGER NOT NULL DEFAULT 0,
    max_attempts INTEGER NOT NULL DEFAULT 1,
    run_after TIMESTAMPTZ NOT NULL,
    locked_by TEXT,
    locked_until TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL,
    started_at TIMESTAMPTZ,
    completed_at TIMESTAMPTZ,
    error TEXT,
    data_json JSONB NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_image_generation_queue_ready ON image_generation_queue(status, run_after, priority DESC, created_at ASC);
  CREATE INDEX IF NOT EXISTS idx_image_generation_queue_provider_status ON image_generation_queue(provider, status, created_at ASC);

  CREATE TABLE IF NOT EXISTS feishu_publish_queue (
    id TEXT PRIMARY KEY,
    owner_user_id TEXT NOT NULL,
    source TEXT NOT NULL,
    source_run_id TEXT,
    status TEXT NOT NULL,
    priority INTEGER NOT NULL DEFAULT 0,
    attempts INTEGER NOT NULL DEFAULT 0,
    max_attempts INTEGER NOT NULL DEFAULT 1,
    run_after TIMESTAMPTZ NOT NULL,
    locked_by TEXT,
    locked_until TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL,
    started_at TIMESTAMPTZ,
    completed_at TIMESTAMPTZ,
    error TEXT,
    data_json JSONB NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_feishu_publish_queue_ready ON feishu_publish_queue(status, run_after, priority DESC, created_at ASC);
  CREATE INDEX IF NOT EXISTS idx_feishu_publish_queue_owner_status ON feishu_publish_queue(owner_user_id, status, created_at ASC);
  CREATE INDEX IF NOT EXISTS idx_feishu_publish_queue_source_run_id ON feishu_publish_queue(source_run_id);

  CREATE TABLE IF NOT EXISTS distribution_check_jobs (
    id TEXT PRIMARY KEY,
    owner_user_id TEXT NOT NULL,
    status TEXT NOT NULL,
    priority INTEGER NOT NULL DEFAULT 0,
    attempts INTEGER NOT NULL DEFAULT 0,
    max_attempts INTEGER NOT NULL DEFAULT 1,
    run_after TIMESTAMPTZ NOT NULL,
    locked_by TEXT,
    locked_until TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL,
    started_at TIMESTAMPTZ,
    completed_at TIMESTAMPTZ,
    error TEXT,
    data_json JSONB NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_distribution_check_jobs_ready ON distribution_check_jobs(status, run_after, priority DESC, created_at ASC);
  CREATE INDEX IF NOT EXISTS idx_distribution_check_jobs_owner_status ON distribution_check_jobs(owner_user_id, status, created_at ASC);

  CREATE TABLE IF NOT EXISTS lark_task_launches (
    id TEXT PRIMARY KEY,
    message_id TEXT NOT NULL UNIQUE,
    chat_id TEXT NOT NULL,
    sender_id TEXT NOT NULL,
    owner_user_id TEXT,
    run_id TEXT,
    status TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL,
    error TEXT,
    data_json JSONB NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_lark_task_launches_message_id ON lark_task_launches(message_id);
  CREATE INDEX IF NOT EXISTS idx_lark_task_launches_run_id ON lark_task_launches(run_id);
  CREATE INDEX IF NOT EXISTS idx_lark_task_launches_created_at ON lark_task_launches(created_at DESC);

  CREATE TABLE IF NOT EXISTS canvas_directory_snapshots (
    id TEXT PRIMARY KEY,
    owner_user_id TEXT NOT NULL,
    root_path TEXT NOT NULL,
    scanned_at TIMESTAMPTZ NOT NULL,
    data_json JSONB NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_canvas_directory_snapshots_owner_scanned ON canvas_directory_snapshots(owner_user_id, scanned_at DESC);

  CREATE TABLE IF NOT EXISTS canvas_workflows (
    id TEXT PRIMARY KEY,
    owner_user_id TEXT NOT NULL,
    name TEXT NOT NULL,
    revision INTEGER NOT NULL,
    is_template BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMPTZ NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL,
    data_json JSONB NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_canvas_workflows_owner_updated ON canvas_workflows(owner_user_id, updated_at DESC);

  CREATE TABLE IF NOT EXISTS canvas_subtitle_presets (
    id TEXT PRIMARY KEY,
    owner_user_id TEXT NOT NULL,
    normalized_name TEXT NOT NULL,
    revision INTEGER NOT NULL,
    created_at TIMESTAMPTZ NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL,
    data_json JSONB NOT NULL,
    UNIQUE(owner_user_id, normalized_name)
  );
  CREATE INDEX IF NOT EXISTS idx_canvas_subtitle_presets_owner_updated ON canvas_subtitle_presets(owner_user_id, updated_at DESC);

  CREATE TABLE IF NOT EXISTS canvas_subtitle_transcript_cache (
    id TEXT PRIMARY KEY,
    owner_user_id TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL,
    data_json JSONB NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_canvas_subtitle_transcript_cache_owner_updated ON canvas_subtitle_transcript_cache(owner_user_id, updated_at DESC);

  CREATE TABLE IF NOT EXISTS canvas_subtitle_revisions (
    id TEXT PRIMARY KEY,
    owner_user_id TEXT NOT NULL,
    workflow_id TEXT NOT NULL,
    node_id TEXT NOT NULL,
    video_sha256 TEXT NOT NULL,
    revision INTEGER NOT NULL,
    created_at TIMESTAMPTZ NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL,
    data_json JSONB NOT NULL,
    UNIQUE(owner_user_id, workflow_id, node_id, video_sha256)
  );
  CREATE INDEX IF NOT EXISTS idx_canvas_subtitle_revisions_workflow_node ON canvas_subtitle_revisions(workflow_id, node_id, updated_at DESC);
  CREATE INDEX IF NOT EXISTS idx_canvas_subtitle_revisions_owner_video ON canvas_subtitle_revisions(owner_user_id, video_sha256, updated_at DESC);

  CREATE TABLE IF NOT EXISTS canvas_subtitle_waveform_cache (
    id TEXT PRIMARY KEY,
    owner_user_id TEXT NOT NULL,
    video_sha256 TEXT NOT NULL,
    protocol_version INTEGER NOT NULL,
    created_at TIMESTAMPTZ NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL,
    data_json JSONB NOT NULL,
    UNIQUE(owner_user_id, video_sha256, protocol_version)
  );
  CREATE INDEX IF NOT EXISTS idx_canvas_subtitle_waveform_owner_video ON canvas_subtitle_waveform_cache(owner_user_id, video_sha256, protocol_version);

  CREATE TABLE IF NOT EXISTS canvas_schedules (
    id TEXT PRIMARY KEY,
    owner_user_id TEXT NOT NULL,
    workflow_id TEXT NOT NULL,
    status TEXT NOT NULL,
    revision INTEGER NOT NULL,
    created_at TIMESTAMPTZ NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL,
    data_json JSONB NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_canvas_schedules_owner_updated ON canvas_schedules(owner_user_id, updated_at DESC);
  CREATE INDEX IF NOT EXISTS idx_canvas_schedules_status_updated ON canvas_schedules(status, updated_at ASC);
    ${canvasScheduleFavoriteSchemaSql}
    ${canvasWorkflowFavoriteSchemaSql}

  CREATE TABLE IF NOT EXISTS canvas_runs (
    id TEXT PRIMARY KEY,
    workflow_id TEXT NOT NULL,
    owner_user_id TEXT NOT NULL,
    status TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL,
    data_json JSONB NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_canvas_runs_owner_created ON canvas_runs(owner_user_id, created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_canvas_runs_workflow_created ON canvas_runs(workflow_id, created_at DESC);

  CREATE TABLE IF NOT EXISTS canvas_node_runs (
    id TEXT PRIMARY KEY,
    run_id TEXT NOT NULL,
    node_id TEXT NOT NULL,
    node_type TEXT NOT NULL,
    attempt INTEGER NOT NULL,
    status TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL,
    data_json JSONB NOT NULL,
    UNIQUE(run_id, node_id, attempt)
  );
  CREATE INDEX IF NOT EXISTS idx_canvas_node_runs_run_node ON canvas_node_runs(run_id, node_id, attempt ASC);

  CREATE TABLE IF NOT EXISTS canvas_run_queue (
    id TEXT PRIMARY KEY,
    run_id TEXT NOT NULL UNIQUE,
    status TEXT NOT NULL,
    priority INTEGER NOT NULL DEFAULT 0,
    attempts INTEGER NOT NULL DEFAULT 0,
    max_attempts INTEGER NOT NULL DEFAULT 1,
    run_after TIMESTAMPTZ NOT NULL,
    locked_by TEXT,
    locked_until TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL,
    started_at TIMESTAMPTZ,
    completed_at TIMESTAMPTZ,
    error TEXT,
    data_json JSONB NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_canvas_run_queue_ready ON canvas_run_queue(status, run_after, priority DESC, created_at ASC);

  CREATE TABLE IF NOT EXISTS library_assets (
    id TEXT PRIMARY KEY,
    owner_user_id TEXT NOT NULL,
    name TEXT NOT NULL,
    original_name TEXT NOT NULL,
    note TEXT NOT NULL DEFAULT '',
    visibility TEXT NOT NULL,
    mime_type TEXT NOT NULL,
    width INTEGER,
    height INTEGER,
    byte_size BIGINT NOT NULL,
    search_vector tsvector GENERATED ALWAYS AS (
      to_tsvector('simple', COALESCE(name, '') || ' ' || COALESCE(original_name, '') || ' ' || COALESCE(note, ''))
    ) STORED,
    sha256 TEXT NOT NULL,
    object_key TEXT NOT NULL UNIQUE,
    public_url TEXT NOT NULL,
    tagging_status TEXT NOT NULL,
    cleanup_status TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL,
    deleted_at TIMESTAMPTZ,
    data_json JSONB NOT NULL,
    UNIQUE(owner_user_id, sha256)
  );
  CREATE INDEX IF NOT EXISTS idx_library_assets_owner_created ON library_assets(owner_user_id, created_at DESC, id DESC);
  CREATE INDEX IF NOT EXISTS idx_library_assets_visibility_created ON library_assets(visibility, created_at DESC, id DESC);
  CREATE INDEX IF NOT EXISTS idx_library_assets_tagging_status ON library_assets(tagging_status, updated_at DESC);

  CREATE INDEX IF NOT EXISTS idx_library_assets_name ON library_assets(name, id);
  CREATE INDEX IF NOT EXISTS idx_library_assets_dimensions ON library_assets(width, height, byte_size, id);
  CREATE INDEX IF NOT EXISTS idx_library_assets_search ON library_assets USING GIN(search_vector);

  CREATE TABLE IF NOT EXISTS library_collections (
    id TEXT PRIMARY KEY,
    owner_user_id TEXT NOT NULL,
    visibility TEXT NOT NULL,
    kind TEXT NOT NULL,
    parent_id TEXT,
    name TEXT NOT NULL,
    relative_path TEXT,
    created_at TIMESTAMPTZ NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL,
    data_json JSONB NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_library_collections_owner_parent ON library_collections(owner_user_id, parent_id, name);
  CREATE INDEX IF NOT EXISTS idx_library_collections_visibility ON library_collections(visibility, owner_user_id, parent_id);

  CREATE TABLE IF NOT EXISTS library_collection_assets (
    collection_id TEXT NOT NULL REFERENCES library_collections(id) ON DELETE CASCADE,
    asset_id TEXT NOT NULL REFERENCES library_assets(id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ NOT NULL,
    PRIMARY KEY(collection_id, asset_id)
  );
  CREATE INDEX IF NOT EXISTS idx_library_collection_assets_asset ON library_collection_assets(asset_id, collection_id);

  CREATE TABLE IF NOT EXISTS library_asset_labels (
    asset_id TEXT NOT NULL REFERENCES library_assets(id) ON DELETE CASCADE,
    dimension TEXT NOT NULL,
    value TEXT NOT NULL,
    source TEXT NOT NULL,
    confidence DOUBLE PRECISION,
    updated_at TIMESTAMPTZ NOT NULL,
    PRIMARY KEY(asset_id, dimension, value)
  );
  CREATE INDEX IF NOT EXISTS idx_library_asset_labels_filter ON library_asset_labels(dimension, value, asset_id);
  CREATE INDEX IF NOT EXISTS idx_library_asset_labels_filter_lower ON library_asset_labels(dimension, LOWER(value), asset_id);

  CREATE TABLE IF NOT EXISTS library_smart_folders (
    id TEXT PRIMARY KEY,
    owner_user_id TEXT NOT NULL,
    visibility TEXT NOT NULL,
    name TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL,
    data_json JSONB NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_library_smart_folders_owner_name ON library_smart_folders(owner_user_id, name, id);
  CREATE INDEX IF NOT EXISTS idx_library_smart_folders_visibility ON library_smart_folders(visibility, owner_user_id, name);

  CREATE TABLE IF NOT EXISTS library_asset_favorites (
    owner_user_id TEXT NOT NULL,
    asset_id TEXT NOT NULL REFERENCES library_assets(id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ NOT NULL,
    PRIMARY KEY(owner_user_id, asset_id)
  );
  CREATE INDEX IF NOT EXISTS idx_library_asset_favorites_asset ON library_asset_favorites(asset_id, owner_user_id);

  CREATE TABLE IF NOT EXISTS library_tagging_jobs (
    id TEXT PRIMARY KEY,
    asset_id TEXT NOT NULL REFERENCES library_assets(id) ON DELETE CASCADE,
    owner_user_id TEXT NOT NULL,
    status TEXT NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    max_attempts INTEGER NOT NULL DEFAULT 3,
    run_after TIMESTAMPTZ NOT NULL,
    locked_by TEXT,
    locked_until TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL,
    started_at TIMESTAMPTZ,
    completed_at TIMESTAMPTZ,
    error TEXT,
    data_json JSONB NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_library_tagging_jobs_ready ON library_tagging_jobs(status, run_after, created_at ASC);
  CREATE INDEX IF NOT EXISTS idx_library_tagging_jobs_asset ON library_tagging_jobs(asset_id, created_at DESC);

  CREATE TABLE IF NOT EXISTS copy_library_entries (
    id TEXT PRIMARY KEY,
    owner_user_id TEXT NOT NULL,
    visibility TEXT NOT NULL,
    title TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL,
    data_json JSONB NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_copy_library_entries_owner_updated ON copy_library_entries(owner_user_id, updated_at DESC, id DESC);
  CREATE INDEX IF NOT EXISTS idx_copy_library_entries_visibility_updated ON copy_library_entries(visibility, updated_at DESC, id DESC);
`;

async function migrateLegacyJsonToPostgres() {
  const pool = getPostgresPool();
  const marker = await pool.query<{ value?: string }>("SELECT value FROM app_meta WHERE key = $1", ["legacy_json_migrated_v1"]);
  if (marker.rows[0]?.value) return;

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    if ((await postgresTableCount(client, "content_projects")) === 0) {
      const poolJson = readLegacyJson<{ projects?: ContentProject[] }>("content-pool.json");
      if (Array.isArray(poolJson?.projects)) {
        for (const project of poolJson.projects) {
          await client.query(resolvePostgresInsertSql("content_projects"), [
            project.id,
            project.normalizedQuery,
            project.query,
            project.createdAt,
            project.updatedAt,
            project.lastCrawledAt || null,
            toJson(project),
          ]);
        }
      }
    }

    if ((await postgresTableCount(client, "generated_posts")) === 0) {
      const store = readLegacyJson<{ posts?: GeneratedPost[] }>("generated-posts.json");
      if (Array.isArray(store?.posts)) {
        for (const post of store.posts) {
          await client.query(resolvePostgresInsertSql("generated_posts"), [
            post.id,
            post.sourceItemId,
            post.platform,
            post.status,
            post.createdAt || post.updatedAt,
            post.updatedAt,
            toJson(post),
          ]);
        }
      }
    }

    if ((await postgresTableCount(client, "execution_logs")) === 0) {
      const store = readLegacyJson<{ entries?: ExecutionLogEntry[] }>("execution-log.json");
      if (Array.isArray(store?.entries)) {
        for (const entry of store.entries) {
          await client.query(resolvePostgresInsertSql("execution_logs"), [
            entry.id,
            entry.scope,
            entry.action,
            entry.status,
            entry.createdAt,
            toJson(entry),
          ]);
        }
      }
    }

    await client.query(
      `
        INSERT INTO app_meta (key, value, updated_at)
        VALUES ($1, $2, $3)
        ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
      `,
      ["legacy_json_migrated_v1", "true", new Date().toISOString()],
    );
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

function migrateLegacyJsonToSqlite(db: SqliteDatabase) {
  if (getSqliteMeta(db, "legacy_json_migrated_v1")) return;

  runSqliteTransaction(db, () => {
    if (sqliteTableCount(db, "content_projects") === 0) {
      const pool = readLegacyJson<{ projects?: ContentProject[] }>("content-pool.json");
      if (Array.isArray(pool?.projects)) {
        const insert = db.prepare(`
          INSERT OR REPLACE INTO content_projects (id, normalized_query, query, created_at, updated_at, last_crawled_at, data_json)
          VALUES (?, ?, ?, ?, ?, ?, ?)
        `);
        for (const project of pool.projects) {
          insert.run(project.id, project.normalizedQuery, project.query, project.createdAt, project.updatedAt, project.lastCrawledAt || null, toJson(project));
        }
      }
    }

    if (sqliteTableCount(db, "generated_posts") === 0) {
      const store = readLegacyJson<{ posts?: GeneratedPost[] }>("generated-posts.json");
      if (Array.isArray(store?.posts)) writeGeneratedPostsRowsSqlite(db, store.posts);
    }

    if (sqliteTableCount(db, "execution_logs") === 0) {
      const store = readLegacyJson<{ entries?: ExecutionLogEntry[] }>("execution-log.json");
      if (Array.isArray(store?.entries)) writeExecutionRowsSqlite(db, store.entries);
    }

    setSqliteMeta(db, "legacy_json_migrated_v1", "true");
  });
}

function readLegacyJson<T>(fileName: string): T | undefined {
  const filePath = path.join(dataDir, fileName);
  if (!existsSync(filePath)) return undefined;
  try {
    return JSON.parse(readFileSync(filePath, "utf8")) as T;
  } catch (error) {
    throw new Error(`Legacy JSON migration failed for ${fileName}: ${error instanceof Error ? error.message : "invalid JSON"}`);
  }
}

function resolveSqliteInsertSql(table: StoreTable) {
  if (table === "content_projects") {
    return "INSERT INTO content_projects (id, normalized_query, query, created_at, updated_at, last_crawled_at, data_json) VALUES (?, ?, ?, ?, ?, ?, ?)";
  }
  if (table === "generated_posts") {
    return "INSERT INTO generated_posts (id, source_item_id, platform, status, created_at, updated_at, data_json) VALUES (?, ?, ?, ?, ?, ?, ?)";
  }
  if (table === "batch_jobs") {
    return "INSERT INTO batch_jobs (id, status, created_at, updated_at, data_json) VALUES (?, ?, ?, ?, ?)";
  }
  if (table === "execution_logs") {
    return "INSERT INTO execution_logs (id, scope, action, status, created_at, data_json) VALUES (?, ?, ?, ?, ?, ?)";
  }
  throw new Error(`Unsupported SQLite table: ${table}`);
}

function resolvePostgresInsertSql(table: StoreTable) {
  if (table === "content_projects") {
    return "INSERT INTO content_projects (id, normalized_query, query, created_at, updated_at, last_crawled_at, data_json) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)";
  }
  if (table === "generated_posts") {
    return "INSERT INTO generated_posts (id, source_item_id, platform, status, created_at, updated_at, data_json) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)";
  }
  if (table === "batch_jobs") {
    return "INSERT INTO batch_jobs (id, status, created_at, updated_at, data_json) VALUES ($1, $2, $3, $4, $5::jsonb)";
  }
  if (table === "execution_logs") {
    return "INSERT INTO execution_logs (id, scope, action, status, created_at, data_json) VALUES ($1, $2, $3, $4, $5, $6::jsonb)";
  }
  throw new Error(`Unsupported PostgreSQL table: ${table}`);
}

function writeGeneratedPostsRowsSqlite(db: SqliteDatabase, posts: GeneratedPost[]) {
  const insert = db.prepare(resolveSqliteInsertSql("generated_posts"));
  for (const post of posts) {
    insert.run(post.id, post.sourceItemId, post.platform, post.status, post.createdAt || post.updatedAt, post.updatedAt, toJson(post));
  }
}

function writeExecutionRowsSqlite(db: SqliteDatabase, entries: ExecutionLogEntry[]) {
  const insert = db.prepare(resolveSqliteInsertSql("execution_logs"));
  for (const entry of entries) {
    insert.run(entry.id, entry.scope, entry.action, entry.status, entry.createdAt, toJson(entry));
  }
}

function runSqliteTransaction(db: SqliteDatabase, operation: () => void) {
  db.exec("BEGIN IMMEDIATE");
  try {
    operation();
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

function sqliteTableCount(db: SqliteDatabase, table: StoreTable) {
  assertStoreTable(table);
  const row = db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get() as CountRow;
  return Number(row.count || 0);
}

async function postgresTableCount(client: PoolClient, table: StoreTable) {
  assertStoreTable(table);
  const result = await client.query<CountRow>(`SELECT COUNT(*)::int AS count FROM ${table}`);
  return Number(result.rows[0]?.count || 0);
}

function getSqliteMeta(db: SqliteDatabase, key: string) {
  const row = db.prepare("SELECT value FROM app_meta WHERE key = ?").get(key) as { value?: string } | undefined;
  return row?.value;
}

function setSqliteMeta(db: SqliteDatabase, key: string, value: string) {
  db.prepare(`
    INSERT INTO app_meta (key, value, updated_at)
    VALUES (?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
  `).run(key, value, new Date().toISOString());
}

function fromSimpleRunQueueRow(row: SimpleRunQueueRow): SimpleRunQueueItem {
  return {
    id: row.id,
    runId: row.run_id,
    status: row.status,
    priority: Number(row.priority || 0),
    attempts: Number(row.attempts || 0),
    maxAttempts: Number(row.max_attempts || 1),
    runAfter: normalizeDateValue(row.run_after),
    lockedBy: row.locked_by || undefined,
    lockedUntil: row.locked_until ? normalizeDateValue(row.locked_until) : undefined,
    createdAt: normalizeDateValue(row.created_at),
    updatedAt: normalizeDateValue(row.updated_at),
    startedAt: row.started_at ? normalizeDateValue(row.started_at) : undefined,
    completedAt: row.completed_at ? normalizeDateValue(row.completed_at) : undefined,
    error: row.error || undefined,
  };
}

function fromCanvasRunQueueRow(row: CanvasRunQueueRow): CanvasRunQueueItem {
  return {
    id: row.id,
    runId: row.run_id,
    status: row.status,
    priority: Number(row.priority || 0),
    attempts: Number(row.attempts || 0),
    maxAttempts: Number(row.max_attempts || 1),
    runAfter: normalizeDateValue(row.run_after),
    lockedBy: row.locked_by || undefined,
    lockedUntil: row.locked_until ? normalizeDateValue(row.locked_until) : undefined,
    createdAt: normalizeDateValue(row.created_at),
    updatedAt: normalizeDateValue(row.updated_at),
    startedAt: row.started_at ? normalizeDateValue(row.started_at) : undefined,
    completedAt: row.completed_at ? normalizeDateValue(row.completed_at) : undefined,
    error: row.error || undefined,
  };
}

function fromFeishuPublishQueueRow(row: FeishuPublishQueueRow): FeishuPublishJob {
  const data = fromJson<FeishuPublishJob>(row.data_json);
  return {
    ...data,
    id: row.id,
    ownerUserId: row.owner_user_id,
    source: row.source,
    publishMode: normalizeFeishuPublishMode(data.publishMode),
    sourceRunId: row.source_run_id || undefined,
    status: row.status,
    priority: Number(row.priority || 0),
    attempts: Number(row.attempts || 0),
    maxAttempts: Number(row.max_attempts || 1),
    runAfter: normalizeDateValue(row.run_after),
    lockedBy: row.locked_by || undefined,
    lockedUntil: row.locked_until ? normalizeDateValue(row.locked_until) : undefined,
    createdAt: normalizeDateValue(row.created_at),
    updatedAt: normalizeDateValue(row.updated_at),
    startedAt: row.started_at ? normalizeDateValue(row.started_at) : undefined,
    completedAt: row.completed_at ? normalizeDateValue(row.completed_at) : undefined,
    error: row.error || data.error,
  };
}

export async function wakeCanvasIterationRun(runId: string) {
  await ensureDatabaseReady();
  const now = new Date().toISOString();
  if (getDatabaseBackend() === "postgres") {
    await getPostgresPool().query(`UPDATE canvas_run_queue SET
      data_json = jsonb_set(data_json, '{iterationWake}', 'true'::jsonb),
      status = CASE WHEN status = 'running' THEN status ELSE 'queued' END,
      attempts = CASE WHEN status = 'running' THEN attempts ELSE 0 END,
      locked_by = CASE WHEN status = 'running' THEN locked_by ELSE NULL END,
      locked_until = CASE WHEN status = 'running' THEN locked_until ELSE NULL END,
      completed_at = NULL, error = NULL,
      run_after = $1, updated_at = $1
      WHERE run_id = $2 AND status IN ('queued', 'running', 'waiting')
        AND EXISTS (SELECT 1 FROM canvas_runs run WHERE run.id = canvas_run_queue.run_id
          AND run.status IN ('queued', 'running') AND COALESCE(run.data_json->>'iterationAdmissionPending', 'false') <> 'true')`, [now, runId]);
    return;
  }
  getSqliteDatabase().prepare(`UPDATE canvas_run_queue SET
    data_json = json_set(data_json, '$.iterationWake', json('true')),
    status = CASE WHEN status = 'running' THEN status ELSE 'queued' END,
    attempts = CASE WHEN status = 'running' THEN attempts ELSE 0 END,
    locked_by = CASE WHEN status = 'running' THEN locked_by ELSE NULL END,
    locked_until = CASE WHEN status = 'running' THEN locked_until ELSE NULL END,
    completed_at = NULL, error = NULL,
    run_after = ?, updated_at = ? WHERE run_id = ? AND status IN ('queued', 'running', 'waiting')
      AND EXISTS (SELECT 1 FROM canvas_runs run WHERE run.id = canvas_run_queue.run_id
        AND run.status IN ('queued', 'running') AND COALESCE(json_extract(run.data_json, '$.iterationAdmissionPending'), 0) <> 1)`).run(now, now, runId);
}

export async function parkCanvasIterationRun(queueId: string, workerId: string) {
  await ensureDatabaseReady();
  const now = new Date().toISOString();
  if (getDatabaseBackend() === "postgres") {
    await getPostgresPool().query(`UPDATE canvas_run_queue SET
      status = CASE WHEN data_json->>'iterationWake' = 'true' THEN 'queued' ELSE 'waiting' END,
      data_json = data_json - 'iterationWake', attempts = 0, run_after = $1,
      locked_by = NULL, locked_until = NULL, updated_at = $1
      WHERE id = $2 AND locked_by = $3 AND status = 'running'`, [now, queueId, workerId]);
    return;
  }
  getSqliteDatabase().prepare(`UPDATE canvas_run_queue SET
    status = CASE WHEN json_extract(data_json, '$.iterationWake') = 1 THEN 'queued' ELSE 'waiting' END,
    data_json = json_remove(data_json, '$.iterationWake'), attempts = 0, run_after = ?,
    locked_by = NULL, locked_until = NULL, updated_at = ?
    WHERE id = ? AND locked_by = ? AND status = 'running'`).run(now, now, queueId, workerId);
}

export async function recoverCanvasIterationRuns(options: { restoreWaiting?: boolean } = {}) {
  await ensureDatabaseReady();
  const now = new Date().toISOString();
  const restoreWaiting = options.restoreWaiting !== false;
  await recoverCanvasIterationTerminalQueues(now);
  if (getDatabaseBackend() === "postgres") {
    await getPostgresPool().query(`UPDATE canvas_run_queue queue SET status = 'queued', attempts = 0,
      run_after = $1, locked_by = NULL, locked_until = NULL, completed_at = NULL, error = NULL,
      data_json = data_json - 'iterationWake', updated_at = $1
      WHERE EXISTS (SELECT 1 FROM canvas_runs run WHERE run.id = queue.run_id AND run.status IN ('queued', 'running')
        AND COALESCE(run.data_json->>'iterationAdmissionPending', 'false') <> 'true'
        AND (($2 AND queue.status = 'waiting' AND run.data_json->>'iterationContext' IS NULL
          AND run.data_json->'graphSnapshot'->'nodes' @> '[{"type":"utility.image-iterate"}]'::jsonb)
        OR (queue.status = 'running' AND (queue.locked_until IS NULL OR queue.locked_until <= $1)
          AND (run.data_json->>'iterationContext' IS NOT NULL OR run.data_json->'graphSnapshot'->'nodes' @> '[{"type":"utility.image-iterate"}]'::jsonb))))`, [now, restoreWaiting]);
    return;
  }
  getSqliteDatabase().prepare(`UPDATE canvas_run_queue SET status = 'queued', attempts = 0,
    run_after = ?, locked_by = NULL, locked_until = NULL, completed_at = NULL, error = NULL,
    data_json = json_remove(data_json, '$.iterationWake'), updated_at = ?
    WHERE EXISTS (SELECT 1 FROM canvas_runs run WHERE run.id = canvas_run_queue.run_id AND run.status IN ('queued', 'running')
      AND COALESCE(json_extract(run.data_json, '$.iterationAdmissionPending'), 0) <> 1
      AND ((? = 1 AND canvas_run_queue.status = 'waiting' AND json_extract(run.data_json, '$.iterationContext') IS NULL
        AND EXISTS (SELECT 1 FROM json_each(run.data_json, '$.graphSnapshot.nodes') node WHERE json_extract(node.value, '$.type') = 'utility.image-iterate'))
      OR (canvas_run_queue.status = 'running' AND (canvas_run_queue.locked_until IS NULL OR canvas_run_queue.locked_until <= ?)
        AND (json_extract(run.data_json, '$.iterationContext') IS NOT NULL OR EXISTS (
          SELECT 1 FROM json_each(run.data_json, '$.graphSnapshot.nodes') node WHERE json_extract(node.value, '$.type') = 'utility.image-iterate')))))`).run(now, now, Number(restoreWaiting), now);
}

async function recoverCanvasIterationTerminalQueues(now: string) {
  if (getDatabaseBackend() === "postgres") {
    await getPostgresPool().query(`WITH finished AS (
      UPDATE canvas_run_queue queue SET status = CASE WHEN child.status = 'partial' THEN 'failed' ELSE child.status END,
        locked_by = NULL, locked_until = NULL,
        completed_at = COALESCE((child.data_json->>'completedAt')::timestamptz, $1::timestamptz), updated_at = $1,
        error = child.data_json->>'error', data_json = queue.data_json - 'iterationWake'
      FROM canvas_runs child WHERE child.id = queue.run_id
        AND queue.status = 'running' AND (queue.locked_until IS NULL OR queue.locked_until <= $1)
        AND child.status IN ('completed', 'partial', 'failed', 'cancelled')
        AND child.data_json->>'iterationContext' IS NOT NULL
      RETURNING queue.run_id
    ) ${canvasIterationParentWakePostgresSql("$1")}`, [now]);
    return;
  }
  const db = getSqliteDatabase();
  runSqliteTransaction(db, () => {
    const finished = db.prepare(`UPDATE canvas_run_queue SET
      status = (SELECT CASE WHEN child.status = 'partial' THEN 'failed' ELSE child.status END FROM canvas_runs child WHERE child.id = canvas_run_queue.run_id),
      locked_by = NULL, locked_until = NULL,
      completed_at = COALESCE((SELECT json_extract(child.data_json, '$.completedAt') FROM canvas_runs child WHERE child.id = canvas_run_queue.run_id), ?),
      updated_at = ?, error = (SELECT json_extract(child.data_json, '$.error') FROM canvas_runs child WHERE child.id = canvas_run_queue.run_id),
      data_json = json_remove(data_json, '$.iterationWake')
      WHERE status = 'running' AND (locked_until IS NULL OR locked_until <= ?)
        AND EXISTS (SELECT 1 FROM canvas_runs child WHERE child.id = canvas_run_queue.run_id
          AND child.status IN ('completed', 'partial', 'failed', 'cancelled')
          AND json_extract(child.data_json, '$.iterationContext') IS NOT NULL)
      RETURNING run_id`).all(now, now, now) as Array<{ run_id: string }>;
    for (const child of finished) wakeCanvasIterationParentSqlite(db, child.run_id, now);
  });
}

export async function holdCanvasIterationItemQueue(runId: string) {
  await ensureDatabaseReady();
  const now = new Date().toISOString();
  if (getDatabaseBackend() === "postgres") {
    await getPostgresPool().query(`UPDATE canvas_run_queue SET status = 'waiting', attempts = 0, completed_at = NULL, error = NULL,
      locked_by = NULL, locked_until = NULL, data_json = data_json - 'iterationWake', updated_at = $1
      WHERE run_id = $2 AND status IN ('completed', 'failed', 'cancelled')
        AND EXISTS (SELECT 1 FROM canvas_runs run WHERE run.id = canvas_run_queue.run_id AND run.data_json->>'iterationContext' IS NOT NULL)`, [now, runId]);
    return;
  }
  getSqliteDatabase().prepare(`UPDATE canvas_run_queue SET status = 'waiting', attempts = 0, completed_at = NULL, error = NULL,
    locked_by = NULL, locked_until = NULL, data_json = json_remove(data_json, '$.iterationWake'), updated_at = ?
    WHERE run_id = ? AND status IN ('completed', 'failed', 'cancelled')
      AND EXISTS (SELECT 1 FROM canvas_runs run WHERE run.id = canvas_run_queue.run_id AND json_extract(run.data_json, '$.iterationContext') IS NOT NULL)`).run(now, runId);
}

export function legacyLibraryRootId(ownerUserId: string, role: "reference" | "vehicle") {
  return `library-collection-legacy-${role}-${createHash("sha256").update(ownerUserId).digest("hex").slice(0, 20)}`;
}

function prepareUnifiedLibrarySqliteColumns(db: SqliteDatabase) {
  if (!sqliteTableExists(db, "library_assets")) return;
  const additions = [
    ["name", "TEXT"], ["original_name", "TEXT"], ["note", "TEXT NOT NULL DEFAULT ''"],
    ["mime_type", "TEXT"], ["width", "INTEGER"], ["height", "INTEGER"], ["byte_size", "INTEGER"],
  ] as const;
  for (const [name, type] of additions) if (!sqliteColumnExists(db, "library_assets", name)) db.exec(`ALTER TABLE library_assets ADD COLUMN ${name} ${type}`);
  if (sqliteTableExists(db, "library_collections")) {
    if (!sqliteColumnExists(db, "library_collections", "visibility")) db.exec("ALTER TABLE library_collections ADD COLUMN visibility TEXT NOT NULL DEFAULT 'private'");
    if (!sqliteColumnExists(db, "library_collections", "kind")) db.exec("ALTER TABLE library_collections ADD COLUMN kind TEXT NOT NULL DEFAULT 'folder'");
  }
}

async function prepareUnifiedLibraryPostgresColumns() {
  const pool = getPostgresPool();
  const exists = await pool.query<{ exists: boolean }>("SELECT to_regclass('public.library_assets') IS NOT NULL AS exists");
  if (!exists.rows[0]?.exists) return;
  await pool.query(`
    ALTER TABLE library_assets ADD COLUMN IF NOT EXISTS name TEXT;
    ALTER TABLE library_assets ADD COLUMN IF NOT EXISTS original_name TEXT;
    ALTER TABLE library_assets ADD COLUMN IF NOT EXISTS note TEXT NOT NULL DEFAULT '';
    ALTER TABLE library_assets ADD COLUMN IF NOT EXISTS mime_type TEXT;
    ALTER TABLE library_assets ADD COLUMN IF NOT EXISTS width INTEGER;
    ALTER TABLE library_assets ADD COLUMN IF NOT EXISTS height INTEGER;
    ALTER TABLE library_assets ADD COLUMN IF NOT EXISTS byte_size BIGINT;
    ALTER TABLE library_assets ADD COLUMN IF NOT EXISTS search_vector tsvector GENERATED ALWAYS AS (
      to_tsvector('simple', COALESCE(name, '') || ' ' || COALESCE(original_name, '') || ' ' || COALESCE(note, ''))
    ) STORED;
    ALTER TABLE library_collections ADD COLUMN IF NOT EXISTS visibility TEXT NOT NULL DEFAULT 'private';
    ALTER TABLE library_collections ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'folder';
  `);
}

function migrateUnifiedLibrarySqlite(db: SqliteDatabase) {
  if (getSqliteMeta(db, "unified_library_v1")) return;
  runSqliteTransaction(db, () => {
    if (sqliteTableExists(db, "library_asset_roles") && sqliteColumnExists(db, "library_collections", "role")) {
      const owners = db.prepare(
        `SELECT DISTINCT a.owner_user_id owner_user_id, r.role role, a.data_json data_json FROM library_asset_roles r JOIN library_assets a ON a.id=r.asset_id
         UNION SELECT DISTINCT owner_user_id, role, data_json FROM library_collections`,
      ).all() as Array<{ owner_user_id: string; role: "reference" | "vehicle"; data_json: unknown }>;
      const insertRoot = db.prepare(
        `INSERT INTO library_collections (id, owner_user_id, role, visibility, kind, parent_id, name, relative_path, created_at, updated_at, data_json)
         VALUES (?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING`,
      );
      const ownersById = new Map<string, string>();
      for (const row of owners) {
        const stored = safeJsonRecord(row.data_json);
        if (!ownersById.has(row.owner_user_id)) ownersById.set(row.owner_user_id, String(stored.ownerDisplayName || row.owner_user_id));
      }
      for (const [ownerUserId, ownerDisplayName] of ownersById) for (const role of ["reference", "vehicle"] as const) {
        const id = legacyLibraryRootId(ownerUserId, role);
        const now = new Date().toISOString();
        const collection: LibraryCollection = {
          id, ownerUserId, ownerDisplayName,
          visibility: "private", kind: "folder", name: role === "reference" ? "参考图库" : "车型库",
          relativePath: role === "reference" ? "参考图库" : "车型库", createdAt: now, updatedAt: now,
        };
        insertRoot.run(id, ownerUserId, role, "private", "folder", null, collection.name, collection.relativePath, now, now, toJson(collection));
        setSqliteMeta(db, `unified_library_root:${ownerUserId}:${role}`, id);
        db.prepare(`INSERT INTO library_collection_assets (collection_id, asset_id, created_at)
          SELECT ?, r.asset_id, ? FROM library_asset_roles r
          JOIN library_assets a ON a.id=r.asset_id
          WHERE r.role=? AND a.owner_user_id=? ON CONFLICT DO NOTHING`).run(id, now, role, ownerUserId);
        db.prepare("UPDATE library_collections SET parent_id=? WHERE owner_user_id=? AND role=? AND parent_id IS NULL AND id<>?")
          .run(id, ownerUserId, role, id);
      }
      db.exec("DROP INDEX IF EXISTS idx_library_asset_roles_role; DROP TABLE library_asset_roles; DROP INDEX IF EXISTS idx_library_collections_owner_role;");
      db.exec("ALTER TABLE library_collections DROP COLUMN role");
    }
    normalizeUnifiedLibrarySqliteRows(db);
    migrateLegacyLibraryJsonSqlite(db);
    setSqliteMeta(db, "unified_library_v1", new Date().toISOString());
  });
}

async function migrateUnifiedLibraryPostgres() {
  const pool = getPostgresPool();
  const marker = await pool.query<{ value?: string }>("SELECT value FROM app_meta WHERE key=$1", ["unified_library_v1"]);
  if (marker.rows[0]?.value) return;
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const legacy = await client.query<{ exists: boolean }>("SELECT to_regclass('public.library_asset_roles') IS NOT NULL AS exists");
    const roleColumn = await client.query<{ exists: boolean }>("SELECT EXISTS(SELECT 1 FROM information_schema.columns WHERE table_name='library_collections' AND column_name='role') AS exists");
    if (legacy.rows[0]?.exists && roleColumn.rows[0]?.exists) {
      const owners = await client.query<{ owner_user_id: string; role: "reference" | "vehicle"; data_json: unknown }>(
        `SELECT DISTINCT a.owner_user_id, r.role, a.data_json FROM library_asset_roles r JOIN library_assets a ON a.id=r.asset_id
         UNION SELECT DISTINCT owner_user_id, role, data_json FROM library_collections`,
      );
      const ownersById = new Map<string, string>();
      for (const row of owners.rows) {
        const stored = safeJsonRecord(row.data_json);
        if (!ownersById.has(row.owner_user_id)) ownersById.set(row.owner_user_id, String(stored.ownerDisplayName || row.owner_user_id));
      }
      for (const [ownerUserId, ownerDisplayName] of ownersById) for (const role of ["reference", "vehicle"] as const) {
        const id = legacyLibraryRootId(ownerUserId, role);
        const now = new Date().toISOString();
        const collection: LibraryCollection = {
          id, ownerUserId, ownerDisplayName,
          visibility: "private", kind: "folder", name: role === "reference" ? "参考图库" : "车型库",
          relativePath: role === "reference" ? "参考图库" : "车型库", createdAt: now, updatedAt: now,
        };
        await client.query(
          `INSERT INTO library_collections (id, owner_user_id, role, visibility, kind, parent_id, name, relative_path, created_at, updated_at, data_json)
           VALUES ($1,$2,$3,$4,$5,NULL,$6,$7,$8,$8,$9::jsonb) ON CONFLICT(id) DO NOTHING`,
          [id, ownerUserId, role, "private", "folder", collection.name, collection.relativePath, now, toJson(collection)],
        );
        await client.query(
          `INSERT INTO app_meta (key,value,updated_at) VALUES ($1,$2,$3)
           ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at`,
          [`unified_library_root:${ownerUserId}:${role}`, id, now],
        );
        await client.query(`INSERT INTO library_collection_assets (collection_id, asset_id, created_at)
          SELECT $1, r.asset_id, $2 FROM library_asset_roles r
          JOIN library_assets a ON a.id=r.asset_id
          WHERE r.role=$3 AND a.owner_user_id=$4 ON CONFLICT DO NOTHING`, [id, now, role, ownerUserId]);
        await client.query("UPDATE library_collections SET parent_id=$1 WHERE owner_user_id=$2 AND role=$3 AND parent_id IS NULL AND id<>$1", [id, ownerUserId, role]);
      }
      await client.query("DROP INDEX IF EXISTS idx_library_asset_roles_role; DROP TABLE library_asset_roles; DROP INDEX IF EXISTS idx_library_collections_owner_role; ALTER TABLE library_collections DROP COLUMN role");
    }
    await normalizeUnifiedLibraryPostgresRows(client);
    await migrateLegacyLibraryJsonPostgres(client);
    const completedAt = new Date().toISOString();
    await client.query(
      `INSERT INTO app_meta (key,value,updated_at) VALUES ($1,$2,$3)
       ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at`,
      ["unified_library_v1", completedAt, completedAt],
    );
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

function sqliteTableExists(db: SqliteDatabase, table: string) {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table));
}

function sqliteColumnExists(db: SqliteDatabase, table: string, column: string) {
  return (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).some((row) => row.name === column);
}

function safeJsonRecord(value: unknown): Record<string, unknown> {
  try {
    const parsed = typeof value === "string" ? JSON.parse(value) : value;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
  } catch {
    return {};
  }
}

function normalizeUnifiedLibrarySqliteRows(db: SqliteDatabase) {
  const assets = db.prepare("SELECT id, data_json FROM library_assets").all() as Array<{ id: string; data_json: unknown }>;
  const updateAsset = db.prepare(
    `UPDATE library_assets SET name=?, original_name=?, note=?, mime_type=?, width=?, height=?, byte_size=?, tagging_status=?, data_json=? WHERE id=?`,
  );
  const deleteLabels = db.prepare("DELETE FROM library_asset_labels WHERE asset_id=?");
  const insertLabel = db.prepare(
    "INSERT INTO library_asset_labels (asset_id, dimension, value, source, confidence, updated_at) VALUES (?,?,?,?,?,?) ON CONFLICT(asset_id, dimension, value) DO UPDATE SET source=excluded.source, confidence=excluded.confidence, updated_at=excluded.updated_at",
  );
  for (const row of assets) {
    const stored = safeJsonRecord(row.data_json);
    const { roles: _roles, roleAddedAt: _roleAddedAt, collectionIds: _collectionIds, ...data } = stored;
    const taggingStatus = typeof data.taggingStatus === "string" ? data.taggingStatus : "idle";
    data.note = typeof data.note === "string" ? data.note : "";
    data.taggingStatus = taggingStatus;
    updateAsset.run(
      String(data.name || ""), String(data.originalName || data.name || ""), data.note,
      String(data.mimeType || ""), numberOrNull(data.width), numberOrNull(data.height), Number(data.byteSize || 0),
      taggingStatus, toJson(data), row.id,
    );
    deleteLabels.run(row.id);
    for (const label of flattenLibraryAssetLabels(data as LibraryAsset)) {
      insertLabel.run(row.id, label.dimension, label.value, label.source, label.confidence ?? null, String(data.updatedAt || new Date().toISOString()));
    }
  }
  normalizeUnifiedCollectionRows(
    db.prepare("SELECT id, owner_user_id, visibility, kind, parent_id, name, relative_path, created_at, updated_at, data_json FROM library_collections").all() as UnifiedCollectionRow[],
    (collection, row) => db.prepare(
      "UPDATE library_collections SET visibility=?, kind=?, parent_id=?, relative_path=?, data_json=? WHERE id=?",
    ).run(collection.visibility, collection.kind, collection.parentId || null, collection.relativePath || null, toJson(collection), row.id),
  );
}

async function normalizeUnifiedLibraryPostgresRows(client: PoolClient) {
  const assets = await client.query<{ id: string; data_json: unknown }>("SELECT id, data_json FROM library_assets");
  for (const row of assets.rows) {
    const stored = safeJsonRecord(row.data_json);
    const { roles: _roles, roleAddedAt: _roleAddedAt, collectionIds: _collectionIds, ...data } = stored;
    const taggingStatus = typeof data.taggingStatus === "string" ? data.taggingStatus : "idle";
    data.note = typeof data.note === "string" ? data.note : "";
    data.taggingStatus = taggingStatus;
    await client.query(
      `UPDATE library_assets SET name=$1, original_name=$2, note=$3, mime_type=$4, width=$5, height=$6,
       byte_size=$7, tagging_status=$8, data_json=$9::jsonb WHERE id=$10`,
      [String(data.name || ""), String(data.originalName || data.name || ""), data.note, String(data.mimeType || ""),
        numberOrNull(data.width), numberOrNull(data.height), Number(data.byteSize || 0), taggingStatus, toJson(data), row.id],
    );
    await client.query("DELETE FROM library_asset_labels WHERE asset_id=$1", [row.id]);
    for (const label of flattenLibraryAssetLabels(data as LibraryAsset)) {
      await client.query(
        `INSERT INTO library_asset_labels (asset_id, dimension, value, source, confidence, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT(asset_id, dimension, value)
         DO UPDATE SET source=excluded.source, confidence=excluded.confidence, updated_at=excluded.updated_at`,
        [row.id, label.dimension, label.value, label.source, label.confidence ?? null, String(data.updatedAt || new Date().toISOString())],
      );
    }
  }
  const collections = await client.query<UnifiedCollectionRow>(
    "SELECT id, owner_user_id, visibility, kind, parent_id, name, relative_path, created_at, updated_at, data_json FROM library_collections",
  );
  const updates: Array<{ collection: LibraryCollection; row: UnifiedCollectionRow }> = [];
  normalizeUnifiedCollectionRows(collections.rows, (collection, row) => updates.push({ collection, row }));
  for (const { collection, row } of updates) await client.query(
    "UPDATE library_collections SET visibility=$1, kind=$2, parent_id=$3, relative_path=$4, data_json=$5::jsonb WHERE id=$6",
    [collection.visibility, collection.kind, collection.parentId || null, collection.relativePath || null, toJson(collection), row.id],
  );
}

type UnifiedCollectionRow = {
  id: string;
  owner_user_id: string;
  visibility: string;
  kind: string;
  parent_id?: string | null;
  name: string;
  relative_path?: string | null;
  created_at: string | Date;
  updated_at: string | Date;
  data_json: unknown;
};

function normalizeUnifiedCollectionRows(rows: UnifiedCollectionRow[], save: (collection: LibraryCollection, row: UnifiedCollectionRow) => void) {
  const byId = new Map(rows.map((row) => [row.id, row]));
  const pathFor = (row: UnifiedCollectionRow, seen = new Set<string>()): string => {
    if (!row.parent_id || seen.has(row.id)) return row.name;
    seen.add(row.id);
    const parent = byId.get(row.parent_id);
    return parent ? `${pathFor(parent, seen)}/${row.name}` : row.name;
  };
  for (const row of rows) {
    const stored = safeJsonRecord(row.data_json);
    const collection: LibraryCollection = {
      id: row.id,
      ownerUserId: row.owner_user_id,
      ownerDisplayName: String(stored.ownerDisplayName || row.owner_user_id),
      visibility: row.visibility === "team" ? "team" : "private",
      kind: "folder",
      name: row.name,
      parentId: row.parent_id || undefined,
      relativePath: pathFor(row),
      createdAt: normalizeDateValue(row.created_at),
      updatedAt: normalizeDateValue(row.updated_at),
    };
    save(collection, row);
  }
}

function migrateLegacyLibraryJsonSqlite(db: SqliteDatabase) {
  for (const table of ["canvas_workflows", "canvas_schedules"] as const) {
    if (!sqliteTableExists(db, table)) continue;
    const rows = db.prepare(`SELECT id, owner_user_id, data_json FROM ${table}`).all() as Array<{ id: string; owner_user_id: string; data_json: unknown }>;
    const update = db.prepare(`UPDATE ${table} SET data_json=? WHERE id=?`);
    for (const row of rows) {
      const migrated = migrateLegacyLibraryValue(safeJsonRecord(row.data_json), row.owner_user_id);
      if (migrated.changed) update.run(toJson(migrated.value), row.id);
    }
  }
}

async function migrateLegacyLibraryJsonPostgres(client: PoolClient) {
  for (const table of ["canvas_workflows", "canvas_schedules"] as const) {
    const rows = await client.query<{ id: string; owner_user_id: string; data_json: unknown }>(`SELECT id, owner_user_id, data_json FROM ${table}`);
    for (const row of rows.rows) {
      const migrated = migrateLegacyLibraryValue(safeJsonRecord(row.data_json), row.owner_user_id);
      if (migrated.changed) await client.query(`UPDATE ${table} SET data_json=$1::jsonb WHERE id=$2`, [toJson(migrated.value), row.id]);
    }
  }
}

function migrateLegacyLibraryValue(value: unknown, ownerUserId: string): { value: unknown; changed: boolean } {
  let changed = false;
  const visit = (current: unknown): unknown => {
    if (Array.isArray(current)) return current.map(visit);
    if (!current || typeof current !== "object") return current;
    const record = current as Record<string, unknown>;
    const next: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(record)) {
      if (record.mode === "library-filter" && key === "role" && (item === "reference" || item === "vehicle")) {
        changed = true;
        continue;
      }
      next[key] = visit(item);
    }
    if (record.mode === "library-filter" && (record.role === "reference" || record.role === "vehicle")) {
      const filter = safeJsonRecord(next.filter);
      if (!filter.collectionId) filter.collectionId = legacyLibraryRootId(ownerUserId, record.role);
      filter.includeDescendants = true;
      next.filter = filter;
      changed = true;
    }
    return next;
  };
  return { value: visit(value), changed };
}

function numberOrNull(value: unknown) {
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

export async function listCanvasSubtitlePresetsFromDb() {
  await ensureDatabaseReady();
  if (getDatabaseBackend() === "postgres") {
    const result = await getPostgresPool().query<JsonRow>("SELECT data_json FROM canvas_subtitle_presets ORDER BY updated_at DESC");
    return result.rows.map((row) => fromJson<CanvasSubtitlePreset>(row.data_json));
  }
  return (getSqliteDatabase().prepare("SELECT data_json FROM canvas_subtitle_presets ORDER BY updated_at DESC").all() as JsonRow[])
    .map((row) => fromJson<CanvasSubtitlePreset>(row.data_json));
}

export async function getCanvasSubtitlePresetFromDb(presetId: string) {
  await ensureDatabaseReady();
  if (getDatabaseBackend() === "postgres") {
    const result = await getPostgresPool().query<JsonRow>("SELECT data_json FROM canvas_subtitle_presets WHERE id = $1", [presetId]);
    return result.rows[0] ? fromJson<CanvasSubtitlePreset>(result.rows[0].data_json) : undefined;
  }
  const row = getSqliteDatabase().prepare("SELECT data_json FROM canvas_subtitle_presets WHERE id = ?").get(presetId) as JsonRow | undefined;
  return row ? fromJson<CanvasSubtitlePreset>(row.data_json) : undefined;
}

export async function createCanvasSubtitlePresetInDb(preset: CanvasSubtitlePreset) {
  await ensureDatabaseReady();
  if (getDatabaseBackend() === "postgres") {
    await getPostgresPool().query(
      `INSERT INTO canvas_subtitle_presets (id, owner_user_id, normalized_name, revision, created_at, updated_at, data_json)
       VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)`,
      [preset.id, preset.ownerUserId, preset.normalizedName, preset.revision, preset.createdAt, preset.updatedAt, toJson(preset)],
    );
  } else {
    getSqliteDatabase().prepare(
      `INSERT INTO canvas_subtitle_presets (id, owner_user_id, normalized_name, revision, created_at, updated_at, data_json)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(preset.id, preset.ownerUserId, preset.normalizedName, preset.revision, preset.createdAt, preset.updatedAt, toJson(preset));
  }
  return preset;
}

export async function updateCanvasSubtitlePresetInDb(preset: CanvasSubtitlePreset, expectedRevision: number) {
  await ensureDatabaseReady();
  if (getDatabaseBackend() === "postgres") {
    const result = await getPostgresPool().query(
      `UPDATE canvas_subtitle_presets SET owner_user_id = $1, normalized_name = $2, revision = $3, updated_at = $4, data_json = $5::jsonb
       WHERE id = $6 AND revision = $7`,
      [preset.ownerUserId, preset.normalizedName, preset.revision, preset.updatedAt, toJson(preset), preset.id, expectedRevision],
    );
    return Number(result.rowCount || 0) === 1;
  }
  const result = getSqliteDatabase().prepare(
    `UPDATE canvas_subtitle_presets SET owner_user_id = ?, normalized_name = ?, revision = ?, updated_at = ?, data_json = ?
     WHERE id = ? AND revision = ?`,
  ).run(preset.ownerUserId, preset.normalizedName, preset.revision, preset.updatedAt, toJson(preset), preset.id, expectedRevision) as { changes?: number };
  return Number(result.changes || 0) === 1;
}

export async function deleteCanvasSubtitlePresetFromDb(presetId: string, expectedRevision: number) {
  await ensureDatabaseReady();
  if (getDatabaseBackend() === "postgres") {
    const result = await getPostgresPool().query("DELETE FROM canvas_subtitle_presets WHERE id = $1 AND revision = $2", [presetId, expectedRevision]);
    return Number(result.rowCount || 0) === 1;
  }
  const result = getSqliteDatabase().prepare("DELETE FROM canvas_subtitle_presets WHERE id = ? AND revision = ?").run(presetId, expectedRevision) as { changes?: number };
  return Number(result.changes || 0) === 1;
}

export async function getCanvasSubtitleTranscriptCacheFromDb(cacheId: string) {
  await ensureDatabaseReady();
  if (getDatabaseBackend() === "postgres") {
    const result = await getPostgresPool().query<JsonRow>("SELECT data_json FROM canvas_subtitle_transcript_cache WHERE id = $1", [cacheId]);
    return result.rows[0] ? fromJson<CanvasSubtitleTranscriptCacheEntry>(result.rows[0].data_json) : undefined;
  }
  const row = getSqliteDatabase().prepare("SELECT data_json FROM canvas_subtitle_transcript_cache WHERE id = ?").get(cacheId) as JsonRow | undefined;
  return row ? fromJson<CanvasSubtitleTranscriptCacheEntry>(row.data_json) : undefined;
}

export async function saveCanvasSubtitleTranscriptCacheToDb(entry: CanvasSubtitleTranscriptCacheEntry) {
  await ensureDatabaseReady();
  if (getDatabaseBackend() === "postgres") {
    await getPostgresPool().query(
      `INSERT INTO canvas_subtitle_transcript_cache (id, owner_user_id, created_at, updated_at, data_json)
       VALUES ($1, $2, $3, $4, $5::jsonb)
       ON CONFLICT(id) DO UPDATE SET updated_at = excluded.updated_at, data_json = excluded.data_json`,
      [entry.id, entry.ownerUserId, entry.createdAt, entry.updatedAt, toJson(entry)],
    );
  } else {
    getSqliteDatabase().prepare(
      `INSERT INTO canvas_subtitle_transcript_cache (id, owner_user_id, created_at, updated_at, data_json)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET updated_at = excluded.updated_at, data_json = excluded.data_json`,
    ).run(entry.id, entry.ownerUserId, entry.createdAt, entry.updatedAt, toJson(entry));
  }
  return entry;
}

export async function getCanvasSubtitleRevisionFromDb(revisionId: string) {
  await ensureDatabaseReady();
  if (getDatabaseBackend() === "postgres") {
    const result = await getPostgresPool().query<JsonRow>("SELECT data_json FROM canvas_subtitle_revisions WHERE id = $1", [revisionId]);
    return result.rows[0] ? fromJson<CanvasSubtitleRevision>(result.rows[0].data_json) : undefined;
  }
  const row = getSqliteDatabase().prepare("SELECT data_json FROM canvas_subtitle_revisions WHERE id = ?").get(revisionId) as JsonRow | undefined;
  return row ? fromJson<CanvasSubtitleRevision>(row.data_json) : undefined;
}

export async function getCanvasSubtitleRevisionByKeyFromDb(ownerUserId: string, workflowId: string, nodeId: string, videoSha256: string) {
  await ensureDatabaseReady();
  if (getDatabaseBackend() === "postgres") {
    const result = await getPostgresPool().query<JsonRow>(
      "SELECT data_json FROM canvas_subtitle_revisions WHERE owner_user_id = $1 AND workflow_id = $2 AND node_id = $3 AND video_sha256 = $4",
      [ownerUserId, workflowId, nodeId, videoSha256],
    );
    return result.rows[0] ? fromJson<CanvasSubtitleRevision>(result.rows[0].data_json) : undefined;
  }
  const row = getSqliteDatabase().prepare(
    "SELECT data_json FROM canvas_subtitle_revisions WHERE owner_user_id = ? AND workflow_id = ? AND node_id = ? AND video_sha256 = ?",
  ).get(ownerUserId, workflowId, nodeId, videoSha256) as JsonRow | undefined;
  return row ? fromJson<CanvasSubtitleRevision>(row.data_json) : undefined;
}

export async function createCanvasSubtitleRevisionInDb(revision: CanvasSubtitleRevision) {
  await ensureDatabaseReady();
  if (getDatabaseBackend() === "postgres") {
    const result = await getPostgresPool().query(
      `INSERT INTO canvas_subtitle_revisions (id, owner_user_id, workflow_id, node_id, video_sha256, revision, created_at, updated_at, data_json)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb) ON CONFLICT(owner_user_id, workflow_id, node_id, video_sha256) DO NOTHING`,
      [revision.id, revision.ownerUserId, revision.workflowId, revision.nodeId, revision.videoSha256, revision.revision, revision.createdAt, revision.updatedAt, toJson(revision)],
    );
    return Number(result.rowCount || 0) === 1;
  }
  const result = getSqliteDatabase().prepare(
    `INSERT INTO canvas_subtitle_revisions (id, owner_user_id, workflow_id, node_id, video_sha256, revision, created_at, updated_at, data_json)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(owner_user_id, workflow_id, node_id, video_sha256) DO NOTHING`,
  ).run(revision.id, revision.ownerUserId, revision.workflowId, revision.nodeId, revision.videoSha256, revision.revision, revision.createdAt, revision.updatedAt, toJson(revision)) as { changes?: number };
  return Number(result.changes || 0) === 1;
}

export async function updateCanvasSubtitleRevisionInDb(revision: CanvasSubtitleRevision, expectedRevision: number) {
  await ensureDatabaseReady();
  if (getDatabaseBackend() === "postgres") {
    const result = await getPostgresPool().query(
      `UPDATE canvas_subtitle_revisions SET revision = $1, updated_at = $2, data_json = $3::jsonb
       WHERE id = $4 AND owner_user_id = $5 AND revision = $6`,
      [revision.revision, revision.updatedAt, toJson(revision), revision.id, revision.ownerUserId, expectedRevision],
    );
    return Number(result.rowCount || 0) === 1;
  }
  const result = getSqliteDatabase().prepare(
    `UPDATE canvas_subtitle_revisions SET revision = ?, updated_at = ?, data_json = ?
     WHERE id = ? AND owner_user_id = ? AND revision = ?`,
  ).run(revision.revision, revision.updatedAt, toJson(revision), revision.id, revision.ownerUserId, expectedRevision) as { changes?: number };
  return Number(result.changes || 0) === 1;
}

export async function getCanvasSubtitleWaveformFromDb(cacheId: string) {
  await ensureDatabaseReady();
  if (getDatabaseBackend() === "postgres") {
    const result = await getPostgresPool().query<JsonRow>("SELECT data_json FROM canvas_subtitle_waveform_cache WHERE id = $1", [cacheId]);
    return result.rows[0] ? fromJson<CanvasSubtitleWaveform>(result.rows[0].data_json) : undefined;
  }
  const row = getSqliteDatabase().prepare("SELECT data_json FROM canvas_subtitle_waveform_cache WHERE id = ?").get(cacheId) as JsonRow | undefined;
  return row ? fromJson<CanvasSubtitleWaveform>(row.data_json) : undefined;
}

export async function saveCanvasSubtitleWaveformToDb(cacheId: string, waveform: CanvasSubtitleWaveform) {
  await ensureDatabaseReady();
  if (getDatabaseBackend() === "postgres") {
    await getPostgresPool().query(
      `INSERT INTO canvas_subtitle_waveform_cache (id, owner_user_id, video_sha256, protocol_version, created_at, updated_at, data_json)
       VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)
       ON CONFLICT(id) DO UPDATE SET updated_at = excluded.updated_at, data_json = excluded.data_json`,
      [cacheId, waveform.ownerUserId, waveform.videoSha256, waveform.protocolVersion, waveform.createdAt, waveform.updatedAt, toJson(waveform)],
    );
  } else {
    getSqliteDatabase().prepare(
      `INSERT INTO canvas_subtitle_waveform_cache (id, owner_user_id, video_sha256, protocol_version, created_at, updated_at, data_json)
       VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET updated_at = excluded.updated_at, data_json = excluded.data_json`,
    ).run(cacheId, waveform.ownerUserId, waveform.videoSha256, waveform.protocolVersion, waveform.createdAt, waveform.updatedAt, toJson(waveform));
  }
  return waveform;
}

function normalizeStoredSimpleRun(run: SimpleRun): SimpleRun {
  return {
    ...run,
    input: {
      ...run.input,
      feishuPublishMode: normalizeFeishuPublishMode(run.input.feishuPublishMode),
    },
  };
}

function fromDistributionCheckJobRow(row: DistributionCheckJobRow): DistributionCheckJob {
  const data = fromJson<DistributionCheckJob>(row.data_json);
  return {
    ...data,
    id: row.id,
    ownerUserId: row.owner_user_id,
    status: row.status,
    priority: Number(row.priority || 0),
    attempts: Number(row.attempts || 0),
    maxAttempts: Number(row.max_attempts || 1),
    runAfter: normalizeDateValue(row.run_after),
    lockedBy: row.locked_by || undefined,
    lockedUntil: row.locked_until ? normalizeDateValue(row.locked_until) : undefined,
    createdAt: normalizeDateValue(row.created_at),
    updatedAt: normalizeDateValue(row.updated_at),
    startedAt: row.started_at ? normalizeDateValue(row.started_at) : undefined,
    completedAt: row.completed_at ? normalizeDateValue(row.completed_at) : undefined,
    error: row.error || data.error,
  };
}

function fromImageGenerationQueueRow(row: ImageGenerationQueueRow): ImageGenerationQueueJob {
  const data = fromJson<ImageGenerationQueueJob>(row.data_json);
  return {
    ...data,
    id: row.id,
    provider: row.provider,
    status: row.status,
    priority: Number(row.priority || 0),
    attempts: Number(row.attempts || 0),
    maxAttempts: Number(row.max_attempts || 1),
    runAfter: normalizeDateValue(row.run_after),
    lockedBy: row.locked_by || undefined,
    lockedUntil: row.locked_until ? normalizeDateValue(row.locked_until) : undefined,
    createdAt: normalizeDateValue(row.created_at),
    updatedAt: normalizeDateValue(row.updated_at),
    startedAt: row.started_at ? normalizeDateValue(row.started_at) : undefined,
    completedAt: row.completed_at ? normalizeDateValue(row.completed_at) : undefined,
    error: row.error || data.error,
  };
}

function fromLarkTaskLaunchRow(row: LarkTaskLaunchRow): LarkTaskLaunch {
  const data = fromJson<Partial<LarkTaskLaunch>>(row.data_json);
  return {
    ...data,
    id: row.id,
    messageId: row.message_id,
    chatId: row.chat_id,
    senderId: row.sender_id,
    ownerUserId: row.owner_user_id || data.ownerUserId,
    runId: row.run_id || data.runId,
    status: row.status,
    createdAt: normalizeDateValue(row.created_at),
    updatedAt: normalizeDateValue(row.updated_at),
    error: row.error || data.error,
    commandText: data.commandText || "",
  };
}

function fromWorkspaceAccountRow(row: WorkspaceAccountRow): WorkspaceAccountRecord {
  const data = fromJson<Partial<WorkspaceAccountRecord>>(row.data_json);
  return {
    ...data,
    id: row.id,
    username: row.username,
    displayName: row.display_name,
    passwordHash: row.password_hash,
    role: row.role === "admin" ? "admin" : "operator",
    status: row.status === "disabled" ? "disabled" : "active",
    createdAt: normalizeDateValue(row.created_at),
    updatedAt: normalizeDateValue(row.updated_at),
    lastLoginAt: row.last_login_at ? normalizeDateValue(row.last_login_at) : undefined,
  };
}

function fromWorkspaceSessionRow(row: WorkspaceSessionRow): WorkspaceSession {
  const data = fromJson<Partial<WorkspaceSession>>(row.data_json);
  return {
    ...data,
    id: row.id,
    accountId: row.account_id,
    tokenHash: row.token_hash,
    createdAt: normalizeDateValue(row.created_at),
    expiresAt: normalizeDateValue(row.expires_at),
    lastSeenAt: row.last_seen_at ? normalizeDateValue(row.last_seen_at) : undefined,
    revokedAt: row.revoked_at ? normalizeDateValue(row.revoked_at) : undefined,
  };
}

async function saveLibraryAssetPostgres(client: PoolClient, asset: LibraryAsset) {
  await client.query(
    `INSERT INTO library_assets (
       id, owner_user_id, name, original_name, note, visibility, mime_type, width, height, byte_size,
       sha256, object_key, public_url, tagging_status, cleanup_status, created_at, updated_at, deleted_at, data_json
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19::jsonb)
     ON CONFLICT(id) DO UPDATE SET owner_user_id=excluded.owner_user_id, name=excluded.name,
       original_name=excluded.original_name, note=excluded.note, visibility=excluded.visibility,
       mime_type=excluded.mime_type, width=excluded.width, height=excluded.height, byte_size=excluded.byte_size,
       sha256=excluded.sha256, object_key=excluded.object_key, public_url=excluded.public_url,
       tagging_status=excluded.tagging_status, cleanup_status=excluded.cleanup_status,
       updated_at=excluded.updated_at,
       deleted_at=excluded.deleted_at, data_json=excluded.data_json`,
    libraryAssetValues(asset),
  );
  await client.query("DELETE FROM library_asset_labels WHERE asset_id=$1", [asset.id]);
  for (const label of flattenLibraryAssetLabels(asset)) {
    await client.query(
      "INSERT INTO library_asset_labels (asset_id, dimension, value, source, confidence, updated_at) VALUES ($1,$2,$3,$4,$5,$6)",
      [asset.id, label.dimension, label.value, label.source, label.confidence ?? null, asset.updatedAt],
    );
  }
}

function saveLibraryAssetSqlite(db: SqliteDatabase, asset: LibraryAsset) {
  db.prepare(
    `INSERT INTO library_assets (
       id, owner_user_id, name, original_name, note, visibility, mime_type, width, height, byte_size,
       sha256, object_key, public_url, tagging_status, cleanup_status, created_at, updated_at, deleted_at, data_json
     ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
     ON CONFLICT(id) DO UPDATE SET owner_user_id=excluded.owner_user_id, name=excluded.name,
       original_name=excluded.original_name, note=excluded.note, visibility=excluded.visibility,
       mime_type=excluded.mime_type, width=excluded.width, height=excluded.height, byte_size=excluded.byte_size,
       sha256=excluded.sha256, object_key=excluded.object_key, public_url=excluded.public_url,
       tagging_status=excluded.tagging_status, cleanup_status=excluded.cleanup_status,
       updated_at=excluded.updated_at,
       deleted_at=excluded.deleted_at, data_json=excluded.data_json`,
  ).run(...libraryAssetValues(asset));
  db.prepare("DELETE FROM library_asset_labels WHERE asset_id=?").run(asset.id);
  const insertLabel = db.prepare(
    "INSERT INTO library_asset_labels (asset_id, dimension, value, source, confidence, updated_at) VALUES (?,?,?,?,?,?)",
  );
  flattenLibraryAssetLabels(asset).forEach((label) =>
    insertLabel.run(asset.id, label.dimension, label.value, label.source, label.confidence ?? null, asset.updatedAt),
  );
}

function libraryAssetValues(asset: LibraryAsset) {
  return [
    asset.id,
    asset.ownerUserId,
    asset.name,
    asset.originalName,
    asset.note || "",
    asset.visibility,
    asset.mimeType,
    asset.width || null,
    asset.height || null,
    asset.byteSize,
    asset.sha256,
    asset.objectKey,
    asset.publicUrl,
    asset.taggingStatus,
    asset.cleanupStatus,
    asset.createdAt,
    asset.updatedAt,
    asset.deletedAt || null,
    toJson({ ...asset, palette: undefined }),
  ];
}

function flattenLibraryAssetLabels(asset: LibraryAsset) {
  const labels: Array<{ dimension: string; value: string; source: "ai" | "user"; confidence?: number }> = [];
  const profile = asset.effectiveTags;
  const add = (dimension: string, values: string[]) => {
    const source = Object.prototype.hasOwnProperty.call(asset.manualOverrides, dimension) ? "user" : "ai";
    for (const value of Array.from(new Set(values.map((item) => item.trim()).filter(Boolean)))) {
      labels.push({ dimension, value, source, confidence: source === "ai" ? profile.confidence : undefined });
    }
  };
  add("imageType", profile.imageType ? [profile.imageType] : []);
  add("scenes", profile.scenes);
  add("vehicleModels", profile.vehicleModels);
  add("vehicleColors", profile.vehicleColors);
  add("angles", profile.angles);
  add("people", [profile.people]);
  add("customTags", profile.customTags);
  for (const tag of getLibraryUnifiedTagsForAsset(asset)) {
    labels.push({ dimension: "unified", value: tag.label, source: tag.source === "ai" ? "ai" : "user" });
  }
  return labels;
}

async function saveLibraryTaggingJobPostgres(client: PoolClient, job: LibraryTaggingJob) {
  await client.query(
    `INSERT INTO library_tagging_jobs (
       id, asset_id, owner_user_id, status, attempts, max_attempts, run_after, locked_by, locked_until,
       created_at, updated_at, started_at, completed_at, error, data_json
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15::jsonb)
     ON CONFLICT(id) DO UPDATE SET status=excluded.status, attempts=excluded.attempts, max_attempts=excluded.max_attempts,
       run_after=excluded.run_after, locked_by=excluded.locked_by, locked_until=excluded.locked_until,
       updated_at=excluded.updated_at, started_at=excluded.started_at, completed_at=excluded.completed_at,
       error=excluded.error, data_json=excluded.data_json`,
    libraryTaggingJobValues(job),
  );
}

function saveLibraryTaggingJobSqlite(db: SqliteDatabase, job: LibraryTaggingJob) {
  db.prepare(
    `INSERT INTO library_tagging_jobs (
       id, asset_id, owner_user_id, status, attempts, max_attempts, run_after, locked_by, locked_until,
       created_at, updated_at, started_at, completed_at, error, data_json
     ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
     ON CONFLICT(id) DO UPDATE SET status=excluded.status, attempts=excluded.attempts, max_attempts=excluded.max_attempts,
       run_after=excluded.run_after, locked_by=excluded.locked_by, locked_until=excluded.locked_until,
       updated_at=excluded.updated_at, started_at=excluded.started_at, completed_at=excluded.completed_at,
       error=excluded.error, data_json=excluded.data_json`,
  ).run(...libraryTaggingJobValues(job));
}

function libraryTaggingJobValues(job: LibraryTaggingJob) {
  return [
    job.id,
    job.assetId,
    job.ownerUserId,
    job.status,
    job.attempts,
    job.maxAttempts,
    job.runAfter,
    job.lockedBy || null,
    job.lockedUntil || null,
    job.createdAt,
    job.updatedAt,
    job.startedAt || null,
    job.completedAt || null,
    job.error || null,
    toJson(job),
  ];
}

function fromLibraryTaggingJobRow(row: LibraryTaggingJobRow): LibraryTaggingJob {
  const data = fromJson<Partial<LibraryTaggingJob>>(row.data_json);
  return {
    ...data,
    id: row.id,
    assetId: row.asset_id,
    ownerUserId: row.owner_user_id,
    status: row.status,
    attempts: Number(row.attempts),
    maxAttempts: Number(row.max_attempts),
    runAfter: normalizeDateValue(row.run_after),
    createdAt: normalizeDateValue(row.created_at),
    updatedAt: normalizeDateValue(row.updated_at),
    lockedBy: row.locked_by || undefined,
    lockedUntil: row.locked_until ? normalizeDateValue(row.locked_until) : undefined,
    startedAt: row.started_at ? normalizeDateValue(row.started_at) : undefined,
    completedAt: row.completed_at ? normalizeDateValue(row.completed_at) : undefined,
    error: row.error || undefined,
  };
}

function normalizeDateValue(value: unknown) {
  if (value instanceof Date) return value.toISOString();
  return typeof value === "string" ? value : new Date(String(value)).toISOString();
}

async function updateOriginalBatchQueueTerminalStatus(
  queueId: string,
  workerId: string,
  status: "completed" | "failed" | "cancelled",
  error?: string,
) {
  await ensureDatabaseReady();
  const now = new Date().toISOString();
  if (getDatabaseBackend() === "postgres") {
    await getPostgresPool().query(
      `UPDATE original_batch_queue SET status=$1,locked_by=NULL,locked_until=NULL,completed_at=$2,updated_at=$2,error=$3
       WHERE id=$4 AND locked_by=$5 AND status='running'`,
      [status, now, error || null, queueId, workerId],
    );
  } else {
    getSqliteDatabase().prepare(`UPDATE original_batch_queue SET status=?,locked_by=NULL,locked_until=NULL,completed_at=?,updated_at=?,error=?
      WHERE id=? AND locked_by=? AND status='running'`).run(status, now, now, error || null, queueId, workerId);
  }
}

function fromOriginalBatchQueueRow(row: OriginalBatchQueueRow): OriginalBatchQueueItem {
  const data = fromJson<Partial<OriginalBatchQueueItem>>(row.data_json);
  return {
    ...data,
    id: row.id,
    batchId: row.batch_id,
    itemId: row.item_id,
    ownerUserId: row.owner_user_id,
    status: row.status,
    priority: Number(row.priority),
    attempts: Number(row.attempts),
    maxAttempts: Number(row.max_attempts),
    runAfter: normalizeDateValue(row.run_after),
    createdAt: normalizeDateValue(row.created_at),
    updatedAt: normalizeDateValue(row.updated_at),
    lockedBy: row.locked_by || undefined,
    lockedUntil: row.locked_until ? normalizeDateValue(row.locked_until) : undefined,
    startedAt: row.started_at ? normalizeDateValue(row.started_at) : undefined,
    completedAt: row.completed_at ? normalizeDateValue(row.completed_at) : undefined,
    error: row.error || undefined,
  };
}

function assertStoreTable(table: StoreTable) {
  const allowedTables: StoreTable[] = [
    "workspace_accounts",
    "workspace_sessions",
    "content_projects",
    "generated_posts",
    "batch_jobs",
    "execution_logs",
    "crawl_jobs",
    "runtime_posts",
    "simple_runs",
    "simple_run_queue",
    "image_generation_queue",
    "feishu_publish_queue",
    "distribution_check_jobs",
    "lark_task_launches",
  ];
  if (!allowedTables.includes(table)) throw new Error(`Unsupported store table: ${table}`);
}

function toJson(value: unknown) {
  return JSON.stringify(value);
}

function fromJson<T>(value: unknown): T {
  if (typeof value === "string") return JSON.parse(value) as T;
  return value as T;
}
