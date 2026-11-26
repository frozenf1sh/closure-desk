import { createFileSystem } from "./files.js";
import { appendCommand, appendJson } from "./highlight.js";
import { banner, profile, welcomeCommands } from "./profile.js";
import { createShell } from "./shell.js";
import "./terminal.css";

/** 挂载书桌主锚点——干净的 ASCII 风格真实交互终端（免 VFS 只读领域投影）。 */
export function mountTerminal(root, { baseUrl, posts, projects = [], postHref, openArticle, openProjects, photoStack, toggleMode, cdPlayer }) {
  root.innerHTML = `<div class="terminal-shell" data-scroll>
    <div class="terminal-history" role="log"></div>
    <form class="terminal-form">
      <span class="terminal-prompt" aria-hidden="true"></span>
      <div class="terminal-input-wrap">
        <div class="terminal-input-ink" aria-hidden="true"></div>
        <input class="terminal-input" role="combobox" aria-label="命令" aria-autocomplete="list"
          aria-expanded="false" aria-controls="desk-term-completions" placeholder="▌"
          autocomplete="off" autocapitalize="off" spellcheck="false">
      </div>
    </form>
    <div class="terminal-completions" id="desk-term-completions" role="listbox" aria-label="补全候选" hidden></div>
  </div>`;

  const shell = root.firstElementChild;
  const history = root.querySelector(".terminal-history");
  const form = root.querySelector(".terminal-form");
  const formPrompt = form.querySelector(".terminal-prompt");
  const input = root.querySelector(".terminal-input");
  const ink = root.querySelector(".terminal-input-ink");
  const suggestions = root.querySelector(".terminal-completions");

  const projectEntries = Object.fromEntries(projects.map((p) => [
    `项目/${p.slug}.md`,
    { text: `# ${p.name} (${p.code})\n\n${p.tagline}\n\n${p.description}\n\nStack: ${p.techStack.join(", ")}\nRepo:  ${p.repoUrl || "-"}\n` },
  ]));

  const files = createFileSystem({
    home: profile.home,
    baseUrl,
    directories: ["文章", "项目"],
    entries: {
      ...Object.fromEntries(posts.map(({ slug, source }) => [`文章/${slug}.md`, { text: source }])),
      ...projectEntries,
    },
  });

  const terminal = createShell({ profile, files, posts }, [
    {
      name: "projects",
      usage: "projects [open]",
      description: "查看项目清单或打开项目 LAB 空间",
      complete: ({ args }) => args.length ? [] : ["open"],
      run: (args) => {
        if (args[0] === "open") {
          openProjects?.();
          return "正在切换至项目 LAB…";
        }
        return projects.map((p) => `${p.code}  ${p.name} — ${p.tagline}`).join("\n") || "暂无项目";
      },
    },
    {
      name: "flip",
      usage: "flip [prev|next]",
      description: "翻动书桌上的方舟相片叠",
      complete: ({ args }) => args.length ? [] : ["next", "prev"],
      run: (args) => {
        const dir = args[0] === "prev" ? -1 : 1;
        const next = photoStack?.flip(dir);
        return next ? `已翻到 → ${next.artistName ? `Illust. ${next.artistName}` : next.title}` : "相片叠不可用";
      },
    },
    {
      name: "theme",
      usage: "theme [light|dark|toggle]",
      description: "切换浅雾白 / 夜墨书桌模式",
      complete: ({ args }) => args.length ? [] : ["light", "dark", "toggle"],
      run: (args) => {
        const mode = toggleMode?.(args[0] ?? "toggle");
        return `当前书桌模式：${mode === "dark" ? "夜墨" : "浅雾白"}`;
      },
    },
    {
      name: "music",
      usage: "music [play|next]",
      description: "控制塞壬唱片播放",
      complete: ({ args }) => args.length ? [] : ["play", "next"],
      run: (args) => {
        if (args[0] === "next") {
          cdPlayer?.next();
          return `已切换下一首：${cdPlayer?.current?.title ?? ""}`;
        }
        cdPlayer?.togglePlay();
        return `塞壬唱片：${cdPlayer?.current?.title ?? ""}`;
      },
    },
  ]);

  const commands = [...welcomeCommands];
  let cursor = commands.length;
  let queue = Promise.resolve();
  let completing = null;
  let selected = 0;
  let composing = false;

  function promptText() {
    const cwd = terminal.cwd;
    const shown = cwd === profile.home || cwd.startsWith(profile.home + "/")
      ? "~" + cwd.slice(profile.home.length)
      : cwd;
    return `${profile.username}@${profile.hostname}:${shown}$ `;
  }

  function appendRow(row) {
    history.append(row);
    if (history.childElementCount > 120) history.firstElementChild.remove();
  }

  function printCommand(line) {
    const row = document.createElement("p");
    row.className = "terminal-row command";
    const span = document.createElement("span");
    span.className = "terminal-prompt";
    span.setAttribute("aria-hidden", "true");
    span.textContent = promptText();
    row.append(span);
    appendCommand(row, line);
    appendRow(row);
  }

  function print(text, kind = "output") {
    const row = document.createElement("p");
    row.className = kind === "output" ? "terminal-row output" : `terminal-row output ${kind}`;
    if (kind === "json") appendJson(row, text);
    else row.textContent = text;
    appendRow(row);
  }

  function printPosts(matches) {
    const list = document.createElement("ul");
    list.className = "terminal-results";
    for (const post of matches) {
      const item = document.createElement("li");
      const link = document.createElement("a");
      link.href = postHref(post.slug);
      link.dataset.blogLink = "";
      link.textContent = post.title;
      const slug = document.createElement("span");
      slug.textContent = post.slug;
      item.append(link, slug);
      list.append(item);
    }
    appendRow(list);
  }

  const revealPrompt = () => { shell.scrollTop = shell.scrollHeight; };

  function run(line, follow = false) {
    queue = queue.then(async () => {
      printCommand(line);
      const result = await terminal.execute(line);
      if (result.clear) history.replaceChildren();
      if (result.text !== undefined) print(result.text, result.kind);
      if (result.posts) printPosts(result.posts);
      formPrompt.textContent = promptText();
      if (follow || document.activeElement === input) revealPrompt();
      if (result.openPost) openArticle(result.openPost, { origin: input, keyboard: true });
    });
  }

  function renderWelcome() {
    history.replaceChildren();
    const art = document.createElement("pre");
    art.className = "terminal-banner";
    art.setAttribute("role", "img");
    art.setAttribute("aria-label", "Felix");
    art.textContent = banner;
    appendRow(art);
    formPrompt.textContent = promptText();
    for (const line of welcomeCommands) run(line);
  }
  renderWelcome();

  function syncInkScroll() { ink.scrollLeft = input.scrollLeft; }
  function paintInput() {
    ink.replaceChildren();
    appendCommand(ink, input.value);
    syncInkScroll();
    requestAnimationFrame(syncInkScroll);
  }

  function hideSuggestions() {
    completing = null;
    suggestions.hidden = true;
    input.setAttribute("aria-expanded", "false");
    input.removeAttribute("aria-activedescendant");
  }

  function accept(candidate, { start, end }) {
    const raw = candidate.value;
    const value = /[\s"'\\]/.test(raw) ? '"' + raw.replace(/["\\]/g, "\\$&") + '"' : raw;
    const suffix = input.value.slice(end);
    const space = raw.endsWith("/") || /^\s/.test(suffix) ? "" : " ";
    input.setRangeText(value + space, start, end, "end");
    hideSuggestions();
    paintInput();
    input.focus({ preventScroll: true });
    revealPrompt();
  }

  function selectCandidate(index) {
    const options = [...suggestions.children];
    selected = (index + options.length) % options.length;
    options.forEach((option, position) => option.setAttribute("aria-selected", String(position === selected)));
    const option = options[selected];
    input.setAttribute("aria-activedescendant", option.id);
    if (option.offsetTop < suggestions.scrollTop) suggestions.scrollTop = option.offsetTop;
    else if (option.offsetTop + option.offsetHeight > suggestions.scrollTop + suggestions.clientHeight) {
      suggestions.scrollTop = option.offsetTop + option.offsetHeight - suggestions.clientHeight;
    }
  }

  function showSuggestions(completion) {
    completing = completion;
    const options = completion.candidates.map((candidate, index) => {
      const option = document.createElement("button");
      option.type = "button";
      option.tabIndex = -1;
      option.id = `desk-term-opt-${index}`;
      option.setAttribute("role", "option");
      option.textContent = candidate.label ?? candidate.value;
      option.addEventListener("pointerdown", (e) => e.preventDefault());
      option.addEventListener("click", () => accept(candidate, completion));
      return option;
    });
    suggestions.replaceChildren(...options);
    suggestions.hidden = false;
    input.setAttribute("aria-expanded", "true");
    selectCandidate(0);
    revealPrompt();
  }

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (composing) return;
    const value = input.value.trim();
    input.value = "";
    hideSuggestions();
    paintInput();
    if (!value) return;
    commands.push(value);
    if (commands.length > 60) commands.shift();
    cursor = commands.length;
    run(value, true);
  });

  input.addEventListener("keydown", (event) => {
    if (event.key === "Tab") {
      event.preventDefault();
      if (composing || event.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
      if (completing) { selectCandidate(selected + (event.shiftKey ? -1 : 1)); return; }
      if (event.shiftKey || !input.value.trim()) return;
      const completion = terminal.complete(input.value, input.selectionStart);
      if (completion.candidates.length === 1) accept(completion.candidates[0], completion);
      else if (completion.candidates.length > 1) showSuggestions(completion);
      return;
    }
    if (composing || event.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
    if (completing) {
      if (event.key === "Escape") { event.preventDefault(); hideSuggestions(); }
      else if (event.key === "Enter") { event.preventDefault(); accept(completing.candidates[selected], completing); }
      else if (event.key === "ArrowUp" || event.key === "ArrowDown") {
        event.preventDefault();
        selectCandidate(selected + (event.key === "ArrowUp" ? -1 : 1));
      }
      return;
    }
    if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
    event.preventDefault();
    cursor = Math.max(0, Math.min(commands.length, cursor + (event.key === "ArrowUp" ? -1 : 1)));
    input.value = commands[cursor] ?? "";
    paintInput();
  });

  input.addEventListener("input", () => { hideSuggestions(); paintInput(); });
  input.addEventListener("compositionstart", () => { composing = true; form.classList.add("is-composing"); });
  input.addEventListener("compositionend", () => { composing = false; form.classList.remove("is-composing"); paintInput(); });
  input.addEventListener("scroll", syncInkScroll);
  input.addEventListener("blur", hideSuggestions);
  input.addEventListener("focus", revealPrompt);
  shell.addEventListener("click", (event) => {
    if (event.target.closest("a, button, input") || !getSelection()?.isCollapsed) return;
    input.focus({ preventScroll: true });
    revealPrompt();
  });

  return {
    shell,
    focus() {
      input.focus({ preventScroll: true });
      revealPrompt();
    },
    clearOrReset() {
      if (history.childElementCount > 0) {
        history.replaceChildren();
      } else {
        renderWelcome();
      }
      input.focus({ preventScroll: true });
      revealPrompt();
    },
  };
}
