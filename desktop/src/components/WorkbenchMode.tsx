import React, { useEffect, useMemo, useRef, useState } from "react";
import { Loader2, Music } from "lucide-react";
import {
  FALLBACK_SOURCES,
  type SearchTrack,
  type SourceInfo,
  formatBytes,
  makeTrackKey,
} from "../types/music";

interface WorkbenchModeProps {
  keyword: string;
  onKeywordChange: (v: string) => void;
  searching: boolean;
  searchingKeyword?: string;
  searchSeq: number;
  searchProgress: { completed: number; total: number };
  probing: boolean;
  searchResults: SearchTrack[];
  sources: SourceInfo[];
  selectedSources: string[];
  onToggleSource: (id: string) => void;
  limit: number;
  onLimitChange: (n: number) => void;
  wantLyric: boolean;
  onWantLyricChange: (v: boolean) => void;
  onSearch: () => void;
  onCancelSearch: () => void;
  onRetryHidden: (hiddenRows: SearchTrack[]) => void;
  onDownloadBatch: (tracks: SearchTrack[], lyricOnly?: boolean) => void;
  onPlayTrack: (track: SearchTrack, queue?: SearchTrack[]) => void;
  onToggleFavorite: (track: SearchTrack) => void;
  onOpenAddToPlaylist: (track: SearchTrack) => void;
  favoriteKeys: Set<string>;
  currentTrackKey: string;
  statusMessage: string;
}

export const WorkbenchMode: React.FC<WorkbenchModeProps> = React.memo(
  ({
    keyword,
    onKeywordChange,
    searching,
    searchingKeyword,
    searchSeq,
    searchProgress,
    probing,
    searchResults,
    sources,
    selectedSources,
    onToggleSource,
    limit,
    onLimitChange,
    wantLyric,
    onWantLyricChange,
    onSearch,
    onCancelSearch,
    onRetryHidden,
    onDownloadBatch,
    onPlayTrack,
    onToggleFavorite,
    onOpenAddToPlaylist,
    favoriteKeys,
    currentTrackKey,
    statusMessage,
  }) => {
    const [formatFilter, setFormatFilter] = useState<string>("");
    const [showNoUrl, setShowNoUrl] = useState<boolean>(true);
    const [tableFilter, setTableFilter] = useState<string>("");
    const [checkedKeys, setCheckedKeys] = useState<Set<string>>(new Set());
    const [selectedKey, setSelectedKey] = useState<string>("");
    const [limitDraft, setLimitDraft] = useState<string>(String(limit));
    const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number; track: SearchTrack } | null>(null);
    const isComposingRef = useRef(false);
    const menuRef = useRef<HTMLDivElement | null>(null);

    useEffect(() => {
      setLimitDraft(String(limit));
    }, [limit]);

    // 任意来源触发新搜索（含歌单导入“搜索此曲”）时清空勾选与选中态
    useEffect(() => {
      setCheckedKeys(new Set());
      setSelectedKey("");
    }, [searchSeq]);

    // 全局关闭右键菜单（点击任意位置、按 Esc、滚动或调整窗口）
    useEffect(() => {
      if (!ctxMenu) return;
      const onMouseDown = (e: MouseEvent) => {
        if (menuRef.current && menuRef.current.contains(e.target as Node)) return;
        setCtxMenu(null);
      };
      const onKeyDown = (e: KeyboardEvent) => {
        if (e.key === "Escape") setCtxMenu(null);
      };
      const onClose = () => setCtxMenu(null);
      window.addEventListener("mousedown", onMouseDown);
      window.addEventListener("keydown", onKeyDown);
      window.addEventListener("scroll", onClose, true);
      window.addEventListener("resize", onClose);
      return () => {
        window.removeEventListener("mousedown", onMouseDown);
        window.removeEventListener("keydown", onKeyDown);
        window.removeEventListener("scroll", onClose, true);
        window.removeEventListener("resize", onClose);
      };
    }, [ctxMenu]);

    const sourceList = useMemo(() => {
      const base = sources.length > 0 ? sources : FALLBACK_SOURCES;
      return base.filter((s) => s.id !== "migu");
    }, [sources]);

    const hiddenRows = useMemo(
      () => searchResults.filter((r) => !r.downloadable),
      [searchResults]
    );

    const visibleRows = useMemo(() => {
      const q = tableFilter.trim().toLowerCase();
      return searchResults.filter((r) => {
        if (!showNoUrl && !r.downloadable) return false;
        if (formatFilter && (r.ext || "").toLowerCase() !== formatFilter) return false;
        if (q) {
          const hay = `${r.name || ""} ${r.artist || ""} ${r.album || ""}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      });
    }, [searchResults, showNoUrl, formatFilter, tableFilter]);

    const downloadableVisibleRows = useMemo(
      () => visibleRows.filter((r) => r.downloadable),
      [visibleRows]
    );

    const checkedTracks = useMemo(
      () => visibleRows.filter((r) => checkedKeys.has(makeTrackKey(r))),
      [visibleRows, checkedKeys]
    );

    const checkedBytes = useMemo(
      () => checkedTracks.reduce((sum, r) => sum + (r.bytes || 0), 0),
      [checkedTracks]
    );

    const toggleRowCheck = (key: string) => {
      setCheckedKeys((prev) => {
        const next = new Set(prev);
        if (next.has(key)) next.delete(key);
        else next.add(key);
        return next;
      });
    };

    // 全选仅勾选可用直链曲目，避免批量下载无直链死曲
    const selectAll = () => {
      setCheckedKeys(new Set(downloadableVisibleRows.map((r) => makeTrackKey(r))));
    };

    const selectNone = () => {
      setCheckedKeys(new Set());
    };

    const commitLimitDraft = () => {
      const parsed = parseInt(limitDraft, 10);
      const clamped = Number.isFinite(parsed) ? Math.max(5, Math.min(50, parsed)) : limit;
      setLimitDraft(String(clamped));
      if (clamped !== limit) {
        onLimitChange(clamped);
      }
    };

    const selectedTrack = visibleRows.find((r) => makeTrackKey(r) === selectedKey);
    const allDownloadableChecked =
      downloadableVisibleRows.length > 0 &&
      downloadableVisibleRows.every((r) => checkedKeys.has(makeTrackKey(r)));

    const progressPct = searching
      ? searchProgress.total > 0
        ? Math.max(12, Math.min(96, Math.round((searchProgress.completed / searchProgress.total) * 100)))
        : 35
      : probing
        ? 65
        : searchResults.length > 0
          ? 100
          : 0;

    return (
      <div className="relative flex h-full min-h-0 flex-col gap-2 bg-[#FAFAFA] px-3.5 py-2.5 text-[#09090B]">
        {/* 行 1：搜索输入 + 搜索 + 格式 + 显示未找到直链 + 重试隐藏 + 每源条数 */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (isComposingRef.current) return;
            commitLimitDraft();
            setCheckedKeys(new Set());
            onSearch();
          }}
          className="flex flex-wrap items-center gap-2"
        >
          <div className="flex min-w-[220px] flex-1 items-center gap-2 rounded-lg border border-[#E4E4E7] bg-white px-2.5 py-1.5 shadow-2xs focus-within:border-[#E11D48]">
            <Music className="h-4 w-4 shrink-0 text-[#16A34A]" />
            <input
              value={keyword}
              onChange={(e) => onKeywordChange(e.target.value)}
              onCompositionStart={() => {
                isComposingRef.current = true;
              }}
              onCompositionEnd={() => {
                isComposingRef.current = false;
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" && (isComposingRef.current || e.nativeEvent.isComposing || e.keyCode === 229)) {
                  e.preventDefault();
                }
              }}
              placeholder="输入歌名 / 歌手..."
              className="w-full bg-transparent text-[13px] text-[#09090B] outline-none"
            />
          </div>

          {searching && (!keyword.trim() || keyword.trim() === (searchingKeyword || "")) ? (
            <button
              key="wb-stop-btn"
              type="button"
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
                onCancelSearch();
              }}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#E11D48] px-4 py-1.5 text-[13px] font-semibold text-white transition active:scale-[0.97] hover:bg-[#BE123C]"
            >
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              停止
            </button>
          ) : (
            <button
              key="wb-search-btn"
              type="submit"
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#2563EB] px-4 py-1.5 text-[13px] font-semibold text-white transition active:scale-[0.97] hover:bg-[#1D4ED8]"
            >
              搜索
            </button>
          )}

          <div className="flex items-center gap-1.5 text-xs text-[#52525B]">
            <span>格式</span>
            <select
              aria-label="按音频格式筛选"
              value={formatFilter}
              onChange={(e) => setFormatFilter(e.target.value)}
              className="rounded-lg border border-[#E4E4E7] bg-white px-2.5 py-1.5 text-xs text-[#09090B] outline-none"
            >
              <option value="">全部格式</option>
              <option value="flac">flac</option>
              <option value="mp3">mp3</option>
              <option value="m4a">m4a</option>
              <option value="ogg">ogg</option>
              <option value="wav">wav</option>
              <option value="aac">aac</option>
            </select>
          </div>

          <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-[#09090B] select-none">
            <input
              type="checkbox"
              checked={showNoUrl}
              onChange={(e) => setShowNoUrl(e.target.checked)}
              className="h-3.5 w-3.5 rounded accent-[#2563EB]"
            />
            <span>显示未找到直链{hiddenRows.length > 0 ? ` (${hiddenRows.length})` : ""}</span>
          </label>

          <button
            type="button"
            disabled={searching || probing || hiddenRows.length === 0}
            onClick={() => onRetryHidden(hiddenRows)}
            className="inline-flex items-center gap-1 rounded-lg bg-[#18181B] px-3 py-1.5 text-xs font-semibold text-white transition active:scale-[0.97] hover:bg-[#27272A] disabled:opacity-45"
          >
            {probing && <Loader2 className="h-3 w-3 animate-spin" />}
            重试隐藏
          </button>

          <div className="flex items-center gap-1.5 text-xs text-[#52525B]">
            <span>每源条数</span>
            <input
              type="text"
              inputMode="numeric"
              aria-label="每源搜索条数"
              value={limitDraft}
              onChange={(e) => {
                const digits = e.target.value.replace(/[^\d]/g, "").slice(0, 2);
                setLimitDraft(digits);
              }}
              onBlur={commitLimitDraft}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  commitLimitDraft();
                }
              }}
              className="w-14 rounded-lg border border-[#E4E4E7] bg-white px-2 py-1 text-center font-mono text-xs text-[#09090B] outline-none focus:border-[#2563EB]"
            />
          </div>
        </form>

        {/* 行 2：音源勾选 */}
        <div className="flex flex-wrap items-center gap-3 text-xs">
          <span className="font-medium text-[#52525B]">音源:</span>
          {sourceList.map((s) => {
            const on = selectedSources.includes(s.id);
            return (
              <label
                key={s.id}
                className={`inline-flex items-center gap-1.5 select-none ${
                  s.avail ? "cursor-pointer text-[#09090B]" : "cursor-not-allowed text-[#A1A1AA]"
                }`}
                title={s.note || s.name}
              >
                <input
                  type="checkbox"
                  checked={on && s.avail}
                  disabled={!s.avail}
                  onChange={() => onToggleSource(s.id)}
                  className="h-3.5 w-3.5 rounded accent-[#2563EB] disabled:opacity-45"
                />
                <span>{s.name}</span>
              </label>
            );
          })}
        </div>

        {/* 行 3：下载勾选 + 下载选中行 + 同时下载歌词 + 全选 + 全不选 + 已选统计 */}
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={checkedTracks.length === 0}
            onClick={() => onDownloadBatch(checkedTracks, false)}
            className="rounded-lg bg-[#16A34A] px-4 py-1.5 text-xs font-semibold text-white transition active:scale-[0.97] hover:bg-[#15803D] disabled:opacity-45"
          >
            下载勾选
          </button>
          <button
            type="button"
            disabled={!selectedTrack || !selectedTrack.downloadable}
            onClick={() => selectedTrack && onDownloadBatch([selectedTrack], false)}
            className="rounded-lg bg-[#1E3A8A] px-4 py-1.5 text-xs font-semibold text-white transition active:scale-[0.97] hover:bg-[#172554] disabled:opacity-45"
          >
            下载选中行
          </button>
          <label className="inline-flex cursor-pointer items-center gap-1.5 px-1 text-xs text-[#09090B] select-none">
            <input
              type="checkbox"
              checked={wantLyric}
              onChange={(e) => onWantLyricChange(e.target.checked)}
              className="h-3.5 w-3.5 rounded accent-[#2563EB]"
            />
            <span>同时下载歌词</span>
          </label>
          <button
            type="button"
            disabled={downloadableVisibleRows.length === 0}
            onClick={selectAll}
            className="rounded-lg bg-[#2563EB] px-3 py-1.5 text-xs font-semibold text-white transition active:scale-[0.97] hover:bg-[#1D4ED8] disabled:opacity-45"
          >
            全选可用
          </button>
          <button
            type="button"
            disabled={checkedTracks.length === 0}
            onClick={selectNone}
            className="rounded-lg bg-[#2563EB] px-3 py-1.5 text-xs font-semibold text-white transition active:scale-[0.97] hover:bg-[#1D4ED8] disabled:opacity-45"
          >
            全不选
          </button>
          <span className="ml-1 text-xs text-[#52525B] tabular-nums">
            已选 <b className="text-[#09090B]">{checkedTracks.length}</b> / {downloadableVisibleRows.length} 可用（共{" "}
            {visibleRows.length} 首）· 合计约 <b className="text-[#09090B]">{formatBytes(checkedBytes)}</b>
          </span>
        </div>

        {/* 行 4：结果即时筛选 + 清除筛选 */}
        <div className="flex items-center gap-2">
          <span className="text-xs font-medium text-[#52525B]">筛选</span>
          <input
            value={tableFilter}
            onChange={(e) => setTableFilter(e.target.value)}
            placeholder="输入歌名 / 歌手 / 专辑..."
            className="flex-1 rounded-lg border border-[#E4E4E7] bg-white px-3 py-1.5 text-xs text-[#09090B] outline-none focus:border-[#E11D48]"
          />
          <button
            type="button"
            onClick={() => setTableFilter("")}
            className="rounded-lg bg-[#18181B] px-3.5 py-1.5 text-xs font-semibold text-white transition active:scale-[0.97] hover:bg-[#27272A]"
          >
            清除筛选
          </button>
        </div>

        {/* 全宽官方 8 列表格 */}
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-lg border border-[#E4E4E7] bg-white">
          <div className="grid grid-cols-[34px_minmax(0,1.7fr)_minmax(0,0.9fr)_minmax(0,1.1fr)_64px_64px_86px_76px] items-center gap-2 border-b border-[#E4E4E7] bg-[#F4F4F5] px-3 py-2 text-xs font-semibold text-[#52525B]">
            <input
              type="checkbox"
              aria-label="全选可用直链曲目"
              checked={allDownloadableChecked}
              onChange={(e) => (e.target.checked ? selectAll() : selectNone())}
              className="h-3.5 w-3.5 rounded accent-[#2563EB]"
            />
            <span>歌名</span>
            <span>歌手</span>
            <span>专辑</span>
            <span>时长</span>
            <span>格式</span>
            <span>大小</span>
            <span>来源</span>
          </div>

          <div className="min-h-0 flex-1 divide-y divide-[#F4F4F5] overflow-y-auto">
            {visibleRows.length === 0 ? (
              <div className="flex h-full items-center justify-center text-xs text-[#71717A]">
                {searching ? "正在逐源搜索并探测可用直链..." : "暂无搜索结果，请在上方输入关键词点击「搜索」"}
              </div>
            ) : (
              visibleRows.map((row, idx) => {
                const key = makeTrackKey(row);
                const checked = checkedKeys.has(key);
                const selected = selectedKey === key;
                const playing = currentTrackKey === key;
                const unavailable = !row.downloadable;
                return (
                  <div
                    key={`${key}-${idx}`}
                    onClick={() => setSelectedKey(key)}
                    onDoubleClick={() => onPlayTrack(row, downloadableVisibleRows.length > 0 ? downloadableVisibleRows : visibleRows)}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      setSelectedKey(key);
                      setCtxMenu({ x: e.clientX, y: e.clientY, track: row });
                    }}
                    className={`grid cursor-pointer grid-cols-[34px_minmax(0,1.7fr)_minmax(0,0.9fr)_minmax(0,1.1fr)_64px_64px_86px_76px] items-center gap-2 px-3 py-1.5 text-[12.5px] transition-colors ${
                      playing
                        ? "bg-[#E11D48]/[0.08]"
                        : selected
                          ? "bg-[#2563EB]/[0.08]"
                          : idx % 2 === 1
                            ? "bg-[#FAFAFA] hover:bg-[#F4F4F5]"
                            : "bg-white hover:bg-[#F4F4F5]"
                    } ${unavailable ? "opacity-60" : ""}`}
                  >
                    <input
                      type="checkbox"
                      aria-label={`勾选 ${row.name}`}
                      checked={checked}
                      disabled={unavailable}
                      onClick={(e) => e.stopPropagation()}
                      onChange={() => toggleRowCheck(key)}
                      className="h-3.5 w-3.5 rounded accent-[#2563EB] disabled:opacity-35"
                    />
                    <div className="flex min-w-0 items-center gap-1.5">
                      <Music
                        className={`h-3.5 w-3.5 shrink-0 ${
                          playing ? "text-[#E11D48]" : unavailable ? "text-[#A1A1AA]" : "text-[#16A34A]"
                        }`}
                      />
                      <span
                        className={`truncate ${
                          playing ? "font-semibold text-[#E11D48]" : "text-[#09090B]"
                        }`}
                      >
                        {row.name}
                      </span>
                      {row.trialClip && (
                        <span className="shrink-0 rounded bg-amber-100 px-1 py-0.5 text-[10px] font-semibold text-amber-800">
                          试听
                        </span>
                      )}
                      {unavailable && !row.trialClip && (
                        <span className="shrink-0 rounded bg-[#F4F4F5] px-1 py-0.5 text-[10px] font-medium text-[#71717A]">
                          无直链
                        </span>
                      )}
                    </div>
                    <span className="truncate text-[#3F3F46]">{row.artist}</span>
                    <span className="truncate text-[#52525B]">{row.album || "—"}</span>
                    <span className="font-mono text-xs text-[#52525B] tabular-nums">
                      {row.durationText || "0:00"}
                    </span>
                    <span className="font-mono text-xs text-[#09090B]">{row.ext || "—"}</span>
                    <span className="font-mono text-xs text-[#52525B] tabular-nums">
                      {row.sizetext || "—"}
                    </span>
                    <span className="truncate text-xs text-[#52525B]">{row.srcName || row.src}</span>
                  </div>
                );
              })
            )}
          </div>
        </div>

        {/* 表格底部绿色真实进度条与状态提示 */}
        <div className="flex flex-col gap-1">
          <div className="h-1 w-full overflow-hidden rounded-full bg-[#E4E4E7]">
            <div
              className={`h-full rounded-full bg-[#16A34A] transition-[width] duration-300 ${
                searching || probing ? "animate-pulse" : ""
              }`}
              style={{ width: `${progressPct}%` }}
            />
          </div>
          <div className="flex items-center justify-between text-[11px] text-[#52525B]">
            <span>{statusMessage || `搜索完成：${visibleRows.length} 首（默认不勾选）`}</span>
            <span>双击 = 播放（可边下边播）· 右键 = 更多</span>
          </div>
        </div>

        {/* 右键菜单 */}
        {ctxMenu && (
          <div
            ref={menuRef}
            onContextMenu={(e) => e.preventDefault()}
            style={{
              left: Math.max(8, Math.min(ctxMenu.x, window.innerWidth - 188)),
              top: Math.max(8, Math.min(ctxMenu.y, window.innerHeight - 216)),
            }}
            className="fixed z-50 w-44 rounded-lg border border-[#E4E4E7] bg-white py-1 text-xs shadow-lg"
          >
            <button
              type="button"
              onClick={() => {
                onPlayTrack(ctxMenu.track, downloadableVisibleRows.length > 0 ? downloadableVisibleRows : visibleRows);
                setCtxMenu(null);
              }}
              className="flex w-full items-center px-3 py-1.5 text-left hover:bg-[#F4F4F5]"
            >
              播放（边下边播）
            </button>
            <button
              type="button"
              disabled={!ctxMenu.track.downloadable}
              onClick={() => {
                onDownloadBatch([ctxMenu.track], false);
                setCtxMenu(null);
              }}
              className="flex w-full items-center px-3 py-1.5 text-left hover:bg-[#F4F4F5] disabled:opacity-45"
            >
              下载此曲目
            </button>
            <button
              type="button"
              onClick={() => {
                onDownloadBatch([ctxMenu.track], true);
                setCtxMenu(null);
              }}
              className="flex w-full items-center px-3 py-1.5 text-left hover:bg-[#F4F4F5]"
            >
              仅下载歌词 (.lrc)
            </button>
            <div className="my-1 border-t border-[#F4F4F5]" />
            <button
              type="button"
              onClick={() => {
                onToggleFavorite(ctxMenu.track);
                setCtxMenu(null);
              }}
              className="flex w-full items-center px-3 py-1.5 text-left hover:bg-[#F4F4F5]"
            >
              {favoriteKeys.has(makeTrackKey(ctxMenu.track)) ? "取消喜欢" : "收藏到喜欢的音乐"}
            </button>
            <button
              type="button"
              onClick={() => {
                onOpenAddToPlaylist(ctxMenu.track);
                setCtxMenu(null);
              }}
              className="flex w-full items-center px-3 py-1.5 text-left hover:bg-[#F4F4F5]"
            >
              添加到自建歌单...
            </button>
          </div>
        )}
      </div>
    );
  }
);

WorkbenchMode.displayName = "WorkbenchMode";
