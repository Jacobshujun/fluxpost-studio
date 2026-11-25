# Review Feishu material date

## Goal

Content review desk publishing writes the current Beijing calendar date into the
target Feishu record's 素材日期 field.

## Requirements

- Cover single and batch publishing in full, text and media modes.
- Repeated publishing updates the existing record to the current write date.
- Capture one date at execution start for the entire batch, including replacement records.
- Enable this behavior for review API submissions using a durable optional task flag.
- Target metadata confirms a datetime field displayed as yyyy/MM/dd. Read-back returns timezone-qualified strings.
- Surface date write or verification failures using existing per-post error reporting.
- Use isolated automated checks and the project baseline, then commit this task and activate the primary-worktree LAN candidate on port 3001.
- User approved task creation, task-only commits and local activation on 2026-11-25.

## Acceptance Criteria

- [x] All three modes include the Beijing date on create and update.
- [x] Batch date is stable across chunks and midnight, and repeated submissions obtain a new execution date.
- [x] Queue persistence and deduplication retain the date-writing flag, including historical absent flags.
- [x] Date read-back accepts matching numeric timestamps and timezone-qualified strings and rejects mismatches.
- [x] Other publishing callers retain their existing field behavior.
- [x] Focused checks and baseline pass with no external writes.

## Notes

- Implementation follows the user-approved plan from this conversation.
- Date is stored as the Unix millisecond timestamp for Beijing midnight.
- On 2026-11-25, the Feishu date, mode, queue, resume, batching and media recovery checks, TypeScript and the full Trellis baseline passed. Baseline ESLint reported 0 errors and 15 warnings.
- The local release gate verifies the committed candidate through `/api/version` and `/review` on port 3001. The active candidate identity is recorded by the launcher.
