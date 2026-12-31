#!/usr/bin/env node
/**
 * Closure Desk 前端架构边界、循环依赖与全量 JS 语法守卫脚本（零外部依赖）。
 *
 * 强制校验规则：
 * 1. shared/        -> 仅允许导入 shared/（严禁导入 domains/、site/、admin/、gen/）
 * 2. domains/<d>/   -> 仅允许导入 shared/、gen/、assets/ 与自身域目录（严禁跨领域互调、严禁导入 site/ 或 admin/）
 * 3. site/          -> 仅允许导入 site/、domains/、shared/、assets/（严禁导入 admin/ 或直接导入 gen/）
 * 4. admin/         -> 严禁导入 site/；内部满足：
 *                      - admin/shared/ 严禁导入 admin/features/ 或 admin/app/
 *                      - admin/shared/{bus,lib,stores,hooks}/ 严禁导入 admin/shared/ui/
 *                      - admin/features/<f>/ 严禁横向导入其他 feature 或 admin/app/
 * 5. 全图零循环依赖（DFS 环检测）
 * 6. 扫描全部 src/ 下 .js 文件执行 `node --check` 语法校验
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = fileURLToPath(new URL("..", import.meta.url));
const srcDir = path.join(rootDir, "src");

function walkCodeFiles(dir) {
  const out = [];
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      if (ent.name === "gen" || ent.name === "assets" || ent.name === "node_modules") continue;
      out.push(...walkCodeFiles(full));
    } else if (/\.(js|mjs|ts|tsx)$/.test(ent.name)) {
      out.push(full);
    }
  }
  return out;
}

function toRel(absPath) {
  return path.relative(srcDir, absPath).split(path.sep).join("/");
}

function extractLocalImports(absPath) {
  const content = fs.readFileSync(absPath, "utf8");
  const imports = [];
  const re = /(?:^|\n)\s*(?:import|export)\s+(?:[^"'`]*?\s+from\s+)?["'](\.[^"']+)["']|import\(\s*["'](\.[^"']+)["']\s*\)/g;
  let match;
  while ((match = re.exec(content))) {
    const spec = match[1] || match[2];
    if (!spec || spec.endsWith(".css")) continue;
    const resolved = path.normalize(path.join(path.dirname(absPath), spec));
    const line = content.slice(0, match.index).split("\n").length;
    imports.push({ spec, resolved, line });
  }
  return imports;
}

function classify(rel) {
  const parts = rel.split("/");
  const top = parts[0];
  if (top === "shared") return { layer: "shared", sub: parts[1] || "" };
  if (top === "domains") return { layer: "domains", domain: parts[1] || "" };
  if (top === "site") return { layer: "site", sub: parts[1] || "" };
  if (top === "admin") {
    const second = parts[1] || "";
    if (second === "shared") return { layer: "admin", group: "shared", sub: parts[2] || "" };
    if (second === "features") return { layer: "admin", group: "features", feature: parts[2] || "" };
    if (second === "app") return { layer: "admin", group: "app" };
    return { layer: "admin", group: "root" };
  }
  if (top === "gen") return { layer: "gen" };
  if (top === "assets") return { layer: "assets" };
  return { layer: "other", top };
}

function checkBoundaryRule(fromRel, toRelPath) {
  const from = classify(fromRel);
  const to = classify(toRelPath);

  // 允许导入 assets 与自身目录内的任意文件
  if (to.layer === "assets") return null;

  if (from.layer === "shared") {
    if (to.layer !== "shared") {
      return `shared/ 严禁依赖上层或协议目录 (${to.layer}/)`;
    }
    return null;
  }

  if (from.layer === "domains") {
    if (to.layer === "shared" || to.layer === "gen") return null;
    if (to.layer === "domains" && to.domain === from.domain) return null;
    if (to.layer === "domains") {
      return `领域间禁止横向互调：domains/${from.domain}/ -> domains/${to.domain}/`;
    }
    return `domains/${from.domain}/ 严禁依赖表现层 (${to.layer}/)`;
  }

  if (from.layer === "site") {
    if (to.layer === "admin") return "公共站 site/ 严禁依赖管理台 admin/";
    if (to.layer === "gen") return "公共站 site/ 严禁直接依赖 gen/，请经由 domains/ 反腐层访问";
    return null;
  }

  if (from.layer === "admin") {
    if (to.layer === "site") return "管理台 admin/ 严禁依赖公共站 site/，公共能力请下沉至 domains/ 或 shared/";
    if (to.layer !== "admin") return null;

    if (from.group === "shared") {
      if (to.group === "features" || to.group === "app") {
        return `admin/shared/ 严禁反向依赖 admin/${to.group}/`;
      }
      if (from.sub !== "ui" && to.group === "shared" && to.sub === "ui") {
        return `admin/shared/${from.sub}/ 严禁依赖 UI 组件 admin/shared/ui/`;
      }
    }

    if (from.group === "features") {
      if (to.group === "app") return `admin/features/${from.feature}/ 严禁反向依赖 admin/app/`;
      if (to.group === "features" && to.feature !== from.feature) {
        return `后台特性间禁止横向耦合：features/${from.feature}/ -> features/${to.feature}/`;
      }
    }
    return null;
  }

  return null;
}

const files = walkCodeFiles(srcDir);
const violations = [];
const graph = new Map();
const jsFiles = [];

for (const file of files) {
  const fromRel = toRel(file);
  if (file.endsWith(".js") || file.endsWith(".mjs")) jsFiles.push(file);
  const neighbors = [];
  for (const imp of extractLocalImports(file)) {
    if (!fs.existsSync(imp.resolved)) {
      violations.push(`${fromRel}:${imp.line} 导入目标不存在: ${imp.spec}`);
      continue;
    }
    const toRelPath = toRel(imp.resolved);
    if (!toRelPath.startsWith("..")) {
      const err = checkBoundaryRule(fromRel, toRelPath);
      if (err) {
        violations.push(`${fromRel}:${imp.line} -> ${toRelPath} | ${err}`);
      }
      if (!toRelPath.startsWith("gen/") && !toRelPath.startsWith("assets/")) {
        neighbors.push(toRelPath);
      }
    }
  }
  graph.set(fromRel, neighbors);
}

// DFS 检测循环依赖
const state = new Map(); // 0=unvisited, 1=visiting, 2=done
const stack = [];
const cycles = new Set();

function dfs(node) {
  state.set(node, 1);
  stack.push(node);
  for (const next of graph.get(node) || []) {
    const st = state.get(next) || 0;
    if (st === 1) {
      const idx = stack.indexOf(next);
      cycles.add([...stack.slice(idx), next].join(" -> "));
    } else if (st === 0 && graph.has(next)) {
      dfs(next);
    }
  }
  stack.pop();
  state.set(node, 2);
}

for (const node of graph.keys()) {
  if ((state.get(node) || 0) === 0) dfs(node);
}

for (const cyc of cycles) {
  violations.push(`检测到循环依赖: ${cyc}`);
}

// 全量 .js 文件语法校验
for (const jsFile of jsFiles) {
  try {
    execFileSync(process.execPath, ["--check", jsFile], { stdio: "pipe" });
  } catch (err) {
    violations.push(`JS 语法错误 (${toRel(jsFile)}): ${err.stderr?.toString().trim() || err.message}`);
  }
}

if (violations.length > 0) {
  console.error(`\n[check-boundaries] 发现 ${violations.length} 项架构/语法违例：\n`);
  for (const v of violations) console.error(`  ✗ ${v}`);
  console.error("");
  process.exit(1);
}

console.log(
  `[check-boundaries] OK — 已校验 ${files.length} 个源码文件（含 ${jsFiles.length} 个 JS 语法检查），0 架构越界，0 循环依赖。`,
);
