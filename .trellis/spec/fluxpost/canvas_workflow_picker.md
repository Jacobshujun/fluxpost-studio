# Canvas Workflow Picker

## Scope

The regular Canvas toolbar searches and opens workflows. Batch creation keeps the no-view workflow list, and task-run names are independent of the toolbar result set. This contract does not apply to task-instance canvases.

## Signatures

- `GET /api/canvas/workflows?view=summary&q=&filter=all&sort=updated&limit=50&offset=0` → `{ workflows: [{ id, name, isTemplate, updatedAt, isFavorite }], total }`.
- `PUT|DELETE /api/canvas/workflows/{id}/favorite` → `{ isFavorite }` on success; no body required. Details still use `GET /api/canvas/workflows/{id}`.
- SQLite and PostgreSQL runtime schema plus migration `009_canvas_workflow_favorites.sql`: `canvas_workflow_favorites(account_id, workflow_id, created_at)`, primary key `(account_id, workflow_id)`, workflow foreign key `ON DELETE CASCADE`.

## Contracts

- The database filters access and searches name scalars only. The count and page share a SQL statement; an out-of-range page still returns the filtered count. Trim search, fold ASCII case, escape literal wildcard characters. Order by descending update time or ascending folded name, then ascending ID.
- Favorite access follows current workflow access, but even admins use their own account ID for the join and writes. Writes do not change the source row, export file, or favorite status of new workflow IDs.
- Query, debounce, pagination, bookmark writes and invalidation do not apply a graph. The panel resets search on open and keeps filter and sort in page-local state only.
- Navigation keeps the active graph until the save coordinator acknowledges the latest edit and target detail succeeds. Explicit IDs never fall back to another workflow. Successful selection adds a history entry; handling browser history must not add one. A failed history transition restores the active ID without reloading it.

## Validation And Errors

| Condition | Outcome |
| --- | --- |
| No sign-in | `401` |
| Invalid summary filter/sort, NUL query, limit outside `1..100`, or offset not a non-negative safe integer | `400` |
| Favorite target missing or inaccessible | `404` |
| Accessible favorite already in requested state | `200`; duplicate PUT preserves original favorite time |
| Conflict/save failure | Preserve current graph, draft, history and error; no target detail request |
| Detail failure after save | Preserve current graph/history; current draft remains saved |

## Examples

- `q=alpha&filter=templates` limits results to accessible templates with `alpha` in their name. `q=100%25_` matches literal `100%_`, not a wildcard pattern.
- Empty `view=summary` results return `{ workflows: [], total: 0 }`; omission of `view` returns the existing full records.
- Unfavoriting the active workflow in the favorites filter removes its row, not the editor.

## Verification

- `node .trellis/verification/canvas_workflow_picker_check.mjs` for isolated SQLite and route contracts; `node --env-file=.env.local .trellis/verification/canvas_workflow_picker_check.mjs --postgres` for a disposable schema on loopback PostgreSQL.
- `python .trellis/verification/canvas_workflow_picker_browser_check.py` on a worker-disabled loopback `BROWSER_BASE_URL` other than 3001. Assert three themes at desktop/mobile widths, stale query protection, keyboard, persistence feedback, save/detail ordering, workflow history and preservation of graph state on list updates. No providers or Feishu requests.

## Implementation Trap

Wrong: have the list effect select the first matching graph, or run save and detail reads concurrently. Correct: load summaries without touching editor state; await the save coordinator before opening specific details, then commit the graph and URL once.
