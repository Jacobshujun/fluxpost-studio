import { getCanvasNodeDefinition, resolveCanvasBatchBindingNode } from "./registry";
import type { CanvasGraph, CanvasNode, CanvasScheduleInputControl, CanvasScheduleParameter, CanvasScheduleParameterValue, CanvasScheduleV2Definition } from "./types";

export function scheduleNodeKey(target: { nodeId: string; innerNodeId?: string }) {
  return JSON.stringify([target.nodeId, target.innerNodeId ?? null]);
}

export function scheduleImageKey(image: { id?: string; url: string }) {
  return image.id ? `id:${image.id}` : `url:${image.url.trim()}`;
}

export function scheduleImageExcluded(image: { id?: string; url: string }, excluded: readonly string[] = []) {
  return excluded.includes(scheduleImageKey(image)) || excluded.includes(`url:${image.url.trim()}`);
}

export function scheduleParameterImages(parameter: CanvasScheduleParameter): Array<{ id?: string; url: string; name?: string }> | undefined {
  const source = parameter.source;
  if (source.mode === "library-filter" && source.filter.mode === "manual") return source.filter.assetIds.map((id) => ({ id, url: "", name: id }));
  if (parameter.valueType !== "image" && parameter.valueType !== "image-group") return undefined;
  if (source.mode !== "fixed" && source.mode !== "manual-list") return undefined;
  return source.values.flatMap((value) => Array.isArray(value) ? value : typeof value === "object" && value && "url" in value ? [value as { id?: string; url: string; name?: string }] : []);
}

export function scheduleParameterEnabled(parameter: CanvasScheduleParameter) {
  if (parameter.enabled === false) return false;
  if (!parameter.excludedImageKeys?.length) return true;
  if (parameter.source.mode === "library-filter" && parameter.source.filter.mode === "manual") {
    const ids = parameter.source.filter.assetIds;
    return !ids.length || ids.some((id) => !parameter.excludedImageKeys!.includes(`id:${id}`));
  }
  if ((parameter.valueType === "image" || parameter.valueType === "image-group") && (parameter.source.mode === "fixed" || parameter.source.mode === "manual-list")) {
    return !parameter.source.values.length || filterScheduleImageValues(parameter, parameter.source.values).length > 0;
  }
  return true;
}

export function effectiveScheduleParameters(graph: CanvasGraph, definition: CanvasScheduleV2Definition) {
  const controls = definition.inputControls || [];
  return definition.parameters.map((parameter) => {
    if (parameter.valueType !== "image" && parameter.valueType !== "image-group") return parameter;
    const node = resolveCanvasBatchBindingNode(graph, parameter.binding);
    const scope = scheduleControlGraph(graph, parameter.binding);
    const nodeKeys = controls.find((control) => !control.edgeId && scheduleNodeKey(control) === scheduleNodeKey(parameter.binding))?.excludedImageKeys || [];
    const outgoing = scope?.edges.filter((edge) => edge.source === node?.id && !controls.some((control) => control.edgeId === edge.id && control.enabled === false
      && (control.innerNodeId ?? control.nodeId) === edge.target && (parameter.binding.innerNodeId ? control.nodeId === parameter.binding.nodeId : !control.innerNodeId))) || [];
    const edgeKeys = outgoing.map((edge) => controls.find((control) => control.edgeId === edge.id && (control.innerNodeId ?? control.nodeId) === edge.target
      && (parameter.binding.innerNodeId ? control.nodeId === parameter.binding.nodeId : !control.innerNodeId))?.excludedImageKeys || []);
    const commonKeys = edgeKeys.length ? edgeKeys[0].filter((key) => edgeKeys.every((keys) => keys.includes(key))) : [];
    if (!nodeKeys.length && !commonKeys.length) return parameter;
    return { ...parameter, excludedImageKeys: [...new Set([...(parameter.excludedImageKeys || []), ...nodeKeys, ...commonKeys])] };
  }).filter((parameter) => {
    if (!scheduleParameterEnabled(parameter)) return false;
    const scope = scheduleControlGraph(graph, parameter.binding);
    const node = resolveCanvasBatchBindingNode(graph, parameter.binding);
    if (!scope || !node) return true; // Normal binding validation owns this error.
    if (controls.some((control) => !control.edgeId && control.enabled === false && scheduleNodeKey(control) === scheduleNodeKey(parameter.binding))) return false;
    if (getCanvasNodeDefinition(node.type, node.version)?.category !== "input") return true;
    const outgoing = scope.edges.filter((edge) => edge.source === node.id);
    return !outgoing.length || outgoing.some((edge) => !controls.some((control) => control.edgeId === edge.id && control.enabled === false
      && (control.innerNodeId ?? control.nodeId) === edge.target && (parameter.binding.innerNodeId ? control.nodeId === parameter.binding.nodeId : !control.innerNodeId)));
  });
}

export function filterScheduleImageValues(parameter: CanvasScheduleParameter, values: CanvasScheduleParameterValue[]) {
  if (!parameter.excludedImageKeys?.length || (parameter.valueType !== "image" && parameter.valueType !== "image-group")) return values;
  const kept = (value: CanvasScheduleParameterValue): boolean => typeof value === "object" && value !== null && !Array.isArray(value) && "url" in value
    ? !scheduleImageExcluded(value as { id?: string; url: string }, parameter.excludedImageKeys) : true;
  return values.flatMap<CanvasScheduleParameterValue>((value) => {
    if (!Array.isArray(value)) return kept(value) ? [value] : [];
    const images = value.filter(kept);
    return images.length ? [images] : [];
  });
}

export function scheduleStoredImages(node: CanvasNode) {
  const field = node.type.startsWith("model.") ? "referenceUrls" : "urls";
  const urls = Array.isArray(node.config[field]) ? node.config[field].filter((value): value is string => typeof value === "string" && Boolean(value.trim())) : [];
  const ids = node.type === "input.library-images" && Array.isArray(node.config.assetIds) ? node.config.assetIds : Array.isArray(node.config.scheduleImageIds) ? node.config.scheduleImageIds : [];
  return urls.map((url, index) => ({ url, ...(typeof ids[index] === "string" ? { id: ids[index] as string } : {}) }));
}

export function scheduleControlGraph(graph: CanvasGraph, control: { nodeId: string; innerNodeId?: string }) {
  return control.innerNodeId === undefined ? graph : graph.nodes.find((node) => node.id === control.nodeId)?.iteration?.graph;
}

/** Pure overlay. Never feed this graph into the source workflow's save endpoint. */
export function applyScheduleActivation(source: CanvasGraph, definition: CanvasScheduleV2Definition): CanvasGraph {
  const graph = structuredClone(source);
  if (!definition.inputControls?.length && !definition.parameters.some((parameter) => !scheduleParameterEnabled(parameter))) return graph;
  const activeIds = new Set(effectiveScheduleParameters(source, definition).map((parameter) => parameter.id));
  for (const parameter of definition.parameters) {
    if (activeIds.has(parameter.id)) continue;
    const node = resolveCanvasBatchBindingNode(graph, parameter.binding);
    if (!node || getCanvasNodeDefinition(node.type, node.version)?.category !== "input") continue;
    const otherActive = definition.parameters.some((other) => other.id !== parameter.id && activeIds.has(other.id) && scheduleNodeKey(other.binding) === scheduleNodeKey(parameter.binding));
    if (node.type === "input.competitor-workbook" && otherActive) {
      const port = ({ rowTitle: "title", rowBody: "body", cardText: "card" } as Record<string, string>)[parameter.binding.fieldKey];
      const scope = scheduleControlGraph(graph, parameter.binding);
      if (port && scope) scope.edges = scope.edges.filter((edge) => edge.source !== node.id || edge.sourcePort !== port);
    } else node.executionMode = "disabled";
  }
  for (const control of definition.inputControls || []) {
    const scope = scheduleControlGraph(graph, control);
    if (!scope) continue; // A stale disabled control can be retained after a workflow edit.
    if (control.edgeId) {
      const edge = scope.edges.find((edge) => edge.id === control.edgeId && edge.target === (control.innerNodeId ?? control.nodeId));
      if (!edge) continue;
      if (control.enabled === false) { scope.edges = scope.edges.filter((candidate) => candidate !== edge); continue; }
      const upstream = scope.nodes.find((node) => node.id === edge.source);
      if (!upstream || !control.excludedImageKeys?.length) continue;
      const images = scheduleStoredImages(upstream);
      if (!["input.images", "input.library-images"].includes(upstream.type)) continue;
      const remaining = images.filter((image) => !scheduleImageExcluded(image, control.excludedImageKeys));
      const hasInjectedSource = definition.parameters.some((parameter) => activeIds.has(parameter.id) && (parameter.binding.innerNodeId ?? parameter.binding.nodeId) === upstream.id
        && (control.innerNodeId ? parameter.binding.nodeId === control.nodeId : !parameter.binding.innerNodeId));
      if (!remaining.length && !hasInjectedSource) { scope.edges = scope.edges.filter((candidate) => candidate !== edge); continue; }
      const clone = structuredClone(upstream);
      clone.id = `schedule-input-${edge.id}`;
      clone.type = "input.images";
      clone.config = { urls: remaining.map((image) => image.url), scheduleImageIds: remaining.map((image) => image.id || ""), scheduleSourceNodeId: upstream.id, scheduleExcludedImageKeys: control.excludedImageKeys };
      scope.nodes.push(clone);
      edge.source = clone.id;
    } else {
      const node = scope.nodes.find((node) => node.id === (control.innerNodeId ?? control.nodeId));
      if (!node) continue;
      if (control.enabled === false) node.executionMode = "disabled";
      if (control.excludedImageKeys?.length) {
        node.config.scheduleExcludedImageKeys = control.excludedImageKeys;
        if (definition.parameters.some((parameter) => activeIds.has(parameter.id) && scheduleNodeKey(parameter.binding) === scheduleNodeKey(control))) continue;
        const original = scheduleStoredImages(node);
        const remaining = original.filter((image) => !scheduleImageExcluded(image, control.excludedImageKeys));
        const field = node.type.startsWith("model.") ? "referenceUrls" : "urls";
        node.config[field] = remaining.map((image) => image.url);
        if (Array.isArray(node.config.scheduleImageIds)) node.config.scheduleImageIds = remaining.map((image) => image.id || "");
        if (node.type === "input.library-images") node.config.assetIds = remaining.flatMap((image) => image.id ? [image.id] : []);
        if (original.length && !remaining.length && getCanvasNodeDefinition(node.type, node.version)?.category === "input") node.executionMode = "disabled";
      }
    }
  }
  function clean(scope: CanvasGraph, original: CanvasGraph, regionId?: string) {
    const disabled = new Set(scope.nodes.filter((node) => node.executionMode === "disabled").map((node) => node.id));
    scope.edges = scope.edges.filter((edge) => !disabled.has(edge.source));
    // Dropped optional inputs must not leave unused billable upstream branches runnable.
    for (const node of scope.nodes) {
      if (node.iteration) clean(node.iteration.graph, original.nodes.find((item) => item.id === node.id)?.iteration?.graph || node.iteration.graph, node.id);
      if (getCanvasNodeDefinition(node.type, node.version)?.category === "input" && !scope.edges.some((edge) => edge.source === node.id)
        && original.edges.some((edge) => edge.source === node.id)
        && !scope.nodes.some((candidate) => candidate.config.scheduleSourceNodeId === node.id && scope.edges.some((edge) => edge.source === candidate.id))
        && !definition.parameters.some((parameter) => activeIds.has(parameter.id) && scheduleNodeKey(parameter.binding) === scheduleNodeKey(regionId ? { nodeId: regionId, innerNodeId: node.id } : { nodeId: node.id }))) node.executionMode = "disabled";
    }
  }
  clean(graph, source);
  return graph;
}

/** Edge-local literals follow each task's injected source values, never the original placeholder. */
export function syncScheduleInputClones(graph: CanvasGraph) {
  for (const node of graph.nodes) {
    if (node.iteration) syncScheduleInputClones(node.iteration.graph);
    const sourceId = node.config.scheduleSourceNodeId;
    const keys = Array.isArray(node.config.scheduleExcludedImageKeys) ? node.config.scheduleExcludedImageKeys.filter((key): key is string => typeof key === "string") : [];
    if (typeof sourceId !== "string") {
      if (keys.length) {
        const images = scheduleStoredImages(node);
        const kept = images.filter((image) => !scheduleImageExcluded(image, keys));
        node.config[node.type.startsWith("model.") ? "referenceUrls" : "urls"] = kept.map((image) => image.url);
        if (Array.isArray(node.config.scheduleImageIds)) node.config.scheduleImageIds = kept.map((image) => image.id || "");
        if (node.type === "input.library-images") node.config.assetIds = kept.flatMap((image) => image.id ? [image.id] : []);
        if (images.length && !kept.length && getCanvasNodeDefinition(node.type, node.version)?.category === "input") {
          node.executionMode = "disabled";
          graph.edges = graph.edges.filter((edge) => edge.source !== node.id);
        }
      }
      continue;
    }
    const source = graph.nodes.find((candidate) => candidate.id === sourceId);
    if (!source) throw new Error("参考图输入来源已失效。");
    const remaining = scheduleStoredImages(source).filter((image) => !scheduleImageExcluded(image, keys));
    node.config.urls = remaining.map((image) => image.url);
    node.config.scheduleImageIds = remaining.map((image) => image.id || "");
    if (!remaining.length || source.executionMode === "disabled") {
      node.executionMode = "disabled";
      graph.edges = graph.edges.filter((edge) => edge.source !== node.id);
    }
  }
  return graph;
}

export function validateScheduleTextOnly(source: CanvasGraph, effective: CanvasGraph, definition: CanvasScheduleV2Definition) {
  function visit(original: CanvasGraph, active: CanvasGraph, regionId?: string) {
    for (const node of original.nodes) {
      const current = active.nodes.find((candidate) => candidate.id === node.id);
      if (!current || current.executionMode === "disabled") continue;
      if (node.iteration && current.iteration) visit(node.iteration.graph, current.iteration.graph, node.id);
      if (node.type !== "model.gpt-image" || current.executionMode === "bypass") continue;
      const reference = (port: string) => port === "references" || /^image_\d+$/.test(port);
      const hadReferences = scheduleStoredImages(node).length > 0 || original.edges.some((edge) => edge.target === node.id && reference(edge.targetPort));
      const hasReferences = scheduleStoredImages(current).length > 0 || active.edges.some((edge) => edge.target === node.id && reference(edge.targetPort));
      const key = scheduleNodeKey(regionId ? { nodeId: regionId, innerNodeId: node.id } : { nodeId: node.id });
      if (hadReferences && !hasReferences && !definition.allowTextOnlyNodeKeys?.includes(key)) throw new Error(`${node.label || "GPT-Image-2"}：全部参考图已关闭，请明确选择“允许纯文生图”后重新预演。`);
    }
  }
  visit(source, effective);
}

export function normalizeScheduleInputControls(controls: CanvasScheduleInputControl[]) {
  if (!Array.isArray(controls)) throw new Error("任务输入状态必须是列表。");
  const seen = new Set<string>();
  return controls.map((control) => {
    if (!control || typeof control.nodeId !== "string" || !control.nodeId.trim()) throw new Error("任务输入缺少节点标识。");
    if (control.enabled !== undefined && typeof control.enabled !== "boolean") throw new Error("输入启用状态必须是布尔值。");
    if (control.innerNodeId !== undefined && (typeof control.innerNodeId !== "string" || !control.innerNodeId.trim())) throw new Error("内层节点标识无效。");
    if (control.edgeId !== undefined && (typeof control.edgeId !== "string" || !control.edgeId.trim())) throw new Error("连接标识无效。");
    const key = JSON.stringify([control.nodeId.trim(), control.innerNodeId ?? null, control.edgeId ?? null]);
    if (seen.has(key)) throw new Error("同一个输入不能保存重复状态。");
    seen.add(key);
    return { nodeId: control.nodeId.trim(), ...(control.innerNodeId !== undefined ? { innerNodeId: String(control.innerNodeId).trim() } : {}),
      ...(control.edgeId !== undefined ? { edgeId: String(control.edgeId).trim() } : {}),
      ...(control.enabled !== undefined ? { enabled: control.enabled } : {}),
      ...(control.excludedImageKeys !== undefined ? { excludedImageKeys: normalizeScheduleImageKeys(control.excludedImageKeys) } : {}) };
  });
}

export function normalizeScheduleImageKeys(keys: string[]) {
  if (!Array.isArray(keys) || keys.some((key) => typeof key !== "string" || !key.trim())) throw new Error("图片状态标识必须是非空字符串列表。");
  return [...new Set(keys.map((key) => key.trim()))];
}
