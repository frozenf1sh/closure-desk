import { lyricAt, parseLyrics } from "../../../domains/music/lyrics.js";
import { createPlaylist, playbackModes } from "../../../domains/music/playlist.js";
import { readTimedStorage, writeTimedStorage } from "../../../shared/api/cache.ts";
import { escapeHtml } from "../../../shared/dom/html.ts";
import { icon } from "../../../shared/dom/icons.ts";
import { readSetting, writeSetting } from "../../../shared/dom/settings.ts";
import { siteBase } from "../../../shared/url/base.ts";

const modeLabel = { sequence: "顺序播放", "repeat-one": "单曲循环", shuffle: "随机播放" };
const modeShort = { sequence: "顺序", "repeat-one": "单曲", shuffle: "随机" };
const modeIcon = { sequence: "sequence", "repeat-one": "repeat-one", shuffle: "shuffle" };
const TRACK_META_TTL_MS = 24 * 60 * 60 * 1000;
const TRACK_CACHE_PREFIX = `closure-desk:track:v1:${siteBase.href}:`;

function formatTime(seconds) {
  const t = Number.isFinite(seconds) && seconds > 0 ? Math.floor(seconds) : 0;
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, "0")}`;
}

/**
 * 挂载拟物塞壬唱片 CD 盒播放器 + 居中放大歌单浮窗：
 * - 通过注入的 resolveTrack 走后端 MusicService.ResolveTrack 解析播放地址、封面与歌词；
 * - 遵守服务端有效期，地址过期或切歌播放出错时自动重新解析一次；
 * - 空曲库与空歌单时安全展示空态，不抛异常。
 */
export function mountCdPlayer({
  audio,
  cdRoot,
  barRoot,
  progressBar,
  modal,
  playlists: initialPlaylists = [],
  tracks: initialTracks = [],
  resolveTrack,
  ensureLibrary = null,
}) {
  const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)");
  const emptyPlaylist = { id: "", name: "暂无歌单", subtitle: "暂未收录曲目", badge: "EMPTY", tracks: [] };

  let availablePlaylists = [];
  let activePlaylistDef = emptyPlaylist;
  let playlist = createPlaylist([], readSetting("music-mode-v2", "shuffle"));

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
        <img id="cd-cover" alt="" referrerpolicy="no-referrer" hidden>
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
              <img id="mm-cover" alt="" referrerpolicy="no-referrer" hidden>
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
  let resolveController = null;
  let loadedId = null;
  let activeCoverTrackId = null;
  let resolveReq = 0;
  let playReq = 0;
  let retriedTrackId = "";
  let lyrics = [];
  let activeLyricIndex = -1;
  let currentSub = "塞壬唱片 · Monster Siren";
  let wantsPlay = false;
  let isSeeking = false;
  let modalAnim = null;
  let libraryLoaded = initialPlaylists.length > 0 || initialTracks.length > 0;
  let libraryPending = Boolean(ensureLibrary) && !libraryLoaded;

  const savedVol = Math.max(0, Math.min(100, Number(readSetting("volume", 65)) || 65));
  audio.volume = savedVol / 100;
  if (mmVol) mmVol.value = String(savedVol);

  function getCachedPlayback(trackId) {
    let entry = resolvedCache.get(trackId);
    if (!entry) {
      entry = readTimedStorage("session", `${TRACK_CACHE_PREFIX}pb:${trackId}`);
      if (entry) resolvedCache.set(trackId, entry);
    }
    if (!entry) return null;
    if (entry.expiresAtMs > 0 && Date.now() >= entry.expiresAtMs - 3000) {
      resolvedCache.delete(trackId);
      return null;
    }
    return entry;
  }

  function saveCachedPlayback(trackId, resolved) {
    resolvedCache.set(trackId, resolved);
    const ttlMs = resolved.expiresAtMs > 0
      ? Math.max(0, resolved.expiresAtMs - Date.now() - 3000)
      : 5 * 60_000;
    if (ttlMs > 2000) {
      writeTimedStorage("session", `${TRACK_CACHE_PREFIX}pb:${trackId}`, resolved, ttlMs);
    }
    // 封面、专辑与歌词相对稳定，持久化到 localStorage 24 小时，刷新时免去无意义的预解析请求。
    writeTimedStorage("local", `${TRACK_CACHE_PREFIX}meta:${trackId}`, {
      title: resolved.title,
      artist: resolved.artist,
      album: resolved.album,
      cover: resolved.cover,
      lyrics: resolved.lyrics,
    }, TRACK_META_TTL_MS);
  }

  function getCachedTrackMeta(trackId) {
    return readTimedStorage("local", `${TRACK_CACHE_PREFIX}meta:${trackId}`);
  }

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
          aria-selected="${pl.id === activePlaylistDef.id}" data-pick-playlist="${escapeHtml(pl.id)}" data-playlist-name="${escapeHtml(pl.name)}">
          <span>${escapeHtml(pl.name)}</span>
          <em>${pl.tracks.length}</em>
        </button>
      `).join("");
    }

    if (mmQueue) {
      if (!playlist.tracks.length) {
        mmQueue.innerHTML = `<li class="desk-empty-card">暂无可播放曲目</li>`;
        return;
      }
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
    const hasTracks = Boolean(playlist.current);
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
      btn.disabled = !hasTracks && !libraryPending;
      btn.querySelector("use")?.setAttribute("href", playing ? "#i-pause" : "#i-play");
      btn.setAttribute("aria-label", label);
      btn.title = label;
    }
    for (const btn of stepButtons) {
      btn.disabled = playlist.tracks.length <= 1 && !libraryPending;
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

  async function loadTrack(track, autoplay, { forceFresh = false, deferResolve = false } = {}) {
    resolveController?.abort();
    resolveController = null;
    if (!track || !resolveTrack) {
      loadedId = null;
      activeCoverTrackId = null;
      lyrics = [];
      setCoverUrl("");
      renderLyricsBox();
      syncTrackMeta();
      return;
    }
    wantsPlay = autoplay;
    const req = ++resolveReq;
    playReq++;
    if (!forceFresh) retriedTrackId = "";
    const sameTrack = activeCoverTrackId === track.id;
    audio.pause();
    audio.removeAttribute("src");
    audio.load();
    loadedId = null;
    if (!sameTrack) {
      lyrics = [];
      currentSub = `${activePlaylistDef.name} · Monster Siren`;
    }
    cdError.hidden = true;

    const cached = forceFresh ? null : getCachedPlayback(track.id);
    const localMeta = cached ? null : getCachedTrackMeta(track.id);
    if (cached) {
      activeCoverTrackId = track.id;
      setCoverUrl(cached.cover);
      currentSub = cached.album ? `${cached.album} · ${cached.artist || "塞壬唱片-MSR"}` : currentSub;
      lyrics = parseLyrics(cached.lyrics);
    } else if (localMeta) {
      activeCoverTrackId = track.id;
      setCoverUrl(localMeta.cover);
      currentSub = localMeta.album
        ? `${localMeta.album} · ${localMeta.artist || "塞壬唱片-MSR"}`
        : `${activePlaylistDef.name} · Monster Siren`;
      lyrics = parseLyrics(localMeta.lyrics);
    } else if (!sameTrack) {
      activeCoverTrackId = null;
      setCoverUrl("");
    }
    renderLyricsBox();
    syncTrackMeta();

    // 非播放态若本地已有封面/歌词元数据缓存，或处于隐藏空间延后解析模式，则不再提前请求易过期的 ResolveTrack。
    if (!autoplay && !forceFresh && !cached && (localMeta || deferResolve)) {
      return;
    }

    const controller = new AbortController();
    resolveController = controller;
    try {
      const resolved = cached ?? await resolveTrack(track.id, controller.signal);
      if (req !== resolveReq) return;
      saveCachedPlayback(track.id, resolved);
      if (!resolved.source) throw new Error("No audio");
      activeCoverTrackId = track.id;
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
    const current = playlist.current;
    if (!current) return;
    // 若缓存地址已临近过期，自动重新解析一次后再播。
    const cached = getCachedPlayback(current.id);
    if (loadedId !== current.id || !cached) {
      loadTrack(current, true, { forceFresh: !cached });
      return;
    }
    const req = ++playReq;
    cdError.hidden = true;
    audio.play().catch((err) => {
      if (req !== playReq || err.name === "AbortError") return;
      // 首次播放失败时尝试重新解析一次地址，应对上游动态链接失效。
      if (retriedTrackId !== current.id) {
        retriedTrackId = current.id;
        resolvedCache.delete(current.id);
        loadTrack(current, true, { forceFresh: true });
        return;
      }
      wantsPlay = false;
      cdError.hidden = false;
      syncPlayState();
    });
  }

  async function togglePlay() {
    if (!libraryLoaded && ensureLibrary) {
      await ensureLibrary({ autoplay: true });
      return;
    }
    if (!playlist.current) return;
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

  async function step(dir, ended = false) {
    if (!libraryLoaded && ensureLibrary) {
      await ensureLibrary({ autoplay: false });
    }
    if (!playlist.tracks.length) return;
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
    const target = availablePlaylists.find((p) => p.id === playlistId || p.name === playlistId);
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

  /** 注入后端加载完成的曲库与歌单数据，自动兼容旧版按歌单名保存的本地偏好。 */
  function setLibrary({ playlists = [], tracks = [] } = {}, { autoplay = false, deferResolve = false, silentInit = false } = {}) {
    resolvedCache.clear();
    if (!silentInit) {
      libraryLoaded = true;
      libraryPending = false;
    }
    if (playlists.length > 0) {
      availablePlaylists = playlists;
    } else if (tracks.length > 0) {
      availablePlaylists = [{ id: "__default__", name: "全部曲目", subtitle: "全站收录曲库", badge: "ALL", tracks }];
    } else {
      availablePlaylists = [];
    }

    if (!availablePlaylists.length) {
      activePlaylistDef = emptyPlaylist;
      playlist = createPlaylist([], playlist.mode);
      currentSub = silentInit && libraryPending ? "塞壬唱片 · 点击播放" : "暂未收录曲目";
      loadTrack(null, false);
      return;
    }

    const savedPlaylistId = readSetting("music-playlist", "");
    activePlaylistDef = availablePlaylists.find((p) => p.id === savedPlaylistId || p.name === savedPlaylistId)
      ?? availablePlaylists[0];
    playlist = createPlaylist(activePlaylistDef.tracks, playlist.mode);
    if (playlist.mode === "shuffle" && activePlaylistDef.tracks.length > 1) {
      const pick = activePlaylistDef.tracks[Math.floor(Math.random() * activePlaylistDef.tracks.length)];
      if (pick) playlist.select(pick.id);
    }
    syncMode();
    loadTrack(playlist.current, autoplay, { deferResolve });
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
    if (!libraryLoaded && ensureLibrary) {
      ensureLibrary({ autoplay: false });
    } else if (playlist.current && !activeCoverTrackId && !getCachedPlayback(playlist.current.id)) {
      loadTrack(playlist.current, false);
    }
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
  setLibrary({ playlists: initialPlaylists, tracks: initialTracks }, { silentInit: !libraryLoaded });

  return {
    setLibrary,
    ensurePreview() {
      if (playlist.current && !activeCoverTrackId && !getCachedPlayback(playlist.current.id)) {
        loadTrack(playlist.current, false);
      }
    },
    togglePlay,
    next: () => step(1),
    openModal,
    closeModal,
    switchPlaylist,
    get current() { return playlist.current; },
    get playlist() { return activePlaylistDef; },
  };
}
