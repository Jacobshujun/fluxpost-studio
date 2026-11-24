import type { NormalizedSourceItem } from "./types";
import { getCachedImageUrlsBySource } from "./media-url-filter";

export const manualSourceFields = ["title", "contentText", "images"] as const;

// Keep this order authoritative, including an explicitly empty image list.
export function preserveManualSourceFields(previous: NormalizedSourceItem, incoming: NormalizedSourceItem): NormalizedSourceItem {
  const next = { ...incoming, manualEditedFields: previous.manualEditedFields };
  for (const field of previous.manualEditedFields || []) {
    if (field === "images") {
      next.images = previous.images;
      next.downloadedImages = previous.downloadedImages;
      next.cachedImageUrlsBySource = previous.cachedImageUrlsBySource;
      next.visualTagging = previous.visualTagging;
      next.mediaUrls = [...new Set([
        ...previous.images, ...(previous.downloadedImages || []),
        ...(next.videoFrames || []).map((frame) => frame.url),
        ...[next.videoUrl, next.downloadedVideoUrl].filter((url): url is string => Boolean(url)),
      ])];
    } else next[field] = previous[field];
  }
  return next;
}

export function applyManualSourceImages(item: NormalizedSourceItem, images: string[]): NormalizedSourceItem {
  const previousCache = getCachedImageUrlsBySource(item);
  const imagesByCache = new Map(Array.from(previousCache, ([source, cached]) => [cached, source]));
  const retainedCache = new Map(images.flatMap((url) => {
    const cached = previousCache.get(url);
    return cached ? [[url, cached] as const] : [];
  }));
  const downloadedImages = Array.from(retainedCache.values());
  const tags = item.visualTagging?.assets.flatMap((asset) => {
    if (asset.kind !== "image") return [asset];
    const sourceUrl = item.images.includes(asset.url) ? asset.url : imagesByCache.get(asset.url) || asset.url;
    const index = images.indexOf(sourceUrl);
    if (index < 0) return [];
    const url = retainedCache.get(sourceUrl) || sourceUrl;
    return [{ ...asset, id: `image-${index + 1}`, index, url, localPath: url.startsWith("/media/") || url.startsWith("/generated/") ? url : undefined }];
  });
  return {
    ...item, images,
    cachedImageUrlsBySource: Object.fromEntries(retainedCache),
    downloadedImages: downloadedImages.length ? downloadedImages : undefined,
    mediaUrls: [...new Set([
      ...images, ...downloadedImages, ...(item.videoFrames || []).map((frame) => frame.url),
      ...[item.videoUrl, item.downloadedVideoUrl].filter((url): url is string => Boolean(url)),
    ])],
    visualTagging: item.visualTagging ? { ...item.visualTagging, assets: tags || [] } : undefined,
  };
}

export function validateManualSourcePatch(patch: Partial<NormalizedSourceItem>) {
  for (const field of ["title", "contentText"] as const) {
    if (patch[field] !== undefined && typeof patch[field] !== "string") throw new Error(`${field} must be text`);
  }
  if (patch.images !== undefined && (!Array.isArray(patch.images) || patch.images.some((url) =>
    typeof url !== "string" || !/^(https?:\/\/|\/generated\/|\/media\/)/i.test(url) || /[\r\n]/.test(url)))) {
    throw new Error("Images must contain valid image URLs");
  }
}
