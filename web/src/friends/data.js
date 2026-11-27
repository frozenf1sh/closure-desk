import m1inatoAvatar from "../assets/friends/m1inato.webp";
import felixAvatar from "../assets/friends/felix-rosmontis.jpg";

/**
 * 友链通行证初始展示数据（前端样式先行阶段）：
 * - 友链卡保持极简无简介，聚焦头像、站名与域名；
 * - 站主通行证默认信息可在运行期同步实时 Profile（站名、邮箱、站点链接）。
 */
export const friendPasses = [
  {
    id: "m1inato",
    serial: "01",
    code: "PASS // 01",
    name: "m1inato's Blog",
    url: "https://www.m1inato.studio/",
    domain: "m1inato.studio",
    avatar: m1inatoAvatar,
    tone: "indigo",
    role: "FRIEND PASS",
  },
];

export const ownerPass = {
  serial: "00",
  code: "OWNER // 00",
  name: "冻鱼",
  enName: "felix",
  avatar: felixAvatar,
  tone: "cyan",
  interests: [
    "架构设计",
    "关注AI资讯",
    "把所有东西改成Vim键位",
    "Cosplay",
  ],
};
