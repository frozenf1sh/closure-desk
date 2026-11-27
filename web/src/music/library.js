import { resolveMonsterSiren } from "./adapters/monster-siren.js";

const directory = "../assets/music/";
const files = import.meta.glob("../assets/music/**/*.{mp3,m4a,aac,ogg,opus,wav,flac,webm,MP3,M4A,AAC,OGG,OPUS,WAV,FLAC,WEBM}", {
  eager: true, import: "default", query: "?url",
});
const resources = import.meta.glob("../assets/music/**/*.json", { eager: true, import: "default" });
const adapters = {
  local: async (resource) => ({ title: resource.title, source: resource.source }),
  "monster-siren": resolveMonsterSiren,
};
const order = new Intl.Collator("zh-CN", { numeric: true });

function describe(path, resource) {
  const id = path.slice(directory.length);
  const fileName = id.split("/").at(-1);
  return { ...resource, id, folder: id.includes("/") ? id.slice(0, id.lastIndexOf("/")) : "", fileName: resource.title ?? fileName };
}

export const tracks = [
  ...Object.entries(files).map(([path, source]) => describe(path, { type: "local", title: path.split("/").at(-1).replace(/\.[^.]+$/, ""), source })),
  ...Object.entries(resources).map(([path, resource]) => describe(path, resource)),
].sort((a, b) => order.compare(a.id, b.id));

const PLAYLIST_META = {
  塞壬唱片: { id: "塞壬唱片", name: "塞壬唱片", subtitle: "Monster Siren · 精选人声", badge: "MSR" },
  夜航纯音: { id: "夜航纯音", name: "夜航纯音", subtitle: "Instrumental · 专注氛围", badge: "INST" },
};

function buildPlaylists() {
  const groups = new Map();
  for (const track of tracks) {
    const key = track.folder || "默认歌单";
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(track);
  }
  const orderedKeys = [...groups.keys()].sort((a, b) => {
    if (a === "塞壬唱片") return -1;
    if (b === "塞壬唱片") return 1;
    if (a === "夜航纯音") return -1;
    if (b === "夜航纯音") return 1;
    return order.compare(a, b);
  });
  const list = orderedKeys.map((key) => ({
    id: key,
    name: PLAYLIST_META[key]?.name ?? key,
    subtitle: PLAYLIST_META[key]?.subtitle ?? "自定义歌单",
    badge: PLAYLIST_META[key]?.badge ?? "LIST",
    tracks: groups.get(key),
  }));
  if (list.length > 1) {
    list.push({
      id: "__all__",
      name: "全部曲目",
      subtitle: "全站收录曲库合集",
      badge: "ALL",
      tracks: [...tracks],
    });
  }
  return list;
}

export const playlists = buildPlaylists();

export function resolveResource(resource) {
  const adapter = adapters[resource.type];
  if (!adapter) throw new Error(`Unknown music resource type: ${resource.type}`);
  return adapter(resource);
}
