import type { DownloadHistoryItem, LocalAudioFile, TrackItem } from "../mygo";
export type { LocalAudioFile };

export const DEFAULT_SOURCE_IDS = ["kuwo", "netease", "kugou", "qq", "yinyueku"] as const;

export const FALLBACK_SOURCES: SourceInfo[] = [
  { id: "kuwo", name: "酷我", avail: true, note: "", mode: "local" },
  { id: "netease", name: "网易云", avail: true, note: "", mode: "local" },
  { id: "kugou", name: "酷狗", avail: true, note: "", mode: "local" },
  { id: "qq", name: "QQ音乐", avail: true, note: "", mode: "local" },
  { id: "yinyueku", name: "音乐库", avail: true, note: "", mode: "local" },
];

export interface SourceInfo {
  id: string;
  name: string;
  avail: boolean;
  note: string;
  mode: string;
}

export interface SearchTrack {
  id: string;
  name: string;
  artist: string;
  album: string;
  duration: number;
  durationText: string;
  ext: string;
  sizetext: string;
  bytes: number;
  src: string;
  srcName: string;
  url: string;
  cover: string;
  playlist: string;
  subdir: string;
  downloadable: boolean;
  trialClip: boolean;
  localPath?: string;
}

export type HistoryItem = DownloadHistoryItem;

export interface SidecarSettings {
  workers: number;
  lyric: boolean;
  limit: number;
  sources: string[];
  sourcesSet: boolean;
  volume: number;
  loop: number;
  outdir: string;
  fmt: string;
  cachedir: string;
  nameorder: string;
  fontscale: number;
  lyricmode: string;
  cover: boolean;
  embed: boolean;
  pathTpl: string;
  nameTpl: string;
  conflict: string;
}

export interface DownloadTask {
  taskId: string;
  track: SearchTrack;
  mode: "download" | "cache";
  status: "queued" | "downloading" | "done" | "exists" | "failed";
  path?: string;
  error?: string;
  sizetext?: string;
  createdAt: number;
}

export interface LyricLine {
  timeSec: number;
  text: string;
  trans?: string;
}

export type AppMode = "player" | "workbench";
export type LoopMode = "list" | "one" | "shuffle";
export type RightDrawer = null | "lyrics" | "queue";
export type PlayerNav =
  | { kind: "search" }
  | { kind: "recent" }
  | { kind: "favorites" }
  | { kind: "cached" }
  | { kind: "downloaded" }
  | { kind: "playlist"; id: number };

export function normalizeArtist(artist?: string): string {
  return (artist || "").trim() || "未知歌手";
}

const AUDIO_EXT_RANK: Record<string, number> = {
  flac: 6,
  wav: 5,
  alac: 5,
  ape: 5,
  m4a: 4,
  aac: 3,
  ogg: 3,
  opus: 3,
  mp3: 2,
  wma: 1,
};

function normMatchText(s?: string): string {
  return (s || "").trim().replace(/\s+/g, " ").toLowerCase();
}

function normSanitizedMatchText(s?: string): string {
  return (s || "")
    .replace(/[\\/:*?"<>|\r\n]/g, "_")
    .trim()
    .replace(/\s+/g, " ")
    .toLowerCase();
}

function stripFilenameExt(filename?: string): string {
  const base = (filename || "").trim();
  const dot = base.lastIndexOf(".");
  return dot > 0 ? base.slice(0, dot) : base;
}

function isArtistEmptyPlaceholder(normArtist: string): boolean {
  return (
    normArtist === "" ||
    normArtist === "未知歌手" ||
    normArtist === "本地音频" ||
    normArtist === "本地"
  );
}

function audioRank(ext?: string): number {
  const clean = (ext || "").replace(/^\./, "").trim().toLowerCase();
  return AUDIO_EXT_RANK[clean] ?? 0;
}

function pickBestMatchingLocal(
  track: Pick<SearchTrack, "name" | "artist">,
  files: LocalAudioFile[]
): LocalAudioFile | null {
  const rawName = normMatchText(track.name);
  const sanName = normSanitizedMatchText(track.name);
  if (!rawName) return null;

  const rawArtistCandidate = normMatchText(track.artist);
  const hasArtist = !isArtistEmptyPlaceholder(rawArtistCandidate);
  const rawArtist = hasArtist ? rawArtistCandidate : "";
  const sanArtist = hasArtist ? normSanitizedMatchText(track.artist) : "";

  const nameSet = new Set([rawName, sanName]);
  const artistSet = hasArtist ? new Set([rawArtist, sanArtist]) : null;
  const stemSet = new Set<string>();
  if (hasArtist) {
    stemSet.add(normMatchText(`${rawName} - ${rawArtist}`));
    stemSet.add(normMatchText(`${rawArtist} - ${rawName}`));
    stemSet.add(normSanitizedMatchText(`${track.name || ""} - ${track.artist || ""}`));
    stemSet.add(normSanitizedMatchText(`${track.artist || ""} - ${track.name || ""}`));
  } else {
    stemSet.add(rawName);
    stemSet.add(sanName);
  }

  let best: LocalAudioFile | null = null;
  for (const f of files) {
    if (!f.path) continue;
    if (f.bytes > 0 && f.bytes <= 1024) continue;

    const fRawName = normMatchText(f.name);
    const fSanName = normSanitizedMatchText(f.name);
    const fRawArtistCandidate = normMatchText(f.artist);
    const fHasArtist = !isArtistEmptyPlaceholder(fRawArtistCandidate);
    const fRawArtist = fHasArtist ? fRawArtistCandidate : "";
    const fSanArtist = fHasArtist ? normSanitizedMatchText(f.artist) : "";
    const fStemRaw = normMatchText(stripFilenameExt(f.filename));
    const fStemSan = normSanitizedMatchText(stripFilenameExt(f.filename));

    let matched = false;
    if (!hasArtist) {
      matched =
        nameSet.has(fRawName) ||
        nameSet.has(fSanName) ||
        stemSet.has(fStemRaw) ||
        stemSet.has(fStemSan);
    } else if (artistSet) {
      const nameMatches = nameSet.has(fRawName) || nameSet.has(fSanName);
      const artistMatches = artistSet.has(fRawArtist) || artistSet.has(fSanArtist);
      const swappedMatches =
        (artistSet.has(fRawName) || artistSet.has(fSanName)) &&
        (nameSet.has(fRawArtist) || nameSet.has(fSanArtist));
      const stemMatches = stemSet.has(fStemRaw) || stemSet.has(fStemSan);
      matched = (nameMatches && artistMatches) || swappedMatches || stemMatches;
    }

    if (!matched) continue;

    if (!best) {
      best = f;
      continue;
    }
    const rankDiff = audioRank(f.ext) - audioRank(best.ext);
    if (rankDiff > 0 || (rankDiff === 0 && (f.bytes || 0) > (best.bytes || 0))) {
      best = f;
    }
  }
  return best;
}

/**
 * 忽略音频格式，在本地已下载/已缓存曲库中匹配同歌：
 * 优先匹配已下载目录，其次匹配已缓存目录；同目录多版本优先无损与更大体积。
 */
export function findMatchingLocalFile(
  track: Pick<SearchTrack, "name" | "artist">,
  downloadedFiles: LocalAudioFile[],
  cachedFiles: LocalAudioFile[]
): LocalAudioFile | null {
  return (
    pickBestMatchingLocal(track, downloadedFiles) ||
    pickBestMatchingLocal(track, cachedFiles)
  );
}

export function makeTrackKey(t: {
  id?: string;
  src?: string;
  localPath?: string;
  name?: string;
  artist?: string;
}): string {
  if (t.src && t.id) return `${t.src}:${t.id}`;
  if (t.localPath) return `local:${t.localPath}`;
  return `${(t.name || "").trim().toLowerCase()}::${(t.artist || "").trim().toLowerCase()}`;
}

export function searchTrackToStoreItem(t: SearchTrack): TrackItem {
  return {
    trackKey: makeTrackKey(t),
    id: t.id || "",
    src: t.src || "kuwo",
    srcName: t.srcName || t.src || "",
    name: t.name || "",
    artist: t.artist || "",
    album: t.album || "",
    duration: t.duration || 0,
    durationText: t.durationText || formatSec(t.duration || 0),
    ext: t.ext || "",
    sizetext: t.sizetext || "",
    bytes: t.bytes || 0,
    // 不把易过期在线 CDN 直链落库，避免下次播放命中过期链接
    url: "",
    cover: t.cover || "",
    localPath: t.localPath || "",
    createdAt: Math.floor(Date.now() / 1000),
  };
}

export function storeItemToSearchTrack(t: TrackItem): SearchTrack {
  return {
    id: t.id || "",
    name: t.name || "",
    artist: t.artist || "",
    album: t.album || "",
    duration: t.duration || 0,
    durationText: t.durationText || formatSec(t.duration || 0),
    ext: t.ext || "",
    sizetext: t.sizetext || "",
    bytes: t.bytes || 0,
    src: t.src || "",
    srcName: t.srcName || t.src || "",
    // 严格清空持久化 URL，由服务端代理按 (src, id) 实时解析并携带音源请求头
    url: "",
    cover: t.cover || "",
    playlist: "",
    subdir: "",
    downloadable: true,
    trialClip: false,
    localPath: t.localPath || undefined,
  };
}

export function localFileToSearchTrack(f: LocalAudioFile, label: string): SearchTrack {
  return {
    id: f.path,
    name: f.name || f.filename,
    artist: f.artist || "本地音频",
    album: label,
    duration: 0,
    durationText: "--:--",
    ext: f.ext,
    sizetext: f.sizetext,
    bytes: f.bytes,
    src: "local",
    srcName: label,
    url: "",
    cover: "",
    playlist: "",
    subdir: "",
    downloadable: true,
    trialClip: false,
    localPath: f.path,
  };
}

export function formatSec(sec: number): string {
  if (!Number.isFinite(sec) || sec <= 0) return "0:00";
  const s = Math.floor(sec);
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${r < 10 ? "0" : ""}${r}`;
}

export function formatBytes(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  let idx = 0;
  let val = n;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx++;
  }
  return idx === 0 ? `${Math.round(val)} B` : `${val.toFixed(2)} ${units[idx]}`;
}

export function formatHistoryTime(ts?: number): string {
  if (!ts || !Number.isFinite(ts)) return "";
  const ms = ts > 1e12 ? ts : ts * 1000;
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (v: number) => String(v).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function parseLrc(raw: string): LyricLine[] {
  if (!raw) return [];
  let offsetSec = 0;
  const offsetMatch = raw.match(/\[offset:\s*([+-]?\d+)\s*\]/i);
  if (offsetMatch) {
    offsetSec = parseInt(offsetMatch[1], 10) / 1000;
  }

  const rawEntries: Array<{ timeSec: number; text: string }> = [];
  const re = /\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]/g;
  for (const row of raw.split(/\r?\n/)) {
    const matches = [...row.matchAll(re)];
    if (matches.length === 0) continue;
    const text = row.replace(re, "").trim();
    if (!text) continue;
    for (const m of matches) {
      const min = parseInt(m[1], 10);
      const sec = parseInt(m[2], 10);
      const frac = m[3] ? parseInt(m[3].padEnd(3, "0"), 10) / 1000 : 0;
      const timeSec = Math.max(0, min * 60 + sec + frac + offsetSec);
      rawEntries.push({ timeSec, text });
    }
  }

  rawEntries.sort((a, b) => a.timeSec - b.timeSec);

  // 合并同时间戳双语歌词（保留原文 + 译文），避免高亮错行
  const merged: LyricLine[] = [];
  for (const entry of rawEntries) {
    const last = merged[merged.length - 1];
    if (last && Math.abs(last.timeSec - entry.timeSec) < 0.05) {
      if (entry.text !== last.text) {
        last.trans = last.trans ? `${last.trans} / ${entry.text}` : entry.text;
      }
    } else {
      merged.push({ timeSec: entry.timeSec, text: entry.text });
    }
  }
  return merged;
}
