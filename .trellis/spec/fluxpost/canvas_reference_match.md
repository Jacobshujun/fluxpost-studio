# Canvas AI Reference Matching

Last updated: 2026-11-17

## 1. Scope / Trigger

`utility.reference-match` v1 is an independent Canvas utility for automotive, people, scene or product references. It also runs inside `utility.image-iterate`. It retrieves from the existing unified library; it does not import, tag, mutate user workflows or invoke an image generator itself.

## 2. Signatures

- Inputs: `image: images` (optional, at most one actual image), `instruction: text` (optional, multiple connections). Without an image, combined instructions must be nonempty.
- Config: `instruction` (default empty), `libraryCollectionId` / `librarySmartFolderId` (exactly one required), `includeDescendants` (default true; explicit false retained), `maxReferences` (integer 1–3, default 1).
- Outputs: `images: images` (selected original URLs/names/dimensions), `report: text`.
- Metadata: `CanvasNodeRunInternalMetadata.referenceMatch`, protocol 1, fingerprint, brief, candidate snapshots, truncation, selection/reason and update time. No base64, credentials or full model request bodies.
- Backend: `matchCanvasReferences(context, dependencies?)`; selected IDs are rechecked through `resolveLibraryScopedAssetSelections(actor, filters, ids)`.

## 3. Contracts

- Validate accessible scope before model calls. Every query and snapshot recheck preserves actor, collection/smart folder and descendants constraints.
- Workers recover the owner's current effective role from the account store for library access; the generic worker's `operator` placeholder must not erase admin access. Missing/disabled owners are rejected.
- Brief JSON: `{ subject, requirements: string[], searchTerms: string[], rankingTerms: string[] }`. Search terms: 1–4; ranking terms: 1–12. Separate aliases query filename/original name/note/effective labels under a total 100-row budget. Metadata ranks at most seven distinct candidates; reports flag truncation.
- Vision receives optional original plus up to seven ordered non-cropping candidate previews, respecting the existing eight-image limit. Selection JSON: `{ ids: string[], reason: string }`; all IDs must belong to the shortlist, be unique and within the configured maximum. Empty IDs mean explicit no-match, including for a sole unsuitable candidate.
- Previews use `getLibraryThumbnail` server-side; authenticated browser thumbnail API paths are not provider inputs. Output uses original URLs, and selected originals are checked for availability before returning success. Existing transport/thumbnail byte and pixel limits remain.
- Reuse configured OpenAI-compatible text/vision model and GPT pool. No new provider credentials, MCP, vector service or schema migration. Model/image content cannot change query scope or invent IDs.
- Checkpoint brief, shortlist and validated selection through normal Canvas metadata writes. Same-run recovery preserves stages only with matching input/config/model/protocol fingerprint and unchanged readable candidate snapshots. Explicit new executions refresh queries; completed history reuse keeps normal frozen semantics. Interrupted synchronous model responses are not guaranteed exactly once.
- Failed matching blocks active matched-images consumers even at optional input ports, through intermediate nodes and across an iteration region's declared output path. Independent branches and unselected Switch Any value branches retain their behavior; explicit frozen region outputs remain usable. A connected missing original cannot silently become text-only matching.
- Matcher bypass is explicitly rejected: the source image cannot stand in for a selected library reference. Disabled mode is explicit, and this rule does not redefine unrelated optional input behavior.
- Filename/note/current labels determine recall. Meaningless filenames without relevant descriptions require explicit library tagging or metadata edits; no automatic bulk tagging is introduced.

## 4. Validation & Error Matrix

| Condition | Result |
| --- | --- |
| No scope, both scope kinds, bad quantity/type | Explicit validation error before external calls |
| More than one actual original | Require image iteration; do not choose the first image |
| Missing image and empty instruction | Explicit input error |
| Connected original/instruction has no upstream result | Block matcher; no model call |
| Private/inaccessible scope | Reject before model call |
| No retrieved candidates | Failed no-match/report; no visual selection call |
| Vision rejects all candidates | Failed no-match/report; no downstream generation |
| Invalid JSON, forged/duplicate/too many IDs | Explicit model response failure |
| Candidate moved/deleted/changed or lost access on resume | Reject snapshot; require explicit new execution |
| Preview/original read fails | Surface media error; do not omit it or return empty success |
| Input/config/model changed | Invalidate checkpoint |
| Cancelled run | Check cancellation between stages; no downstream delivery |

## 5. Good / Base / Bad Cases

- Reconstruction: current iteration original → matcher `image`; the same original → generator reference 1; matcher `images` → generator reference 2; reconstruction prompt → generator prompt. Choose scope once in the matcher; each iteration item matches independently and may reuse the same library asset.
- Text-driven scene: upstream text “公园里的双人场景” → matcher `instruction`, choose scene collection → matcher `images` → any compatible image generator, preview or image processor.
- Bad: wire an entire original image group into one matcher, submit private candidates to a model before authorization, return the first filename match without visual review, or continue image generation after the matched reference failed.

## 6. Tests Required

- Baseline `canvas_reference_match_check.mjs`: strict JSON/config, genuine second-candidate selection, candidate/output caps, text-only and iteration inputs, actual SQLite private/team/descendant/smart-folder authorization, scope revalidation, persisted checkpoints, modified input/assets, media failures and no-match.
- Real dispatcher fixtures verify zero image-provider calls after optional reference failure, intermediate and failed-region propagation, independent/unselected Switch branches, frozen region compatibility, isolated history reuse and interrupted-attempt checkpoint retention. Existing workflow fixture extraction must include `matchedReferenceBlocker`; registry-copy fixtures include `reference-match-contract.ts`.
- Browser: `python .trellis/verification/canvas_reference_match_browser_check.py` against worker-disabled loopback `BROWSER_BASE_URL`, never 3001. Intercept every API/media request. Three themes at 1440/390 cover controls, save/reload, export, report, inner/outer isolation, navigation errors/retry and missing scopes.
- Real model capability and matching quality remain live acceptance, distinct from mocked/offline assertions.

## 7. Wrong vs Correct

```text
Wrong: choose candidates[0], or let a failed match vanish from an optional image input.
Correct: validate model-selected candidate IDs, return their original images, and block the active reference-dependent path when matching fails.

Wrong: fetch /api/library/assets/.../thumbnail from the provider or serialize image base64 into run evidence.
Correct: read authorized preview bytes server-side for vision, persist bounded ID/URL/hash snapshots, output original library URLs.
```
