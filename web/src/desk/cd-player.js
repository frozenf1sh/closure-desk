import { escapeHtml } from "../blog/markup.js";
import { icon } from "../shared/icons.js";
import { readSetting, writeSetting } from "../shared/settings.js";
import { playlists, resolveResource, tracks as allTracks } from "../music/library.js";
import { lyricAt, parseLyrics } from "../music/lyrics.js";
import { createPlaylist, playbackModes } from "../music/playlist.js";

const modeLabel = { sequence: "顺序播放", "repeat-one": "单曲循环", shuffle: "随机播放" };
const modeShort = { sequence: "顺序", "repeat-one": "单曲", shuffle: "随机" };
const modeIcon = { sequence: "sequence", "repeat-one": "repeat-one", shuffle: "shuffle" };

function formatTime(seconds) {
  const t = Number.isFinite(seconds) && seconds > 0 ? Math.floor(seconds) : 0;
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, "0")}`;
}

/**
 * 挂载拟物塞壬唱片 CD 盒播放器 + 居中放大歌单浮窗：
 * - 默认选用「塞壬唱片」歌单并以「随机播放」模式启动；
 * - 未播放时即自动预加载当前曲目封面与专辑信息；
 * - 点击唱片封面、歌单入口或顶栏歌名平滑放大弹出完整播放器浮窗（含歌单切换、进度拖拽、音量、同步歌词）。
 */
export function mountCdPlayer({ audio, cdRoot, barRoot, progressBar, modal }) {
  const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)");
  const availablePlaylists = playlists.length
    ? playlists
    : [{ id: "塞壬唱片", name: "塞壬唱片", subtitle: "Monster Siren", badge: "MSR", tracks: allTracks }];

  const savedPlaylistId = readSetting("music-playlist", "塞壬唱片");
  let activePlaylistDef = availablePlaylists.find((p) => p.id === savedPlaylistId)
    ?? availablePlaylists.find((p) => p.id === "塞壬唱片")
    ?? availablePlaylists[0];

  const initialMode = readSetting("music-mode-v2", "shuffle");
  let playlist = createPlaylist(activePlaylistDef.tracks, initialMode);
  if (playlist.mode === "shuffle" && activePlaylistDef.tracks.length > 1) {
    const pick = activePlaylistDef.tracks[Math.floor(Math.random() * activePlaylistDef.tracks.length)];
    if (pick) playlist.select(pick.id);
  }

  cdRoot.innerHTML = `<div class="cd-case" id="cd-case">
    <button class="cd-disc-stage" id="cd-stage-open" type="button" aria-label="展开音乐播放器与歌单浮窗" title="点击展开播放器浮窗">
      <div class="cd-disc-slider" aria-hidden="true">
        <div class="cd-disc-rotor">
          <div class="cd-disc-grooves"></div>
          <div class="cd-disc-label"></div>
          <div class="cd-disc-hole"></div>
        </div>
      </div>
      <div class="cd-sleeve">
        <img id="cd-cover" alt="" hidden>
        <div class="cd-sleeve-fallback" aria-hidden="true">
          <div class="cd-fallback-ring"></div>
          <svg class="icon"><use href="#i-music"/></svg>
          <span>MSR</span>
        </div>
        <span class="cd-sleeve-hint" aria-hidden="true">浮窗 ↗</span>
      </div>
    </button>
    <div class="cd-meta">
      <div class="cd-head">
        <strong class="cd-title" id="cd-title"></strong>
        <span class="cd-time" id="cd-time">0:00 / 0:00</span>
      </div>
      <p class="cd-lyric-line" id="cd-lyric-line">塞壬唱片 · Monster Siren</p>
      <div class="cd-controls">
        <button class="cd-btn" type="button" data-music-step="-1" aria-label="上一首" title="上一首">${icon("prev")}</button>
        <button class="cd-btn is-play" type="button" data-music-play aria-label="播放音乐" title="播放音乐">${icon("play")}</button>
        <button class="cd-btn" type="button" data-music-step="1" aria-label="下一首" title="下一首">${icon("next")}</button>
        <button class="cd-btn cd-mode" id="cd-mode" type="button" title="随机播放" aria-label="切换播放模式">${icon("shuffle")}</button>
        <button class="cd-btn cd-expand-btn" id="cd-open-modal" type="button" title="展开播放器与歌单" aria-label="展开播放器与歌单">${icon("playlist")}</button>
        <span class="cd-error" id="cd-error" hidden>暂不可播</span>
      </div>
      <div class="cd-deck-bar">
        <button class="cd-playlist-chip" id="cd-playlist-chip" type="button" title="点击切换歌单与查看队列">
          <span class="cd-pl-dot" aria-hidden="true"></span>
          <span id="cd-pl-name"></span>
          <span class="cd-pl-count" id="cd-pl-count"></span>
          <span class="cd-pl-arrow" aria-hidden="true">↗</span>
        </button>
        <span class="cd-mode-tag" id="cd-mode-tag">随机</span>
      </div>
    </div>
  </div>`;

  if (modal) {
    modal.innerHTML = `<div class="music-modal-shell" id="music-modal-shell">
      <header class="mm-banner">
        <div class="mm-banner-left">
          <span class="mm-live-pill" id="mm-live-pill"><i></i>STANDBY</span>
          <span class="mm-brand">MONSTER SIREN // DECK</span>
        </div>
        <div class="mm-banner-right">
          <span class="mm-pl-badge" id="mm-active-pl-badge">塞壬唱片</span>
          <button class="mm-close-btn" type="button" data-mm-close aria-label="关闭播放器">${icon("close")}</button>
        </div>
      </header>
      <div class="mm-body">
        <section class="mm-stage" aria-label="当前播放">
          <div class="mm-vinyl-box" id="mm-vinyl-box">
            <div class="mm-disc-slider" aria-hidden="true">
              <div class="mm-disc-rotor">
                <div class="mm-disc-grooves"></div>
                <div class="mm-disc-label"></div>
                <div class="mm-disc-hole"></div>
              </div>
            </div>
            <div class="mm-cover-frame">
              <img id="mm-cover" alt="" hidden>
              <div class="cd-sleeve-fallback is-large" aria-hidden="true">
                <div class="cd-fallback-ring"></div>
                <svg class="icon"><use href="#i-music"/></svg>
                <span>MONSTER SIREN</span>
              </div>
            </div>
          </div>

          <div class="mm-track-info">
            <h3 class="mm-title" id="mm-title"></h3>
            <p class="mm-sub" id="mm-sub">塞壬唱片 · Monster Siren</p>
          </div>

          <div class="mm-seek-wrap">
            <input class="mm-seek" id="mm-seek" type="range" min="0" max="1000" value="0" aria-label="播放进度">
            <div class="mm-time-row">
              <span id="mm-cur-time">0:00</span>
              <span id="mm-dur-time">0:00</span>
            </div>
          </div>

          <div class="mm-transport">
            <button class="mm-ctrl-btn" id="mm-mode-btn" type="button" title="切换播放模式" aria-label="切换播放模式">${icon("shuffle")}</button>
            <button class="mm-ctrl-btn" type="button" data-music-step="-1" title="上一首" aria-label="上一首">${icon("prev")}</button>
            <button class="mm-ctrl-btn is-main-play" type="button" data-music-play title="播放音乐" aria-label="播放音乐">${icon("play")}</button>
            <button class="mm-ctrl-btn" type="button" data-music-step="1" title="下一首" aria-label="下一首">${icon("next")}</button>
            <div class="mm-vol-wrap">
              <button class="mm-ctrl-btn is-vol" id="mm-mute-btn" type="button" title="静音" aria-label="静音">${icon("volume")}</button>
              <input class="mm-vol" id="mm-vol" type="range" min="0" max="100" value="65" aria-label="音量">
            </div>
          </div>

          <div class="mm-lyrics-box" id="mm-lyrics-box" aria-label="歌词"></div>
        </section>

        <aside class="mm-library" aria-label="歌单与曲目列表">
          <div class="mm-lib-head">
            <span class="mm-lib-kicker">PLAYLISTS // 歌单切换</span>
            <div class="mm-playlist-tabs" id="mm-playlist-tabs" role="tablist"></div>
          </div>
          <p class="mm-playlist-desc" id="mm-playlist-desc"></p>
          <ul class="mm-queue" id="mm-queue"></ul>
        </aside>
      </div>
    </div>`;
  }

  const cdCase = cdRoot.querySelector("#cd-case");
  const coverImg = cdRoot.querySelector("#cd-cover");
  const cdTitle = cdRoot.querySelector("#cd-title");
  const cdTime = cdRoot.querySelector("#cd-time");
  const cdLyric = cdRoot.querySelector("#cd-lyric-line");
  const cdMode = cdRoot.querySelector("#cd-mode");
  const cdModeTag = cdRoot.querySelector("#cd-mode-tag");
  const cdError = cdRoot.querySelector("#cd-error");
  const cdPlName = cdRoot.querySelector("#cd-pl-name");
  const cdPlCount = cdRoot.querySelector("#cd-pl-count");

  const barTitle = barRoot.querySelector("#bar-music-title");
  const barLyric = barRoot.querySelector("#bar-music-lyric");

  const mmVinylBox = modal?.querySelector("#mm-vinyl-box");
  const mmLivePill = modal?.querySelector("#mm-live-pill");
  const mmActivePlBadge = modal?.querySelector("#mm-active-pl-badge");
  const mmCover = modal?.querySelector("#mm-cover");
  const mmTitle = modal?.querySelector("#mm-title");
  const mmSub = modal?.querySelector("#mm-sub");
  const mmSeek = modal?.querySelector("#mm-seek");
  const mmCurTime = modal?.querySelector("#mm-cur-time");
  const mmDurTime = modal?.querySelector("#mm-dur-time");
  const mmModeBtn = modal?.querySelector("#mm-mode-btn");
  const mmMuteBtn = modal?.querySelector("#mm-mute-btn");
  const mmVol = modal?.querySelector("#mm-vol");
  const mmLyricsBox = modal?.querySelector("#mm-lyrics-box");
  const mmPlaylistTabs = modal?.querySelector("#mm-playlist-tabs");
  const mmPlaylistDesc = modal?.querySelector("#mm-playlist-desc");
  const mmQueue = modal?.querySelector("#mm-queue");

  const playButtons = [
    ...cdRoot.querySelectorAll("[data-music-play]"),
    ...barRoot.querySelectorAll("[data-music-play]"),
    ...(modal ? modal.querySelectorAll("[data-music-play]") : []),
  ];
  const stepButtons = [
    ...cdRoot.querySelectorAll("[data-music-step]"),
    ...barRoot.querySelectorAll("[data-music-step]"),
    ...(modal ? modal.querySelectorAll("[data-music-step]") : []),
  ];

  const resolvedCache = new Map();
  let loadedId = null;
  let resolveReq = 0;
  let playReq = 0;
  let lyrics = [];
  let activeLyricIndex = -1;
  let currentSub = "塞壬唱片 · Monster Siren";
  let wantsPlay = false;
  let isSeeking = false;
  let modalAnim = null;

  const savedVol = Math.max(0, Math.min(100, Number(readSetting("volume", 65)) || 65));
  audio.volume = savedVol / 100;
  if (mmVol) mmVol.value = String(savedVol);

  function setCoverUrl(url) {
    for (const img of [coverImg, mmCover].filter(Boolean)) {
      if (url) {
        if (img.getAttribute("src") !== url) img.src = url;
        img.hidden = false;
      } else {
        img.hidden = true;
        img.removeAttribute("src");
      }
    }
  }

  function renderLyricsBox() {
    if (!mmLyricsBox) return;
    activeLyricIndex = -1;
    if (!lyrics.length) {
      mmLyricsBox.innerHTML = `<p class="mm-lyric-empty">纯音乐或暂未收录同步歌词 · 静享旋律</p>`;
      return;
    }
    mmLyricsBox.innerHTML = `<div class="mm-lyrics-list">${lyrics.map((item, idx) =>
      `<p class="mm-lyric-item" data-lrc-idx="${idx}">${escapeHtml(item.text)}</p>`
    ).join("")}</div>`;
  }

  function syncLyricHighlight(currentTime) {
    if (!mmLyricsBox || !lyrics.length) return;
    let idx = -1;
    for (let i = 0; i < lyrics.length; i++) {
      if (currentTime >= lyrics[i].time) idx = i;
      else break;
    }
    if (idx === activeLyricIndex) return;
    activeLyricIndex = idx;
    const rows = mmLyricsBox.querySelectorAll(".mm-lyric-item");
    rows.forEach((row, i) => row.classList.toggle("is-active", i === idx));
    if (idx >= 0 && rows[idx] && modal?.open) {
      rows[idx].scrollIntoView({ block: "center", behavior: reduceMotion.matches ? "auto" : "smooth" });
    }
  }

  function renderPlaylistUI() {
    if (cdPlName) cdPlName.textContent = activePlaylistDef.name;
    if (cdPlCount) cdPlCount.textContent = `${activePlaylistDef.tracks.length} 首`;
    if (mmActivePlBadge) mmActivePlBadge.textContent = `${activePlaylistDef.badge} · ${activePlaylistDef.name}`;
    if (mmPlaylistDesc) mmPlaylistDesc.textContent = `${activePlaylistDef.subtitle} · 共 ${activePlaylistDef.tracks.length} 首`;

    if (mmPlaylistTabs) {
      mmPlaylistTabs.innerHTML = availablePlaylists.map((pl) => `
        <button class="mm-pl-tab${pl.id === activePlaylistDef.id ? " is-active" : ""}" type="button" role="tab"
          aria-selected="${pl.id === activePlaylistDef.id}" data-pick-playlist="${escapeHtml(pl.id)}">
          <span>${escapeHtml(pl.name)}</span>
          <em>${pl.tracks.length}</em>
        </button>
      `).join("");
    }

    if (mmQueue) {
      const curId = playlist.current?.id;
      const showFolder = activePlaylistDef.id === "__all__";
      mmQueue.innerHTML = playlist.tracks.map((track, idx) => {
        const isCurrent = track.id === curId;
        return `<li>
          <button class="mm-track-row${isCurrent ? " is-active" : ""}" type="button" data-pick-track="${escapeHtml(track.id)}">
            <span class="mm-row-idx">${isCurrent ? `<span class="mm-row-eq" aria-hidden="true"><i></i><i></i><i></i></span>` : String(idx + 1).padStart(2, "0")}</span>
            <span class="mm-row-title">${escapeHtml(track.title)}</span>
            <span class="mm-row-tag">${escapeHtml(showFolder ? (track.folder || "曲库") : activePlaylistDef.badge)}</span>
          </button>
        </li>`;
      }).join("");
    }
  }

  function syncPlayState() {
    const playing = !audio.paused && !audio.ended;
    cdCase.classList.toggle("is-playing", playing);
    barRoot.classList.toggle("is-playing", playing);
    mmVinylBox?.classList.toggle("is-playing", playing);
    mmQueue?.classList.toggle("is-playing", playing);
    if (mmLivePill) {
      mmLivePill.classList.toggle("is-on", playing);
      mmLivePill.innerHTML = `<i></i>${playing ? "ON-AIR" : "STANDBY"}`;
    }
    const label = playing ? "暂停音乐" : "播放音乐";
    for (const btn of playButtons) {
      btn.querySelector("use")?.setAttribute("href", playing ? "#i-pause" : "#i-play");
      btn.setAttribute("aria-label", label);
      btn.title = label;
    }
  }

  function syncVolumeUI() {
    if (!mmMuteBtn || !mmVol) return;
    const muted = audio.muted || audio.volume === 0;
    mmMuteBtn.querySelector("use")?.setAttribute("href", muted ? "#i-volume-mute" : "#i-volume");
    mmMuteBtn.title = muted ? "取消静音" : "静音";
    mmMuteBtn.setAttribute("aria-label", mmMuteBtn.title);
    if (!audio.muted) mmVol.value = String(Math.round(audio.volume * 100));
  }

  function syncProgress() {
    const dur = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : 0;
    const pct = dur ? Math.min(100, (audio.currentTime / dur) * 100) : 0;
    const curStr = formatTime(audio.currentTime);
    const durStr = formatTime(dur);
    cdTime.textContent = `${curStr} / ${durStr}`;
    if (mmCurTime) mmCurTime.textContent = curStr;
    if (mmDurTime) mmDurTime.textContent = durStr;
    if (mmSeek && !isSeeking) {
      mmSeek.value = String(Math.round(pct * 10));
      mmSeek.style.setProperty("--seek-pct", `${pct.toFixed(2)}%`);
    }
    if (progressBar) progressBar.style.setProperty("--music-progress", `${pct.toFixed(2)}%`);

    const line = lyricAt(lyrics, audio.currentTime);
    if (line) {
      cdLyric.textContent = line;
      barLyric.textContent = line;
      barLyric.hidden = false;
    } else {
      cdLyric.textContent = currentSub;
      barLyric.hidden = true;
    }
    syncLyricHighlight(audio.currentTime);
  }

  function syncTrackMeta() {
    const track = playlist.current;
    const name = track?.title ?? "暂无曲目";
    cdTitle.textContent = name;
    barTitle.textContent = name;
    if (mmTitle) mmTitle.textContent = name;
    if (mmSub) mmSub.textContent = currentSub;
    renderPlaylistUI();
    syncProgress();
    syncPlayState();
  }

  function syncMode() {
    const m = playlist.mode;
    const label = `播放模式：${modeLabel[m]}`;
    for (const btn of [cdMode, mmModeBtn].filter(Boolean)) {
      btn.title = modeLabel[m];
      btn.setAttribute("aria-label", label);
      btn.querySelector("use")?.setAttribute("href", `#i-${modeIcon[m]}`);
    }
    if (cdModeTag) cdModeTag.textContent = modeShort[m];
    audio.loop = m === "repeat-one";
  }

  async function loadTrack(track, autoplay) {
    if (!track) return;
    wantsPlay = autoplay;
    const req = ++resolveReq;
    playReq++;
    audio.pause();
    audio.removeAttribute("src");
    audio.load();
    loadedId = null;
    lyrics = [];
    currentSub = `${activePlaylistDef.name} · Monster Siren`;
    cdError.hidden = true;

    const cached = resolvedCache.get(track.id);
    if (cached) {
      setCoverUrl(cached.cover);
      currentSub = cached.album ? `${cached.album} · ${cached.artist}` : currentSub;
      lyrics = parseLyrics(cached.lyrics);
    } else {
      setCoverUrl("");
    }
    renderLyricsBox();
    syncTrackMeta();

    try {
      const resolved = cached ?? await resolveResource(track);
      if (req !== resolveReq) return;
      resolvedCache.set(track.id, resolved);
      if (!resolved.source) throw new Error("No audio");
      lyrics = parseLyrics(resolved.lyrics);
      currentSub = resolved.album
        ? `${resolved.album} · ${resolved.artist || "塞壬唱片-MSR"}`
        : `${activePlaylistDef.name} · Monster Siren`;
      setCoverUrl(resolved.cover);
      renderLyricsBox();
      if (mmSub) mmSub.textContent = currentSub;
      audio.src = resolved.source;
      loadedId = track.id;
      syncProgress();
      if (wantsPlay) triggerPlay();
    } catch {
      if (req === resolveReq) {
        wantsPlay = false;
        // 仅在用户主动触发播放失败时显示错误提示；静默预加载封面失败时保持界面干净。
        if (autoplay) cdError.hidden = false;
        syncPlayState();
      }
    }
  }

  function triggerPlay() {
    if (!playlist.current) return;
    if (loadedId !== playlist.current.id) {
      loadTrack(playlist.current, true);
      return;
    }
    const req = ++playReq;
    cdError.hidden = true;
    audio.play().catch((err) => {
      if (req !== playReq || err.name === "AbortError") return;
      wantsPlay = false;
      cdError.hidden = false;
      syncPlayState();
    });
  }

  function togglePlay() {
    if (audio.paused || audio.ended) {
      wantsPlay = true;
      triggerPlay();
    } else {
      wantsPlay = false;
      playReq++;
      audio.pause();
      syncPlayState();
    }
  }

  function step(dir, ended = false) {
    const auto = ended || !audio.paused || wantsPlay;
    const next = playlist.advance(dir, ended);
    if (next) loadTrack(next, auto);
  }

  function cycleMode() {
    const next = playbackModes[(playbackModes.indexOf(playlist.mode) + 1) % playbackModes.length];
    playlist.setMode(next);
    writeSetting("music-mode-v2", next);
    syncMode();
  }

  function switchPlaylist(playlistId, { autoplay } = {}) {
    const target = availablePlaylists.find((p) => p.id === playlistId);
    if (!target || target.id === activePlaylistDef.id) return;
    const shouldPlay = autoplay ?? (!audio.paused || wantsPlay);
    activePlaylistDef = target;
    writeSetting("music-playlist", target.id);
    playlist = createPlaylist(target.tracks, playlist.mode);
    if (playlist.mode === "shuffle" && target.tracks.length > 1) {
      const pick = target.tracks[Math.floor(Math.random() * target.tracks.length)];
      if (pick) playlist.select(pick.id);
    }
    syncMode();
    loadTrack(playlist.current, shouldPlay);
  }

  function animateOpenModal(originEl) {
    if (!modal || reduceMotion.matches) return;
    const shell = modal.querySelector("#music-modal-shell");
    if (!shell || typeof shell.animate !== "function") return;
    modalAnim?.cancel();
    let dx = 0;
    let dy = 20;
    let sx = 0.86;
    if (originEl && typeof originEl.getBoundingClientRect === "function") {
      const from = originEl.getBoundingClientRect();
      const to = shell.getBoundingClientRect();
      if (from.width > 0 && to.width > 0) {
        dx = (from.left + from.width / 2) - (to.left + to.width / 2);
        dy = (from.top + from.height / 2) - (to.top + to.height / 2);
        sx = Math.max(0.36, Math.min(0.68, from.width / to.width));
      }
    }
    modalAnim = shell.animate(
      [
        { opacity: 0, transform: `translate3d(${dx.toFixed(1)}px, ${dy.toFixed(1)}px, 0) scale(${sx.toFixed(3)})` },
        { opacity: 1, transform: "translate3d(0, 0, 0) scale(1)" },
      ],
      { duration: 340, easing: "cubic-bezier(.22, 1, .36, 1)" },
    );
  }

  function openModal(originEl = cdCase) {
    if (!modal || modal.open) return;
    renderPlaylistUI();
    syncPlayState();
    syncProgress();
    syncVolumeUI();
    modal.showModal();
    animateOpenModal(originEl);
  }

  function closeModal() {
    if (!modal?.open) return;
    modalAnim?.cancel();
    modal.close();
  }

  for (const btn of playButtons) btn.addEventListener("click", togglePlay);
  for (const btn of stepButtons) btn.addEventListener("click", () => step(Number(btn.dataset.musicStep)));
  cdMode.addEventListener("click", cycleMode);
  mmModeBtn?.addEventListener("click", cycleMode);

  cdRoot.querySelector("#cd-stage-open")?.addEventListener("click", () => openModal(cdCase));
  cdRoot.querySelector("#cd-open-modal")?.addEventListener("click", () => openModal(cdCase));
  cdRoot.querySelector("#cd-playlist-chip")?.addEventListener("click", () => openModal(cdCase));
  barRoot.querySelector("[data-music-open]")?.addEventListener("click", () => openModal(barRoot));

  modal?.addEventListener("click", (event) => {
    if (event.target === modal || event.target.closest("[data-mm-close]")) {
      closeModal();
      return;
    }
    const plBtn = event.target.closest("[data-pick-playlist]");
    if (plBtn) {
      switchPlaylist(plBtn.dataset.pickPlaylist);
      return;
    }
    const trackBtn = event.target.closest("[data-pick-track]");
    if (trackBtn) {
      playlist.select(trackBtn.dataset.pickTrack);
      loadTrack(playlist.current, true);
    }
  });

  mmSeek?.addEventListener("pointerdown", () => { isSeeking = true; });
  mmSeek?.addEventListener("input", () => {
    const pct = Number(mmSeek.value) / 10;
    mmSeek.style.setProperty("--seek-pct", `${pct.toFixed(2)}%`);
    if (Number.isFinite(audio.duration) && audio.duration > 0) {
      const target = (pct / 100) * audio.duration;
      if (mmCurTime) mmCurTime.textContent = formatTime(target);
    }
  });
  const commitSeek = () => {
    if (!isSeeking) return;
    isSeeking = false;
    if (Number.isFinite(audio.duration) && audio.duration > 0) {
      audio.currentTime = (Number(mmSeek.value) / 1000) * audio.duration;
    }
  };
  mmSeek?.addEventListener("change", commitSeek);
  mmSeek?.addEventListener("pointerup", commitSeek);

  mmMuteBtn?.addEventListener("click", () => {
    audio.muted = !audio.muted;
    syncVolumeUI();
  });
  mmVol?.addEventListener("input", () => {
    const v = Math.max(0, Math.min(100, Number(mmVol.value) || 0));
    audio.muted = v === 0;
    audio.volume = v / 100;
    writeSetting("volume", v);
    syncVolumeUI();
  });

  for (const evt of ["play", "pause", "ended", "timeupdate", "loadedmetadata", "durationchange", "emptied"]) {
    audio.addEventListener(evt, () => { syncPlayState(); syncProgress(); });
  }
  audio.addEventListener("ended", () => step(1, true));
  for (const img of [coverImg, mmCover].filter(Boolean)) {
    img.addEventListener("error", () => { img.hidden = true; });
  }

  syncMode();
  syncVolumeUI();
  // 启动时即静默预加载当前歌曲封面与元信息，未播放状态也直接显示专辑封面。
  loadTrack(playlist.current, false);

  return {
    togglePlay,
    next: () => step(1),
    openModal,
    closeModal,
    switchPlaylist,
    get current() { return playlist.current; },
    get playlist() { return activePlaylistDef; },
  };
}
