import { NextResponse } from "next/server";
import { setCanvasWorkflowFavoriteInDb } from "@/lib/database";
import { isWorkspaceSignInError, requireWorkspaceAccount } from "@/lib/workspace-accounts";

export const runtime = "nodejs";
type RouteContext = { params: Promise<{ id: string }> };

export function PUT(request: Request, context: RouteContext) {
  return setFavorite(request, context, true);
}

export function DELETE(request: Request, context: RouteContext) {
  return setFavorite(request, context, false);
}

async function setFavorite(request: Request, context: RouteContext, isFavorite: boolean) {
  try {
    const actor = await requireWorkspaceAccount(request);
    if (!await setCanvasWorkflowFavoriteInDb(actor, (await context.params).id, isFavorite)) {
      return NextResponse.json({ error: "工作流不存在或无权访问。" }, { status: 404 });
    }
    return NextResponse.json({ isFavorite });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "收藏操作失败。" }, {
      status: isWorkspaceSignInError(error) ? 401 : 500,
    });
  }
}
