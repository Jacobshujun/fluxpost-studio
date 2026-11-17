import assert from "node:assert/strict";
import type { LibraryAsset } from "../../src/lib/types";
import type { CanvasNodeRun } from "../../src/lib/canvas/types";

async function main() {
  const fixture = process.env.FLUXPOST_REFERENCE_MATCH_FIXTURE;
  assert(fixture, "Isolated fixture required");
  process.chdir(fixture);
  const db = await import("../../src/lib/database");
  const library = await import("../../src/lib/library-assets");
  const { matchCanvasReferences, resolveReferenceMatchActor } = await import("../../src/lib/canvas/reference-match");
  const { createCanvasNode } = await import("../../src/lib/canvas/registry");
  const actor = { id: "owner", displayName: "Owner", role: "operator" as const };
  const other = { id: "other", displayName: "Other", role: "operator" as const };
  const root = await library.createLibraryCollection(actor, { name: "参考", visibility: "private" });
  const child = await library.createLibraryCollection(actor, { name: "方向盘", visibility: "private", parentId: root.id });
  const secret = await library.createLibraryCollection(other, { name: "私有", visibility: "private" });
  const profile = { scenes: [], vehicleModels: [], vehicleColors: [], angles: [], people: "unknown" as const, customTags: [] };
  const now = "2026-11-17T00:00:00.000Z";
  const assets: LibraryAsset[] = [
    ["a", "G6方向盘侧面.jpg", root.id, actor.id, "private"],
    ["b", "G6方向盘正面.jpg", root.id, actor.id, "private"],
    ["c", "DSC001.jpg", child.id, actor.id, "private"],
    ["d", "公园双人场景.jpg", root.id, actor.id, "private"],
    ["e", "G6方向盘私有.jpg", secret.id, other.id, "private"],
    ["f", "G6方向盘团队.jpg", root.id, other.id, "team"],
  ].map(([id, name, collectionId, ownerUserId, visibility]) => ({
    id, name, originalName: name, collectionIds: [collectionId], ownerUserId, ownerDisplayName: ownerUserId,
    visibility: visibility as "private" | "team", publicUrl: `https://fixture.invalid/${id}.jpg`, objectKey: `library/${id}.jpg`,
    sha256: id.repeat(64), byteSize: 100, mimeType: "image/jpeg", extension: ".jpg", aiTags: profile, manualOverrides: {},
    effectiveTags: id === "c" ? { ...profile, customTags: ["方向盘"] } : profile,
    taggingStatus: "idle", cleanupStatus: "ready", createdAt: now, updatedAt: now,
  }));
  for (const asset of assets) { await db.saveLibraryAssetToDb(asset); await db.replaceLibraryAssetCollectionsFromDb(asset.id, asset.collectionIds); }
  const adminRecord = { id: "fixture-admin", username: "reference-match-fixture-admin", displayName: "Admin", role: "admin" as const, status: "active" as const, passwordHash: "isolated-fixture", createdAt: now, updatedAt: now };
  await db.saveWorkspaceAccountToDb(adminRecord);
  const admin = await resolveReferenceMatchActor({ id: adminRecord.id, displayName: adminRecord.displayName, role: "operator" });
  assert.equal(admin.role, "admin", "a worker's owner placeholder must not erase the current account's admin permissions");
  assert.equal((await library.resolveLibraryScopedAssetSelections(admin, { collectionId: secret.id }, ["e"]))[0].id, "e");
  await db.saveWorkspaceAccountToDb({ ...adminRecord, status: "disabled" });
  await assert.rejects(resolveReferenceMatchActor(admin), /停用/);
  await assert.rejects(resolveReferenceMatchActor({ ...admin, id: "missing-account" }), /不存在/);
  const scope = { collectionId: root.id, includeDescendants: false };
  assert.deepEqual((await library.listLibraryAssets(actor, { ...scope, search: "方向盘" })).assets.map((item) => item.id).sort(), ["a", "b", "f"]);
  assert.deepEqual((await library.listLibraryAssets(actor, { ...scope, includeDescendants: true, search: "方向盘" })).assets.map((item) => item.id).sort(), ["a", "b", "c", "f"]);
  await assert.rejects(library.resolveLibraryScopedAssetSelections(actor, scope, ["c"]), /范围|访问/);
  await assert.rejects(library.resolveLibraryScopedAssetSelections(actor, { collectionId: secret.id }, ["e"]), /not found|read/i);
  assert.equal((await library.resolveLibraryScopedAssetSelections(actor, scope, ["f"]))[0].id, "f");
  const smart = await library.createLibrarySmartFolder(actor, { name: "正面", visibility: "private", match: "all", conditions: [{ id: "name", field: "text", operator: "contains", value: "正面" }] });
  assert.equal((await library.resolveLibraryScopedAssetSelections(actor, { smartFolderId: smart.id }, ["b"]))[0].id, "b");
  await assert.rejects(library.resolveLibraryScopedAssetSelections(actor, { smartFolderId: smart.id }, ["a"]), /范围/);

  const node = createCanvasNode("utility.reference-match", "matcher", { x: 0, y: 0 });
  node.config = { ...node.config, libraryCollectionId: root.id, includeDescendants: false, instruction: "将原图车辆替换为 G6，选择方向盘正面特写" };
  await db.saveCanvasRunToDb({
    id: "fixture-run", workflowId: "fixture-workflow", workflowRevision: 1, ownerUserId: actor.id, ownerDisplayName: actor.displayName,
    status: "running", graphSnapshot: { nodes: [node], edges: [], viewport: { x: 0, y: 0, zoom: 1 } },
    confirmation: { confirmedAt: now, nodeIds: [node.id], capabilities: ["text_model"] }, createdAt: now, updatedAt: now,
  });
  const original = "/media/fixture.png";
  let briefCalls = 0, visionCalls = 0, previewCalls = 0, originalChecks = 0;
  let selectedIds = ["b"], scene = false;
  let malformed = false;
  const queries: Array<{ limit?: number; search?: string; collectionId?: string; includeDescendants?: boolean }> = [];
  const deps = {
    modelIdentity: "fixture-model",
    list: async (account: typeof actor, filters: Parameters<typeof library.listLibraryAssets>[1]) => { queries.push(filters || {}); return library.listLibraryAssets(account, filters); },
    resolve: library.resolveLibraryScopedAssetSelections,
    brief: async (prompt: string, source?: string) => {
      briefCalls += 1;
      assert.ok(prompt.includes(String(node.config.instruction)));
      assert.equal(source, scene ? undefined : original);
      return { subject: scene ? "公园双人场景" : "G6方向盘正面", requirements: scene ? [] : ["目标 G6"], searchTerms: scene ? ["公园"] : ["方向盘", "steering wheel"], rankingTerms: scene ? ["公园", "双人"] : ["G6", "方向盘"] };
    },
    vision: async (prompt: string, images: string[]) => {
      visionCalls += 1;
      assert.ok(images.length <= 8);
      assert.ok(prompt.includes(scene ? "公园" : "目标 G6"));
      if (!scene) assert.equal(images[0], original);
      return malformed ? "bad JSON" : JSON.stringify({ ids: selectedIds, reason: selectedIds.length ? "正面方向与景别更接近；型号符合目标" : "候选不符合要求" });
    },
    preview: async (asset: LibraryAsset) => { previewCalls += 1; return `data:image/webp;base64,${Buffer.from(asset.id).toString("base64")}`; },
    verifyOriginal: async () => { originalChecks += 1; },
  };
  let checkpoint: CanvasNodeRun | undefined;
  const inputs = { image: [{ kind: "images" as const, items: [{ url: original }] }] };
  const context = { runId: "fixture-run", node, inputs, account: actor, onInternalMetadataUpdate: async (metadata: NonNullable<CanvasNodeRun["internalMetadata"]>) => {
    checkpoint = await db.saveCanvasNodeRunToDb({ id: "checkpoint", nodeId: node.id, nodeType: node.type, runId: "fixture-run", attempt: 1, inputs, outputs: {}, status: "running", internalMetadata: metadata, createdAt: now, updatedAt: now });
  } };
  let result = await matchCanvasReferences(context, deps);
  assert.equal(result.failure, undefined);
  assert.deepEqual(result.internalMetadata?.referenceMatch?.selection?.ids, ["b"]);
  assert.equal(result.internalMetadata?.referenceMatch?.candidates?.[1].id, "b", "visual selection chooses the second candidate rather than always the first");
  assert.equal(result.outputs.images.kind === "images" && result.outputs.images.items[0].url, "https://fixture.invalid/b.jpg");
  assert.ok(queries.filter((item) => item.search).every((item) => item.collectionId === root.id && item.includeDescendants === false));
  assert.ok(queries.filter((item) => item.search).reduce((sum, item) => sum + (item.limit || 0), 0) <= 100);
  assert.ok(!JSON.stringify(checkpoint?.internalMetadata).includes("data:image"));
  const persisted = await db.getCanvasNodeRunFromDb("checkpoint");
  const priorCalls = [briefCalls, visionCalls, previewCalls];
  result = await matchCanvasReferences({ ...context, previousNodeRun: persisted }, deps);
  assert.deepEqual([briefCalls, visionCalls, previewCalls], priorCalls, "real persisted selection resumes without model calls");
  assert.equal(originalChecks, 2, "original availability is checked on resume too");
  const changed = { ...node, config: { ...node.config, instruction: `${node.config.instruction}，注意清晰度` } };
  const changedDeps = { ...deps, brief: async () => { briefCalls += 1; return persisted!.internalMetadata!.referenceMatch!.brief; } };
  await matchCanvasReferences({ ...context, node: changed, previousNodeRun: persisted }, changedDeps);
  assert.equal(briefCalls, priorCalls[0] + 1, "input/config changes invalidate checkpoints");
  await db.replaceLibraryAssetCollectionsFromDb("b", [child.id]);
  await assert.rejects(matchCanvasReferences({ ...context, previousNodeRun: persisted }, deps), /范围|访问/);
  await db.replaceLibraryAssetCollectionsFromDb("b", [root.id]);
  await db.saveLibraryAssetToDb({ ...assets[1], updatedAt: "2026-11-17T01:00:00.000Z" });
  await assert.rejects(matchCanvasReferences({ ...context, previousNodeRun: persisted }, deps), /修改|访问/);

  scene = true; selectedIds = ["d"];
  node.config.instruction = "寻找公园双人场景";
  result = await matchCanvasReferences({ ...context, inputs: {} }, deps);
  assert.equal(result.outputs.images.kind === "images" && result.outputs.images.items[0].url, "https://fixture.invalid/d.jpg");
  selectedIds = [];
  result = await matchCanvasReferences({ ...context, inputs: {} }, deps);
  assert.match(result.failure!, /未找到合适参考/);
  assert.equal(result.outputs.images, undefined);
  selectedIds = ["forged"];
  await assert.rejects(matchCanvasReferences({ ...context, inputs: {} }, deps), /候选范围/);
  selectedIds = ["d"]; malformed = true;
  await assert.rejects(matchCanvasReferences({ ...context, inputs: {} }, deps), /JSON/);
  malformed = false;
  await assert.rejects(matchCanvasReferences({ ...context, inputs: {} }, { ...deps, verifyOriginal: async () => { throw new Error("fixture original unavailable"); } }), /unavailable/);
  await assert.rejects(matchCanvasReferences({ ...context, inputs: {} }, { ...deps, preview: async () => { throw new Error("fixture thumbnail unavailable"); } }), /thumbnail/);
  const beforeDenied = briefCalls;
  await assert.rejects(matchCanvasReferences({ ...context, account: other, inputs: {} }, deps), /not found|read/i);
  assert.equal(briefCalls, beforeDenied, "denied scope cannot invoke a model");
  await assert.rejects(matchCanvasReferences({ ...context, inputs: { image: [{ kind: "images", items: [{ url: original }, { url: original }] }] } }, deps), /逐图迭代/);
  node.config.instruction = "";
  await assert.rejects(matchCanvasReferences({ ...context, inputs: {} }, deps), /非空文字/);
  const cancelled = new AbortController(); cancelled.abort();
  node.config.instruction = "寻找公园双人场景";
  await assert.rejects(matchCanvasReferences({ ...context, inputs: {}, signal: cancelled.signal }, deps), /abort/i);
  console.log("Reference matching SQLite: effective worker roles/disabled accounts, private/team/descendant/smart scope, second-candidate/original output, text-only scenes, persistent resume/invalidation, no-match, invalid IDs/JSON, media failures and cancellation passed.");
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
