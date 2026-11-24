# 图库子图集按需加载

## Goal

Avoid fetching descendant images when browsing a gallery collection or choosing images for a Canvas node, unless the user opts in.

## Requirements

- Gallery navigation starts folded. Expansion reveals collection names. Clicking a collection loads its own images by default. Search and child deep links reveal the relevant path.
- Gallery remembers the last checkbox choice in this browser. Explicit `descendants=0` or `descendants=1` in a link takes precedence for that view.
- Canvas `素材库图片` nodes have a separate, workflow-persisted checkbox, off by default including legacy nodes without the field. Preserve already selected images and their order.
- Keep smart folders, AI reference matching, batch task filters, the server default and database unchanged.

## Acceptance Criteria

- [x] Selecting a parent shows its direct images. Expanding sends zero image requests. Enabling the checkbox includes children and grandchildren.
- [x] Gallery counts, cursors and bulk selection use the visible scope. Storage and URL precedence survive navigation and reload.
- [x] Canvas pagination and delayed responses stay bound to their query. Reopening the workflow restores the checkbox and preserves the selected images.
- [x] Deterministic baseline and isolated browser checks pass before local LAN activation. Runtime acceptance is a separate exact-HEAD check via `/api/version` on port `3001`.
