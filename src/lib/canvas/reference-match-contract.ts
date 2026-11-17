import type { CanvasNodeConfig } from "./types";

export const REFERENCE_MATCH_PROTOCOL = 1;
export const REFERENCE_MATCH_MAX_CANDIDATES = 7;
export const REFERENCE_MATCH_ROW_BUDGET = 100;

export type ReferenceMatchBrief = {
  subject: string;
  requirements: string[];
  searchTerms: string[];
  rankingTerms: string[];
};

export type ReferenceMatchCandidate = {
  id: string;
  name: string;
  url: string;
  sha256: string;
  updatedAt: string;
  description: string;
};

export type ReferenceMatchSelection = { ids: string[]; reason: string };

export type ReferenceMatchMetadata = {
  protocolVersion: typeof REFERENCE_MATCH_PROTOCOL;
  fingerprint: string;
  brief: ReferenceMatchBrief;
  candidates?: ReferenceMatchCandidate[];
  truncated?: boolean;
  selection?: ReferenceMatchSelection;
  updatedAt: string;
};

export const defaultReferenceMatchConfig = {
  instruction: "",
  libraryCollectionId: "",
  librarySmartFolderId: "",
  includeDescendants: true,
  maxReferences: 1,
};

export function validateReferenceMatchConfig(config: CanvasNodeConfig): string[] {
  const errors: string[] = [];
  for (const key of ["libraryCollectionId", "librarySmartFolderId"] as const) {
    const value = config[key];
    if (value !== undefined && (typeof value !== "string" || value.length > 160)) errors.push("AI 参考图匹配：图库范围标识无效。");
  }
  const collection = typeof config.libraryCollectionId === "string" ? config.libraryCollectionId.trim() : "";
  const smart = typeof config.librarySmartFolderId === "string" ? config.librarySmartFolderId.trim() : "";
  if (Boolean(collection) === Boolean(smart)) errors.push("AI 参考图匹配：请选择一个图库集合或智能文件夹。");
  if (!Number.isInteger(config.maxReferences) || Number(config.maxReferences) < 1 || Number(config.maxReferences) > 3) errors.push("AI 参考图匹配：参考图数量必须是 1 到 3 的整数。");
  if (config.includeDescendants !== undefined && typeof config.includeDescendants !== "boolean") errors.push("AI 参考图匹配：子集合设置无效。");
  if (config.instruction !== undefined && (typeof config.instruction !== "string" || config.instruction.length > 12_000)) errors.push("AI 参考图匹配：文字要求必须是最多 12000 字符的文本。");
  return errors;
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("AI 参考图匹配：模型必须返回 JSON 对象。");
  return value as Record<string, unknown>;
}

export function parseReferenceMatchJson(text: string): Record<string, unknown> {
  const normalized = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  let parsed: unknown;
  try { parsed = JSON.parse(normalized); }
  catch { throw new Error("AI 参考图匹配：模型返回的 JSON 无效。"); }
  return record(parsed);
}

function boundedText(value: unknown, field: string, maxLength: number): string {
  if (typeof value !== "string" || !value.trim() || value.length > maxLength) throw new Error(`AI 参考图匹配：模型字段 ${field} 缺失或过长。`);
  return value.trim();
}

function stringList(value: unknown, field: string, maxCount: number, maxLength: number, allowEmpty: boolean): string[] {
  if (!Array.isArray(value) || (!allowEmpty && !value.length) || value.length > maxCount) throw new Error(`AI 参考图匹配：模型字段 ${field} 必须是有效的文本列表。`);
  const result = value.map((item) => boundedText(item, field, maxLength));
  if (new Set(result.map((item) => item.toLocaleLowerCase())).size !== result.length) throw new Error(`AI 参考图匹配：模型字段 ${field} 包含重复项。`);
  return result;
}

export function decodeReferenceMatchBrief(value: unknown): ReferenceMatchBrief {
  const item = record(value);
  return {
    subject: boundedText(item.subject, "subject", 800),
    requirements: stringList(item.requirements, "requirements", 12, 200, true),
    searchTerms: stringList(item.searchTerms, "searchTerms", 4, 80, false),
    rankingTerms: stringList(item.rankingTerms, "rankingTerms", 12, 80, false),
  };
}

export function decodeReferenceMatchSelection(value: unknown, candidates: ReferenceMatchCandidate[], maxReferences: number): ReferenceMatchSelection {
  const item = record(value);
  const ids = stringList(item.ids, "ids", maxReferences, 160, true);
  const available = new Set(candidates.map((candidate) => candidate.id));
  if (ids.some((id) => !available.has(id))) throw new Error("AI 参考图匹配：模型选择了候选范围外的素材。");
  return { ids, reason: boundedText(item.reason, "reason", 1600) };
}

export function referenceMatchReport(metadata: ReferenceMatchMetadata): string {
  const { brief, candidates, selection } = metadata;
  return [
    `匹配需求：${brief.subject}`,
    ...(brief.requirements.length ? [`明确要求：${brief.requirements.join("；")}`] : []),
    `检索词：${brief.searchTerms.join(" / ")}`,
    `复核候选：${candidates?.length ?? 0} 张${metadata.truncated ? "（候选检索达到上限，未覆盖全部结果）" : ""}`,
    ...(candidates || []).map((item, index) => `${index + 1}. ${item.name}${selection?.ids.includes(item.id) ? " [已选]" : ""}`),
    selection ? `选择结果：${selection.ids.length ? `${selection.ids.length} 张` : "无合适参考图"}。${selection.reason}` : "尚未完成视觉复核。",
  ].join("\n");
}
