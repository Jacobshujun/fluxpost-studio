import { applyScheduleActivation, effectiveScheduleParameters, filterScheduleImageValues, normalizeScheduleImageKeys, normalizeScheduleInputControls, scheduleParameterEnabled, validateScheduleTextOnly } from "./schedule-activation";
import { canvasLibraryOrder } from "../library-asset-order";
import { normalizeLibraryColor } from "../library-color";
import { createHash, randomUUID } from "node:crypto";
import {
  createCanvasScheduleInDb,
  deferCanvasRunQueueItems,
  deleteCanvasScheduleFromDb,
  fanOutCanvasScheduleV2ChildrenInDb,
  getCanvasRunFromDb,
  getCanvasScheduleFromDb,
  launchCanvasScheduleInDb,
  listCanvasNodeRunsFromDb,
  listCanvasSchedulesFromDb,
  updateCanvasScheduleInDb,
} from "../database";
import { recordExecutionLog } from "../activity-log";
import { getGeneratedPost, updateGeneratedPost } from "../generated-posts";
import { freezeCompetitorWorkbook } from "../competitor-workbook";
import { listCopyLibraryEntries } from "../copy-library";
import { listLibraryAssets } from "../library-assets";
import { freezeContentPoolItemsByIds, getContentPoolSelectionItem, getSourceItemsByIds, listContentPoolSelection, resolveContentPoolSelection } from "../content-pool";
import { freezeContentPoolSelectionItem, normalizeContentPoolSelectionFilter } from "../content-pool-selection";
import type { CopyLibraryEntry, LibraryAsset } from "../types";
import {
  assertCanAccessWorkspaceRecord,
  canAccessWorkspaceOwner,
  filterWorkspaceOwnedRecords,
  scopeWorkspaceOwner,
  type WorkspaceAccessActor,
} from "../workspace-ownership";
import { buildCanvasRunPlan, collectDescendants } from "./graph";
import { getCanvasBatchBindableFields, getCanvasNodeDefinition, getCanvasNodeExecutionMode } from "./registry";
import { isCanvasSourceVideoSnapshot } from "./source-video-contract";
import { resolveCanvasSourceVideos } from "./source-video-service";
import { canvasCollectionScheduleDefinition } from "./content-collection-schedule";
import { canvasVideoSnapshotsFromConfig } from "./video-loader";
import {
  cancelCanvasRun,
  canvasNodeRequiresImageConfirmation,
  createCanvasRunFromGraph,
  ensureCanvasRunWorker,
  getCanvasRun,
  prepareCanvasRunFromGraph,
  retryCanvasNode,
} from "./runs";
import {
  applyCanvasScheduleV2Parameters,
  canvasScheduleParameterSampleCount,
  createCanvasScheduleV2AggregateGraph,
  createCanvasScheduleV2ChildGraph,
  expandCompetitorWorkbookScheduleV2,
  expandCanvasScheduleV2,
  extractCanvasScheduleV2Artifacts,
  extractCanvasScheduleV2SharedArtifacts,
  type ResolvedCanvasScheduleParameter,
  validateCanvasScheduleV2AggregateGraph,
  validateCanvasScheduleV2Definition,
  validateCanvasScheduleV2ExpandedGraph,
  validateCanvasScheduleV2SharedGraph,
} from "./scheduler-v2";
import type {
  CanvasArtifact,
  CanvasGraph,
  CanvasNode,
  CanvasNodeRun,
  CanvasPromptStrategy,
  CanvasRun,
  CanvasSchedule,
  CanvasScheduleAssetFilter,
  CanvasScheduleAssetSnapshot,
  CanvasScheduleAggregateArtifact,
  CanvasScheduleBatch,
  CanvasScheduleBindings,
  CanvasScheduleContentTask,
  CanvasScheduleCopyFilter,
  CanvasScheduleCopySnapshot,
  CanvasScheduleContentPoolFilter,
  CanvasScheduleImageTask,
  CanvasScheduleLeafStatus,
  CanvasScheduleParameter,
  CanvasScheduleParameterValue,
  CanvasScheduleStatus,
  CanvasScheduleTaskStatus,
  CanvasScheduleV2Definition,
  CanvasScheduleV2ChildTask,
  CanvasScheduleV2MainTask,
  CanvasScheduleV2SharedArtifact,
  CanvasSchedulerRole,
} from "./types";
import { CANVAS_REQUIRED_SCHEDULER_ROLES, CANVAS_SCHEDULER_ROLES, CANVAS_SCHEDULER_ROLE_LABELS } from "./types";
import { getCanvasWorkflow } from "./workflows";
import { canvasScheduleIterationSummary, requireFailedIterationNode } from "./iteration-summary";
import { canvasImageRequestRequiresConfirmation } from "./image-request";
import type { CanvasScheduleIterationDetails } from "./types";

const maxScheduleBatches = 20;
const maxImageTasks = 2_000;
const maxScenesPerBatch = 500;
const maxVehiclesPerContent = 16;
export const CONTENT_POOL_SCHEDULE_LIMIT = 200;
const terminalRunStatuses = new Set(["completed", "partial", "failed", "cancelled"]);
const mutableScheduleStatuses = new Set<CanvasScheduleStatus>(["draft", "ready"]);

type ScheduleBatchDraft = Pick<CanvasScheduleBatch,
  "id" | "name" | "strategy" | "sceneFilter" | "sceneCount" | "vehicleFilter" | "vehicleCountMin" | "vehicleCountMax" | "copyFilter"
>;

type SchedulerGlobalState = typeof globalThis & {
  __fluxpostCanvasScheduler?: { active: boolean; sequence: number };
};

const schedulerState = ((globalThis as SchedulerGlobalState).__fluxpostCanvasScheduler ||= { active: false, sequence: 0 });

export class CanvasScheduleRevisionConflictError extends Error {
  constructor() {
    super("This batch schedule changed in another tab. Refresh it before saving again.");
    this.name = "CanvasScheduleRevisionConflictError";
  }
}

export async function listCanvasSchedules(account: WorkspaceAccessActor) {
  await reconcileCanvasSchedules();
  kickCanvasSchedulerWorker();
  return filterWorkspaceOwnedRecords(await listCanvasSchedulesFromDb(), account).map(normalizeStoredSchedule);
}

export async function getCanvasSchedule(scheduleId: string, account: WorkspaceAccessActor) {
  await reconcileCanvasSchedules([scheduleId]);
  const schedule = await getCanvasScheduleFromDb(scheduleId);
  if (!schedule || !canAccessWorkspaceOwner(account, schedule.ownerUserId)) return undefined;
  assertNoRetiredGeneratedImageFilters(schedule);
  const normalized = normalizeStoredSchedule(schedule);
  if (isCanvasScheduleV2(normalized)) {
    const repairs = normalized.definition.childResult.artifactKind === "images" ? await findCanvasScheduleImageRepairs(normalized, account) : [];
    normalized.imageRepair = summarizeCanvasScheduleImageRepairs(repairs);
    const uncertainChildren = new Set(repairs.filter((repair) => repair.uncertainCount).map((repair) => repair.childId));
    for (const main of normalized.mainTasks) {
      for (const child of main.childTasks) {
        if (uncertainChildren.has(child.id)) child.imageRepairable = true;
      }
      if (!main.mainRunId || main.aggregateRetryPending || !["failed", "partial"].includes(main.status)) continue;
      const current = await getCanvasRun(main.mainRunId, account);
      const node = current && await findCanvasScheduleAggregateImageRetry(normalized, main, current, account);
      if (node) main.uncertainAggregateImageAttemptId = node.id;
    }
  }
  return normalized;
}

export async function getCanvasScheduleIterationDetails(
  scheduleId: string,
  account: WorkspaceAccessActor,
  input: { mainTaskId: string; childTaskId?: string; phase: "child" | "shared" },
): Promise<CanvasScheduleIterationDetails> {
  const schedule = await requireSchedule(scheduleId, account);
  if (!isCanvasScheduleV2(schedule)) throw new Error("V2 schedule not found");
  const main = schedule.mainTasks.find((entry) => entry.id === input.mainTaskId);
  const child = main?.childTasks.find((entry) => entry.id === input.childTaskId);
  const runId = input.phase === "shared" ? main?.sharedRunId : child?.runId;
  if (!runId) throw new Error("Schedule iteration task not found");
  const current = await getCanvasRun(runId, account);
  if (!current || current.run.ownerUserId !== schedule.ownerUserId) throw new Error("Schedule iteration run not found");
  const batch = current.run.batchContext;
  if (batch?.schemaVersion !== 2 || batch.scheduleId !== schedule.id || batch.mainTaskId !== main!.id
    || batch.phase !== input.phase || (input.phase === "child" && batch.childTaskId !== child!.id)) {
    throw new Error("Schedule iteration run identity mismatch.");
  }
  const attempts = latestNodeAttempts(current.nodeRuns);
  const summaries = canvasScheduleIterationSummary(current.run.graphSnapshot, current.nodeRuns);
  const regions: CanvasScheduleIterationDetails["regions"] = [];
  for (const summary of summaries) {
    const metadata = attempts.get(summary.nodeId)!.internalMetadata!.iteration!;
    const items: CanvasScheduleIterationDetails["regions"][number]["items"] = [];
    for (const item of metadata.items) {
      const imageRun = await getCanvasRunFromDb(item.runId);
      if (imageRun && (imageRun.ownerUserId !== current.run.ownerUserId
        || imageRun.iterationContext?.parentRunId !== current.run.id
        || imageRun.iterationContext.regionNodeId !== summary.nodeId
        || imageRun.iterationContext.itemId !== item.id)) throw new Error("Iteration child identity mismatch.");
      const status = imageRun?.status || item.status;
      const failure = imageRun && ["failed", "partial", "cancelled"].includes(status)
        ? findFailedCanvasNode(imageRun, await listCanvasNodeRunsFromDb(imageRun.id)) : undefined;
      const failedNode = failure && imageRun?.graphSnapshot.nodes.find((node) => node.id === failure.nodeId);
      items.push({ index: item.index + 1, status, sourceUrl: item.source.url,
        error: imageRun ? imageRun.error : item.error,
        failedNodeLabel: failedNode ? failedNode.label || getCanvasNodeDefinition(failedNode.type, failedNode.version)?.label : undefined });
    }
    const failures = items.filter((item) => ["failed", "partial", "cancelled"].includes(item.status));
    regions.push({ ...summary, items,
      completed: items.filter((item) => item.status === "completed").length,
      failed: failures.length,
      pending: items.filter((item) => ["queued", "running"].includes(item.status)).length,
      failures: failures.map((item) => ({ index: item.index, ...(item.error ? { error: item.error } : {}) })),
    });
  }
  return { runId, runStatus: current.run.status, regions };
}

export async function createCanvasSchedule(account: WorkspaceAccessActor, input: { workflowId: string; name?: string; schemaVersion?: 1 | 2 }) {
  const workflow = await getCanvasWorkflow(input.workflowId, account);
  if (!workflow) throw new Error("Canvas workflow not found");
  const now = new Date().toISOString();
  const schemaVersion = input.schemaVersion === 1 ? 1 : 2;
  const schedule: CanvasSchedule = {
    id: `canvas-schedule-${Date.now()}-${randomUUID().slice(0, 8)}`,
    ...scopeWorkspaceOwner(account),
    ...scopeCanvasScheduleCreator(account),
    name: normalizeName(input.name, `${workflow.name} 批量任务`),
    revision: 1,
    workflowId: workflow.id,
    workflowRevision: workflow.revision,
    status: "draft",
    schemaVersion,
    batches: schemaVersion === 1 ? [newScheduleBatch(now, 1)] : [],
    definition: schemaVersion === 2 ? defaultCanvasScheduleV2Definition(workflow.graph) : undefined,
    mainTasks: schemaVersion === 2 ? [] : undefined,
    totalMainTasks: schemaVersion === 2 ? 0 : undefined,
    totalChildTasks: schemaVersion === 2 ? 0 : undefined,
    totalContentTasks: 0,
    totalImageTasks: 0,
    createdAt: now,
    updatedAt: now,
  };
  return createCanvasScheduleInDb(schedule);
}

export async function updateCanvasScheduleDraft(
  scheduleId: string,
  account: WorkspaceAccessActor,
  input: { revision: number; name?: string; batches?: ScheduleBatchDraft[]; definition?: CanvasScheduleV2Definition },
) {
  assertNoRetiredGeneratedImageFilters(input);
  const current = await requireSchedule(scheduleId, account);
  if (!mutableScheduleStatuses.has(current.status)) throw new Error("Launched schedules are immutable. Duplicate this schedule to edit it.");
  assertRevision(current, input.revision);
  const now = new Date().toISOString();
  if (isCanvasScheduleV2(current)) {
    if (!input.definition) throw new Error("V2 batch definition is required.");
    if (input.definition.parameters.some((parameter) => parameter.source.mode === "competitor-workbook") && account.role !== "admin") {
      throw new Error("Only workspace administrators can configure local workbooks.");
    }
    const next: CanvasSchedule = {
      ...current,
      name: input.name === undefined ? current.name : normalizeName(input.name, current.name),
      revision: current.revision + 1,
      status: "draft",
      definition: normalizeCanvasScheduleV2Definition(input.definition),
      mainTasks: [],
      previewRevision: undefined,
      workflowSnapshot: undefined,
      workflowSourceSnapshot: undefined,
      totalContentTasks: 0,
      totalImageTasks: 0,
      totalMainTasks: 0,
      totalChildTasks: 0,
      error: undefined,
      updatedAt: now,
    };
    await saveUpdatedSchedule(next, current.revision);
    return next;
  }
  const batches = input.batches === undefined
    ? current.batches.map(stripBatchRuntime)
    : normalizeBatches(input.batches, current.batches, now);
  const next: CanvasSchedule = {
    ...current,
    name: input.name === undefined ? current.name : normalizeName(input.name, current.name),
    revision: current.revision + 1,
    status: "draft",
    batches,
    bindings: undefined,
    previewRevision: undefined,
    workflowSnapshot: undefined,
    totalContentTasks: 0,
    totalImageTasks: 0,
    error: undefined,
    updatedAt: now,
  };
  await saveUpdatedSchedule(next, current.revision);
  return next;
}

export async function preflightCanvasSchedule(scheduleId: string, account: WorkspaceAccessActor, revision: number) {
  const current = await requireSchedule(scheduleId, account);
  if (!mutableScheduleStatuses.has(current.status)) throw new Error("Only draft schedules can be previewed.");
  assertRevision(current, revision);
  if (isCanvasScheduleV2(current)) return preflightCanvasScheduleV2(current, account);
  const workflow = await requireScheduleWorkflow(current, account, true);
  const usesCopyLibrary = current.batches.some((batch) => batch.copyFilter !== undefined);
  const bindings = validateCanvasSchedulerBindings(workflow.graph, usesCopyLibrary);
  const now = new Date().toISOString();
  const batches: CanvasScheduleBatch[] = [];
  let totalImageTasks = 0;
  for (const batch of current.batches) {
    const scenePool = await resolveScheduleAssetPool(account, batch.sceneFilter);
    const vehiclePool = await resolveScheduleAssetPool(account, batch.vehicleFilter);
    const copyPool = batch.copyFilter ? await resolveScheduleCopyPool(account, batch.copyFilter) : undefined;
    const scenes = batch.sceneFilter.mode === "manual"
      ? scenePool
      : sampleCanvasAssets(scenePool, batch.sceneCount);
    if (!scenes.length) throw new Error(`${batch.name}: 场景素材池为空。`);
    const copies = copyPool ? assignCanvasScheduleCopies(copyPool, scenes.length, batch.name) : undefined;
    if (batch.vehicleCountMax > vehiclePool.length) {
      throw new Error(`${batch.name}: 车型素材池只有 ${vehiclePool.length} 张，无法满足最多 ${batch.vehicleCountMax} 张的不重复抽样。`);
    }
    const contentTasks = scenes.map((scene, index) => makeContentTask(scene, vehiclePool, batch, now, undefined, copies?.[index]));
    totalImageTasks += contentTasks.reduce((sum, task) => sum + task.imageTasks.length, 0);
    if (totalImageTasks > maxImageTasks) throw new Error(`本次调度包含 ${totalImageTasks} 个图片子任务，超过 V1 上限 ${maxImageTasks}。`);
    batches.push({ ...stripBatchRuntime(batch), status: "ready", contentTasks, updatedAt: now });
  }
  const next: CanvasSchedule = {
    ...current,
    revision: current.revision + 1,
    workflowRevision: workflow.revision,
    status: "ready",
    batches,
    bindings,
    previewRevision: previewFingerprint(batches),
    totalContentTasks: batches.reduce((sum, batch) => sum + batch.contentTasks.length, 0),
    totalImageTasks,
    error: undefined,
    updatedAt: now,
  };
  await saveUpdatedSchedule(next, current.revision);
  return next;
}

export async function resampleCanvasSchedule(
  scheduleId: string,
  account: WorkspaceAccessActor,
  input: { revision: number; batchId: string; contentTaskId?: string },
) {
  const current = await requireSchedule(scheduleId, account);
  if (current.status !== "ready") throw new Error("Run preflight before resampling.");
  assertRevision(current, input.revision);
  const batch = current.batches.find((item) => item.id === input.batchId);
  if (!batch) throw new Error("Batch not found");
  const vehiclePool = await resolveScheduleAssetPool(account, batch.vehicleFilter);
  if (batch.vehicleCountMax > vehiclePool.length) throw new Error(`${batch.name}: 车型素材池数量不足。`);
  const copies = !input.contentTaskId && batch.copyFilter
    ? assignCanvasScheduleCopies(await resolveScheduleCopyPool(account, batch.copyFilter), batch.contentTasks.length, batch.name)
    : undefined;
  const now = new Date().toISOString();
  let foundContent = !input.contentTaskId;
  const batches = current.batches.map((item) => item.id !== batch.id ? item : {
    ...item,
    contentTasks: item.contentTasks.map((task, index) => {
      if (input.contentTaskId && task.id !== input.contentTaskId) return task;
      foundContent = true;
      return makeContentTask(task.scene, vehiclePool, item, now, task.id, input.contentTaskId ? task.copy : copies?.[index]);
    }),
    updatedAt: now,
  });
  if (!foundContent) throw new Error("Content task not found");
  const totalImageTasks = batches.reduce((sum, item) => sum + item.contentTasks.reduce((taskSum, task) => taskSum + task.imageTasks.length, 0), 0);
  if (totalImageTasks > maxImageTasks) throw new Error(`本次调度超过 ${maxImageTasks} 个图片子任务。`);
  const next: CanvasSchedule = {
    ...current,
    revision: current.revision + 1,
    batches,
    previewRevision: previewFingerprint(batches),
    totalImageTasks,
    updatedAt: now,
  };
  await saveUpdatedSchedule(next, current.revision);
  return next;
}

export async function launchCanvasSchedule(
  scheduleId: string,
  account: WorkspaceAccessActor,
  input: { revision: number; previewRevision: string },
) {
  assertNoRetiredGeneratedImageFilters({ scheduleId, input });
  const current = await requireSchedule(scheduleId, account);
  if (current.status !== "ready" || !current.previewRevision) throw new Error("Run preflight before launching this schedule.");
  assertRevision(current, input.revision);
  if (input.previewRevision !== current.previewRevision) throw new Error("The sampling preview changed. Review it again before launch.");
  if (isCanvasScheduleV2(current)) {
    const launched = await launchCanvasScheduleV2(current, account, input.previewRevision);
    await recordCanvasScheduleLaunch(launched, account);
    return launched;
  }
  const workflow = await requireScheduleWorkflow(current, account);
  const bindings = validateCanvasSchedulerBindings(workflow.graph, current.batches.some((batch) => batch.copyFilter !== undefined));
  if (stableSerialize(bindings) !== stableSerialize(current.bindings)) throw new Error("Canvas scheduler bindings changed after preflight.");
  await assertFrozenAssetsStillAvailable(current, account);

  const now = new Date().toISOString();
  const executionOwner = scopeWorkspaceOwner(account);
  const creator = scopeCanvasScheduleCreatorFromSchedule(current);
  const executionWorkflow = { ...workflow, ...executionOwner };
  let sequence = 0;
  const batches = current.batches.map((batch) => ({
    ...batch,
    status: "queued" as const,
    contentTasks: batch.contentTasks.map((content) => ({
      ...content,
      status: "queued" as const,
      imageTasks: content.imageTasks.map((imageTask) => ({
        ...imageTask,
        status: "queued" as const,
        runId: imageRunId(imageTask.id),
        updatedAt: now,
      })),
      updatedAt: now,
    })),
    updatedAt: now,
  }));
  const next: CanvasSchedule = {
    ...current,
    ...executionOwner,
    ...creator,
    executionOwnerUserId: executionOwner.ownerUserId,
    executionOwnerDisplayName: executionOwner.ownerDisplayName,
    revision: current.revision + 1,
    status: "queued",
    batches,
    bindings,
    workflowSnapshot: structuredClone(workflow.graph),
    launchedAt: now,
    completedAt: undefined,
    error: undefined,
    updatedAt: now,
  };
  const runs: CanvasRun[] = [];
  for (const entry of roundRobinImageTasks(next)) {
    const createdAt = new Date(Date.parse(now) + sequence++).toISOString();
    runs.push(prepareCanvasRunFromGraph({
      id: entry.imageTask.runId || imageRunId(entry.imageTask.id),
      workflow: executionWorkflow,
      graph: createSchedulerImageGraph(workflow.graph, bindings, entry.batch.strategy, entry.content.scene, entry.imageTask.vehicle),
      targetNodeIds: [bindings["image-target"]],
      batchContext: {
        scheduleId: next.id,
        batchId: entry.batch.id,
        contentTaskId: entry.content.id,
        imageTaskId: entry.imageTask.id,
        phase: "image",
      },
      createdAt,
    }));
  }
  try {
    await launchCanvasScheduleInDb(next, current.revision, runs);
  } catch (error) {
    if (error instanceof Error && error.message === "Canvas schedule revision conflict") throw new CanvasScheduleRevisionConflictError();
    throw error;
  }
  ensureCanvasRunWorker();
  kickCanvasSchedulerWorker();
  await recordCanvasScheduleLaunch(next, account);
  return next;
}

export async function duplicateCanvasSchedule(scheduleId: string, account: WorkspaceAccessActor) {
  const source = await requireSchedule(scheduleId, account);
  const workflow = await getCanvasWorkflow(source.workflowId, account);
  if (!workflow) throw new Error("Canvas workflow not found");
  const now = new Date().toISOString();
  const schedule: CanvasSchedule = {
    id: `canvas-schedule-${Date.now()}-${randomUUID().slice(0, 8)}`,
    ...scopeWorkspaceOwner(account),
    ...scopeCanvasScheduleCreator(account),
    name: scheduleDuplicateName(source.name, now),
    revision: 1,
    workflowId: workflow.id,
    workflowRevision: workflow.revision,
    status: "draft",
    schemaVersion: source.schemaVersion,
    batches: source.batches.map((batch, index) => ({
      ...stripBatchRuntime(batch),
      id: `canvas-batch-${randomUUID()}`,
      name: batch.name || `批次 ${index + 1}`,
      createdAt: now,
      updatedAt: now,
    })),
    definition: isCanvasScheduleV2(source) && source.definition
      ? normalizeCanvasScheduleV2Definition(source.definition)
      : undefined,
    mainTasks: isCanvasScheduleV2(source) ? [] : undefined,
    totalMainTasks: isCanvasScheduleV2(source) ? 0 : undefined,
    totalChildTasks: isCanvasScheduleV2(source) ? 0 : undefined,
    totalContentTasks: 0,
    totalImageTasks: 0,
    createdAt: now,
    updatedAt: now,
  };
  return createCanvasScheduleInDb(schedule);
}

export async function convertCanvasScheduleToV2(scheduleId: string, account: WorkspaceAccessActor) {
  const source = await requireSchedule(scheduleId, account);
  if (isCanvasScheduleV2(source)) return duplicateCanvasSchedule(scheduleId, account);
  if (source.batches.length !== 1) throw new Error("Convert one legacy batch at a time; this schedule contains multiple batches.");
  const workflow = await getCanvasWorkflow(source.workflowId, account);
  if (!workflow) throw new Error("Canvas workflow not found");
  const bindings = validateCanvasSchedulerBindings(workflow.graph, Boolean(source.batches[0].copyFilter));
  const batch = source.batches[0];
  const parameters: CanvasScheduleParameter[] = [
    {
      id: `canvas-v2-parameter-${randomUUID()}`,
      name: "主任务图片",
      scope: "main",
      valueType: "image",
      source: { mode: "library-filter", filter: structuredClone(batch.sceneFilter) },
      expansion: "each",
      binding: { nodeId: bindings["scene-input"], fieldKey: canvasScheduleImageBindingKey(workflow.graph, bindings["scene-input"]) },
    },
    {
      id: `canvas-v2-parameter-${randomUUID()}`,
      name: "子任务图片",
      scope: "child",
      valueType: "image",
      source: { mode: "library-filter", filter: structuredClone(batch.vehicleFilter) },
      expansion: "each",
      binding: { nodeId: bindings["vehicle-input"], fieldKey: canvasScheduleImageBindingKey(workflow.graph, bindings["vehicle-input"]) },
    },
    {
      id: `canvas-v2-parameter-${randomUUID()}`,
      name: "提示词分支",
      scope: "main",
      valueType: "enum",
      source: { mode: "fixed", values: [batch.strategy.slice(-1)] },
      expansion: "fixed",
      binding: { nodeId: bindings["prompt-switch"], fieldKey: "selectedInput" },
    },
  ];
  if (batch.copyFilter && bindings["copy-input"]) {
    parameters.push({
      id: `canvas-v2-parameter-${randomUUID()}`,
      name: "主任务文案",
      scope: "main",
      valueType: "copy",
      source: { mode: "copy-filter", filter: structuredClone(batch.copyFilter) },
      expansion: "each",
      binding: { nodeId: bindings["copy-input"], fieldKey: "entryId" },
    });
  }
  const definition: CanvasScheduleV2Definition = {
    parameters,
    expansion: { main: batch.copyFilter ? "zip" : "cartesian", child: "cartesian" },
    sharedOutputs: [],
    childResult: { nodeId: bindings["image-target"], outputPort: "images", artifactKind: "images" },
    mainTargetNodeId: bindings["content-target"],
    aggregationPolicy: "at-least-one",
  };
  const now = new Date().toISOString();
  return createCanvasScheduleInDb({
    id: `canvas-schedule-${Date.now()}-${randomUUID().slice(0, 8)}`,
    ...scopeWorkspaceOwner(account),
    ...scopeCanvasScheduleCreator(account),
    name: normalizeName(`${source.name} 灵活版`, "灵活批量任务"),
    revision: 1,
    workflowId: workflow.id,
    workflowRevision: workflow.revision,
    schemaVersion: 2,
    status: "draft",
    batches: [],
    definition,
    mainTasks: [],
    totalContentTasks: 0,
    totalImageTasks: 0,
    totalMainTasks: 0,
    totalChildTasks: 0,
    createdAt: now,
    updatedAt: now,
  });
}

export async function deleteCanvasSchedule(scheduleId: string, account: WorkspaceAccessActor) {
  const current = await requireSchedule(scheduleId, account);
  if (!mutableScheduleStatuses.has(current.status)) throw new Error("Only draft schedules can be deleted.");
  if (!(await deleteCanvasScheduleFromDb(current.id, current.ownerUserId))) throw new Error("Canvas schedule not found");
}

export async function setCanvasSchedulePaused(scheduleId: string, account: WorkspaceAccessActor, paused: boolean) {
  const current = await requireSchedule(scheduleId, account);
  if (paused && !["queued", "running"].includes(current.status)) throw new Error("Only active schedules can be paused.");
  if (!paused && current.status !== "paused") throw new Error("Only paused schedules can be resumed.");
  const now = new Date().toISOString();
  const next: CanvasSchedule = {
    ...current,
    revision: current.revision + 1,
    status: paused ? "paused" : "running",
    updatedAt: now,
  };
  await saveUpdatedSchedule(next, current.revision);
  await deferCanvasRunQueueItems(scheduleRunIds(next), paused);
  if (!paused) {
    ensureCanvasRunWorker();
    kickCanvasSchedulerWorker();
  }
  return next;
}

export async function cancelCanvasSchedule(scheduleId: string, account: WorkspaceAccessActor) {
  const current = await requireSchedule(scheduleId, account);
  if (!["queued", "running", "paused", "cancelled"].includes(current.status)) throw new Error("Only active schedules can be cancelled.");
  const now = new Date().toISOString();
  const next: CanvasSchedule = {
    ...current,
    revision: current.revision + 1,
    status: "cancelled",
    batches: current.batches.map((batch) => ({
      ...batch,
      status: "cancelled",
      contentTasks: batch.contentTasks.map((content) => ({
        ...content,
        status: terminalRunStatuses.has(content.status) ? content.status : "cancelled",
        imageTasks: content.imageTasks.map((task) => ({
          ...task,
          status: terminalRunStatuses.has(task.status) ? task.status : "cancelled",
          updatedAt: now,
        })),
        updatedAt: now,
      })),
      updatedAt: now,
    })),
    mainTasks: current.mainTasks?.map((main) => ({
      ...main,
      status: terminalRunStatuses.has(main.status) ? main.status : "cancelled",
      sharedStatus: main.sharedStatus && !terminalRunStatuses.has(main.sharedStatus) ? "cancelled" : main.sharedStatus,
      childTasks: main.childTasks.map((child) => ({
        ...child,
        status: terminalRunStatuses.has(child.status) ? child.status : "cancelled",
        updatedAt: now,
      })),
      updatedAt: now,
    })),
    completedAt: now,
    updatedAt: now,
  };
  await saveUpdatedSchedule(next, current.revision);
  for (const runId of scheduleRunIds(current)) {
    if (await getCanvasRunFromDb(runId)) await cancelCanvasRun(runId, ownerActor(current));
  }
  return next;
}

export async function retryCanvasScheduleImageTask(
  scheduleId: string,
  account: WorkspaceAccessActor,
  input: { batchId: string; contentTaskId: string; imageTaskId: string },
) {
  const current = await requireSchedule(scheduleId, account);
  const batch = current.batches.find((item) => item.id === input.batchId);
  const content = batch?.contentTasks.find((item) => item.id === input.contentTaskId);
  const imageTask = content?.imageTasks.find((item) => item.id === input.imageTaskId);
  if (!batch || !content || !imageTask?.runId) throw new Error("Image task not found");
  if (imageTask.status !== "failed") throw new Error("Only failed image tasks can be retried.");
  const run = await getCanvasRun(imageTask.runId, account);
  if (!run) throw new Error("Canvas child run not found");
  const failedNode = findFailedCanvasNode(run.run, run.nodeRuns);
  if (!failedNode) throw new Error("No failed Canvas node is available to retry.");
  await retryCanvasNode(run.run.id, failedNode.nodeId, account);
  const now = new Date().toISOString();
  const next: CanvasSchedule = {
    ...current,
    revision: current.revision + 1,
    status: "running",
    completedAt: undefined,
    batches: current.batches.map((item) => item.id !== batch.id ? item : {
      ...item,
      status: "running",
      contentTasks: item.contentTasks.map((task) => task.id !== content.id ? task : {
        ...task,
        status: "running",
        imageTasks: task.imageTasks.map((candidate) => candidate.id !== imageTask.id ? candidate : {
          ...candidate,
          status: "queued",
          error: undefined,
          updatedAt: now,
        }),
        updatedAt: now,
      }),
      updatedAt: now,
    }),
    updatedAt: now,
  };
  await saveUpdatedSchedule(next, current.revision, { resetCancellation: current.status === "cancelled" });
  kickCanvasSchedulerWorker();
  return next;
}

export async function retryCanvasScheduleV2ChildTask(
  scheduleId: string,
  account: WorkspaceAccessActor,
  input: { mainTaskId: string; childTaskId: string; iterationNodeId?: string },
) {
  const current = await requireSchedule(scheduleId, account);
  if (!isCanvasScheduleV2(current)) throw new Error("V2 child task not found");
  const main = current.mainTasks?.find((item) => item.id === input.mainTaskId);
  const child = main?.childTasks.find((item) => item.id === input.childTaskId);
  if (!main || !child?.runId) throw new Error("Child task not found");
  const childStatus = String(child.status);
  if (childStatus !== "failed" && childStatus !== "partial") throw new Error("Only failed result items can be retried.");
  await requireRetryableCanvasScheduleRun(child.runId, account);
  if (input.iterationNodeId) {
    const run = await getCanvasRun(child.runId, account);
    if (!run) throw new Error("Canvas child run not found");
    requireFailedIterationNode(run.run.graphSnapshot, run.nodeRuns, input.iterationNodeId);
  }
  const now = new Date().toISOString();
  const preserveGeneratedPost = current.definition.childResult.artifactKind === "images"
    && Boolean(main.generatedPostId || main.resultArtifacts.some((artifact) => artifact.kind === "socialPost"));
  const next: CanvasSchedule = {
    ...current,
    revision: current.revision + 1,
    status: current.status === "paused" ? "paused" : "running",
    completedAt: undefined,
    mainTasks: current.mainTasks!.map((item) => item.id !== main.id ? item : {
      ...item,
      status: "running",
      mainRunId: preserveGeneratedPost ? item.mainRunId : undefined,
      resultArtifacts: preserveGeneratedPost ? item.resultArtifacts : [],
      childTasks: item.childTasks.map((candidate) => candidate.id !== child.id ? candidate : {
        ...candidate,
        status: "pending",
        retryable: false,
        retryPending: true,
        retryIterationNodeId: input.iterationNodeId,
        resultArtifacts: [],
        error: undefined,
        updatedAt: now,
      }),
      updatedAt: now,
    }),
    updatedAt: now,
  };
  await saveUpdatedSchedule(next, current.revision, { resetCancellation: current.status === "cancelled" });
  kickCanvasSchedulerWorker();
  return next;
}

export async function retryCanvasScheduleContentTask(
  scheduleId: string,
  account: WorkspaceAccessActor,
  input: { batchId: string; contentTaskId: string },
) {
  const current = await requireSchedule(scheduleId, account);
  if (isCanvasScheduleV2(current)) throw new Error("Content task retry is only available for the legacy schedule shape.");
  const batch = current.batches.find((item) => item.id === input.batchId);
  const content = batch?.contentTasks.find((item) => item.id === input.contentTaskId);
  if (!batch || !content) throw new Error("Content task not found");
  const retryableTasks: Array<{ task: CanvasScheduleImageTask; runId: string; nodeId: string }> = [];
  for (const task of content.imageTasks) {
    if (task.status !== "failed" || !task.runId) continue;
    const run = await getCanvasRun(task.runId, account);
    const node = run && findRetryableCanvasNode(run.run, run.nodeRuns);
    if (run && node) retryableTasks.push({ task, runId: run.run.id, nodeId: node.nodeId });
  }
  if (!retryableTasks.length) throw new Error("This group has no retryable failed result items.");
  for (const entry of retryableTasks) await retryCanvasNode(entry.runId, entry.nodeId, account);
  const now = new Date().toISOString();
  const retryableIds = new Set(retryableTasks.map((entry) => entry.task.id));
  const next: CanvasSchedule = {
    ...current,
    revision: current.revision + 1,
    status: current.status === "paused" ? "paused" : "running",
    completedAt: undefined,
    batches: current.batches.map((item) => item.id !== batch.id ? item : {
      ...item,
      status: "running",
      contentTasks: item.contentTasks.map((task) => task.id !== content.id ? task : {
        ...task,
        status: "running",
        imageTasks: task.imageTasks.map((candidate) => !retryableIds.has(candidate.id) ? candidate : {
          ...candidate,
          status: "queued",
          retryable: false,
          error: undefined,
          updatedAt: now,
        }),
        error: undefined,
        updatedAt: now,
      }),
      updatedAt: now,
    }),
    updatedAt: now,
  };
  await saveUpdatedSchedule(next, current.revision, { resetCancellation: current.status === "cancelled" });
  kickCanvasSchedulerWorker();
  return next;
}

export async function retryCanvasScheduleV2MainTask(
  scheduleId: string,
  account: WorkspaceAccessActor,
  input: { mainTaskId: string },
) {
  const current = await requireSchedule(scheduleId, account);
  if (!isCanvasScheduleV2(current)) throw new Error("V2 main task not found");
  const main = current.mainTasks.find((item) => item.id === input.mainTaskId);
  if (!main) throw new Error("Main task not found");
  const retryableIds = new Set<string>();
  for (const child of main.childTasks) {
    if (String(child.status) !== "failed" && String(child.status) !== "partial" || !child.runId) continue;
    const run = await getCanvasRun(child.runId, account);
    if (run && findRetryableCanvasNode(run.run, run.nodeRuns)) retryableIds.add(child.id);
  }
  if (!retryableIds.size) throw new Error("This group has no retryable failed result items.");
  const now = new Date().toISOString();
  const preserveGeneratedPost = current.definition.childResult.artifactKind === "images" && Boolean(main.generatedPostId);
  const next: CanvasSchedule = {
    ...current,
    revision: current.revision + 1,
    status: current.status === "paused" ? "paused" : "running",
    completedAt: undefined,
    mainTasks: current.mainTasks.map((item) => item.id !== main.id ? item : {
      ...item,
      status: "running",
      mainRunId: preserveGeneratedPost ? item.mainRunId : undefined,
      resultArtifacts: preserveGeneratedPost ? item.resultArtifacts : [],
      childTasks: item.childTasks.map((child) => !retryableIds.has(child.id) ? child : {
        ...child,
        status: "pending",
        retryable: false,
        retryPending: true,
        resultArtifacts: [],
        error: undefined,
        updatedAt: now,
      }),
      error: undefined,
      updatedAt: now,
    }),
    updatedAt: now,
  };
  await saveUpdatedSchedule(next, current.revision, { resetCancellation: current.status === "cancelled" });
  kickCanvasSchedulerWorker();
  return next;
}

export async function retryCanvasScheduleV2SharedTask(
  scheduleId: string,
  account: WorkspaceAccessActor,
  input: { mainTaskId: string; iterationNodeId?: string },
) {
  const current = await requireSchedule(scheduleId, account);
  if (!isCanvasScheduleV2(current)) throw new Error("V2 shared task not found");
  const main = current.mainTasks.find((item) => item.id === input.mainTaskId);
  if (!main?.sharedRunId) throw new Error("Shared task not found");
  if (main.sharedStatus !== "failed" && !(main.sharedStatus === "partial" && main.sharedError)) {
    throw new Error("Only failed shared tasks can be retried.");
  }
  if ((main.sharedArtifacts || []).length || main.childTasks.some((child) => child.runId)) {
    throw new Error("A completed shared result cannot be rerun.");
  }
  const run = await getCanvasRun(main.sharedRunId, account);
  if (!run) throw new Error("Canvas shared run not found");
  const failedNode = input.iterationNodeId
    ? { nodeId: requireFailedIterationNode(run.run.graphSnapshot, run.nodeRuns, input.iterationNodeId) }
    : findFailedCanvasNode(run.run, run.nodeRuns);
  if (!failedNode) throw new Error("No failed Canvas node is available to retry.");
  await retryCanvasNode(run.run.id, failedNode.nodeId, account, { allowScheduledSharedRetry: true });
  const now = new Date().toISOString();
  const next: CanvasSchedule = {
    ...current,
    revision: current.revision + 1,
    status: current.status === "paused" ? "paused" : "running",
    completedAt: undefined,
    mainTasks: current.mainTasks.map((item) => item.id !== main.id ? item : {
      ...item,
      status: "queued",
      sharedStatus: "queued",
      sharedError: undefined,
      error: undefined,
      updatedAt: now,
    }),
    updatedAt: now,
  };
  await saveUpdatedSchedule(next, current.revision, { resetCancellation: current.status === "cancelled" });
  kickCanvasSchedulerWorker();
  return next;
}

export async function retryCanvasScheduleV2AggregateTask(
  scheduleId: string,
  account: WorkspaceAccessActor,
  input: { mainTaskId: string; imageAttemptId?: string; confirmImageResubmit?: boolean },
) {
  const current = await requireSchedule(scheduleId, account);
  if (!isCanvasScheduleV2(current)) throw new Error("V2 schedule not found");
  const main = current.mainTasks.find((item) => item.id === input.mainTaskId);
  if (!main?.mainRunId || main.aggregateRetryPending) throw new Error("Aggregate task not found or already pending retry.");
  const run = await getCanvasRun(main.mainRunId, account);
  if (!run) throw new Error("Canvas aggregate run not found.");
  if (input.imageAttemptId) {
    if (!input.confirmImageResubmit) throw new Error("原请求可能已被接收。请确认重复计费风险后再重试首图。");
    const node = await findCanvasScheduleAggregateImageRetry(current, main, run, account);
    if (node?.id !== input.imageAttemptId) throw new CanvasScheduleRevisionConflictError();
  } else if (!await canRetryCanvasScheduleAggregate(current, main, run.run, run.nodeRuns, account)) {
    throw new Error("This aggregate has no safe failed node to retry. Running, published and publishing results cannot be retried here.");
  }
  const now = new Date().toISOString();
  const next = structuredClone(current);
  const nextMain = next.mainTasks!.find((item) => item.id === main.id)!;
  prepareCanvasScheduleAggregateRetry(nextMain, now);
  nextMain.aggregateImageRetryAttemptId = input.imageAttemptId;
  next.status = current.status === "paused" ? "paused" : "running";
  next.completedAt = undefined;
  next.revision += 1;
  next.updatedAt = now;
  await saveUpdatedSchedule(next, current.revision, { resetCancellation: current.status === "cancelled" });
  kickCanvasSchedulerWorker();
  return next;
}

async function canRetryCanvasScheduleAggregate(schedule: CanvasSchedule, main: CanvasScheduleV2MainTask, run: CanvasRun, nodeRuns: CanvasNodeRun[], account: WorkspaceAccessActor) {
  return Boolean(findRetryableCanvasNode(run, nodeRuns)) && isCanvasScheduleAggregateRetrySafe(schedule, main, run, account);
}

async function isCanvasScheduleAggregateRetrySafe(schedule: CanvasSchedule, main: CanvasScheduleV2MainTask, run: CanvasRun, account: WorkspaceAccessActor) {
  const context = run.batchContext;
  if (!["failed", "partial"].includes(run.status) || run.id !== main.mainRunId || run.ownerUserId !== schedule.ownerUserId
    || context?.schemaVersion !== 2 || context.phase !== "aggregate" || context.scheduleId !== schedule.id || context.mainTaskId !== main.id) return false;
  if (buildCanvasRunPlan(run.graphSnapshot, run.targetNodeIds).capabilities.includes("external_write")) return false;
  if (main.generatedPostId) {
    const post = await getGeneratedPost(main.generatedPostId, account);
    if (!post || post.status === "published") return false;
  }
  return true;
}

async function findCanvasScheduleAggregateImageRetry(schedule: CanvasSchedule, main: CanvasScheduleV2MainTask, current: { run: CanvasRun; nodeRuns: CanvasNodeRun[] }, account: WorkspaceAccessActor) {
  const latest = latestNodeAttempts(current.nodeRuns);
  const node = Array.from(latest.values()).find((attempt) => attempt.nodeType === "model.gpt-image" && attempt.status === "failed"
    && attempt.imageRequest?.status === "uncertain" && canvasNodeRequiresImageConfirmation(attempt));
  if (!node || !await isCanvasScheduleAggregateRetrySafe(schedule, main, current.run, account)) return;
  const successors = collectDescendants(current.run.graphSnapshot, [node.nodeId]);
  successors.delete(node.nodeId);
  if (Array.from(successors).some((id) => {
    const attempt = latest.get(id);
    return attempt && (canvasNodeRequiresImageConfirmation(attempt) || Object.values(attempt.outputs).some((output) => output.kind === "images" && output.items.length));
  })) return;
  return node;
}

function prepareCanvasScheduleAggregateRetry(main: CanvasScheduleV2MainTask, now: string) {
  main.aggregateRetryPending = true;
  main.aggregateRetryable = false;
  main.status = "queued";
  main.error = undefined;
  main.updatedAt = now;
}

export async function retryCanvasScheduleFailedTasks(scheduleId: string, account: WorkspaceAccessActor) {
  const current = await requireSchedule(scheduleId, account);
  const now = new Date().toISOString();
  const next = structuredClone(current);
  let retryCount = 0;
  if (isCanvasScheduleV2(next)) {
    for (const main of next.mainTasks) {
      if (main.mainRunId && !main.aggregateRetryPending && ["failed", "partial"].includes(main.status)) {
        const run = await getCanvasRun(main.mainRunId, account);
        if (run && await canRetryCanvasScheduleAggregate(next, main, run.run, run.nodeRuns, account)) {
          prepareCanvasScheduleAggregateRetry(main, now);
          retryCount += 1;
        }
      }
      if (next.definition.sharedOutputs?.length && main.sharedStatus === "failed" && main.sharedRunId && !(main.sharedArtifacts || []).length && !main.childTasks.some((child) => child.runId)) {
        const run = await getCanvasRun(main.sharedRunId, account);
        const failedNode = run && findFailedCanvasNode(run.run, run.nodeRuns);
        if (failedNode) {
          await retryCanvasNode(run.run.id, failedNode.nodeId, account, { allowScheduledSharedRetry: true });
          main.sharedStatus = "queued";
          main.sharedError = undefined;
          main.status = "running";
          main.error = undefined;
          retryCount += 1;
        }
      }
      for (const child of main.childTasks) {
        if (child.status !== "failed" || !child.runId) continue;
        const run = await getCanvasRun(child.runId, account);
        if (!run || !findRetryableCanvasNode(run.run, run.nodeRuns)) continue;
        child.status = "pending";
        child.retryable = false;
        child.retryPending = true;
        child.error = undefined;
        child.resultSummary = undefined;
        child.updatedAt = now;
        main.status = "running";
        main.error = undefined;
        retryCount += 1;
      }
    }
  } else {
    for (const batch of next.batches) {
      for (const content of batch.contentTasks) {
        for (const imageTask of content.imageTasks) {
          if (imageTask.status !== "failed" || !imageTask.runId) continue;
          const run = await getCanvasRun(imageTask.runId, account);
          const retryableNode = run && findRetryableCanvasNode(run.run, run.nodeRuns);
          if (!run || !retryableNode) continue;
          await retryCanvasNode(run.run.id, retryableNode.nodeId, account);
          imageTask.status = "queued";
          imageTask.retryable = false;
          imageTask.error = undefined;
          imageTask.updatedAt = now;
          content.status = "running";
          batch.status = "running";
          retryCount += 1;
        }
      }
    }
  }
  if (!retryCount) throw new Error("No retryable failed result items found.");
  next.status = next.status === "paused" ? "paused" : "running";
  next.completedAt = undefined;
  next.revision = current.revision + 1;
  next.updatedAt = now;
  await saveUpdatedSchedule(next, current.revision, { resetCancellation: current.status === "cancelled" });
  kickCanvasSchedulerWorker();
  return next;
}

type CanvasScheduleImageRepair = { mainId: string; childId: string; nodeId: string; attemptId?: string; count: number; uncertainCount: number };

async function findCanvasScheduleImageRepairs(schedule: CanvasSchedule & { definition: CanvasScheduleV2Definition; mainTasks: CanvasScheduleV2MainTask[] }, account: WorkspaceAccessActor) {
  const repairs: CanvasScheduleImageRepair[] = [];
  for (const main of schedule.mainTasks) {
    if (schedule.definition.sharedOutputs?.length && main.sharedStatus !== "completed") continue;
    for (const child of main.childTasks) {
      if (!child.runId || child.retryPending || !["failed", "cancelled"].includes(child.status)) continue;
      const current = await getCanvasRun(child.runId, account);
      const repair = current && canvasScheduleImageRepairTarget(schedule.id, schedule.ownerUserId, main.id, child, current.run, current.nodeRuns);
      if (repair) repairs.push(repair);
    }
  }
  return repairs;
}

export function canvasScheduleImageRepairTarget(scheduleId: string, ownerUserId: string, mainId: string, child: CanvasScheduleV2ChildTask, run: CanvasRun, nodeRuns: CanvasNodeRun[]): CanvasScheduleImageRepair | undefined {
  const batch = run.batchContext;
  if (run.id !== child.runId || run.ownerUserId !== ownerUserId || batch?.schemaVersion !== 2 || batch.phase !== "child"
    || batch.scheduleId !== scheduleId || batch.mainTaskId !== mainId || batch.childTaskId !== child.id
    || !["failed", "partial", "cancelled"].includes(run.status) || run.iterationRepairing) return;
  const plan = buildCanvasRunPlan(run.graphSnapshot, run.targetNodeIds);
  if (plan.capabilities.includes("external_write")) return;
  const generators = run.graphSnapshot.nodes.filter((node) => plan.steps.some((step) => step.nodeId === node.id && step.action === "execute")
    && ((node.type === "model.gpt-image" && node.version >= 2) || node.type === "model.gpt-image-each"));
  if (generators.length !== 1) return;
  const node = generators[0];
  const attempt = latestNodeAttempts(nodeRuns).get(node.id);
  if (attempt && !["failed", "partial", "cancelled", "needs_config", "blocked"].includes(attempt.status)) return;
  const each = attempt?.internalMetadata?.imageEach;
  if (node.type === "model.gpt-image-each" && !each) return;
  if (!each && child.resultArtifacts.some((artifact) => artifact.kind === "images" && artifact.items.length)) return;
  const missing = each?.children.filter((item) => item.status !== "completed" || !item.outputUrl);
  const count = missing?.length ?? Number(node.config.count || 1);
  if (!count) return;
  const uncertainCount = missing?.filter((item) => canvasImageRequestRequiresConfirmation(item.imageRequest, item.waitReason, item.providerTaskId)).length
    ?? (canvasNodeRequiresImageConfirmation(attempt) ? count : 0);
  return { mainId, childId: child.id, nodeId: node.id, attemptId: attempt?.id, count, uncertainCount };
}

function summarizeCanvasScheduleImageRepairs(repairs: CanvasScheduleImageRepair[]): CanvasSchedule["imageRepair"] {
  if (!repairs.length) return;
  return {
    count: repairs.reduce((sum, item) => sum + item.count, 0),
    uncertainCount: repairs.reduce((sum, item) => sum + item.uncertainCount, 0),
    token: createHash("sha256").update(stableSerialize(repairs)).digest("hex"),
  };
}

export async function repairCanvasScheduleImages(scheduleId: string, account: WorkspaceAccessActor, input: { token: string; confirmed: boolean; childId?: string }) {
  const current = await requireSchedule(scheduleId, account);
  if (!isCanvasScheduleV2(current) || current.definition.childResult.artifactKind !== "images") throw new Error("此批次不支持补图。");
  const repairs = await findCanvasScheduleImageRepairs(current, account);
  const summary = summarizeCanvasScheduleImageRepairs(repairs);
  if (!summary || summary.token !== input.token) throw new CanvasScheduleRevisionConflictError();
  const selectedRepairs = input.childId ? repairs.filter((target) => target.childId === input.childId) : repairs;
  if (!selectedRepairs.length) throw new CanvasScheduleRevisionConflictError();
  if (selectedRepairs.some((target) => target.uncertainCount) && !input.confirmed) throw new Error("原请求可能已被接收。请确认重复计费风险后再补图。");
  const next = structuredClone(current);
  const targets = new Map(selectedRepairs.map((target) => [target.childId, target]));
  const now = new Date().toISOString();
  for (const main of next.mainTasks) {
    for (const child of main.childTasks) {
      const target = targets.get(child.id);
      if (!target) continue;
      child.retryImageRepair = { nodeId: target.nodeId, attemptId: target.attemptId, confirmed: input.confirmed };
      child.retryPending = true;
      child.retryable = false;
      child.status = "pending";
      child.error = undefined;
      child.updatedAt = now;
      main.status = "running";
      main.error = undefined;
      main.updatedAt = now;
    }
  }
  next.imageRepair = undefined;
  next.status = next.status === "paused" ? "paused" : "running";
  next.completedAt = undefined;
  next.revision += 1;
  next.updatedAt = now;
  await saveUpdatedSchedule(next, current.revision, { resetCancellation: current.status === "cancelled" });
  kickCanvasSchedulerWorker();
  return next;
}

export async function acceptCanvasScheduleV2Candidates(
  scheduleId: string,
  account: WorkspaceAccessActor,
  input: { mainTaskId: string },
) {
  const current = await requireSchedule(scheduleId, account);
  if (!isCanvasScheduleV2(current)) throw new Error("V2 main task not found");
  const main = current.mainTasks.find((item) => item.id === input.mainTaskId);
  if (!main?.generatedPostId) throw new Error("Generated review draft not found");
  const candidateImageUrls = canvasScheduleV2CandidateImageUrls(main);
  const post = await getGeneratedPost(main.generatedPostId, account);
  if (!post) throw new Error("Generated review draft not found");
  const saved = await updateGeneratedPost(post.id, { imageUrls: candidateImageUrls }, account);
  const now = new Date().toISOString();
  const next: CanvasSchedule = {
    ...current,
    revision: current.revision + 1,
    mainTasks: current.mainTasks.map((item) => item.id !== main.id ? item : {
      ...item,
      candidateFingerprint: imageFingerprint(candidateImageUrls),
      generatedPostUpdatedAt: saved.updatedAt,
      pendingCandidateSync: false,
      updatedAt: now,
    }),
    updatedAt: now,
  };
  await saveUpdatedSchedule(next, current.revision);
  return next;
}

export async function acceptCanvasScheduleCandidates(
  scheduleId: string,
  account: WorkspaceAccessActor,
  input: { batchId: string; contentTaskId: string },
) {
  const current = await requireSchedule(scheduleId, account);
  const batch = current.batches.find((item) => item.id === input.batchId);
  const content = batch?.contentTasks.find((item) => item.id === input.contentTaskId);
  if (!batch || !content?.generatedPostId) throw new Error("Generated review draft not found");
  const post = await getGeneratedPost(content.generatedPostId, account);
  if (!post) throw new Error("Generated review draft not found");
  const saved = await updateGeneratedPost(post.id, { imageUrls: content.candidateImageUrls }, account);
  const now = new Date().toISOString();
  const next: CanvasSchedule = {
    ...current,
    revision: current.revision + 1,
    batches: current.batches.map((item) => item.id !== batch.id ? item : {
      ...item,
      contentTasks: item.contentTasks.map((task) => task.id !== content.id ? task : {
        ...task,
        assemblyFingerprint: imageFingerprint(task.candidateImageUrls),
        generatedPostUpdatedAt: saved.updatedAt,
        pendingCandidateSync: false,
        updatedAt: now,
      }),
      updatedAt: now,
    }),
    updatedAt: now,
  };
  await saveUpdatedSchedule(next, current.revision);
  return next;
}

async function preflightCanvasScheduleV2(current: CanvasSchedule, account: WorkspaceAccessActor) {
  const workflow = await requireScheduleWorkflow(current, account, true);
  if (!current.definition) throw new Error("V2 batch definition is required.");
  let definition = normalizeCanvasScheduleV2Definition(current.definition);
  const active = () => effectiveScheduleParameters(workflow.graph, definition);
  validateCanvasScheduleV2Definition(workflow.graph, { ...definition, parameters: active() });
  if (active().some((parameter) => parameter.source.mode === "competitor-workbook")) {
    if (account.role !== "admin") throw new Error("Only workspace administrators can run local workbooks.");
    const workbookSources = active().flatMap((parameter) => parameter.source.mode === "competitor-workbook" ? [parameter.source] : []);
    assertCompetitorWorkbookSourcesMatch(workbookSources);
    const first = workbookSources[0];
    const snapshot = first.snapshot || await freezeCompetitorWorkbook({
      filePath: first.filePath || "",
      worksheet: first.worksheet,
      rowStart: first.rowStart,
      rowEnd: first.rowEnd,
    });
    definition = {
      ...definition,
      parameters: definition.parameters.map((parameter) => !scheduleParameterEnabled(parameter) || parameter.source.mode !== "competitor-workbook" ? parameter : {
        ...parameter,
        source: {
          mode: "competitor-workbook" as const,
          worksheet: snapshot.worksheet,
          rowStart: snapshot.rowStart,
          rowEnd: snapshot.rowEnd,
          snapshot: structuredClone(snapshot),
          field: parameter.source.field,
        },
      }),
    };
  }
  const nonWorkbookParameters = active().filter((parameter) => parameter.source.mode !== "competitor-workbook");
  const resolved = await Promise.all(nonWorkbookParameters.map((parameter) => resolveCanvasScheduleV2Parameter(account, workflow.graph, parameter)));
  if (active().some((parameter) => parameter.source.mode === "competitor-workbook")) {
    const sharedReferenceCount = resolved.filter((parameter) => parameter.valueType === "image-group")
      .flatMap((parameter) => parameter.source.values)
      .reduce<number>((count, value) => count + (Array.isArray(value) ? value.length : 0), 0);
    const directReferenceCount = applyScheduleActivation(workflow.graph, definition).nodes.filter((node) => node.type === "model.gpt-image" && node.version >= 2)
      .reduce((count, node) => count + uniqueStrings(
        Array.isArray(node.config.referenceUrls)
          ? node.config.referenceUrls.filter((value): value is string => typeof value === "string")
          : [],
      ).length, 0);
    if (sharedReferenceCount + directReferenceCount > 16) throw new Error("Competitor workbook GPT-Image-2 batches accept at most 16 frozen reference images.");
  }
  const resolvedById = new Map(resolved.map((parameter) => [parameter.id, parameter]));
  const effectiveDefinition = { ...definition, parameters: definition.parameters.map((parameter) => resolvedById.get(parameter.id)?.enabled === false ? { ...parameter, enabled: false } : parameter) };
  if (!effectiveDefinition.parameters.some(scheduleParameterEnabled)) throw new Error("请至少启用一个批量参数。");
  const effectiveGraph = applyScheduleActivation(workflow.graph, effectiveDefinition);
  validateCanvasScheduleV2Definition(effectiveGraph, { ...definition, parameters: effectiveScheduleParameters(workflow.graph, effectiveDefinition) });
  validateScheduleTextOnly(workflow.graph, effectiveGraph, definition);
  const now = new Date().toISOString();
  const expansion = active().some((parameter) => parameter.source.mode === "competitor-workbook")
    ? expandCompetitorWorkbookScheduleV2(active(), resolved.filter(scheduleParameterEnabled), now)
    : expandCanvasScheduleV2(resolved.filter(scheduleParameterEnabled), definition, now);
  for (const main of expansion.mainTasks) {
    const graphWithMainParameters = applyCanvasScheduleV2Parameters(
      effectiveGraph,
      definition.parameters.filter((parameter) => parameter.scope === "main"),
      main.parameterValues,
    );
    validateCanvasScheduleV2SharedGraph(graphWithMainParameters, definition);
    const sharedPreviewArtifacts = canvasScheduleV2SharedPreviewArtifacts(definition);
    validateCanvasScheduleV2AggregateGraph(graphWithMainParameters, definition);
    for (const child of main.childTasks) {
      const injectedGraph = applyCanvasScheduleV2Parameters(effectiveGraph, definition.parameters, { ...main.parameterValues, ...child.parameterValues });
      validateScheduleTextOnly(workflow.graph, injectedGraph, definition);
      validateCanvasScheduleV2ExpandedGraph(
        createCanvasScheduleV2ChildGraph(
          injectedGraph,
          sharedPreviewArtifacts,
        ),
        definition,
      );
    }
  }
  const next: CanvasSchedule = {
    ...current,
    revision: current.revision + 1,
    workflowRevision: workflow.revision,
    status: "ready",
    definition,
    mainTasks: expansion.mainTasks,
    totalMainTasks: expansion.totalMainTasks,
    totalChildTasks: expansion.totalChildTasks,
    totalContentTasks: expansion.totalMainTasks,
    totalImageTasks: expansion.totalChildTasks,
    previewRevision: canvasScheduleV2PreviewFingerprint(definition, expansion.mainTasks),
    workflowSnapshot: structuredClone(effectiveGraph),
    workflowSourceSnapshot: structuredClone(workflow.graph),
    error: undefined,
    updatedAt: now,
  };
  await saveUpdatedSchedule(next, current.revision);
  return next;
}

async function launchCanvasScheduleV2(current: CanvasSchedule, account: WorkspaceAccessActor, previewRevision: string) {
  const latestWorkflow = current.workflowSnapshot
    ? await requireScheduleWorkflow(current, account, true)
    : await requireScheduleWorkflow(current, account);
  const definition = current.definition;
  const workflowSnapshot = current.workflowSnapshot || latestWorkflow.graph;
  if (!definition || !current.mainTasks?.length) throw new Error("Run V2 preflight before launching this schedule.");
  const executionOwner = scopeWorkspaceOwner(account);
  const creator = scopeCanvasScheduleCreatorFromSchedule(current);
  const workflow = { ...latestWorkflow, revision: current.workflowRevision, ...executionOwner };
  validateCanvasScheduleV2Definition(workflowSnapshot, { ...definition, parameters: effectiveScheduleParameters(current.workflowSourceSnapshot || workflowSnapshot, definition) });
  if (canvasScheduleV2PreviewFingerprint(definition, current.mainTasks) !== previewRevision) {
    throw new Error("The V2 parameter preview changed. Review it again before launch.");
  }
  await assertFrozenCanvasScheduleV2AssetsStillAvailable(current, account);
  const now = new Date().toISOString();
  let sequence = 0;
  const sharedOutputs = definition.sharedOutputs || [];
  const hasSharedOutputs = sharedOutputs.length > 0;
  const mainTasks = current.mainTasks.map((main) => ({
    ...main,
    status: "queued" as const,
    sharedRunId: hasSharedOutputs ? canvasScheduleV2SharedRunId(main.id) : undefined,
    sharedStatus: hasSharedOutputs ? "queued" as const : undefined,
    sharedArtifacts: hasSharedOutputs ? [] : undefined,
    sharedError: undefined,
    resultArtifacts: [],
    mainRunId: undefined,
    childTasks: main.childTasks.map((child) => ({
      ...child,
      status: "pending" as const,
      runId: undefined,
      resultArtifacts: [],
      error: undefined,
      updatedAt: now,
    })),
    error: undefined,
    updatedAt: now,
  }));
  const next: CanvasSchedule = {
    ...current,
    ...executionOwner,
    ...creator,
    executionOwnerUserId: executionOwner.ownerUserId,
    executionOwnerDisplayName: executionOwner.ownerDisplayName,
    revision: current.revision + 1,
    status: "queued",
    workflowSnapshot: structuredClone(workflowSnapshot),
    mainTasks,
    launchedAt: now,
    completedAt: undefined,
    error: undefined,
    updatedAt: now,
  };
  const runs: CanvasRun[] = [];
  for (const main of mainTasks) {
    if (hasSharedOutputs) {
      const createdAt = new Date(Date.parse(now) + sequence++).toISOString();
      runs.push(prepareCanvasRunFromGraph({
        id: main.sharedRunId!,
        workflow,
        graph: applyCanvasScheduleV2Parameters(
          workflowSnapshot,
          definition.parameters.filter((parameter) => parameter.scope === "main"),
          main.parameterValues,
        ),
        targetNodeIds: sharedOutputs.map((output) => output.nodeId),
        batchContext: {
          schemaVersion: 2,
          scheduleId: next.id,
          mainTaskId: main.id,
          phase: "shared",
        },
        createdAt,
      }));
      continue;
    }
  }
  if (!hasSharedOutputs) runs.push(...prepareCanvasScheduleV2PendingChildRuns(next, now));
  try {
    await launchCanvasScheduleInDb(next, current.revision, runs);
  } catch (error) {
    if (error instanceof Error && error.message === "Canvas schedule revision conflict") throw new CanvasScheduleRevisionConflictError();
    throw error;
  }
  ensureCanvasRunWorker();
  kickCanvasSchedulerWorker();
  return next;
}

export function validateCanvasSchedulerBindings(graph: CanvasGraph, requireCopyInput = false): CanvasScheduleBindings {
  const byRole = new Map<CanvasSchedulerRole, CanvasNode[]>();
  for (const node of graph.nodes) {
    if (!node.schedulerRole) continue;
    byRole.set(node.schedulerRole, [...(byRole.get(node.schedulerRole) || []), node]);
  }
  const missingRoles: CanvasSchedulerRole[] = CANVAS_REQUIRED_SCHEDULER_ROLES.filter((role) => !byRole.get(role)?.length);
  if (requireCopyInput && !byRole.get("copy-input")?.length) missingRoles.push("copy-input");
  const duplicateRoles = CANVAS_SCHEDULER_ROLES.filter((role) => (byRole.get(role)?.length || 0) > 1);
  if (missingRoles.length || duplicateRoles.length) {
    const problems = [
      missingRoles.length ? `缺少${formatSchedulerRoleList(missingRoles)}` : "",
      duplicateRoles.length ? `重复绑定${formatSchedulerRoleList(duplicateRoles)}` : "",
    ].filter(Boolean).join("；");
    throw new Error(`画布调度绑定不完整：${problems}。请在批量调度的“画布绑定”中完成选择。`);
  }
  buildCanvasRunPlan(graph);
  const bindings = {} as CanvasScheduleBindings;
  for (const role of CANVAS_REQUIRED_SCHEDULER_ROLES) {
    const node = byRole.get(role)![0];
    if (getCanvasNodeExecutionMode(node) !== "enabled") throw new Error(`“${CANVAS_SCHEDULER_ROLE_LABELS[role]}”节点必须处于启用状态。`);
    assertRoleNodeType(role, node);
    bindings[role] = node.id;
  }
  const copyNode = byRole.get("copy-input")?.[0];
  if (copyNode) {
    if (getCanvasNodeExecutionMode(copyNode) !== "enabled") throw new Error(`“${CANVAS_SCHEDULER_ROLE_LABELS["copy-input"]}”节点必须处于启用状态。`);
    assertRoleNodeType("copy-input", copyNode);
    bindings["copy-input"] = copyNode.id;
  }
  for (const sourceRole of ["scene-input", "vehicle-input", "prompt-switch"] as const) {
    if (!hasGraphPath(graph, bindings[sourceRole], bindings["image-target"])) {
      throw new Error(`调度角色 ${sourceRole} 必须连接到图片目标节点。`);
    }
  }
  if (!hasGraphPath(graph, bindings["image-target"], bindings["content-target"])) {
    throw new Error("图片目标节点必须连接到最终内容节点。");
  }
  if (bindings["copy-input"] && !hasGraphPath(graph, bindings["copy-input"], bindings["content-target"])) {
    throw new Error("文案库输入节点必须连接到最终内容节点。");
  }
  return bindings;
}

export function sampleCanvasAssets<T>(items: T[], count: number, random: () => number = Math.random) {
  if (!Number.isInteger(count) || count < 0) throw new Error("Sample count must be a non-negative integer.");
  if (count > items.length) throw new Error(`素材池只有 ${items.length} 张，无法抽取 ${count} 张不重复素材。`);
  const pool = [...items];
  for (let index = pool.length - 1; index > 0; index -= 1) {
    const swapIndex = Math.floor(clampRandom(random()) * (index + 1));
    [pool[index], pool[swapIndex]] = [pool[swapIndex], pool[index]];
  }
  return pool.slice(0, count);
}

export function assignCanvasScheduleCopies(
  items: CanvasScheduleCopySnapshot[],
  count: number,
  batchName: string,
  random: () => number = Math.random,
) {
  if (!Number.isInteger(count) || count < 0) throw new Error("Copy sample count must be a non-negative integer.");
  if (count > items.length) {
    throw new Error(`${batchName}: 文案池当前可用 ${items.length} 篇，本批次需要 ${count} 篇，无法保证批次内去重。`);
  }
  return sampleCanvasAssets(items, count, random);
}

export function createSchedulerImageGraph(
  source: CanvasGraph,
  bindings: CanvasScheduleBindings,
  strategy: CanvasPromptStrategy,
  scene: CanvasScheduleAssetSnapshot,
  vehicle: CanvasScheduleAssetSnapshot,
) {
  const graph = structuredClone(source);
  const normalizedStrategy = normalizeStrategy(strategy);
  graph.nodes = graph.nodes.map((node) => {
    if (node.id === bindings["scene-input"]) return bindImageInput(node, scene);
    if (node.id === bindings["vehicle-input"]) return bindImageInput(node, vehicle);
    if (node.id === bindings["prompt-switch"]) return node.version === 1
      ? { ...node, config: { ...node.config, strategy: legacyStrategy(normalizedStrategy) } }
      : { ...node, config: { ...node.config, selectedInput: normalizedStrategy.slice(-1) } };
    if (node.id === bindings["image-target"]) return { ...node, config: { ...node.config, count: 1 } };
    return node;
  });
  return graph;
}

export function createSchedulerFinalizationGraph(
  source: CanvasGraph,
  bindings: CanvasScheduleBindings,
  imageUrls: string[],
  copy?: CanvasScheduleCopySnapshot,
) {
  const graph = structuredClone(source);
  if (copy && !bindings["copy-input"]) throw new Error("Copy snapshot requires a copy-input scheduler binding.");
  graph.nodes = graph.nodes.map((node) => {
    if (node.id === bindings["image-target"]) return {
      ...node,
      type: "input.images" as const,
      version: 1 as const,
      config: { urls: imageUrls },
      executionMode: "enabled" as const,
      schedulerRole: undefined,
    };
    if (copy && node.id === bindings["copy-input"]) return bindCopyInput(node, copy);
    return node;
  });
  graph.edges = graph.edges.filter((edge) => edge.target !== bindings["image-target"]);
  return graph;
}

export function kickCanvasSchedulerWorker() {
  if (schedulerState.active) return;
  schedulerState.active = true;
  schedulerState.sequence += 1;
  setTimeout(() => void drainCanvasSchedules().finally(() => { schedulerState.active = false; }), 0);
}

async function drainCanvasSchedules() {
  const active = await reconcileCanvasSchedules();
  if (active > 0) setTimeout(kickCanvasSchedulerWorker, 2_000);
}

async function reconcileCanvasSchedules(onlyIds?: string[]) {
  const wanted = onlyIds ? new Set(onlyIds) : undefined;
  const runtimeStatuses = new Set(["queued", "running", "paused", "completed", "partial", "failed", "cancelled"]);
  const schedules = (await listCanvasSchedulesFromDb()).map(normalizeStoredSchedule).filter((schedule) =>
    (!wanted || wanted.has(schedule.id)) && runtimeStatuses.has(schedule.status) && (Boolean(wanted) || ["queued", "running", "paused"].includes(schedule.status)),
  );
  for (const schedule of schedules) await reconcileSchedule(schedule);
  return schedules.length;
}

async function reconcileSchedule(current: CanvasSchedule) {
  if (current.status === "cancelled") return;
  if (isCanvasScheduleV2(current)) return reconcileCanvasScheduleV2(current);
  if (!current.bindings || !current.workflowSnapshot) return;
  const bindings = current.bindings;
  const next = structuredClone(current);
  const now = new Date().toISOString();
  let changed = false;
  const finalizationRequests: CanvasScheduleContentTask[] = [];
  for (const batch of next.batches) {
    for (const content of batch.contentTasks) {
      for (const imageTask of content.imageTasks) {
        if (!imageTask.runId) continue;
        const run = await getCanvasRunFromDb(imageTask.runId);
        if (!run) continue;
        const error = terminalRunStatuses.has(run.status) ? run.error : undefined;
        const nodeRuns = terminalRunStatuses.has(run.status) ? await listCanvasNodeRunsFromDb(run.id) : [];
        const imageResult = extractImageResult(nodeRuns, bindings["image-target"]);
        const imageUrls = imageResult.urls;
        const resultSummary = imageResult.summary;
        const projection = projectCanvasScheduleTaskStatus(
          run.status,
          imageUrls.length > 0,
          run.error,
          "Image target did not produce an image.",
          resultSummary,
        );
        const status = projection.status;
        const taskError = projection.error ?? error;
        const retryable = status === "failed" && Boolean(findRetryableCanvasNode(run, nodeRuns));
        if (imageTask.status !== status || stableSerialize(imageTask.imageUrls) !== stableSerialize(imageUrls) || stableSerialize(imageTask.resultSummary) !== stableSerialize(resultSummary) || imageTask.error !== taskError || imageTask.retryable !== retryable) {
          imageTask.status = status;
          imageTask.imageUrls = imageUrls;
          imageTask.resultSummary = resultSummary;
          imageTask.retryable = retryable;
          imageTask.error = taskError;
          imageTask.updatedAt = now;
          changed = true;
        }
      }
      const successfulUrls = uniqueStrings(content.imageTasks.flatMap((task) => task.imageUrls));
      if (stableSerialize(content.candidateImageUrls) !== stableSerialize(successfulUrls)) {
        content.candidateImageUrls = successfulUrls;
        changed = true;
      }
      const imagesTerminal = content.imageTasks.every((task) => terminalRunStatuses.has(task.status));
      if (!imagesTerminal) {
        const status = content.imageTasks.some((task) => task.status === "running") ? "running" : "queued";
        if (content.status !== status) { content.status = status; changed = true; }
        continue;
      }
      if (!successfulUrls.length) {
        if (content.status !== "failed") { content.status = "failed"; content.error = "全部图片子任务失败。"; changed = true; }
        continue;
      }
      if (!content.finalRunId) {
        content.finalRunId = finalRunId(content.id);
        content.status = "queued";
        content.updatedAt = now;
        changed = true;
      }
      const finalRun = await getCanvasRunFromDb(content.finalRunId);
      if (!finalRun) {
        if (current.status !== "paused") finalizationRequests.push(content);
        continue;
      }
      if (!terminalRunStatuses.has(finalRun.status)) {
        const status = finalRun.status === "running" ? "running" : "queued";
        if (content.status !== status) { content.status = status; changed = true; }
        continue;
      }
      const finalNodeRuns = await listCanvasNodeRunsFromDb(finalRun.id);
      const postArtifact = extractSocialPost(finalNodeRuns, bindings["content-target"]);
      if (!postArtifact) {
        if (content.status !== "failed" || content.error !== finalRun.error) {
          content.status = "failed";
          content.error = finalRun.error || "内容组装未生成评审草稿。";
          changed = true;
        }
        continue;
      }
      if (content.generatedPostId !== postArtifact.postId) {
        content.generatedPostId = postArtifact.postId;
        content.generatedPostUpdatedAt = postArtifact.post.updatedAt;
        content.assemblyFingerprint = imageFingerprint(successfulUrls);
        content.pendingCandidateSync = false;
        changed = true;
      } else if (content.assemblyFingerprint !== imageFingerprint(successfulUrls)) {
        const synced = await syncGeneratedPostCandidates(next, content);
        if (synced) changed = true;
      }
      const contentStatus = content.imageTasks.some((task) => task.status === "failed") ? "partial" : "completed";
      if (content.status !== contentStatus) { content.status = contentStatus; content.error = undefined; changed = true; }
      content.updatedAt = now;
    }
    const batchStatus = deriveAggregateStatus(batch.contentTasks.map((task) => task.status), current.status === "paused");
    if (batch.status !== batchStatus) { batch.status = batchStatus; batch.updatedAt = now; changed = true; }
  }
  const status = deriveAggregateStatus(next.batches.map((batch) => batch.status), current.status === "paused");
  if (next.status !== status) { next.status = status; changed = true; }
  if (["completed", "partial", "failed", "cancelled"].includes(status) && !next.completedAt) {
    next.completedAt = now;
    changed = true;
  }
  if (changed) {
    next.revision = current.revision + 1;
    next.updatedAt = now;
    if (!(await updateCanvasScheduleInDb(next, current.revision))) return;
  }
  const persisted = changed ? next : current;
  for (const content of finalizationRequests) {
    await createCanvasRunFromGraph({
      id: content.finalRunId || finalRunId(content.id),
      workflow: {
        id: persisted.workflowId,
        revision: persisted.workflowRevision,
        ...scopeCanvasScheduleExecutionOwner(persisted),
      },
      graph: createSchedulerFinalizationGraph(persisted.workflowSnapshot!, persisted.bindings!, content.candidateImageUrls, content.copy),
      targetNodeIds: [persisted.bindings!["content-target"]],
      batchContext: {
        scheduleId: persisted.id,
        batchId: persisted.batches.find((batch) => batch.contentTasks.some((task) => task.id === content.id))?.id || "",
        contentTaskId: content.id,
        phase: "finalize",
      },
    });
  }
}

async function reconcileCanvasScheduleV2(current: CanvasSchedule) {
  if (!current.definition || !current.workflowSnapshot || !current.mainTasks) return;
  const definition = current.definition;
  const next = structuredClone(current);
  const now = new Date().toISOString();
  let changed = false;
  const aggregateRequests: CanvasScheduleV2MainTask[] = [];
  const sharedOutputs = definition.sharedOutputs || [];
  for (const main of next.mainTasks!) {
    if (sharedOutputs.length) {
      if (!main.sharedRunId) {
        if (main.sharedStatus !== "failed" || main.sharedError !== "Shared Canvas run is missing.") {
          main.sharedStatus = "failed";
          main.sharedError = "Shared Canvas run is missing.";
          main.status = "failed";
          main.error = main.sharedError;
          main.updatedAt = now;
          changed = true;
        }
        continue;
      }
      const sharedRun = await getCanvasRunFromDb(main.sharedRunId);
      if (!sharedRun) {
        if (main.sharedStatus !== "failed" || main.sharedError !== "Shared Canvas run was not found.") {
          main.sharedStatus = "failed";
          main.sharedArtifacts = [];
          main.sharedError = "Shared Canvas run was not found.";
          main.status = "failed";
          main.error = main.sharedError;
          main.updatedAt = now;
          changed = true;
        }
        continue;
      }
      let sharedArtifacts = main.sharedArtifacts || [];
      let extractionError: string | undefined;
      const sharedNodeRuns = terminalRunStatuses.has(sharedRun.status) ? await listCanvasNodeRunsFromDb(sharedRun.id) : [];
      const sharedIterationSummary = sharedNodeRuns.length ? canvasScheduleIterationSummary(sharedRun.graphSnapshot, sharedNodeRuns) : main.sharedIterationSummary;
      if (sharedRun.status === "completed") {
        try {
          const latest = latestNodeAttempts(sharedNodeRuns);
          sharedArtifacts = extractCanvasScheduleV2SharedArtifacts(
            Object.fromEntries(sharedOutputs.map((output) => [output.nodeId, latest.get(output.nodeId)?.outputs])),
            sharedOutputs,
          );
        } catch (error) {
          sharedArtifacts = [];
          extractionError = error instanceof Error ? error.message : "Shared output extraction failed.";
        }
      } else if (terminalRunStatuses.has(sharedRun.status)) {
        sharedArtifacts = [];
      }
      const sharedProjection = projectCanvasScheduleSharedStatus(
        sharedRun.status,
        sharedArtifacts.length === sharedOutputs.length,
        sharedRun.error,
        extractionError,
      );
      const effectiveSharedStatus = sharedProjection.status;
      const sharedError = sharedProjection.error;
      if (main.sharedStatus !== effectiveSharedStatus
        || stableSerialize(main.sharedArtifacts || []) !== stableSerialize(sharedArtifacts)
        || main.sharedError !== sharedError
        || stableSerialize(main.sharedIterationSummary) !== stableSerialize(sharedIterationSummary)) {
        main.sharedStatus = effectiveSharedStatus;
        main.sharedArtifacts = sharedArtifacts;
        main.sharedError = sharedError;
        main.sharedIterationSummary = sharedIterationSummary;
        main.updatedAt = now;
        changed = true;
      }
      if (effectiveSharedStatus !== "completed") {
        const status = effectiveSharedStatus === "cancelled"
          ? "cancelled"
          : terminalRunStatuses.has(effectiveSharedStatus) ? "failed" : effectiveSharedStatus;
        if (main.status !== status || main.error !== sharedError) {
          main.status = status;
          main.error = sharedError;
          main.updatedAt = now;
          changed = true;
        }
        continue;
      }
    }
    for (const child of main.childTasks) {
      if (!child.runId) continue;
      const run = await getCanvasRunFromDb(child.runId);
      if (!run) continue;
      if (run.iterationRepairing) continue;
      if (stableSerialize(child.imageRequest) !== stableSerialize(run.imageRequest)) {
        child.imageRequest = run.imageRequest;
        changed = true;
      }
      const nodeRuns = terminalRunStatuses.has(run.status) ? await listCanvasNodeRunsFromDb(run.id) : [];
      const latest = latestNodeAttempts(nodeRuns).get(definition.childResult.nodeId);
      const iterationSummary = nodeRuns.length ? canvasScheduleIterationSummary(run.graphSnapshot, nodeRuns) : child.iterationSummary;
      const resultArtifacts = terminalRunStatuses.has(run.status)
        ? extractCanvasScheduleV2Artifacts(latest?.outputs, definition.childResult.outputPort, definition.childResult.artifactKind)
        : child.resultArtifacts;
      const resultSummary = terminalRunStatuses.has(run.status) ? summarizeCanvasScheduleArtifacts(resultArtifacts) : child.resultSummary;
      const projection = projectCanvasScheduleTaskStatus(
        run.status,
        resultArtifacts.length > 0,
        run.error,
        `Child result ${definition.childResult.nodeId}:${definition.childResult.outputPort} did not produce ${definition.childResult.artifactKind}.`,
        resultSummary,
      );
      const status = projection.status;
      const error = projection.error;
      const retryable = status === "failed" ? Boolean(findRetryableCanvasNode(run, nodeRuns)) : false;
      if (child.status !== status || stableSerialize(child.resultArtifacts) !== stableSerialize(resultArtifacts) || stableSerialize(child.resultSummary) !== stableSerialize(resultSummary) || child.error !== error || child.retryable !== retryable || stableSerialize(child.iterationSummary) !== stableSerialize(iterationSummary)) {
        child.status = status;
        child.resultArtifacts = resultArtifacts;
        child.resultSummary = resultSummary;
        child.error = error;
        child.retryable = retryable;
        child.iterationSummary = iterationSummary;
        child.updatedAt = now;
        changed = true;
      }
    }
    const childrenTerminal = main.childTasks.every((child) => terminalRunStatuses.has(child.status));
    if (!childrenTerminal) {
      const status = main.childTasks.some((child) => child.status === "running") ? "running" : "queued";
      if (main.status !== status) { main.status = status; changed = true; }
      continue;
    }
    const successfulChildren = main.childTasks.filter((child) => child.status === "completed" && child.resultArtifacts.length);
    const policySatisfied = definition.aggregationPolicy === "all"
      ? successfulChildren.length === main.childTasks.length
      : successfulChildren.length > 0;
    if (!policySatisfied) {
      if (main.status !== "failed") { main.status = "failed"; main.error = definition.aggregationPolicy === "all" ? "Not every child task completed successfully." : "No child task produced a result."; changed = true; }
      continue;
    }
    const aggregateArtifacts = successfulChildren.flatMap((child) => child.resultArtifacts);
    if (!definition.mainTargetNodeId) {
      const status = successfulChildren.length === main.childTasks.length ? "completed" : "partial";
      if (main.status !== status || stableSerialize(main.resultArtifacts) !== stableSerialize(aggregateArtifacts)) {
        main.status = status;
        main.resultArtifacts = aggregateArtifacts;
        main.error = undefined;
        main.updatedAt = now;
        changed = true;
      }
      continue;
    }
    if (!main.mainRunId) {
      main.mainRunId = canvasScheduleV2AggregateRunId(main.id, aggregateArtifacts);
      main.status = "queued";
      main.updatedAt = now;
      changed = true;
    }
    const mainRun = await getCanvasRunFromDb(main.mainRunId);
    if (!mainRun) {
      if (current.status !== "paused") aggregateRequests.push(main);
      continue;
    }
    if (stableSerialize(main.aggregateImageRequest) !== stableSerialize(mainRun.imageRequest)) {
      main.aggregateImageRequest = mainRun.imageRequest;
      changed = true;
    }
    if (!terminalRunStatuses.has(mainRun.status)) {
      const status = mainRun.status === "running" ? "running" : "queued";
      if (main.status !== status) { main.status = status; changed = true; }
      continue;
    }
    const mainNodeRuns = await listCanvasNodeRunsFromDb(mainRun.id);
    const aggregateRetryable = !main.aggregateRetryPending && await canRetryCanvasScheduleAggregate(next, main, mainRun, mainNodeRuns, ownerActor(next));
    const failedAggregateNode = findRetryableCanvasNode(mainRun, mainNodeRuns);
    const failedGraphNode = failedAggregateNode && mainRun.graphSnapshot?.nodes.find((node) => node.id === failedAggregateNode.nodeId);
    const aggregateFailedNodeLabel = failedGraphNode ? failedGraphNode.label || getCanvasNodeDefinition(failedGraphNode.type, failedGraphNode.version)?.label : undefined;
    if (main.aggregateRetryable !== aggregateRetryable || main.aggregateFailedNodeLabel !== aggregateFailedNodeLabel) {
      main.aggregateRetryable = aggregateRetryable;
      main.aggregateFailedNodeLabel = aggregateFailedNodeLabel;
      changed = true;
    }
    const outputs = Object.values(latestNodeAttempts(mainNodeRuns).get(definition.mainTargetNodeId)?.outputs || {});
    const postArtifact = outputs.find((artifact): artifact is Extract<CanvasArtifact, { kind: "socialPost" }> => artifact.kind === "socialPost");
    if (postArtifact) {
      const candidateImageUrls = canvasScheduleV2CandidateImageUrls(main);
      if (main.generatedPostId !== postArtifact.postId) {
        main.generatedPostId = postArtifact.postId;
        main.generatedPostUpdatedAt = postArtifact.post.updatedAt;
        main.candidateFingerprint = imageFingerprint(candidateImageUrls);
        main.pendingCandidateSync = false;
        changed = true;
      } else if (main.candidateFingerprint !== imageFingerprint(candidateImageUrls)) {
        const synced = await syncGeneratedPostCandidatesV2(next, main, candidateImageUrls);
        if (synced) changed = true;
      }
    }
    const mainStatus = !postArtifact
      ? "failed"
      : mainRun.status === "completed"
        ? (successfulChildren.length === main.childTasks.length ? "completed" : "partial")
        : mainRun.status === "partial"
          ? "partial"
          : "failed";
    const mainError = mainStatus === "failed" && !mainRun.error
      ? "Main target node did not produce a result."
      : mainRun.error;
    if (main.status !== mainStatus || stableSerialize(main.resultArtifacts) !== stableSerialize(outputs) || main.error !== mainError) {
      main.status = mainStatus;
      main.resultArtifacts = outputs;
      main.error = mainError;
      main.updatedAt = now;
      changed = true;
    }
  }
  if (current.status !== "paused") {
    for (const main of next.mainTasks!) {
      if (!main.aggregateRetryPending || !main.mainRunId) continue;
      try {
        const run = await getCanvasRun(main.mainRunId, ownerActor(next));
        if (!run) throw new Error("Canvas aggregate run not found.");
        const attemptId = main.aggregateImageRetryAttemptId;
        if (attemptId) {
          const node = await findCanvasScheduleAggregateImageRetry(next, main, run, ownerActor(next));
          if (node?.id === attemptId) {
            await retryCanvasNode(run.run.id, node.nodeId, ownerActor(next), { confirmImageResubmit: true, imageRepair: true });
          } else if (!Object.values(run.run.imageRetryBaseline || {}).includes(attemptId)) {
            throw new Error("首图状态已变化，请刷新批次后重试。");
          }
        } else if (await canRetryCanvasScheduleAggregate(next, main, run.run, run.nodeRuns, ownerActor(next))) {
          const node = findRetryableCanvasNode(run.run, run.nodeRuns)!;
          await retryCanvasNode(run.run.id, node.nodeId, ownerActor(next));
        } else {
          throw new Error("Aggregate retry is no longer safe. Refresh the schedule.");
        }
        main.status = "queued";
        main.error = undefined;
      } catch (error) {
        main.status = "failed";
        main.error = error instanceof Error ? error.message : "Aggregate retry failed.";
      }
      main.aggregateRetryPending = false;
      main.aggregateImageRetryAttemptId = undefined;
      main.aggregateRetryable = false;
      main.updatedAt = now;
      changed = true;
    }
    if (await activateCanvasScheduleV2Retries(next, now)) changed = true;
    const admissionRuns = prepareCanvasScheduleV2PendingChildRuns(next, now);
    if (admissionRuns.length) {
      next.status = deriveAggregateStatus(next.mainTasks!.map((item) => item.status), false);
      next.revision = current.revision + 1;
      next.updatedAt = now;
      try {
        await fanOutCanvasScheduleV2ChildrenInDb(next, current.revision, admissionRuns);
      } catch (error) {
        if (error instanceof Error && error.message === "Canvas schedule revision conflict") return;
        throw error;
      }
      ensureCanvasRunWorker();
      return;
    }
  }
  const status = deriveAggregateStatus(next.mainTasks!.map((main) => main.status), current.status === "paused");
  if (next.status !== status) { next.status = status; changed = true; }
  if (["completed", "partial", "failed", "cancelled"].includes(status) && !next.completedAt) {
    next.completedAt = now;
    changed = true;
  }
  if (changed) {
    next.revision = current.revision + 1;
    next.updatedAt = now;
    if (!(await updateCanvasScheduleInDb(next, current.revision))) return;
  }
  const persisted = changed ? next : current;
  for (const main of aggregateRequests) {
    const successfulChildren = main.childTasks.filter((child) => child.status === "completed");
    const successfulArtifacts = successfulChildren.flatMap((child) => child.resultArtifacts);
    const graphWithMainParameters = applyCanvasScheduleV2Parameters(
      persisted.workflowSnapshot!,
      persisted.definition!.parameters.filter((parameter) => parameter.scope === "main"),
      main.parameterValues,
    );
    const collectionArtifacts = (main.sharedArtifacts || []).filter((artifact) => graphWithMainParameters.nodes.some((node) => node.id === artifact.nodeId && (node.type === "input.content-collection" || node.type === "utility.image-iterate")));
    const resultRegion = graphWithMainParameters.nodes.find((node) => node.id === persisted.definition!.childResult.nodeId && node.type === "utility.image-iterate");
    let regionOutputs: Record<string, CanvasArtifact> | undefined;
    if (resultRegion?.iteration) {
      regionOutputs = {};
      const childOutputs = await Promise.all(successfulChildren.map(async (child) => latestNodeAttempts(await listCanvasNodeRunsFromDb(child.runId!)).get(resultRegion.id)?.outputs || {}));
      for (const kind of ["text", "images"] as const) {
        if (!resultRegion.iteration.outputs[kind]) continue;
        const artifacts = childOutputs.map((outputs) => outputs[kind]);
        if (artifacts.some((artifact) => artifact?.kind !== kind)) throw new Error(`Iteration aggregate is missing ${kind} output.`);
        regionOutputs[kind] = kind === "text"
          ? { kind: "text", value: artifacts.flatMap((artifact) => artifact.kind === "text" ? [artifact.value] : []).join("\n\n") }
          : { kind: "images", items: artifacts.flatMap((artifact) => artifact.kind === "images" ? artifact.items : []) };
      }
    }
    await createCanvasRunFromGraph({
      id: main.mainRunId!,
      workflow: {
        id: persisted.workflowId,
        revision: persisted.workflowRevision,
        ...scopeCanvasScheduleExecutionOwner(persisted),
      },
      graph: createCanvasScheduleV2AggregateGraph(createCanvasScheduleV2ChildGraph(graphWithMainParameters, collectionArtifacts), persisted.definition!, successfulArtifacts, regionOutputs),
      targetNodeIds: [persisted.definition!.mainTargetNodeId!],
      batchContext: {
        schemaVersion: 2,
        scheduleId: persisted.id,
        mainTaskId: main.id,
        phase: "aggregate",
      },
    });
  }
}

async function syncGeneratedPostCandidates(schedule: CanvasSchedule, content: CanvasScheduleContentTask) {
  if (!content.generatedPostId) return false;
  const actor = ownerActor(schedule);
  const post = await getGeneratedPost(content.generatedPostId, actor);
  if (!post) return false;
  if (post.status === "draft" && post.updatedAt === content.generatedPostUpdatedAt) {
    const saved = await updateGeneratedPost(post.id, { imageUrls: content.candidateImageUrls }, actor);
    content.generatedPostUpdatedAt = saved.updatedAt;
    content.assemblyFingerprint = imageFingerprint(content.candidateImageUrls);
    content.pendingCandidateSync = false;
    return true;
  } else {
    if (content.pendingCandidateSync) return false;
    content.pendingCandidateSync = true;
    return true;
  }
}

async function syncGeneratedPostCandidatesV2(
  schedule: CanvasSchedule,
  main: CanvasScheduleV2MainTask,
  candidateImageUrls: string[],
) {
  if (!main.generatedPostId) return false;
  const actor = ownerActor(schedule);
  const post = await getGeneratedPost(main.generatedPostId, actor);
  if (!post) return false;
  if (post.status === "draft" && post.updatedAt === main.generatedPostUpdatedAt) {
    const saved = await updateGeneratedPost(post.id, { imageUrls: candidateImageUrls }, actor);
    main.generatedPostUpdatedAt = saved.updatedAt;
    main.candidateFingerprint = imageFingerprint(candidateImageUrls);
    main.pendingCandidateSync = false;
    return true;
  }
  if (main.pendingCandidateSync) return false;
  main.pendingCandidateSync = true;
  return true;
}

async function requireSchedule(scheduleId: string, account: WorkspaceAccessActor) {
  const schedule = await getCanvasScheduleFromDb(scheduleId);
  assertCanAccessWorkspaceRecord(account, schedule, "Canvas schedule not found");
  assertNoRetiredGeneratedImageFilters(schedule);
  return normalizeStoredSchedule(schedule!);
}

async function requireScheduleWorkflow(schedule: CanvasSchedule, account: WorkspaceAccessActor, allowLatestRevision = false) {
  const workflow = await getCanvasWorkflow(schedule.workflowId, account);
  if (!workflow) throw new Error("Canvas workflow not found");
  if (!allowLatestRevision && workflow.revision !== schedule.workflowRevision) {
    throw new Error(`画布已从 r${schedule.workflowRevision} 更新到 r${workflow.revision}，请重新预演。`);
  }
  return workflow;
}

function formatSchedulerRoleList(roles: readonly CanvasSchedulerRole[]) {
  return roles.map((role) => `“${CANVAS_SCHEDULER_ROLE_LABELS[role]}”`).join("、");
}

async function saveUpdatedSchedule(schedule: CanvasSchedule, expectedRevision: number, options: { resetCancellation?: boolean } = {}) {
  if (!(await updateCanvasScheduleInDb(schedule, expectedRevision, options))) throw new CanvasScheduleRevisionConflictError();
}

function assertRevision(schedule: CanvasSchedule, revision: number) {
  if (!Number.isInteger(revision) || revision !== schedule.revision) throw new CanvasScheduleRevisionConflictError();
}

async function resolveScheduleAssetPool(account: WorkspaceAccessActor, filter: CanvasScheduleAssetFilter) {
  const all: LibraryAsset[] = [];
  let cursor: string | undefined;
  do {
    const page = await listLibraryAssets(account, {
      limit: 100,
      cursor,
      ...canvasLibraryOrder(filter.sort, filter.randomSeed),
      ...(filter.mode === "random" ? {
        search: filter.search,
        color: filter.color,
        collectionId: filter.collectionId,
        includeDescendants: filter.includeDescendants,
        smartFolderId: filter.smartFolderId,
        tags: filter.tags,
      } : {}),
    });
    all.push(...page.assets);
    cursor = page.nextCursor;
  } while (cursor);
  if (filter.mode === "random") return all.map(assetSnapshot);
  const byId = new Map(all.map((asset) => [asset.id, asset]));
  const missing = filter.assetIds.filter((id) => !byId.has(id));
  if (missing.length) throw new Error(`素材已删除或无权访问：${missing[0]}`);
  return filter.assetIds.map((id) => assetSnapshot(byId.get(id)!));
}

async function resolveScheduleCopyPool(account: WorkspaceAccessActor, filter: CanvasScheduleCopyFilter) {
  const response = await listCopyLibraryEntries(account, filter.mode === "tags" ? { search: filter.search, tags: filter.tags } : {});
  const entries = response.entries;
  if (filter.mode === "tags") return entries.map(copySnapshot).sort(compareCopySnapshots);
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  const missing = filter.entryIds.find((id) => !byId.has(id));
  if (missing) throw new Error(`文案已删除或无权访问：${missing}`);
  return filter.entryIds.map((id) => copySnapshot(byId.get(id)!)).sort(compareCopySnapshots);
}

async function resolveCanvasScheduleV2Parameter(
  account: WorkspaceAccessActor,
  graph: CanvasGraph,
  parameter: CanvasScheduleParameter,
): Promise<ResolvedCanvasScheduleParameter> {
  const source = parameter.source;
  if (source.mode === "fixed" || source.mode === "manual-list") {
    return resolvedCanvasScheduleV2Parameter(parameter, source.mode, source.values);
  }
  if (source.mode === "copy-filter") {
    const values = await resolveScheduleCopyPool(account, source.filter);
    return resolvedCanvasScheduleV2Parameter(parameter, "manual-list", values);
  }
  if (source.mode === "content-pool-filter") {
    const values = await resolveScheduleContentPool(account, parameter, source.filter);
    return resolvedCanvasScheduleV2Parameter(parameter, "manual-list", values);
  }
  if (source.mode === "library-filter") {
    const filter = source.filter.mode === "manual" && parameter.excludedImageKeys?.length
      ? { ...source.filter, assetIds: source.filter.assetIds.filter((id) => !parameter.excludedImageKeys!.includes(`id:${id}`)) } : source.filter;
    const assets = await resolveScheduleAssetPool(account, filter);
    const values: CanvasScheduleParameterValue[] = parameter.valueType === "image-group" ? [assets] : assets;
    return resolvedCanvasScheduleV2Parameter(parameter, "manual-list", values);
  }
  if (source.mode === "video-loader-queue") {
    const node = graph.nodes.find((candidate) => candidate.id === source.nodeId && candidate.type === "input.video-loader");
    if (!node) throw new Error(`${parameter.name}: video loader node was not found.`);
    const values = canvasVideoSnapshotsFromConfig(node.config);
    if (!values.length) throw new Error(`${parameter.name}: video loader queue is empty.`);
    return resolvedCanvasScheduleV2Parameter(parameter, "manual-list", values);
  }
  if (source.mode === "source-video-links") {
    const values = await resolveCanvasSourceVideos({ links: source.links, projectName: source.projectName, account });
    return resolvedCanvasScheduleV2Parameter(parameter, "manual-list", values);
  }
  if (source.mode === "competitor-workbook") {
    if (!source.snapshot) throw new Error(`${parameter.name}: competitor workbook snapshot is missing.`);
    const values = source.snapshot.rows.flatMap((row) => source.field === "title"
      ? [row.title]
      : source.field === "body"
        ? [row.body]
        : row.cards.map((card) => card.text));
    return resolvedCanvasScheduleV2Parameter(parameter, "manual-list", values);
  }
  throw new Error(`${parameter.name}: parameter source is invalid.`);
}

function resolvedCanvasScheduleV2Parameter(
  parameter: CanvasScheduleParameter,
  sourceMode: "fixed" | "manual-list",
  sourceValues: CanvasScheduleParameterValue[],
): ResolvedCanvasScheduleParameter {
  const values = filterScheduleImageValues(parameter, sourceValues);
  if (!values.length && sourceValues.length && parameter.excludedImageKeys?.length) {
    return { ...structuredClone(parameter), enabled: false, source: { mode: sourceMode, values: [] } };
  }
  return { ...structuredClone(parameter), source: { mode: sourceMode, values: structuredClone(values) } };
}

export async function refreshCanvasScheduleIterationResult(run: CanvasRun, regionNodeId: string, account: WorkspaceAccessActor, validateOnly = false) {
  const context = run.batchContext;
  if (context?.schemaVersion !== 2 || context.phase !== "child") throw new Error("Iteration refresh requires a V2 child run.");
  const current = await requireSchedule(context.scheduleId, account);
  if (!isCanvasScheduleV2(current)) throw new Error("V2 schedule not found.");
  if (current.status === "cancelled") throw new Error("Cancelled schedules cannot be refreshed. Start a new schedule.");
  if (current.status === "paused") throw new Error("Resume the schedule before refreshing iteration results.");
  const main = current.mainTasks.find((item) => item.id === context.mainTaskId);
  const child = main?.childTasks.find((item) => item.id === context.childTaskId && item.runId === run.id);
  if (!main || !child) throw new Error("Schedule iteration child not found.");
  if (main.generatedPostId && (await getGeneratedPost(main.generatedPostId, account))?.status === "published") {
    throw new Error("Published content cannot be overwritten. Start a new schedule.");
  }
  const target = current.definition.mainTargetNodeId;
  if (target && buildCanvasRunPlan(current.workflowSnapshot!, [target]).capabilities.includes("external_write")) {
    throw new Error("Iteration refresh cannot execute a publishing target. Use a new reviewed workflow.");
  }
  if (validateOnly) return run;
  const nodeRuns = await listCanvasNodeRunsFromDb(run.id);
  const region = latestNodeAttempts(nodeRuns).get(regionNodeId);
  const metadata = region?.internalMetadata?.iteration;
  if (!region || !metadata) throw new Error("Iteration results are missing.");
  if (child.iterationDeliveredRevisions?.[regionNodeId] === metadata.revision) return { ...run, iterationRepairing: false };
  if (!metadata.downstreamStale) throw new Error("Iteration downstream is already current.");
  const resultNode = latestNodeAttempts(nodeRuns).get(current.definition.childResult.nodeId);
  const artifacts = extractCanvasScheduleV2Artifacts(resultNode?.outputs, current.definition.childResult.outputPort, current.definition.childResult.artifactKind);
  if (!artifacts.length) throw new Error("Iteration produced no schedule result.");
  const now = new Date().toISOString();
  const next = structuredClone(current);
  const nextMain = next.mainTasks!.find((item) => item.id === main.id)!;
  const nextChild = nextMain.childTasks.find((item) => item.id === child.id)!;
  nextChild.iterationDeliveredRevisions = { ...nextChild.iterationDeliveredRevisions, [regionNodeId]: metadata.revision };
  nextChild.resultArtifacts = artifacts;
  nextChild.resultSummary = summarizeCanvasScheduleArtifacts(artifacts);
  nextChild.status = "completed";
  nextChild.updatedAt = now;
  nextMain.status = "queued";
  nextMain.mainRunId = undefined;
  nextMain.resultArtifacts = [];
  nextMain.generatedPostId = undefined;
  nextMain.generatedPostUpdatedAt = undefined;
  nextMain.updatedAt = now;
  next.status = "running";
  next.completedAt = undefined;
  next.revision += 1;
  next.updatedAt = now;
  await saveUpdatedSchedule(next, current.revision);
  kickCanvasSchedulerWorker();
  return { ...run, iterationRepairing: false, updatedAt: now };
}

async function resolveScheduleContentPool(
  account: WorkspaceAccessActor,
  parameter: CanvasScheduleParameter,
  filter: CanvasScheduleContentPoolFilter,
): Promise<CanvasScheduleParameterValue[]> {
  const snapshotAt = new Date().toISOString();
  if (filter.mode === "match" && parameter.expansion === "fixed") {
    const page = await listContentPoolSelection(normalizeContentPoolSelectionFilter(filter), account, undefined, 1);
    const selected = page.items[0];
    if (!selected) throw new Error(`${parameter.name}: no content-pool items match the current source.`);
    const item = await getContentPoolSelectionItem(selected.id, account, selected.projectId);
    if (!item) throw new Error(`${parameter.name}: content-pool item was deleted or is not accessible.`);
    return [freezeContentPoolSelectionItem(item, snapshotAt)];
  }
  const resolved = filter.mode === "manual"
    ? await freezeContentPoolItemsByIds(filter.itemIds, account, snapshotAt)
    : {
        values: (await resolveContentPoolSelection(normalizeContentPoolSelectionFilter(filter), account))
          .map((item) => freezeContentPoolSelectionItem(item, snapshotAt)),
        missingIds: [],
      };
  if (resolved.missingIds.length) {
    throw new Error(`${parameter.name}: content-pool items were deleted or are not accessible: ${resolved.missingIds.join(", ")}`);
  }
  if (!resolved.values.length) throw new Error(`${parameter.name}: no content-pool items match the current source.`);
  validateCanvasContentPoolScheduleCapacity(parameter, resolved.values.length);
  return parameter.expansion === "fixed" ? resolved.values.slice(0, 1) : resolved.values;
}

export function validateCanvasContentPoolScheduleCapacity(parameter: CanvasScheduleParameter, candidateCount: number) {
  if (parameter.expansion === "each" && candidateCount > CONTENT_POOL_SCHEDULE_LIMIT) {
    throw new Error(`${parameter.name}: ${candidateCount} content-pool items exceed the limit of ${CONTENT_POOL_SCHEDULE_LIMIT}; narrow the filters or use random sampling.`);
  }
  const sampleCount = parameter.expansion === "random" ? canvasScheduleParameterSampleCount(parameter) : undefined;
  const frozenMaximum = sampleCount?.mode === "range" ? sampleCount.max : sampleCount?.value;
  if (frozenMaximum !== undefined && frozenMaximum > CONTENT_POOL_SCHEDULE_LIMIT) {
    throw new Error(`${parameter.name}: random content-pool sampling cannot exceed ${CONTENT_POOL_SCHEDULE_LIMIT} items.`);
  }
}

async function assertFrozenCanvasScheduleV2AssetsStillAvailable(schedule: CanvasSchedule, account: WorkspaceAccessActor) {
  const definition = schedule.definition;
  if (!definition || !schedule.mainTasks) return;
  const required = new Set<string>();
  const requiredSourceVideos = new Set<string>();
  const parameters = new Map(definition.parameters.filter(scheduleParameterEnabled).map((parameter) => [parameter.id, parameter]));
  for (const main of schedule.mainTasks) {
    collectFrozenCanvasScheduleV2Assets(main.parameterValues);
    for (const child of main.childTasks) collectFrozenCanvasScheduleV2Assets(child.parameterValues);
  }
  const visible = new Set((await resolveScheduleAssetPool(account, { mode: "random", assetIds: [], search: "", tags: [] })).map((asset) => asset.id));
  const missingAsset = Array.from(required).find((id) => !visible.has(id));
  if (missingAsset) throw new Error(`Frozen batch asset was deleted or is no longer accessible: ${missingAsset}`);
  if (requiredSourceVideos.size) {
    const ids = Array.from(requiredSourceVideos);
    const visible = new Set((await getSourceItemsByIds(ids, account)).map((item) => item.id));
    const missing = ids.find((id) => !visible.has(id));
    if (missing) throw new Error(`Frozen source video was deleted or is no longer accessible: ${missing}`);
  }

  function collectFrozenCanvasScheduleV2Assets(values: Record<string, CanvasScheduleParameterValue>) {
    for (const [parameterId, value] of Object.entries(values)) {
      const parameter = parameters.get(parameterId);
      if (!parameter) continue;
      if (parameter?.valueType === "source-video") {
        if (isCanvasSourceVideoSnapshot(value)) requiredSourceVideos.add(value.id);
        continue;
      }
      if (parameter?.source.mode !== "library-filter") continue;
      const snapshots = Array.isArray(value) ? value : [value];
      for (const snapshot of snapshots) {
        if (snapshot && typeof snapshot === "object" && "id" in snapshot && "url" in snapshot) required.add(String(snapshot.id));
      }
    }
  }
}

async function assertFrozenAssetsStillAvailable(schedule: CanvasSchedule, account: WorkspaceAccessActor) {
  const required = new Set(schedule.batches.flatMap((batch) => [
    ...batch.contentTasks.map((task) => task.scene.id),
    ...batch.contentTasks.flatMap((task) => task.vehicles.map((asset) => asset.id)),
  ]));
  const filter: CanvasScheduleAssetFilter = { mode: "random", assetIds: [], search: "", tags: [] };
  const visible = new Set((await resolveScheduleAssetPool(account, filter)).map((asset) => asset.id));
  const missing = Array.from(required).find((id) => !visible.has(id));
  if (missing) throw new Error(`预演素材已删除或无权访问：${missing}`);
}

function makeContentTask(
  scene: CanvasScheduleAssetSnapshot,
  vehiclePool: CanvasScheduleAssetSnapshot[],
  batch: Pick<CanvasScheduleBatch, "vehicleCountMin" | "vehicleCountMax">,
  now: string,
  existingId?: string,
  copy?: CanvasScheduleCopySnapshot,
) {
  const count = randomInteger(batch.vehicleCountMin, batch.vehicleCountMax);
  const vehicles = sampleCanvasAssets(vehiclePool, count);
  const id = existingId || `canvas-content-task-${randomUUID()}`;
  const imageTasks = vehicles.map((vehicle): CanvasScheduleImageTask => ({
    id: `canvas-image-task-${randomUUID()}`,
    vehicle,
    status: "pending",
    imageUrls: [],
    createdAt: now,
    updatedAt: now,
  }));
  return {
    id,
    scene,
    vehicles,
    imageTasks,
    copy: copy ? structuredClone(copy) : undefined,
    status: "pending" as const,
    candidateImageUrls: [],
    createdAt: now,
    updatedAt: now,
  };
}

function newScheduleBatch(now: string, index: number): CanvasScheduleBatch {
  return {
    id: `canvas-batch-${randomUUID()}`,
    name: `批次 ${index}`,
    strategy: "input-1",
    sceneFilter: emptyAssetFilter(),
    sceneCount: 1,
    vehicleFilter: emptyAssetFilter(),
    vehicleCountMin: 1,
    vehicleCountMax: 3,
    status: "draft",
    contentTasks: [],
    createdAt: now,
    updatedAt: now,
  };
}

function normalizeBatches(input: ScheduleBatchDraft[], previous: CanvasScheduleBatch[], now: string) {
  if (!Array.isArray(input) || !input.length) throw new Error("At least one batch is required.");
  if (input.length > maxScheduleBatches) throw new Error(`V1 supports at most ${maxScheduleBatches} batches per schedule.`);
  const known = new Map(previous.map((batch) => [batch.id, batch]));
  const ids = new Set<string>();
  return input.map((batch, index): CanvasScheduleBatch => {
    const id = typeof batch.id === "string" && batch.id.trim() ? batch.id.trim() : `canvas-batch-${randomUUID()}`;
    if (ids.has(id)) throw new Error("Batch ids must be unique.");
    ids.add(id);
    const vehicleCountMin = normalizeInteger(batch.vehicleCountMin, 1, maxVehiclesPerContent, "最少车型图片数");
    const vehicleCountMax = normalizeInteger(batch.vehicleCountMax, 1, maxVehiclesPerContent, "最多车型图片数");
    if (vehicleCountMin > vehicleCountMax) throw new Error("最少车型图片数不能大于最多数量。");
    return {
      id,
      name: normalizeName(batch.name, `批次 ${index + 1}`),
      strategy: normalizeStrategy(batch.strategy),
      sceneFilter: normalizeAssetFilter(batch.sceneFilter),
      sceneCount: normalizeInteger(batch.sceneCount, 1, maxScenesPerBatch, "场景数量"),
      vehicleFilter: normalizeAssetFilter(batch.vehicleFilter),
      vehicleCountMin,
      vehicleCountMax,
      copyFilter: batch.copyFilter === undefined ? undefined : normalizeCopyFilter(batch.copyFilter),
      status: "draft",
      contentTasks: [],
      createdAt: known.get(id)?.createdAt || now,
      updatedAt: now,
    };
  });
}

function stripBatchRuntime(batch: CanvasScheduleBatch): CanvasScheduleBatch {
  return {
    ...batch,
    sceneFilter: normalizeAssetFilter(batch.sceneFilter),
    vehicleFilter: normalizeAssetFilter(batch.vehicleFilter),
    copyFilter: batch.copyFilter === undefined ? undefined : normalizeCopyFilter(batch.copyFilter),
    status: "draft",
    contentTasks: [],
    error: undefined,
  };
}

function normalizeAssetFilter(value: CanvasScheduleAssetFilter | undefined): CanvasScheduleAssetFilter {
  return {
    ...canvasLibraryOrder(value?.sort, value?.randomSeed),
    mode: value?.mode === "random" ? "random" : "manual",
    assetIds: uniqueStrings(value?.assetIds || []).slice(0, maxImageTasks),
    search: String(value?.search || "").trim().slice(0, 120),
    color: normalizeLibraryColor(value?.color),
    collectionId: String(value?.collectionId || "").trim() || undefined,
    includeDescendants: value?.includeDescendants,
    smartFolderId: String(value?.smartFolderId || "").trim() || undefined,
    tags: uniqueStrings(value?.tags || []).slice(0, 20),
  };
}

function assertNoRetiredGeneratedImageFilters(value: unknown) {
  if (Array.isArray(value)) {
    for (const entry of value) assertNoRetiredGeneratedImageFilters(entry);
    return;
  }
  if (!value || typeof value !== "object") return;
  const record = value as Record<string, unknown>;
  const filter = record.mode === "library-filter" && record.filter && typeof record.filter === "object"
    ? record.filter as Record<string, unknown>
    : undefined;
  if (filter && ["generated", "generationEntry", "filename", "generatedFrom", "generatedBefore", "unlabelledVehicle"].some((key) => Object.hasOwn(filter, key))) {
    throw new Error("The schedule contains a retired generated-image filter. Remove it before loading this schedule.");
  }
  if (Array.isArray(record.assetIds) && typeof record.search === "string" && Array.isArray(record.tags)
    && ["generated", "generationEntry", "filename", "generatedFrom", "generatedBefore", "unlabelledVehicle"].some((key) => Object.hasOwn(record, key))) {
    throw new Error("The schedule contains a retired generated-image filter. Remove it before loading this schedule.");
  }
  for (const entry of Object.values(record)) assertNoRetiredGeneratedImageFilters(entry);
}

function emptyAssetFilter(): CanvasScheduleAssetFilter {
  return { mode: "manual", assetIds: [], search: "", tags: [] };
}

function normalizeCopyFilter(value: CanvasScheduleCopyFilter): CanvasScheduleCopyFilter {
  return {
    mode: value?.mode === "tags" ? "tags" : "manual",
    entryIds: uniqueStrings(value?.entryIds || []).slice(0, maxImageTasks),
    search: String(value?.search || "").trim().slice(0, 120),
    tags: uniqueStrings(value?.tags || []).slice(0, 20),
  };
}

function assetSnapshot(asset: LibraryAsset): CanvasScheduleAssetSnapshot {
  return {
    id: asset.id,
    url: asset.publicUrl,
    name: asset.name,
    mimeType: asset.mimeType,
    width: asset.width,
    height: asset.height,
  };
}

function copySnapshot(entry: CopyLibraryEntry): CanvasScheduleCopySnapshot {
  return { id: entry.id, title: entry.title, body: entry.body, tags: [...entry.tags], updatedAt: entry.updatedAt };
}

function compareCopySnapshots(left: CanvasScheduleCopySnapshot, right: CanvasScheduleCopySnapshot) {
  return left.title.localeCompare(right.title, "zh-CN") || left.id.localeCompare(right.id);
}

function bindImageInput(node: CanvasNode, asset: CanvasScheduleAssetSnapshot): CanvasNode {
  if (node.type === "input.library-images") {
    return { ...node, config: { ...node.config, assetIds: [asset.id], assetNames: [asset.name || asset.id], urls: [asset.url], snapshotAt: new Date().toISOString() } };
  }
  return { ...node, config: { ...node.config, urls: [asset.url] } };
}

function bindCopyInput(node: CanvasNode, copy: CanvasScheduleCopySnapshot): CanvasNode {
  if (node.type !== "input.copy-library") throw new Error("copy-input must bind an input.copy-library node.");
  return {
    ...node,
    config: {
      ...node.config,
      entryId: copy.id,
      entryTitle: copy.title,
      snapshotTitle: copy.title,
      snapshotBody: copy.body,
      snapshotTags: copy.tags,
      snapshotAt: copy.updatedAt,
    },
  };
}

function assertRoleNodeType(role: CanvasSchedulerRole, node: CanvasNode) {
  if ((role === "scene-input" || role === "vehicle-input") && !["input.images", "input.library-images"].includes(node.type)) {
    throw new Error(`调度角色 ${role} 只能绑定图片或素材库图片节点。`);
  }
  if (role === "copy-input" && node.type !== "input.copy-library") {
    throw new Error("调度角色 copy-input 只能绑定文案库节点。");
  }
  const expected = role === "prompt-switch" ? "utility.prompt-switch"
    : role === "content-target" ? "compose.social-post" : undefined;
  if (expected && node.type !== expected) throw new Error(`调度角色 ${role} 必须绑定 ${expected} 节点。`);
  if (role === "image-target" && node.type !== "model.gpt-image-each" && (node.type !== "model.gpt-image" || node.version < 2)) {
    throw new Error("图片目标必须使用 GPT-Image-2 V2 或逐图 GPT 重构节点。");
  }
}

function hasGraphPath(graph: CanvasGraph, sourceId: string, targetId: string) {
  const pending = [sourceId];
  const visited = new Set<string>();
  while (pending.length) {
    const current = pending.shift();
    if (!current || visited.has(current)) continue;
    if (current === targetId) return true;
    visited.add(current);
    pending.push(...graph.edges.filter((edge) => edge.source === current).map((edge) => edge.target));
  }
  return false;
}

function roundRobinImageTasks(schedule: CanvasSchedule) {
  const lanes = schedule.batches.map((batch) => batch.contentTasks.flatMap((content) => content.imageTasks.map((imageTask) => ({ batch, content, imageTask }))));
  const result: Array<{ batch: CanvasScheduleBatch; content: CanvasScheduleContentTask; imageTask: CanvasScheduleImageTask }> = [];
  for (let index = 0; lanes.some((lane) => index < lane.length); index += 1) {
    for (const lane of lanes) if (lane[index]) result.push(lane[index]);
  }
  return result;
}

function scheduleRunIds(schedule: CanvasSchedule) {
  return uniqueStrings([
    ...schedule.batches.flatMap((batch) => batch.contentTasks.flatMap((content) => [
    content.finalRunId || "",
    ...content.imageTasks.map((task) => task.runId || ""),
    ])),
    ...(schedule.mainTasks || []).flatMap((main) => [main.sharedRunId || "", main.mainRunId || "", ...main.childTasks.map((child) => child.runId || "")]),
  ]);
}

function prepareCanvasScheduleV2PendingChildRuns(schedule: CanvasSchedule, now: string) {
  if (!schedule.definition || !schedule.workflowSnapshot) throw new Error("V2 schedule runtime snapshot is missing.");
  const workflow = {
    id: schedule.workflowId,
    revision: schedule.workflowRevision,
    ...scopeCanvasScheduleExecutionOwner(schedule),
  };
  const candidates = (schedule.mainTasks || []).flatMap((main) => {
    const sharedReady = !(schedule.definition?.sharedOutputs?.length) || main.sharedStatus === "completed";
    return sharedReady ? main.childTasks.filter((child) => !child.runId && child.status === "pending").map((child) => ({ main, child })) : [];
  });
  return candidates.map(({ main, child }, index) => {
    child.runId = canvasScheduleV2ChildRunId(child.id);
    child.status = "queued";
    child.resultArtifacts = [];
    child.error = undefined;
    child.updatedAt = now;
    const graphWithParameters = applyCanvasScheduleV2Parameters(
      schedule.workflowSnapshot!,
      schedule.definition!.parameters,
      { ...main.parameterValues, ...child.parameterValues },
    );
    return prepareCanvasRunFromGraph({
      id: child.runId,
      workflow,
      graph: createCanvasScheduleV2ChildGraph(graphWithParameters, main.sharedArtifacts || []),
      targetNodeIds: [schedule.definition!.childResult.nodeId],
      batchContext: {
        schemaVersion: 2,
        scheduleId: schedule.id,
        mainTaskId: main.id,
        childTaskId: child.id,
        phase: "child",
      },
      createdAt: new Date(Date.parse(now) + index).toISOString(),
    });
  });
}

function assertCompetitorWorkbookSourcesMatch(
  sources: Array<Extract<CanvasScheduleParameter["source"], { mode: "competitor-workbook" }>>,
) {
  if (!sources.length) throw new Error("Competitor workbook parameters are missing.");
  const fingerprint = (source: (typeof sources)[number]) => source.snapshot
    ? `snapshot:${source.snapshot.fileSha256}:${source.snapshot.worksheet}:${source.snapshot.rowStart}:${source.snapshot.rowEnd}`
    : `path:${String(source.filePath || "").toLocaleLowerCase()}:${source.worksheet}:${source.rowStart ?? ""}:${source.rowEnd ?? ""}`;
  const expected = fingerprint(sources[0]);
  if (sources.some((source) => fingerprint(source) !== expected)) {
    throw new Error("Competitor workbook title, body, and card parameters must use the same file, worksheet, and row range.");
  }
}

async function activateCanvasScheduleV2Retries(schedule: CanvasSchedule, now: string) {
  let changed = false;
  for (const main of schedule.mainTasks || []) {
    if (schedule.definition?.sharedOutputs?.length && main.sharedStatus !== "completed") continue;
    for (const child of main.childTasks) {
      if (!child.retryPending || !child.runId) continue;
      try {
        const run = await getCanvasRun(child.runId, ownerActor(schedule));
        if (!run) throw new Error("Canvas child run not found");
        const repair = child.retryImageRepair;
        if (repair) {
          const target = canvasScheduleImageRepairTarget(schedule.id, schedule.ownerUserId, main.id, child, run.run, run.nodeRuns);
          if (target?.nodeId === repair.nodeId && target.attemptId === repair.attemptId && (!target.uncertainCount || repair.confirmed)) {
            await retryCanvasNode(run.run.id, repair.nodeId, ownerActor(schedule), { confirmImageResubmit: repair.confirmed, imageRepair: true });
          } else if (!run.run.retryNodeIds?.includes(repair.nodeId) && latestNodeAttempts(run.nodeRuns).get(repair.nodeId)?.id === repair.attemptId) {
            throw new Error("补图状态已变化，请刷新批次后重试。");
          }
        } else {
          const retryableNode = child.retryIterationNodeId
            ? { nodeId: requireFailedIterationNode(run.run.graphSnapshot, run.nodeRuns, child.retryIterationNodeId) }
            : findRetryableCanvasNode(run.run, run.nodeRuns);
          if (!retryableNode) throw new Error("No retryable Canvas node is available.");
          await retryCanvasNode(run.run.id, retryableNode.nodeId, ownerActor(schedule));
        }
        child.status = "queued";
        child.retryable = false;
        child.retryPending = false;
        child.retryIterationNodeId = undefined;
        child.retryImageRepair = undefined;
        child.error = undefined;
        child.updatedAt = now;
        main.status = "running";
        main.updatedAt = now;
        changed = true;
      } catch (error) {
        child.status = "failed";
        child.retryable = false;
        child.retryPending = false;
        child.retryIterationNodeId = undefined;
        child.retryImageRepair = undefined;
        child.error = error instanceof Error ? error.message : "Card retry failed.";
        child.updatedAt = now;
        changed = true;
      }
    }
  }
  return changed;
}

function latestNodeAttempts(nodeRuns: Awaited<ReturnType<typeof listCanvasNodeRunsFromDb>>) {
  const latest = new Map<string, (typeof nodeRuns)[number]>();
  for (const nodeRun of nodeRuns) {
    const previous = latest.get(nodeRun.nodeId);
    if (!previous || nodeRun.attempt > previous.attempt) latest.set(nodeRun.nodeId, nodeRun);
  }
  return latest;
}

function findFailedCanvasNode(run: Pick<CanvasRun, "steps">, nodeRuns: Awaited<ReturnType<typeof listCanvasNodeRunsFromDb>>) {
  const latest = latestNodeAttempts(nodeRuns);
  const stepNodeIds = new Set((run.steps || []).map((step) => step.nodeId));
  const orderedAttempts = [
    ...(run.steps || []).map((step) => latest.get(step.nodeId)).filter((nodeRun): nodeRun is NonNullable<typeof nodeRun> => Boolean(nodeRun)),
    ...Array.from(latest.values()).filter((nodeRun) => !stepNodeIds.has(nodeRun.nodeId)),
  ];
  return orderedAttempts.find((nodeRun) => ["failed", "blocked", "needs_config"].includes(nodeRun.status));
}

function findRetryableCanvasNode(run: Pick<CanvasRun, "steps">, nodeRuns: CanvasNodeRun[]) {
  if (Array.from(latestNodeAttempts(nodeRuns).values()).some(canvasNodeRequiresImageConfirmation)) return undefined;
  const iteration = Array.from(latestNodeAttempts(nodeRuns).values()).find((nodeRun) => nodeRun.nodeType === "utility.image-iterate"
    && nodeRun.internalMetadata?.iteration?.items.some((item) => ["failed", "partial", "cancelled"].includes(item.status)));
  if (iteration) return iteration;
  const failedNode = findFailedCanvasNode(run, nodeRuns);
  if (failedNode) return failedNode;
  return findRetryablePartialImageNode(run, nodeRuns);
}

function findRetryablePartialImageNode(run: Pick<CanvasRun, "steps">, nodeRuns: CanvasNodeRun[]) {
  const latest = latestNodeAttempts(nodeRuns);
  const stepNodeIds = new Set((run.steps || []).map((step) => step.nodeId));
  const orderedAttempts = [
    ...(run.steps || []).map((step) => latest.get(step.nodeId)).filter((nodeRun): nodeRun is CanvasNodeRun => Boolean(nodeRun)),
    ...Array.from(latest.values()).filter((nodeRun) => !stepNodeIds.has(nodeRun.nodeId)),
  ];
  return orderedAttempts.find((nodeRun) => nodeRun.status === "partial"
    && nodeRun.nodeType === "model.gpt-image-each"
    && (Number(nodeRun.internalMetadata?.imageEach?.failed || 0) > 0
      || Boolean(nodeRun.internalMetadata?.imageEach?.failedIndices.length)));
}

async function requireRetryableCanvasScheduleRun(runId: string, account: WorkspaceAccessActor) {
  const run = await getCanvasRun(runId, account);
  if (!run) throw new Error("Canvas child run not found");
  if (!findRetryableCanvasNode(run.run, run.nodeRuns)) throw new Error("No retryable Canvas node is available.");
}

function extractImageResult(nodeRuns: Awaited<ReturnType<typeof listCanvasNodeRunsFromDb>>, nodeId: string) {
  const output = latestNodeAttempts(nodeRuns).get(nodeId)?.outputs.images;
  if (output?.kind !== "images") return { urls: [], summary: { produced: 0, failed: 0 } };
  return {
    urls: uniqueStrings(output.items.map((item) => item.url)),
    summary: {
      produced: output.imageBatch?.succeeded ?? output.items.length,
      failed: output.imageBatch?.failed ?? 0,
    },
  };
}

function extractSocialPost(nodeRuns: Awaited<ReturnType<typeof listCanvasNodeRunsFromDb>>, nodeId: string) {
  const outputs = Object.values(latestNodeAttempts(nodeRuns).get(nodeId)?.outputs || {});
  return outputs.find((artifact): artifact is Extract<CanvasArtifact, { kind: "socialPost" }> => artifact.kind === "socialPost");
}

function canvasScheduleV2CandidateImageUrls(main: CanvasScheduleV2MainTask) {
  return uniqueStrings(main.childTasks.flatMap((child) => child.resultArtifacts.flatMap((artifact) =>
    artifact.kind === "images" ? artifact.items.map((item) => item.url) : [],
  )));
}

export function projectCanvasScheduleTaskStatus(
  status: CanvasRun["status"],
  hasTargetOutput: boolean,
  runError: string | undefined,
  missingOutputError: string,
  resultSummary?: { produced: number; failed: number },
): { status: CanvasScheduleLeafStatus; error?: string } {
  const projected = scheduleTaskStatusFromRun(status);
  if (status === "completed" || status === "partial") {
    if (!hasTargetOutput) return { status: "failed", error: runError || missingOutputError };
    if ((resultSummary?.failed || 0) > 0) return { status: "failed", error: runError || `${resultSummary!.failed} target result(s) failed.` };
    return { status: "completed", error: undefined };
  }
  return {
    status: projected,
    error: terminalRunStatuses.has(status) ? runError : undefined,
  };
}

export function projectCanvasScheduleSharedStatus(
  status: CanvasRun["status"],
  hasAllOutputs: boolean,
  runError: string | undefined,
  extractionError?: string,
): { status: CanvasScheduleTaskStatus; error?: string } {
  const projected = scheduleTaskStatusFromRun(status);
  if (status === "partial") {
    return {
      status: "failed",
      error: runError || "Shared Canvas run was partial; all shared outputs must complete.",
    };
  }
  if (status === "completed") {
    if (!hasAllOutputs) {
      return {
        status: "failed",
        error: runError || extractionError || "Shared output did not produce all declared artifacts.",
      };
    }
    return { status: "completed", error: runError };
  }
  return {
    status: projected,
    error: terminalRunStatuses.has(status)
      ? runError || (status === "failed" ? "Shared Canvas run failed." : undefined)
      : undefined,
  };
}

function scheduleTaskStatusFromRun(status: CanvasRun["status"]): CanvasScheduleLeafStatus {
  if (status === "completed") return "completed";
  if (status === "partial") return "completed";
  if (status === "failed") return "failed";
  if (status === "cancelled") return "cancelled";
  return status === "running" ? "running" : "queued";
}

function deriveAggregateStatus(statuses: Array<CanvasScheduleStatus | CanvasScheduleContentTask["status"]>, paused: boolean): CanvasScheduleStatus {
  if (paused) return "paused";
  if (statuses.some((status) => status === "running")) return "running";
  if (statuses.some((status) => status === "queued" || status === "pending")) return "queued";
  const completed = statuses.filter((status) => status === "completed").length;
  const partial = statuses.filter((status) => status === "partial").length;
  const failed = statuses.filter((status) => status === "failed").length;
  const cancelled = statuses.filter((status) => status === "cancelled").length;
  if (completed === statuses.length) return "completed";
  if (cancelled === statuses.length) return "cancelled";
  if (failed === statuses.length) return "failed";
  if (completed || partial || failed || cancelled) return "partial";
  return "queued";
}

function normalizeStrategy(value: CanvasPromptStrategy | string): CanvasPromptStrategy {
  if (["input-1", "input-2", "input-3"].includes(value)) return value as CanvasPromptStrategy;
  if (value === "scene") return "input-1";
  if (value === "scene-modification") return "input-2";
  if (value === "scene-person") return "input-3";
  throw new Error("Prompt strategy is invalid.");
}

function legacyStrategy(value: CanvasPromptStrategy) {
  if (value === "input-2") return "scene-modification";
  if (value === "input-3") return "scene-person";
  return "scene";
}

function normalizeStoredSchedule(schedule: CanvasSchedule): CanvasSchedule {
  return {
    ...schedule,
    schemaVersion: schedule.schemaVersion === 2 ? 2 : 1,
    batches: (schedule.batches || []).map((batch) => ({
      ...batch,
      strategy: normalizeStrategy(String(batch.strategy)),
      copyFilter: batch.copyFilter === undefined ? undefined : normalizeCopyFilter(batch.copyFilter),
      contentTasks: (batch.contentTasks || []).map((content) => ({
        ...content,
        imageTasks: (content.imageTasks || []).map((task) => ({
          ...task,
          ...(task.resultSummary ? { resultSummary: task.resultSummary } : {}),
        })),
      })),
    })),
    definition: schedule.schemaVersion === 2 && schedule.definition
      ? { ...schedule.definition, sharedOutputs: schedule.definition.sharedOutputs || [] }
      : schedule.definition,
    mainTasks: schedule.schemaVersion === 2 ? (schedule.mainTasks || []).map((main) => ({
      ...main,
      sharedArtifacts: main.sharedArtifacts || [],
      childTasks: (main.childTasks || []).map((child) => ({
        ...child,
        ...(child.resultSummary ? { resultSummary: child.resultSummary } : {}),
      })),
    })) : undefined,
  };
}

function isCanvasScheduleV2(schedule: CanvasSchedule): schedule is CanvasSchedule & {
  schemaVersion: 2;
  definition: CanvasScheduleV2Definition;
  mainTasks: CanvasScheduleV2MainTask[];
} {
  return schedule.schemaVersion === 2;
}

function defaultCanvasScheduleV2Definition(graph: CanvasGraph): CanvasScheduleV2Definition {
  const collection = canvasCollectionScheduleDefinition(graph);
  if (collection) return collection;
  const preferredChild = graph.nodes.find((node) => node.schedulerRole === "image-target")
    || graph.nodes.find((node) => getCanvasNodeDefinition(node.type, node.version)?.outputs.some((port) => ["text", "images", "videos"].includes(port.kind)));
  const preferredOutput = preferredChild && getCanvasNodeDefinition(preferredChild.type, preferredChild.version)?.outputs.find((port) => ["text", "images", "videos"].includes(port.kind));
  const preferredMain = graph.nodes.find((node) => node.schedulerRole === "content-target");
  return {
    parameters: [],
    expansion: { main: "cartesian", child: "cartesian" },
    sharedOutputs: [],
    childResult: {
      nodeId: preferredChild?.id || "",
      outputPort: preferredOutput?.id || "",
      artifactKind: preferredOutput?.kind === "text" || preferredOutput?.kind === "videos" ? preferredOutput.kind : "images",
    },
    mainTargetNodeId: preferredMain?.id,
    aggregationPolicy: "at-least-one",
  };
}

function canvasScheduleImageBindingKey(graph: CanvasGraph, nodeId: string) {
  const node = graph.nodes.find((candidate) => candidate.id === nodeId);
  const field = node && getCanvasBatchBindableFields(node).find((candidate) => candidate.parameterTypes.includes("image"));
  if (!field) throw new Error("Legacy image scheduler binding is not injectable in V2.");
  return field.key;
}

function normalizeCanvasScheduleV2Definition(value: CanvasScheduleV2Definition): CanvasScheduleV2Definition {
  if (!value || !Array.isArray(value.parameters)) throw new Error("V2 batch definition is required.");
  return {
    ...(value.inputControls !== undefined ? { inputControls: normalizeScheduleInputControls(value.inputControls) } : {}),
    ...(value.allowTextOnlyNodeKeys !== undefined ? { allowTextOnlyNodeKeys: normalizeScheduleImageKeys(value.allowTextOnlyNodeKeys) } : {}),
    parameters: value.parameters.map((parameter) => ({
      ...(parameter.enabled !== undefined ? { enabled: normalizeParameterEnabled(parameter.enabled) } : {}),
      ...(parameter.excludedImageKeys !== undefined ? { excludedImageKeys: normalizeScheduleImageKeys(parameter.excludedImageKeys) } : {}),
      id: String(parameter.id || "").trim(),
      name: String(parameter.name || "").trim(),
      scope: parameter.scope,
      valueType: parameter.valueType,
      expansion: parameter.expansion,
      sampleCount: parameter.expansion === "random" ? normalizeCanvasScheduleSampleCount(parameter) : undefined,
      binding: {
        nodeId: String(parameter.binding?.nodeId || "").trim(),
        ...(parameter.binding?.innerNodeId !== undefined ? { innerNodeId: String(parameter.binding.innerNodeId ?? "").trim() } : {}),
        fieldKey: String(parameter.binding?.fieldKey || "").trim(),
      },
      source: normalizeCanvasScheduleV2ParameterSource(parameter),
    })),
    expansion: {
      main: value.expansion?.main === "zip" ? "zip" : "cartesian",
      child: value.expansion?.child === "zip" ? "zip" : "cartesian",
    },
    sharedOutputs: (Array.isArray(value.sharedOutputs) ? value.sharedOutputs : []).map((output) => ({
      nodeId: String(output?.nodeId || "").trim(),
      outputPort: String(output?.outputPort || "").trim(),
      artifactKind: output.artifactKind,
    })),
    childResult: {
      nodeId: String(value.childResult?.nodeId || "").trim(),
      outputPort: String(value.childResult?.outputPort || "").trim(),
      artifactKind: value.childResult?.artifactKind === "text" || value.childResult?.artifactKind === "videos" ? value.childResult.artifactKind : "images",
    },
    mainTargetNodeId: String(value.mainTargetNodeId || "").trim() || undefined,
    aggregationPolicy: value.aggregationPolicy === "all" ? "all" : "at-least-one",
  };
}

function normalizeParameterEnabled(value: boolean) {
  if (typeof value !== "boolean") throw new Error("参数启用状态必须是布尔值。");
  return value;
}

function normalizeCanvasScheduleSampleCount(parameter: CanvasScheduleParameter): CanvasScheduleParameter["sampleCount"] {
  const sampleCount = parameter.sampleCount;
  if (sampleCount?.mode === "exact") return { mode: "exact", value: Number(sampleCount.value) };
  if (sampleCount?.mode === "range") return { mode: "range", min: Number(sampleCount.min), max: Number(sampleCount.max) };
  return parameter.randomCount === undefined ? undefined : { mode: "exact", value: Number(parameter.randomCount) };
}

function normalizeCanvasScheduleV2ParameterSource(parameter: CanvasScheduleParameter): CanvasScheduleParameter["source"] {
  const source = parameter.source;
  if (source.mode === "fixed" || source.mode === "manual-list") return {
    mode: source.mode,
    values: structuredClone(source.values || []),
    ...(source.listSeparator === undefined ? {} : { listSeparator: source.listSeparator }),
  };
  if (source.mode === "copy-filter") return { mode: "copy-filter", filter: normalizeCopyFilter(source.filter) };
  if (source.mode === "content-pool-filter") return { mode: "content-pool-filter", filter: normalizeCanvasScheduleContentPoolFilter(source.filter) };
  if (source.mode === "library-filter") return { mode: "library-filter", filter: normalizeAssetFilter(source.filter) };
  if (source.mode === "video-loader-queue") return { mode: "video-loader-queue", nodeId: String(source.nodeId || "").trim() };
  if (source.mode === "source-video-links") return {
    mode: "source-video-links",
    links: (Array.isArray(source.links) ? source.links : []).map((link) => String(link || "").trim()).filter(Boolean).slice(0, 200),
    projectName: String(source.projectName || "").trim(),
  };
  if (source.mode === "competitor-workbook") return {
    mode: "competitor-workbook",
    filePath: String(source.filePath || "").trim() || undefined,
    worksheet: String(source.worksheet || "文案汇总").trim() || "文案汇总",
    rowStart: source.rowStart === undefined ? undefined : Number(source.rowStart),
    rowEnd: source.rowEnd === undefined ? undefined : Number(source.rowEnd),
    snapshot: source.snapshot ? structuredClone(source.snapshot) : undefined,
    field: source.field === "body" || source.field === "card" ? source.field : "title",
  };
  throw new Error(`${parameter.name}: parameter source is invalid.`);
}

function summarizeCanvasScheduleArtifacts(artifacts: CanvasScheduleAggregateArtifact[]) {
  return artifacts.reduce((summary, artifact) => {
    if (artifact.kind === "images") {
      summary.produced += artifact.imageBatch?.succeeded ?? artifact.items.length;
      summary.failed += artifact.imageBatch?.failed ?? 0;
    } else {
      summary.produced += 1;
    }
    return summary;
  }, { produced: 0, failed: 0 });
}

function normalizeCanvasScheduleContentPoolFilter(filter: CanvasScheduleContentPoolFilter): CanvasScheduleContentPoolFilter {
  const normalized = normalizeContentPoolSelectionFilter(filter);
  return {
    ...normalized,
    mode: filter?.mode === "match" ? "match" : "manual",
    itemIds: uniqueStrings(Array.isArray(filter?.itemIds) ? filter.itemIds : []),
  };
}

function canvasScheduleV2PreviewFingerprint(definition: CanvasScheduleV2Definition, mainTasks: CanvasScheduleV2MainTask[]) {
  const normalizedDefinition = definition.sharedOutputs?.length
    ? definition
    : Object.fromEntries(Object.entries(definition).filter(([key]) => key !== "sharedOutputs"));
  const normalizedMainTasks = mainTasks.map((main) => main.sharedArtifacts?.length
    ? main
    : Object.fromEntries(Object.entries(main).filter(([key]) => key !== "sharedArtifacts")));
  return hash(stableSerialize({ definition: normalizedDefinition, mainTasks: normalizedMainTasks }));
}

function canvasScheduleV2ChildRunId(childTaskId: string) {
  return `canvas-scheduler-v2-child-${childTaskId}`;
}

function canvasScheduleV2SharedRunId(mainTaskId: string) {
  return `canvas-scheduler-v2-shared-${mainTaskId}`;
}

function canvasScheduleV2SharedPreviewArtifacts(definition: CanvasScheduleV2Definition): CanvasScheduleV2SharedArtifact[] {
  return (definition.sharedOutputs || []).map((output) => ({
    ...output,
    artifact: output.artifactKind === "text"
      ? { kind: "text", value: "Shared batch preview" }
      : output.artifactKind === "images"
        ? { kind: "images", items: [{ url: "/canvas-shared-preview.png" }] }
        : { kind: "videos", items: [{ url: "/canvas-shared-preview.mp4" }] },
  }));
}

function canvasScheduleV2AggregateRunId(mainTaskId: string, artifacts: CanvasArtifact[]) {
  return `canvas-scheduler-v2-main-${mainTaskId}-${hash(stableSerialize(artifacts)).slice(0, 12)}`;
}

function normalizeInteger(value: number, min: number, max: number, label: string) {
  const number = Number(value);
  if (!Number.isInteger(number) || number < min || number > max) throw new Error(`${label}必须是 ${min}-${max} 的整数。`);
  return number;
}

function normalizeName(value: string | undefined, fallback: string) {
  const name = String(value || fallback).trim();
  if (!name) throw new Error("Name is required.");
  if (name.length > 80) throw new Error("Name must be 80 characters or fewer.");
  return name;
}

const scheduleCopyTimeFormatter = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Shanghai",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

function scheduleDuplicateName(sourceName: string, now: string) {
  const baseName = sourceName.replace(/(?:\s+副本(?:\s+\d{8}-\d{6})?)+$/u, "").trim();
  const parts = Object.fromEntries(scheduleCopyTimeFormatter.formatToParts(new Date(now)).map((part) => [part.type, part.value]));
  const taskNumber = `${parts.year}${parts.month}${parts.day}-${parts.hour}${parts.minute}${parts.second}`;
  const suffix = ` 副本 ${taskNumber}`;
  return normalizeName(`${baseName.slice(0, 80 - suffix.length).trimEnd()}${suffix}`, "批量任务副本");
}

function ownerActor(schedule: CanvasSchedule): WorkspaceAccessActor {
  const owner = scopeCanvasScheduleExecutionOwner(schedule);
  return { id: owner.ownerUserId, displayName: owner.ownerDisplayName, role: "operator" };
}

function scopeCanvasScheduleExecutionOwner(schedule: CanvasSchedule) {
  return {
    ownerUserId: schedule.executionOwnerUserId || schedule.ownerUserId,
    ownerDisplayName: schedule.executionOwnerDisplayName || schedule.ownerDisplayName,
  };
}

function scopeCanvasScheduleCreator(account: WorkspaceAccessActor) {
  return {
    createdByUserId: account.id,
    createdByDisplayName: account.displayName || account.id,
  };
}

function scopeCanvasScheduleCreatorFromSchedule(schedule: CanvasSchedule) {
  return {
    createdByUserId: schedule.createdByUserId || schedule.ownerUserId,
    createdByDisplayName: schedule.createdByDisplayName || schedule.ownerDisplayName,
  };
}

async function recordCanvasScheduleLaunch(schedule: CanvasSchedule, account: WorkspaceAccessActor) {
  await recordExecutionLog({
    ...scopeWorkspaceOwner(account),
    scope: "canvas/schedule",
    action: "启动批量调度",
    status: "success",
    message: `已启动批量调度：${schedule.name}`,
    details: {
      scheduleId: schedule.id,
      workflowId: schedule.workflowId,
      createdByUserId: schedule.createdByUserId || schedule.ownerUserId,
      executionOwnerUserId: account.id,
    },
  });
}

function randomInteger(min: number, max: number) {
  return min + Math.floor(Math.random() * (max - min + 1));
}

function clampRandom(value: number) {
  if (!Number.isFinite(value) || value <= 0) return 0;
  return Math.min(value, 0.9999999999999999);
}

function imageRunId(imageTaskId: string) { return `canvas-scheduler-run-${imageTaskId}`; }
function finalRunId(contentTaskId: string) { return `canvas-scheduler-final-${contentTaskId}`; }
function imageFingerprint(urls: string[]) { return hash(stableSerialize(uniqueStrings(urls))); }
function previewFingerprint(batches: CanvasScheduleBatch[]) { return hash(stableSerialize(batches.map((batch) => batch.contentTasks))); }
function hash(value: string) { return createHash("sha256").update(value).digest("hex"); }
function stableSerialize(value: unknown) { return JSON.stringify(canonicalize(value)); }
function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value as Record<string, unknown>)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, item]) => [key, canonicalize(item)]));
}
function uniqueStrings(values: string[]) { return Array.from(new Set(values.map((value) => String(value).trim()).filter(Boolean))); }
