/**
 * 可视化标签胶囊输入框：回车或输入逗号即成胶囊，替代手动「逗号分隔」纯文本输入。
 */
import { useState } from "preact/hooks";

export function TagInput({
  values,
  onChange,
  placeholder = "输入后回车添加…",
  id,
}: {
  values: string[];
  onChange: (next: string[]) => void;
  placeholder?: string;
  id?: string;
}) {
  const [draft, setDraft] = useState("");

  function commit(raw: string) {
    const parts = raw
      .split(/[,，\n]/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (!parts.length) {
      setDraft("");
      return;
    }
    const merged = [...values];
    for (const part of parts) {
      if (!merged.includes(part)) merged.push(part);
    }
    onChange(merged);
    setDraft("");
  }

  return (
    <div class="adm-tag-input">
      {values.map((tag) => (
        <span key={tag} class="adm-tag-chip">
          <span>{tag}</span>
          <button
            type="button"
            class="adm-tag-remove"
            aria-label={`移除 ${tag}`}
            onClick={() => onChange(values.filter((t) => t !== tag))}
          >
            ×
          </button>
        </span>
      ))}
      <input
        id={id}
        type="text"
        class="adm-tag-editor"
        value={draft}
        placeholder={values.length === 0 ? placeholder : "继续添加…"}
        onInput={(e) => {
          const val = (e.currentTarget as HTMLInputElement).value;
          if (/[,，]$/.test(val)) {
            commit(val);
          } else {
            setDraft(val);
          }
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            commit(draft);
          } else if (e.key === "Backspace" && !draft && values.length > 0) {
            onChange(values.slice(0, -1));
          }
        }}
        onBlur={() => {
          if (draft.trim()) commit(draft);
        }}
      />
    </div>
  );
}
