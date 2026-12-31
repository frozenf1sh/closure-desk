// @ts-check
export const playbackModes = ["sequence", "repeat-one", "shuffle"];

/**
 * 管理播放顺序；随机模式会保留上一首和下一首的历史。
 * @template {{ id: string }} T
 * @param {T[]} tracks
 * @param {string} initialMode
 * @param {() => number} random
 */
export function createPlaylist(tracks, initialMode, random = Math.random) {
  /** @type {T | null} */
  let current = tracks[0] ?? null;
  let mode = playbackModes.includes(initialMode) ? initialMode : "sequence";
  /** @type {T[]} */
  let upcoming = [];
  /** @type {T[]} */
  let history = [];

  /** @param {T | null} track */
  function choose(track) {
    current = track;
    upcoming = [];
    history = [];
    return current;
  }

  /** @param {number} direction */
  function advance(direction, ended = false) {
    if (!current) return null;
    if (ended && mode === "repeat-one") return current;
    if (mode === "shuffle" && tracks.length > 1) {
      if (direction < 0) {
        const previous = history.pop();
        if (previous) {
          upcoming.unshift(current);
          current = previous;
        }
        return current;
      }
      if (!upcoming.length) {
        upcoming = tracks.filter((track) => track !== current);
        for (let i = upcoming.length - 1; i > 0; i--) {
          const j = Math.floor(random() * (i + 1));
          [upcoming[i], upcoming[j]] = [upcoming[j], upcoming[i]];
        }
      }
      history.push(current);
      if (history.length > 100) history.shift();
      current = upcoming.shift() ?? null;
      return current;
    }
    const next = tracks.indexOf(current) + direction;
    if (ended && mode === "sequence" && next === tracks.length) return null;
    current = tracks[(next + tracks.length) % tracks.length];
    return current;
  }

  return {
    get tracks() { return [...tracks]; },
    get current() { return current; },
    get mode() { return mode; },
    /** @param {string} value */
    setMode(value) {
      if (!playbackModes.includes(value) || value === mode) return;
      mode = value;
      choose(current);
    },
    /** @param {string} id */
    select(id) {
      const track = tracks.find((item) => item.id === id);
      return track ? choose(track) : null;
    },
    advance,
  };
}
