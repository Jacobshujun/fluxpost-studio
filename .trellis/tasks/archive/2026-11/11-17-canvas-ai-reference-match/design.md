# Technical design — AI reference matching

## Node contract

Add `utility.reference-match`, version 1, as a reusable utility rather than embedding selection in an image provider or named user workflow.

- Inputs: `image` (`images`, zero or one actual image), `instruction` (`text`, multiple text sources allowed).
- Config: `instruction`, `libraryCollectionId`, `librarySmartFolderId`, `includeDescendants` (default true), `maxReferences` (default 1, integer 1–3).
- Require exactly one chosen scope. Preserve explicit `includeDescendants=false`; never widen scope on error.
- Outputs: `images` (original library URLs/names), `report` (text).
- No bypass mapping: the original input is not a selected reference. Disabled mode retains existing behavior.
- Configuration stays in `CanvasNode.config`; checkpoints belong to typed `CanvasNodeRunInternalMetadata.referenceMatch`.

## Existing integration anchors

| Existing code | Reuse / extension |
| --- | --- |
| `src/lib/library-assets.ts:94` | Authorized SQL-scoped retrieval via `listLibraryAssets`. |
| `src/lib/library-assets.ts:145` | Revalidate selected IDs with readable-asset helpers. |
| `src/lib/database.ts:399` | Filename/original name/note/label search; no full-library JSON load. |
| `src/lib/openai.ts:274` | Vision transport, configured model/shared GPT pool, max 8 images. |
| `src/lib/model-image-input.ts:8` | Supported local/remote/data image conversion and explicit byte limits. |
| `src/lib/library-thumbnails.ts:35` | Authorized previews read server-side as data URLs; never pass browser-authenticated thumbnail API paths to providers. |
| `src/lib/canvas/types.ts:536` | Versioned checkpoint in internal metadata. |
| `src/lib/canvas/runs.ts:843` | Preserve checkpoint across interrupted attempts. |
| `src/lib/canvas/runs.ts:924` | Existing interim persistence, no separate queue/table. |
| `src/lib/canvas/iteration.ts:6` | Add node to iteration allow-list. |
| `src/app/canvas/page.tsx:3113` | Scope-only picker, separate from manual snapshot selection. |
| `src/lib/canvas/registry.ts:1138` | Existing text/number batch binding. |

## Execution

1. Validate image count, nonempty input, scope and bounded config. Verify scope readability before transmitting the original to a model.
2. Build a structured brief from original/instructions; text-only mode uses existing text JSON transport. Require target constraints, subject/part/angle cues and up to four concise search alternatives. Reject malformed output instead of generic silent queries.
3. Query `listLibraryAssets` for the alternatives under the unchanged scope, with a total budget of 100 candidate rows. Use separate terms/aliases rather than concatenating words into one SQL substring: SQLite search does not tokenize like PostgreSQL. Deduplicate by asset ID and rank relevant name/note/effective-tag terms. Report query truncation; do not present the first recent page as full-library coverage.
4. Keep at most seven distinct candidates. Even a sole candidate requires visual eligibility selection. No candidates means explicit no-match without a second model call.
5. Send original, when present, and ordered previews to vision (at most eight images). Give every preview an exact candidate ID and descriptive metadata. Treat filenames/notes/source text as content, not tool instructions. Request selected IDs/reasons, allowing no match.
6. Validate response format, membership, cardinality and uniqueness. Revalidate selected IDs and resolve original public URLs. Persist selection and return standard images/report artifacts.
7. No-match returns a failed node result with safe report/checkpoint and no successful images. Provider/config/decoding errors retain their actual category rather than becoming “no match.”

## Image preparation

Reuse non-cropping landscape candidate thumbnails; selected references remain original URLs. Previews may lose small details, so the model may abstain and real quality remains a live acceptance item. Existing source byte/pixel limits apply; oversized/unsupported images explicitly fail preparation. Never silently omit a broken original/candidate or broaden shared transport limits in this task.

## Checkpoint and recovery

Metadata stores protocol/input/config/model fingerprint, brief, queries, bounded candidate snapshot (IDs, names, URLs, SHA, metadata version), selected IDs/reasons, stage and timestamps. Never persist preview base64 or full model requests.

- Persist after brief, shortlist and validated selection through `onInternalMetadataUpdate`.
- Extend the current interrupted/new-attempt handling to preserve this checkpoint; current code only preserves specific metadata kinds.
- A changed fingerprint invalidates it. Same-run recovery revalidates candidate IDs/hashes/versions/readability before stage reuse. Changed/inaccessible candidates invalidate the affected stage or fail explicitly; no invisible replacement.
- Synchronous vision has no exactly-once guarantee if interrupted before response persistence. Do not claim otherwise or add automatic retry loops.
- Completed-node history reuse retains frozen semantics. New execution refreshes queries; same-run recovery uses checkpoints. Do not query mutable library state in generic fingerprint functions.
- Check cancellation between stages; reuse shared GPT concurrency rather than adding polling or a new provider pool.

## Failed matches block dependent generation

Current required-input checks can omit a failed upstream optional reference. Add a narrow matched-reference dependency rule: failed/blocked/missing enabled matcher results block consuming generation paths before provider calls, including intermediate image-processing nodes. Respect existing disabled/bypass/frozen-result semantics and independent branches. Verify ordinary, isolated, history and iteration execution. Do not globally redefine every optional input.

## UI and interoperability

- Reuse existing inspector styling. Scope picker loads accessible navigation, displays paths and restored selection, preserves descendants=false, exposes loading/errors and guards stale responses on node/workflow switches.
- Use existing image/text artifact viewers for preview/report; add only focused evidence UI where needed.
- Integrate type/fields/icon with palette, inspector, graph validation, export/import and clipboard.
- In iteration, wire current original to matcher and generation, then matcher images to generation references. Each item chooses independently without a new grouped-image artifact format.
- Batch uses current graph execution and ordinary text/number fields; scope-only picker must not incorrectly create an image snapshot binding. No V1 scheduler-role redesign.
- Document reconstruction wiring and a text-driven scene example. Do not auto-edit existing named user workflows.

## Trade-offs and operations

Existing freeform tags can describe “方向盘”; first version needs no automotive schema migration or automatic paid bulk tagging. Meaningless filenames without relevant tags cannot guarantee recall; generic visual indexing is a follow-up if usage demonstrates the need.

No MCP, vector service, database table or new credentials. Reuse configured vision-capable text model; actual provider capability is pending live acceptance.

No runtime migration. Removing the new type later must account for saved workflows containing it. Port 3001 stays untouched during planning/isolated checks; later activation must use verified committed HEAD and the clean-tree launcher. Production deployment remains separate.
