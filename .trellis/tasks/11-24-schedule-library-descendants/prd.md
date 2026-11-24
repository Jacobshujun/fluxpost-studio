# 批量调度子图集范围开关

## Goal

Let users control descendant images in the V1 and V2 batch scheduler's image sources, including the existing `美图` parameter.

## Requirements

- Offer `包含子图集` for ordinary collections. Selecting a different ordinary collection starts with direct images.
- Existing collection filters with no explicit scope retain descendant inclusion until changed. Save an explicit boolean per filter. Preserve manually selected IDs when changing the browse scope.
- Use the same scope for results, counts, pagination, current-result selection and matching at preflight. Keep scope out of smart-folder and all-image requests.

## Acceptance Criteria

- [x] V1/V2 browser tests cover new and legacy scopes, saved settings, paging, stale responses and scoped select-all.
- [x] Trellis baseline and build pass. Candidate activation has its own version and HTTP smoke checks on LAN port `3001`.
- [x] Leave the named schedule's data as saved by its operator.
