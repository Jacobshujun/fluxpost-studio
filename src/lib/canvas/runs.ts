import { canvasInputTypeError } from "./input-validation";
import { parseCanvasSwitchIndex, resolveCanvasSwitchValue } from "./switch-any";
import { createHash, randomUUID } from "node:crypto";
import {
  cancelCanvasRunInDb,
  claimNextCanvasRunQueueItem,
  countReadyCanvasRunQueueItems,
  enqueueCanvasImageRepairInDb,
  enqueueCanvasRunQueueItem,
  finishCanvasRunQueueItem,
  getCanvasNodeRunFromDb,
  getCanvasRunFromDb,
  getNextCanvasImageQueueWakeAt,
  getCanvasScheduleFromDb,
  heartbeatCanvasRunQueueItem,
  listCanvasNodeRunsForWorkflowFromDb,
  listCanvasNodeRunsFromDb,
  listCanvasRunsForWorkflowFromDb,
  listCanvasRunsFromDb,
  listCanvasSuccessfulNodeRunsForWorkflowFromDb,
  iterateCanvasSuccessfulNodeRunsForNodeFromDb,
  requeueExpiredCanvasRunQueueItemsWithProviderTasks,
  requeueCanvasRunQueueItem,
  saveCanvasNodeRunToDb,
  saveCanvasRunToDb,
  saveCanvasRunImageRequestInDb,
  saveCancelledCanvasNodeReceiptInDb,
  parkCanvasIterationRun,
  recoverCanvasIterationRuns,
} from "../database";
import { recordExecutionLog } from "../activity-log";
import {
  canAccessWorkspaceOwner,
  filterWorkspaceOwnedRecords,
  type WorkspaceAccessActor,
} from "../workspace-ownership";
import { concurrencyConfig } from "../concurrency";
import { IMAGE_NETWORK_WAIT_REASON, isImageNetworkUnavailableError } from "../image-transport";
import { CanvasImageSubmissionError, canvasImageRequestRequiresConfirmation, canvasImageRetryBaseline, recordCanvasImageRequest, resumeCanvasImageRequest, type CanvasImageRequest } from "./image-request";
import { CanvasNeedsConfigError, executeCanvasNode, resolveCanvasLiteralOutputs, type CanvasNodeExecutionResult } from "./executors";
import { bindComposeInput } from "./layer-compose-contract";
import { canvasIterationExecutionDefinition } from "./iteration";
import { ArkSeedanceNeedsConfigError, getArkSeedanceReadiness } from "./seedance";
import { buildCanvasRunPlan, collectDescendants } from "./graph";
import { getCanvasBypassRouting, getCanvasNodeDefinition, getCanvasNodeExecutionMode, getCanvasRequiredInputPorts, normalizeUrlList, orderedCanvasGptImageInputs, resolveCanvasWonderImageReferences } from "./registry";
import type {
  CanvasArtifact,
  CanvasEdge,
  CanvasGraph,
  CanvasLatestNodeAttempt,
  CanvasLatestSuccessfulNodeRun,
  CanvasNode,
  CanvasNodeRun,
  CanvasNodeRunStatus,
  CanvasRun,
  CanvasRunMode,
  CanvasRunPlan,
  CanvasRunPlanStep,
  CanvasRunWithNodes,
} from "./types";
import { getCanvasWorkflow } from "./workflows";
import { executeCanvasIteration, resetCanvasIterationFailures } from "./iteration-runtime";

const queueLockMs = 10 * 60_000;
const queueHeartbeatMs = 30_000;

type CanvasQueueGlobalState = typeof globalThis & {
  __fluxpostCanvasQueue?: { activeWorkers: Set<string>; sequence: number; admitting: boolean; wakeRequested: boolean; timer?: ReturnType<typeof setTimeout>; wakeAt?: number };
  __fluxpostCanvasExecutions?: Map<string, AbortController>;
};

const queueState = ((globalThis as CanvasQueueGlobalState).__fluxpostCanvasQueue ||= {
  activeWorkers: new Set<string>(), sequence: 0, admitting: false, wakeRequested: false,
});
const executions = ((globalThis as CanvasQueueGlobalState).__fluxpostCanvasExecutions ||= new Map<string, AbortController>());
let iterationRecovery: Promise<void> | undefined;

export async function planCanvasRun(workflowId: string, account: WorkspaceAccessActor, targetNodeIds?: string[]) {
  return planCanvasRunWithMode(workflowId, account, targetNodeIds, "with-upstream");
}

export async function planCanvasRunWithMode(
  workflowId: string,
  account: WorkspaceAccessActor,
  targetNodeIds?: string[],
  runMode: CanvasRunMode = "with-upstream",
) {
  const workflow = await getCanvasWorkflow(workflowId, account);
  if (!workflow) throw new Error("Canvas workflow not found");
  if (account.role !== "admin" && workflow.graph.nodes.some((node) => node.type === "input.competitor-workbook")) {
    throw new Error("Only workspace administrators can run local workbooks.");
  }
  runMode = runMode === "isolated" ? "isolated" : "with-upstream";
  const plan = withCompetitorWorkbookReadiness(
    workflow.graph,
    await resolveCanvasRunPlan(workflow.graph, workflow.id, targetNodeIds, runMode, account),
  );
  const details = [] as NonNullable<CanvasRunPlan["confirmationDetails"]>;
  let preflightBlocked = false;
  for (const nodeId of plan.confirmationNodeIds) {
    const node = findNode(workflow.graph.nodes, nodeId);
    const definition = getCanvasNodeDefinition(node.type);
    if (node.type !== "model.seedance") {
      details.push({ nodeId, label: node.label?.trim() || definition?.label || node.type, status: "ready" });
      continue;
    }
    try {
      const readiness = getArkSeedanceReadiness();
      details.push({
        nodeId,
        label: node.label?.trim() || definition?.label || node.type,
        model: readiness.model,
        resolution: String(node.config.resolution),
        durationSeconds: Number(node.config.duration),
        status: "ready",
      });
    } catch (error) {
      const needsConfig = error instanceof ArkSeedanceNeedsConfigError;
      details.push({
        nodeId,
        label: node.label?.trim() || definition?.label || node.type,
        resolution: String(node.config.resolution),
        durationSeconds: Number(node.config.duration),
        status: needsConfig ? "needs_config" : "blocked",
        message: error instanceof Error ? error.message : "Ark Seedance preflight failed.",
      });
      preflightBlocked ||= !needsConfig;
    }
  }
  return { workflow, plan: { ...plan, confirmationDetails: details, preflightBlocked: preflightBlocked || plan.preflightBlocked === true } };
}

async function resolveCanvasRunPlan(
  graph: CanvasGraph,
  workflowId: string,
  targetNodeIds: string[] | undefined,
  runMode: CanvasRunMode,
  account: WorkspaceAccessActor,
): Promise<CanvasRunPlan> {
  const base = buildCanvasRunPlan(graph, targetNodeIds);
  if (runMode === "with-upstream") return base;
  const targets = Array.from(new Set((targetNodeIds || []).filter(Boolean)));
  if (targets.length !== 1) throw new Error("Isolated canvas execution requires exactly one target node.");

  const targetId = targets[0];
  const outputs = new Map<string, Record<string, CanvasArtifact>>();
  const steps: CanvasRunPlanStep[] = [];
  const blockers: CanvasRunPlan["blockers"] = [];
  for (const nodeId of base.order) {
    const node = findNode(graph.nodes, nodeId);
    const definition = getCanvasNodeDefinition(node.type, node.version);
    if (!definition) continue;
    const inputs = collectInputs(graph.edges, node.id, outputs, node.type === "utility.layer-compose", node.type === "utility.switch-any");
    const mode = getCanvasNodeExecutionMode(node);

    if (mode === "disabled") {
      const message = nodeId === targetId ? `${node.label?.trim() || definition.label} (${nodeId}) is disabled.` : undefined;
      steps.push({ nodeId, action: "disabled", message });
      if (message) blockers.push({ nodeId, message });
      continue;
    }
    const typeError = canvasInputTypeError(node, inputs);
    if (typeError) {
      steps.push({ nodeId, action: "blocked", message: typeError });
      blockers.push({ nodeId, message: typeError });
      continue;
    }
    if (mode === "bypass") {
      const selectionError = node.type === "utility.switch-any" ? resolveCanvasSwitchValue(node, inputs).error : undefined;
      if (selectionError) {
        steps.push({ nodeId, action: "blocked", message: selectionError });
        blockers.push({ nodeId, message: selectionError });
        continue;
      }
      const output = resolveBypassOutputs(node, inputs);
      if (!output) {
        const message = bypassFailureMessage(node, inputs);
        steps.push({ nodeId, action: "blocked", message });
        blockers.push({ nodeId, message });
      } else {
        outputs.set(nodeId, output);
        steps.push({ nodeId, action: "bypass" });
      }
      continue;
    }

    const missingInput = missingRequiredInput(node, inputs);
    const passivePreviewSink = definition.passiveSink && nodeId !== targetId && !canReachNode(graph, nodeId, targetId);
    if (passivePreviewSink) {
      steps.push({ nodeId, action: "execute" });
      continue;
    }
    const executesLocally = nodeId === targetId || (node.type.startsWith("input.") && node.type !== "input.content-collection");
    if (executesLocally) {
      if (missingInput) {
        const message = `${node.label?.trim() || definition.label} (${nodeId}): Missing required input ${missingInput}.`;
        steps.push({ nodeId, action: "blocked", message });
        blockers.push({ nodeId, message });
      } else {
        steps.push({ nodeId, action: "execute" });
        const literalOutputs = resolveCanvasLiteralOutputs(node);
        if (literalOutputs) outputs.set(nodeId, literalOutputs);
      }
      continue;
    }

    let candidate: { run: CanvasRun; nodeRun: CanvasNodeRun } | undefined;
    for await (const item of iterateCanvasSuccessfulNodeRunsForNodeFromDb(workflowId, nodeId, account)) {
      if (!canAccessWorkspaceOwner(account, item.run.ownerUserId)) continue;
      if (isReusableCandidate(graph, node, inputs, item.run, item.nodeRun)) {
        candidate = item;
        break;
      }
    }
    if (!candidate) {
      const message = `${definition.label} has no compatible successful result for isolated execution.`;
      steps.push({ nodeId, action: "blocked", message });
      blockers.push({ nodeId, message });
      continue;
    }
    outputs.set(nodeId, structuredClone(candidate.nodeRun.outputs));
    steps.push({
      nodeId,
      action: "reuse",
      sourceRunId: candidate.run.id,
      sourceNodeRunId: candidate.nodeRun.id,
    });
  }

  const executableIds = new Set(steps.filter((step) => step.action === "execute").map((step) => step.nodeId));
  const confirmationNodeIds = base.confirmationNodeIds.filter((nodeId) => executableIds.has(nodeId));
  const capabilities = Array.from(new Set(confirmationNodeIds
    .flatMap((nodeId) => {
      const node = findNode(graph.nodes, nodeId);
      return node.iteration && !node.frozenOutputs
        ? buildCanvasRunPlan(node.iteration.graph, Object.values(node.iteration.outputs).map((output) => output.nodeId)).capabilities
        : [getCanvasNodeDefinition(node.type)?.capability];
    })
    .filter((capability): capability is NonNullable<typeof capability> => Boolean(capability))));
  return { ...base, steps, blockers, confirmationNodeIds, capabilities, preflightBlocked: blockers.length > 0 };
}

function isReusableCandidate(
  graph: CanvasGraph,
  node: CanvasNode,
  inputs: Record<string, CanvasArtifact[]>,
  sourceRun: CanvasRun,
  sourceNodeRun: CanvasNodeRun,
) {
  const sourceNode = sourceRun.graphSnapshot.nodes.find((item) => item.id === node.id);
  if (sourceRun.iterationContext || sourceNodeRun.internalMetadata?.iteration?.downstreamStale) return false;
  if (!sourceNode || sourceNode.type !== node.type || sourceNode.version !== node.version || !Object.keys(sourceNodeRun.outputs).length) return false;
  if (node.type === "utility.image-preview") {
    return stableSerialize(incomingEdgeIdentity(graph, node.id)) === stableSerialize(incomingEdgeIdentity(sourceRun.graphSnapshot, node.id));
  }
  const currentFingerprint = fingerprintCanvasNodeExecution(node, inputs);
  return currentFingerprint === (sourceNodeRun.inputFingerprint || fingerprintCanvasNodeExecution(sourceNode, sourceNodeRun.inputs));
}

function withCompetitorWorkbookReadiness(graph: CanvasGraph, plan: CanvasRunPlan): CanvasRunPlan {
  const blockers = [...plan.blockers];
  for (const nodeId of plan.includedNodeIds) {
    const node = graph.nodes.find((candidate) => candidate.id === nodeId);
    if (!node || node.type !== "input.competitor-workbook" || getCanvasNodeExecutionMode(node) !== "enabled") continue;
    if (hasFrozenCompetitorWorkbookTestInput(node)) continue;
    blockers.push({
      nodeId,
      code: "competitor_workbook_snapshot_required",
      message: "竞品 Excel 尚未冻结当前测试行和参数卡片，请在节点属性中点击“检查并冻结测试行”。",
    });
  }
  if (blockers.length === plan.blockers.length) return plan;
  return { ...plan, blockers, preflightBlocked: true };
}

function hasFrozenCompetitorWorkbookTestInput(node: CanvasNode) {
  const frozenTitle = String(node.config.rowTitle || "").trim();
  const frozenBody = String(node.config.rowBody || "").trim();
  const frozenCard = String(node.config.cardText || "").trim();
  if (frozenTitle && frozenBody && frozenCard) return true;

  const snapshot = node.config.snapshot;
  if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot) || !("rows" in snapshot)) return false;
  const rows = Array.isArray(snapshot.rows) ? snapshot.rows : [];
  const rowNumber = Number(node.config.rowNumber || 2);
  const row = rows.find((candidate) => candidate && typeof candidate === "object"
    && Number((candidate as { excelRowNumber?: number }).excelRowNumber) === rowNumber) as {
      title?: unknown;
      body?: unknown;
      cards?: Array<{ cardIndex?: unknown; text?: unknown }>;
    } | undefined;
  if (!row || !String(row.title || "").trim() || !String(row.body || "").trim()) return false;
  const cardIndex = Number(node.config.cardIndex || 1);
  return Boolean(row.cards?.some((card) => Number(card.cardIndex) === cardIndex && String(card.text || "").trim()));
}

function incomingEdgeIdentity(graph: CanvasGraph, nodeId: string) {
  return graph.edges.filter((edge) => edge.target === nodeId)
    .map(({ source, sourcePort, targetPort }) => ({ source, sourcePort, targetPort }));
}

function canReachNode(graph: CanvasGraph, sourceNodeId: string, targetNodeId: string) {
  const visited = new Set<string>();
  const pending = [sourceNodeId];
  while (pending.length) {
    const current = pending.shift();
    if (!current || visited.has(current)) continue;
    if (current === targetNodeId) return true;
    visited.add(current);
    pending.push(...graph.edges.filter((edge) => edge.source === current).map((edge) => edge.target));
  }
  return false;
}

export async function createCanvasRun(
  workflowId: string,
  account: WorkspaceAccessActor,
  input: { targetNodeIds?: string[]; runMode?: CanvasRunMode; confirmed?: boolean; confirmationNodeIds?: string[] },
) {
  const runMode = input.runMode === "isolated" ? "isolated" : "with-upstream";
  const { workflow, plan } = await planCanvasRunWithMode(workflowId, account, input.targetNodeIds, runMode);
  if (plan.preflightBlocked) throw new Error(plan.blockers[0]?.message || "Canvas run is blocked by provider preflight. Review the confirmation details.");
  if (plan.capabilities.length && input.confirmed !== true) {
    throw new CanvasConfirmationRequiredError(plan);
  }
  if (input.confirmed === true && !sameStringSet(input.confirmationNodeIds || [], plan.confirmationNodeIds)) {
    throw new Error("Run confirmation is stale. Review the current billable and external-write nodes again.");
  }
  const now = new Date().toISOString();
  const run: CanvasRun = {
    id: `canvas-run-${Date.now()}-${randomUUID().slice(0, 8)}`,
    workflowId: workflow.id,
    workflowRevision: workflow.revision,
    ownerUserId: account.id,
    ownerDisplayName: account.displayName || account.id,
    status: "queued",
    graphSnapshot: structuredClone(workflow.graph),
    runMode,
    steps: structuredClone(plan.steps),
    targetNodeIds: input.targetNodeIds?.length ? Array.from(new Set(input.targetNodeIds)) : undefined,
    confirmation: {
      confirmedAt: now,
      nodeIds: plan.confirmationNodeIds,
      capabilities: plan.capabilities,
    },
    createdAt: now,
    updatedAt: now,
  };
  await saveCanvasRunToDb(run);
  await enqueueCanvasRunQueueItem(run, { requireActiveRun: true });
  await recordExecutionLog({
    ownerUserId: account.id,
    ownerDisplayName: account.displayName || account.id,
    scope: "canvas/run",
    action: "启动画布运行",
    status: "success",
    message: `已启动画布运行：${workflow.name}`,
    details: {
      runId: run.id,
      workflowId: workflow.id,
      workflowOwnerUserId: workflow.ownerUserId,
      executionOwnerUserId: account.id,
    },
  });
  ensureCanvasRunWorker();
  return run;
}

export async function createCanvasRunFromGraph(input: {
  id: string;
  workflow: { id: string; revision: number; ownerUserId: string; ownerDisplayName: string };
  graph: CanvasGraph;
  targetNodeIds: string[];
  batchContext: NonNullable<CanvasRun["batchContext"]>;
}) {
  const existing = await getCanvasRunFromDb(input.id);
  if (existing) return existing;
  const run = prepareCanvasRunFromGraph(input);
  const persisted = await saveCanvasRunToDb(run, { requireActiveSchedule: true });
  if (persisted.status === "cancelled") return persisted;
  await enqueueCanvasRunQueueItem(persisted, { requireActiveRun: true });
  ensureCanvasRunWorker();
  return persisted;
}

export function prepareCanvasRunFromGraph(input: {
  id: string;
  workflow: { id: string; revision: number; ownerUserId: string; ownerDisplayName: string };
  graph: CanvasGraph;
  targetNodeIds: string[];
  batchContext: NonNullable<CanvasRun["batchContext"]>;
  createdAt?: string;
}) {
  const plan = buildCanvasRunPlan(input.graph, input.targetNodeIds);
  if (plan.blockers.length) throw new Error(plan.blockers[0].message);
  const now = input.createdAt || new Date().toISOString();
  const run: CanvasRun = {
    id: input.id,
    workflowId: input.workflow.id,
    workflowRevision: input.workflow.revision,
    ownerUserId: input.workflow.ownerUserId,
    ownerDisplayName: input.workflow.ownerDisplayName,
    status: "queued",
    graphSnapshot: structuredClone(input.graph),
    runMode: "with-upstream",
    steps: structuredClone(plan.steps),
    targetNodeIds: Array.from(new Set(input.targetNodeIds)),
    batchContext: structuredClone(input.batchContext),
    confirmation: {
      confirmedAt: now,
      nodeIds: plan.confirmationNodeIds,
      capabilities: plan.capabilities,
    },
    createdAt: now,
    updatedAt: now,
  };
  return run;
}

export class CanvasConfirmationRequiredError extends Error {
  constructor(public readonly plan: CanvasRunPlan) {
    super("This run requires explicit confirmation.");
    this.name = "CanvasConfirmationRequiredError";
  }
}

export async function listCanvasRuns(account: WorkspaceAccessActor, workflowId?: string) {
  const runs = workflowId
    ? await listCanvasRunsForWorkflowFromDb(workflowId, 50)
    : await listCanvasRunsFromDb(50);
  return filterWorkspaceOwnedRecords(runs.filter((run) => !run.iterationContext), account);
}

export async function listCanvasRunHistory(account: WorkspaceAccessActor, workflowId?: string) {
  if (workflowId && !(await getCanvasWorkflow(workflowId, account))) throw new Error("Canvas workflow not found");
  const runs = await listCanvasRuns(account, workflowId);
  const latestNodeAttempts = new Map<string, CanvasLatestNodeAttempt>();
  const latestSuccessfulNodeRuns = new Map<string, CanvasLatestSuccessfulNodeRun>();
  if (workflowId) {
    for (const { run, nodeRun } of await listCanvasNodeRunsForWorkflowFromDb(workflowId, account)) {
      if (!canAccessWorkspaceOwner(account, run.ownerUserId)) continue;
      if (latestNodeAttempts.has(nodeRun.nodeId)) continue;
      const projection = projectCanvasNodeRun(run, nodeRun);
      if (projection) latestNodeAttempts.set(nodeRun.nodeId, projection);
    }
  }
  const durableResults = workflowId
    ? (await listCanvasSuccessfulNodeRunsForWorkflowFromDb(workflowId, account))
      .filter(({ run }) => canAccessWorkspaceOwner(account, run.ownerUserId))
    : (await Promise.all(runs.map(async (run) => (await listCanvasNodeRunsFromDb(run.id))
      .filter((nodeRun) => isOutputStatus(nodeRun.status))
      .map((nodeRun) => ({ run, nodeRun }))))).flat();
  for (const { run, nodeRun } of durableResults) {
    if (latestSuccessfulNodeRuns.has(nodeRun.nodeId) || !Object.keys(nodeRun.outputs).length) continue;
    const projection = projectCanvasNodeRun(run, nodeRun);
    if (projection) latestSuccessfulNodeRuns.set(nodeRun.nodeId, projection);
  }
  return {
    runs,
    latestNodeAttempts: Array.from(latestNodeAttempts.values()),
    latestSuccessfulNodeRuns: Array.from(latestSuccessfulNodeRuns.values()),
  };
}

function projectCanvasNodeRun(run: CanvasRun, nodeRun: CanvasNodeRun): CanvasLatestNodeAttempt | undefined {
  if (run.iterationContext) return undefined;
  const snapshotNode = run.graphSnapshot.nodes.find((item) => item.id === nodeRun.nodeId);
  if (!snapshotNode) return undefined;
  return {
    runId: run.id,
    workflowRevision: run.workflowRevision,
    runCreatedAt: run.createdAt,
    nodeVersion: snapshotNode.version,
    nodeConfig: structuredClone(snapshotNode.config),
    nodeRun,
  };
}

export async function getCanvasRun(runId: string, account: WorkspaceAccessActor): Promise<CanvasRunWithNodes | undefined> {
  const run = await getCanvasRunFromDb(runId);
  if (!run || !canAccessWorkspaceOwner(account, run.ownerUserId)) return undefined;
  return { run, nodeRuns: await listCanvasNodeRunsFromDb(run.id) };
}

export async function cancelCanvasRun(runId: string, account: WorkspaceAccessActor) {
  const current = await getCanvasRun(runId, account);
  if (!current) throw new Error("Canvas run not found");
  if (["completed", "partial", "failed"].includes(current.run.status)) return current.run;
  const run = await cancelCanvasRunInDb(runId);
  if (!run) throw new Error("Canvas run not found");
  executions.get(runId)?.abort(new Error("Canvas run cancelled."));
  for (const nodeRun of latestNodeRuns(current.nodeRuns).values()) {
    for (const item of nodeRun.internalMetadata?.iteration?.items || []) {
      const child = await getCanvasRunFromDb(item.runId);
      if (child && !["completed", "failed", "partial", "cancelled"].includes(child.status)) {
        await cancelCanvasRun(child.id, account);
      }
    }
  }
  ensureCanvasRunWorker();
  return run;
}

export async function retryCanvasNode(
  runId: string,
  nodeId: string,
  account: WorkspaceAccessActor,
  options: { allowScheduledSharedRetry?: boolean; confirmImageResubmit?: boolean; imageRepair?: boolean } = {},
) {
  const current = await getCanvasRun(runId, account);
  if (!current) throw new Error("Canvas run not found");
  if (current.run.iterationContext) throw new Error("Retry image items from their iteration region.");
  if (executions.has(runId) || current.nodeRuns.some((attempt) =>
    attempt.internalMetadata?.iteration?.items.some((item) => executions.has(item.runId)))) {
    throw new Error("Wait for the previous Canvas execution to stop before retrying.");
  }
  if (current.run.batchContext?.schemaVersion === 2 && current.run.batchContext.phase === "shared") {
    if (current.run.status === "completed") {
      throw new Error("Completed shared Canvas results are frozen and cannot be retried.");
    }
    if (!options.allowScheduledSharedRetry) {
      throw new Error("Shared Canvas failures must be retried from the batch schedule.");
    }
  }
  const plan = buildCanvasRunPlan(current.run.graphSnapshot, current.run.targetNodeIds);
  if (!plan.includedNodeIds.includes(nodeId)) throw new Error("Canvas node is not part of this run.");
  const nodeRun = latestNodeRuns(current.nodeRuns).get(nodeId);
  const iteration = nodeRun?.internalMetadata?.iteration;
  if (nodeRun?.reusedFrom && iteration) throw new Error("Reused iteration results are frozen. Start a new run to repair images.");
  const retryNodeIds = iteration?.deliveredRevision !== undefined ? [nodeId]
    : Array.from(collectDescendants(current.run.graphSnapshot, [nodeId])).filter((id) => plan.includedNodeIds.includes(id));
  const latest = latestNodeRuns(current.nodeRuns);
  if (!options.confirmImageResubmit && retryNodeIds.some((id) => canvasNodeRequiresImageConfirmation(latest.get(id)))) {
    throw new Error("生图结果待确认。请确认重复计费风险后再补图。");
  }
  if (iteration) {
    if (current.run.status === "running" || current.run.status === "queued") throw new Error("Iteration is still running.");
    if (!await resetCanvasIterationFailures(current.run, nodeRun!)) throw new Error("Iteration has no failed items.");
    await saveCanvasNodeRunToDb({ ...nodeRun!, internalMetadata: { ...nodeRun!.internalMetadata, iteration } });
  }
  const now = new Date().toISOString();
  const next: CanvasRun = {
    ...current.run,
    status: "queued",
    retryNodeIds,
    imageRequest: undefined,
    imageRetryAt: undefined,
    imageRetryBaseline: canvasImageRetryBaseline(retryNodeIds, latest),
    waitReason: undefined,
    ...(iteration?.deliveredRevision !== undefined ? { iterationRepairing: true } : {}),
    cancelRequestedAt: undefined,
    completedAt: undefined,
    error: undefined,
    updatedAt: now,
  };
  if (options.imageRepair) {
    if (!(await enqueueCanvasImageRepairInDb(next, current.run.updatedAt))) throw new Error("补图状态已变化，请刷新批次后重试。");
    ensureCanvasRunWorker();
    return next;
  }
  const run = await saveCanvasRunToDb(next, { resetCancellation: true });
  if (!(await requeueCanvasRunQueueItem(run.id))) await enqueueCanvasRunQueueItem(run, { requireActiveRun: true });
  ensureCanvasRunWorker();
  return run;
}

export function canvasNodeRequiresImageConfirmation(nodeRun?: CanvasNodeRun) {
  if (!nodeRun || isSuccessfulNodeStatus(nodeRun.status) && nodeRun.status !== "partial") return false;
  if (nodeRun.nodeType === "model.gpt-image" && nodeRun.status === "cancelled" && nodeRun.startedAt && !nodeRun.imageRequest && !nodeRun.providerTaskId) return true;
  if (canvasImageRequestRequiresConfirmation(nodeRun.imageRequest, nodeRun.waitReason, nodeRun.providerTaskId)) return true;
  return Boolean(nodeRun.internalMetadata?.imageEach?.children.some((child) => child.status !== "completed"
    && canvasImageRequestRequiresConfirmation(child.imageRequest, child.waitReason, child.providerTaskId)));
}

export function ensureCanvasRunWorker() {
  if (process.env.FLUXPOST_DISABLE_BACKGROUND_WORKERS === "1") return;
  queueState.wakeRequested = true;
  if (queueState.admitting || concurrencyConfig.canvasRun <= queueState.activeWorkers.size) return;
  queueState.admitting = true;
  void admitCanvasRunWorkers().catch((error) => console.error("Canvas queue admission failed:", error)).finally(() => {
    queueState.admitting = false;
    if (queueState.wakeRequested) ensureCanvasRunWorker();
  });
}

async function admitCanvasRunWorkers() {
  queueState.wakeRequested = false;
  iterationRecovery ||= recoverCanvasIterationRuns();
  await iterationRecovery;
  await recoverCanvasIterationRuns({ restoreWaiting: false });
  await requeueExpiredCanvasRunQueueItemsWithProviderTasks();
  const nextWake = await getNextCanvasImageQueueWakeAt();
  if (nextWake) scheduleCanvasImageQueueWake(Date.parse(nextWake));
  const capacity = concurrencyConfig.canvasRun - queueState.activeWorkers.size;
  if (capacity <= 0) return;
  const ready = await countReadyCanvasRunQueueItems(capacity);
  const workersToStart = Math.min(ready, concurrencyConfig.canvasRun - queueState.activeWorkers.size);
  for (let index = 0; index < workersToStart; index += 1) {
    queueState.sequence += 1;
    const workerId = `canvas-worker-${process.pid}-${Date.now()}-${queueState.sequence}`;
    queueState.activeWorkers.add(workerId);
    void drainCanvasRuns(workerId).catch((error) => console.error("Canvas queue worker failed:", error)).finally(() => {
      queueState.activeWorkers.delete(workerId);
      if (queueState.wakeRequested) ensureCanvasRunWorker();
    });
  }
}

function scheduleCanvasImageQueueWake(wakeAt: number) {
  if (!Number.isFinite(wakeAt) || (queueState.wakeAt !== undefined && queueState.wakeAt <= wakeAt)) return;
  clearTimeout(queueState.timer);
  queueState.wakeAt = wakeAt;
  queueState.timer = setTimeout(() => {
    queueState.wakeAt = undefined;
    queueState.timer = undefined;
    ensureCanvasRunWorker();
  }, Math.max(1, Math.min(wakeAt - Date.now(), 2_147_483_647)));
  queueState.timer.unref();
}

async function drainCanvasRuns(workerId: string) {
  while (true) {
    if (queueState.activeWorkers.size > concurrencyConfig.canvasRun) {
      queueState.activeWorkers.delete(workerId);
      return;
    }
    const queueItem = await claimNextCanvasRunQueueItem(workerId, queueLockMs);
    if (!queueItem) return;
    const controller = new AbortController();
    executions.set(queueItem.runId, controller);
    let batchRun: CanvasRun | undefined;
    let batchRunTerminal = false;
    const heartbeat = setInterval(() => {
      void heartbeatCanvasRunQueueItem(queueItem.id, workerId, queueLockMs).catch((error) =>
        console.warn(`Canvas queue heartbeat failed for ${queueItem.runId}:`, error),
      );
    }, queueHeartbeatMs);
    try {
      const run = await getCanvasRunFromDb(queueItem.runId);
      if (!run) throw new Error("Canvas run not found");
      batchRun = run;
      if (run.cancelRequestedAt || run.status === "cancelled") {
        const now = new Date().toISOString();
        batchRun = await saveCanvasRunToDb({ ...run, status: "cancelled", updatedAt: now, completedAt: now });
        await finishCanvasRunQueueItem(queueItem.id, workerId, "cancelled");
        batchRunTerminal = true;
        continue;
      }
      const finalRun = await executeCanvasRun(run, controller.signal);
      batchRun = finalRun;
      if (finalRun.status === "running") {
        if (finalRun.iterationWaiting) {
          await parkCanvasIterationRun(queueItem.id, workerId);
          continue;
        }
        // A provider accepted the task but has not produced a terminal result yet.
        // Requeue the same run so the next attempt queries its persisted submit_id.
        const delay = finalRun.imageRetryAt ? Math.max(0, Date.parse(finalRun.imageRetryAt) - Date.now()) : 30_000;
        await requeueCanvasRunQueueItem(finalRun.id, delay);
        scheduleCanvasImageQueueWake(Date.now() + delay);
        continue;
      }
      const queueStatus = finalRun.status === "cancelled" ? "cancelled" : finalRun.status === "completed" ? "completed" : "failed";
      await finishCanvasRunQueueItem(queueItem.id, workerId, queueStatus, finalRun.error);
      batchRunTerminal = true;
    } catch (error) {
      const message = error instanceof Error ? error.message : "Canvas run failed";
      const run = await getCanvasRunFromDb(queueItem.runId);
      if (run?.iterationContext && ["completed", "partial", "failed", "cancelled"].includes(run.status)) {
        batchRun = run;
        await finishCanvasRunQueueItem(queueItem.id, workerId, run.status === "completed" ? "completed" : run.status === "cancelled" ? "cancelled" : "failed", run.error);
        batchRunTerminal = true;
        continue;
      }
      if (run) {
        const now = new Date().toISOString();
        batchRun = await saveCanvasRunToDb({ ...run, status: "failed", error: message, updatedAt: now, completedAt: now });
      }
      await finishCanvasRunQueueItem(queueItem.id, workerId, "failed", message);
      batchRunTerminal = true;
    } finally {
      clearInterval(heartbeat);
      if (executions.get(queueItem.runId) === controller) executions.delete(queueItem.runId);
      if (batchRunTerminal && batchRun?.batchContext) notifyCanvasScheduleRunTerminal(batchRun);
    }
  }
}

function notifyCanvasScheduleRunTerminal(run: CanvasRun) {
  void import("./scheduler")
    .then(({ kickCanvasSchedulerWorker }) => kickCanvasSchedulerWorker())
    .catch((error) => console.error(`Canvas schedule wakeup failed for ${run.id}:`, error));
}

async function executeCanvasRun(run: CanvasRun, signal?: AbortSignal) {
  if (run.iterationContext) {
    const parent = await getCanvasRunFromDb(run.iterationContext.parentRunId);
    if (!parent || parent.cancelRequestedAt || parent.status === "cancelled") {
      const now = new Date().toISOString();
      return saveCanvasRunToDb({ ...run, status: "cancelled", cancelRequestedAt: now, updatedAt: now, completedAt: now });
    }
  }
  const now = new Date().toISOString();
  run = await saveCanvasRunToDb({ ...run, status: "running", startedAt: run.startedAt || now, updatedAt: now });
  const plan = buildCanvasRunPlan(run.graphSnapshot, run.targetNodeIds);
  const stepMap = new Map((run.steps || plan.steps).map((step) => [step.nodeId, step]));
  const included = new Set(plan.includedNodeIds);
  const retry = new Set(run.retryNodeIds || []);
  const allAttempts = await listCanvasNodeRunsFromDb(run.id);
  const latest = latestNodeRuns(allAttempts);
  const outputs = new Map<string, Record<string, CanvasArtifact>>();
  for (const [nodeId, nodeRun] of latest) {
    if (included.has(nodeId) && !retry.has(nodeId) && isOutputStatus(nodeRun.status)) outputs.set(nodeId, nodeRun.outputs);
  }

  const pending = new Set(plan.includedNodeIds.filter((id) => !outputs.has(id)));
  while (pending.size) {
    const refreshed = await getCanvasRunFromDb(run.id);
    const parent = run.iterationContext ? await getCanvasRunFromDb(run.iterationContext.parentRunId) : undefined;
    if (signal?.aborted || refreshed?.cancelRequestedAt || refreshed?.status === "cancelled" || parent?.cancelRequestedAt || parent?.status === "cancelled") {
      return finishCancelledRun(refreshed || run, pending, latest);
    }
    const ready = Array.from(pending).filter((nodeId) => dependencies(run.graphSnapshot.edges, nodeId)
      .every((id) => outputs.has(id) || (!pending.has(id) && isTerminalNodeStatus(latest.get(id)?.status))));
    if (!ready.length) break;
    const results = await Promise.all(ready.map((nodeId) => runPlannedNode(
      run,
      findNode(run.graphSnapshot.nodes, nodeId),
      stepMap.get(nodeId) || { nodeId, action: "execute" },
      latest,
      outputs,
      signal,
    )));
    for (const result of results) {
      latest.set(result.nodeId, result.nodeRun);
      if (isOutputStatus(result.nodeRun.status)) outputs.set(result.nodeId, result.nodeRun.outputs);
      pending.delete(result.nodeId);
    }
  }

  const relevant = plan.includedNodeIds.map((id) => latest.get(id)).filter((item): item is CanvasNodeRun => Boolean(item));
  const pendingNode = relevant.find((item) => item.status === "running");
  const pendingRequests = relevant.filter((item) => item.status === "running").flatMap((item) => {
    const each = item.internalMetadata?.imageEach;
    if (each) return each.children.filter((child) => ["queued", "running", "pending"].includes(child.status)).map((child) => child.providerTaskId ? undefined : child.imageRequest?.retryAt);
    return [item.providerTaskId ? undefined : item.imageRequest?.retryAt];
  });
  const imageRetryAt = pendingRequests.length && pendingRequests.every((retryAt) => retryAt && retryAt > now) ? pendingRequests.sort()[0] : undefined;
  const imageRequest = relevant.map(canvasNodeImageRequest).filter((item): item is CanvasImageRequest => Boolean(item));
  const iterationWaiting = Boolean(pendingNode) && relevant.filter((item) => item.status === "running").every((item) => item.nodeType === "utility.image-iterate");
  const hasPendingProvider = Boolean(pendingNode);
  const failures = relevant.filter((item) => isFailure(item.status));
  const completed = relevant.filter((item) => isSuccessfulNodeStatus(item.status));
  const hasPartialResult = relevant.some((item) => item.status === "partial");
  const finishedAt = new Date().toISOString();
  const status: CanvasRun["status"] = hasPendingProvider
    ? "running"
    : failures.length
      ? completed.length ? "partial" : "failed"
      : completed.length === plan.includedNodeIds.length ? hasPartialResult ? "partial" : "completed" : "failed";
  if (status === "completed" && run.iterationRefreshRegionIds?.length) {
    for (const nodeId of run.iterationRefreshRegionIds) {
      if (run.batchContext?.schemaVersion === 2 && run.batchContext.phase === "child") {
        const { refreshCanvasScheduleIterationResult } = await import("./scheduler");
        await refreshCanvasScheduleIterationResult(run, nodeId, { id: run.ownerUserId, displayName: run.ownerDisplayName, role: "operator" });
      }
      const nodeRun = latest.get(nodeId);
      const iteration = nodeRun?.internalMetadata?.iteration;
      if (nodeRun && iteration) await saveCanvasNodeRunToDb({
        ...nodeRun, internalMetadata: { ...nodeRun.internalMetadata, iteration: { ...iteration, downstreamStale: false, deliveredRevision: iteration.revision } }, updatedAt: finishedAt,
      });
    }
    run.iterationRepairing = false;
    run.iterationRefreshRegionIds = undefined;
  }
  const freshRun = await getCanvasRunFromDb(run.id);
  if (freshRun?.cancelRequestedAt) return finishCancelledRun(freshRun, new Set(), latest);
  return saveCanvasRunToDb({
    ...run,
    status,
    iterationWaiting,
    retryNodeIds: hasPendingProvider ? run.retryNodeIds?.filter((id) => !outputs.has(id)) : undefined,
    imageRetryBaseline: hasPendingProvider ? run.imageRetryBaseline : undefined,
    imageRequest: imageRequest.find((item) => item.status === "uncertain") || imageRequest[0],
    imageRetryAt,
    error: status === "running"
      ? undefined
      : failures[0]?.error || (status === "failed" ? "Canvas run could not make progress." : undefined),
    waitReason: status === "running" ? pendingNode?.waitReason : undefined,
    updatedAt: finishedAt,
    ...(status === "running" ? {} : { completedAt: finishedAt }),
  });
}

function canvasNodeImageRequest(nodeRun: CanvasNodeRun) {
  if (isSuccessfulNodeStatus(nodeRun.status) && nodeRun.status !== "partial") return undefined;
  const children = nodeRun.internalMetadata?.imageEach?.children.filter((child) => child.status !== "completed");
  return nodeRun.imageRequest || children?.find((child) => child.imageRequest?.status === "uncertain")?.imageRequest
    || children?.find((child) => child.imageRequest)?.imageRequest;
}

async function runPlannedNode(
  run: CanvasRun,
  node: CanvasNode,
  step: CanvasRunPlanStep,
  latest: Map<string, CanvasNodeRun>,
  outputs: Map<string, Record<string, CanvasArtifact>>,
  signal?: AbortSignal,
) {
  const inputs = collectInputs(run.graphSnapshot.edges, node.id, outputs, node.type === "utility.layer-compose", node.type === "utility.switch-any");
  if (run.iterationRepairing && !run.iterationRefreshRegionIds?.length && !run.retryNodeIds?.includes(node.id)) {
    const existing = latest.get(node.id);
    if (existing) return { nodeId: node.id, nodeRun: existing };
    const nodeRun = await saveTerminalNodeRun(run, node, latest, "blocked", {}, "Iteration results changed. Refresh downstream explicitly.", inputs);
    return { nodeId: node.id, nodeRun };
  }
  if (step.action === "disabled") {
    const nodeRun = await saveTerminalNodeRun(run, node, latest, "disabled", {}, undefined, inputs);
    return { nodeId: node.id, nodeRun };
  }
  if (step.action === "blocked") {
    const nodeRun = await saveTerminalNodeRun(run, node, latest, "blocked", {}, step.message || "Canvas node was blocked during preflight.", inputs);
    return { nodeId: node.id, nodeRun };
  }
  const referenceBlocker = matchedReferenceBlocker(run.graphSnapshot, node, latest, outputs)
    || connectedImageReferenceBlocker(run.graphSnapshot, node, latest, outputs);
  if (referenceBlocker) {
    const nodeRun = await saveTerminalNodeRun(run, node, latest, "blocked", {}, referenceBlocker, inputs);
    return { nodeId: node.id, nodeRun };
  }
  const typeError = canvasInputTypeError(node, inputs);
  if (typeError) {
    const nodeRun = await saveTerminalNodeRun(run, node, latest, "blocked", {}, typeError, inputs);
    return { nodeId: node.id, nodeRun };
  }
  if (step.action === "reuse") return runReusedNode(run, node, step, latest, inputs);
  if (step.action === "bypass") return runBypassedNode(run, node, latest, inputs);
  const missingInput = node.frozenOutputs ? undefined : missingRequiredInput(node, inputs);
  if (missingInput) {
    const definition = getCanvasNodeDefinition(node.type, node.version);
    const nodeRun = await saveTerminalNodeRun(
      run,
      node,
      latest,
      "blocked",
      {},
      `${node.label?.trim() || definition?.label || node.id}: Missing required input ${missingInput}.`,
      inputs,
    );
    return { nodeId: node.id, nodeRun };
  }
  return runReadyNode(run, node, latest, inputs, signal);
}

async function runReusedNode(
  run: CanvasRun,
  node: CanvasNode,
  step: CanvasRunPlanStep,
  latest: Map<string, CanvasNodeRun>,
  inputs: Record<string, CanvasArtifact[]>,
) {
  const [source, sourceRun] = await Promise.all([
    step.sourceNodeRunId ? getCanvasNodeRunFromDb(step.sourceNodeRunId) : undefined,
    step.sourceRunId ? getCanvasRunFromDb(step.sourceRunId) : undefined,
  ]);
  if (!source || !sourceRun || !step.sourceRunId || !Object.keys(source.outputs).length) {
    const nodeRun = await saveTerminalNodeRun(run, node, latest, "blocked", {}, "Reusable canvas result is no longer available.", inputs);
    return { nodeId: node.id, nodeRun };
  }
  const now = new Date().toISOString();
  const nodeRun = await saveCanvasNodeRunToDb({
    id: `canvas-node-run-${randomUUID()}`,
    runId: run.id,
    nodeId: node.id,
    nodeType: node.type,
    attempt: (latest.get(node.id)?.attempt || 0) + 1,
    status: "reused",
    inputs,
    outputs: structuredClone(source.outputs),
    internalMetadata: source.internalMetadata ? structuredClone(source.internalMetadata) : undefined,
    inputFingerprint: fingerprintCanvasNodeExecution(node, inputs),
    reusedFrom: { runId: step.sourceRunId, nodeRunId: source.id, workflowRevision: sourceRun.workflowRevision },
    createdAt: now,
    updatedAt: now,
    completedAt: now,
  });
  return { nodeId: node.id, nodeRun };
}

async function runBypassedNode(
  run: CanvasRun,
  node: CanvasNode,
  latest: Map<string, CanvasNodeRun>,
  inputs: Record<string, CanvasArtifact[]>,
) {
  let bypassOutputs: Record<string, CanvasArtifact> | undefined;
  let resolutionError: string | undefined;
  try {
    bypassOutputs = resolveBypassOutputs(node, inputs);
  } catch (error) {
    resolutionError = `${node.label?.trim() || node.id}: ${error instanceof Error ? error.message : "Bypass data validation failed."}`;
  }
  if (!bypassOutputs) {
    const nodeRun = await saveTerminalNodeRun(run, node, latest, "blocked", {}, resolutionError || bypassFailureMessage(node, inputs), inputs);
    return { nodeId: node.id, nodeRun };
  }
  const now = new Date().toISOString();
  const nodeRun = await saveCanvasNodeRunToDb({
    id: `canvas-node-run-${randomUUID()}`,
    runId: run.id,
    nodeId: node.id,
    nodeType: node.type,
    attempt: (latest.get(node.id)?.attempt || 0) + 1,
    status: "bypassed",
    inputs,
    outputs: bypassOutputs,
    inputFingerprint: fingerprintCanvasNodeExecution(node, inputs),
    createdAt: now,
    updatedAt: now,
    completedAt: now,
  });
  return { nodeId: node.id, nodeRun };
}

async function runReadyNode(
  run: CanvasRun,
  node: CanvasNode,
  latest: Map<string, CanvasNodeRun>,
  inputs: Record<string, CanvasArtifact[]>,
  signal?: AbortSignal,
) {
  const previousNodeRun = latest.get(node.id);
  if (previousNodeRun && ["failed", "partial"].includes(previousNodeRun.status)
    && (previousNodeRun.imageRequest || previousNodeRun.internalMetadata?.imageEach)
    && run.imageRetryBaseline?.[node.id] !== previousNodeRun.id) {
    return { nodeId: node.id, nodeRun: previousNodeRun };
  }
  const resumableNodeRun = previousNodeRun?.status === "running" && (previousNodeRun.providerTaskId || previousNodeRun.imageRequest || previousNodeRun.internalMetadata?.imageEach || previousNodeRun.internalMetadata?.iteration || previousNodeRun.internalMetadata?.referenceMatch)
    ? previousNodeRun
    : undefined;
  const attempt = resumableNodeRun?.attempt || (previousNodeRun?.attempt || 0) + 1;
  const startedAt = new Date().toISOString();
  let nodeRun: CanvasNodeRun = resumableNodeRun || await saveCanvasNodeRunToDb({
    id: `canvas-node-run-${randomUUID()}`,
    runId: run.id,
    nodeId: node.id,
    nodeType: node.type,
    attempt,
    status: "running",
    inputs,
    outputs: {},
    imageRequestHistory: previousNodeRun?.imageRequestHistory,
    ...(node.type === "utility.image-iterate" && previousNodeRun?.internalMetadata?.iteration
      ? { internalMetadata: structuredClone(previousNodeRun.internalMetadata) } : {}),
    ...(node.type === "utility.save-images" && previousNodeRun?.internalMetadata?.saveImages
      ? { internalMetadata: structuredClone(previousNodeRun.internalMetadata) } : {}),
    ...(node.type === "utility.reference-match" && previousNodeRun?.internalMetadata?.referenceMatch
      ? { internalMetadata: structuredClone(previousNodeRun.internalMetadata) } : {}),
    ...(run.iterationContext && previousNodeRun?.providerTaskId && previousNodeRun.providerStatus !== "failed" ? {
      providerTaskId: previousNodeRun.providerTaskId, providerTaskRoute: previousNodeRun.providerTaskRoute, providerStatus: previousNodeRun.providerStatus,
    } : {}),
    createdAt: startedAt,
    updatedAt: startedAt,
    startedAt,
  });
  let interimSave = Promise.resolve();
  let executionReceipt: CanvasNodeRun | undefined;
  const queueInterimSave = (update: (current: CanvasNodeRun) => CanvasNodeRun) => {
    interimSave = interimSave.then(async () => {
      const checkpoint = update(nodeRun);
      nodeRun = await saveCanvasNodeRunToDb(checkpoint);
      if (nodeRun.status === "cancelled") await saveCancelledCanvasNodeReceiptInDb(checkpoint);
    });
    return interimSave;
  };
  try {
    signal?.throwIfAborted();
    if (nodeRun.status === "cancelled") return { nodeId: node.id, nodeRun };
    if (run.batchContext && (await getCanvasScheduleFromDb(run.batchContext.scheduleId))?.status === "cancelled") {
      await cancelCanvasRunInDb(run.id);
      nodeRun = await saveCanvasNodeRunToDb({ ...nodeRun, status: "cancelled", updatedAt: new Date().toISOString() });
      return { nodeId: node.id, nodeRun };
    }
    const result: CanvasNodeExecutionResult = node.type === "utility.image-iterate"
      ? await executeCanvasIteration({ run, node, inputs, previousNodeRun, saveMetadata: async (iteration) => {
        await queueInterimSave((current) => ({ ...current, internalMetadata: { iteration }, updatedAt: new Date().toISOString() }));
      } })
      : node.type === "input.iteration-item"
        ? (() => {
          if (!run.iterationContext || !run.iterationInputs) throw new Error("Iteration input requires an owning item run.");
          return { outputs: run.iterationInputs };
        })()
        : await executeCanvasNode({
      signal,
      iterationRefresh: Boolean(run.iterationRefreshRegionIds?.length),
      runId: run.id,
      node,
      inputs,
      account: { id: run.ownerUserId, displayName: run.ownerDisplayName, role: "operator" },
      previousNodeRun,
      onImageRequestUpdate: async (state) => {
        await queueInterimSave((current) => ({ ...current, imageRequest: state, imageRequestHistory: recordCanvasImageRequest(current.imageRequestHistory, state), waitReason: undefined, updatedAt: state.updatedAt }));
        if (nodeRun.status === "cancelled") throw new Error("Canvas run cancelled.");
        await saveCanvasRunImageRequestInDb(run.id, state);
      },
      onProviderTaskUpdate: async (state) => {
        await queueInterimSave((current) => ({
          ...current,
          inputs: state.resolvedInputs || current.inputs,
          providerTaskId: state.taskId,
          providerTaskRoute: state.route,
          providerStatus: state.status,
          updatedAt: new Date().toISOString(),
        }));
      },
      onInternalMetadataUpdate: async (metadata, providerState) => {
        await queueInterimSave((current) => ({
          ...current,
          internalMetadata: metadata,
          ...(providerState ? {
            providerTaskId: providerState.taskId,
            providerTaskRoute: providerState.route,
            providerStatus: providerState.status,
          } : {}),
          updatedAt: new Date().toISOString(),
        }));
        if (nodeRun.status === "cancelled" && metadata.imageEach) throw new Error("Canvas run cancelled.");
        const state = canvasNodeImageRequest(nodeRun);
        if (state && nodeRun.status !== "cancelled") await saveCanvasRunImageRequestInDb(run.id, state);
      },
    });
    await interimSave;
    executionReceipt = {
      ...nodeRun, outputs: result.outputs,
      internalMetadata: result.internalMetadata || nodeRun.internalMetadata,
      providerTaskId: result.providerTaskId || nodeRun.providerTaskId,
      providerTaskRoute: result.providerTaskRoute || nodeRun.providerTaskRoute,
      providerStatus: result.providerStatus || nodeRun.providerStatus,
    };
    await saveCancelledCanvasNodeReceiptInDb(executionReceipt);
    signal?.throwIfAborted();
    const endedAt = new Date().toISOString();
    nodeRun = await saveCanvasNodeRunToDb({
      ...nodeRun,
      status: result.pending ? "running" : result.failure ? "failed" : result.partial ? "partial" : "completed",
      error: result.failure,
      inputs: result.resolvedInputs || (resumableNodeRun ? nodeRun.inputs : inputs),
      outputs: result.outputs,
      internalMetadata: result.internalMetadata,
      providerTaskId: result.providerTaskId || nodeRun.providerTaskId,
      providerTaskRoute: result.providerTaskRoute || nodeRun.providerTaskRoute,
      providerStatus: result.providerStatus || nodeRun.providerStatus,
      waitReason: result.pending ? result.waitReason : undefined,
      imageRequest: result.pending || result.failure ? nodeRun.imageRequest : undefined,
      inputFingerprint: fingerprintCanvasNodeExecution(node, inputs),
      updatedAt: endedAt,
      ...(result.pending ? {} : { completedAt: endedAt }),
    });
    if (nodeRun.status === "cancelled") await saveCancelledCanvasNodeReceiptInDb(executionReceipt);
  } catch (error) {
    await interimSave;
    if (executionReceipt) await saveCancelledCanvasNodeReceiptInDb(executionReceipt);
    const endedAt = new Date().toISOString();
    const cancelled = signal?.aborted || Boolean((await getCanvasRunFromDb(run.id))?.cancelRequestedAt);
    if (!cancelled && error instanceof CanvasImageSubmissionError && error.state.status === "retry_wait") {
      nodeRun = await saveCanvasNodeRunToDb({ ...nodeRun, status: "running", imageRequest: error.state, waitReason: error.message, updatedAt: endedAt });
      return { nodeId: node.id, nodeRun };
    }
    if (!cancelled && !(error instanceof CanvasImageSubmissionError) && nodeRun.imageRequest?.status !== "failed"
      && isImageNetworkUnavailableError(error) && (node.type === "model.gpt-image" || node.type === "model.gpt-image-each")) {
      nodeRun = await saveCanvasNodeRunToDb({
        ...nodeRun,
        status: "running",
        error: undefined,
        waitReason: IMAGE_NETWORK_WAIT_REASON,
        providerStatus: nodeRun.providerStatus || "waiting_for_network",
        updatedAt: endedAt,
        completedAt: undefined,
      });
      return { nodeId: node.id, nodeRun };
    }
    const imageRequest = nodeRun.providerTaskId ? nodeRun.imageRequest : resumeCanvasImageRequest(nodeRun.imageRequest);
    nodeRun = await saveCanvasNodeRunToDb({
      ...nodeRun,
      status: cancelled ? "cancelled" : error instanceof CanvasNeedsConfigError ? "needs_config" : "failed",
      error: imageRequest?.status === "uncertain" ? new CanvasImageSubmissionError(imageRequest).message : error instanceof Error ? error.message : "Canvas node failed",
      imageRequest,
      imageRequestHistory: imageRequest?.clientRequestId && imageRequest !== nodeRun.imageRequest
        ? recordCanvasImageRequest(nodeRun.imageRequestHistory, imageRequest) : nodeRun.imageRequestHistory,
      waitReason: undefined,
      updatedAt: endedAt,
      completedAt: endedAt,
    });
  }
  return { nodeId: node.id, nodeRun };
}

async function finishCancelledRun(run: CanvasRun, pending: Set<string>, latest: Map<string, CanvasNodeRun>) {
  for (const nodeId of pending) {
    const node = findNode(run.graphSnapshot.nodes, nodeId);
    const nodeRun = await saveTerminalNodeRun(run, node, latest, "cancelled", {}, "Run cancelled before this node started.");
    latest.set(nodeId, nodeRun);
  }
  const now = new Date().toISOString();
  return saveCanvasRunToDb({ ...run, status: "cancelled", updatedAt: now, completedAt: now });
}

async function saveTerminalNodeRun(
  run: CanvasRun,
  node: CanvasNode,
  latest: Map<string, CanvasNodeRun>,
  status: CanvasNodeRunStatus,
  outputs: Record<string, CanvasArtifact>,
  error?: string,
  inputs: Record<string, CanvasArtifact[]> = {},
) {
  const now = new Date().toISOString();
  const previous = status === "cancelled" ? latest.get(node.id) : undefined;
  return saveCanvasNodeRunToDb({
    id: `canvas-node-run-${randomUUID()}`,
    runId: run.id,
    nodeId: node.id,
    nodeType: node.type,
    attempt: (latest.get(node.id)?.attempt || 0) + 1,
    status,
    inputs,
    outputs,
    ...(previous ? {
      inputs: previous.inputs,
      internalMetadata: previous.internalMetadata,
      providerTaskId: previous.providerTaskId,
      providerTaskRoute: previous.providerTaskRoute,
      providerStatus: previous.providerStatus,
    } : {}),
    ...(error ? { error } : {}),
    createdAt: now,
    updatedAt: now,
    completedAt: now,
  });
}

/** A selected matched-reference path is mandatory even when a consumer's image port is optional. */
function matchedReferenceBlocker(graph: CanvasGraph, node: CanvasNode, latest: Map<string, CanvasNodeRun>, outputs: Map<string, Record<string, CanvasArtifact>>): string | undefined {
  if (node.frozenOutputs || !graph.nodes.some((item) => item.type === "utility.reference-match" || item.iteration?.graph.nodes.some((child) => child.type === "utility.reference-match"))) return undefined;
  if (node.type === "utility.reference-match") {
    for (const edge of graph.edges.filter((item) => item.target === node.id)) {
      const artifact = outputs.get(edge.source)?.[edge.sourcePort];
      if (!artifact || (edge.targetPort === "image" && (artifact.kind !== "images" || !artifact.items.length))) {
        return "AI 参考图匹配：已连接的原图或文字要求没有可用结果，请先修复上游。";
      }
    }
  }
  const nodes = new Map(graph.nodes.map((item) => [item.id, item]));
  const regionUsesMatch = (region: CanvasNode, port: string) => {
    if (!region.iteration || region.frozenOutputs || getCanvasNodeExecutionMode(region) !== "enabled") return false;
    const selector = region.iteration.outputs[port as "text" | "images"];
    if (!selector) return false;
    const seen = new Set<string>();
    const trace = (id: string, output: string): boolean => {
      const key = `${id}:${output}`;
      if (seen.has(key)) return false;
      seen.add(key);
      const inner = region.iteration!.graph.nodes.find((item) => item.id === id);
      if (!inner || getCanvasNodeExecutionMode(inner) === "disabled") return false;
      if (inner.type === "utility.reference-match") return output === "images";
      let edges = region.iteration!.graph.edges.filter((edge) => edge.target === id);
      if (inner.type === "utility.switch-any" && !edges.some((edge) => edge.targetPort === "index")) edges = edges.filter((edge) => edge.targetPort === `value${parseCanvasSwitchIndex(inner.config.index)}`);
      return edges.some((edge) => trace(edge.source, edge.sourcePort));
    };
    return trace(selector.nodeId, selector.outputPort);
  };
  const visited = new Set<string>();
  const visit = (current: CanvasNode, outputPort?: string): string | undefined => {
    const key = `${current.id}:${outputPort || ""}`;
    if (visited.has(key) || current.frozenOutputs || getCanvasNodeExecutionMode(current) === "disabled") return undefined;
    visited.add(key);
    let incoming = graph.edges.filter((edge) => edge.target === current.id);
    if (current.type === "utility.switch-any") {
      const input = collectInputs(graph.edges, current.id, outputs, false, true);
      const connected = input.index;
      const index = parseCanvasSwitchIndex(connected?.length === 1 && connected[0].kind === "text" ? connected[0].value : Object.hasOwn(input, "index") ? undefined : current.config.index);
      incoming = incoming.filter((edge) => edge.targetPort === "index" || edge.targetPort === `value${index}`);
    } else if (outputPort && getCanvasNodeExecutionMode(current) === "bypass") {
      const routing = getCanvasBypassRouting(current, incoming.map((edge) => edge.targetPort));
      const ports = new Set(routing.routes.filter((route) => route.outputPort === outputPort).flatMap((route) => route.inputPorts));
      incoming = incoming.filter((edge) => ports.has(edge.targetPort));
    }
    for (const edge of incoming) {
      const source = nodes.get(edge.source);
      if (!source || getCanvasNodeExecutionMode(source) === "disabled") continue;
      if (regionUsesMatch(source, edge.sourcePort)) {
        const artifact = outputs.get(source.id)?.[edge.sourcePort];
        if (!artifact || (artifact.kind === "images" && !artifact.items.length)) {
          return `依赖的逐图区域「${source.label?.trim() || source.id}」未提供匹配参考，已阻止下游执行。${latest.get(source.id)?.error || "请先修复区域内的匹配结果。"}`;
        }
      }
      if (source.type === "utility.reference-match") {
        if (edge.sourcePort !== "images") continue;
        const artifact = outputs.get(source.id)?.images;
        if (artifact?.kind !== "images" || !artifact.items.length) {
          const detail = latest.get(source.id)?.error;
          return `依赖的 AI 参考图匹配「${source.label?.trim() || source.id}」未成功，已阻止下游执行。${detail || "请先运行或修复匹配节点。"}`;
        }
      }
      const blocker = visit(source, edge.sourcePort);
      if (blocker) return blocker;
    }
    return undefined;
  };
  return visit(node);
}

function connectedImageReferenceBlocker(graph: CanvasGraph, node: CanvasNode, latest: Map<string, CanvasNodeRun>, outputs: Map<string, Record<string, CanvasArtifact>>): string | undefined {
  const definition = getCanvasNodeDefinition(node.type, node.version);
  if (node.frozenOutputs || getCanvasNodeExecutionMode(node) !== "enabled"
    || (definition?.capability !== "image_model" && node.type !== "utility.image-iterate")) return undefined;
  const nodes = new Map(graph.nodes.map((item) => [item.id, item]));
  const visited = new Set<string>();
  const visit = (current: CanvasNode, outputPort?: string): string | undefined => {
    const key = `${current.id}:${outputPort || ""}`;
    if (current.frozenOutputs || visited.has(key)) return undefined;
    visited.add(key);
    const currentDefinition = getCanvasNodeDefinition(current.type, current.version);
    let incoming = graph.edges.filter((edge) => edge.target === current.id);
    if (current.type === "utility.switch-any") {
      const input = collectInputs(graph.edges, current.id, outputs, false, true);
      const selection = resolveCanvasSwitchValue(current, input);
      if (selection.error) return selection.error;
      const connected = input.index;
      const index = parseCanvasSwitchIndex(connected?.length === 1 && connected[0].kind === "text" ? connected[0].value : current.config.index);
      incoming = incoming.filter((edge) => edge.targetPort === `value${index}`);
    } else if (outputPort && getCanvasNodeExecutionMode(current) === "bypass") {
      const routing = getCanvasBypassRouting(current, incoming.map((edge) => edge.targetPort));
      const ports = new Set(routing.routes.filter((route) => route.outputPort === outputPort).flatMap((route) => route.inputPorts));
      incoming = incoming.filter((edge) => ports.has(edge.targetPort));
    } else {
      incoming = incoming.filter((edge) => currentDefinition?.inputs.some((port) => port.id === edge.targetPort && port.kind === "images"));
    }
    for (const edge of incoming) {
      const source = nodes.get(edge.source);
      if (source && getCanvasNodeExecutionMode(source) === "disabled") continue;
      const artifact = outputs.get(edge.source)?.[edge.sourcePort];
      if (!artifact || artifact.kind !== "images" || !artifact.items.length || artifact.items.some((item) => !item.url?.trim())) {
        const sourceLabel = source?.label?.trim() || (source && getCanvasNodeDefinition(source.type, source.version)?.label) || edge.source;
        return `参考图未准备好：来自「${sourceLabel}」的输入 ${edge.targetPort} 缺少有效图片，已停止生图。请先修复该参考图后重试。${latest.get(edge.source)?.error || ""}`;
      }
      if (source && !source.frozenOutputs && source.type !== "utility.image-iterate"
        && (getCanvasNodeDefinition(source.type, source.version)?.category === "utility" || getCanvasNodeExecutionMode(source) === "bypass")) {
        const blocker = visit(source, edge.sourcePort);
        if (blocker) return blocker;
      }
    }
    return undefined;
  };
  return visit(node);
}

function collectInputs(edges: CanvasEdge[], targetNodeId: string, outputs: Map<string, Record<string, CanvasArtifact>>, compose = false, switchAny = false) {
  const result: Record<string, CanvasArtifact[]> = {};
  for (const edge of edges.filter((item) => item.target === targetNodeId)) {
    if (switchAny && edge.targetPort === "index") result.index ||= [];
    const artifact = outputs.get(edge.source)?.[edge.sourcePort];
    if (artifact) (result[edge.targetPort] ||= []).push(compose ? bindComposeInput(artifact, edge.source, edge.sourcePort) : artifact);
  }
  return result;
}

function missingRequiredInput(node: CanvasNode, inputs: Record<string, CanvasArtifact[]>) {
  const requiredInputs = getCanvasRequiredInputPorts(node, Object.keys(inputs).filter((id) => inputs[id].length || (node.type === "utility.switch-any" && id === "index")));
  return requiredInputs?.find((input) => !(inputs[input.id] || []).length)?.label;
}

function resolveBypassOutputs(node: CanvasNode, inputs: Record<string, CanvasArtifact[]>): Record<string, CanvasArtifact> | undefined {
  if (node.type === "utility.switch-any") {
    const selection = resolveCanvasSwitchValue(node, inputs);
    if (selection.error !== undefined) throw new Error(selection.error);
    return { value: selection.artifact };
  }
  const definition = getCanvasNodeDefinition(node.type, node.version);
  const bypass = definition?.bypass;
  if (!definition) return undefined;
  if (!bypass) {
    const routing = getCanvasBypassRouting(node, Object.keys(inputs).filter((id) => inputs[id].length));
    if (routing.error) return undefined;
    const outputs: Record<string, CanvasArtifact> = {};
    for (const route of routing.routes) {
      const values = route.inputPorts.flatMap((id) => inputs[id] || []);
      const artifact = mergeArtifacts(values);
      const output = definition.outputs.find((port) => port.id === route.outputPort);
      if (!artifact || artifact.kind !== output?.kind) return undefined;
      outputs[route.outputPort] = structuredClone(artifact);
    }
    return outputs;
  }
  if (node.type === "model.wonder-image") {
    const items = resolveCanvasWonderImageReferences(node, inputs);
    return items.length ? { images: { kind: "images", items } } : undefined;
  }
  const artifact = mergeArtifacts(node.type === "model.gpt-image" && node.version >= 2
    ? orderedCanvasGptImageInputs(inputs)
    : inputs[bypass.inputPort] || []);
  return artifact && definition.outputs.find((port) => port.id === bypass.outputPort)?.kind === artifact.kind
    ? { [bypass.outputPort]: artifact } : undefined;
}

function bypassFailureMessage(node: CanvasNode, inputs: Record<string, CanvasArtifact[]>) {
  const routing = getCanvasBypassRouting(node, Object.keys(inputs).filter((id) => inputs[id].length));
  const label = node.label?.trim() || getCanvasNodeDefinition(node.type, node.version)?.label || node.type;
  return routing.error || `${label} (${node.id}) cannot bypass output ${routing.routes.map((route) => route.outputPort).join(", ")}: missing or incompatible upstream data.`;
}

function mergeArtifacts(artifacts: CanvasArtifact[]): CanvasArtifact | undefined {
  const first = artifacts[0];
  if (!first || artifacts.some((artifact) => artifact.kind !== first.kind)) return undefined;
  if (first.kind === "text") {
    return { kind: "text", value: artifacts.map((artifact) => artifact.kind === "text" ? artifact.value : "").filter(Boolean).join("\n\n") };
  }
  if (first.kind === "images") {
    const imageArtifacts = artifacts.filter((artifact): artifact is Extract<CanvasArtifact, { kind: "images" }> => artifact.kind === "images");
    const imageBatch = mergeCanvasImageBatchSummaries(imageArtifacts.map((artifact) => artifact.imageBatch));
    return {
      kind: "images",
      items: imageArtifacts.flatMap((artifact) => artifact.items),
      ...(imageBatch ? { imageBatch } : {}),
    };
  }
  if (first.kind === "videos") {
    return { kind: "videos", items: artifacts.flatMap((artifact) => artifact.kind === "videos" ? artifact.items : []) };
  }
  if (first.kind === "audios") {
    return { kind: "audios", items: artifacts.flatMap((artifact) => artifact.kind === "audios" ? artifact.items : []) };
  }
  return artifacts.length === 1 ? structuredClone(first) : undefined;
}

function fingerprintCanvasNodeExecution(node: CanvasNode, inputs: Record<string, CanvasArtifact[]>) {
  const value = {
    node: { id: node.id, type: node.type, version: node.version, config: node.config, executionMode: getCanvasNodeExecutionMode(node), ...(node.iteration ? { iteration: canvasIterationExecutionDefinition(node.iteration) } : {}) },
    inputs: normalizeFingerprintInputs(node, inputs),
  };
  return createHash("sha256").update(stableSerialize(value)).digest("hex");
}

function normalizeFingerprintInputs(node: CanvasNode, inputs: Record<string, CanvasArtifact[]>) {
  const directReferences = node.type === "model.gpt-image" && node.version >= 2
    ? new Set(normalizeUrlList(node.config.referenceUrls))
    : new Set<string>();
  const result: Record<string, CanvasArtifact[]> = {};
  for (const [port, artifacts] of Object.entries(inputs)) {
    const textValues: string[] = [];
    const imageItems: Extract<CanvasArtifact, { kind: "images" }>["items"] = [];
    const videoItems: Extract<CanvasArtifact, { kind: "videos" }>["items"] = [];
    const passthrough: CanvasArtifact[] = [];
    for (const artifact of artifacts) {
      if (artifact.kind === "text" && artifact.value.trim()) textValues.push(artifact.value);
      if (artifact.kind === "images") {
        const items = artifact.items.filter((item) => !(port === "references" && directReferences.has(item.url)));
        imageItems.push(...items);
      }
      if (artifact.kind === "videos") videoItems.push(...artifact.items);
      if (artifact.kind === "socialPost" || artifact.kind === "publishJobRef") passthrough.push(artifact);
    }
    const normalized: CanvasArtifact[] = [
      ...(textValues.length ? [{ kind: "text" as const, value: textValues.join("\n\n") }] : []),
      ...(imageItems.length ? [{ kind: "images" as const, items: imageItems }] : []),
      ...(videoItems.length ? [{ kind: "videos" as const, items: videoItems }] : []),
      ...passthrough,
    ];
    if (normalized.length) result[port] = normalized;
  }
  return result;
}

function stableSerialize(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableSerialize).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.entries(value as Record<string, unknown>).sort(([left], [right]) => left.localeCompare(right))
      .map(([key, item]) => `${JSON.stringify(key)}:${stableSerialize(item)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

function dependencies(edges: CanvasEdge[], nodeId: string) {
  return Array.from(new Set(edges.filter((edge) => edge.target === nodeId).map((edge) => edge.source)));
}

function latestNodeRuns(nodeRuns: CanvasNodeRun[]) {
  const latest = new Map<string, CanvasNodeRun>();
  for (const nodeRun of nodeRuns) {
    const previous = latest.get(nodeRun.nodeId);
    if (!previous || nodeRun.attempt > previous.attempt) latest.set(nodeRun.nodeId, nodeRun);
  }
  return latest;
}

function findNode(nodes: CanvasNode[], nodeId: string) {
  const node = nodes.find((item) => item.id === nodeId);
  if (!node) throw new Error(`Canvas node ${nodeId} was not found in the run snapshot.`);
  return node;
}

function isFailure(status?: CanvasNodeRunStatus) {
  return status === "failed" || status === "blocked" || status === "needs_config" || status === "cancelled";
}

function isOutputStatus(status?: CanvasNodeRunStatus) {
  return status === "completed" || status === "partial" || status === "reused" || status === "bypassed";
}

function mergeCanvasImageBatchSummaries(values: Array<Extract<CanvasArtifact, { kind: "images" }>["imageBatch"]>) {
  const batches = values.filter((value): value is NonNullable<typeof value> => Boolean(value));
  if (!batches.length) return undefined;
  let offset = 0;
  const failedIndices: number[] = [];
  for (const batch of batches) {
    failedIndices.push(...batch.failedIndices.map((index) => index + offset));
    offset += batch.total;
  }
  const total = batches.reduce((sum, batch) => sum + batch.total, 0);
  const succeeded = batches.reduce((sum, batch) => sum + batch.succeeded, 0);
  const failed = batches.reduce((sum, batch) => sum + batch.failed, 0);
  return { status: failed ? "partial" as const : "completed" as const, total, succeeded, failed, failedIndices };
}

function isSuccessfulNodeStatus(status?: CanvasNodeRunStatus) {
  return isOutputStatus(status) || status === "disabled";
}

function isTerminalNodeStatus(status?: CanvasNodeRunStatus) {
  return isSuccessfulNodeStatus(status) || isFailure(status);
}

function sameStringSet(left: string[], right: string[]) {
  const a = Array.from(new Set(left)).sort();
  const b = Array.from(new Set(right)).sort();
  return a.length === b.length && a.every((value, index) => value === b[index]);
}
