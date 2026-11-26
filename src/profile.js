const about = "后端开发，喜欢 Linux、容器和终端";

export const profile = {
  username: "felix",
  name: "Felix",
  siteName: "冻鱼的小站",
  hostname: "frozenf1sh.top",
  home: "/home/felix",
  github: "frozenf1sh",
  githubUrl: "https://github.com/frozenf1sh",
  about,
  email: "frozenfish233@outlook.com",
  pod: {
    namespace: "frozenf1sh.top",
    labels: { role: "backend" },
    annotations: { about },
    status: "Running",
  },
};

/** 社媒与通讯频道链接板（后端接入后映射 site_profile.social_links JSONB）。 */
export const socialLinks = [
  {
    id: "github",
    label: "GitHub",
    handle: "@frozenf1sh",
    href: "https://github.com/frozenf1sh",
    icon: "github",
    tone: "indigo",
    action: "link",
  },
  {
    id: "douyin",
    label: "抖音",
    handle: "Douyin",
    href: "https://v.douyin.com/BdPK1zZecMg",
    icon: "douyin",
    tone: "cyan",
    action: "link",
  },
  {
    id: "xiaohongshu",
    label: "小红书",
    handle: "REDnote",
    href: "https://xhslink.cn/o/4Dj6V4mo4F8",
    icon: "xiaohongshu",
    tone: "pink",
    action: "link",
  },
  {
    id: "email",
    label: "Email",
    handle: "frozenfish233@outlook.com",
    href: "mailto:frozenfish233@outlook.com",
    copyValue: "frozenfish233@outlook.com",
    icon: "mail",
    tone: "amber",
    action: "copy",
  },
  {
    id: "rss",
    label: "RSS 订阅",
    handle: "feed.xml",
    href: "https://frozenf1sh.top/rss.xml",
    copyValue: "https://frozenf1sh.top/rss.xml",
    icon: "rss",
    tone: "violet",
    action: "copy",
  },
];

/** 站主「Now / 近况」便利贴（后端接入后直接映射 desk_note 表）。 */
export const deskNote = {
  label: "NOW // 近况",
  updatedAt: "11-26",
  items: [
    "打磨个人书桌与后端 Go 契约",
    "折腾 PostgreSQL + Cloudflare R2",
    "卫戍协议可露希尔太可爱了",
  ],
  footer: "ON-AIR · 摸鱼施工中",
};
