import { AppService, type RuntimeStatus } from "../mygo";
import type {
  HistoryItem,
  LocalAudioFile,
  SearchTrack,
  SidecarSettings,
  SourceInfo,
} from "../types/music";

export class SidecarClient {
  private token: string;
  private mediaBaseUrl: string;
  private started: boolean;

  constructor(rt: RuntimeStatus) {
    this.token = rt.sidecarToken;
    this.mediaBaseUrl = rt.mediaBaseUrl;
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

    const callPromise = AppService.sidecarRequest(method, path, bodyStr);
    const res = signal
      ? await Promise.race([
          callPromise,
          new Promise<never>((_, reject) => {
            signal.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), {
              once: true,
            });
          }),
        ])
      : await callPromise;

    let data: any = {};
    try {
      data = res.body ? JSON.parse(res.body) : {};
    } catch {
      throw new Error(`Sidecar 返回非 JSON (${res.status}): ${res.body.slice(0, 120)}`);
    }
    if (res.status < 200 || res.status >= 300) {
      throw new Error(data?.error || `HTTP ${res.status}`);
    }
    return data as T;
  }

  getSources() {
    return this.request<{ ok: boolean; sources: SourceInfo[]; pluginVersion: string }>("/api/sources");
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

  probeRows(items: SearchTrack[]) {
    return this.request<{ ok: boolean; items: SearchTrack[] }>("/api/probe", {
      method: "POST",
      body: JSON.stringify({ items }),
    });
  }

  getTrackUrl(track: Pick<SearchTrack, "src" | "id" | "url" | "cover">) {
    return this.request<{ ok: boolean; url: string; cover: string; headers: string[] }>("/api/track/url", {
      method: "POST",
      body: JSON.stringify(track),
    });
  }

  getTrackLyric(track: SearchTrack) {
    return this.request<{ ok: boolean; bytes: number; lrc: string }>("/api/track/lyric", {
      method: "POST",
      body: JSON.stringify(track),
    });
  }

  downloadOne(params: {
    track: SearchTrack;
    outdir?: string;
    cachedir?: string;
    nameorder?: string;
    wantLyric?: boolean;
    lyricOnly?: boolean;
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
    });
  }

  getLocalFiles(outdir?: string) {
    const q = outdir ? `?outdir=${encodeURIComponent(outdir)}` : "";
    return this.request<{
      ok: boolean;
      outdir: string;
      cachedir: string;
      downloaded: LocalAudioFile[];
      cached: LocalAudioFile[];
      history: HistoryItem[];
    }>(`/api/local${q}`);
  }

  clearHistory() {
    return this.request<{ ok: boolean }>("/api/history/clear", {
      method: "POST",
      body: JSON.stringify({}),
    });
  }

  getSettings() {
    return this.request<{ ok: boolean; settings: SidecarSettings }>("/api/settings");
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
    const ext = absPath.split(".").pop()?.toLowerCase() || "flac";
    return `${this.mediaBaseUrl}/media/file.${ext}?path=${encodeURIComponent(absPath)}`;
  }

  buildStreamUrl(track: SearchTrack): string {
    const ext = (track.ext || "flac").replace(/^\./, "").toLowerCase();
    const params = new URLSearchParams({
      src: track.src || "kuwo",
      id: track.id || "",
      url: track.url || "",
      ext,
    });
    return `${this.mediaBaseUrl}/media/stream.${ext}?${params.toString()}`;
  }
}
