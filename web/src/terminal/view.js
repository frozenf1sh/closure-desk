import { createFileSystem } from "./files.js";
import { appendCommand, appendJson } from "./highlight.js";
import { banner, profile as fallbackProfile } from "./profile.js";
import { createShell } from "./shell.js";
import "./terminal.css";

/** 按项目展板字段动态格式化终端可读的 Markdown 文本。 */
function formatProjectMarkdown(p, fallbackRepo) {
  const repo = p.repoUrl || fallbackRepo || "-";
  return `# ${p.name}${p.code ? ` (${p.code})` : ""}\n\n${p.tagline}\n\n${p.description}\n\nStack: ${(p.techStack ?? []).join(", ")}\nRepo:  ${repo}\n`;
}

/**
 * 挂载书桌交互终端（免 VFS 只读领域投影）：
 * - ls、补全、search、read 使用后端公开索引；
 * - cat 文章/<slug>.md 走 PublishingService.GetPostSource 惰性读取快照源码；
 * - 资料更新后自动同步提示符、whoami、kubectl describe pod 与 interests.json。
 */
export function mountTerminal(root, {
  baseUrl,
  profile: initialProfile = fallbackProfile,
  posts: initialPosts = [],
  projects: initialProjects = [],
  loadPostSource = null,
  loadProjects = null,
  postHref,
  openArticle,
  openProjects,
  openFriends,
  photoStack,
  toggleMode,
  cdPlayer,
}) {
  root.innerHTML = `<div class="terminal-shell" data-scroll>
    <div class="terminal-history" role="log"></div>
    <form class="terminal-form">
      <span class="terminal-prompt" aria-hidden="true"></span>
      <div class="terminal-input-wrap">
        <div class="terminal-input-ink" aria-hidden="true"></div>
        <input class="terminal-input" id="desk-term-input" name="command" role="combobox" aria-label="命令" aria-autocomplete="list"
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

  let currentProfile = { ...initialProfile };
  let currentPosts = [...initialPosts];
  let currentProjects = [...initialProjects];
  let projectsLoaded = currentProjects.length > 0;
  let userInteracted = false;

  function buildEntries() {
    const entries = {};
    if (Array.isArray(currentProfile.interests) && currentProfile.interests.length > 0) {
      entries["interests.json"] = { text: JSON.stringify(currentProfile.interests, null, 2) };
    }
    for (const post of currentPosts) {
      entries[`文章/${post.slug}.md`] = loadPostSource
        ? { load: () => loadPostSource(post.slug) }
        : { text: post.source ?? "" };
    }
    for (const proj of currentProjects) {
      entries[`项目/${proj.slug}.md`] = {
        text: formatProjectMarkdown(proj, currentProfile.githubUrl),
      };
    }
    return entries;
  }

  const files = createFileSystem({
    home: currentProfile.home,
    baseUrl,
    directories: ["文章", "项目"],
    entries: buildEntries(),
  });

  async function ensureProjects() {
    if (projectsLoaded || !loadProjects) return currentProjects;
    try {
      const items = await loadProjects();
      currentProjects = items;
      projectsLoaded = true;
      files.replaceEntries(buildEntries());
    } catch {
      // 项目服务异常不影响终端其余命令。
    }
    return currentProjects;
  }

  const shellContext = {
    get profile() { return currentProfile; },
    get posts() { return currentPosts; },
    files,
  };

  const terminal = createShell(shellContext, [
    {
      name: "projects",
      usage: "projects [open]",
      description: "查看项目清单或打开项目 LAB 空间",
      complete: ({ args }) => args.length ? [] : ["open"],
      run: async (args) => {
        if (args[0] === "open") {
          openProjects?.();
          return "正在切换至项目 LAB…";
        }
        const list = await ensureProjects();
        return list.map((p) => `${p.code}  ${p.name} — ${p.tagline}`).join("\n") || "暂无项目";
      },
    },
    {
      name: "friends",
      usage: "friends",
      description: "前往罗德岛通行证（友链空间）",
      run: () => {
        openFriends?.();
        return "正在前往罗德岛通行证…";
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
        return next ? `已翻到 → ${next.artistName ? `Illust. ${next.artistName}` : "画廊藏图"}` : "相片叠不可用";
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
        if (!cdPlayer?.current) return "暂未收录可播放曲目";
        if (args[0] === "next") {
          cdPlayer.next();
          return `已切换下一首：${cdPlayer.current?.title ?? ""}`;
        }
        cdPlayer.togglePlay();
        return `塞壬唱片：${cdPlayer.current?.title ?? ""}`;
      },
    },
  ]);

  const welcomeCommands = () => [
    `kubectl describe pod ${currentProfile.username}`,
    "cat interests.json",
  ];

  let commands = [...welcomeCommands()];
  let cursor = commands.length;
  let queue = Promise.resolve();
  let completing = null;
  let selected = 0;
  let composing = false;

  function promptText() {
    const cwd = terminal.cwd;
    const home = currentProfile.home;
    const shown = cwd === home || cwd.startsWith(home + "/")
      ? "~" + cwd.slice(home.length)
      : cwd;
    return `${currentProfile.username}@${currentProfile.hostname}:${shown}$ `;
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
      // 用户执行 ls / cat 涉及项目目录时按需拉取项目索引。
      if (!projectsLoaded && /\b(ls|cat|cd)\b.*项目/.test(line)) {
        await ensureProjects();
      }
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
    art.setAttribute("aria-label", currentProfile.name || currentProfile.username);
    art.textContent = banner;
    appendRow(art);
    formPrompt.textContent = promptText();
    for (const line of welcomeCommands()) run(line);
  }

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
    userInteracted = true;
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

  formPrompt.textContent = promptText();

  return {
    shell,
    setProfile(nextProfile, { replayWelcome = false } = {}) {
      const prevHome = currentProfile.home;
      currentProfile = { ...currentProfile, ...nextProfile };
      files.setHome(currentProfile.home, buildEntries());
      if (terminal.cwd === prevHome && currentProfile.home !== prevHome) {
        terminal.setCwd(currentProfile.home);
      }
      formPrompt.textContent = promptText();
      if (replayWelcome && !userInteracted) {
        commands = [...welcomeCommands()];
        cursor = commands.length;
        renderWelcome();
      }
    },
    setPosts(nextPosts) {
      currentPosts = Array.isArray(nextPosts) ? [...nextPosts] : [];
      files.replaceEntries(buildEntries());
    },
    setProjects(nextProjects) {
      currentProjects = Array.isArray(nextProjects) ? [...nextProjects] : [];
      projectsLoaded = true;
      files.replaceEntries(buildEntries());
    },
    startWelcome() {
      if (!history.childElementCount) renderWelcome();
    },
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
