/**
 * Gallery 领域公开只读客户端与模型投影（对应后端 server/internal/gallery）。
 */
import { createClient } from "@connectrpc/connect";
import { GalleryService } from "../../gen/closuredesk/gallery/v1/gallery_pb.ts";
import { MEDIUM_TTL, publicApiCache, publicTransport } from "../../shared/api/public-transport.ts";
import { collectPages } from "../../shared/api/rpc-helpers.ts";
import { resolveAssetUrl } from "../../shared/url/base.ts";

export const galleryClient = createClient(GalleryService, publicTransport);

export interface ArtworkItem {
  id: string;
  artistName: string;
  artistUrl: string;
  sourcePlatform: string;
  sourceUrl: string;
  characters: string[];
  focalX?: number;
  focalY?: number;
  url: string;
}

/** 从本地持久化缓存同步窥视图库作品列表快照。 */
export function peekArtworks(): ArtworkItem[] | undefined {
  return publicApiCache.peekStale<ArtworkItem[]>("gallery:artworks");
}

/** 按展陈顺序分页拉取全部图库作品及其公开媒体地址。 */
export function fetchArtworks(signal?: AbortSignal): Promise<ArtworkItem[]> {
  return publicApiCache.getOrFetch(
    "gallery:artworks",
    async (reqSignal) => collectPages(async (pageToken) => {
      const res = await galleryClient.listArtworks({ page: { pageSize: 100, pageToken } }, { signal: reqSignal });
      return {
        items: res.artworks.map((a) => ({
          id: a.id,
          artistName: a.details?.artistName || "",
          artistUrl: a.details?.artistUrl || "",
          sourcePlatform: a.details?.sourcePlatform || "",
          sourceUrl: a.details?.sourceUrl || "",
          characters: [...(a.details?.characters ?? [])],
          focalX: a.details?.focalX,
          focalY: a.details?.focalY,
          url: a.image?.url ? resolveAssetUrl(a.image.url) : "",
        })),
        nextPageToken: res.nextPageToken,
      };
    }),
    { memoryTtlMs: MEDIUM_TTL, persistTtlMs: MEDIUM_TTL, signal },
  );
}
