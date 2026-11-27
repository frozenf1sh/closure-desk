/**
 * 文章 Markdown YAML Frontmatter 结构化双向同步工具：
 * - 解析文章顶部的 title / date / description / tags，让编辑器顶部可视化控件直接操作；
 * - 保留任何自定义扩展字段与正文原文，序列化结果严格兼容 Go 后端 yaml/v3 解析器。
 */

export interface PostMeta {
  title: string;
  date: string;
  description: string;
  tags: string[];
}

export interface ParsedPostSource {
  meta: PostMeta;
  body: string;
  extraLines: string[];
  hasFrontmatter: boolean;
}

const FM_RE = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n)?/;

export function todayISO(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function unquoteYamlScalar(raw: string): string {
  const s = raw.trim();
  if (!s) return "";
  if (s.startsWith('"') && s.endsWith('"') && s.length >= 2) {
    try {
      return String(JSON.parse(s));
    } catch {
      return s.slice(1, -1);
    }
  }
  if (s.startsWith("'") && s.endsWith("'") && s.length >= 2) {
    return s.slice(1, -1).replace(/''/g, "'");
  }
  return s;
}

function parseInlineList(raw: string): string[] {
  const inner = raw.trim().slice(1, -1).trim();
  if (!inner) return [];
  const items: string[] = [];
  let cur = "";
  let quote: '"' | "'" | "" = "";
  let escaped = false;
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (escaped) {
      cur += ch;
      escaped = false;
      continue;
    }
    if (quote === '"' && ch === "\\") {
      cur += ch;
      escaped = true;
      continue;
    }
    if (quote) {
      cur += ch;
      if (ch === quote) quote = "";
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      cur += ch;
      continue;
    }
    if (ch === ",") {
      const val = unquoteYamlScalar(cur);
      if (val) items.push(val);
      cur = "";
      continue;
    }
    cur += ch;
  }
  const last = unquoteYamlScalar(cur);
  if (last) items.push(last);
  return items;
}

export function parsePostSource(source: string): ParsedPostSource {
  const meta: PostMeta = {
    title: "",
    date: todayISO(),
    description: "",
    tags: [],
  };
  const extraLines: string[] = [];
  const match = source.match(FM_RE);
  if (!match) {
    return { meta, body: source, extraLines, hasFrontmatter: false };
  }

  const lines = match[1].split(/\r?\n/);
  const body = source.slice(match[0].length).replace(/^\r?\n/, "");
  let inTags = false;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (inTags) {
      const seq = line.match(/^\s*-\s+(.*)$/);
      if (seq) {
        const val = unquoteYamlScalar(seq[1]);
        if (val) meta.tags.push(val);
        continue;
      }
      if (!line.trim()) continue;
      inTags = false;
    }

    const kv = line.match(/^([A-Za-z0-9_-]+)\s*:\s*(.*)$/);
    if (!kv) {
      if (line.trim()) extraLines.push(line);
      continue;
    }
    const key = kv[1];
    const val = kv[2].trim();
    if (key === "title") {
      meta.title = unquoteYamlScalar(val);
    } else if (key === "date") {
      meta.date = unquoteYamlScalar(val) || todayISO();
    } else if (key === "description") {
      meta.description = unquoteYamlScalar(val);
    } else if (key === "tags") {
      if (val.startsWith("[") && val.endsWith("]")) {
        meta.tags = parseInlineList(val);
      } else if (!val) {
        inTags = true;
      } else {
        const single = unquoteYamlScalar(val);
        if (single) meta.tags = [single];
      }
    } else {
      extraLines.push(line);
    }
  }

  return { meta, body, extraLines, hasFrontmatter: true };
}

/** 将结构化元数据与纯正文无损合成为标准带 YAML Frontmatter 的 Markdown 文档。 */
export function composePostSource(meta: PostMeta, body: string, extraLines: string[] = []): string {
  const cleanTags = meta.tags.map((t) => t.trim()).filter(Boolean);
  const tagBlock = cleanTags.length > 0
    ? `tags:\n${cleanTags.map((t) => `  - ${JSON.stringify(t)}`).join("\n")}`
    : "tags: []";
  const lines = [
    "---",
    `title: ${JSON.stringify(meta.title.trim())}`,
    `date: ${meta.date.trim() || todayISO()}`,
    `description: ${JSON.stringify(meta.description.trim())}`,
    tagBlock,
    ...extraLines,
    "---",
  ];
  const trimmedBody = body.replace(/^\r?\n+/, "");
  return `${lines.join("\n")}\n\n${trimmedBody}`;
}
