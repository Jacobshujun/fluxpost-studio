"use client";

import { useEffect, useRef, useState } from "react";
import { RefreshCw } from "lucide-react";
import type { CanvasNode, CanvasNodeConfig } from "@/lib/canvas/types";
import type { LibraryNavigation } from "@/lib/types";
import { api, errorMessage } from "@/components/canvas-schedule/shared";
import "./reference-match.css";

export function CanvasReferenceMatchControls({ node, onPatch }: { node: CanvasNode; onPatch: (patch: CanvasNodeConfig) => void }) {
  const [navigation, setNavigation] = useState<LibraryNavigation>();
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [loading, setLoading] = useState(true);
  const textRef = useRef<HTMLTextAreaElement>(null);
  const instruction = String(node.config.instruction || "");
  const [draft, setDraft] = useState(instruction);
  useEffect(() => {
    if (document.activeElement !== textRef.current) setDraft(instruction);
  }, [instruction]);
  useEffect(() => {
    const controller = new AbortController();
    void api<LibraryNavigation>("/api/library/navigation", { signal: controller.signal })
      .then((result) => { if (!controller.signal.aborted) { setNavigation(result); setError(""); } })
      .catch((reason) => { if (!controller.signal.aborted) setError(errorMessage(reason)); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [attempt]);
  const selected = node.config.libraryCollectionId ? `collection:${node.config.libraryCollectionId}` : node.config.librarySmartFolderId ? `smart:${node.config.librarySmartFolderId}` : "";
  const present = !selected || navigation?.collections.some((item) => selected === `collection:${item.id}`) || navigation?.smartFolders.some((item) => selected === `smart:${item.id}`);
  return <>
    <label><span>图库范围</span><select aria-label="图库范围" value={selected} disabled={loading || Boolean(error)} onChange={(event) => {
      const value = event.target.value;
      const separator = value.indexOf(":");
      const kind = value.slice(0, separator);
      const id = value.slice(separator + 1);
      onPatch({ libraryCollectionId: kind === "collection" ? id : "", librarySmartFolderId: kind === "smart" ? id : "" });
    }}>
      <option value="">{loading ? "正在加载图库范围…" : "请选择集合或智能文件夹"}</option>
      {selected && !present ? <option value={selected} disabled>{loading ? "正在读取已保存范围…" : "原范围已不可访问，请重新选择"}</option> : null}
      <optgroup label="图集">{navigation?.collections.map((item) => <option key={item.id} value={`collection:${item.id}`}>{item.relativePath || item.name}</option>)}</optgroup>
      <optgroup label="智能文件夹">{navigation?.smartFolders.map((item) => <option key={item.id} value={`smart:${item.id}`}>{item.name}</option>)}</optgroup>
    </select></label>
    {error ? <small role="alert">图库范围加载失败：{error}</small> : null}
    {!loading && navigation && !navigation.collections.length && !navigation.smartFolders.length ? <small>暂无可用范围，请先到图库创建集合并添加素材。</small> : null}
    <button className="soft-button canvas-reference-match-refresh" type="button" aria-label="重新加载图库范围" disabled={loading} onClick={() => { setLoading(true); setError(""); setAttempt((value) => value + 1); }}><RefreshCw className="h-3 w-3" />刷新图库范围</button>
    {node.config.libraryCollectionId ? <label className="canvas-inspector-toggle"><span>包含子集合</span><input type="checkbox" checked={node.config.includeDescendants !== false} onChange={(event) => onPatch({ includeDescendants: event.target.checked })} /></label> : null}
    <label><span>匹配要求</span><textarea ref={textRef} aria-label="匹配要求" value={draft} maxLength={12000} placeholder="例如：选择 G6 方向盘正面特写；或寻找公园里的双人场景。" onChange={(event) => { setDraft(event.target.value); onPatch({ instruction: event.target.value }); }} /></label>
    <label><span>最多参考图</span><input aria-label="最多参考图" type="number" min={1} max={3} step={1} value={Number(node.config.maxReferences ?? 1)} onChange={(event) => onPatch({ maxReferences: Number(event.target.value) })} /></label>
    <small>可连接一张原图，也可只填写要求。多张原图请放进逐图迭代，匹配结果连接生图节点的参考图接口。</small>
    <small>检索依据文件名、备注与已有标签；缺少相关描述的素材请先在图库补充。</small>
  </>;
}
