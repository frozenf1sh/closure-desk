---
title: Markdown 排版示例
date: 2026-11-13
description: 阅读器支持的文字、图片、表格、提示块与代码示例。
tags: [Markdown, 排版]
---

这篇文章展示阅读器支持的内容。正文可以使用 **粗体**、*斜体*、~~删除线~~、`行内代码`和[链接](https://www.markdownguide.org/)。

## 标题与列表

### 无序列表

- 第一项
- 第二项
  - 嵌套项目

### 有序列表

1. 写下 Markdown。
2. 保存并构建。
3. 在阅读器里查看。

---

## 引用与表格

> 写作的时候，先把想法记录下来，再慢慢整理。
>
> 引用也可以包含多个段落。

| 内容 | 写法 | 说明 |
| --- | --- | --- |
| 粗体 | `**文字**` | 强调重点 |
| 行内代码 | `` `code` `` | 标记代码或命令 |
| 链接 | `[文字](地址)` | 跳转到其他位置 |

## 图片

![暮色中的山与月亮](illustration.svg)

图片保存在文章对应的资源目录里，也可以使用外部图片地址。

## 提示块

::: note
这是默认标题的提示块，里面可以使用 **Markdown**。
:::

::: tip 小技巧
可以为提示块写一个自定义标题。
:::

::: warning 注意
较宽的表格和代码块可以横向滚动。
:::

::: danger 警告
这里展示需要特别注意的信息。
:::

## 代码块

代码块支持语法高亮与复制：

```js
function greet(name) {
  return `Hello, ${name}!`;
}

console.log(greet("Felix"));
```

```bash
pnpm -C frontend check
pnpm -C frontend build
```

不认识的语言会显示为纯文本：

```example
这里是一段纯文本。
```

## 自定义 HTML

<details>
<summary>展开查看</summary>
<p>这是直接写入文章的 HTML 块。</p>
</details>
