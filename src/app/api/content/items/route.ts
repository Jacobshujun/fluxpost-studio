import { NextResponse } from "next/server";
import {
  contentPoolItemWithoutRaw,
  contentPoolProjectSummary,
  createSourceItem,
  deleteSourceItem,
  getContentPoolSnapshot,
  stripContentPoolSnapshotRaw,
  updateSourceItem,
} from "@/lib/content-pool";
import { requireContentPoolCollectionWriteTarget } from "@/lib/content-pool-collections";
import { isWorkspaceSignInError, requireWorkspaceAccount } from "@/lib/workspace-accounts";
import type { NormalizedSourceItem } from "@/lib/types";

export const runtime = "nodejs";

export async function GET(request: Request) {
  try {
    const account = await requireWorkspaceAccount(request);
    const url = new URL(request.url);
    const query = url.searchParams.get("query") || undefined;
    const snapshot = await getContentPoolSnapshot(query, account);
    return NextResponse.json(stripContentPoolSnapshotRaw(snapshot));
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Failed to read content items" },
      { status: isWorkspaceSignInError(error) ? 401 : 500 },
    );
  }
}

export async function POST(request: Request) {
  try {
    const account = await requireWorkspaceAccount(request);
    const body = (await request.json()) as { query?: string; item?: NormalizedSourceItem; collectionId?: string };
    if (!body.query?.trim()) return NextResponse.json({ error: "Query is required" }, { status: 400 });
    if (!body.item) return NextResponse.json({ error: "Item is required" }, { status: 400 });
    const collectionId = typeof body.collectionId === "string" ? body.collectionId.trim() : "";
    if (collectionId) await requireContentPoolCollectionWriteTarget(account, collectionId);
    const result = await createSourceItem(body.query.trim(), body.item, account, { collectionId: collectionId || undefined });
    return NextResponse.json({
      item: contentPoolItemWithoutRaw(result.item),
      project: contentPoolProjectSummary(result.project),
    });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Failed to create content item" },
      { status: isWorkspaceSignInError(error) ? 401 : 400 },
    );
  }
}

export async function PATCH(request: Request) {
  try {
    const account = await requireWorkspaceAccount(request);
    const body = (await request.json()) as { id?: string; patch?: Partial<NormalizedSourceItem>; manualEdit?: boolean };
    if (!body.id) return NextResponse.json({ error: "Item id is required" }, { status: 400 });
    const patch = { ...body.patch };
    delete patch.cachedImageUrlsBySource;
    const item = await updateSourceItem(body.id, patch, account, { manualEdit: body.manualEdit === true });
    return NextResponse.json({ item: contentPoolItemWithoutRaw(item) });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Failed to update content item" },
      { status: isWorkspaceSignInError(error) ? 401 : 400 },
    );
  }
}

export async function DELETE(request: Request) {
  try {
    const account = await requireWorkspaceAccount(request);
    const url = new URL(request.url);
    const id = url.searchParams.get("id");
    if (!id) return NextResponse.json({ error: "Item id is required" }, { status: 400 });
    await deleteSourceItem(id, account);
    return NextResponse.json({ status: "deleted" });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Failed to delete content item" },
      { status: isWorkspaceSignInError(error) ? 401 : 400 },
    );
  }
}
