import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  ChevronDown,
  Download,
  FolderOpen,
  Heart,
  Loader2,
  Pause,
  Play,
  RefreshCw,
  SkipBack,
  SkipForward,
} from "lucide-react";
import { useActiveLyricIndex, usePlayerClock } from "../playerClock";
import { type LyricLine, type SearchTrack, formatSec } from "../types/music";
import { CoverArtwork } from "./CoverArtwork";

interface FullscreenProgressProps {
  open: boolean;
  onSeekCommit: (timeSec: number) => void;
}

const FullscreenProgress: React.FC<FullscreenProgressProps> = React.memo(({ open, onSeekCommit }) => {
  const { currentTime, duration, isBuffering } = usePlayerClock();
  const [seeking, setSeeking] = useState(false);
  const [draftTime, setDraftTime] = useState(0);

  const safeMax = Math.max(duration, 1);
  const displayed = seeking ? draftTime : Math.min(currentTime, safeMax);
  const pct = Math.min(100, Math.max(0, (displayed / safeMax) * 100));

  const commit = (val: number) => {
    setSeeking(false);
    onSeekCommit(val);
  };

  return (
    <div className="w-full space-y-2">
      <div className="relative flex h-5 items-center">
        <div className="pointer-events-none h-1.5 w-full overflow-hidden rounded-full bg-white/18">
          <div
            className="h-full rounded-full bg-gradient-to-r from-[#FB7185] to-white transition-[width] duration-75"
            style={{ width: `${pct}%` }}
          />
        </div>
        <input
          type="range"
          tabIndex={open ? 0 : -1}
          aria-label="播放进度"
          min={0}
          max={safeMax}
          step={0.1}
          value={Math.min(displayed, safeMax)}
          onPointerDown={() => {
            setSeeking(true);
            setDraftTime(currentTime);
          }}
          onChange={(e) => {
            const v = Number(e.target.value);
            setSeeking(true);
            setDraftTime(v);
          }}
          onPointerUp={(e) => commit(Number((e.currentTarget as HTMLInputElement).value))}
          onKeyUp={(e) => {
            if (seeking) commit(Number((e.currentTarget as HTMLInputElement).value));
          }}
          onBlur={() => {
            if (seeking) commit(draftTime);
          }}
          className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
        />
        <div
          className="pointer-events-none absolute top-1/2 h-3.5 w-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-white shadow-[0_0_10px_rgba(0,0,0,0.45)]"
          style={{ left: `${pct}%` }}
        />
      </div>
      <div className="flex items-center justify-between font-mono text-[11px] text-white/65 tabular-nums">
        <span>{formatSec(displayed)}</span>
        <span className="inline-flex items-center gap-1.5">
          {isBuffering && <Loader2 className="h-3 w-3 animate-spin text-white/80" />}
          {formatSec(duration)}
        </span>
      </div>
    </div>
  );
});
FullscreenProgress.displayName = "FullscreenProgress";

interface FullscreenLyricsProps {
  open: boolean;
  track: SearchTrack | null;
  coverUrl: string;
  isPlaying: boolean;
  liked: boolean;
  lyrics: LyricLine[];
  lyricsLoading: boolean;
  onClose: () => void;
  onTogglePlayPause: () => void;
  onStep: (delta: 1 | -1) => void;
  onSeekCommit: (timeSec: number) => void;
  onSeekToLine: (timeSec: number) => void;
  onToggleFavorite: (track: SearchTrack) => void;
  onDownloadTrack: (track: SearchTrack) => void;
  onRevealPath: (path: string) => void;
  onRetryLyrics: () => void;
}

export const FullscreenLyrics: React.FC<FullscreenLyricsProps> = React.memo(
  ({
    open,
    track,
    coverUrl,
    isPlaying,
    liked,
    lyrics,
    lyricsLoading,
    onClose,
    onTogglePlayPause,
    onStep,
    onSeekCommit,
    onSeekToLine,
    onToggleFavorite,
    onDownloadTrack,
    onRevealPath,
    onRetryLyrics,
  }) => {
    const activeIndex = useActiveLyricIndex(lyrics);
    const activeIndexRef = useRef(activeIndex);
    activeIndexRef.current = activeIndex;
    const lineRefs = useRef<Array<HTMLButtonElement | null>>([]);
    const scrollContainerRef = useRef<HTMLDivElement | null>(null);
    const resumeTimerRef = useRef<number | null>(null);
    const [manualScrolling, setManualScrolling] = useState(false);
    const [bgFailedUrl, setBgFailedUrl] = useState("");
    const trackIdentity = track ? `${track.src}:${track.id}:${track.localPath || ""}` : "";

    const scrollToIndex = useCallback((idx: number, behavior: ScrollBehavior = "smooth") => {
      if (idx < 0) return;
      const target = lineRefs.current[idx];
      if (target) {
        target.scrollIntoView({ block: "center", behavior });
      }
    }, []);

    // 切歌时重置手动滚动状态并回到顶部
    useEffect(() => {
      lineRefs.current = [];
      setManualScrolling(false);
      if (resumeTimerRef.current !== null) {
        window.clearTimeout(resumeTimerRef.current);
        resumeTimerRef.current = null;
      }
      scrollContainerRef.current?.scrollTo({ top: 0, behavior: "auto" });
    }, [trackIdentity]);

    // 随当前播放句自动居中滚动（仅在未手动滚动时触发）
    useEffect(() => {
      if (!open || manualScrolling || activeIndex < 0) return;
      scrollToIndex(activeIndex, "smooth");
    }, [open, manualScrolling, activeIndex, scrollToIndex]);

    // 仅在刚展开/收起时运行：展开瞬间定位当前句，收起清理状态
    useEffect(() => {
      if (!open) {
        setManualScrolling(false);
        if (resumeTimerRef.current !== null) {
          window.clearTimeout(resumeTimerRef.current);
          resumeTimerRef.current = null;
        }
        return;
      }
      const id = window.setTimeout(() => {
        scrollToIndex(activeIndexRef.current, "auto");
      }, 60);
      return () => window.clearTimeout(id);
    }, [open, scrollToIndex]);

    useEffect(() => {
      return () => {
        if (resumeTimerRef.current !== null) {
          window.clearTimeout(resumeTimerRef.current);
        }
      };
    }, []);

    const handleUserScrollIntent = () => {
      setManualScrolling(true);
      if (resumeTimerRef.current !== null) {
        window.clearTimeout(resumeTimerRef.current);
      }
      resumeTimerRef.current = window.setTimeout(() => {
        setManualScrolling(false);
        resumeTimerRef.current = null;
      }, 4000);
    };

    const handleBackToCurrent = () => {
      if (resumeTimerRef.current !== null) {
        window.clearTimeout(resumeTimerRef.current);
        resumeTimerRef.current = null;
      }
      setManualScrolling(false);
      scrollToIndex(activeIndexRef.current, "smooth");
    };

    const activeCoverUrl = open ? coverUrl : "";
    const showBgImage = Boolean(activeCoverUrl) && bgFailedUrl !== activeCoverUrl;
    const isLocalTrack = Boolean(track && (track.localPath || track.src === "local"));

    return (
      <section
        role="dialog"
        aria-modal={open}
        aria-hidden={!open}
        aria-label="全屏歌词"
        data-open={open ? "true" : "false"}
        className="fullscreen-lyrics-sheet fixed inset-0 z-50 flex flex-col overflow-hidden bg-[#140E14] text-white"
      >
        {/* 大气模糊专辑封面背景 + 暗化高对比遮罩（仅限本全屏歌词弹层，主界面恒为浅色模式） */}
        <div className="pointer-events-none absolute inset-0 overflow-hidden">
          {showBgImage ? (
            <img
              src={activeCoverUrl}
              alt=""
              aria-hidden="true"
              decoding="async"
              onError={() => setBgFailedUrl(activeCoverUrl)}
              className="h-full w-full scale-115 object-cover opacity-55 blur-[20px] saturate-125"
            />
          ) : (
            <div className="h-full w-full bg-[radial-gradient(circle_at_24%_30%,rgba(225,29,72,0.42),transparent_55%),radial-gradient(circle_at_80%_75%,rgba(59,130,246,0.28),transparent_55%),linear-gradient(145deg,#231119_0%,#151320_52%,#0D0F18_100%)]" />
          )}
          <div className="absolute inset-0 bg-gradient-to-b from-black/55 via-black/48 to-black/72" />
        </div>

        {/* 顶部栏：左上角向下收起按钮 */}
        <header className="relative z-10 flex h-16 shrink-0 items-center px-6 lg:px-10">
          <button
            type="button"
            tabIndex={open ? 0 : -1}
            onClick={onClose}
            aria-label="收起全屏歌词"
            title="收起全屏歌词 (Esc)"
            className="inline-flex h-10 w-10 items-center justify-center rounded-full bg-white/10 text-white/90 backdrop-blur-md transition active:scale-[0.94] hover:bg-white/20"
          >
            <ChevronDown className="h-5 w-5" />
          </button>
        </header>

        {/* 主体双栏：左封面与控制区 + 右大号自动居中滚动歌词 */}
        <div className="relative z-10 mx-auto grid min-h-0 w-full max-w-6xl flex-1 grid-cols-1 items-center gap-8 px-6 pb-8 md:grid-cols-[minmax(280px,42%)_minmax(0,58%)] lg:gap-14 lg:px-12">
          {/* 左侧：大封面 + 曲目信息 + 独立进度条 + 对称 5 键播控区（严格同宽像素级对齐） */}
          <div className="mx-auto flex w-full max-w-[min(340px,calc(100vh-300px))] flex-col items-center gap-4">
            <div className="aspect-square w-full overflow-hidden rounded-2xl border border-white/15 bg-black/30 shadow-[0_28px_70px_rgba(0,0,0,0.55)]">
              <CoverArtwork
                coverUrl={activeCoverUrl}
                alt={track?.name || "封面"}
                isPlaying={isPlaying}
                size="lg"
              />
            </div>

            <div className="w-full space-y-1 text-center md:text-left">
              <h2 className="truncate text-xl font-extrabold tracking-tight text-white lg:text-2xl">
                {track?.name || "未在播放"}
              </h2>
              <p className="truncate text-sm font-medium text-white/75">
                {track?.artist || "未知歌手"}
                {track?.album ? ` · ${track.album}` : ""}
              </p>
            </div>

            <FullscreenProgress open={open} onSeekCommit={onSeekCommit} />

            {/* 对称 5 键控制行：[喜欢] [上一首] [播放/暂停] [下一首] [下载/定位]，播放键严格居中轴 */}
            <div className="flex w-full items-center justify-between pt-1">
              <button
                type="button"
                tabIndex={open ? 0 : -1}
                disabled={!track}
                onClick={() => track && onToggleFavorite(track)}
                aria-label={liked ? "取消喜欢" : "添加到喜欢的音乐"}
                title={liked ? "取消喜欢" : "添加到喜欢的音乐"}
                className={`flex h-10 w-10 items-center justify-center rounded-full transition active:scale-[0.94] hover:bg-white/12 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70 disabled:opacity-40 ${
                  liked ? "text-[#FB7185]" : "text-white/75 hover:text-white"
                }`}
              >
                <Heart className={`h-5 w-5 ${liked ? "fill-[#FB7185]" : ""}`} />
              </button>

              <button
                type="button"
                tabIndex={open ? 0 : -1}
                disabled={!track}
                onClick={() => onStep(-1)}
                aria-label="上一首"
                title="上一首"
                className="flex h-11 w-11 items-center justify-center rounded-full text-white/90 transition active:scale-[0.94] hover:bg-white/14 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70 disabled:opacity-40"
              >
                <SkipBack className="h-5 w-5 fill-white/90" />
              </button>

              <button
                type="button"
                tabIndex={open ? 0 : -1}
                disabled={!track}
                onClick={onTogglePlayPause}
                aria-label={isPlaying ? "暂停" : "播放"}
                title="播放 / 暂停 (Space)"
                className="flex h-13 w-13 items-center justify-center rounded-full bg-white text-[#09090B] shadow-[0_10px_28px_rgba(0,0,0,0.4)] transition active:scale-[0.95] hover:scale-[1.03] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/80 disabled:opacity-40"
              >
                {isPlaying ? (
                  <Pause className="h-6 w-6 fill-[#09090B]" />
                ) : (
                  <Play className="ml-0.5 h-6 w-6 fill-[#09090B]" />
                )}
              </button>

              <button
                type="button"
                tabIndex={open ? 0 : -1}
                disabled={!track}
                onClick={() => onStep(1)}
                aria-label="下一首"
                title="下一首"
                className="flex h-11 w-11 items-center justify-center rounded-full text-white/90 transition active:scale-[0.94] hover:bg-white/14 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70 disabled:opacity-40"
              >
                <SkipForward className="h-5 w-5 fill-white/90" />
              </button>

              {isLocalTrack && track?.localPath ? (
                <button
                  type="button"
                  tabIndex={open ? 0 : -1}
                  onClick={() => onRevealPath(track.localPath!)}
                  aria-label="在文件管理器中定位"
                  title="在文件管理器中定位"
                  className="flex h-10 w-10 items-center justify-center rounded-full text-white/75 transition active:scale-[0.94] hover:bg-white/12 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70"
                >
                  <FolderOpen className="h-5 w-5" />
                </button>
              ) : (
                <button
                  type="button"
                  tabIndex={open ? 0 : -1}
                  disabled={!track}
                  onClick={() => track && onDownloadTrack(track)}
                  aria-label="下载无损"
                  title="下载无损"
                  className="flex h-10 w-10 items-center justify-center rounded-full text-white/75 transition active:scale-[0.94] hover:bg-white/12 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70 disabled:opacity-40"
                >
                  <Download className="h-5 w-5" />
                </button>
              )}
            </div>
          </div>

          {/* 右侧：渐隐滚动歌词面板 */}
          <div className="relative flex h-full min-h-[260px] flex-col">
            <div
              ref={scrollContainerRef}
              onWheel={handleUserScrollIntent}
              onTouchStart={handleUserScrollIntent}
              className="lyrics-fade-mask lyrics-scroll-hidden h-full min-h-0 flex-1 overflow-y-auto px-2 lg:px-6"
            >
              {lyricsLoading ? (
                <div className="flex h-full flex-col items-center justify-center gap-3 text-sm text-white/70">
                  <Loader2 className="h-6 w-6 animate-spin text-white/85" />
                  <span>正在加载歌词...</span>
                </div>
              ) : lyrics.length === 0 ? (
                <div className="flex h-full flex-col items-center justify-center gap-4 text-center">
                  <p className="text-lg font-semibold text-white/60">暂无歌词</p>
                  <p className="text-xs text-white/40">
                    {isLocalTrack ? "未找到同级 .lrc 歌词文件" : "该曲目暂未匹配到时间轴歌词"}
                  </p>
                  {track && (track.localPath || !isLocalTrack) && (
                    <button
                      type="button"
                      tabIndex={open ? 0 : -1}
                      onClick={onRetryLyrics}
                      className="inline-flex items-center gap-1.5 rounded-full border border-white/18 bg-white/10 px-4 py-2 text-xs font-semibold text-white backdrop-blur-md transition active:scale-[0.96] hover:bg-white/18"
                    >
                      <RefreshCw className="h-3.5 w-3.5" />
                      {isLocalTrack ? "重新读取歌词" : "重新抓取歌词"}
                    </button>
                  )}
                </div>
              ) : (
                <div className="space-y-4 py-[30vh]">
                  {lyrics.map((line, i) => {
                    const dist = activeIndex >= 0 ? Math.abs(i - activeIndex) : 2;
                    const isActive = i === activeIndex;
                    const toneClass = isActive
                      ? "text-[22px] lg:text-[26px] font-bold text-white opacity-100"
                      : dist === 1
                        ? "text-[17px] lg:text-[19px] font-medium text-white/55 hover:text-white/85"
                        : "text-[15px] lg:text-[17px] font-medium text-white/32 hover:text-white/75";
                    return (
                      <button
                        key={`${line.timeSec}-${i}`}
                        ref={(node) => {
                          lineRefs.current[i] = node;
                        }}
                        type="button"
                        tabIndex={open ? 0 : -1}
                        onClick={() => {
                          handleBackToCurrent();
                          onSeekToLine(line.timeSec);
                        }}
                        className={`block w-full cursor-pointer rounded-xl px-3 py-1.5 text-left transition-all duration-250 hover:bg-white/6 ${toneClass}`}
                      >
                        <div className="leading-snug">{line.text}</div>
                        {line.trans && (
                          <div
                            className={`mt-1 leading-snug font-normal ${
                              isActive
                                ? "text-sm text-white/80 lg:text-base"
                                : "text-xs text-white/40 lg:text-sm"
                            }`}
                          >
                            {line.trans}
                          </div>
                        )}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            {manualScrolling && activeIndex >= 0 && (
              <div className="pointer-events-none absolute right-6 bottom-4 flex justify-end">
                <button
                  type="button"
                  tabIndex={open ? 0 : -1}
                  onClick={handleBackToCurrent}
                  className="pointer-events-auto rounded-full border border-white/20 bg-black/55 px-3.5 py-1.5 text-xs font-semibold text-white shadow-lg backdrop-blur-md transition active:scale-[0.96] hover:bg-black/75"
                >
                  回到当前句
                </button>
              </div>
            )}
          </div>
        </div>
      </section>
    );
  }
);

FullscreenLyrics.displayName = "FullscreenLyrics";
