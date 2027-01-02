import React, { useEffect, useRef } from "react";
import { Loader2, Maximize2, RefreshCw, X } from "lucide-react";
import { useActiveLyricIndex } from "../playerClock";
import type { LyricLine, SearchTrack } from "../types/music";

interface LyricsDrawerProps {
  currentTrack: SearchTrack | null;
  lyrics: LyricLine[];
  lyricsLoading: boolean;
  onSeekToLine: (timeSec: number) => void;
  onRetryLyrics: () => void;
  onExpandFullscreen: () => void;
  onClose: () => void;
}

export const LyricsDrawer: React.FC<LyricsDrawerProps> = React.memo(
  ({
    currentTrack,
    lyrics,
    lyricsLoading,
    onSeekToLine,
    onRetryLyrics,
    onExpandFullscreen,
    onClose,
  }) => {
    const activeIndex = useActiveLyricIndex(lyrics);
    const lineRefs = useRef<Array<HTMLButtonElement | null>>([]);
    const userPausedUntilRef = useRef(0);

    useEffect(() => {
      if (activeIndex < 0) return;
      if (Date.now() < userPausedUntilRef.current) return;
      const el = lineRefs.current[activeIndex];
      el?.scrollIntoView({ block: "center", behavior: "smooth" });
    }, [activeIndex]);

    const handleUserScroll = () => {
      userPausedUntilRef.current = Date.now() + 3500;
    };

    return (
      <aside
        aria-label="实时歌词"
        className="absolute top-0 right-0 z-30 flex h-full w-80 flex-col border-l border-[#E4E4E7] bg-white/95 shadow-xl backdrop-blur-md"
      >
        <div className="flex items-center justify-between border-b border-[#E4E4E7] px-4 py-3">
          <div className="min-w-0 pr-2">
            <div className="truncate text-xs font-bold text-[#09090B]">
              {currentTrack?.name || "实时歌词"}
            </div>
            <div className="text-[11px] text-[#71717A]">点击任意一行跳转播放</div>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            {currentTrack && (
              <button
                type="button"
                onClick={onExpandFullscreen}
                aria-label="全屏歌词"
                title="展开全屏歌词"
                className="rounded p-1 text-[#71717A] transition hover:bg-[#F4F4F5] hover:text-[#09090B]"
              >
                <Maximize2 className="h-3.5 w-3.5" />
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label="关闭歌词抽屉"
              className="rounded p-1 text-[#71717A] transition hover:bg-[#F4F4F5] hover:text-[#09090B]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        <div
          onWheel={handleUserScroll}
          onTouchStart={handleUserScroll}
          className="flex-1 space-y-1.5 overflow-y-auto px-3 py-4 text-center"
        >
          {lyricsLoading ? (
            <div className="flex flex-col items-center justify-center gap-2 py-16 text-xs text-[#71717A]">
              <Loader2 className="h-4 w-4 animate-spin text-[#E11D48]" />
              <span>正在抓取歌词...</span>
            </div>
          ) : lyrics.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-3 py-16 text-xs text-[#A1A1AA]">
              <span>暂无歌词</span>
              {currentTrack && (currentTrack.localPath || currentTrack.src !== "local") && (
                <button
                  type="button"
                  onClick={onRetryLyrics}
                  className="inline-flex items-center gap-1 rounded-lg border border-[#E4E4E7] bg-white px-3 py-1.5 text-xs font-medium text-[#52525B] transition hover:bg-[#F4F4F5] hover:text-[#09090B]"
                >
                  <RefreshCw className="h-3 w-3" />
                  {currentTrack.localPath ? "重新读取" : "重新抓取"}
                </button>
              )}
            </div>
          ) : (
            lyrics.map((line, i) => {
              const active = i === activeIndex;
              return (
                <button
                  key={`${line.timeSec}-${i}`}
                  ref={(node) => {
                    lineRefs.current[i] = node;
                  }}
                  type="button"
                  onClick={() => {
                    userPausedUntilRef.current = 0;
                    onSeekToLine(line.timeSec);
                  }}
                  className={`block w-full cursor-pointer rounded-lg px-2.5 py-1.5 text-center transition-colors ${
                    active
                      ? "bg-[#E11D48]/10 text-[13px] font-bold text-[#E11D48]"
                      : "text-xs text-[#52525B] hover:bg-[#F4F4F5] hover:text-[#09090B]"
                  }`}
                >
                  <div>{line.text}</div>
                  {line.trans && (
                    <div
                      className={`mt-0.5 text-[11px] font-normal ${
                        active ? "text-[#E11D48]/80" : "text-[#71717A]"
                      }`}
                    >
                      {line.trans}
                    </div>
                  )}
                </button>
              );
            })
          )}
        </div>
      </aside>
    );
  }
);

LyricsDrawer.displayName = "LyricsDrawer";
