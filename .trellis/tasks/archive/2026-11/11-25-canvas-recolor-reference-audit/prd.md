# Audit recolor canvas batch reference delivery

## Goal

Read-only audit of the local recolor/decorated Canvas and frozen V2 schedule reference delivery, branch wiring and partial results.

## Requirements

- Trace the local decorated recolor workflow through V2 batch expansion and image submission.
- Compare the requested batch with its frozen parameter and node-input records.
- Explain branch-specific missing-reference risks and later partial results.

## Acceptance Criteria

- [x] Document the hero, child-image, scene description and composition paths.
- [x] Compare each image attempt in the requested batch against its frozen reference URLs.
- [x] Document branch behavior, current-workflow changes and evidence limits.
- [x] Complete the documented offline baseline.

## Notes

- Keep `prd.md` focused on requirements, constraints, and acceptance criteria.
- Lightweight tasks can remain PRD-only.
- For complex tasks, add `design.md` for technical design and `implement.md` for execution planning before `task.py start`.
