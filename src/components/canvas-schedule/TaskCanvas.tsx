"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { Background, Controls, Handle, Position, ReactFlow, type NodeProps, type Node, type Edge } from "@xyflow/react";
import { ScheduleActivationEditor } from "./ActivationEditor";
import { api, mergeCanvasScheduleWorkbookPaths } from "./shared";
import { applyScheduleActivation, scheduleImageExcluded, scheduleNodeKey, scheduleParameterEnabled, scheduleParameterImages, scheduleStoredImages } from "@/lib/canvas/schedule-activation";
import { getCanvasNodeDefinition, getCanvasVisibleInputPorts } from "@/lib/canvas/registry";
import { getCanvasIterationOutputPorts } from "@/lib/canvas/iteration";
import { batchCanvasHref, editBatchDraft } from "@/lib/canvas/batch-create";
import type { CanvasGraph, CanvasNode, CanvasSchedule, CanvasScheduleV2Definition, CanvasWorkflow } from "@/lib/canvas/types";
import "./task-canvas.css";

type TaskNode = Node<{ node: CanvasNode; disabled: boolean; summary: string; inactivePorts: string[]; connectedPorts: string[] }, "taskNode">;
const nodeTypes = { taskNode: TaskNodeCard };

function TaskNodeCard({ data }: NodeProps<TaskNode>) {
  const definition = getCanvasNodeDefinition(data.node.type, data.node.version);
  return <div className={`task-canvas-node ${data.disabled ? "is-off" : ""}`}>
    <strong>{data.node.label || definition?.label || data.node.id}</strong>
    <small>{data.disabled ? "本任务已关闭" : data.node.executionMode === "bypass" ? "跳过" : "启用"}</small>
    <p>{data.summary}</p>
    <div className="task-canvas-ports"><div>{getCanvasVisibleInputPorts(data.node, data.connectedPorts).map((port, index) => <span key={port.id} className={data.inactivePorts.includes(port.id) ? "task-port-off" : ""}>{port.label}{data.inactivePorts.includes(port.id) ? " · 已关闭" : ""}<Handle type="target" position={Position.Left} id={port.id} style={{ top: 74 + index * 19 }} /></span>)}</div>
      <div>{getCanvasIterationOutputPorts(data.node).map((port, index) => <span key={port.id}>{port.label}<Handle type="source" position={Position.Right} id={port.id} style={{ top: 74 + index * 19 }} /></span>)}</div></div>
  </div>;
}

export function ScheduleTaskCanvas({ scheduleId }: { scheduleId: string }) {
  const [schedule, setSchedule] = useState<CanvasSchedule>();
  const [workflow, setWorkflow] = useState<CanvasWorkflow>();
  const [region, setRegion] = useState("");
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const busyRef = useRef(false);
  const dirtyRef = useRef(false);
  const editable = Boolean(schedule && ["draft", "ready"].includes(schedule.status));
  const adopt = useCallback((value: CanvasSchedule) => { setSchedule(value); setDirty(false); dirtyRef.current = false; }, []);
  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const result = await api<{ schedule: CanvasSchedule }>(`/api/canvas/schedules/${encodeURIComponent(scheduleId)}`, { signal: controller.signal });
        const flow = await api<{ workflow: CanvasWorkflow }>(`/api/canvas/workflows/${encodeURIComponent(result.schedule.workflowId)}`, { signal: controller.signal });
        if (!controller.signal.aborted) { adopt(result.schedule); setWorkflow(flow.workflow); }
      } catch (error) { if (!controller.signal.aborted) setError(error instanceof Error ? error.message : "读取任务失败"); }
    })();
    return () => controller.abort();
  }, [adopt, scheduleId]);
  useEffect(() => {
    const beforeUnload = (event: BeforeUnloadEvent) => { if (dirtyRef.current) event.preventDefault(); };
    const linkGuard = (event: MouseEvent) => { if (event.target instanceof Element && event.target.closest("a[href]") && dirtyRef.current && !window.confirm("本任务开关尚未保存，确定离开吗？")) event.preventDefault(); };
    window.addEventListener("beforeunload", beforeUnload); document.addEventListener("click", linkGuard);
    return () => { window.removeEventListener("beforeunload", beforeUnload); document.removeEventListener("click", linkGuard); };
  }, []);
  const source = schedule?.workflowSourceSnapshot || schedule?.workflowSnapshot || workflow?.graph;
  const definition = schedule?.definition;
  let effective: CanvasGraph | undefined;
  if (source && definition) effective = applyScheduleActivation(source, definition);
  const shownSource = region ? source?.nodes.find((node) => node.id === region)?.iteration?.graph : source;
  const shownEffective = region ? effective?.nodes.find((node) => node.id === region)?.iteration?.graph : effective;
  const nodes: TaskNode[] = (shownSource?.nodes || []).map((node) => {
    const active = shownEffective?.nodes.find((item) => item.id === node.id);
    const parameter = definition?.parameters.find((item) => scheduleNodeKey(item.binding) === scheduleNodeKey(region ? { nodeId: region, innerNodeId: node.id } : { nodeId: node.id }));
    const parameterImages = parameter ? scheduleParameterImages(parameter) : undefined;
    const total = parameterImages?.length ?? scheduleStoredImages(node).length;
    const remaining = parameterImages ? parameterImages.filter((image) => !scheduleImageExcluded(image, parameter?.excludedImageKeys)).length : active ? scheduleStoredImages(active).length : 0;
    const off = active?.executionMode === "disabled";
    const referenceEdges = shownSource?.edges.filter((edge) => edge.target === node.id && (edge.targetPort === "references" || /^image_\d+$/.test(edge.targetPort))) || [];
    const inactivePorts = referenceEdges.filter((edge) => !shownEffective?.edges.some((candidate) => candidate.id === edge.id)).map((edge) => edge.targetPort);
    const input = getCanvasNodeDefinition(node.type, node.version)?.category === "input";
    const summary = [referenceEdges.length ? `启用 ${referenceEdges.length - inactivePorts.length}/${referenceEdges.length} 路参考图` : total ? `启用 ${remaining}/${total} 张图片` : "", parameter && !scheduleParameterEnabled(parameter) ? input ? "配置已保留" : "沿用画布配置" : ""].filter(Boolean).join(" · ");
    return { id: node.id, type: "taskNode", position: node.position, data: { node, disabled: off, inactivePorts, connectedPorts: shownSource?.edges.filter((edge) => edge.target === node.id).map((edge) => edge.targetPort) || [], summary } };
  });
  const edges: Edge[] = (shownSource?.edges || []).map((edge) => {
    const on = shownEffective?.edges.some((item) => item.id === edge.id);
    return { id: edge.id, source: edge.source, target: edge.target, sourceHandle: edge.sourcePort, targetHandle: edge.targetPort,
      label: on ? edge.targetPort : `${edge.targetPort} · 本任务已关闭`, style: { stroke: on ? "var(--accent)" : "#9096a0", strokeWidth: on ? 2 : 1, strokeDasharray: on ? undefined : "5 5" } };
  });
  function change(next: CanvasScheduleV2Definition) {
    if (!schedule || !editable || busyRef.current) return;
    // A saved preview is frozen; edits return to the source workflow before the next preflight.
    setSchedule({ ...editBatchDraft(schedule, { definition: next }), workflowSnapshot: undefined, workflowSourceSnapshot: undefined });
    setDirty(true); dirtyRef.current = true; setNotice(""); setError("");
  }
  async function perform(action: "save" | "duplicate") {
    if (!schedule || busyRef.current) return;
    busyRef.current = true; setBusy(true); setError("");
    try {
      const data = await api<{ schedule: CanvasSchedule }>(`/api/canvas/schedules/${encodeURIComponent(schedule.id)}`, { method: "PATCH", body: JSON.stringify({ action, revision: schedule.revision, name: schedule.name, definition: schedule.definition }) });
      if (action === "duplicate") { window.location.assign(batchCanvasHref(data.schedule.workflowId, data.schedule.id)); return; }
      adopt(mergeCanvasScheduleWorkbookPaths(data.schedule, schedule)); setNotice("本任务开关已保存，请重新预演后启动。");
    } catch (error) { setError(error instanceof Error ? error.message : "保存失败"); }
    finally { busyRef.current = false; setBusy(false); }
  }
  return <main className="task-canvas-shell">
    <header className="task-canvas-toolbar"><strong>当前任务配置{schedule ? ` · ${schedule.name}` : ""}</strong><span>{dirty ? "未保存" : "已保存"}</span>
      {schedule ? <><Link href={`/batch-create?workflowId=${encodeURIComponent(schedule.workflowId)}&scheduleId=${encodeURIComponent(schedule.id)}`}>返回批量调度</Link><Link href={`/canvas?workflowId=${encodeURIComponent(schedule.workflowId)}`}>打开原始画布</Link></> : null}
      <button type="button" disabled={busy || !editable || !dirty} onClick={() => void perform("save")}>保存任务开关</button>
      {!editable && schedule ? <button type="button" disabled={busy} onClick={() => void perform("duplicate")}>复制后编辑</button> : null}
    </header>
    {error ? <p role="alert">{error}</p> : null}{notice ? <p role="status">{notice}</p> : null}
    {source && definition ? <div className="task-canvas-layout"><section className="task-canvas-stage" aria-label="任务无限画布">
      <label className="task-canvas-region">查看画布<select aria-label="查看任务画布层级" value={region} onChange={(event) => setRegion(event.target.value)}><option value="">外层画布</option>{source.nodes.filter((node) => node.iteration).map((node) => <option key={node.id} value={node.id}>{node.label || node.id} · 内层</option>)}</select></label>
      <ReactFlow key={region} nodes={nodes} edges={edges} nodeTypes={nodeTypes} fitView nodesDraggable={false} nodesConnectable={false} minZoom={0.1} maxZoom={2}><Background /><Controls showInteractive={false} /></ReactFlow>
    </section><aside><p>{editable ? "设置下次运行使用的输入；修改后需要重新预演。" : "已启动任务的配置已冻结。复制后可调整下一次运行。"}</p>
      <ScheduleActivationEditor graph={source} definition={definition} disabled={busy || !editable} onChange={change} />
    </aside></div> : !error ? <p>{schedule && !definition ? "旧版任务请返回原始画布，转换为灵活调度后编辑。" : "正在读取任务配置…"}</p> : null}
  </main>;
}
