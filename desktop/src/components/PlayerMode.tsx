import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  Check,
  ChevronRight,
  Disc3,
  Download,
  FolderOpen,
  Heart,
  ListMusic,
  Loader2,
  Music,
  Pencil,
  Play,
  Plus,
  Search,
  Sparkles,
  Trash2,
  User,
  X,
} from "lucide-react";
import type { Playlist, TrackItem } from "../mygo";
import {
  type LocalAudioFile,
  type PlayerNav,
  type SearchTrack,
  localFileToSearchTrack,
  makeTrackKey,
  normalizeArtist,
  storeItemToSearchTrack,
} from "../types/music";

interface PlayerModeProps {
  nav: PlayerNav;
  onNavChange: (nav: PlayerNav) => void;
  searchSeq: number;
  keyword: string;
  onKeywordChange: (v: string) => void;
  searching: boolean;
  searchingKeyword?: string;
  searchResults: SearchTrack[];
  onSearch: (kw?: string) => void;
  onCancelSearch: () => void;
  favorites: TrackItem[];
  favoriteKeys: Set<string>;
  recentPlays: TrackItem[];
  playlists: Playlist[];
  activePlaylistTracks: TrackItem[];
  playlistLoading: boolean;
  cachedFiles: LocalAudioFile[];
  downloadedFiles: LocalAudioFile[];
  currentTrackKey: string;
  onPlayTrack: (track: SearchTrack, queue?: SearchTrack[]) => void;
  onToggleFavorite: (track: SearchTrack) => void;
  onOpenAddToPlaylist: (track: SearchTrack) => void;
  onCreatePlaylist: (name: string) => Promise<void>;
  onRenamePlaylist: (id: number, name: string) => Promise<void>;
  onDeletePlaylist: (id: number) => Promise<void>;
  onSelectPlaylist: (id: number) => Promise<void>;
  onRemoveFromPlaylist: (playlistId: number, trackKey: string) => Promise<void>;
  onDownloadTrack: (track: SearchTrack) => void;
  onRevealPath: (path: string) => void;
  onToggleLyricsDrawer: () => void;
  statusMessage?: string;
}

export const PlayerMode: React.FC<PlayerModeProps> = React.memo(
  ({
    nav,
    onNavChange,
    searchSeq,
    keyword,
    onKeywordChange,
    searching,
    searchingKeyword,
    searchResults,
    onSearch,
    onCancelSearch,
    favorites,
    favoriteKeys,
    recentPlays,
    playlists,
    activePlaylistTracks,
    playlistLoading,
    cachedFiles,
    downloadedFiles,
    currentTrackKey,
    onPlayTrack,
    onToggleFavorite,
    onOpenAddToPlaylist,
    onCreatePlaylist,
    onRenamePlaylist,
    onDeletePlaylist,
    onSelectPlaylist,
    onRemoveFromPlaylist,
    onDownloadTrack,
    onRevealPath,
    onToggleLyricsDrawer,
    statusMessage,
  }) => {
    const [searchTab, setSearchTab] = useState<"songs" | "artists" | "albums">("songs");
    const [selectedArtist, setSelectedArtist] = useState<string>("");
    const [selectedAlbumKey, setSelectedAlbumKey] = useState<string>("");
    const [creatingPlaylist, setCreatingPlaylist] = useState(false);
    const [newPlaylistName, setNewPlaylistName] = useState("");
    const [creatingSubmitting, setCreatingSubmitting] = useState(false);
    const [renamingPlaylistId, setRenamingPlaylistId] = useState<number | null>(null);
    const [renameDraft, setRenameDraft] = useState("");
    const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null);
    const [localFilter, setLocalFilter] = useState("");
    const isComposingRef = useRef(false);

    // 任意入口发起新搜索时重置歌手/专辑下钻状态，并切回单曲页签展示最新结果
    useEffect(() => {
      setSelectedArtist("");
      setSelectedAlbumKey("");
      if (searchSeq > 0) {
        setSearchTab("songs");
      }
    }, [searchSeq]);

    const artistGroups = useMemo(() => {
      const map = new Map<string, SearchTrack[]>();
      for (const item of searchResults) {
        const a = normalizeArtist(item.artist);
        const list = map.get(a) || [];
        list.push(item);
        map.set(a, list);
      }
      return Array.from(map.entries())
        .map(([name, tracks]) => ({ name, tracks, count: tracks.length }))
        .sort((a, b) => b.count - a.count);
    }, [searchResults]);

    const albumGroups = useMemo(() => {
      const map = new Map<
        string,
        { key: string; name: string; artist: string; tracks: SearchTrack[] }
      >();
      for (const item of searchResults) {
        const alb = (item.album || "").trim() || "单曲 / 未分专辑";
        const art = normalizeArtist(item.artist);
        const normKey = `${alb.toLowerCase()}::${art.toLowerCase()}`;
        const cur = map.get(normKey) || { key: `${alb}::${art}`, name: alb, artist: art, tracks: [] };
        cur.tracks.push(item);
        map.set(normKey, cur);
      }
      return Array.from(map.values());
    }, [searchResults]);

    const activeArtistGroup = useMemo(
      () => (selectedArtist ? artistGroups.find((a) => a.name === selectedArtist) ?? null : null),
      [artistGroups, selectedArtist]
    );

    const activeAlbumGroup = useMemo(
      () => (selectedAlbumKey ? albumGroups.find((alb) => alb.key === selectedAlbumKey) ?? null : null),
      [albumGroups, selectedAlbumKey]
    );

    const topArtist = artistGroups[0];

    const handleSubmitNewPlaylist = async (e: React.FormEvent) => {
      e.preventDefault();
      const trimmed = newPlaylistName.trim();
      if (!trimmed || creatingSubmitting) return;
      setCreatingSubmitting(true);
      try {
        await onCreatePlaylist(trimmed);
        setNewPlaylistName("");
        setCreatingPlaylist(false);
      } catch {
        // 错误已由上层 Toast 提示
      } finally {
        setCreatingSubmitting(false);
      }
    };

    const handleSubmitRename = async (e: React.FormEvent, id: number) => {
      e.preventDefault();
      const trimmed = renameDraft.trim();
      if (!trimmed) {
        setRenamingPlaylistId(null);
        return;
      }
      try {
        await onRenamePlaylist(id, trimmed);
      } catch {
        // 错误已由上层 Toast 提示
      } finally {
        setRenamingPlaylistId(null);
      }
    };

    const filterVisibleTracks = (tracks: SearchTrack[], applyLocalFilter: boolean): SearchTrack[] => {
      if (!applyLocalFilter) return tracks;
      const q = localFilter.trim().toLowerCase();
      if (!q) return tracks;
      return tracks.filter(
        (t) =>
          (t.name || "").toLowerCase().includes(q) ||
          (t.artist || "").toLowerCase().includes(q) ||
          (t.album || "").toLowerCase().includes(q)
      );
    };

    const pickPlayableList = (tracks: SearchTrack[]): SearchTrack[] => {
      const playable = tracks.filter((t) => t.downloadable !== false);
      return playable.length > 0 ? playable : tracks;
    };

    const renderTrackList = (
      tracks: SearchTrack[],
      emptyText: string,
      opts?: { playlistId?: number; applyLocalFilter?: boolean; loading?: boolean }
    ) => {
      if (opts?.loading) {
        return (
          <div className="flex flex-col items-center justify-center gap-2 rounded-xl border border-[#E4E4E7] bg-white py-14 text-center text-xs text-[#71717A]">
            <Loader2 className="h-5 w-5 animate-spin text-[#E11D48]" />
            <span>正在加载歌单曲目...</span>
          </div>
        );
      }

      const visible = filterVisibleTracks(tracks, Boolean(opts?.applyLocalFilter));

      if (visible.length === 0) {
        return (
          <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-[#E4E4E7] bg-white py-14 text-center">
            <Music className="mb-3 h-8 w-8 text-[#A1A1AA]" />
            <p className="text-sm font-medium text-[#52525B]">{emptyText}</p>
          </div>
        );
      }

      return (
        <div className="overflow-hidden rounded-xl border border-[#E4E4E7] bg-white">
          <div className="grid grid-cols-[36px_minmax(0,1.6fr)_minmax(0,1fr)_minmax(0,1fr)_64px_120px] items-center gap-2 border-b border-[#E4E4E7] bg-[#F4F4F5]/70 px-4 py-2.5 text-[11px] font-semibold tracking-wide text-[#52525B] uppercase">
            <span>#</span>
            <span>歌曲</span>
            <span>歌手</span>
            <span>专辑</span>
            <span>格式</span>
            <span className="text-right">操作</span>
          </div>
          <div className="divide-y divide-[#F4F4F5]">
            {visible.map((t, idx) => {
              const key = makeTrackKey(t);
              const isPlaying = key === currentTrackKey;
              const liked = favoriteKeys.has(key);
              const isLocal = Boolean(t.localPath || t.src === "local");
              const isUnavailable = !isLocal && t.downloadable === false;
              const canSearchArtist = Boolean((t.artist || "").trim()) && t.artist !== "本地音频";

              return (
                <div
                  key={`${key}-${idx}`}
                  onDoubleClick={() => onPlayTrack(t, pickPlayableList(visible))}
                  className={`group grid cursor-pointer grid-cols-[36px_minmax(0,1.6fr)_minmax(0,1fr)_minmax(0,1fr)_64px_120px] items-center gap-2 px-4 py-2.5 text-[13px] transition-colors ${
                    isPlaying
                      ? "bg-[#E11D48]/[0.07]"
                      : isUnavailable
                        ? "bg-[#FAFAFA]/70 opacity-65 hover:bg-[#F4F4F5]/70"
                        : "hover:bg-[#F4F4F5]/70"
                  }`}
                >
                  <span className="text-xs font-medium text-[#71717A] tabular-nums">
                    {isPlaying ? (
                      <Play className="h-3.5 w-3.5 fill-[#E11D48] text-[#E11D48]" />
                    ) : (
                      idx + 1
                    )}
                  </span>
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span
                        className={`truncate font-semibold ${
                          isPlaying ? "text-[#E11D48]" : "text-[#09090B]"
                        }`}
                      >
                        {t.name}
                      </span>
                      {t.trialClip && (
                        <span className="shrink-0 rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800">
                          试听
                        </span>
                      )}
                      {isUnavailable && !t.trialClip && (
                        <span className="shrink-0 rounded bg-[#F4F4F5] px-1.5 py-0.5 text-[10px] font-medium text-[#71717A]">
                          无直链
                        </span>
                      )}
                    </div>
                    <div className="truncate text-[11px] text-[#71717A]">
                      {t.srcName || t.src} {t.sizetext ? `· ${t.sizetext}` : ""}
                    </div>
                  </div>
                  {canSearchArtist ? (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setLocalFilter("");
                        setSelectedArtist("");
                        setSelectedAlbumKey("");
                        setSearchTab("songs");
                        onNavChange({ kind: "search" });
                        onKeywordChange(t.artist);
                        onSearch(t.artist);
                      }}
                      className="truncate text-left text-xs text-[#52525B] hover:text-[#E11D48]"
                      title={`搜索歌手：${t.artist}`}
                    >
                      {t.artist}
                    </button>
                  ) : (
                    <span className="truncate text-xs text-[#71717A]">{t.artist || "—"}</span>
                  )}
                  <span className="truncate text-xs text-[#71717A]">{t.album || "—"}</span>
                  <span>
                    <span
                      className={`inline-block rounded px-1.5 py-0.5 text-[10px] font-bold uppercase ${
                        (t.ext || "").toLowerCase() === "flac"
                          ? "bg-[#E11D48]/10 text-[#E11D48]"
                          : "bg-[#F4F4F5] text-[#52525B]"
                      }`}
                    >
                      {t.ext || "audio"}
                    </span>
                  </span>
                  <div className="flex items-center justify-end gap-1">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onPlayTrack(t, pickPlayableList(visible));
                      }}
                      aria-label={`播放 ${t.name}`}
                      className="rounded-md p-1.5 text-[#52525B] transition active:scale-[0.94] hover:bg-[#E4E4E7]/70 hover:text-[#09090B]"
                      title="播放（支持边下边播）"
                    >
                      <Play className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onToggleFavorite(t);
                      }}
                      aria-label={liked ? `取消喜欢 ${t.name}` : `收藏 ${t.name}`}
                      className={`rounded-md p-1.5 transition active:scale-[0.94] ${
                        liked
                          ? "text-[#E11D48] hover:bg-[#E11D48]/10"
                          : "text-[#71717A] hover:bg-[#E4E4E7]/70 hover:text-[#E11D48]"
                      }`}
                      title={liked ? "取消喜欢" : "添加到喜欢的音乐"}
                    >
                      <Heart className={`h-3.5 w-3.5 ${liked ? "fill-[#E11D48]" : ""}`} />
                    </button>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onOpenAddToPlaylist(t);
                      }}
                      aria-label={`将 ${t.name} 加入歌单`}
                      className="rounded-md p-1.5 text-[#71717A] transition active:scale-[0.94] hover:bg-[#E4E4E7]/70 hover:text-[#09090B]"
                      title="加入自建歌单"
                    >
                      <Plus className="h-3.5 w-3.5" />
                    </button>
                    {opts?.playlistId ? (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          void onRemoveFromPlaylist(opts.playlistId!, key);
                        }}
                        aria-label={`从歌单移除 ${t.name}`}
                        className="rounded-md p-1.5 text-[#71717A] transition active:scale-[0.94] hover:bg-red-50 hover:text-red-600"
                        title="从歌单移除"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    ) : isLocal && t.localPath ? (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onRevealPath(t.localPath!);
                        }}
                        aria-label={`定位文件 ${t.name}`}
                        className="rounded-md p-1.5 text-[#71717A] transition active:scale-[0.94] hover:bg-[#E4E4E7]/70 hover:text-[#09090B]"
                        title="在文件管理器中定位"
                      >
                        <FolderOpen className="h-3.5 w-3.5" />
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={isUnavailable}
                        onClick={(e) => {
                          e.stopPropagation();
                          onDownloadTrack(t);
                        }}
                        aria-label={`下载 ${t.name}`}
                        className="rounded-md p-1.5 text-[#71717A] transition active:scale-[0.94] hover:bg-[#E4E4E7]/70 hover:text-[#09090B] disabled:cursor-not-allowed disabled:opacity-35"
                        title={isUnavailable ? "暂无可用直链" : "下载无损"}
                      >
                        <Download className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      );
    };

    const activePlaylist =
      nav.kind === "playlist" ? playlists.find((p) => p.id === nav.id) : undefined;

    const nonSearchRawList = useMemo(() => {
      if (nav.kind === "favorites") return favorites.map(storeItemToSearchTrack);
      if (nav.kind === "recent") return recentPlays.map(storeItemToSearchTrack);
      if (nav.kind === "cached") return cachedFiles.map((f) => localFileToSearchTrack(f, "已缓存"));
      if (nav.kind === "downloaded") {
        return downloadedFiles.map((f) => localFileToSearchTrack(f, "已下载"));
      }
      if (nav.kind === "playlist") return activePlaylistTracks.map(storeItemToSearchTrack);
      return [];
    }, [nav.kind, favorites, recentPlays, cachedFiles, downloadedFiles, activePlaylistTracks]);

    const nonSearchVisibleList = useMemo(() => {
      if (nav.kind === "search") return nonSearchRawList;
      const q = localFilter.trim().toLowerCase();
      if (!q) return nonSearchRawList;
      return nonSearchRawList.filter(
        (t) =>
          (t.name || "").toLowerCase().includes(q) ||
          (t.artist || "").toLowerCase().includes(q) ||
          (t.album || "").toLowerCase().includes(q)
      );
    }, [nonSearchRawList, nav.kind, localFilter]);

    const submitSearch = () => {
      setLocalFilter("");
      setSelectedArtist("");
      setSelectedAlbumKey("");
      setSearchTab("songs");
      onSearch();
    };

    return (
      <div className="grid h-full min-h-0 grid-cols-[216px_minmax(0,1fr)] bg-[#FAFAFA]">
        {/* 方案 B 左侧极简边栏 */}
        <aside className="flex min-h-0 flex-col gap-5 overflow-y-auto border-r border-[#E4E4E7] bg-[#F4F4F5]/75 px-3 py-4">
          <div>
            <div className="mb-1.5 px-2.5 text-[10px] font-bold tracking-wider text-[#71717A] uppercase">
              发现与探索
            </div>
            <button
              type="button"
              onClick={() => {
                onNavChange({ kind: "search" });
                setLocalFilter("");
              }}
              className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-[13px] font-medium transition-colors ${
                nav.kind === "search"
                  ? "bg-[#E11D48]/10 font-semibold text-[#E11D48]"
                  : "text-[#52525B] hover:bg-[#E4E4E7]/60 hover:text-[#09090B]"
              }`}
            >
              <Search className="h-4 w-4" />
              <span>搜索歌曲 / 歌手</span>
            </button>
            <button
              type="button"
              onClick={() => {
                onNavChange({ kind: "recent" });
                setLocalFilter("");
              }}
              className={`mt-0.5 flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-[13px] font-medium transition-colors ${
                nav.kind === "recent"
                  ? "bg-[#E11D48]/10 font-semibold text-[#E11D48]"
                  : "text-[#52525B] hover:bg-[#E4E4E7]/60 hover:text-[#09090B]"
              }`}
            >
              <Disc3 className="h-4 w-4" />
              <span>最近播放</span>
              <span className="ml-auto rounded-full border border-[#E4E4E7] bg-white px-1.5 py-0.5 text-[10px] font-semibold text-[#71717A] tabular-nums">
                {recentPlays.length}
              </span>
            </button>
          </div>

          {/* 左侧「我的音乐」严格分为三项：喜欢的音乐、已缓存、已下载 */}
          <div>
            <div className="mb-1.5 px-2.5 text-[10px] font-bold tracking-wider text-[#71717A] uppercase">
              我的音乐
            </div>
            <button
              type="button"
              onClick={() => {
                onNavChange({ kind: "favorites" });
                setLocalFilter("");
              }}
              className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-[13px] font-medium transition-colors ${
                nav.kind === "favorites"
                  ? "bg-[#E11D48]/10 font-semibold text-[#E11D48]"
                  : "text-[#52525B] hover:bg-[#E4E4E7]/60 hover:text-[#09090B]"
              }`}
            >
              <Heart className="h-4 w-4" />
              <span>喜欢的音乐</span>
              <span className="ml-auto rounded-full border border-[#E4E4E7] bg-white px-1.5 py-0.5 text-[10px] font-semibold text-[#71717A] tabular-nums">
                {favorites.length}
              </span>
            </button>

            <button
              type="button"
              onClick={() => {
                onNavChange({ kind: "cached" });
                setLocalFilter("");
              }}
              className={`mt-0.5 flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-[13px] font-medium transition-colors ${
                nav.kind === "cached"
                  ? "bg-[#E11D48]/10 font-semibold text-[#E11D48]"
                  : "text-[#52525B] hover:bg-[#E4E4E7]/60 hover:text-[#09090B]"
              }`}
            >
              <Sparkles className="h-4 w-4" />
              <span>已缓存</span>
              <span className="ml-auto rounded-full border border-[#E4E4E7] bg-white px-1.5 py-0.5 text-[10px] font-semibold text-[#71717A] tabular-nums">
                {cachedFiles.length}
              </span>
            </button>

            <button
              type="button"
              onClick={() => {
                onNavChange({ kind: "downloaded" });
                setLocalFilter("");
              }}
              className={`mt-0.5 flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-[13px] font-medium transition-colors ${
                nav.kind === "downloaded"
                  ? "bg-[#E11D48]/10 font-semibold text-[#E11D48]"
                  : "text-[#52525B] hover:bg-[#E4E4E7]/60 hover:text-[#09090B]"
              }`}
            >
              <Download className="h-4 w-4" />
              <span>已下载</span>
              <span className="ml-auto rounded-full border border-[#E4E4E7] bg-white px-1.5 py-0.5 text-[10px] font-semibold text-[#71717A] tabular-nums">
                {downloadedFiles.length}
              </span>
            </button>
          </div>

          {/* 自建歌单 */}
          <div className="flex min-h-0 flex-1 flex-col">
            <div className="mb-1.5 flex items-center justify-between px-2.5">
              <span className="text-[10px] font-bold tracking-wider text-[#71717A] uppercase">
                自建歌单
              </span>
              <button
                type="button"
                onClick={() => setCreatingPlaylist((v) => !v)}
                aria-label="新建歌单"
                className="rounded p-0.5 text-[#71717A] hover:bg-[#E4E4E7] hover:text-[#09090B]"
                title="新建歌单"
              >
                <Plus className="h-3.5 w-3.5" />
              </button>
            </div>

            {creatingPlaylist && (
              <form onSubmit={handleSubmitNewPlaylist} className="mb-2 flex gap-1 px-1">
                <input
                  autoFocus
                  value={newPlaylistName}
                  onChange={(e) => setNewPlaylistName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Escape") {
                      setCreatingPlaylist(false);
                      setNewPlaylistName("");
                    }
                  }}
                  placeholder="歌单名称..."
                  className="min-w-0 flex-1 rounded-md border border-[#D4D4D8] bg-white px-2 py-1 text-xs outline-none focus:border-[#E11D48]"
                />
                <button
                  type="submit"
                  disabled={creatingSubmitting || !newPlaylistName.trim()}
                  className="rounded-md bg-[#E11D48] px-2 py-1 text-xs font-semibold text-white hover:bg-[#BE123C] disabled:opacity-50"
                >
                  建
                </button>
              </form>
            )}

            <div className="space-y-0.5 overflow-y-auto">
              {playlists.length === 0 ? (
                <div className="px-2.5 py-2 text-xs text-[#A1A1AA]">点击 + 创建你的第一个歌单</div>
              ) : (
                playlists.map((pl) => {
                  const active = nav.kind === "playlist" && nav.id === pl.id;
                  const isRenaming = renamingPlaylistId === pl.id;
                  const isConfirmingDelete = confirmDeleteId === pl.id;

                  if (isRenaming) {
                    return (
                      <form
                        key={pl.id}
                        onSubmit={(e) => void handleSubmitRename(e, pl.id)}
                        className="flex items-center gap-1 px-1 py-0.5"
                      >
                        <input
                          autoFocus
                          value={renameDraft}
                          onChange={(e) => setRenameDraft(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Escape") setRenamingPlaylistId(null);
                          }}
                          className="min-w-0 flex-1 rounded border border-[#E11D48] bg-white px-1.5 py-0.5 text-xs outline-none"
                        />
                        <button
                          type="submit"
                          aria-label="确认重命名"
                          className="rounded p-1 text-[#16A34A] hover:bg-green-50"
                        >
                          <Check className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          aria-label="取消重命名"
                          onClick={() => setRenamingPlaylistId(null)}
                          className="rounded p-1 text-[#71717A] hover:bg-[#E4E4E7]"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      </form>
                    );
                  }

                  return (
                    <div
                      key={pl.id}
                      className={`group flex items-center gap-1 rounded-lg px-2 py-1.5 text-[13px] transition-colors ${
                        active
                          ? "bg-[#E11D48]/10 font-semibold text-[#E11D48]"
                          : "text-[#52525B] hover:bg-[#E4E4E7]/60 hover:text-[#09090B]"
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          setConfirmDeleteId(null);
                          onNavChange({ kind: "playlist", id: pl.id });
                          setLocalFilter("");
                          void onSelectPlaylist(pl.id);
                        }}
                        className="flex min-w-0 flex-1 items-center gap-2 text-left"
                      >
                        <ListMusic className="h-3.5 w-3.5 shrink-0" />
                        <span className="truncate">{pl.name}</span>
                      </button>

                      {isConfirmingDelete ? (
                        <div className="flex shrink-0 items-center gap-1">
                          <button
                            type="button"
                            onClick={() => {
                              setConfirmDeleteId(null);
                              void onDeletePlaylist(pl.id);
                              if (active) onNavChange({ kind: "search" });
                            }}
                            className="rounded bg-red-600 px-1.5 py-0.5 text-[10px] font-semibold text-white hover:bg-red-700"
                          >
                            删
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(null)}
                            className="rounded bg-[#E4E4E7] px-1.5 py-0.5 text-[10px] font-medium text-[#52525B] hover:bg-[#D4D4D8]"
                          >
                            消
                          </button>
                        </div>
                      ) : (
                        <>
                          <span className="shrink-0 text-[10px] text-[#71717A] tabular-nums">
                            {pl.trackCount}
                          </span>
                          <button
                            type="button"
                            aria-label={`重命名歌单 ${pl.name}`}
                            onClick={() => {
                              setConfirmDeleteId(null);
                              setRenamingPlaylistId(pl.id);
                              setRenameDraft(pl.name);
                            }}
                            className="rounded p-0.5 text-[#A1A1AA] opacity-0 transition group-focus-within:opacity-100 group-hover:opacity-100 focus-visible:opacity-100 hover:text-[#09090B]"
                            title="重命名歌单"
                          >
                            <Pencil className="h-3 w-3" />
                          </button>
                          <button
                            type="button"
                            aria-label={`删除歌单 ${pl.name}`}
                            onClick={() => setConfirmDeleteId(pl.id)}
                            className="rounded p-0.5 text-[#A1A1AA] opacity-0 transition group-focus-within:opacity-100 group-hover:opacity-100 focus-visible:opacity-100 hover:text-red-600"
                            title="删除歌单"
                          >
                            <Trash2 className="h-3 w-3" />
                          </button>
                        </>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </aside>

        {/* 方案 B 右侧编辑精选主内容区 */}
        <main className="flex min-h-0 flex-col overflow-y-auto px-7 py-5">
          {nav.kind === "search" && (
            <div className="mx-auto flex w-full max-w-5xl flex-col gap-5">
              {/* 顶部搜索行 */}
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (isComposingRef.current) return;
                  submitSearch();
                }}
                className="flex items-center gap-2.5"
              >
                <div className="relative flex-1">
                  <Search className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-[#71717A]" />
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
                    placeholder="搜索歌曲、歌手或专辑（如：周杰伦 / 晴天）..."
                    className="w-full rounded-xl border border-[#E4E4E7] bg-white py-2.5 pr-4 pl-10 text-sm text-[#09090B] shadow-xs outline-none transition focus:border-[#E11D48] focus:ring-2 focus:ring-[#E11D48]/15"
                  />
                </div>
                {searching && (!keyword.trim() || keyword.trim() === (searchingKeyword || "")) ? (
                  <button
                    key="player-stop-btn"
                    type="button"
                    onClick={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      onCancelSearch();
                    }}
                    className="inline-flex shrink-0 items-center gap-1.5 rounded-xl bg-[#18181B] px-5 py-2.5 text-sm font-semibold text-white shadow-xs transition active:scale-[0.97] hover:bg-[#27272A]"
                  >
                    <Loader2 className="h-4 w-4 animate-spin" />
                    <span>停止搜索</span>
                  </button>
                ) : (
                  <button
                    key="player-search-btn"
                    type="submit"
                    className="inline-flex shrink-0 items-center gap-1.5 rounded-xl bg-[#E11D48] px-5 py-2.5 text-sm font-semibold text-white shadow-xs transition active:scale-[0.97] hover:bg-[#BE123C]"
                  >
                    <Search className="h-4 w-4" />
                    <span>搜索</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={onToggleLyricsDrawer}
                  className="shrink-0 rounded-xl border border-[#E4E4E7] bg-white px-3.5 py-2.5 text-xs font-semibold text-[#09090B] transition active:scale-[0.97] hover:bg-[#F4F4F5]"
                >
                  歌词抽屉
                </button>
              </form>
              {statusMessage && statusMessage !== "就绪" && (
                <div className="-mt-2 flex items-center gap-2 text-xs text-[#52525B]">
                  {searching && <Loader2 className="h-3.5 w-3.5 animate-spin text-[#E11D48]" />}
                  <span>{statusMessage}</span>
                </div>
              )}

              {/* 歌手 Hero 横幅卡片 */}
              {topArtist && (
                <div className="flex items-center justify-between gap-4 rounded-2xl border border-[#E4E4E7] bg-white p-5 shadow-xs">
                  <div className="flex min-w-0 items-center gap-4">
                    <div className="flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl bg-[#18181B] text-xl font-extrabold text-white">
                      {topArtist.name.slice(0, 1)}
                    </div>
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <h2 className="truncate text-lg font-extrabold tracking-tight text-[#09090B]">
                          {topArtist.name}
                        </h2>
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedArtist("");
                            setSelectedAlbumKey("");
                            setSearchTab("artists");
                          }}
                          className="shrink-0 rounded-full bg-[#E11D48]/10 px-2.5 py-0.5 text-[11px] font-semibold text-[#E11D48] transition hover:bg-[#E11D48]/18 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E11D48]"
                          title="查看全部匹配歌手"
                        >
                          歌手精选
                        </button>
                      </div>
                      <p className="mt-0.5 text-xs text-[#52525B]">
                        聚合搜索共找到 {searchResults.length} 首曲目 · {artistGroups.length} 位歌手 · 双击即可边下边播
                      </p>
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <button
                      type="button"
                      disabled={searchResults.length === 0}
                      onClick={() => {
                        const list = pickPlayableList(searchResults);
                        if (list[0]) onPlayTrack(list[0], list);
                      }}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-[#E11D48] px-4 py-2 text-xs font-semibold text-white transition active:scale-[0.97] hover:bg-[#BE123C] disabled:opacity-45"
                    >
                      <Play className="h-3.5 w-3.5 fill-white" />
                      播放全部
                    </button>
                  </div>
                </div>
              )}

              {/* 方案 B 分栏页签：单曲 / 歌手 / 专辑 */}
              <div role="tablist" aria-label="搜索结果分类" className="flex items-center gap-6 border-b border-[#E4E4E7]">
                {(
                  [
                    ["songs", `单曲 (${searchResults.length})`],
                    ["artists", `歌手 (${artistGroups.length})`],
                    ["albums", `专辑 (${albumGroups.length})`],
                  ] as const
                ).map(([tab, label]) => (
                  <button
                    key={tab}
                    role="tab"
                    aria-selected={searchTab === tab}
                    type="button"
                    onClick={() => {
                      if (tab === "artists" && searchTab === "artists" && selectedArtist) {
                        setSelectedArtist("");
                      } else if (tab === "albums" && searchTab === "albums" && selectedAlbumKey) {
                        setSelectedAlbumKey("");
                      }
                      setSearchTab(tab);
                    }}
                    className={`border-b-2 pb-2.5 text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E11D48] ${
                      searchTab === tab
                        ? "border-[#E11D48] text-[#E11D48]"
                        : "border-transparent text-[#71717A] hover:text-[#09090B]"
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>

              {searchTab === "songs" &&
                renderTrackList(
                  searchResults,
                  "输入歌名或歌手名开始搜索（支持酷我 / 网易云 / 酷狗 / QQ / 音乐库）"
                )}

              {searchTab === "artists" &&
                (artistGroups.length === 0 ? (
                  <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-[#E4E4E7] bg-white py-14 text-center text-sm text-[#52525B]">
                    暂无歌手分组，请先搜索曲目
                  </div>
                ) : activeArtistGroup ? (
                  <div className="flex flex-col gap-3">
                    <div className="flex items-center justify-between gap-4 rounded-xl border border-[#E4E4E7] bg-white px-4 py-3 shadow-2xs">
                      <div className="flex min-w-0 items-center gap-3">
                        <button
                          type="button"
                          onClick={() => setSelectedArtist("")}
                          className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-[#E4E4E7] bg-[#FAFAFA] px-3 py-1.5 text-xs font-semibold text-[#3F3F46] transition active:scale-[0.97] hover:border-[#D4D4D8] hover:bg-[#F4F4F5] hover:text-[#09090B] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E11D48]"
                        >
                          <ArrowLeft className="h-3.5 w-3.5" />
                          <span>返回歌手列表</span>
                        </button>
                        <span className="h-5 w-px shrink-0 bg-[#E4E4E7]" />
                        <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[#F4F4F5] text-[#18181B]">
                          <User className="h-4 w-4" />
                        </div>
                        <div className="min-w-0">
                          <div className="truncate text-sm font-bold text-[#09090B]">
                            {activeArtistGroup.name}
                          </div>
                          <div className="text-xs text-[#71717A] tabular-nums">
                            共 {activeArtistGroup.count} 首匹配曲目
                          </div>
                        </div>
                      </div>
                      <button
                        type="button"
                        disabled={activeArtistGroup.tracks.length === 0}
                        onClick={() => {
                          const list = pickPlayableList(activeArtistGroup.tracks);
                          if (list[0]) onPlayTrack(list[0], list);
                        }}
                        className="inline-flex shrink-0 items-center gap-1.5 rounded-xl bg-[#E11D48] px-3.5 py-2 text-xs font-semibold text-white transition active:scale-[0.97] hover:bg-[#BE123C] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E11D48] disabled:opacity-45"
                      >
                        <Play className="h-3.5 w-3.5 fill-white" />
                        播放全部
                      </button>
                    </div>
                    {renderTrackList(activeArtistGroup.tracks, "该歌手暂无匹配曲目")}
                  </div>
                ) : (
                  <div className="grid grid-cols-2 gap-3 lg:grid-cols-3">
                    {artistGroups.map((a) => (
                      <button
                        key={a.name}
                        type="button"
                        onClick={() => setSelectedArtist(a.name)}
                        className="group flex items-center gap-3 rounded-xl border border-[#E4E4E7] bg-white p-4 text-left transition active:scale-[0.985] hover:border-[#E11D48]/45 hover:shadow-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E11D48]"
                      >
                        <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[#F4F4F5] text-sm font-bold text-[#18181B] transition-colors group-hover:bg-[#E11D48]/10 group-hover:text-[#E11D48]">
                          <User className="h-5 w-5" />
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-sm font-bold text-[#09090B]">{a.name}</div>
                          <div className="text-xs text-[#71717A] tabular-nums">{a.count} 首匹配曲目</div>
                        </div>
                        <ChevronRight className="h-4 w-4 shrink-0 text-[#A1A1AA] transition-transform group-hover:translate-x-0.5 group-hover:text-[#E11D48]" />
                      </button>
                    ))}
                  </div>
                ))}

              {searchTab === "albums" &&
                (albumGroups.length === 0 ? (
                  <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-[#E4E4E7] bg-white py-14 text-center text-sm text-[#52525B]">
                    暂无专辑分组，请先搜索曲目
                  </div>
                ) : activeAlbumGroup ? (
                  <div className="flex flex-col gap-3">
                    <div className="flex items-center justify-between gap-4 rounded-xl border border-[#E4E4E7] bg-white px-4 py-3 shadow-2xs">
                      <div className="flex min-w-0 items-center gap-3">
                        <button
                          type="button"
                          onClick={() => setSelectedAlbumKey("")}
                          className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-[#E4E4E7] bg-[#FAFAFA] px-3 py-1.5 text-xs font-semibold text-[#3F3F46] transition active:scale-[0.97] hover:border-[#D4D4D8] hover:bg-[#F4F4F5] hover:text-[#09090B] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E11D48]"
                        >
                          <ArrowLeft className="h-3.5 w-3.5" />
                          <span>返回专辑列表</span>
                        </button>
                        <span className="h-5 w-px shrink-0 bg-[#E4E4E7]" />
                        <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#E11D48]/10 text-[#E11D48]">
                          <Disc3 className="h-4 w-4" />
                        </div>
                        <div className="min-w-0">
                          <div className="truncate text-sm font-bold text-[#09090B]">
                            {activeAlbumGroup.name}
                          </div>
                          <div className="truncate text-xs text-[#71717A] tabular-nums">
                            {activeAlbumGroup.artist} · 共 {activeAlbumGroup.tracks.length} 首曲目
                          </div>
                        </div>
                      </div>
                      <button
                        type="button"
                        disabled={activeAlbumGroup.tracks.length === 0}
                        onClick={() => {
                          const list = pickPlayableList(activeAlbumGroup.tracks);
                          if (list[0]) onPlayTrack(list[0], list);
                        }}
                        className="inline-flex shrink-0 items-center gap-1.5 rounded-xl bg-[#E11D48] px-3.5 py-2 text-xs font-semibold text-white transition active:scale-[0.97] hover:bg-[#BE123C] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E11D48] disabled:opacity-45"
                      >
                        <Play className="h-3.5 w-3.5 fill-white" />
                        播放全部
                      </button>
                    </div>
                    {renderTrackList(activeAlbumGroup.tracks, "该专辑暂无匹配曲目")}
                  </div>
                ) : (
                  <div className="grid grid-cols-2 gap-3 lg:grid-cols-3">
                    {albumGroups.map((alb) => (
                      <button
                        key={alb.key}
                        type="button"
                        onClick={() => setSelectedAlbumKey(alb.key)}
                        className="group flex items-center gap-3 rounded-xl border border-[#E4E4E7] bg-white p-4 text-left transition active:scale-[0.985] hover:border-[#E11D48]/45 hover:shadow-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E11D48]"
                      >
                        <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-[#F4F4F5] text-[#52525B] transition-colors group-hover:bg-[#E11D48]/10 group-hover:text-[#E11D48]">
                          <Disc3 className="h-5 w-5" />
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-sm font-bold text-[#09090B]">{alb.name}</div>
                          <div className="mt-0.5 truncate text-xs text-[#71717A] tabular-nums">
                            {alb.artist} · {alb.tracks.length} 首
                          </div>
                        </div>
                        <ChevronRight className="h-4 w-4 shrink-0 text-[#A1A1AA] transition-transform group-hover:translate-x-0.5 group-hover:text-[#E11D48]" />
                      </button>
                    ))}
                  </div>
                ))}
            </div>
          )}

          {nav.kind !== "search" && (
            <div className="mx-auto flex w-full max-w-5xl flex-col gap-4">
              <div className="flex items-end justify-between border-b border-[#E4E4E7] pb-4">
                <div>
                  <h1 className="text-2xl font-extrabold tracking-tight text-[#09090B]">
                    {nav.kind === "favorites" && "喜欢的音乐"}
                    {nav.kind === "cached" && "已缓存"}
                    {nav.kind === "downloaded" && "已下载"}
                    {nav.kind === "recent" && "最近播放"}
                    {nav.kind === "playlist" && (activePlaylist?.name || "自建歌单")}
                  </h1>
                  <p className="mt-1 text-xs text-[#71717A]">
                    {nav.kind === "favorites" && `共收藏 ${favorites.length} 首歌曲（持久化存储在本地 SQLite）`}
                    {nav.kind === "cached" && `共 ${cachedFiles.length} 首试听缓存音频`}
                    {nav.kind === "downloaded" && `共 ${downloadedFiles.length} 首本地已下载无损/音频文件`}
                    {nav.kind === "recent" && `最近播放过的 ${recentPlays.length} 首曲目`}
                    {nav.kind === "playlist" && `自建歌单 · 共 ${activePlaylistTracks.length} 首曲目`}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <input
                    value={localFilter}
                    onChange={(e) => setLocalFilter(e.target.value)}
                    placeholder="在列表中筛选..."
                    className="w-48 rounded-lg border border-[#E4E4E7] bg-white px-3 py-1.5 text-xs outline-none focus:border-[#E11D48]"
                  />
                  <button
                    type="button"
                    disabled={nonSearchVisibleList.length === 0}
                    onClick={() => {
                      const list = pickPlayableList(nonSearchVisibleList);
                      if (list[0]) onPlayTrack(list[0], list);
                    }}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-[#E11D48] px-3.5 py-1.5 text-xs font-semibold text-white transition active:scale-[0.97] hover:bg-[#BE123C] disabled:opacity-45"
                  >
                    <Play className="h-3.5 w-3.5 fill-white" />
                    播放全部
                  </button>
                </div>
              </div>

              {nav.kind === "favorites" &&
                renderTrackList(
                  nonSearchRawList,
                  "还没有喜欢的音乐，点击歌曲右侧红心即可收藏",
                  { applyLocalFilter: true }
                )}
              {nav.kind === "recent" &&
                renderTrackList(nonSearchRawList, "还没有播放记录", { applyLocalFilter: true })}
              {nav.kind === "cached" &&
                renderTrackList(
                  nonSearchRawList,
                  "试听缓存目录暂无音频，边下边播后将自动出现在这里",
                  { applyLocalFilter: true }
                )}
              {nav.kind === "downloaded" &&
                renderTrackList(
                  nonSearchRawList,
                  "下载目录暂无音频，去搜索或工作台下载无损曲目吧",
                  { applyLocalFilter: true }
                )}
              {nav.kind === "playlist" &&
                renderTrackList(
                  nonSearchRawList,
                  "这个歌单还是空的，点击歌曲右侧 + 即可加入",
                  { playlistId: nav.id, applyLocalFilter: true, loading: playlistLoading }
                )}
            </div>
          )}
        </main>
      </div>
    );
  }
);

PlayerMode.displayName = "PlayerMode";
