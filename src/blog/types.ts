/** 文章中可跳转的章节。 */
export interface PostHeading {
  id: string;
  label: string;
  level: number;
}

/** Markdown 构建后供阅读器、归档和终端使用的文章。 */
export interface Post {
  slug: string;
  title: string;
  date: string;
  description: string;
  tags: string[];
  html: string;
  headings: PostHeading[];
  source: string;
}
