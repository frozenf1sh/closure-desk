/**
 * 懒加载 CodeMirror 6 Markdown 编辑器封装：
 * - 仅在进入文章编辑页时动态加载，避免把编辑器体积带入后台首屏；
 * - 支持 ⌘S / Ctrl+S 保存、拖拽与粘贴图片直传 R2 回调、外部光标插入文本。
 */
import { useEffect, useRef } from "preact/hooks";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { markdown } from "@codemirror/lang-markdown";
import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { EditorState } from "@codemirror/state";
import { EditorView, keymap, lineNumbers, placeholder } from "@codemirror/view";
import { tags } from "@lezer/highlight";

export interface MarkdownEditorHandle {
  insertAtCursor: (text: string) => void;
  focus: () => void;
  getValue: () => string;
}

const markdownHighlight = HighlightStyle.define([
  { tag: tags.heading, fontWeight: "700", color: "var(--adm-accent)" },
  { tag: tags.strong, fontWeight: "700" },
  { tag: tags.emphasis, fontStyle: "italic" },
  { tag: tags.link, color: "var(--adm-accent)", textDecoration: "underline" },
  { tag: tags.monospace, color: "var(--adm-warn)" },
  { tag: tags.quote, color: "var(--adm-muted)", fontStyle: "italic" },
  { tag: tags.comment, color: "var(--adm-muted)" },
]);

const baseTheme = EditorView.theme({
  "&": { backgroundColor: "var(--adm-surface)", color: "var(--adm-ink)" },
  ".cm-content": { caretColor: "var(--adm-accent)", padding: "12px 0" },
  ".cm-gutters": {
    backgroundColor: "var(--adm-surface-2)",
    color: "var(--adm-muted)",
    borderRight: "1px solid var(--adm-border)",
  },
  ".cm-activeLine": { backgroundColor: "var(--adm-accent-soft)" },
  ".cm-activeLineGutter": { backgroundColor: "var(--adm-accent-soft)" },
  "&.cm-focused": { outline: "none" },
});

export function MarkdownCodeEditor({
  value,
  resetKey = 0,
  onChange,
  onDocActivity,
  onSaveShortcut,
  onDropOrPasteFiles,
  editorRef,
}: {
  value: string;
  resetKey?: number;
  onChange: (next: string) => void;
  onDocActivity?: () => void;
  onSaveShortcut?: () => void;
  onDropOrPasteFiles?: (files: File[]) => void;
  editorRef?: { current: MarkdownEditorHandle | null };
}) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const isApplyingExternalRef = useRef(false);
  const changeTimerRef = useRef<number | null>(null);
  const callbacksRef = useRef({ onChange, onDocActivity, onSaveShortcut, onDropOrPasteFiles });
  callbacksRef.current = { onChange, onDocActivity, onSaveShortcut, onDropOrPasteFiles };

  const flushChange = () => {
    if (changeTimerRef.current !== null) {
      window.clearTimeout(changeTimerRef.current);
      changeTimerRef.current = null;
    }
    const view = viewRef.current;
    if (view) {
      callbacksRef.current.onChange(view.state.doc.toString());
    }
  };

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    const state = EditorState.create({
      doc: value,
      extensions: [
        lineNumbers(),
        history(),
        markdown(),
        syntaxHighlighting(markdownHighlight),
        baseTheme,
        EditorView.lineWrapping,
        // 禁用拼写检查与翻译/语法扩展 DOM 改写，防止与 CodeMirror DOMObserver 形成死循环
        EditorView.contentAttributes.of({
          spellcheck: "false",
          autocorrect: "off",
          autocapitalize: "off",
          translate: "no",
          "data-gramm": "false",
        }),
        placeholder("---\ntitle: 文章标题\ndate: 2026-11-27\ndescription: 一句话摘要\ntags:\n  - 随笔\n---\n\n正文从这里开始…"),
        keymap.of([
          {
            key: "Mod-s",
            run: () => {
              flushChange();
              callbacksRef.current.onSaveShortcut?.();
              return true;
            },
          },
          indentWithTab,
          ...defaultKeymap,
          ...historyKeymap,
        ]),
        EditorView.updateListener.of((update) => {
          if (!update.docChanged || isApplyingExternalRef.current) return;
          callbacksRef.current.onDocActivity?.();
          // IME 组词期间跳过整篇序列化，避免打断中文输入法或高频分配大字符串
          if (update.view.composing) return;
          if (changeTimerRef.current !== null) {
            window.clearTimeout(changeTimerRef.current);
          }
          changeTimerRef.current = window.setTimeout(() => {
            changeTimerRef.current = null;
            callbacksRef.current.onChange(update.state.doc.toString());
          }, 200);
        }),
        EditorView.domEventHandlers({
          blur() {
            if (changeTimerRef.current !== null) {
              flushChange();
            }
            return false;
          },
          compositionend() {
            if (changeTimerRef.current !== null) {
              window.clearTimeout(changeTimerRef.current);
            }
            changeTimerRef.current = window.setTimeout(() => {
              changeTimerRef.current = null;
              const v = viewRef.current;
              if (v) callbacksRef.current.onChange(v.state.doc.toString());
            }, 120);
            return false;
          },
          paste(event) {
            const files = [...(event.clipboardData?.files ?? [])].filter((f) => f.type.startsWith("image/"));
            if (!files.length) return false;
            event.preventDefault();
            callbacksRef.current.onDropOrPasteFiles?.(files);
            return true;
          },
          drop(event) {
            const files = [...(event.dataTransfer?.files ?? [])].filter((f) => f.type.startsWith("image/"));
            if (!files.length) return false;
            event.preventDefault();
            callbacksRef.current.onDropOrPasteFiles?.(files);
            return true;
          },
        }),
      ],
    });

    const view = new EditorView({ state, parent: host });
    viewRef.current = view;

    if (editorRef) {
      editorRef.current = {
        insertAtCursor(text: string) {
          const { from, to } = view.state.selection.main;
          view.dispatch({
            changes: { from, to, insert: text },
            selection: { anchor: from + text.length },
          });
          view.focus();
        },
        focus() {
          view.focus();
        },
        getValue() {
          return view.state.doc.toString();
        },
      };
    }

    return () => {
      if (changeTimerRef.current !== null) {
        window.clearTimeout(changeTimerRef.current);
        changeTimerRef.current = null;
      }
      if (editorRef) editorRef.current = null;
      view.destroy();
      viewRef.current = null;
    };
  }, []);

  // 仅在外部显式重置文档（resetKey 递增：切换文章、恢复备份、放弃改动、切换源码模式）时同步到 CodeMirror
  useEffect(() => {
    const view = viewRef.current;
    if (!view || resetKey === 0) return;
    if (changeTimerRef.current !== null) {
      window.clearTimeout(changeTimerRef.current);
      changeTimerRef.current = null;
    }
    const current = view.state.doc.toString();
    if (current !== value) {
      isApplyingExternalRef.current = true;
      try {
        view.dispatch({
          changes: { from: 0, to: current.length, insert: value },
        });
      } finally {
        isApplyingExternalRef.current = false;
      }
    }
  }, [resetKey]);

  return <div class="adm-cm-host" ref={hostRef} data-markdown-editor />;
}
