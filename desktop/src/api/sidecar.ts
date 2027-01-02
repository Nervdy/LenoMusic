import { AppService, MusicStoreService, type LocalFilesResult, type RuntimeStatus } from "../mygo";
import type { SearchTrack, SidecarSettings, SourceInfo } from "../types/music";

const SAFE_AUDIO_EXTS = new Set([
  "mp3",
  "flac",
  "wav",
  "ogg",
  "m4a",
  "aac",
  "opus",
  "wma",
  "ape",
  "alac",
]);

function normalizeAudioExt(raw: string | undefined, fallback = "mp3"): string {
  const cleaned = (raw || "")
    .trim()
    .replace(/^\./, "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
  return SAFE_AUDIO_EXTS.has(cleaned) ? cleaned : fallback;
}

function extractSafeAudioExtFromPath(absPath: string, fallback = "mp3"): string {
  const cleanPath = absPath.split(/[?#]/, 1)[0] || "";
  const slashIdx = Math.max(cleanPath.lastIndexOf("/"), cleanPath.lastIndexOf("\\"));
  const base = slashIdx >= 0 ? cleanPath.slice(slashIdx + 1) : cleanPath;
  const dotIdx = base.lastIndexOf(".");
  if (dotIdx <= 0 || dotIdx === base.length - 1) return fallback;
  return normalizeAudioExt(base.slice(dotIdx + 1), fallback);
}

export class SidecarClient {
  private mediaBaseUrl: string;
  private started: boolean;

  constructor(rt: Pick<RuntimeStatus, "started" | "mediaBaseUrl">) {
    this.mediaBaseUrl = (rt.mediaBaseUrl || "").replace(/\/+$/, "");
    this.started = rt.started;
  }

  private async request<T>(path: string, init?: RequestInit): Promise<T> {
    if (!this.started) {
      throw new Error("Leno Sidecar 尚未就绪");
    }
    const method = (init?.method || "GET").toUpperCase();
    const bodyStr = typeof init?.body === "string" ? init.body : "";
    const signal = init?.signal;
    if (signal?.aborted) {
      throw new DOMException("Aborted", "AbortError");
    }

    // 使用 mygo-runtime 原生 .with({ signal }) 将取消直接透传至 Go context，避免 Promise.race 泄漏与未捕获拒绝
    const res = signal
      ? await AppService.sidecarRequest.with({ signal })(method, path, bodyStr)
      : await AppService.sidecarRequest(method, path, bodyStr);

    let data: Record<string, unknown> = {};
    try {
      data = res.body ? (JSON.parse(res.body) as Record<string, unknown>) : {};
    } catch {
      throw new Error(`Sidecar 返回非 JSON (${res.status}): ${res.body.slice(0, 120)}`);
    }
    if (res.status < 200 || res.status >= 300) {
      const errMsg = typeof data.error === "string" && data.error ? data.error : `HTTP ${res.status}`;
      throw new Error(errMsg);
    }
    return data as T;
  }

  getSources(signal?: AbortSignal) {
    return this.request<{ ok: boolean; sources: SourceInfo[]; pluginVersion: string }>("/api/sources", {
      signal,
    });
  }

  search(
    params: { keyword: string; sources: string[]; limit: number; probe?: boolean; probeBudget?: number },
    signal?: AbortSignal
  ) {
    return this.request<{
      ok: boolean;
      keyword: string;
      total: number;
      hiddenCount: number;
      items: SearchTrack[];
      errors?: string[];
    }>("/api/search", {
      method: "POST",
      body: JSON.stringify({ ...params, probe: params.probe ?? true }),
      signal,
    });
  }

  cancelSearch() {
    return this.request<{ ok: boolean; cancelled: boolean }>("/api/search/cancel", {
      method: "POST",
      body: JSON.stringify({}),
    });
  }

  probeRows(items: SearchTrack[], signal?: AbortSignal) {
    return this.request<{ ok: boolean; items: SearchTrack[] }>("/api/probe", {
      method: "POST",
      body: JSON.stringify({ items }),
      signal,
    });
  }

  getTrackLyric(track: SearchTrack, signal?: AbortSignal) {
    return this.request<{ ok: boolean; bytes: number; lrc: string }>("/api/track/lyric", {
      method: "POST",
      body: JSON.stringify(track),
      signal,
    });
  }

  downloadOne(params: {
    track: SearchTrack;
    outdir?: string;
    cachedir?: string;
    nameorder?: string;
    wantLyric?: boolean;
    lyricOnly?: boolean;
    cover?: boolean;
    mode?: "download" | "cache";
  }) {
    return AppService.downloadTrack({
      id: params.track.id || "",
      src: params.track.src || "kuwo",
      name: params.track.name || "",
      artist: params.track.artist || "",
      album: params.track.album || "",
      ext: params.track.ext || "flac",
      url: params.track.url || "",
      outdir: params.outdir || "",
      cachedir: params.cachedir || "",
      nameorder: params.nameorder || "name_artist",
      mode: params.mode || "download",
      wantLyric: params.wantLyric ?? true,
      lyricOnly: params.lyricOnly ?? false,
      cover: params.cover ?? false,
      coverUrl: params.track.cover || "",
    });
  }

  getLocalFiles(outdir?: string, cachedir?: string): Promise<LocalFilesResult> {
    return AppService.listLocalFiles(outdir || "", cachedir || "");
  }

  clearHistory(): Promise<void> {
    return MusicStoreService.clearDownloadHistory();
  }

  getSettings(signal?: AbortSignal) {
    return this.request<{ ok: boolean; settings: SidecarSettings }>("/api/settings", { signal });
  }

  saveSettings(patch: Partial<SidecarSettings>) {
    return this.request<{ ok: boolean; settings: SidecarSettings }>("/api/settings", {
      method: "PUT",
      body: JSON.stringify(patch),
    });
  }

  parseImport(params: { text: string; filename?: string; format?: string }) {
    return this.request<{
      ok: boolean;
      error?: string;
      source: string;
      playlistName: string;
      items: Array<{ name: string; artist: string; album: string; duration: string }>;
    }>("/api/import/parse", {
      method: "POST",
      body: JSON.stringify(params),
    });
  }

  scanLibrary(dir?: string) {
    return this.request<{
      ok: boolean;
      dir: string;
      total: number;
      items: Array<{
        path: string;
        name: string;
        artist: string;
        album: string;
        ext: string;
        bytes: number;
        sizetext: string;
        duration: number;
        quality: string;
        rank: number;
        key: string;
        keep: boolean;
      }>;
    }>("/api/library/scan", {
      method: "POST",
      body: JSON.stringify({ dir: dir || "" }),
    });
  }

  buildLocalFileUrl(absPath: string): string {
    if (!this.mediaBaseUrl || !absPath) return "";
    const safeExt = extractSafeAudioExtFromPath(absPath, "mp3");
    return `${this.mediaBaseUrl}/file.${safeExt}?path=${encodeURIComponent(absPath)}`;
  }

  buildStreamUrl(track: SearchTrack, opts?: { refresh?: boolean }): string {
    if (!this.mediaBaseUrl) return "";
    const cleanExt = normalizeAudioExt(track.ext, "mp3");
    const params = new URLSearchParams({
      src: track.src || "kuwo",
      id: track.id || "",
      name: track.name || "",
      artist: track.artist || "",
      ext: cleanExt,
    });
    if (opts?.refresh) {
      params.set("refresh", "1");
    }
    return `${this.mediaBaseUrl}/stream.${cleanExt}?${params.toString()}`;
  }

  buildCoverUrl(
    track: Pick<SearchTrack, "src" | "id" | "cover" | "localPath"> | null | undefined
  ): string {
    if (!this.mediaBaseUrl || !track) return "";
    const localPath = (track.localPath || "").trim();
    const isHttpCover = /^https?:\/\//i.test(track.cover || "");
    const hasOnlineIdentity = Boolean(track.src && track.src !== "local" && track.id);
    if (!localPath && !isHttpCover && !hasOnlineIdentity) return "";
    const params = new URLSearchParams();
    if (localPath) {
      params.set("path", localPath);
    }
    if (hasOnlineIdentity) {
      params.set("src", track.src);
      params.set("id", track.id);
    }
    if (isHttpCover) {
      params.set("url", track.cover);
    }
    return `${this.mediaBaseUrl}/cover?${params.toString()}`;
  }
}
