/**
 * 浏览器本地偏好设置读写与进度条绘制工具。
 * 保留 `niri-desktop:` 前缀以兼容老访客已存储的明暗模式与播放器偏好（与 index.html 首屏内联脚本一致）。
 */

export function paintRange(input: HTMLInputElement): void {
  const progress = 100 * (Number(input.value) - Number(input.min)) / (Number(input.max) - Number(input.min));
  input.style.setProperty("--progress", `${progress}%`);
}

export function readSetting<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(`niri-desktop:${key}`);
    if (raw === null) return fallback;
    const parsed = JSON.parse(raw) as T | null;
    return parsed ?? fallback;
  } catch {
    return fallback;
  }
}

export function writeSetting(key: string, value: unknown): void {
  try {
    localStorage.setItem(`niri-desktop:${key}`, JSON.stringify(value));
  } catch {
    // 浏览器禁用本地存储时静默降级。
  }
}
