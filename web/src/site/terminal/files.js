const publicFiles = {
  "interests.json": "interests.json",
};

function resolvePath(path, cwd, home) {
  const expanded = path === "~" || path.startsWith("~/") ? home + path.slice(1) : path;
  const absolute = expanded.startsWith("/") ? expanded : `${cwd}/${expanded}`;
  const segments = [];
  for (const segment of absolute.split("/")) {
    if (segment === "..") segments.pop();
    else if (segment && segment !== ".") segments.push(segment);
  }
  return "/" + segments.join("/");
}

/**
 * 构建终端只读领域投影文件系统：
 * - 支持静态文本条目、惰性异步读取条目（{ load: () => Promise<string|null> }）与远端文件；
 * - 支持在后端数据到达后动态刷新家目录及文章/项目条目表。
 */
export function createFileSystem({ home: initialHome, baseUrl, directories = [], entries = {}, fetchFile = fetch }) {
  let home = initialHome;
  const files = new Map();
  const folders = new Set(["/"]);

  const resolve = (path, cwd = home) => resolvePath(path, cwd, home);

  function addDirectory(path) {
    let current = path;
    while (current && !folders.has(current)) {
      folders.add(current);
      current = current.slice(0, current.lastIndexOf("/"));
    }
  }

  function rebuild(nextEntries) {
    files.clear();
    folders.clear();
    folders.add("/");
    addDirectory(home);
    for (const name of directories) addDirectory(resolve(name));
    for (const [name, entry] of Object.entries({ ...publicFiles, ...nextEntries })) {
      const abs = resolve(name);
      files.set(abs, entry);
      addDirectory(abs.slice(0, abs.lastIndexOf("/")));
    }
  }

  rebuild(entries);

  function list(path = ".", cwd = home) {
    const directory = resolve(path, cwd);
    if (!folders.has(directory)) return null;
    const prefix = directory === "/" ? directory : directory + "/";
    const children = [];
    for (const absolute of [...folders, ...files.keys()]) {
      if (!absolute.startsWith(prefix)) continue;
      const name = absolute.slice(prefix.length);
      if (name && !name.includes("/")) children.push({ name, directory: folders.has(absolute) });
    }
    return children;
  }

  return {
    list,
    directory(path, cwd) {
      const absolute = resolve(path, cwd);
      return folders.has(absolute) ? absolute : null;
    },
    completePath(prefix, cwd, foldersOnly = false) {
      if (prefix === "~" || prefix === "." || prefix === "..") return [prefix + "/"];
      const slash = prefix.lastIndexOf("/") + 1;
      const parent = prefix.slice(0, slash);
      return (list(parent || ".", cwd) ?? [])
        .filter(({ directory }) => !foldersOnly || directory)
        .map(({ name, directory }) => parent + name + (directory ? "/" : ""));
    },
    setHome(nextHome, nextEntries) {
      home = nextHome || home;
      rebuild(nextEntries);
    },
    replaceEntries(nextEntries) {
      rebuild(nextEntries);
    },
    async read(path, cwd) {
      const entry = files.get(resolve(path, cwd));
      if (!entry) return null;
      if (typeof entry === "object") {
        if (typeof entry.load === "function") return entry.load();
        return entry.text;
      }

      const response = await fetchFile(new URL(entry, baseUrl), {
        cache: "no-cache",
        headers: { Accept: "text/plain, application/json" },
      });
      if (response.status === 404) return null;
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return response.text();
    },
  };
}
