import React, { useState } from "react";
import { FolderOpen, Loader2, Play, Plus, Trash2, X } from "lucide-react";
import type { Playlist, RuntimeStatus } from "../mygo";
import type {
  DownloadTask,
  HistoryItem,
  LocalAudioFile,
  SearchTrack,
  SidecarSettings,
} from "../types/music";
import { localFileToSearchTrack } from "../types/music";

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
  tasks: DownloadTask[];
  history: HistoryItem[];
  downloadedFiles: LocalAudioFile[];
  settings: SidecarSettings | null;
  playlists: Playlist[];
  onSaveSettings: (patch: Partial<SidecarSettings>) => Promise<void>;
  onPickDirectory: (target: "outdir" | "cachedir") => Promise<void>;
  onOpenDirectory: (dir: string) => void;
  onClearHistory: () => Promise<void>;
  onRevealPath: (path: string) => void;
  onPlayTrack: (track: SearchTrack) => void;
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

export const Modals: React.FC<ModalsProps> = ({
  modal,
  onClose,
  runtime,
  tasks,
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
  const [importText, setImportText] = useState("");
  const [importLoading, setImportLoading] = useState(false);
  const [importResult, setImportResult] = useState<{
    playlistName: string;
    items: Array<{ name: string; artist: string; album: string; duration: string }>;
    error?: string;
  } | null>(null);
  const [libLoading, setLibLoading] = useState(false);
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

  if (!modal) return null;

  const isAddModal = typeof modal === "object" && modal.kind === "addToPlaylist";

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 p-4 backdrop-blur-[2px]"
      onClick={onClose}
    >
      <div
        className="flex max-h-[82vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-[#E4E4E7] bg-white shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-[#E4E4E7] px-5 py-3.5">
          <h3 className="text-sm font-bold text-[#09090B]">
            {modal === "downloads" && "下载管理（任务 / 历史 / 已下载）"}
            {modal === "import" && "歌单导入（公开链接 / CSV / M3U / TXT）"}
            {modal === "library" && "本地音乐库扫描与质量检查"}
            {modal === "settings" && "应用与下载设置"}
            {modal === "about" && "关于 LenoMusic × MyGo"}
            {isAddModal && `添加到自建歌单：${modal.track.name}`}
          </h3>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1 text-[#71717A] hover:bg-[#F4F4F5] hover:text-[#09090B]"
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
                      onClick={() => setDlTab(t)}
                      className={`rounded-lg px-3 py-1.5 font-semibold ${
                        dlTab === t
                          ? "bg-[#E11D48] text-white"
                          : "bg-[#F4F4F5] text-[#52525B] hover:text-[#09090B]"
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                {dlTab === "history" && history.length > 0 && (
                  <button
                    type="button"
                    onClick={() => void onClearHistory()}
                    className="inline-flex items-center gap-1 rounded-lg border border-[#E4E4E7] px-2.5 py-1 text-[#52525B] hover:bg-red-50 hover:text-red-600"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    清空历史
                  </button>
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
                        <div className="min-w-0">
                          <div className="truncate font-semibold text-[#09090B]">
                            {t.track.name} - {t.track.artist}
                          </div>
                          <div className="text-[11px] text-[#71717A]">
                            {t.mode === "cache" ? "试听缓存" : "正式下载"} · {t.sizetext || t.track.sizetext || "—"}
                            {t.error ? ` · ${t.error}` : ""}
                          </div>
                        </div>
                        <div className="flex items-center gap-2">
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
                    history.slice(0, 100).map((h, i) => (
                      <div
                        key={`${h.path}-${i}`}
                        className="flex items-center justify-between rounded-lg border border-[#E4E4E7] px-3 py-2"
                      >
                        <div className="min-w-0">
                          <div className="truncate font-semibold">{h.label || `${h.name} - ${h.artist}`}</div>
                          <div className="text-[11px] text-[#71717A]">
                            {h.ext} · {h.size} · {h.time}
                          </div>
                        </div>
                        {h.path && (
                          <button
                            type="button"
                            onClick={() => onRevealPath(h.path)}
                            className="rounded p-1 text-[#52525B] hover:bg-[#F4F4F5]"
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
                    downloadedFiles.map((f) => (
                      <div
                        key={f.path}
                        className="flex items-center justify-between rounded-lg border border-[#E4E4E7] px-3 py-2"
                      >
                        <div className="min-w-0">
                          <div className="truncate font-semibold">{f.name}</div>
                          <div className="text-[11px] text-[#71717A]">
                            {f.artist || "本地"} · {f.ext} · {f.sizetext}
                          </div>
                        </div>
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => {
                              onPlayTrack(localFileToSearchTrack(f, "已下载"));
                              onClose();
                            }}
                            className="rounded p-1 text-[#52525B] hover:bg-[#F4F4F5]"
                            title="播放"
                          >
                            <Play className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => onRevealPath(f.path)}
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
              <div className="flex justify-end">
                <button
                  type="button"
                  disabled={importLoading || !importText.trim()}
                  onClick={async () => {
                    setImportLoading(true);
                    try {
                      const res = await onParseImport(importText);
                      setImportResult({
                        playlistName: res.playlistName,
                        items: res.items,
                        error: res.error,
                      });
                    } finally {
                      setImportLoading(false);
                    }
                  }}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[#E11D48] px-4 py-2 font-semibold text-white hover:bg-[#BE123C] disabled:opacity-50"
                >
                  {importLoading && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  解析歌单
                </button>
              </div>
              {importResult && (
                <div className="rounded-xl border border-[#E4E4E7] p-3">
                  <div className="mb-2 font-bold">
                    {importResult.playlistName}（共 {importResult.items.length} 首）
                    {importResult.error && <span className="ml-2 text-red-600">{importResult.error}</span>}
                  </div>
                  <div className="max-h-56 divide-y divide-[#F4F4F5] overflow-y-auto">
                    {importResult.items.map((it, idx) => (
                      <div key={idx} className="flex items-center justify-between py-1.5">
                        <span className="truncate">
                          {idx + 1}. <b>{it.name}</b> - {it.artist}
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            onQuickSearch(`${it.name} ${it.artist}`.trim());
                            onClose();
                          }}
                          className="rounded border border-[#E4E4E7] px-2 py-0.5 text-[11px] hover:bg-[#F4F4F5]"
                        >
                          搜索此曲
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* 本地音乐库 */}
          {modal === "library" && (
            <div className="flex flex-col gap-3">
              <div className="flex items-center justify-between">
                <span className="text-[#52525B]">
                  扫描目录：<b className="font-mono text-[#09090B]">{settings?.outdir || "默认目录"}</b>
                </span>
                <button
                  type="button"
                  disabled={libLoading}
                  onClick={async () => {
                    setLibLoading(true);
                    try {
                      setLibResult(await onScanLibrary(settings?.outdir));
                    } finally {
                      setLibLoading(false);
                    }
                  }}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[#18181B] px-3.5 py-1.5 font-semibold text-white hover:bg-[#27272A]"
                >
                  {libLoading && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  开始扫描音乐库
                </button>
              </div>
              {libResult && (
                <div className="rounded-xl border border-[#E4E4E7]">
                  <div className="border-b border-[#E4E4E7] bg-[#F4F4F5] px-3 py-2 font-semibold">
                    共扫描 {libResult.total} 个音频文件
                  </div>
                  <div className="max-h-72 divide-y divide-[#F4F4F5] overflow-y-auto">
                    {libResult.items.map((it) => (
                      <div key={it.path} className="flex items-center justify-between px-3 py-2">
                        <div className="min-w-0">
                          <div className="truncate font-semibold">
                            {it.name} - {it.artist || "未知"}
                          </div>
                          <div className="text-[11px] text-[#71717A]">
                            {it.quality} · {it.ext} · {it.sizetext}
                          </div>
                        </div>
                        <span
                          className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                            it.keep ? "bg-green-100 text-green-700" : "bg-amber-100 text-amber-700"
                          }`}
                        >
                          {it.keep ? "保留" : "重复项"}
                        </span>
                      </div>
                    ))}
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
                  <div className="mt-0.5 truncate font-mono text-[11px] text-[#71717A]" title={settings.outdir}>
                    {settings.outdir}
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
                    onClick={() => onOpenDirectory(settings.outdir)}
                    className="inline-flex items-center gap-1 rounded-lg bg-[#18181B] px-3 py-1.5 font-semibold text-white hover:bg-[#27272A]"
                  >
                    <FolderOpen className="h-3.5 w-3.5" />
                    打开目录
                  </button>
                </div>
              </div>
              <div className="flex items-center justify-between gap-3 rounded-xl border border-[#E4E4E7] bg-[#FAFAFA] p-3">
                <div className="min-w-0">
                  <div className="font-semibold text-[#09090B]">缓存目录（试听已缓存）</div>
                  <div className="mt-0.5 truncate font-mono text-[11px] text-[#71717A]" title={settings.cachedir}>
                    {settings.cachedir}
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
                    onClick={() => onOpenDirectory(settings.cachedir)}
                    className="inline-flex items-center gap-1 rounded-lg bg-[#18181B] px-3 py-1.5 font-semibold text-white hover:bg-[#27272A]"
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
              <label className="flex items-center gap-2">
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
                {playlists.map((pl) => (
                  <button
                    key={pl.id}
                    type="button"
                    onClick={async () => {
                      await onAddTrackToPlaylist(pl.id, modal.track);
                      onClose();
                    }}
                    className="flex w-full items-center justify-between rounded-xl border border-[#E4E4E7] px-3.5 py-2.5 text-left hover:border-[#E11D48]/50 hover:bg-[#FAFAFA]"
                  >
                    <span className="font-semibold text-[#09090B]">{pl.name}</span>
                    <span className="text-[#71717A]">{pl.trackCount} 首</span>
                  </button>
                ))}
              </div>
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  if (!newPlName.trim()) return;
                  await onCreatePlaylistAndAdd(newPlName.trim(), modal.track);
                  setNewPlName("");
                  onClose();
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
                  className="inline-flex items-center gap-1 rounded-lg bg-[#E11D48] px-3.5 py-1.5 font-semibold text-white hover:bg-[#BE123C]"
                >
                  <Plus className="h-3.5 w-3.5" />
                  新建并加入
                </button>
              </form>
            </div>
          )}

          {/* 关于 */}
          {modal === "about" && (
            <div className="space-y-2.5 text-[#3F3F46]">
              <p className="text-sm font-bold text-[#09090B]">LenoMusic Desktop (MyGo × Leno Headless Sidecar)</p>
              <p>核心音源与分片下载引擎由 LenoLang 无头 HTTP Sidecar 驱动，桌面端由纯 Go 零 CGO 的 MyGo 承载。</p>
              <div className="rounded-xl border border-[#E4E4E7] bg-[#FAFAFA] p-3 font-mono text-[11px] space-y-1">
                <div>Sidecar: {runtime?.sidecarUrl || "未连接"}</div>
                <div>Plugin: {runtime?.pluginStatus || "—"} ({runtime?.sourcesCount ?? 0} 音源)</div>
                <div>Platform: {runtime?.os}/{runtime?.arch} · v{runtime?.version}</div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
