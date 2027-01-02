import React, { useEffect, useState } from "react";
import { FolderOpen, Loader2, Play, Plus, RefreshCw, Trash2, X } from "lucide-react";
import type { Playlist, RuntimeStatus } from "../mygo";
import {
  type DownloadTask,
  type HistoryItem,
  type LocalAudioFile,
  type SearchTrack,
  type SidecarSettings,
  formatHistoryTime,
  localFileToSearchTrack,
} from "../types/music";

export type ActiveModal =
  | null
  | "downloads"
  | "import"
  | "library"
  | "settings"
  | "about"
  | { kind: "addToPlaylist"; track: SearchTrack };

interface ModalsProps {
  modal: ActiveModal;
  onClose: () => void;
  runtime: RuntimeStatus | null;
  restartingSidecar: boolean;
  onRestartSidecar: () => Promise<void>;
  tasks: DownloadTask[];
  onClearFinishedTasks: () => void;
  history: HistoryItem[];
  downloadedFiles: LocalAudioFile[];
  settings: SidecarSettings | null;
  playlists: Playlist[];
  onSaveSettings: (patch: Partial<SidecarSettings>) => Promise<void>;
  onPickDirectory: (target: "outdir" | "cachedir") => Promise<void>;
  onOpenDirectory: (dir: string) => void;
  onClearHistory: () => Promise<void>;
  onRevealPath: (path: string) => void;
  onPlayTrack: (track: SearchTrack, queue?: SearchTrack[]) => void;
  onAddTrackToPlaylist: (playlistId: number, track: SearchTrack) => Promise<void>;
  onCreatePlaylistAndAdd: (name: string, track: SearchTrack) => Promise<void>;
  onParseImport: (text: string) => Promise<{
    ok: boolean;
    error?: string;
    playlistName: string;
    items: Array<{ name: string; artist: string; album: string; duration: string }>;
  }>;
  onScanLibrary: (dir?: string) => Promise<{
    dir: string;
    total: number;
    items: Array<{
      path: string;
      name: string;
      artist: string;
      album: string;
      ext: string;
      sizetext: string;
      quality: string;
      keep: boolean;
    }>;
  }>;
  onQuickSearch: (kw: string) => void;
}

export const Modals: React.FC<ModalsProps> = React.memo(
  ({
    modal,
    onClose,
    runtime,
    restartingSidecar,
    onRestartSidecar,
    tasks,
    onClearFinishedTasks,
    history,
    downloadedFiles,
    settings,
    playlists,
    onSaveSettings,
    onPickDirectory,
    onOpenDirectory,
    onClearHistory,
    onRevealPath,
    onPlayTrack,
    onAddTrackToPlaylist,
    onCreatePlaylistAndAdd,
    onParseImport,
    onScanLibrary,
    onQuickSearch,
  }) => {
    const [dlTab, setDlTab] = useState<"tasks" | "history" | "downloaded">("tasks");
    const [confirmClearHistory, setConfirmClearHistory] = useState(false);
    const [importText, setImportText] = useState("");
    const [importLoading, setImportLoading] = useState(false);
    const [importError, setImportError] = useState("");
    const [importResult, setImportResult] = useState<{
      playlistName: string;
      items: Array<{ name: string; artist: string; album: string; duration: string }>;
      error?: string;
    } | null>(null);
    const [libLoading, setLibLoading] = useState(false);
    const [libError, setLibError] = useState("");
    const [libResult, setLibResult] = useState<{
      dir: string;
      total: number;
      items: Array<{
        path: string;
        name: string;
        artist: string;
        album: string;
        ext: string;
        sizetext: string;
        quality: string;
        keep: boolean;
      }>;
    } | null>(null);
    const [newPlName, setNewPlName] = useState("");
    const [playlistSubmitting, setPlaylistSubmitting] = useState(false);

    useEffect(() => {
      if (modal !== "downloads") {
        setConfirmClearHistory(false);
      }
    }, [modal]);

    if (!modal) return null;

    const isAddModal = typeof modal === "object" && modal.kind === "addToPlaylist";
    const downloadedAsTracks = downloadedFiles.map((f) => localFileToSearchTrack(f, "已下载"));
    const finishedTasksCount = tasks.filter(
      (t) => t.status === "done" || t.status === "exists" || t.status === "failed"
    ).length;

    const platformLabel = runtime
      ? `${runtime.platform || runtime.os || "unknown"}/${runtime.arch || "unknown"} · v${runtime.version || "—"}`
      : "未连接到原生宿主";

    return (
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="leno-modal-title"
        className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 p-4 backdrop-blur-[2px]"
        onMouseDown={(e) => {
          if (e.target === e.currentTarget) {
            setConfirmClearHistory(false);
            onClose();
          }
        }}
      >
        <div
          className="flex max-h-[82vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-[#E4E4E7] bg-white shadow-2xl"
          onMouseDown={(e) => e.stopPropagation()}
        >
          <div className="flex items-center justify-between border-b border-[#E4E4E7] px-5 py-3.5">
            <h3 id="leno-modal-title" className="truncate pr-3 text-sm font-bold text-[#09090B]">
              {modal === "downloads" && "下载管理（任务 / 历史 / 已下载）"}
              {modal === "import" && "歌单导入（公开链接 / CSV / M3U / TXT）"}
              {modal === "library" && "本地音乐库扫描与质量检查"}
              {modal === "settings" && "应用与下载设置"}
              {modal === "about" && "关于 LenoMusic × MyGo"}
              {isAddModal && `添加到自建歌单：${modal.track.name}`}
            </h3>
            <button
              type="button"
              onClick={() => {
                setConfirmClearHistory(false);
                onClose();
              }}
              aria-label="关闭弹窗"
              className="rounded-lg p-1 text-[#71717A] transition hover:bg-[#F4F4F5] hover:text-[#09090B]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto p-5 text-xs">
            {/* 下载管理 */}
            {modal === "downloads" && (
              <div className="flex flex-col gap-3">
                <div className="flex items-center justify-between border-b border-[#E4E4E7] pb-2">
                  <div className="flex gap-2">
                    {(
                      [
                        ["tasks", `任务 (${tasks.length})`],
                        ["history", `历史 (${history.length})`],
                        ["downloaded", `已下载 (${downloadedFiles.length})`],
                      ] as const
                    ).map(([t, label]) => (
                      <button
                        key={t}
                        type="button"
                        onClick={() => {
                          setDlTab(t);
                          setConfirmClearHistory(false);
                        }}
                        className={`rounded-lg px-3 py-1.5 font-semibold transition ${
                          dlTab === t
                            ? "bg-[#E11D48] text-white"
                            : "bg-[#F4F4F5] text-[#52525B] hover:text-[#09090B]"
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>

                  {dlTab === "tasks" && finishedTasksCount > 0 && (
                    <button
                      type="button"
                      onClick={onClearFinishedTasks}
                      className="rounded-lg border border-[#E4E4E7] px-2.5 py-1 text-[#52525B] hover:bg-[#F4F4F5] hover:text-[#09090B]"
                    >
                      清理已完成 ({finishedTasksCount})
                    </button>
                  )}

                  {dlTab === "history" && history.length > 0 && (
                    confirmClearHistory ? (
                      <div className="flex items-center gap-1.5">
                        <span className="text-[11px] text-red-600">确认清空全部历史？</span>
                        <button
                          type="button"
                          onClick={async () => {
                            setConfirmClearHistory(false);
                            await onClearHistory();
                          }}
                          className="rounded-md bg-red-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-red-700"
                        >
                          确认清空
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmClearHistory(false)}
                          className="rounded-md border border-[#E4E4E7] px-2 py-1 text-[11px] text-[#52525B] hover:bg-[#F4F4F5]"
                        >
                          取消
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmClearHistory(true)}
                        className="inline-flex items-center gap-1 rounded-lg border border-[#E4E4E7] px-2.5 py-1 text-[#52525B] hover:bg-red-50 hover:text-red-600"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        清空历史
                      </button>
                    )
                  )}
                </div>

                {dlTab === "tasks" && (
                  <div className="space-y-1.5">
                    {tasks.length === 0 ? (
                      <div className="py-10 text-center text-[#71717A]">当前没有下载任务</div>
                    ) : (
                      tasks.map((t) => (
                        <div
                          key={t.taskId}
                          className="flex items-center justify-between rounded-lg border border-[#E4E4E7] px-3 py-2"
                        >
                          <div className="min-w-0 pr-2">
                            <div className="truncate font-semibold text-[#09090B]">
                              {t.track.name} - {t.track.artist}
                            </div>
                            <div className="truncate text-[11px] text-[#71717A]">
                              {t.mode === "cache" ? "试听缓存" : "正式下载"} ·{" "}
                              {t.sizetext || t.track.sizetext || "—"}
                              {t.error ? ` · ${t.error}` : ""}
                            </div>
                          </div>
                          <div className="flex shrink-0 items-center gap-2">
                            <span
                              className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                                t.status === "done" || t.status === "exists"
                                  ? "bg-green-100 text-green-700"
                                  : t.status === "failed"
                                    ? "bg-red-100 text-red-700"
                                    : "bg-blue-100 text-blue-700"
                              }`}
                            >
                              {t.status === "downloading"
                                ? "下载中..."
                                : t.status === "done"
                                  ? "已完成"
                                  : t.status === "exists"
                                    ? "已存在"
                                    : t.status === "failed"
                                      ? "失败"
                                      : "排队中"}
                            </span>
                            {t.path && (
                              <button
                                type="button"
                                onClick={() => onRevealPath(t.path!)}
                                aria-label="定位文件"
                                className="rounded p-1 text-[#52525B] hover:bg-[#F4F4F5]"
                                title="定位文件"
                              >
                                <FolderOpen className="h-3.5 w-3.5" />
                              </button>
                            )}
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                )}

                {dlTab === "history" && (
                  <div className="space-y-1.5">
                    {history.length === 0 ? (
                      <div className="py-10 text-center text-[#71717A]">暂无下载历史</div>
                    ) : (
                      history.map((h) => (
                        <div
                          key={h.id || `${h.path}-${h.createdAt}`}
                          className="flex items-center justify-between rounded-lg border border-[#E4E4E7] px-3 py-2"
                        >
                          <div className="min-w-0 pr-2">
                            <div className="flex items-center gap-2">
                              <span className="truncate font-semibold text-[#09090B]">
                                {h.name}
                                {h.artist ? ` - ${h.artist}` : ""}
                              </span>
                              <span
                                className={`shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-bold ${
                                  h.ok ? "bg-green-100 text-green-700" : "bg-red-100 text-red-700"
                                }`}
                              >
                                {h.ok ? "成功" : "失败"}
                              </span>
                            </div>
                            <div className="truncate text-[11px] text-[#71717A]">
                              {[h.ext?.toUpperCase(), h.sizeText, formatHistoryTime(h.createdAt), h.message]
                                .filter(Boolean)
                                .join(" · ")}
                            </div>
                          </div>
                          {h.path && h.ok && (
                            <button
                              type="button"
                              onClick={() => onRevealPath(h.path)}
                              aria-label="定位文件"
                              className="shrink-0 rounded p-1 text-[#52525B] hover:bg-[#F4F4F5]"
                              title="定位文件"
                            >
                              <FolderOpen className="h-3.5 w-3.5" />
                            </button>
                          )}
                        </div>
                      ))
                    )}
                  </div>
                )}

                {dlTab === "downloaded" && (
                  <div className="space-y-1.5">
                    {downloadedFiles.length === 0 ? (
                      <div className="py-10 text-center text-[#71717A]">下载目录暂无音频文件</div>
                    ) : (
                      downloadedFiles.map((f, idx) => (
                        <div
                          key={f.path}
                          className="flex items-center justify-between rounded-lg border border-[#E4E4E7] px-3 py-2"
                        >
                          <div className="min-w-0 pr-2">
                            <div className="truncate font-semibold">{f.name}</div>
                            <div className="text-[11px] text-[#71717A]">
                              {f.artist || "本地"} · {f.ext} · {f.sizetext}
                            </div>
                          </div>
                          <div className="flex shrink-0 items-center gap-1">
                            <button
                              type="button"
                              onClick={() => {
                                onPlayTrack(downloadedAsTracks[idx], downloadedAsTracks);
                                onClose();
                              }}
                              aria-label={`播放 ${f.name}`}
                              className="rounded p-1 text-[#52525B] hover:bg-[#F4F4F5]"
                              title="播放"
                            >
                              <Play className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => onRevealPath(f.path)}
                              aria-label={`定位 ${f.name}`}
                              className="rounded p-1 text-[#52525B] hover:bg-[#F4F4F5]"
                              title="定位文件"
                            >
                              <FolderOpen className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                )}
              </div>
            )}

            {/* 歌单导入 */}
            {modal === "import" && (
              <div className="flex flex-col gap-3">
                <textarea
                  rows={4}
                  value={importText}
                  onChange={(e) => setImportText(e.target.value)}
                  placeholder="粘贴网易云 / QQ 音乐 / 酷狗公开歌单链接，或直接粘贴「歌名 - 歌手」纯文本 / CSV / M3U 列表..."
                  className="w-full rounded-xl border border-[#E4E4E7] bg-[#FAFAFA] p-3 text-xs outline-none focus:border-[#E11D48]"
                />
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate text-red-600">{importError}</span>
                  <button
                    type="button"
                    disabled={importLoading || !importText.trim()}
                    onClick={async () => {
                      setImportLoading(true);
                      setImportError("");
                      try {
                        const res = await onParseImport(importText);
                        setImportResult({
                          playlistName: res.playlistName || "解析结果",
                          items: Array.isArray(res.items) ? res.items : [],
                          error: res.error,
                        });
                      } catch (err) {
                        setImportError(err instanceof Error ? err.message : String(err));
                      } finally {
                        setImportLoading(false);
                      }
                    }}
                    className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-[#E11D48] px-4 py-2 font-semibold text-white transition active:scale-[0.97] hover:bg-[#BE123C] disabled:opacity-50"
                  >
                    {importLoading && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                    解析歌单
                  </button>
                </div>
                {importResult && (
                  <div className="rounded-xl border border-[#E4E4E7] p-3">
                    <div className="mb-2 font-bold">
                      {importResult.playlistName}（共 {importResult.items.length} 首）
                      {importResult.error && (
                        <span className="ml-2 font-normal text-red-600">{importResult.error}</span>
                      )}
                    </div>
                    {importResult.items.length === 0 ? (
                      <div className="py-6 text-center text-[#71717A]">未解析出任何歌曲条目</div>
                    ) : (
                      <div className="max-h-56 divide-y divide-[#F4F4F5] overflow-y-auto">
                        {importResult.items.map((it, idx) => (
                          <div key={idx} className="flex items-center justify-between gap-2 py-1.5">
                            <span className="truncate">
                              {idx + 1}. <b>{it.name}</b>
                              {it.artist ? ` - ${it.artist}` : ""}
                            </span>
                            <button
                              type="button"
                              onClick={() => {
                                onQuickSearch(`${it.name} ${it.artist}`.trim());
                                onClose();
                              }}
                              className="shrink-0 rounded border border-[#E4E4E7] px-2 py-0.5 text-[11px] hover:bg-[#F4F4F5]"
                            >
                              搜索此曲
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* 本地音乐库 */}
            {modal === "library" && (
              <div className="flex flex-col gap-3">
                <div className="flex items-center justify-between gap-3">
                  <span className="min-w-0 truncate text-[#52525B]">
                    扫描目录：<b className="font-mono text-[#09090B]">{settings?.outdir || "默认目录"}</b>
                  </span>
                  <button
                    type="button"
                    disabled={libLoading}
                    onClick={async () => {
                      setLibLoading(true);
                      setLibError("");
                      try {
                        const res = await onScanLibrary(settings?.outdir);
                        setLibResult({
                          dir: res.dir || settings?.outdir || "",
                          total: res.total ?? (Array.isArray(res.items) ? res.items.length : 0),
                          items: Array.isArray(res.items) ? res.items : [],
                        });
                      } catch (err) {
                        setLibError(err instanceof Error ? err.message : String(err));
                      } finally {
                        setLibLoading(false);
                      }
                    }}
                    className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-[#18181B] px-3.5 py-1.5 font-semibold text-white transition active:scale-[0.97] hover:bg-[#27272A] disabled:opacity-50"
                  >
                    {libLoading && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                    开始扫描音乐库
                  </button>
                </div>
                {libError && (
                  <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-red-700">
                    扫描失败：{libError}
                  </div>
                )}
                {libResult && (
                  <div className="rounded-xl border border-[#E4E4E7]">
                    <div className="flex items-center justify-between border-b border-[#E4E4E7] bg-[#F4F4F5] px-3 py-2 font-semibold">
                      <span>共扫描 {libResult.total} 个音频文件</span>
                      {libResult.dir && (
                        <span className="truncate pl-2 font-mono text-[10px] font-normal text-[#71717A]">
                          {libResult.dir}
                        </span>
                      )}
                    </div>
                    <div className="max-h-72 divide-y divide-[#F4F4F5] overflow-y-auto">
                      {libResult.items.length === 0 ? (
                        <div className="py-8 text-center text-[#71717A]">该目录下未发现音频文件</div>
                      ) : (
                        libResult.items.map((it) => (
                          <div key={it.path} className="flex items-center justify-between gap-2 px-3 py-2">
                            <div className="min-w-0">
                              <div className="truncate font-semibold">
                                {it.name} - {it.artist || "未知"}
                              </div>
                              <div className="text-[11px] text-[#71717A]">
                                {it.quality} · {it.ext} · {it.sizetext}
                              </div>
                            </div>
                            <div className="flex shrink-0 items-center gap-1.5">
                              <span
                                className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                                  it.keep ? "bg-green-100 text-green-700" : "bg-amber-100 text-amber-700"
                                }`}
                              >
                                {it.keep ? "保留" : "重复项"}
                              </span>
                              <button
                                type="button"
                                onClick={() => onRevealPath(it.path)}
                                aria-label={`定位 ${it.name}`}
                                className="rounded p-1 text-[#52525B] hover:bg-[#F4F4F5]"
                                title="定位文件"
                              >
                                <FolderOpen className="h-3.5 w-3.5" />
                              </button>
                            </div>
                          </div>
                        ))
                      )}
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* 设置 */}
            {modal === "settings" && settings && (
              <div className="space-y-4">
                <div className="flex items-center justify-between gap-3 rounded-xl border border-[#E4E4E7] bg-[#FAFAFA] p-3">
                  <div className="min-w-0">
                    <div className="font-semibold text-[#09090B]">下载目录（输出目录）</div>
                    <div
                      className="mt-0.5 truncate font-mono text-[11px] text-[#71717A]"
                      title={settings.outdir}
                    >
                      {settings.outdir || "尚未获取（等待 Sidecar 就绪）"}
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => void onPickDirectory("outdir")}
                      className="rounded-lg border border-[#E4E4E7] bg-white px-3 py-1.5 font-semibold text-[#09090B] hover:bg-[#F4F4F5]"
                    >
                      选择目录
                    </button>
                    <button
                      type="button"
                      disabled={!settings.outdir}
                      onClick={() => onOpenDirectory(settings.outdir)}
                      className="inline-flex items-center gap-1 rounded-lg bg-[#18181B] px-3 py-1.5 font-semibold text-white hover:bg-[#27272A] disabled:opacity-45"
                    >
                      <FolderOpen className="h-3.5 w-3.5" />
                      打开目录
                    </button>
                  </div>
                </div>
                <div className="flex items-center justify-between gap-3 rounded-xl border border-[#E4E4E7] bg-[#FAFAFA] p-3">
                  <div className="min-w-0">
                    <div className="font-semibold text-[#09090B]">缓存目录（试听已缓存）</div>
                    <div
                      className="mt-0.5 truncate font-mono text-[11px] text-[#71717A]"
                      title={settings.cachedir}
                    >
                      {settings.cachedir || "尚未获取（等待 Sidecar 就绪）"}
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => void onPickDirectory("cachedir")}
                      className="rounded-lg border border-[#E4E4E7] bg-white px-3 py-1.5 font-semibold text-[#09090B] hover:bg-[#F4F4F5]"
                    >
                      选择目录
                    </button>
                    <button
                      type="button"
                      disabled={!settings.cachedir}
                      onClick={() => onOpenDirectory(settings.cachedir)}
                      className="inline-flex items-center gap-1 rounded-lg bg-[#18181B] px-3 py-1.5 font-semibold text-white hover:bg-[#27272A] disabled:opacity-45"
                    >
                      <FolderOpen className="h-3.5 w-3.5" />
                      打开目录
                    </button>
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-4">
                  <label className="flex flex-col gap-1">
                    <span className="font-semibold">文件名顺序</span>
                    <select
                      value={settings.nameorder}
                      onChange={(e) => void onSaveSettings({ nameorder: e.target.value })}
                      className="rounded-lg border border-[#E4E4E7] bg-white px-2.5 py-1.5"
                    >
                      <option value="name_artist">歌名 - 歌手</option>
                      <option value="artist_name">歌手 - 歌名</option>
                    </select>
                  </label>
                  <label className="flex flex-col gap-1">
                    <span className="font-semibold">歌词下载模式</span>
                    <select
                      value={settings.lyricmode}
                      onChange={(e) => void onSaveSettings({ lyricmode: e.target.value })}
                      className="rounded-lg border border-[#E4E4E7] bg-white px-2.5 py-1.5"
                    >
                      <option value="both">双语歌词</option>
                      <option value="orig">仅原文</option>
                      <option value="trans">仅译文</option>
                    </select>
                  </label>
                </div>
                <label className="flex cursor-pointer items-center gap-2 select-none">
                  <input
                    type="checkbox"
                    checked={settings.cover}
                    onChange={(e) => void onSaveSettings({ cover: e.target.checked })}
                    className="accent-[#E11D48]"
                  />
                  <span>下载音频时同时保存同名封面 (.jpg)</span>
                </label>
              </div>
            )}

            {/* 加入自建歌单 */}
            {isAddModal && (
              <div className="space-y-3">
                <div className="space-y-1.5">
                  {playlists.length === 0 ? (
                    <div className="rounded-xl border border-dashed border-[#E4E4E7] py-6 text-center text-[#71717A]">
                      还没有自建歌单，可在下方直接新建并加入
                    </div>
                  ) : (
                    playlists.map((pl) => (
                      <button
                        key={pl.id}
                        type="button"
                        disabled={playlistSubmitting}
                        onClick={async () => {
                          if (playlistSubmitting) return;
                          setPlaylistSubmitting(true);
                          try {
                            await onAddTrackToPlaylist(pl.id, modal.track);
                            onClose();
                          } finally {
                            setPlaylistSubmitting(false);
                          }
                        }}
                        className="flex w-full items-center justify-between rounded-xl border border-[#E4E4E7] px-3.5 py-2.5 text-left transition hover:border-[#E11D48]/50 hover:bg-[#FAFAFA] disabled:opacity-50"
                      >
                        <span className="font-semibold text-[#09090B]">{pl.name}</span>
                        <span className="text-[#71717A] tabular-nums">{pl.trackCount} 首</span>
                      </button>
                    ))
                  )}
                </div>
                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    const trimmed = newPlName.trim();
                    if (!trimmed || playlistSubmitting) return;
                    setPlaylistSubmitting(true);
                    try {
                      await onCreatePlaylistAndAdd(trimmed, modal.track);
                      setNewPlName("");
                      onClose();
                    } finally {
                      setPlaylistSubmitting(false);
                    }
                  }}
                  className="flex gap-2 border-t border-[#E4E4E7] pt-3"
                >
                  <input
                    value={newPlName}
                    onChange={(e) => setNewPlName(e.target.value)}
                    placeholder="新建歌单并加入此曲..."
                    className="flex-1 rounded-lg border border-[#E4E4E7] px-3 py-1.5 outline-none focus:border-[#E11D48]"
                  />
                  <button
                    type="submit"
                    disabled={playlistSubmitting || !newPlName.trim()}
                    className="inline-flex items-center gap-1 rounded-lg bg-[#E11D48] px-3.5 py-1.5 font-semibold text-white transition active:scale-[0.97] hover:bg-[#BE123C] disabled:opacity-50"
                  >
                    {playlistSubmitting ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Plus className="h-3.5 w-3.5" />
                    )}
                    新建并加入
                  </button>
                </form>
              </div>
            )}

            {/* 关于 */}
            {modal === "about" && (
              <div className="space-y-3 text-[#3F3F46]">
                <p className="text-sm font-bold text-[#09090B]">
                  LenoMusic Desktop (MyGo × Leno Headless Sidecar)
                </p>
                <p>
                  核心音源与搜索能力由 LenoLang 无头 HTTP Sidecar 驱动，本地下载、历史、媒体代理与曲库存储由纯 Go + SQLite 承载。
                </p>
                <div className="space-y-1 rounded-xl border border-[#E4E4E7] bg-[#FAFAFA] p-3 font-mono text-[11px]">
                  <div>
                    Lanes: fast={runtime?.fastAlive ? "online" : "offline"} · search=
                    {runtime?.searchAlive ? "online" : "idle/offline"}
                  </div>
                  <div>
                    Plugin: {runtime?.pluginStatus || "—"} ({runtime?.sourcesCount ?? 0} 音源)
                  </div>
                  <div>Platform: {platformLabel}</div>
                  {runtime?.lastError && <div className="text-red-600">LastError: {runtime.lastError}</div>}
                </div>
                <div className="flex justify-end">
                  <button
                    type="button"
                    disabled={restartingSidecar}
                    onClick={() => void onRestartSidecar()}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-[#E4E4E7] bg-white px-3 py-1.5 font-semibold text-[#09090B] hover:bg-[#F4F4F5] disabled:opacity-50"
                  >
                    <RefreshCw className={`h-3.5 w-3.5 ${restartingSidecar ? "animate-spin" : ""}`} />
                    重启 Sidecar
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    );
  }
);

Modals.displayName = "Modals";
