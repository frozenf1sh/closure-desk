/** 渲染引用内联 SVG Symbol 库的图标片段。 */
export function icon(name: string): string {
  return `<svg class="icon" aria-hidden="true"><use href="#i-${name}"/></svg>`;
}
