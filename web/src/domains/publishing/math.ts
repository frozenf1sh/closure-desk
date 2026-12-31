/**
 * 文章正文 LaTeX 数学公式按需渲染器（基于 KaTeX）：
 * - 仅在容器中检测到公式占位节点时才动态加载 KaTeX JS 与样式表，不含公式的文章零额外开销；
 * - 固定 `trust: false` 与 `throwOnError: false`，防止恶意命令并优雅容错语法笔误；
 * - 兼容阅览室正文与后台分栏实时预览，并具备异步卸载竞态保护。
 */
import type katexType from "katex";

const MATH_SELECTOR = ".post-math-inline, .post-math-block";

let katexLoader: Promise<typeof katexType> | null = null;

function loadKatex(): Promise<typeof katexType> {
  if (!katexLoader) {
    katexLoader = Promise.all([
      import("katex"),
      import("katex/dist/katex.min.css"),
    ])
      .then(([mod]) => mod.default ?? (mod as unknown as typeof katexType))
      .catch((err) => {
        katexLoader = null;
        throw err;
      });
  }
  return katexLoader;
}

/** 扫描并渲染指定容器内的全部行内与块级 LaTeX 公式节点。 */
export async function renderMathInElement(root: ParentNode | null | undefined): Promise<void> {
  if (!root) return;
  const targets = [...root.querySelectorAll<HTMLElement>(MATH_SELECTOR)].filter(
    (el) => el.dataset.mathRendered !== "1",
  );
  if (targets.length === 0) return;

  let katex: typeof katexType;
  try {
    katex = await loadKatex();
  } catch {
    return;
  }

  for (const el of targets) {
    if (!el.isConnected || el.dataset.mathRendered === "1") continue;
    const source = (el.dataset.mathSource ?? el.textContent ?? "").trim();
    if (!source) continue;
    const displayMode = el.classList.contains("post-math-block");
    el.dataset.mathSource = source;
    katex.render(source, el, {
      displayMode,
      throwOnError: false,
      strict: "ignore",
      trust: false,
      errorColor: "var(--closure-pink, #cf5c6e)",
    });
    el.dataset.mathRendered = "1";
  }
}
