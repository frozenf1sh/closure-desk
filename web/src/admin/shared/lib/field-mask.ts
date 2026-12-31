/**
 * 面向后端 `server/internal/edit/patch.go` 的 FieldMask 生成与校验工具。
 * 后端 edit.Select 严格要求：
 * - 路径使用 proto/json snake_case 名称（如 `site_name`、`details.focal_x`）；
 * - 不允许重复路径或父子重叠路径（不能同时传 `details` 与 `details.name`）；
 * - 数组字段及标记 `patch:"whole"` 的值对象（如 `social_links`、`specs`、`source`）必须作为整体路径提交。
 */

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 深度值比较，处理基本类型、数组、嵌套对象及 undefined/null 等价性。 */
export function deepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (!deepEqual(a[i], b[i])) return false;
    }
    return true;
  }
  if (isPlainObject(a) && isPlainObject(b)) {
    const keysA = Object.keys(a).filter((k) => a[k] !== undefined);
    const keysB = Object.keys(b).filter((k) => b[k] !== undefined);
    if (keysA.length !== keysB.length) return false;
    for (const key of keysA) {
      if (!Object.prototype.hasOwnProperty.call(b, key)) return false;
      if (!deepEqual(a[key], b[key])) return false;
    }
    return true;
  }
  return false;
}

/** 将 camelCase 键名转换为后端期望的 snake_case 字段路径段。 */
export function camelToSnake(input: string): string {
  return input.replace(/[A-Z]/g, (ch) => `_${ch.toLowerCase()}`);
}

/**
 * 对比初始值与当前表单值，生成去重、有序且无父子重叠的 snake_case FieldMask 路径数组。
 * @param initial 初始快照对象
 * @param current 编辑后的对象
 * @param wholePaths 需要整体替换、禁止下钻子路径的 snake_case 路径集合（如 `source`、`social_links`）
 */
export function diffFieldMask(
  initial: Record<string, unknown>,
  current: Record<string, unknown>,
  wholePaths: Iterable<string> = [],
): string[] {
  const wholeSet = new Set(wholePaths);
  const paths: string[] = [];

  function walk(a: Record<string, unknown>, b: Record<string, unknown>, prefix: string): void {
    const keySet = new Set([...Object.keys(a), ...Object.keys(b)]);
    for (const rawKey of keySet) {
      const snakeKey = camelToSnake(rawKey);
      const path = prefix ? `${prefix}.${snakeKey}` : snakeKey;
      const va = a[rawKey];
      const vb = b[rawKey];

      if (deepEqual(va, vb)) continue;

      if (!wholeSet.has(path) && isPlainObject(va) && isPlainObject(vb)) {
        walk(va, vb, path);
      } else {
        paths.push(path);
      }
    }
  }

  walk(initial, current, "");
  return normalizeMaskPaths(paths);
}

/** 排序并消除重复及被父路径覆盖的子路径，确保满足后端 edit.Select 严格校验。 */
export function normalizeMaskPaths(paths: string[]): string[] {
  const sorted = [...new Set(paths.map((p) => p.trim()).filter(Boolean))].sort();
  const result: string[] = [];
  for (const path of sorted) {
    const prev = result[result.length - 1];
    if (prev && (path === prev || path.startsWith(`${prev}.`))) {
      continue;
    }
    result.push(path);
  }
  return result;
}
