"use client";

import Image from "next/image";
import { useEffect, useRef, useState } from "react";
import { getCanvasNodeDefinition, resolveCanvasBatchBindingNode } from "@/lib/canvas/registry";
import { effectiveScheduleParameters, scheduleImageExcluded, scheduleImageKey, scheduleNodeKey, scheduleParameterEnabled, scheduleParameterImages, scheduleStoredImages } from "@/lib/canvas/schedule-activation";
import type { CanvasGraph, CanvasNode, CanvasScheduleInputControl, CanvasScheduleParameter, CanvasScheduleV2Definition } from "@/lib/canvas/types";
import type { LibraryAssetPage } from "@/lib/types";
import "./activation.css";

type ImageChoice = { id?: string; url: string; name?: string };

export function ScheduleActivationEditor({ graph, definition, disabled = false, onChange }: {
  graph: CanvasGraph; definition: CanvasScheduleV2Definition; disabled?: boolean;
  onChange: (definition: CanvasScheduleV2Definition) => void;
}) {
  const [filter, setFilter] = useState("all");
  const activeIds = new Set(effectiveScheduleParameters(graph, definition).map((parameter) => parameter.id));
  const enabled = activeIds.size;
  const patch = (values: Partial<CanvasScheduleV2Definition>) => onChange({ ...definition, ...values });
  const controlKey = (control: CanvasScheduleInputControl) => `${scheduleNodeKey(control)}:${control.edgeId ?? ""}`;
  const updateControl = (control: CanvasScheduleInputControl) => patch({ inputControls: [...(definition.inputControls || []).filter((item) => controlKey(item) !== controlKey(control)), control] });
  const entries: Array<{ node: CanvasNode; scope: CanvasGraph; target: { nodeId: string; innerNodeId?: string } }> = graph.nodes.flatMap((node) => [
    { node, scope: graph, target: { nodeId: node.id } },
    ...(node.iteration ? node.iteration.graph.nodes.map((inner) => ({ node: inner, scope: node.iteration!.graph, target: { nodeId: node.id, innerNodeId: inner.id } })) : []),
  ]);
  return <section className="schedule-activation" aria-label="本任务输入开关">
    <header><strong>本任务输入开关</strong><span>启用 {enabled} 项 · 停用 {definition.parameters.length - enabled} 项</span>
      <label>查看<select aria-label="筛选输入状态" value={filter} onChange={(event) => setFilter(event.target.value)}><option value="all">全部</option><option value="on">启用</option><option value="off">停用</option></select></label></header>
    <p>开关仅影响本任务，关闭后保留配置，可随时恢复。</p>
    <fieldset disabled={disabled}>
      {definition.parameters.filter((parameter) => filter === "all" || activeIds.has(parameter.id) === (filter === "on")).map((parameter) => {
        const node = resolveCanvasBatchBindingNode(graph, parameter.binding);
        const input = node && getCanvasNodeDefinition(node.type, node.version)?.category === "input";
        const active = activeIds.has(parameter.id);
        const update = (values: Partial<CanvasScheduleParameter>) => patch({ parameters: definition.parameters.map((item) => item.id === parameter.id ? { ...item, ...values } : item) });
        return <div key={parameter.id} className={`schedule-activation-row ${active ? "" : "is-off"}`}>
          <label className="schedule-activation-toggle"><input type="checkbox" aria-label={`${input ? "启用输入" : "使用批量覆盖"} ${parameter.name}`} checked={parameter.enabled !== false} onChange={(event) => update({ enabled: event.target.checked })} /><strong>{parameter.name}</strong><span>{input ? (active ? "输入已启用" : scheduleParameterEnabled(parameter) ? "连接已关闭，不参与组合" : "本任务停止供给") : (active ? "使用批量覆盖" : "沿用画布配置")}</span></label>
          {parameter.enabled === false ? <details><summary>查看已保留的配置</summary><p>{node?.label || node?.id || "原绑定位置暂不可用"} · {parameter.scope === "main" ? "每组内容" : "组内结果"} · {({ fixed: "固定使用", each: "逐项生成", random: "随机选取" })[parameter.expansion]}</p>{parameter.source.mode === "fixed" || parameter.source.mode === "manual-list" ? <p>{parameter.source.values.filter((value) => typeof value !== "object").map(String).join(" / ")}</p> : <p>来源设置已保留，重新启用后可继续编辑。</p>}</details> : null}
          {(parameter.valueType === "image" || parameter.valueType === "image-group") ? <ParameterImageChoices key={`${parameter.id}:${JSON.stringify(parameter.source)}`} parameter={parameter} disabled={parameter.enabled === false} onChange={(excludedImageKeys) => update({ excludedImageKeys })} /> : null}
        </div>;
      })}
      <details className="schedule-activation-connections"><summary>参考图连接与画布内图片</summary>
        {entries.map(({ node, scope, target }) => {
          const imageEdges = scope.edges.filter((edge) => edge.target === node.id && (edge.targetPort === "references" || /^image_\d+$/.test(edge.targetPort)));
          const images = scheduleStoredImages(node);
          if (!imageEdges.length && !images.length) return null;
          const name = node.label || getCanvasNodeDefinition(node.type, node.version)?.label || node.id;
          const ownControl = definition.inputControls?.find((item) => !item.edgeId && scheduleNodeKey(item) === scheduleNodeKey(target));
          const bound = definition.parameters.find((parameter) => scheduleNodeKey(parameter.binding) === scheduleNodeKey(target));
          return <div className="schedule-activation-row" key={scheduleNodeKey(target)}><strong>{target.innerNodeId ? "逐图内层 / " : ""}{name}</strong>
            {images.length && (!bound || node.type.startsWith("model.")) ? <ImageChoices images={images} excluded={ownControl?.excludedImageKeys || []} onChange={(excludedImageKeys) => updateControl({ ...target, ...ownControl, excludedImageKeys })} /> : null}
            {!node.type.startsWith("model.") && !bound ? <label className="schedule-activation-toggle"><input type="checkbox" checked={ownControl?.enabled !== false} aria-label={`启用画布输入 ${name}`} onChange={(event) => updateControl({ ...target, ...ownControl, enabled: event.target.checked })} />启用此输入 <small>{scope.edges.filter((edge) => edge.source === node.id).map((edge) => `${scope.nodes.find((item) => item.id === edge.target)?.label || edge.target} / ${edge.targetPort}`).join("、")}</small></label> : null}
            {imageEdges.map((edge) => {
              const control = definition.inputControls?.find((item) => item.edgeId === edge.id && scheduleNodeKey(item) === scheduleNodeKey(target));
              const source = scope.nodes.find((item) => item.id === edge.source);
              const sourceParameter = source && definition.parameters.find((parameter) => (parameter.binding.innerNodeId ?? parameter.binding.nodeId) === source.id && (target.innerNodeId ? parameter.binding.nodeId === target.nodeId : !parameter.binding.innerNodeId));
              const choices = source ? (sourceParameter ? scheduleParameterImages(sourceParameter) : undefined) || scheduleStoredImages(source) : [];
              return <div className={control?.enabled === false ? "is-off" : ""} key={edge.id}><label className="schedule-activation-toggle"><input type="checkbox" aria-label={`使用参考图 ${name} ${edge.targetPort}`} checked={control?.enabled !== false} onChange={(event) => updateControl({ ...target, ...control, edgeId: edge.id, enabled: event.target.checked })} />{edge.targetPort} · {source?.label || edge.source}</label>
                {choices.length ? <ImageChoices disabled={control?.enabled === false} images={choices} excluded={control?.excludedImageKeys || []} onChange={(excludedImageKeys) => updateControl({ ...target, ...control, edgeId: edge.id, excludedImageKeys })} /> : null}
              </div>;
            })}
            {node.type === "model.gpt-image" ? <label className="schedule-activation-toggle"><input type="checkbox" aria-label={`允许纯文生图 ${name}`} checked={definition.allowTextOnlyNodeKeys?.includes(scheduleNodeKey(target)) || false} onChange={(event) => patch({ allowTextOnlyNodeKeys: [...(definition.allowTextOnlyNodeKeys || []).filter((key) => key !== scheduleNodeKey(target)), ...(event.target.checked ? [scheduleNodeKey(target)] : [])] })} />允许此节点在全部参考图关闭后纯文生图</label> : null}
          </div>;
        })}
      </details>
    </fieldset>
  </section>;
}

function ParameterImageChoices({ parameter, disabled, onChange }: { parameter: CanvasScheduleParameter; disabled: boolean; onChange: (keys: string[]) => void }) {
  const [page, setPage] = useState<{ images: ImageChoice[]; cursor?: string }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  // Filter/source changes remount this component; stale page loads cannot replace the new list.
  const source = parameter.source;
  const images = scheduleParameterImages(parameter) || page?.images || [];
  async function load(cursor?: string) {
    if (source.mode !== "library-filter" || busy) return;
    setBusy(true); setError("");
    try {
      const filter = source.filter;
      const query = new URLSearchParams({ limit: "100", sort: filter.sort || "newest" });
      if (cursor) query.set("cursor", cursor);
      for (const key of ["search", "color", "collectionId", "smartFolderId", "randomSeed"] as const) if (filter[key]) query.set(key, filter[key]!);
      if (filter.includeDescendants === false) query.set("includeDescendants", "false");
      filter.tags.forEach((tag) => query.append("tag", tag));
      const response = await fetch(`/api/library/assets?${query}`);
      const data = await response.json() as LibraryAssetPage & { error?: string };
      if (!response.ok) throw new Error(data.error || "读取图片失败");
      if (mounted.current) setPage((current) => ({ images: [...(cursor ? current?.images || [] : []), ...data.assets.map((asset) => ({ id: asset.id, url: asset.publicUrl, name: asset.name }))], cursor: data.nextCursor }));
    } catch (error) { if (mounted.current) setError(error instanceof Error ? error.message : "读取图片失败"); }
    finally { if (mounted.current) setBusy(false); }
  }
  return <details><summary>逐张图片开关 · 已关闭 {parameter.excludedImageKeys?.length || 0} 张</summary>
    <ImageChoices disabled={disabled} images={images} excluded={parameter.excludedImageKeys || []} onChange={onChange} />
    {source.mode === "library-filter" && source.filter.mode === "random" ? <button type="button" disabled={busy || disabled} onClick={() => void load(page?.cursor)}>{busy ? "读取中…" : !page ? "查看候选图片" : page.cursor ? "加载更多候选图片" : "刷新候选图片"}</button> : null}
    {error ? <p role="alert">{error}</p> : null}
  </details>;
}

function ImageChoices({ images, excluded, onChange, disabled = false }: { images: ImageChoice[]; excluded: string[]; disabled?: boolean; onChange: (keys: string[]) => void }) {
  const unique = images.filter((image, index) => images.findIndex((other) => scheduleImageKey(other) === scheduleImageKey(image)) === index);
  return <div className="schedule-activation-images" aria-label="图片使用状态">{unique.map((image, index) => {
    const off = scheduleImageExcluded(image, excluded);
    return <label key={scheduleImageKey(image)} className={off ? "is-off" : ""}><Image unoptimized width={56} height={56} alt={image.name || `图片 ${index + 1}`} src={image.id ? `/api/library/assets/${encodeURIComponent(image.id)}/thumbnail?variant=square&version=2` : image.url} />
      <span>{image.name || `图片 ${index + 1}`}</span><input type="checkbox" disabled={disabled} checked={!off} aria-label={`使用图片 ${image.name || index + 1}`} onChange={(event) => onChange(event.target.checked ? excluded.filter((key) => key !== scheduleImageKey(image) && key !== `url:${image.url.trim()}`) : [...new Set([...excluded, scheduleImageKey(image)])])} /><small>{off ? "已关闭" : "使用中"}</small>
    </label>;
  })}</div>;
}
