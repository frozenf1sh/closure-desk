/**
 * 书桌画作展陈元信息辅助工具（纯函数，无静态图片依赖）。
 */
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

/** 计算相框和缩略图的 CSS object-position 百分比焦点。 */
export function artworkPosition(photo) {
  const x = Number.isFinite(photo.focalX) ? photo.focalX : 50;
  const y = Number.isFinite(photo.focalY) ? photo.focalY : 25;
  return `${x}% ${y}%`;
}
