import { getAlignedSourceDownloads, isLikelyNonContentImageUrl, normalizeContentImageUrls } from "./media-url-filter";
import {
  applyContentPoolCollectionMembershipChangesFromDb,
  deleteContentPoolCollectionItemsForItemsFromDb,
  listContentPoolCollectionItemsFromDb,
  listContentPoolCollectionsFromDb,
  listContentPoolTagsFromDb,
  mutateContentProjectByNormalizedQueryInDb,
  mutateContentProjectsForItemIdsInDb,
  mutateSourceProjectsInDb,
  readContentPoolDeskRowsFromDb,
  readContentPoolSelectionRowsFromDb,
  readContentPoolItemRowsFromDb,
  readContentProjectsFromDb,
  type ContentPoolDeskLightRow,
} from "./database";
import { buildMediaCacheStatus } from "./media-cache-status";
import { applyContentPoolCustomTagChanges, ContentPoolTagValidationError, contentPoolCustomTagKey, contentPoolTagColor, matchesAllContentPoolCustomTags, normalizeContentPoolCustomTags } from "./content-pool-tags";
import { ContentPoolCollectionValidationError, contentPoolTagColorMap, requireContentPoolCollectionWriteTarget } from "./content-pool-collections";
import { updateSourceContentTags, updateSourceVisualTags } from "./source-tagging";
import { enrichSourceTimestamps } from "./source-timestamps";
import { extractDouyinCarouselImageUrls } from "./douyin-media";
import { replaceVideoFrameUrlsInMediaUrls, selectBestVideoHighlightFrames } from "./video-frame-policy";
import { applyManualSourceImages, manualSourceFields, preserveManualSourceFields, validateManualSourcePatch } from "./content-pool-edit";
import {
  accessActorFromOwner,
  applyWorkspaceOwner,
  canAccessWorkspaceOwner,
  filterWorkspaceOwnedRecords,
  isWorkspaceAdmin,
  scopeWorkspaceOwner,
  type WorkspaceAccessActor,
} from "./workspace-ownership";
import type { ContentPoolCollection, ContentPoolCollectionMembership, ContentPoolDeskFilter, ContentPoolDeskItem, ContentPoolDeskItemRef, ContentPoolDeskPage, ContentPoolDeskSummary, ContentPoolProjectSummary, ContentPoolSnapshot, ContentPoolTagBatchResult, ContentPoolTagSuggestion, ContentPoolTag, ContentProject, GeneratedPost, NormalizedSourceItem, Platform, SourceUsageStatus, ViralAnalysis } from "./types";
import type { ContentPoolSelectionFilter } from "./types";
import {
  CONTENT_POOL_DESK_IDS_MAX_LIMIT,
  CONTENT_POOL_DESK_MAX_LIMIT,
  CONTENT_POOL_DESK_PAGE_LIMIT,
  contentPoolCollectionDescendantIds,
  contentPoolSelectionCollections,
  contentPoolSelectionProjects,
  decodeContentPoolDeskCursor,
  encodeContentPoolDeskCursor,
  filterProjectsByCollection,
  freezeContentPoolSelectionItemsByIds,
  normalizeContentPoolDeskFilter,
  normalizeContentPoolSelectionFilter,
  paginateContentPoolSelection,
  selectContentPoolItems,
} from "./content-pool-selection";

type StoredContentPool = {
  projects: ContentProject[];
};

const sourceRewriteMaxAttempts = 3;
const sourceRewriteRetryDelayMs = 35;

export async function getContentPoolSnapshot(query?: string, account?: WorkspaceAccessActor): Promise<ContentPoolSnapshot> {
  const [pool, collections, memberships, tagRows] = await Promise.all([
    readPool(),
    listContentPoolCollectionsFromDb(),
    listContentPoolCollectionItemsFromDb(),
    listContentPoolTagsFromDb(),
  ]);
  const projects = filterWorkspaceOwnedRecords(pool.projects.map(refreshProjectStats), account).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const matchedProject = query
    ? projects.find((project) => project.normalizedQuery === normalizeProjectKey(query, project.ownerUserId) || normalizeQuery(project.query) === normalizeQuery(query))
    : undefined;
  const activeProject = matchedProject || projects[0];
  const visibleCollections = account
    ? collections.filter((collection) => canAccessWorkspaceOwner(account, collection.ownerUserId))
    : collections;
  const visibleCollectionIds = new Set(visibleCollections.map((collection) => collection.id));
  const presence = buildContentPoolItemPresence(projects);
  const visibleMemberships = memberships.filter((membership) => visibleCollectionIds.has(membership.collectionId)
    && contentPoolMembershipItemExists(presence, membership));
  const counts = new Map<string, number>();
  for (const membership of visibleMemberships) counts.set(membership.collectionId, (counts.get(membership.collectionId) || 0) + 1);
  const collectionViews = visibleCollections.map((collection) => ({
    ...collection,
    itemCount: counts.get(collection.id) || 0,
    canEdit: account ? canAccessWorkspaceOwner(account, collection.ownerUserId) : true,
  }));
  const tags = buildContentPoolTagSuggestions(projects, tagRows, {
    limit: 100,
    ownerUserId: account && !isWorkspaceAdmin(account) ? account.id : undefined,
  });
  return { projects, activeProject, collections: collectionViews, memberships: visibleMemberships, tags };
}

export function stripContentPoolItemsRaw(items: NormalizedSourceItem[]) {
  return items.map(contentPoolItemWithoutRaw);
}

export function contentPoolProjectSummary(project: ContentProject): ContentPoolProjectSummary {
  const { items, ...summary } = project;
  void items;
  return summary;
}

export function stripContentPoolSnapshotRaw(snapshot: ContentPoolSnapshot) {
  const stripProject = (project: ContentProject) => ({
    ...project,
    items: project.items.map(contentPoolItemWithoutRaw),
  });
  return {
    ...snapshot,
    projects: snapshot.projects.map(stripProject),
    activeProject: snapshot.activeProject ? stripProject(snapshot.activeProject) : undefined,
  };
}

type ContentPoolDeskEntry = {
  row: ContentPoolDeskLightRow;
  item: NormalizedSourceItem;
};

type ContentPoolMembershipIndex = {
  owned: Map<string, Set<string>>;
  bare: Map<string, Set<string>>;
};

const emptyContentPoolCollectionIds = new Set<string>();

export async function getContentPoolDesk(
  account: WorkspaceAccessActor,
  input: Partial<ContentPoolDeskFilter> = {},
  cursor?: string,
  requestedLimit?: number,
): Promise<ContentPoolDeskPage> {
  const filter = normalizeContentPoolDeskFilter(input);
  const context = await loadContentPoolDeskContext(account, filter);
  const filtered = filterContentPoolDeskEntries(context.scoped, filter);
  const sorted = sortContentPoolDeskEntries(filtered, filter.sort);
  const limit = clampDeskLimit(requestedLimit, CONTENT_POOL_DESK_PAGE_LIMIT, CONTENT_POOL_DESK_MAX_LIMIT);
  const decodedCursor = cursor ? decodeContentPoolDeskCursor(cursor) : undefined;
  const validCursor = decodedCursor && decodedCursor.sort === filter.sort ? decodedCursor : undefined;
  const start = validCursor ? findContentPoolDeskStart(sorted, validCursor) : 0;
  const pageEntries = sorted.slice(start, start + limit);
  const items = pageEntries.map(normalizeContentPoolDeskEntry)
    .filter((item): item is ContentPoolDeskItem => Boolean(item));
  const last = pageEntries.at(-1);
  const hasMore = start + pageEntries.length < sorted.length;
  return {
    items,
    memberships: membershipsForContentPoolDeskItems(context.memberships, context.visibleCollectionIds, items),
    total: sorted.length,
    hasMore,
    nextCursor: hasMore && last
      ? encodeContentPoolDeskCursor({
        sort: filter.sort,
        sortValue: contentPoolDeskSortValue(last.item, filter.sort),
        projectId: last.row.projectId,
        itemId: last.item.id,
      })
      : undefined,
  };
}

export async function getContentPoolDeskSummary(
  account: WorkspaceAccessActor,
  input: { library?: string; includeDescendants?: boolean; query?: string } = {},
): Promise<ContentPoolDeskSummary> {
  const filter = normalizeContentPoolDeskFilter(input);
  const [context, tagRows] = await Promise.all([
    loadContentPoolDeskContext(account, filter),
    listContentPoolTagsFromDb(),
  ]);
  const projects = buildContentPoolDeskProjectSummaries(context.entries);
  const matchedProject = filter.query
    ? projects.find((project) => project.normalizedQuery === normalizeProjectKey(filter.query, project.ownerUserId)
      || normalizeQuery(project.query) === normalizeQuery(filter.query))
    : undefined;
  const activeProject = matchedProject || projects[0];
  const scoped = context.scoped;
  const byCollection = countContentPoolDeskMemberships(context.entries, context.memberships, context.visibleCollectionIds);
  const collections = [...context.visibleCollections]
    .map((collection) => ({
      ...collection,
      itemCount: byCollection[collection.id] || 0,
      canEdit: canAccessWorkspaceOwner(account, collection.ownerUserId),
    }))
    .sort((left, right) => (left.relativePath || left.name).localeCompare(right.relativePath || right.name, "zh-CN")
      || left.id.localeCompare(right.id));
  return {
    projects,
    activeProject,
    collections,
    ingestCollections: [...context.collections]
      .sort((left, right) => (left.relativePath || left.name).localeCompare(right.relativePath || right.name, "zh-CN")
        || left.id.localeCompare(right.id))
      .map(({ id, name, relativePath, ownerDisplayName }) => ({ id, name, relativePath, ownerDisplayName })),
    libraryCounts: {
      all: context.entries.length,
      default: context.entries.filter((entry) => contentPoolItemCollectionIds(context.membershipIndex, entry.item).size === 0).length,
      byCollection,
    },
    libraryStats: {
      total: scoped.length,
      analyzed: scoped.filter((entry) => Boolean(entry.item.analysis)).length,
      rewritten: scoped.filter((entry) => ["rewritten", "approved", "published"].includes(entry.item.poolStatus || "new")).length,
    },
    tags: buildContentPoolDeskTagSuggestions(context.entries, tagRows, isWorkspaceAdmin(account) ? undefined : account.id),
  };
}

export async function getContentPoolDeskIds(
  account: WorkspaceAccessActor,
  input: Partial<ContentPoolDeskFilter> = {},
  requestedLimit = CONTENT_POOL_DESK_IDS_MAX_LIMIT,
): Promise<ContentPoolDeskItemRef[]> {
  const filter = normalizeContentPoolDeskFilter(input);
  const context = await loadContentPoolDeskContext(account, filter);
  const filtered = filterContentPoolDeskEntries(context.scoped, filter);
  const sorted = sortContentPoolDeskEntries(filtered, filter.sort);
  const limit = clampDeskLimit(requestedLimit, CONTENT_POOL_DESK_IDS_MAX_LIMIT, CONTENT_POOL_DESK_IDS_MAX_LIMIT);
  return sorted.slice(0, limit).map((entry) => ({ id: entry.item.id, ownerUserId: entry.item.ownerUserId }));
}

async function loadContentPoolDeskContext(account: WorkspaceAccessActor, filter: ContentPoolDeskFilter) {
  const [rows, collections, memberships] = await Promise.all([
    readContentPoolDeskRowsFromDb(isWorkspaceAdmin(account) ? undefined : account.id),
    listContentPoolCollectionsFromDb(),
    listContentPoolCollectionItemsFromDb(),
  ]);
  const visibleCollections = collections.filter((collection) => canAccessWorkspaceOwner(account, collection.ownerUserId));
  const visibleCollectionIds = new Set(visibleCollections.map((collection) => collection.id));
  const collectionIds = resolveContentPoolDeskCollectionIds(account, filter, collections);
  const membershipIndex = buildContentPoolMembershipIndex(memberships, visibleCollectionIds);
  const entries = dedupeContentPoolDeskRows(rows);
  const scoped = filterContentPoolDeskEntriesByLibrary(entries, membershipIndex, filter, collectionIds);
  return { rows, collections, memberships, visibleCollections, visibleCollectionIds, collectionIds, membershipIndex, entries, scoped };
}

function resolveContentPoolDeskCollectionIds(account: WorkspaceAccessActor, filter: ContentPoolDeskFilter, collections: ContentPoolCollection[]) {
  if (filter.library === "all" || filter.library === "default") return [];
  const root = collections.find((collection) => collection.id === filter.library);
  if (!root || !canAccessWorkspaceOwner(account, root.ownerUserId)) {
    throw new ContentPoolCollectionValidationError("内容库不存在或无权访问。");
  }
  const ids = [root.id];
  if (filter.includeDescendants) {
    for (const id of contentPoolCollectionDescendantIds(collections, root.id)) {
      const collection = collections.find((candidate) => candidate.id === id);
      if (collection && canAccessWorkspaceOwner(account, collection.ownerUserId)) ids.push(id);
    }
  }
  return ids;
}

function dedupeContentPoolDeskRows(rows: ContentPoolDeskLightRow[]): ContentPoolDeskEntry[] {
  const sorted = [...rows].sort((left, right) => right.projectUpdatedAt.localeCompare(left.projectUpdatedAt)
    || left.projectId.localeCompare(right.projectId));
  const seen = new Set<string>();
  const entries: ContentPoolDeskEntry[] = [];
  for (const row of sorted) {
    const item = row.item as NormalizedSourceItem | undefined;
    if (!item?.id || seen.has(item.id)) continue;
    seen.add(item.id);
    entries.push({ row, item });
  }
  return entries;
}

function buildContentPoolMembershipIndex(
  memberships: ContentPoolCollectionMembership[],
  visibleCollectionIds: Set<string>,
): ContentPoolMembershipIndex {
  const owned = new Map<string, Set<string>>();
  const bare = new Map<string, Set<string>>();
  for (const membership of memberships) {
    if (!visibleCollectionIds.has(membership.collectionId)) continue;
    addContentPoolCollectionId(owned, `${membership.ownerUserId}\u0000${membership.itemId}`, membership.collectionId);
    addContentPoolCollectionId(bare, membership.itemId, membership.collectionId);
  }
  return { owned, bare };
}

function addContentPoolCollectionId(index: Map<string, Set<string>>, key: string, collectionId: string) {
  const current = index.get(key);
  if (current) current.add(collectionId);
  else index.set(key, new Set([collectionId]));
}

function contentPoolItemCollectionIds(index: ContentPoolMembershipIndex, item: NormalizedSourceItem) {
  return (item.ownerUserId
    ? index.owned.get(`${item.ownerUserId}\u0000${item.id}`)
    : index.bare.get(item.id)) || emptyContentPoolCollectionIds;
}

function filterContentPoolDeskEntriesByLibrary(
  entries: ContentPoolDeskEntry[],
  index: ContentPoolMembershipIndex,
  filter: ContentPoolDeskFilter,
  collectionIds: string[],
) {
  if (filter.library === "all") return entries;
  if (filter.library === "default") {
    return entries.filter((entry) => contentPoolItemCollectionIds(index, entry.item).size === 0);
  }
  const selected = new Set(collectionIds);
  return entries.filter((entry) => [...contentPoolItemCollectionIds(index, entry.item)].some((id) => selected.has(id)));
}

function filterContentPoolDeskEntries(entries: ContentPoolDeskEntry[], filter: ContentPoolDeskFilter) {
  const query = filter.query.normalize("NFKC").trim().toLocaleLowerCase();
  return entries.filter((entry) => {
    const item = entry.item;
    if (filter.projectId && entry.row.projectId !== filter.projectId) return false;
    if (filter.statuses.length && !filter.statuses.includes(item.poolStatus || "new")) return false;
    if (filter.platforms.length && !filter.platforms.includes(item.platform)) return false;
    const mediaType = normalizeContentPoolDeskMediaType(item.mediaType);
    if (filter.mediaTypes.length && !filter.mediaTypes.includes(mediaType)) return false;
    const contentTags = item.contentTagging?.tags || [];
    if (filter.contentTags.length && !filter.contentTags.every((tag) => contentTags.includes(tag))) return false;
    if (!matchesAllContentPoolCustomTags(item.customTags, filter.customTags)) return false;
    if (query) {
      const customTags = normalizeContentPoolCustomTags(item.customTags);
      const matched = [item.title, item.contentText, item.authorName, item.sourceId, ...customTags]
        .some((value) => String(value || "").normalize("NFKC").toLocaleLowerCase().includes(query));
      if (!matched) return false;
    }
    return true;
  });
}

function sortContentPoolDeskEntries(entries: ContentPoolDeskEntry[], sort: ContentPoolDeskFilter["sort"]) {
  return entries
    .map((entry, index) => ({ entry, index }))
    .sort((left, right) => compareContentPoolDeskEntries(left.entry, right.entry, sort) || left.index - right.index)
    .map(({ entry }) => entry);
}

function compareContentPoolDeskEntries(left: ContentPoolDeskEntry, right: ContentPoolDeskEntry, sort: ContentPoolDeskFilter["sort"]) {
  const primary = compareContentPoolDeskValues(
    contentPoolDeskSortValue(left.item, sort),
    contentPoolDeskSortValue(right.item, sort),
  );
  if (primary) return sort.endsWith("_asc") ? primary : -primary;
  const hot = contentPoolDeskHotScore(right.item) - contentPoolDeskHotScore(left.item);
  if (hot) return hot;
  return left.row.projectId.localeCompare(right.row.projectId) || left.item.id.localeCompare(right.item.id);
}

function compareContentPoolDeskValues(left: string | number, right: string | number) {
  if (typeof left === "number" && typeof right === "number") return left - right;
  return String(left).localeCompare(String(right));
}

function contentPoolDeskSortValue(item: NormalizedSourceItem, sort: ContentPoolDeskFilter["sort"]): string | number {
  switch (sort) {
    case "published_desc":
      return item.publishedAt || "";
    case "published_asc":
      return item.publishedAt || "9999-12-31T23:59:59.999Z";
    case "crawled_desc":
      return contentPoolDeskCrawlTime(item) || "";
    case "crawled_asc":
      return contentPoolDeskCrawlTime(item) || "9999-12-31T23:59:59.999Z";
    case "engagement_desc":
      return calculateContentPoolDeskEngagementRate(item);
    case "hot_desc":
    default:
      return contentPoolDeskHotScore(item);
  }
}

function contentPoolDeskCrawlTime(item: NormalizedSourceItem) {
  return item.lastSeenAt || item.crawledAt || item.firstSeenAt;
}

function contentPoolDeskHotScore(item: NormalizedSourceItem) {
  return typeof item.hotScore === "number" && Number.isFinite(item.hotScore) ? item.hotScore : calculateHotScore(item);
}

function calculateContentPoolDeskEngagementRate(item: NormalizedSourceItem) {
  const reach = item.metrics.plays || item.metrics.views || item.metrics.reads || 0;
  if (!reach) return 0;
  return ((item.metrics.likes || 0) + (item.metrics.collects || 0) + (item.metrics.comments || 0) + (item.metrics.shares || 0)) / reach;
}

function normalizeContentPoolDeskMediaType(value?: NormalizedSourceItem["mediaType"]): "video" | "image" | "text" | "mixed" | "unknown" {
  return value === "video" || value === "image" || value === "text" || value === "mixed" ? value : "unknown";
}

function findContentPoolDeskStart(entries: ContentPoolDeskEntry[], cursor: { sort: ContentPoolDeskFilter["sort"]; sortValue: string | number; projectId: string; itemId: string }) {
  const index = entries.findIndex((entry) => entry.row.projectId === cursor.projectId && entry.item.id === cursor.itemId);
  if (index >= 0) return index + 1;
  const next = entries.findIndex((entry) => compareContentPoolDeskEntryToCursor(entry, cursor) > 0);
  return next >= 0 ? next : entries.length;
}

function compareContentPoolDeskEntryToCursor(
  entry: ContentPoolDeskEntry,
  cursor: { sort: ContentPoolDeskFilter["sort"]; sortValue: string | number; projectId: string; itemId: string },
) {
  const primary = compareContentPoolDeskValues(contentPoolDeskSortValue(entry.item, cursor.sort), cursor.sortValue);
  const directed = cursor.sort.endsWith("_asc") ? primary : -primary;
  if (directed) return directed;
  return entry.row.projectId.localeCompare(cursor.projectId) || entry.item.id.localeCompare(cursor.itemId);
}

function normalizeContentPoolDeskEntry(entry: ContentPoolDeskEntry): ContentPoolDeskItem | undefined {
  const observedAt = entry.row.projectLastCrawledAt || entry.row.projectUpdatedAt || new Date().toISOString();
  const normalized = normalizeContentPoolItemForRead(entry.item, observedAt);
  if (!isValidSourceItem(normalized)) return undefined;
  return { ...contentPoolItemWithoutRaw(normalized), projectId: entry.row.projectId, projectName: entry.row.projectName };
}

export function contentPoolItemWithoutRaw(item: NormalizedSourceItem): Omit<NormalizedSourceItem, "raw"> {
  const { raw, ...rest } = item;
  void raw;
  return rest;
}

function membershipsForContentPoolDeskItems(
  memberships: ContentPoolCollectionMembership[],
  visibleCollectionIds: Set<string>,
  items: ContentPoolDeskItem[],
) {
  const ownedKeys = new Set<string>();
  const bareIds = new Set<string>();
  for (const item of items) {
    if (item.ownerUserId) ownedKeys.add(`${item.ownerUserId}\u0000${item.id}`);
    else bareIds.add(item.id);
  }
  return memberships.filter((membership) => visibleCollectionIds.has(membership.collectionId)
    && (ownedKeys.has(`${membership.ownerUserId}\u0000${membership.itemId}`) || bareIds.has(membership.itemId)));
}

function buildContentPoolDeskProjectSummaries(entries: ContentPoolDeskEntry[]): ContentPoolProjectSummary[] {
  const groups = new Map<string, { row: ContentPoolDeskLightRow; items: NormalizedSourceItem[] }>();
  for (const entry of entries) {
    const group = groups.get(entry.row.projectId);
    if (group) group.items.push(entry.item);
    else groups.set(entry.row.projectId, { row: entry.row, items: [entry.item] });
  }
  return [...groups.values()]
    .map(({ row, items }) => {
      const platforms: Partial<Record<Platform, number>> = {};
      for (const item of items) platforms[item.platform] = (platforms[item.platform] || 0) + 1;
      return {
        id: row.projectId,
        ownerUserId: row.ownerUserId,
        ownerDisplayName: undefined,
        query: row.projectName,
        normalizedQuery: row.normalizedQuery,
        createdAt: row.createdAt,
        updatedAt: row.projectUpdatedAt,
        lastCrawledAt: row.projectLastCrawledAt,
        totalItems: items.length,
        newItems: items.filter((item) => (item.poolStatus || "new") === "new").length,
        analyzedItems: items.filter((item) => Boolean(item.analysis)).length,
        rewrittenItems: items.filter((item) => item.poolStatus === "rewritten").length,
        approvedItems: items.filter((item) => item.poolStatus === "approved").length,
        publishedItems: items.filter((item) => item.poolStatus === "published").length,
        platforms,
      };
    })
    .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt) || left.id.localeCompare(right.id));
}

function countContentPoolDeskMemberships(
  entries: ContentPoolDeskEntry[],
  memberships: ContentPoolCollectionMembership[],
  visibleCollectionIds: Set<string>,
) {
  const ownedKeys = new Set<string>();
  const bareIds = new Set<string>();
  for (const entry of entries) {
    if (entry.item.ownerUserId) ownedKeys.add(`${entry.item.ownerUserId}\u0000${entry.item.id}`);
    else bareIds.add(entry.item.id);
  }
  const counts: Record<string, number> = {};
  const seen = new Set<string>();
  for (const membership of memberships) {
    if (!visibleCollectionIds.has(membership.collectionId)) continue;
    const key = `${membership.collectionId}\u0000${membership.ownerUserId}\u0000${membership.itemId}`;
    if (seen.has(key)) continue;
    if (!ownedKeys.has(`${membership.ownerUserId}\u0000${membership.itemId}`) && !bareIds.has(membership.itemId)) continue;
    seen.add(key);
    counts[membership.collectionId] = (counts[membership.collectionId] || 0) + 1;
  }
  return counts;
}

function buildContentPoolDeskTagSuggestions(
  entries: ContentPoolDeskEntry[],
  tagRows: ContentPoolTag[],
  ownerUserId?: string,
): ContentPoolTagSuggestion[] {
  const colors = contentPoolTagColorMap(tagRows, ownerUserId);
  const counts = new Map<string, ContentPoolTagSuggestion>();
  for (const entry of entries) {
    for (const label of normalizeContentPoolCustomTags(entry.item.customTags)) {
      const key = contentPoolCustomTagKey(label);
      const current = counts.get(key);
      counts.set(key, current
        ? { ...current, count: current.count + 1 }
        : { key, label, color: colors.get(key) || contentPoolTagColor(key), count: 1 });
    }
  }
  return [...counts.values()]
    .sort((left, right) => right.count - left.count || left.label.localeCompare(right.label, "zh-CN"))
    .slice(0, 100);
}

function clampDeskLimit(value: number | undefined, fallback: number, max: number) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
  return Math.min(max, Math.max(1, Math.trunc(parsed)));
}

export async function getSourceItemsByIds(sourceItemIds: string[], account?: WorkspaceAccessActor) {
  if (!sourceItemIds.length) return [];
  const projects = (await readSelectedContentPoolProjects(sourceItemIds, account)).map(refreshProjectStats);
  const itemsById = new Map<string, NormalizedSourceItem>();
  projects.forEach((project) => {
    project.items.forEach((item) => {
      if (!itemsById.has(item.id)) itemsById.set(item.id, item);
    });
  });
  return sourceItemIds.map((id) => itemsById.get(id)).filter((item): item is NormalizedSourceItem => Boolean(item));
}

export async function listContentPoolTagSuggestions(
  account?: WorkspaceAccessActor,
  options: { query?: string; limit?: number } = {},
): Promise<ContentPoolTagSuggestion[]> {
  const [sourceProjects, tagRows] = await Promise.all([readContentPoolSelectionProjects(account), listContentPoolTagsFromDb()]);
  const projects = filterWorkspaceOwnedRecords(sourceProjects, account);
  return buildContentPoolTagSuggestions(projects, tagRows, {
    ...options,
    ownerUserId: account && !isWorkspaceAdmin(account) ? account.id : undefined,
  });
}

export async function batchUpdateSourceItemCustomTags(
  sourceItemIds: string[],
  input: { add?: unknown; remove?: unknown },
  account?: WorkspaceAccessActor,
): Promise<ContentPoolTagBatchResult> {
  const ids = makeUniqueIds(sourceItemIds);
  if (!ids.length) throw new ContentPoolTagValidationError("Select at least one content item.");
  const add = normalizeContentPoolCustomTags(input.add);
  const remove = normalizeContentPoolCustomTags(input.remove);
  if (!add.length && !remove.length) throw new ContentPoolTagValidationError("Add or remove at least one custom tag.");

  const selectedIds = new Set(ids);
  const handledIds = new Set<string>();
  const result: ContentPoolTagBatchResult = { items: [], failures: [] };
  const now = new Date().toISOString();
  await mutateContentProjectsForItemIdsInDb(ids, contentPoolMutationScope(account), (project) => {
    let changed = false;
    const items = project.items.map((item) => {
      if (!selectedIds.has(item.id) || handledIds.has(item.id)) return item;
      if (!canMutateWorkspaceContent(account, item)) return item;
      handledIds.add(item.id);
      try {
        const customTags = applyContentPoolCustomTagChanges(item.customTags, { add, remove });
        const nextItem = { ...item, customTags };
        result.items.push(nextItem);
        changed = true;
        return nextItem;
      } catch (error) {
        result.failures.push({ itemId: item.id, error: error instanceof Error ? error.message : "Custom tag update failed." });
        return item;
      }
    });
    return changed ? refreshProjectStats({ ...project, items, updatedAt: now }) : undefined;
  });
  ids.filter((id) => !handledIds.has(id)).forEach((itemId) => {
    result.failures.push({ itemId, error: "Content item not found or is not editable." });
  });
  return result;
}

export async function listContentPoolSelection(
  input: Partial<ContentPoolSelectionFilter> = {},
  account?: WorkspaceAccessActor,
  cursor?: string,
  limit?: number,
) {
  const filter = normalizeContentPoolSelectionFilter(input);
  const { projects, collections, projectSummaries } = await contentPoolSelectionContext(account, filter);
  const items = selectContentPoolItems(projects, filter);
  return paginateContentPoolSelection(
    items,
    projectSummaries,
    filter.sort,
    cursor,
    limit,
    contentPoolSelectionCollections(collections),
  );
}

export async function resolveContentPoolSelection(
  input: Partial<ContentPoolSelectionFilter>,
  account?: WorkspaceAccessActor,
) {
  const filter = normalizeContentPoolSelectionFilter(input);
  const { projects } = await contentPoolSelectionContext(account, filter, true);
  return selectContentPoolItems(projects, filter);
}

export async function getContentPoolSelectionItem(sourceItemId: string, account: WorkspaceAccessActor, projectId?: string) {
  const projects = (await readSelectedContentPoolProjects([sourceItemId], account, projectId)).map(refreshProjectStats);
  return selectContentPoolItems(projects).find((item) => item.id === sourceItemId);
}

export async function getContentPoolSelectionIds(input: Partial<ContentPoolSelectionFilter>, account: WorkspaceAccessActor) {
  const filter = normalizeContentPoolSelectionFilter(input);
  const { projects } = await contentPoolSelectionContext(account, filter);
  const items = selectContentPoolItems(projects, filter);
  if (items.length > 200) throw new ContentPoolCollectionValidationError("匹配结果超过 200 条，请缩小筛选范围后再全选。");
  return { ids: items.map((item) => item.id), total: items.length };
}

export async function freezeContentPoolItemsByIds(
  sourceItemIds: string[],
  account?: WorkspaceAccessActor,
  snapshotAt = new Date().toISOString(),
) {
  const ids = makeUniqueIds(sourceItemIds);
  if (!ids.length) return freezeContentPoolSelectionItemsByIds([], ids, snapshotAt);
  const projects = (await readSelectedContentPoolProjects(ids, account)).map(refreshProjectStats);
  const all = selectContentPoolItems(projects);
  return freezeContentPoolSelectionItemsByIds(all, ids, snapshotAt);
}

export async function ingestCrawlItems(
  query: string,
  items: NormalizedSourceItem[],
  account?: WorkspaceAccessActor,
  options: { collectionId?: string } = {},
) {
  const collection = options.collectionId && account
    ? await requireContentPoolCollectionWriteTarget(account, options.collectionId)
    : undefined;
  const now = new Date().toISOString();
  const owner = collection
    ? { ownerUserId: collection.ownerUserId, ownerDisplayName: collection.ownerDisplayName }
    : account ? scopeWorkspaceOwner(account) : undefined;
  const normalizedQuery = normalizeProjectKey(query, owner?.ownerUserId);
  const project = await mutateContentProjectByNormalizedQueryInDb(
    normalizedQuery,
    () => createContentProject(query, normalizedQuery, now, owner),
    (current) => {
      current.query = query;
      current.updatedAt = now;
      current.lastCrawledAt = now;
      if (owner) Object.assign(current, owner);

      const existing = new Map(current.items.map((item) => [item.id, item]));
      for (const item of items) {
        const enrichedItem = applyWorkspaceOwner(enrichSourceTimestamps(item, now), undefined, owner || item);
        const previous = existing.get(enrichedItem.id);
        if (previous) {
          const downloadedImages = enrichedItem.downloadedImages?.length ? enrichedItem.downloadedImages : previous.downloadedImages;
          const downloadedVideoUrl = enrichedItem.downloadedVideoUrl || previous.downloadedVideoUrl;
          const videoFrames = normalizeVideoFrames(enrichedItem.videoFrames?.length ? enrichedItem.videoFrames : previous.videoFrames);
          const downloadErrors = mergeStringArrays(previous.downloadErrors, enrichedItem.downloadErrors);
          const contentTagging = shouldKeepManualContentTagging(previous)
            ? previous.contentTagging
            : chooseContentTagging(enrichedItem, previous);
          const visualTagging = shouldKeepManualVisualTagging(previous)
            ? previous.visualTagging
            : chooseVisualTagging(enrichedItem, previous);
          const nextItem: NormalizedSourceItem = preserveManualSourceFields(previous, {
            ...previous,
            ...enrichedItem,
            downloadedImages,
            downloadedVideoUrl,
            videoFrames,
            productionPlan: undefined,
            downloadErrors: downloadErrors.length ? downloadErrors : undefined,
            mediaUrls: replaceVideoFrameUrlsInMediaUrls(
              mergeStringArrays(
                previous.mediaUrls,
                enrichedItem.mediaUrls,
                downloadedImages,
                downloadedVideoUrl ? [downloadedVideoUrl] : undefined,
              ),
              videoFrames,
            ),
            poolStatus: previous.poolStatus || "new",
            hotScore: calculateHotScore(enrichedItem),
            crawledAt: now,
            publishedAt: enrichedItem.publishedAt || previous.publishedAt,
            publishedLabel: enrichedItem.publishedLabel || previous.publishedLabel,
            firstSeenAt: previous.firstSeenAt || enrichedItem.firstSeenAt || now,
            lastSeenAt: now,
            usedCount: previous.usedCount || 0,
            analysis: previous.analysis || analyzeSourceItem(enrichedItem),
            contentTagging,
            customTags: normalizeContentPoolCustomTags(previous.customTags),
            visualTagging,
          });
          existing.set(enrichedItem.id, {
            ...nextItem,
            mediaCache: buildMediaCacheStatus(nextItem, now),
          });
        } else {
          const videoFrames = normalizeVideoFrames(enrichedItem.videoFrames);
          const nextItem: NormalizedSourceItem = {
            ...enrichedItem,
            customTags: normalizeContentPoolCustomTags(enrichedItem.customTags),
            videoFrames,
            mediaUrls: replaceVideoFrameUrlsInMediaUrls(enrichedItem.mediaUrls, videoFrames),
            poolStatus: "new",
            hotScore: calculateHotScore(enrichedItem),
            crawledAt: now,
            firstSeenAt: enrichedItem.firstSeenAt || now,
            lastSeenAt: now,
            usedCount: 0,
            analysis: analyzeSourceItem(enrichedItem),
          };
          existing.set(enrichedItem.id, {
            ...nextItem,
            mediaCache: buildMediaCacheStatus(nextItem, now),
          });
        }
      }

      current.items = Array.from(existing.values()).sort((a, b) => (b.hotScore || 0) - (a.hotScore || 0));
      return refreshProjectStats(current);
    },
  );
  if (options.collectionId) {
    await applyContentPoolCollectionMembershipChangesFromDb({
      additions: items.map((item) => ({ collectionId: options.collectionId as string, itemId: item.id })),
      removals: [],
      clearItems: [],
    });
  }
  return project;
}

export async function createSourceItem(query: string, item: Omit<NormalizedSourceItem, "id" | "sourceId" | "crawledAt" | "firstSeenAt" | "lastSeenAt" | "poolStatus" | "hotScore" | "usedCount" | "analysis" | "productionPlan"> & {
  id?: string;
  sourceId?: string;
  poolStatus?: SourceUsageStatus;
}, account?: WorkspaceAccessActor, options: { collectionId?: string } = {}) {
  const collection = options.collectionId && account
    ? await requireContentPoolCollectionWriteTarget(account, options.collectionId)
    : undefined;
  const now = new Date().toISOString();
  const owner = collection
    ? { ownerUserId: collection.ownerUserId, ownerDisplayName: collection.ownerDisplayName }
    : account ? scopeWorkspaceOwner(account) : undefined;
  const normalizedQuery = normalizeProjectKey(query, owner?.ownerUserId);
  let createdItem: NormalizedSourceItem | undefined;
  const project = await mutateContentProjectByNormalizedQueryInDb(
    normalizedQuery,
    () => createContentProject(query, normalizedQuery, now, owner),
    (current) => {
      const sourceId = item.sourceId || `manual-${Date.now()}`;
      const itemId = item.id || `${item.platform}-${sourceId}`;
      if (account && !canAccessWorkspaceOwner(account, current.ownerUserId)
        && current.items.some((existing) => existing.id === itemId)) {
        throw new ContentPoolCollectionValidationError("目标内容库已有这条内容，不能通过手动添加覆盖。");
      }
      const videoFrames = normalizeVideoFrames(item.videoFrames);
      const sourceItem: NormalizedSourceItem = {
        ...item,
        ...owner,
        id: itemId,
        sourceId,
        customTags: normalizeContentPoolCustomTags(item.customTags),
        images: normalizeContentImageUrls(item.images || []),
        videoFrames,
        mediaUrls: replaceVideoFrameUrlsInMediaUrls(
          mergeStringArrays(
            item.mediaUrls,
            item.images,
            item.videoUrl ? [item.videoUrl] : undefined,
            item.sourceUrl ? [item.sourceUrl] : undefined,
          ),
          videoFrames,
        ),
        poolStatus: item.poolStatus || "new",
        crawledAt: now,
        firstSeenAt: now,
        lastSeenAt: now,
        usedCount: 0,
        raw: item.raw || { manual: true },
        metrics: item.metrics || {},
      };
      const enrichedItem = {
        ...sourceItem,
        hotScore: calculateHotScore(sourceItem),
        analysis: analyzeSourceItem(sourceItem),
      };

      const nextItem = {
        ...enrichedItem,
        mediaCache: buildMediaCacheStatus(enrichedItem, now),
      };
      createdItem = nextItem;

      current.items = [nextItem, ...current.items.filter((existing) => existing.id !== enrichedItem.id)];
      if (owner) Object.assign(current, owner);
      return refreshProjectStats({ ...current, ...owner, updatedAt: now });
    },
  );
  if (!createdItem) throw new Error("Content item could not be created.");
  const nextItem = createdItem;
  if (options.collectionId) {
    await applyContentPoolCollectionMembershipChangesFromDb({
      additions: [{ collectionId: options.collectionId, itemId: nextItem.id }],
      removals: [],
      clearItems: [],
    });
  }
  return { project, item: nextItem };
}

export async function updateSourceItem(sourceItemId: string, patch: Partial<NormalizedSourceItem>, account?: WorkspaceAccessActor, options: { manualEdit?: boolean } = {}) {
  if (options.manualEdit) {
    const editable = new Set(["title", "contentText", "images", "authorName", "sourceUrl", "poolStatus", "mediaType", "metrics", "contentTagging", "customTags", "visualTagging"]);
    patch = Object.fromEntries(Object.entries(patch).filter(([key]) => editable.has(key))) as Partial<NormalizedSourceItem>;
  }
  validateManualSourcePatch(patch);
  const now = new Date().toISOString();
  let updatedItem: NormalizedSourceItem | undefined;

  await mutateContentProjectsForItemIdsInDb([sourceItemId], contentPoolMutationScope(account), (project) => {
    let changed = false;
    const items = project.items.map((item) => {
      if (item.id !== sourceItemId) return item;
      if (!canMutateWorkspaceContent(account, item)) return item;
      changed = true;
      const videoFrames = normalizeVideoFrames(patch.videoFrames === undefined ? item.videoFrames : patch.videoFrames);
      const nextItem: NormalizedSourceItem = {
        ...item,
        ...patch,
        id: item.id,
        ownerUserId: item.ownerUserId,
        ownerDisplayName: item.ownerDisplayName,
        manualEditedFields: item.manualEditedFields,
        platform: patch.platform || item.platform,
        sourceId: patch.sourceId || item.sourceId,
        images: patch.images === undefined ? item.images : normalizeContentImageUrls(patch.images),
        videoFrames,
        mediaUrls: replaceVideoFrameUrlsInMediaUrls(patch.mediaUrls ? mergeStringArrays(patch.mediaUrls) : item.mediaUrls, videoFrames),
        metrics: {
          ...item.metrics,
          ...(patch.metrics || {}),
        },
        raw: patch.raw === undefined ? item.raw : patch.raw,
        lastSeenAt: item.lastSeenAt || now,
        contentTagging:
          patch.contentTagging === undefined
            ? item.contentTagging
            : updateSourceContentTags(item.contentTagging, patch.contentTagging.tags),
        customTags: patch.customTags === undefined ? item.customTags : normalizeContentPoolCustomTags(patch.customTags),
        visualTagging:
          patch.visualTagging === undefined
            ? item.visualTagging
            : updateSourceVisualTags(item, patch.visualTagging.assets),
      };
      if (options.manualEdit) {
        const fields = new Set(item.manualEditedFields || []);
        for (const field of manualSourceFields) if (patch[field] !== undefined) fields.add(field);
        nextItem.manualEditedFields = [...fields];
        if (patch.images !== undefined) {
          Object.assign(nextItem, applyManualSourceImages({ ...nextItem, images: item.images, visualTagging: item.visualTagging }, nextItem.images));
          if (patch.visualTagging !== undefined) nextItem.visualTagging = updateSourceVisualTags(nextItem, patch.visualTagging.assets);
        }
      }
      if (!isValidSourceItem(nextItem)) throw new Error("样本至少需要标题、正文、图片、视频或来源链接之一");
      const recalculatedBase: NormalizedSourceItem = {
        ...nextItem,
        hotScore: patch.hotScore ?? calculateHotScore(nextItem),
        analysis: patch.analysis || item.analysis || analyzeSourceItem(nextItem),
        productionPlan: undefined,
      };
      const recalculated = {
        ...recalculatedBase,
        mediaCache: buildMediaCacheStatus(recalculatedBase, now),
      };
      updatedItem = recalculated;
      return recalculated;
    });
    return changed ? refreshProjectStats({ ...project, items, updatedAt: now }) : undefined;
  });

  if (!updatedItem) throw new Error("Content item not found");
  return updatedItem;
}

export async function deleteSourceItem(sourceItemId: string, account?: WorkspaceAccessActor) {
  const now = new Date().toISOString();
  let deleted = false;
  const deletedItems: Array<{ ownerUserId?: string; itemId: string }> = [];

  await mutateContentProjectsForItemIdsInDb([sourceItemId], contentPoolMutationScope(account), (project) => {
    const nextItems = project.items.filter((item) => {
      if (item.id !== sourceItemId) return true;
      if (!canMutateWorkspaceContent(account, item)) return true;
      deletedItems.push({ ownerUserId: item.ownerUserId, itemId: item.id });
      return false;
    });
    if (nextItems.length === project.items.length) return undefined;
    deleted = true;
    return refreshProjectStats({ ...project, items: nextItems, updatedAt: now });
  });

  if (!deleted) throw new Error("Content item not found");
  await deleteContentPoolCollectionItemsForItemsFromDb(deletedItems);
}

export async function batchUpdateSourceItemStatus(sourceItemIds: string[], poolStatus: SourceUsageStatus, account?: WorkspaceAccessActor) {
  const ids = makeUniqueIds(sourceItemIds);
  const selectedIds = new Set(ids);
  const foundIds = new Set<string>();
  const updatedItems = new Map<string, NormalizedSourceItem>();
  const now = new Date().toISOString();

  await mutateContentProjectsForItemIdsInDb(ids, contentPoolMutationScope(account), (project) => {
    let changed = false;
    const items = project.items.map((item) => {
      if (!selectedIds.has(item.id) || !canMutateWorkspaceContent(account, item)) return item;
      changed = true;
      foundIds.add(item.id);
      const nextItem: NormalizedSourceItem = {
        ...item,
        poolStatus,
        analysis: item.analysis || analyzeSourceItem(item),
        productionPlan: undefined,
        lastSeenAt: item.lastSeenAt || now,
      };
      updatedItems.set(nextItem.id, nextItem);
      return nextItem;
    });
    return changed ? refreshProjectStats({ ...project, items, updatedAt: now }) : undefined;
  });

  return {
    items: Array.from(updatedItems.values()),
    updatedCount: foundIds.size,
    notFoundIds: ids.filter((id) => !foundIds.has(id)),
  };
}

export async function batchDeleteSourceItems(sourceItemIds: string[], account?: WorkspaceAccessActor) {
  const ids = makeUniqueIds(sourceItemIds);
  const selectedIds = new Set(ids);
  const foundIds = new Set<string>();
  const deletedItems: Array<{ ownerUserId?: string; itemId: string }> = [];
  const now = new Date().toISOString();

  await mutateContentProjectsForItemIdsInDb(ids, contentPoolMutationScope(account), (project) => {
    const nextItems = project.items.filter((item) => {
      const shouldDelete = selectedIds.has(item.id) && canMutateWorkspaceContent(account, item);
      if (shouldDelete) {
        foundIds.add(item.id);
        deletedItems.push({ ownerUserId: item.ownerUserId, itemId: item.id });
      }
      return !shouldDelete;
    });
    if (nextItems.length === project.items.length) return undefined;
    return refreshProjectStats({ ...project, items: nextItems, updatedAt: now });
  });

  if (foundIds.size) await deleteContentPoolCollectionItemsForItemsFromDb(deletedItems);
  return {
    deletedCount: foundIds.size,
    notFoundIds: ids.filter((id) => !foundIds.has(id)),
  };
}

export async function markSourceRewritten(sourceItemId: string, post: GeneratedPost, account?: WorkspaceAccessActor) {
  for (let attempt = 1; attempt <= sourceRewriteMaxAttempts; attempt += 1) {
    try {
      await markSourceRewrittenOnce(sourceItemId, post, account);
      return;
    } catch (error) {
      if (attempt >= sourceRewriteMaxAttempts || !isSourceRewriteRetryableError(error)) throw error;
      await delaySourceRewriteRetry(attempt);
    }
  }
}

async function markSourceRewrittenOnce(sourceItemId: string, post: GeneratedPost, account?: WorkspaceAccessActor) {
  const access = account || accessActorFromOwner(post.ownerUserId, post.ownerDisplayName);
  const nextStatus: SourceUsageStatus = post.status === "published" ? "published" : post.status === "approved" ? "approved" : "rewritten";
  await mutateSourceProjectsInDb(sourceItemId, (project) => {
    let changed = false;
    const items = project.items.map((item) => {
      if (item.id !== sourceItemId || !canMutateWorkspaceContent(access, item)) return item;
      const currentStatus = item.poolStatus || "new";
      const shouldCountUsage = rankStatus(currentStatus) < rankStatus("rewritten");
      if (rankStatus(currentStatus) >= rankStatus(nextStatus) && item.analysis) return item;
      changed = true;
      return { ...item, poolStatus: rankStatus(nextStatus) > rankStatus(currentStatus) ? nextStatus : currentStatus,
        usedCount: shouldCountUsage ? (item.usedCount || 0) + 1 : item.usedCount || 0,
        analysis: item.analysis || analyzeSourceItem(item) };
    });
    if (!changed) return undefined;
    const count = (status: SourceUsageStatus) => items.filter((item) => item.poolStatus === status).length;
    return { ...project, items, updatedAt: new Date().toISOString(),
      newItems: count("new"), rewrittenItems: count("rewritten"), approvedItems: count("approved"), publishedItems: count("published"),
      analyzedItems: items.filter((item) => item.analysis).length };
  });
}

function isSourceRewriteRetryableError(error: unknown) {
  const code = typeof (error as { code?: unknown })?.code === "string" ? (error as { code: string }).code : "";
  const message = error instanceof Error ? error.message : String(error || "");
  return code === "40P01" || code === "40001" || /\bdeadlock\b/i.test(message) || message.includes("\u6b7b\u9501");
}

function delaySourceRewriteRetry(attempt: number) {
  return new Promise<void>((resolve) => setTimeout(resolve, sourceRewriteRetryDelayMs * attempt));
}

export function calculateHotScore(item: NormalizedSourceItem) {
  const metrics = item.metrics;
  const reach = metrics.plays || metrics.views || metrics.reads || 0;
  const engagement =
    (metrics.likes || 0) * 1 +
    (metrics.comments || 0) * 4 +
    (metrics.collects || 0) * 5 +
    (metrics.shares || 0) * 6;
  const reachScore = Math.log10(Math.max(reach, 1)) * 12;
  const engagementScore = Math.log10(Math.max(engagement, 1)) * 18;
  const mediaScore = item.mediaType === "mixed" ? 12 : item.mediaType === "video" || item.mediaType === "image" ? 8 : 2;
  const completenessScore = [item.title, item.contentText, item.sourceUrl].filter(Boolean).length * 4;
  return Math.round(Math.min(reachScore + engagementScore + mediaScore + completenessScore, 100));
}

export function analyzeSourceItem(item: NormalizedSourceItem): ViralAnalysis {
  const text = `${item.title || ""}\n${item.contentText || ""}`;
  const metrics = item.metrics;
  const topMetric =
    (metrics.collects || 0) > (metrics.comments || 0) && (metrics.collects || 0) > (metrics.shares || 0)
      ? "收藏驱动"
      : (metrics.comments || 0) > (metrics.shares || 0)
        ? "讨论驱动"
        : (metrics.shares || 0) > 0
          ? "传播驱动"
          : "点击驱动";
  const angle = /测评|体验|实测|评测|试驾/.test(text)
    ? "真实体验/测评"
    : /价格|性价比|优惠|预算/.test(text)
      ? "价格与购买决策"
      : /安全|智驾|技术|AI|芯片/.test(text)
        ? "技术可信度"
        : /空间|座椅|家庭|出行/.test(text)
          ? "生活场景"
          : "热点观点";

  return {
    hook: item.title || firstSentence(item.contentText) || "用热点关键词快速建立注意力",
    angle,
    structure: inferStructure(text),
    emotion: inferEmotion(text, topMetric),
    rewriteDirection: `保留“${angle}”角度，换成品牌自己的素材和观点，避免复述原文表达。`,
    visualSuggestion: item.mediaType === "video" ? "优先截取视频中的产品关键帧，补充 2-3 张功能/场景图。" : "沿用首图信息密度，强化产品主体与关键词。",
    risk: "注意不要照搬原文句式、标题结构和图片排版，涉及数据或对比时需要二次核验。",
    keywords: extractKeywords(text),
  };
}

function normalizeContentPoolItemForRead(item: NormalizedSourceItem, observedAt: string): NormalizedSourceItem {
  const enrichedItem = enrichSourceTimestamps(item, observedAt);
  const storedImages = normalizeContentImageUrls(enrichedItem.images || []);
  const rawDouyinImages = enrichedItem.platform === "douyin" && !enrichedItem.manualEditedFields?.includes("images") ? extractDouyinCarouselImageUrls(enrichedItem.raw) : [];
  const images = rawDouyinImages.length ? rawDouyinImages : storedImages;
  const rawImageRepairApplied =
    rawDouyinImages.length > 0 && rawDouyinImages.join("\n") !== storedImages.join("\n");
  const downloadedImages = rawImageRepairApplied ? undefined : getAlignedSourceDownloads({ ...enrichedItem, images });
  const cleanDownloadedImageSet = new Set(downloadedImages || []);
  const droppedDownloadedImageSet = new Set((enrichedItem.downloadedImages || []).filter((url) => !cleanDownloadedImageSet.has(url)));
  const videoFrames = normalizeVideoFrames(enrichedItem.videoFrames);
  const normalizedItem: NormalizedSourceItem = {
    ...enrichedItem,
    images,
    downloadedImages,
    cachedImageUrlsBySource: rawImageRepairApplied ? undefined : enrichedItem.cachedImageUrlsBySource,
    videoFrames,
    mediaUrls: replaceVideoFrameUrlsInMediaUrls(
      mergeStringArrays(
        enrichedItem.mediaUrls?.filter((url) => !isLikelyNonContentImageUrl(url) && !droppedDownloadedImageSet.has(url)),
        downloadedImages,
        images,
      ),
      videoFrames,
    ),
    productionPlan: undefined,
  };
  return {
    ...normalizedItem,
    mediaCache: buildMediaCacheStatus(normalizedItem),
  };
}

function refreshProjectStats(project: ContentProject): ContentProject {
  const platforms: Partial<Record<Platform, number>> = {};
  const observedAt = project.lastCrawledAt || project.updatedAt || new Date().toISOString();
  const items = project.items.map((item) => normalizeContentPoolItemForRead(item, observedAt)).filter(isValidSourceItem);
  const countByStatus = (status: SourceUsageStatus) => items.filter((item) => item.poolStatus === status).length;
  items.forEach((item) => {
    platforms[item.platform] = (platforms[item.platform] || 0) + 1;
  });
  return {
    ...project,
    items,
    totalItems: items.length,
    newItems: countByStatus("new"),
    analyzedItems: items.filter((item) => item.analysis).length,
    rewrittenItems: countByStatus("rewritten"),
    approvedItems: countByStatus("approved"),
    publishedItems: countByStatus("published"),
    platforms,
  };
}

function createContentProject(query: string, normalizedQuery: string, now: string, owner?: { ownerUserId: string; ownerDisplayName: string }): ContentProject {
  return {
    id: `project-${normalizedQuery || Date.now()}`,
    ...owner,
    query,
    normalizedQuery,
    createdAt: now,
    updatedAt: now,
    lastCrawledAt: now,
    totalItems: 0,
    newItems: 0,
    analyzedItems: 0,
    rewrittenItems: 0,
    approvedItems: 0,
    publishedItems: 0,
    platforms: {},
    items: [],
  };
}

function isValidSourceItem(item: NormalizedSourceItem) {
  const hasContent = Boolean(item.title || item.contentText || item.images?.length || item.videoUrl || item.sourceUrl);
  if (!hasContent) return false;
  return true;
}

function canMutateWorkspaceContent(account: WorkspaceAccessActor | undefined, item: NormalizedSourceItem) {
  if (!account) return true;
  return canAccessWorkspaceOwner(account, item.ownerUserId);
}

function contentPoolMutationScope(account: WorkspaceAccessActor | undefined) {
  return account && !isWorkspaceAdmin(account) ? { ownerUserId: account.id } : undefined;
}

function normalizeQuery(value: string) {
  return value.trim().toLowerCase().replace(/\s+/g, "-").replace(/[^a-z0-9\u3400-\u9fff_-]+/gi, "").slice(0, 80);
}

function normalizeProjectKey(query: string, ownerUserId?: string) {
  const base = normalizeQuery(query);
  const owner = ownerUserId ? normalizeQuery(ownerUserId) : "";
  return owner ? `${base || "project"}--owner-${owner}`.slice(0, 120) : base;
}

function mergeStringArrays(...groups: Array<string[] | undefined>) {
  return Array.from(new Set(groups.flatMap((group) => group || []).filter(Boolean)));
}

function normalizeVideoFrames(frames: NormalizedSourceItem["videoFrames"]) {
  const selectedFrames = selectBestVideoHighlightFrames(frames);
  return selectedFrames.length ? selectedFrames : undefined;
}

function makeUniqueIds(values: string[]) {
  return Array.from(new Set(values.map((value) => value.trim()).filter(Boolean)));
}

async function contentPoolSelectionContext(account: WorkspaceAccessActor | undefined, filter: ContentPoolSelectionFilter, full = false) {
  const [sourceProjects, collections, memberships] = await Promise.all([
    full ? Promise.resolve([]) : readContentPoolSelectionProjects(account),
    listContentPoolCollectionsFromDb(),
    listContentPoolCollectionItemsFromDb(),
  ]);
  const visibleCollections = account
    ? collections.filter((collection) => canAccessWorkspaceOwner(account, collection.ownerUserId))
    : collections;
  // Dropdown counts need content presence, not expensive timestamp/media-cache
  // normalization for every item outside the selected project/collection.
  const validProjects = sourceProjects.map((project) => ({ ...project, items: project.items.filter((item) =>
    Boolean(item.title || item.contentText || item.videoUrl || item.sourceUrl || normalizeContentImageUrls(item.images || []).length)) }));
  const projectSummaries = contentPoolSelectionProjects(validProjects);
  let candidates = validProjects;
  if (full) {
    let ids: string[] | undefined;
    if (filter.collectionId) {
      // Reuse the owner-aware collection scoping below to validate the root and
      // descendants. Full reads retain raw repairs, including image-only items.
      const root = visibleCollections.find((collection) => collection.id === filter.collectionId);
      if (!root) throw new Error("Content-pool collection not found.");
      const collectionIds = new Set([root.id, ...(filter.includeDescendants ? contentPoolCollectionDescendantIds(visibleCollections, root.id) : [])]);
      ids = makeUniqueIds(memberships.filter((entry) => collectionIds.has(entry.collectionId)).map((entry) => entry.itemId));
    }
    candidates = await readSelectedContentPoolProjects(ids, account, filter.projectId);
  }
  const scoped = scopeContentPoolProjectsByCollection(candidates, filter, visibleCollections, memberships)
    .filter((project) => !filter.projectId || project.id === filter.projectId);
  const projects = scoped.map(refreshProjectStats);
  return { projects, collections: visibleCollections, projectSummaries };
}

async function readContentPoolSelectionProjects(account?: WorkspaceAccessActor): Promise<ContentProject[]> {
  return contentPoolProjectsFromRows(await readContentPoolSelectionRowsFromDb(account && !isWorkspaceAdmin(account) ? account.id : undefined))
    .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt) || left.id.localeCompare(right.id));
}

async function readSelectedContentPoolProjects(itemIds: string[] | undefined, account?: WorkspaceAccessActor, projectId?: string) {
  return contentPoolProjectsFromRows(await readContentPoolItemRowsFromDb(itemIds, account && !isWorkspaceAdmin(account) ? account.id : undefined, projectId));
}

function contentPoolProjectsFromRows(rows: ContentPoolDeskLightRow[]): ContentProject[] {
  const projects = new Map<string, ContentProject>();
  for (const row of rows) {
    let project = projects.get(row.projectId);
    if (!project) {
      project = {
        ...createContentProject(row.projectName, row.normalizedQuery, row.createdAt),
        id: row.projectId,
        ownerUserId: row.ownerUserId,
        updatedAt: row.projectUpdatedAt,
        lastCrawledAt: row.projectLastCrawledAt,
      };
      projects.set(project.id, project);
    }
    project.items.push(row.item as NormalizedSourceItem);
  }
  return [...projects.values()];
}

function scopeContentPoolProjectsByCollection(
  projects: ContentProject[],
  filter: ContentPoolSelectionFilter,
  collections: ContentPoolCollection[],
  memberships: ContentPoolCollectionMembership[],
) {
  if (!filter.collectionId) return projects;
  const root = collections.find((collection) => collection.id === filter.collectionId);
  if (!root) throw new Error("Content-pool collection not found.");
  const collectionIds = new Set([root.id]);
  if (filter.includeDescendants) {
    for (const id of contentPoolCollectionDescendantIds(collections, root.id)) collectionIds.add(id);
  }
  return filterProjectsByCollection(projects, memberships, collectionIds);
}

function buildContentPoolTagSuggestions(
  projects: ContentProject[],
  tagRows: ContentPoolTag[],
  options: { query?: string; limit?: number; ownerUserId?: string } = {},
): ContentPoolTagSuggestion[] {
  const query = String(options.query || "").normalize("NFKC").trim().toLocaleLowerCase();
  const colors = contentPoolTagColorMap(tagRows, options.ownerUserId);
  const counts = new Map<string, ContentPoolTagSuggestion>();
  for (const project of projects) {
    for (const item of project.items) {
      for (const label of normalizeContentPoolCustomTags(item.customTags)) {
        if (query && !label.normalize("NFKC").toLocaleLowerCase().includes(query)) continue;
        const key = contentPoolCustomTagKey(label);
        const current = counts.get(key);
        counts.set(key, current
          ? { ...current, count: current.count + 1 }
          : { key, label, color: colors.get(key) || contentPoolTagColor(key), count: 1 });
      }
    }
  }
  const limit = Math.max(1, Math.min(500, Math.trunc(options.limit || 20)));
  return [...counts.values()]
    .sort((left, right) => right.count - left.count || left.label.localeCompare(right.label, "zh-CN"))
    .slice(0, limit);
}

function buildContentPoolItemPresence(projects: ContentProject[]) {
  const owned = new Set<string>();
  const unowned = new Set<string>();
  for (const project of projects) {
    for (const item of project.items) {
      if (item.ownerUserId) owned.add(`${item.ownerUserId}\u0000${item.id}`);
      else unowned.add(item.id);
    }
  }
  return { owned, unowned };
}

function contentPoolMembershipItemExists(
  presence: { owned: Set<string>; unowned: Set<string> },
  membership: ContentPoolCollectionMembership,
) {
  return presence.owned.has(`${membership.ownerUserId}\u0000${membership.itemId}`) || presence.unowned.has(membership.itemId);
}

async function readPool(): Promise<StoredContentPool> {
  return { projects: await readContentProjectsFromDb() };
}

function rankStatus(status?: SourceUsageStatus) {
  const order: Record<SourceUsageStatus, number> = {
    new: 0,
    analyzed: 1,
    rewritten: 2,
    approved: 3,
    published: 4,
  };
  return order[status || "new"];
}

function shouldKeepManualContentTagging(item: NormalizedSourceItem) {
  return item.contentTagging?.updatedBy === "user";
}

function shouldKeepManualVisualTagging(item: NormalizedSourceItem) {
  return Boolean(item.visualTagging?.assets?.some((asset) => asset.updatedBy === "user"));
}

function chooseContentTagging(next: NormalizedSourceItem, previous: NormalizedSourceItem) {
  if (next.contentTagging?.status === "success") return next.contentTagging;
  return previous.contentTagging || next.contentTagging;
}

function chooseVisualTagging(next: NormalizedSourceItem, previous: NormalizedSourceItem) {
  if (next.visualTagging?.status === "success") return next.visualTagging;
  return previous.visualTagging || next.visualTagging;
}

function firstSentence(value?: string) {
  return value?.split(/[。！？\n]/).map((item) => item.trim()).find(Boolean);
}

function inferStructure(text: string) {
  if (/^\s*#/.test(text) || (text.match(/#/g) || []).length >= 2) return "话题标签开场 -> 核心观点 -> 数据/体验补充";
  if (/[:：]/.test(text)) return "强观点标题 -> 分点说明 -> 行动/结论";
  if (text.length > 180) return "铺垫场景 -> 展开细节 -> 形成判断";
  return "短钩子 -> 单点卖点 -> 快速收束";
}

function inferEmotion(text: string, topMetric: string) {
  if (/震惊|疯|爆|硬刚|全网|最/.test(text)) return `强刺激/冲突感，偏${topMetric}`;
  if (/放心|安全|稳定|可靠/.test(text)) return `信任感，偏${topMetric}`;
  if (/体验|沉浸|实测|试驾/.test(text)) return `代入感，偏${topMetric}`;
  return `好奇心，偏${topMetric}`;
}

function extractKeywords(text: string) {
  const matches = text.match(/#[^#\s]+#/g) || [];
  const hashtags = matches.map((item) => item.replace(/#/g, "")).slice(0, 5);
  const terms = ["小鹏", "智驾", "AI", "空间", "安全", "测评", "体验", "价格"].filter((term) => text.includes(term));
  return Array.from(new Set([...hashtags, ...terms])).slice(0, 8);
}
