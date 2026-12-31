import MarkdownIt from "markdown-it";
import markdownItShiki from "@shikijs/markdown-it";
import { parse } from "yaml";
import { escapeHtml } from "../../shared/dom/html.ts";
import { postSlug } from "./routes.ts";

const markdown = new MarkdownIt({ html: true });
markdown.use(await markdownItShiki({
  themes: {
    light: "github-light",
    dark: "github-dark",
  },
  defaultColor: false,
  langs: ["javascript", "typescript", "json", "bash", "shellscript", "go", "rust", "python", "java", "c", "cpp", "csharp", "css", "html", "xml", "yaml", "toml", "sql", "diff", "dockerfile", "markdown"],
  fallbackLanguage: "text",
  trimEndingNewline: false,
}));

const CALLOUT_LABELS = { note: "提示", tip: "小贴士", warning: "注意", danger: "警告" };
const CALLOUT_ALIASES = {
  note: "note", info: "note", abstract: "note", summary: "note", tldr: "note",
  tip: "tip", hint: "tip", success: "tip", check: "tip", done: "tip",
  warning: "warning", caution: "warning", attention: "warning", important: "warning",
  danger: "danger", error: "danger", fail: "danger", failure: "danger", bug: "danger",
};
const CALLOUT_HEADER_RE = /^\[!([a-zA-Z]+)\][+-]?(?:[ \t]+(.*))?$/;

// 将 Obsidian / GFM 风格的 > [!note|tip|warning|danger] 引用块转换为受控提示块 token。
markdown.core.ruler.after("block", "callout_blockquote", (state) => {
  const tokens = state.tokens;
  for (let i = 0; i < tokens.length; i++) {
    if (tokens[i].type !== "blockquote_open") continue;
    const pOpen = tokens[i + 1];
    const inline = tokens[i + 2];
    const pClose = tokens[i + 3];
    if (!pOpen || pOpen.type !== "paragraph_open" || !inline || inline.type !== "inline" || !pClose || pClose.type !== "paragraph_close") {
      continue;
    }
    const lines = inline.content.split(/\r?\n/);
    const match = lines[0].trim().match(CALLOUT_HEADER_RE);
    if (!match) continue;
    const variant = CALLOUT_ALIASES[match[1].toLowerCase()];
    if (!variant) continue;

    // 寻找配对的 blockquote_close。
    let depth = 0;
    let closeIdx = -1;
    for (let j = i; j < tokens.length; j++) {
      if (tokens[j].type === "blockquote_open") depth++;
      else if (tokens[j].type === "blockquote_close") {
        depth--;
        if (depth === 0) {
          closeIdx = j;
          break;
        }
      }
    }
    if (closeIdx < 0) continue;

    const title = (match[2] || "").trim() || CALLOUT_LABELS[variant];
    tokens[i].type = "callout_open";
    tokens[i].tag = "div";
    tokens[i].meta = { variant, title };
    tokens[closeIdx].type = "callout_close";
    tokens[closeIdx].tag = "div";

    if (lines.length === 1) {
      tokens.splice(i + 1, 3);
    } else {
      inline.content = lines.slice(1).join("\n");
    }
  }
});

markdown.renderer.rules.callout_open = (tokens, index) => {
  const { variant, title } = tokens[index].meta;
  return `<div class="post-callout post-callout-${variant}"><div class="post-callout-title">${escapeHtml(title)}</div>\n`;
};
markdown.renderer.rules.callout_close = () => "</div>\n";

const renderFence = markdown.renderer.rules.fence;
markdown.renderer.rules.fence = (tokens, index, options, env, renderer) => {
  const language = tokens[index].info.trim().split(/\s+/)[0] || "text";
  const highlighted = renderFence(tokens, index, options, env, renderer);
  return `<div class="post-code"><div class="post-code-bar"><span>${escapeHtml(language)}</span><button type="button" class="post-code-copy" hidden>复制</button></div>${highlighted}</div>\n`;
};
markdown.renderer.rules.table_open = () => '<div class="post-table-wrap" tabindex="0" role="region" aria-label="表格，可横向滚动"><table>\n';
markdown.renderer.rules.table_close = () => '</table></div>\n';

/** 与后端 Go goldmark 扩展对齐的 LaTeX 块级（$$...$$）与行内（$...$）解析规则。 */
function hasUnescapedDoubleDollarSuffix(text) {
  if (!text.endsWith("$$")) return false;
  let backslashes = 0;
  for (let i = text.length - 3; i >= 0 && text[i] === "\\"; i--) backslashes += 1;
  return backslashes % 2 === 0;
}

markdown.block.ruler.before("fence", "math_block", (state, startLine, endLine, silent) => {
  const startPos = state.bMarks[startLine] + state.tShift[startLine];
  const maxPos = state.eMarks[startLine];
  if (state.sCount[startLine] - state.blkIndent > 3) return false;
  const firstLine = state.src.slice(startPos, maxPos);
  if (!firstLine.startsWith("$$") || firstLine.startsWith("$$$")) return false;
  if (silent) return true;

  const rest = firstLine.slice(2);
  const trimmed = rest.trim();
  const lines = [];
  let nextLine = startLine + 1;

  if (trimmed && hasUnescapedDoubleDollarSuffix(trimmed)) {
    const inner = trimmed.slice(0, -2).trim();
    if (!inner) return false;
    lines.push(inner);
  } else {
    if (trimmed) lines.push(rest);
    for (; nextLine < endLine; nextLine++) {
      const lineStart = state.bMarks[nextLine] + state.tShift[nextLine];
      const lineEnd = state.eMarks[nextLine];
      const rawLine = state.src.slice(lineStart, lineEnd);
      const trimmedRight = rawLine.trimEnd();
      if (state.sCount[nextLine] - state.blkIndent <= 3 && trimmedRight.trim() === "$$") {
        nextLine += 1;
        break;
      }
      if (hasUnescapedDoubleDollarSuffix(trimmedRight)) {
        const before = trimmedRight.slice(0, -2);
        if (before.trim()) lines.push(before);
        nextLine += 1;
        break;
      }
      lines.push(rawLine);
    }
  }

  const content = lines.join("\n").trim();
  if (!content) return false;
  const token = state.push("math_block", "div", 0);
  token.block = true;
  token.content = content;
  token.map = [startLine, nextLine];
  state.line = nextLine;
  return true;
}, { alt: ["paragraph", "reference", "blockquote", "list"] });

markdown.inline.ruler.after("backticks", "math_inline", (state, silent) => {
  const src = state.src;
  const start = state.pos;
  const max = state.posMax;
  if (src[start] !== "$" || start + 2 > max) return false;

  const display = src[start + 1] === "$";
  if (display && src[start + 2] === "$") return false;
  if (!display && /\s/.test(src[start + 1])) return false;

  let pos = start + (display ? 2 : 1);
  let found = -1;
  while (pos < max) {
    const ch = src[pos];
    if (ch === "\\" && pos + 1 < max && src[pos + 1] !== "\n") {
      pos += 2;
      continue;
    }
    if (ch === "`" && src.indexOf("`", pos + 1) !== -1) return false;
    if (ch === "\n" && (pos + 1 >= max || src[pos + 1] === "\n")) return false;
    if (ch === "$") {
      if (display) {
        if (src[pos + 1] === "$") {
          found = pos;
          break;
        }
        return false;
      }
      const nextCh = src[pos + 1] || "";
      const prevCh = src[pos - 1] || "";
      if (nextCh !== "$" && !/[0-9]/.test(nextCh) && !/\s/.test(prevCh) && pos > start + 1) {
        found = pos;
        break;
      }
      return false;
    }
    pos += 1;
  }

  if (found < 0) return false;
  const content = src.slice(start + (display ? 2 : 1), found);
  const normalized = display ? content.trim() : content;
  if (!normalized) return false;

  if (!silent) {
    const token = state.push(display ? "math_inline_display" : "math_inline", "span", 0);
    token.content = normalized;
  }
  state.pos = found + (display ? 2 : 1);
  return true;
});

markdown.renderer.rules.math_block = (tokens, index) =>
  `<div class="post-math-block">${escapeHtml(tokens[index].content)}</div>\n`;
markdown.renderer.rules.math_inline = (tokens, index) =>
  `<span class="post-math-inline">${escapeHtml(tokens[index].content)}</span>`;
markdown.renderer.rules.math_inline_display = (tokens, index) =>
  `<span class="post-math-block">${escapeHtml(tokens[index].content)}</span>`;

const ALT_SIZE_RE = /^(.*?)\|\s*(\d{1,4}(?:px|%)?)(?:\s*[xX×]\s*(\d{1,4}(?:px)?))?\s*$/;

function parseImageDim(raw, allowPercent) {
  const s = String(raw || "").trim().toLowerCase();
  if (!s) return null;
  if (s.endsWith("%")) {
    if (!allowPercent) return null;
    const n = Number(s.slice(0, -1));
    if (!Number.isInteger(n) || n < 10 || n > 100) return null;
    return { value: n, isPercent: true };
  }
  const n = Number(s.replace(/px$/, ""));
  if (!Number.isInteger(n) || n < 16 || n > 2400) return null;
  return { value: n, isPercent: false };
}

function applyImageSize(token) {
  const altText = (token.children ?? []).map((child) => child.content).join("");
  const match = altText.match(ALT_SIZE_RE);
  if (!match) return;
  const [, cleanAlt, wRaw, hRaw] = match;
  let widthDim = null;
  let heightDim = null;
  if (!hRaw) {
    widthDim = parseImageDim(wRaw, true);
    if (!widthDim) return;
  } else {
    widthDim = parseImageDim(wRaw, false);
    heightDim = parseImageDim(hRaw, false);
    if (!widthDim || !heightDim) return;
  }

  const trimmedAlt = cleanAlt.trim();
  if (token.children && token.children.length > 0) {
    token.children[0].content = trimmedAlt;
    token.children.length = 1;
  }
  token.content = trimmedAlt;

  if (widthDim && heightDim) {
    token.attrSet("width", String(widthDim.value));
    token.attrSet("height", String(heightDim.value));
    token.attrSet("style", `width:${widthDim.value}px;aspect-ratio:${widthDim.value}/${heightDim.value}`);
  } else if (widthDim.isPercent) {
    token.attrSet("style", `width:${widthDim.value}%`);
  } else {
    token.attrSet("width", String(widthDim.value));
    token.attrSet("style", `width:${widthDim.value}px`);
  }
}

function rewriteImages(tokens, slug) {
  for (const token of tokens) {
    if (token.type === "image") {
      const src = token.attrGet("src");
      if (src && !/^(?:[a-z][a-z\d+.-]*:|\/|#)/i.test(src)) {
        const base = new URL(`https://local.invalid/post-assets/${slug}/`);
        const url = new URL(src, base);
        if (url.origin !== base.origin || !url.pathname.startsWith(base.pathname)) {
          throw new Error(`${slug}.md 的图片路径必须位于对应的文章图片目录`);
        }
        token.attrSet("src", `__POST_SITE_ROOT__${url.pathname.slice(1)}${url.search}${url.hash}`);
      }
      applyImageSize(token);
      token.attrSet("loading", "lazy");
    }
    if (token.children) rewriteImages(token.children, slug);
  }
}

export function compilePost(slug, source) {
  const frontMatter = source.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (!postSlug.test(slug) || !frontMatter) throw new Error(`${slug}.md 需要使用英文文件名和 YAML front matter`);
  const { title, date, description, tags = [] } = parse(frontMatter[1]) ?? {};
  if (typeof title !== "string" || !title.trim() || typeof description !== "string" || !description.trim()
      || typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date)
      || !Array.isArray(tags) || tags.some((tag) => typeof tag !== "string" || !tag.trim())) {
    throw new Error(`${slug}.md 的 title、date、description 或 tags 格式不正确`);
  }
  const env = {};
  const tokens = markdown.parse(source.slice(frontMatter[0].length), env);
  const headings = [];
  const usedIds = new Set();
  for (const [index, token] of tokens.entries()) {
    if (token.type !== "heading_open" || token.level !== 0) continue;
    const label = tokens[index + 1].children.map(({ content }) => content).join("").trim();
    if (!label) continue;
    const base = label.toLowerCase().trim().replace(/[^\p{L}\p{N}_\-\s]/gu, "").replace(/\s+/g, "-") || "section";
    let id = base;
    for (let suffix = 2; usedIds.has(id); suffix++) id = `${base}-${suffix}`;
    usedIds.add(id);
    token.attrSet("id", id);
    headings.push({ id, label, level: Number(token.tag.slice(1)) });
  }
  rewriteImages(tokens, slug);
  const html = markdown.renderer.render(tokens, markdown.options, env);
  if (!html.trim()) throw new Error(`${slug}.md 缺少正文`);
  return { slug, title: title.trim(), date, description: description.trim(), tags, html, headings, source };
}
