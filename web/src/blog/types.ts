/** 文章中可跳转的章节。 */
export interface PostHeading {
  id: string;
  label: string;
  level: number;
}

/** 列表与归档使用的公开文章摘要。 */
export interface PostSummary {
  id?: string;
  slug: string;
  title: string;
  date: string;
  description: string;
  tags: string[];
  wordCount?: number;
  readingMinutes?: number;
  archivePosition?: number;
}

/** 完整文章详情（供阅读器、直达页及静态预览共用）。 */
export interface Post extends PostSummary {
  html: string;
  headings: PostHeading[];
  source?: string;
  previous?: { slug: string; title: string } | null;
  next?: { slug: string; title: string } | null;
  snapshotId?: string;
}
