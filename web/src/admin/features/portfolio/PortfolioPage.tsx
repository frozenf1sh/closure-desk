/**
 * 项目与履历（/admin/portfolio）容器页：组合「项目橱窗」与「个人履历」两个独立子模块。
 */
import { useState } from "preact/hooks";
import { AdminIcon } from "../../shared/ui/AdminIcons.tsx";
import { ConflictBanner } from "../../shared/ui/ConflictBanner.tsx";
import type { PortfolioTab } from "./model.ts";
import { ProjectsTab } from "./ProjectsTab.tsx";
import { TimelineTab } from "./TimelineTab.tsx";

export function PortfolioPage() {
  const [tab, setTab] = useState<PortfolioTab>("projects");
  const [projectCount, setProjectCount] = useState(0);
  const [tlDirty, setTlDirty] = useState(false);
  const [newProjectSignal, setNewProjectSignal] = useState(0);
  const [projectsReloadSignal, setProjectsReloadSignal] = useState(0);
  const [timelineReloadSignal, setTimelineReloadSignal] = useState(0);
  const [error, setError] = useState("");
  const [conflictMsg, setConflictMsg] = useState("");

  return (
    <section>
      <div class="adm-page-head">
        <div>
          <h2>项目与履历</h2>
          <p>实时预览可露希尔采购部橱窗与横向履历时间线，拖拽卡片即可排顺序。</p>
        </div>
        <div class="adm-head-actions">
          <div class="adm-segmented" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={tab === "projects"}
              class={`adm-seg-btn${tab === "projects" ? " is-active" : ""}`}
              onClick={() => setTab("projects")}
            >
              项目橱窗 ({projectCount})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === "timeline"}
              class={`adm-seg-btn${tab === "timeline" ? " is-active" : ""}`}
              onClick={() => setTab("timeline")}
            >
              个人履历{tlDirty ? " ·" : ""}
            </button>
          </div>
          {tab === "projects" && (
            <button
              type="button"
              class="adm-btn is-primary"
              onClick={() => setNewProjectSignal((n) => n + 1)}
              data-new-project
            >
              <AdminIcon name="plus" size={15} />
              <span>新增项目</span>
            </button>
          )}
        </div>
      </div>

      <ConflictBanner
        message={conflictMsg}
        onReload={() => {
          setConflictMsg("");
          if (tab === "projects") setProjectsReloadSignal((n) => n + 1);
          else setTimelineReloadSignal((n) => n + 1);
        }}
        onDismiss={() => setConflictMsg("")}
      />
      {error && <div class="adm-alert is-danger">{error}</div>}

      <ProjectsTab
        visible={tab === "projects"}
        newSignal={newProjectSignal}
        reloadSignal={projectsReloadSignal}
        onCountChange={setProjectCount}
        onError={setError}
        onConflict={setConflictMsg}
      />

      <TimelineTab
        visible={tab === "timeline"}
        reloadSignal={timelineReloadSignal}
        onDirtyChange={setTlDirty}
        onError={setError}
        onConflict={setConflictMsg}
      />
    </section>
  );
}
