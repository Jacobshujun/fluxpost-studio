"use client";

import { Check, ChevronDown, Search, Star, X } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { api, errorMessage } from "@/components/canvas-schedule/shared";
import type { CanvasWorkflowListQuery, CanvasWorkflowListResult, CanvasWorkflowSummary } from "@/lib/canvas/types";

const filters = [["all", "全部"], ["favorites", "我的收藏"], ["templates", "模板"]] as const;
const pageSize = 50;
const dateFormat = new Intl.DateTimeFormat("zh-CN", { dateStyle: "short", timeStyle: "short", hour12: false });

export function fetchCanvasWorkflowSummaries(params: Partial<CanvasWorkflowListQuery> = {}, signal?: AbortSignal) {
  const query = new URLSearchParams({ view: "summary" });
  for (const [key, value] of Object.entries(params)) query.set(key, String(value));
  return api<CanvasWorkflowListResult>(`/api/canvas/workflows?${query}`, { signal });
}

export function CanvasWorkflowPicker({ activeId, activeName, disabled, revision, onSelect }: {
  activeId?: string;
  activeName?: string;
  disabled: boolean;
  revision: number;
  onSelect: (id: string) => void;
}) {
  const dialogId = useId();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const requestRef = useRef<AbortController | null>(null);
  const pendingFavoritesRef = useRef(new Set<string>());
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<CanvasWorkflowListQuery["filter"]>("all");
  const [sort, setSort] = useState<CanvasWorkflowListQuery["sort"]>("updated");
  const [refresh, setRefresh] = useState(0);
  const [page, setPage] = useState<(CanvasWorkflowListResult & { key: string; query: string; filter: CanvasWorkflowListQuery["filter"]; nextOffset: number }) | null>(null);
  const [queryError, setQueryError] = useState<{ key: string; text: string; more: boolean } | null>(null);
  const [loadingMoreKey, setLoadingMoreKey] = useState<string | null>(null);
  const [pendingFavorites, setPendingFavorites] = useState<ReadonlySet<string>>(new Set());
  const [favoriteError, setFavoriteError] = useState("");
  const q = search.trim();
  const query = JSON.stringify([q, filter, sort]);
  const key = JSON.stringify([query, revision, refresh]);
  const visible = page?.query === query ? page : null;
  const error = queryError?.key === key ? queryError : null;
  const loading = page?.key !== key && !error;
  const loadingMore = loadingMoreKey === key;

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    requestRef.current = controller;
    const timer = window.setTimeout(async () => {
      try {
        const result = await fetchCanvasWorkflowSummaries({ q, filter, sort }, controller.signal);
        if (!controller.signal.aborted) setPage({ ...result, key, query, filter, nextOffset: result.workflows.length });
      } catch (failure) {
        if (!controller.signal.aborted) setQueryError({ key, text: errorMessage(failure), more: false });
      }
    }, q ? 250 : 0);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
      requestRef.current?.abort();
    };
  }, [open, q, filter, sort, key, query]);

  function invalidate() {
    requestRef.current?.abort();
    setLoadingMoreKey(null);
    setRefresh((current) => current + 1);
  }

  useEffect(() => {
    if (!open || !disabled) return;
    dialogRef.current?.close();
  }, [disabled, open]);

  function positionDialog() {
    const trigger = triggerRef.current?.getBoundingClientRect();
    const dialog = dialogRef.current;
    if (!trigger || !dialog) return;
    dialog.style.setProperty("--workflow-picker-left", `${trigger.left}px`);
    dialog.style.setProperty("--workflow-picker-top", `${trigger.bottom + 7}px`);
  }

  useEffect(() => {
    if (!open) return;
    window.addEventListener("resize", positionDialog);
    return () => window.removeEventListener("resize", positionDialog);
  }, [open]);

  function openPicker() {
    if (disabled || !dialogRef.current || dialogRef.current.open) return;
    positionDialog();
    setSearch("");
    setPage(null);
    setQueryError(null);
    setFavoriteError("");
    setOpen(true);
    dialogRef.current.showModal();
    searchRef.current?.focus();
  }

  function closedPicker() {
    requestRef.current?.abort();
    setOpen(false);
    setLoadingMoreKey(null);
    triggerRef.current?.focus();
  }

  function select(id: string) {
    if (disabled) return;
    dialogRef.current?.close();
    onSelect(id);
  }

  async function loadMore() {
    if (!visible || visible.key !== key || visible.nextOffset >= visible.total || loadingMore) return;
    requestRef.current?.abort();
    const controller = new AbortController();
    requestRef.current = controller;
    setLoadingMoreKey(key);
    setQueryError(null);
    try {
      const result = await fetchCanvasWorkflowSummaries({ q, filter, sort, limit: pageSize, offset: visible.nextOffset }, controller.signal);
      if (controller.signal.aborted) return;
      const workflows = new Map(visible.workflows.map((workflow) => [workflow.id, workflow]));
      for (const workflow of result.workflows) workflows.set(workflow.id, workflow);
      setPage({ key, query, filter, workflows: [...workflows.values()], total: result.total, nextOffset: visible.nextOffset + result.workflows.length });
    } catch (failure) {
      if (!controller.signal.aborted) setQueryError({ key, text: errorMessage(failure), more: true });
    } finally {
      if (!controller.signal.aborted) setLoadingMoreKey(null);
    }
  }

  async function toggleFavorite(workflow: CanvasWorkflowSummary) {
    const pending = pendingFavoritesRef.current;
    if (pending.has(workflow.id)) return;
    pending.add(workflow.id);
    setPendingFavorites(new Set(pending));
    setFavoriteError("");
    try {
      const { isFavorite } = await api<{ isFavorite: boolean }>(`/api/canvas/workflows/${encodeURIComponent(workflow.id)}/favorite`, {
        method: workflow.isFavorite ? "DELETE" : "PUT",
      });
      const focusedStar = document.activeElement instanceof HTMLElement && document.activeElement.dataset.favoriteId === workflow.id;
      if (!isFavorite && focusedStar && dialogRef.current?.querySelector('[data-filter="favorites"][aria-pressed="true"]')) searchRef.current?.focus();
      setPage((current) => {
        if (!current) return current;
        const favoritesOnly = current.filter === "favorites";
        return { ...current, workflows: current.workflows.flatMap((item) => item.id !== workflow.id ? [item]
          : favoritesOnly && !isFavorite ? [] : [{ ...item, isFavorite }]) };
      });
      invalidate();
    } catch (failure) {
      setFavoriteError(`「${workflow.name}」收藏操作失败，${errorMessage(failure)}`);
    } finally {
      pending.delete(workflow.id);
      setPendingFavorites(new Set(pending));
    }
  }

  return <div className="canvas-workflow-picker" data-canvas-shortcut-scope>
    <button ref={triggerRef} type="button" className="canvas-workflow-select" title={activeName}
      aria-label={activeName ? `选择工作流，当前为 ${activeName}` : "选择工作流"}
      aria-haspopup="dialog" aria-expanded={open} aria-controls={dialogId} aria-disabled={disabled}
      onClick={openPicker}>
      <span>{activeName || "选择工作流"}</span><ChevronDown aria-hidden="true" />
    </button>
    <dialog ref={dialogRef} id={dialogId} className="canvas-workflow-dialog" aria-label="选择工作流" onClose={closedPicker}
      onKeyDown={(event) => event.stopPropagation()} onKeyUp={(event) => event.stopPropagation()}
      onClick={(event) => {
        if (event.target !== event.currentTarget) return;
        const rect = event.currentTarget.getBoundingClientRect();
        if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) event.currentTarget.close();
      }}>
      <div className="canvas-workflow-tools">
        <label className="canvas-workflow-search"><Search aria-hidden="true" />
          <input ref={searchRef} aria-label="搜索工作流名称" placeholder="搜索工作流名称" value={search}
            onChange={(event) => {
              if (event.target.value.trim() !== q) { requestRef.current?.abort(); setLoadingMoreKey(null); setQueryError(null); }
              setSearch(event.target.value);
            }}
            onKeyDown={(event) => {
              const first = visible?.workflows[0];
              if (event.key === "Enter" && !event.nativeEvent.isComposing && first) {
                event.preventDefault();
                select(first.id);
              }
            }} />
        </label>
        <button type="button" className="canvas-icon-button" aria-label="关闭工作流选择" onClick={() => dialogRef.current?.close()}><X aria-hidden="true" /></button>
        <div className="canvas-workflow-filters" role="group" aria-label="工作流筛选">
          {filters.map(([value, label]) => <button key={value} type="button" aria-pressed={filter === value} data-filter={value}
            onClick={() => { if (filter !== value) { invalidate(); setFilter(value); } }}>{label}</button>)}
        </div>
        <select aria-label="工作流排序" value={sort} onChange={(event) => { invalidate(); setSort(event.target.value as CanvasWorkflowListQuery["sort"]); }}>
          <option value="updated">最近更新</option><option value="name">名称升序</option>
        </select>
      </div>
      <div className="canvas-workflow-results" aria-busy={loading || loadingMore}>
        {favoriteError && <p className="canvas-workflow-feedback is-error" role="alert">{favoriteError}</p>}
        {error && <div className="canvas-workflow-feedback is-error" role="alert">查询失败，{error.text} <button type="button" onClick={() => error.more ? void loadMore() : invalidate()}>重试</button></div>}
        {loading && <p className="canvas-workflow-feedback" role="status">正在加载工作流…</p>}
        {!loading && !error && !visible?.workflows.length && <p className="canvas-workflow-feedback" role="status">{q ? "没有匹配的工作流" : filter === "favorites" ? "暂无收藏" : filter === "templates" ? "暂无模板" : "暂无工作流"}</p>}
        {Boolean(visible?.workflows.length) && <ul>
          {visible?.workflows.map((workflow) => <li key={workflow.id} className={workflow.id === activeId ? "is-current" : undefined}>
            <button className="canvas-workflow-row" type="button" aria-current={workflow.id === activeId ? "true" : undefined} onClick={() => select(workflow.id)}>
              <span className="canvas-workflow-row-title"><strong title={workflow.name}>{workflow.name}</strong>{workflow.isTemplate && <small>模板</small>}</span>
              <time dateTime={workflow.updatedAt}>{dateFormat.format(new Date(workflow.updatedAt))}</time>
              {workflow.id === activeId && <Check aria-label="当前打开" />}
            </button>
            <button className="canvas-workflow-star" type="button" data-favorite-id={workflow.id} aria-pressed={workflow.isFavorite}
              aria-disabled={pendingFavorites.has(workflow.id)} aria-label={`${workflow.isFavorite ? "取消收藏" : "收藏"} ${workflow.name}`}
              onClick={() => void toggleFavorite(workflow)}><Star aria-hidden="true" /></button>
          </li>)}
        </ul>}
        {!loading && visible?.key === key && visible.nextOffset < visible.total && <button className="canvas-workflow-more" type="button" disabled={loadingMore} onClick={() => void loadMore()}>
          {loadingMore ? "正在加载…" : "加载更多"}
        </button>}
      </div>
    </dialog>
  </div>;
}
