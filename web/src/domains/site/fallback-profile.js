/**
 * 站主资料本地兜底快照（在首次离线或后端未就绪时为公共站与构建期静态壳提供默认文案）。
 */
const about = "后端开发，喜欢 Linux、容器和终端";
const email = "frozenfish233@outlook.com";

export const profile = {
  username: "felix",
  name: "Felix",
  siteName: "冻鱼的小站",
  hostname: "frozenf1sh.top",
  home: "/home/felix",
  github: "frozenf1sh",
  githubUrl: "https://github.com/frozenf1sh",
  about,
  email,
  interests: ["Golang", "云原生", "深度学习", "图形学", "Rust"],
  pod: {
    namespace: "frozenf1sh.top",
    labels: { role: "backend" },
    annotations: { about },
    status: "Running",
  },
};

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
    handle: email,
    href: `mailto:${email}`,
    copyValue: email,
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
