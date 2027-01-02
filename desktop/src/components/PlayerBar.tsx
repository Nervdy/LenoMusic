import React, { useState } from "react";
import {
  ChevronsUp,
  ListMusic,
  Loader2,
  Pause,
  Play,
  Repeat,
  Repeat1,
  Shuffle,
  SkipBack,
  SkipForward,
  Volume1,
  Volume2,
  VolumeX,
} from "lucide-react";
import { usePlayerClock } from "../playerClock";
import { type LoopMode, type RightDrawer, type SearchTrack, formatSec } from "../types/music";
import { CoverArtwork } from "./CoverArtwork";

interface ProgressSliderProps {
  disabled: boolean;
  onSeekCommit: (timeSec: number) => void;
}

const ProgressSlider: React.FC<ProgressSliderProps> = React.memo(({ disabled, onSeekCommit }) => {
  const { currentTime, duration, isBuffering } = usePlayerClock();
  const [seeking, setSeeking] = useState(false);
  const [draftTime, setDraftTime] = useState(0);

  const safeMax = Math.max(duration, 1);
  const displayedTime = seeking ? draftTime : Math.min(currentTime, safeMax);

  const commit = (val: number) => {
    setSeeking(false);
    onSeekCommit(val);
  };

  return (
    <div className="flex w-full items-center gap-2 font-mono text-[10px] leading-none text-[#71717A] tabular-nums">
      <span className="w-8 text-right">{formatSec(displayedTime)}</span>
      <input
        type="range"
        aria-label="播放进度"
        disabled={disabled}
        min={0}
        max={safeMax}
        step={0.1}
        value={Math.min(displayedTime, safeMax)}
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
        className="h-1.5 flex-1 cursor-pointer accent-[#E11D48] disabled:cursor-not-allowed disabled:opacity-45"
      />
      <span className="flex w-9 items-center gap-1">
        {isBuffering ? (
          <Loader2 className="h-3 w-3 animate-spin text-[#E11D48]" aria-label="缓冲中" />
        ) : (
          formatSec(duration)
        )}
      </span>
    </div>
  );
});
ProgressSlider.displayName = "ProgressSlider";

interface PlayerBarProps {
  currentTrack: SearchTrack | null;
  coverUrl: string;
  isPlaying: boolean;
  loopMode: LoopMode;
  volume: number;
  muted: boolean;
  rightDrawer: RightDrawer;
  onTogglePlayPause: () => void;
  onStep: (delta: 1 | -1) => void;
  onSeekCommit: (timeSec: number) => void;
  onCycleLoopMode: () => void;
  onVolumeChange: (v: number) => void;
  onToggleMute: () => void;
  onRescanLocal: () => void;
  onToggleDrawer: (drawer: Exclude<RightDrawer, null>) => void;
  onOpenFullscreenLyrics: () => void;
}

export const PlayerBar: React.FC<PlayerBarProps> = React.memo(
  ({
    currentTrack,
    coverUrl,
    isPlaying,
    loopMode,
    volume,
    muted,
    rightDrawer,
    onTogglePlayPause,
    onStep,
    onSeekCommit,
    onCycleLoopMode,
    onVolumeChange,
    onToggleMute,
    onRescanLocal,
    onToggleDrawer,
    onOpenFullscreenLyrics,
  }) => {
    const effectiveVolume = muted ? 0 : volume;
    const VolumeIcon = effectiveVolume === 0 ? VolumeX : effectiveVolume < 50 ? Volume1 : Volume2;

    return (
      <footer className="grid h-[74px] shrink-0 grid-cols-[minmax(170px,1fr)_minmax(260px,1.45fr)_auto] items-center gap-3 border-t border-[#E4E4E7] bg-white px-4">
        {/* 左侧：专辑封面（Hover 显示向上展开全屏歌词按钮） + 曲目信息 */}
        <div className="flex min-w-0 items-center gap-3">
          {currentTrack ? (
            <button
              type="button"
              onClick={onOpenFullscreenLyrics}
              aria-label="展开全屏歌词"
              title="展开全屏歌词"
              className="group relative h-11 w-11 shrink-0 overflow-hidden rounded-lg border border-[#E4E4E7] bg-[#F4F4F5] shadow-2xs transition-transform duration-150 active:scale-[0.96] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E11D48]"
            >
              <CoverArtwork
                coverUrl={coverUrl}
                alt={currentTrack.name}
                isPlaying={isPlaying}
                size="sm"
              />
              <span className="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/48 text-white opacity-0 backdrop-blur-[1px] transition-opacity duration-180 group-hover:opacity-100 group-focus-visible:opacity-100">
                <ChevronsUp className="h-5 w-5 transition-transform duration-200 group-hover:-translate-y-0.5" />
              </span>
            </button>
          ) : (
            <div className="h-11 w-11 shrink-0 overflow-hidden rounded-lg border border-[#E4E4E7] bg-[#F4F4F5]">
              <CoverArtwork coverUrl="" alt="未在播放" isPlaying={false} size="sm" />
            </div>
          )}

          <div className="min-w-0">
            <div className="truncate text-[13px] font-bold text-[#09090B]">
              {currentTrack ? currentTrack.name : "未在播放"}
            </div>
            <div className="truncate text-[11px] text-[#71717A]">
              {currentTrack
                ? `${currentTrack.artist || "未知歌手"}${currentTrack.ext ? ` · ${currentTrack.ext.toUpperCase()}` : ""}`
                : "双击任意歌曲即可边下边播"}
            </div>
          </div>
        </div>

        {/* 中间：播放控制 + 独立时钟订阅进度条 */}
        <div className="flex min-w-0 flex-col items-center justify-center gap-1.5">
          <div className="relative z-10 flex items-center gap-3">
            <button
              type="button"
              onClick={() => onStep(-1)}
              disabled={!currentTrack}
              aria-label="上一首"
              title="上一首"
              className="flex h-9 w-9 items-center justify-center rounded-full text-[#52525B] transition active:scale-[0.95] hover:bg-[#F4F4F5] hover:text-[#09090B] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E11D48] disabled:opacity-40"
            >
              <SkipBack className="h-[18px] w-[18px]" />
            </button>
            <button
              type="button"
              onClick={onTogglePlayPause}
              disabled={!currentTrack}
              aria-label={isPlaying ? "暂停" : "播放"}
              title="播放 / 暂停 (Space)"
              className="flex h-9 w-9 items-center justify-center rounded-full bg-[#18181B] text-white transition active:scale-[0.95] hover:bg-[#E11D48] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E11D48] disabled:opacity-40"
            >
              {isPlaying ? (
                <Pause className="h-[18px] w-[18px]" />
              ) : (
                <Play className="ml-0.5 h-[18px] w-[18px] fill-white" />
              )}
            </button>
            <button
              type="button"
              onClick={() => onStep(1)}
              disabled={!currentTrack}
              aria-label="下一首"
              title="下一首"
              className="flex h-9 w-9 items-center justify-center rounded-full text-[#52525B] transition active:scale-[0.95] hover:bg-[#F4F4F5] hover:text-[#09090B] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E11D48] disabled:opacity-40"
            >
              <SkipForward className="h-[18px] w-[18px]" />
            </button>
          </div>
          <ProgressSlider disabled={!currentTrack} onSeekCommit={onSeekCommit} />
        </div>

        {/* 右侧：循环 / 静音与音量 / 重扫 / 歌词 / 队列（960px 宽紧凑防溢出） */}
        <div className="flex shrink-0 items-center justify-end gap-1.5 text-xs text-[#52525B]">
          <button
            type="button"
            onClick={onCycleLoopMode}
            aria-label={loopMode === "list" ? "列表循环" : loopMode === "one" ? "单曲循环" : "随机播放"}
            title={loopMode === "list" ? "列表循环" : loopMode === "one" ? "单曲循环" : "随机播放"}
            className="rounded-md p-1.5 transition active:scale-[0.95] hover:bg-[#F4F4F5] hover:text-[#09090B]"
          >
            {loopMode === "list" && <Repeat className="h-4 w-4" />}
            {loopMode === "one" && <Repeat1 className="h-4 w-4 text-[#E11D48]" />}
            {loopMode === "shuffle" && <Shuffle className="h-4 w-4 text-[#E11D48]" />}
          </button>

          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={onToggleMute}
              aria-label={effectiveVolume === 0 ? "取消静音" : "静音"}
              title={effectiveVolume === 0 ? "取消静音" : "静音"}
              className="rounded-md p-1 text-[#52525B] transition active:scale-[0.95] hover:bg-[#F4F4F5] hover:text-[#09090B]"
            >
              <VolumeIcon className={`h-4 w-4 ${effectiveVolume === 0 ? "text-[#E11D48]" : ""}`} />
            </button>
            <input
              type="range"
              aria-label="音量"
              min={0}
              max={100}
              value={effectiveVolume}
              onChange={(e) => onVolumeChange(Number(e.target.value))}
              className="h-1 w-16 cursor-pointer accent-[#2563EB] xl:w-20"
            />
            <span className="hidden w-8 text-right font-mono text-[11px] tabular-nums lg:inline">
              {effectiveVolume}%
            </span>
          </div>

          <button
            type="button"
            onClick={onRescanLocal}
            className="shrink-0 rounded-md bg-[#18181B] px-2.5 py-1 text-[11px] font-semibold whitespace-nowrap text-white transition active:scale-[0.97] hover:bg-[#27272A]"
            title="重扫已缓存与已下载目录"
          >
            重扫
          </button>

          <button
            type="button"
            onClick={() => onToggleDrawer("lyrics")}
            aria-label="侧边歌词面板"
            title="侧边歌词面板"
            className={`shrink-0 rounded-md px-2 py-1 text-xs font-bold transition active:scale-[0.95] ${
              rightDrawer === "lyrics" ? "bg-[#E11D48]/10 text-[#E11D48]" : "hover:bg-[#F4F4F5]"
            }`}
          >
            词
          </button>

          <button
            type="button"
            onClick={() => onToggleDrawer("queue")}
            aria-label="播放队列"
            title="播放队列"
            className={`shrink-0 rounded-md p-1.5 transition active:scale-[0.95] ${
              rightDrawer === "queue" ? "bg-[#E11D48]/10 text-[#E11D48]" : "hover:bg-[#F4F4F5]"
            }`}
          >
            <ListMusic className="h-4 w-4" />
          </button>
        </div>
      </footer>
    );
  }
);

PlayerBar.displayName = "PlayerBar";
