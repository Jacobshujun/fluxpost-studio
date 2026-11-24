import { appConfig } from "../config";
import { isManagedTosUrl } from "../runtime-media-storage-core";

export function isDirectOssImageReference(source: string): boolean {
  if (!appConfig.imageOssReferenceDirectEnabled || !source.startsWith("https://")) return false;
  const url = URL.parse(source);
  return Boolean(url && !url.username && !url.password && !url.hash
    && isManagedTosUrl(source, appConfig.ossPublicBaseUrl, appConfig.ossObjectPrefix));
}
