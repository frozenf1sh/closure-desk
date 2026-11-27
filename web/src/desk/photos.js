import amiyaStarlight from "../assets/photos/amiya-starlight.webp";
import theresaStarlight from "../assets/photos/theresa-starlight.webp";
import theresaBabel from "../assets/photos/theresa-babel.webp";
import amiyaCrown from "../assets/photos/amiya-crown.webp";
import theresaBouquet from "../assets/photos/theresa-bouquet.webp";
import amiyaGreenhouse from "../assets/photos/amiya-greenhouse.webp";
import theresaInk from "../assets/photos/theresa-ink.webp";
import theresaSalon from "../assets/photos/theresa-salon.webp";
import amiyaGarden from "../assets/photos/amiya-garden.webp";

/**
 * 书桌画作展陈模型（对齐后端 gallery.artworks + media_assets 契约）。
 * 预留 artistName / artistUrl / sourcePlatform / sourceUrl 与 focalX / focalY 字段，
 * 后续接入 Postgres + R2 后台标注重载后，前端自动优先呈现画师署名与原图来源。
 */
export const photos = [
  {
    id: "amiya-starlight",
    title: "星海苍焰 · 阿米娅",
    artistName: "",
    artistUrl: "",
    sourcePlatform: "",
    sourceUrl: "",
    characters: ["阿米娅"],
    tone: "amiya",
    focalX: 50,
    focalY: 30,
    url: amiyaStarlight,
  },
  {
    id: "theresa-starlight",
    title: "双翼星穹 · 特蕾西娅 & 阿米娅",
    artistName: "",
    artistUrl: "",
    sourcePlatform: "",
    sourceUrl: "",
    characters: ["特蕾西娅", "阿米娅"],
    tone: "theresa",
    focalX: 50,
    focalY: 24,
    url: theresaStarlight,
  },
  {
    id: "amiya-crown",
    title: "花海冠冕 · 医疗阿米娅",
    artistName: "",
    artistUrl: "",
    sourcePlatform: "",
    sourceUrl: "",
    characters: ["阿米娅"],
    tone: "amiya",
    focalX: 50,
    focalY: 22,
    url: amiyaCrown,
  },
  {
    id: "theresa-babel",
    title: "巴别塔残响 · 特蕾西娅",
    artistName: "",
    artistUrl: "",
    sourcePlatform: "",
    sourceUrl: "",
    characters: ["特蕾西娅"],
    tone: "theresa",
    focalX: 50,
    focalY: 20,
    url: theresaBabel,
  },
  {
    id: "amiya-greenhouse",
    title: "温室雏菊 · 阿米娅",
    artistName: "",
    artistUrl: "",
    sourcePlatform: "",
    sourceUrl: "",
    characters: ["阿米娅"],
    tone: "amiya",
    focalX: 50,
    focalY: 24,
    url: amiyaGreenhouse,
  },
  {
    id: "theresa-bouquet",
    title: "夜鸽蓝束 · 特蕾西娅",
    artistName: "",
    artistUrl: "",
    sourcePlatform: "",
    sourceUrl: "",
    characters: ["特蕾西娅"],
    tone: "theresa",
    focalX: 50,
    focalY: 28,
    url: theresaBouquet,
  },
  {
    id: "theresa-ink",
    title: "文明的存续 · 特蕾西娅",
    artistName: "",
    artistUrl: "",
    sourcePlatform: "",
    sourceUrl: "",
    characters: ["特蕾西娅"],
    tone: "theresa",
    focalX: 50,
    focalY: 28,
    url: theresaInk,
  },
  {
    id: "theresa-salon",
    title: "光影回廊 · 特蕾西娅",
    artistName: "",
    artistUrl: "",
    sourcePlatform: "",
    sourceUrl: "",
    characters: ["特蕾西娅"],
    tone: "theresa",
    focalX: 50,
    focalY: 24,
    url: theresaSalon,
  },
  {
    id: "amiya-garden",
    title: "晨光花束 · 阿米娅",
    artistName: "",
    artistUrl: "",
    sourcePlatform: "",
    sourceUrl: "",
    characters: ["阿米娅"],
    tone: "amiya",
    focalX: 50,
    focalY: 20,
    url: amiyaGarden,
  },
];

export const PLATFORM_LABEL = {
  pixiv: "Pixiv",
  danbooru: "Danbooru",
  twitter: "X / Twitter",
  lofter: "Lofter",
  official: "鹰角官方",
  other: "来源",
};

/** 优先展示画师署名，未标注画师时以 by xxx 占位，后续接入后台标注直接无缝替换。 */
export function artworkCaption(photo) {
  return photo.artistName ? `by ${photo.artistName}` : "by xxx";
}

export function artworkPosition(photo) {
  const x = Number.isFinite(photo.focalX) ? photo.focalX : 50;
  const y = Number.isFinite(photo.focalY) ? photo.focalY : 25;
  return `${x}% ${y}%`;
}
