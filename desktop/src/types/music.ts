import type { TrackItem } from "../mygo";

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

export interface LocalAudioFile {
  path: string;
  filename: string;
  name: string;
  artist: string;
  ext: string;
  bytes: number;
  sizetext: string;
  mtime: number;
}

export interface HistoryItem {
  label: string;
  name: string;
  artist: string;
  album: string;
  ext: string;
  size: string;
  bytes: number;
  status: string;
  path: string;
  time: string;
  src: string;
  songId: string;
  playlist: string;
}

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
}

export type AppMode = "player" | "workbench";
export type LoopMode = "list" | "one" | "shuffle";

export function makeTrackKey(t: { id?: string; src?: string; localPath?: string; name?: string; artist?: string }): string {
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
    url: t.url || "",
    cover: t.cover || "",
    localPath: t.localPath || "",
    createdAt: Math.floor(Date.now() / 1000),
  };
}

export function storeItemToSearchTrack(t: TrackItem): SearchTrack {
  return {
    id: t.id,
    name: t.name,
    artist: t.artist,
    album: t.album,
    duration: t.duration,
    durationText: t.durationText || formatSec(t.duration),
    ext: t.ext,
    sizetext: t.sizetext,
    bytes: t.bytes,
    src: t.src,
    srcName: t.srcName || t.src,
    url: t.url,
    cover: t.cover,
    playlist: "",
    subdir: "",
    downloadable: true,
    trialClip: false,
    localPath: t.localPath,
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
  if (!n || n <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  let idx = 0;
  let val = n;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx++;
  }
  return idx === 0 ? `${val} B` : `${val.toFixed(2)} ${units[idx]}`;
}

export function parseLrc(raw: string): LyricLine[] {
  if (!raw) return [];
  const lines: LyricLine[] = [];
  const re = /\[(\d{1,2}):(\d{2})(?:\.(\d{1,3}))?\]/g;
  for (const row of raw.split(/\r?\n/)) {
    const matches = [...row.matchAll(re)];
    if (matches.length === 0) continue;
    const text = row.replace(re, "").trim();
    if (!text) continue;
    for (const m of matches) {
      const min = parseInt(m[1], 10);
      const sec = parseInt(m[2], 10);
      const ms = m[3] ? parseInt(m[3].padEnd(3, "0"), 10) : 0;
      lines.push({ timeSec: min * 60 + sec + ms / 1000, text });
    }
  }
  lines.sort((a, b) => a.timeSec - b.timeSec);
  return lines;
}
