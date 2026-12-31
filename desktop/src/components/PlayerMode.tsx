import React, { useMemo, useState } from "react";
import {
  Disc3,
  Download,
  FolderOpen,
  Heart,
  ListMusic,
  Loader2,
  Music,
  Play,
  Plus,
  Search,
  Sparkles,
  Trash2,
  User,
} from "lucide-react";
import type { Playlist, TrackItem } from "../mygo";
import {
  type LocalAudioFile,
  type SearchTrack,
  localFileToSearchTrack,
  makeTrackKey,
  storeItemToSearchTrack,
} from "../types/music";

type PlayerNav =
  | { kind: "search" }
  | { kind: "recent" }
  | { kind: "favorites" }
  | { kind: "cached" }
  | { kind: "downloaded" }
  | { kind: "playlist"; id: number };

interface PlayerModeProps {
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
  cachedFiles: LocalAudioFile[];
  downloadedFiles: LocalAudioFile[];
  currentTrackKey: string;
  onPlayTrack: (track: SearchTrack, queue?: SearchTrack[]) => void;
  onToggleFavorite: (track: SearchTrack) => void;
  onOpenAddToPlaylist: (track: SearchTrack) => void;
  onCreatePlaylist: (name: string) => Promise<void>;
  onDeletePlaylist: (id: number) => Promise<void>;
  onSelectPlaylist: (id: number) => Promise<void>;
  onRemoveFromPlaylist: (playlistId: number, trackKey: string) => Promise<void>;
  onDownloadTrack: (track: SearchTrack) => void;
  onRevealPath: (path: string) => void;
  onToggleLyricsDrawer: () => void;
  statusMessage?: string;
}

export const PlayerMode: React.FC<PlayerModeProps> = ({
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
  cachedFiles,
  downloadedFiles,
  currentTrackKey,
  onPlayTrack,
  onToggleFavorite,
  onOpenAddToPlaylist,
  onCreatePlaylist,
  onDeletePlaylist,
  onSelectPlaylist,
  onRemoveFromPlaylist,
  onDownloadTrack,
  onRevealPath,
  onToggleLyricsDrawer,
  statusMessage,
}) => {
  const [nav, setNav] = useState<PlayerNav>({ kind: "search" });
  const [searchTab, setSearchTab] = useState<"songs" | "artists" | "albums">("songs");
  const [selectedArtist, setSelectedArtist] = useState<string>("");
  const [creatingPlaylist, setCreatingPlaylist] = useState(false);
  const [newPlaylistName, setNewPlaylistName] = useState("");
  const [localFilter, setLocalFilter] = useState("");

  // 聚合歌手与专辑（供方案 B 的「单曲 / 歌手 / 专辑」分栏页签使用）
  const artistGroups = useMemo(() => {
    const map = new Map<string, SearchTrack[]>();
    for (const item of searchResults) {
      const a = item.artist?.trim() || "未知歌手";
      const list = map.get(a) || [];
      list.push(item);
      map.set(a, list);
    }
    return Array.from(map.entries())
      .map(([name, tracks]) => ({ name, tracks, count: tracks.length }))
      .sort((a, b) => b.count - a.count);
  }, [searchResults]);

  const albumGroups = useMemo(() => {
    const map = new Map<string, { artist: string; tracks: SearchTrack[] }>();
    for (const item of searchResults) {
      const alb = item.album?.trim() || "单曲 / 未分专辑";
      const cur = map.get(alb) || { artist: item.artist, tracks: [] };
      cur.tracks.push(item);
      map.set(alb, cur);
    }
    return Array.from(map.entries()).map(([name, v]) => ({
      name,
      artist: v.artist,
      tracks: v.tracks,
    }));
  }, [searchResults]);

  const filteredSongs = useMemo(() => {
    if (!selectedArtist) return searchResults;
    return searchResults.filter((s) => s.artist === selectedArtist);
  }, [searchResults, selectedArtist]);

  const topArtist = artistGroups[0];

  const handleSubmitNewPlaylist = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newPlaylistName.trim();
    if (!trimmed) return;
    await onCreatePlaylist(trimmed);
    setNewPlaylistName("");
    setCreatingPlaylist(false);
  };

  const renderTrackList = (
    tracks: SearchTrack[],
    emptyText: string,
    opts?: { playlistId?: number; showReveal?: boolean }
  ) => {
    const q = localFilter.trim().toLowerCase();
    const visible = q
      ? tracks.filter(
          (t) =>
            t.name.toLowerCase().includes(q) ||
            t.artist.toLowerCase().includes(q) ||
            t.album.toLowerCase().includes(q)
        )
      : tracks;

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
        <div className="grid grid-cols-[36px_minmax(0,1.6fr)_minmax(0,1fr)_minmax(0,1fr)_64px_116px] items-center gap-2 border-b border-[#E4E4E7] bg-[#F4F4F5]/70 px-4 py-2.5 text-[11px] font-semibold tracking-wide text-[#52525B] uppercase">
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
            return (
              <div
                key={`${key}-${idx}`}
                onDoubleClick={() => onPlayTrack(t, visible)}
                className={`group grid cursor-pointer grid-cols-[36px_minmax(0,1.6fr)_minmax(0,1fr)_minmax(0,1fr)_64px_116px] items-center gap-2 px-4 py-2.5 text-[13px] transition-colors ${
                  isPlaying ? "bg-[#E11D48]/[0.07]" : "hover:bg-[#F4F4F5]/70"
                }`}
              >
                <span className="text-xs font-medium text-[#71717A]">
                  {isPlaying ? (
                    <Play className="h-3.5 w-3.5 fill-[#E11D48] text-[#E11D48]" />
                  ) : (
                    idx + 1
                  )}
                </span>
                <div className="min-w-0">
                  <div className={`truncate font-semibold ${isPlaying ? "text-[#E11D48]" : "text-[#09090B]"}`}>
                    {t.name}
                  </div>
                  <div className="truncate text-[11px] text-[#71717A]">
                    {t.srcName || t.src} {t.sizetext ? `· ${t.sizetext}` : ""}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setNav({ kind: "search" });
                    setSelectedArtist("");
                    onKeywordChange(t.artist);
                    onSearch(t.artist);
                  }}
                  className="truncate text-left text-xs text-[#52525B] hover:text-[#E11D48]"
                  title={`搜索歌手：${t.artist}`}
                >
                  {t.artist}
                </button>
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
                      onPlayTrack(t, visible);
                    }}
                    className="rounded-md p-1.5 text-[#52525B] hover:bg-[#E4E4E7]/70 hover:text-[#09090B]"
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
                    className={`rounded-md p-1.5 transition-colors ${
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
                    className="rounded-md p-1.5 text-[#71717A] hover:bg-[#E4E4E7]/70 hover:text-[#09090B]"
                    title="加入自建歌单"
                  >
                    <Plus className="h-3.5 w-3.5" />
                  </button>
                  {opts?.showReveal && t.localPath ? (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onRevealPath(t.localPath!);
                      }}
                      className="rounded-md p-1.5 text-[#71717A] hover:bg-[#E4E4E7]/70 hover:text-[#09090B]"
                      title="在文件管理器中定位"
                    >
                      <FolderOpen className="h-3.5 w-3.5" />
                    </button>
                  ) : opts?.playlistId ? (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onRemoveFromPlaylist(opts.playlistId!, key);
                      }}
                      className="rounded-md p-1.5 text-[#71717A] hover:bg-red-50 hover:text-red-600"
                      title="从歌单移除"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onDownloadTrack(t);
                      }}
                      className="rounded-md p-1.5 text-[#71717A] hover:bg-[#E4E4E7]/70 hover:text-[#09090B]"
                      title="下载无损"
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
              setNav({ kind: "search" });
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
              setNav({ kind: "recent" });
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
            <span className="ml-auto rounded-full bg-white px-1.5 py-0.5 text-[10px] font-semibold text-[#71717A] border border-[#E4E4E7]">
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
              setNav({ kind: "favorites" });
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
            <span className="ml-auto rounded-full bg-white px-1.5 py-0.5 text-[10px] font-semibold text-[#71717A] border border-[#E4E4E7]">
              {favorites.length}
            </span>
          </button>

          <button
            type="button"
            onClick={() => {
              setNav({ kind: "cached" });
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
            <span className="ml-auto rounded-full bg-white px-1.5 py-0.5 text-[10px] font-semibold text-[#71717A] border border-[#E4E4E7]">
              {cachedFiles.length}
            </span>
          </button>

          <button
            type="button"
            onClick={() => {
              setNav({ kind: "downloaded" });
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
            <span className="ml-auto rounded-full bg-white px-1.5 py-0.5 text-[10px] font-semibold text-[#71717A] border border-[#E4E4E7]">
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
                placeholder="歌单名称..."
                className="min-w-0 flex-1 rounded-md border border-[#D4D4D8] bg-white px-2 py-1 text-xs outline-none focus:border-[#E11D48]"
              />
              <button
                type="submit"
                className="rounded-md bg-[#E11D48] px-2 py-1 text-xs font-semibold text-white hover:bg-[#BE123C]"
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
                return (
                  <div
                    key={pl.id}
                    onClick={() => {
                      setNav({ kind: "playlist", id: pl.id });
                      setLocalFilter("");
                      void onSelectPlaylist(pl.id);
                    }}
                    className={`group flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-[13px] transition-colors ${
                      active
                        ? "bg-[#E11D48]/10 font-semibold text-[#E11D48]"
                        : "text-[#52525B] hover:bg-[#E4E4E7]/60 hover:text-[#09090B]"
                    }`}
                  >
                    <ListMusic className="h-3.5 w-3.5 shrink-0" />
                    <span className="truncate">{pl.name}</span>
                    <span className="ml-auto text-[10px] text-[#71717A]">{pl.trackCount}</span>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        void onDeletePlaylist(pl.id);
                        if (active) setNav({ kind: "search" });
                      }}
                      className="hidden rounded p-0.5 text-[#A1A1AA] hover:text-red-600 group-hover:inline-flex"
                      title="删除歌单"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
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
                setSelectedArtist("");
                onSearch();
              }}
              className="flex items-center gap-2.5"
            >
              <div className="relative flex-1">
                <Search className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-[#71717A]" />
                <input
                  value={keyword}
                  onChange={(e) => onKeywordChange(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                      e.preventDefault();
                      setSelectedArtist("");
                      onSearch();
                    }
                  }}
                  placeholder="搜索歌曲、歌手或专辑（聚合多音源无损）..."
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
                  className="inline-flex items-center gap-1.5 rounded-xl bg-[#18181B] px-5 py-2.5 text-sm font-semibold text-white shadow-xs transition hover:bg-[#27272A]"
                >
                  <Loader2 className="h-4 w-4 animate-spin" />
                  <span>停止搜索</span>
                </button>
              ) : (
                <button
                  key="player-search-btn"
                  type="submit"
                  className="inline-flex items-center gap-1.5 rounded-xl bg-[#E11D48] px-5 py-2.5 text-sm font-semibold text-white shadow-xs transition hover:bg-[#BE123C]"
                >
                  <Search className="h-4 w-4" />
                  <span>搜索</span>
                </button>
              )}
              <button
                type="button"
                onClick={onToggleLyricsDrawer}
                className="rounded-xl border border-[#E4E4E7] bg-white px-3.5 py-2.5 text-xs font-semibold text-[#09090B] hover:bg-[#F4F4F5]"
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
                <div className="flex items-center gap-4">
                  <div className="flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl bg-[#18181B] text-xl font-extrabold text-white">
                    {topArtist.name.slice(0, 1)}
                  </div>
                  <div>
                    <div className="flex items-center gap-2">
                      <h2 className="text-lg font-extrabold tracking-tight text-[#09090B]">
                        {selectedArtist || topArtist.name}
                      </h2>
                      <span className="rounded-full bg-[#E11D48]/10 px-2.5 py-0.5 text-[11px] font-semibold text-[#E11D48]">
                        歌手精选
                      </span>
                    </div>
                    <p className="mt-0.5 text-xs text-[#52525B]">
                      聚合搜索共找到 {searchResults.length} 首曲目 · {artistGroups.length} 位歌手 · 双击即可边下边播
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => filteredSongs[0] && onPlayTrack(filteredSongs[0], filteredSongs)}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-[#E11D48] px-4 py-2 text-xs font-semibold text-white hover:bg-[#BE123C]"
                  >
                    <Play className="h-3.5 w-3.5 fill-white" />
                    播放全部
                  </button>
                  {selectedArtist && (
                    <button
                      type="button"
                      onClick={() => setSelectedArtist("")}
                      className="rounded-xl border border-[#E4E4E7] bg-white px-3 py-2 text-xs font-semibold text-[#52525B] hover:bg-[#F4F4F5]"
                    >
                      查看全部歌手
                    </button>
                  )}
                </div>
              </div>
            )}

            {/* 方案 B 分栏页签：单曲 / 歌手 / 专辑 */}
            <div className="flex items-center gap-6 border-b border-[#E4E4E7]">
              {(
                [
                  ["songs", `单曲 (${filteredSongs.length})`],
                  ["artists", `歌手 (${artistGroups.length})`],
                  ["albums", `专辑 (${albumGroups.length})`],
                ] as const
              ).map(([tab, label]) => (
                <button
                  key={tab}
                  type="button"
                  onClick={() => setSearchTab(tab)}
                  className={`border-b-2 pb-2.5 text-xs font-semibold transition-colors ${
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
                filteredSongs,
                "输入歌名或歌手名开始搜索（支持酷我 / 网易云 / 酷狗 / QQ / 咪咕 / 音乐库）"
              )}

            {searchTab === "artists" && (
              <div className="grid grid-cols-3 gap-3">
                {artistGroups.map((a) => (
                  <button
                    key={a.name}
                    type="button"
                    onClick={() => {
                      setSelectedArtist(a.name);
                      setSearchTab("songs");
                    }}
                    className="flex items-center gap-3 rounded-xl border border-[#E4E4E7] bg-white p-4 text-left transition hover:border-[#E11D48]/40 hover:shadow-xs"
                  >
                    <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[#F4F4F5] text-sm font-bold text-[#18181B]">
                      <User className="h-5 w-5" />
                    </div>
                    <div className="min-w-0">
                      <div className="truncate text-sm font-bold text-[#09090B]">{a.name}</div>
                      <div className="text-xs text-[#71717A]">{a.count} 首匹配曲目</div>
                    </div>
                  </button>
                ))}
              </div>
            )}

            {searchTab === "albums" && (
              <div className="grid grid-cols-3 gap-3">
                {albumGroups.map((alb) => (
                  <div
                    key={alb.name}
                    onClick={() => alb.tracks[0] && onPlayTrack(alb.tracks[0], alb.tracks)}
                    className="cursor-pointer rounded-xl border border-[#E4E4E7] bg-white p-4 transition hover:border-[#E11D48]/40 hover:shadow-xs"
                  >
                    <div className="truncate text-sm font-bold text-[#09090B]">{alb.name}</div>
                    <div className="mt-1 truncate text-xs text-[#71717A]">
                      {alb.artist} · {alb.tracks.length} 首
                    </div>
                  </div>
                ))}
              </div>
            )}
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
                  onClick={() => {
                    const list =
                      nav.kind === "favorites"
                        ? favorites.map(storeItemToSearchTrack)
                        : nav.kind === "recent"
                          ? recentPlays.map(storeItemToSearchTrack)
                          : nav.kind === "cached"
                            ? cachedFiles.map((f) => localFileToSearchTrack(f, "已缓存"))
                            : nav.kind === "downloaded"
                              ? downloadedFiles.map((f) => localFileToSearchTrack(f, "已下载"))
                              : activePlaylistTracks.map(storeItemToSearchTrack);
                    if (list[0]) onPlayTrack(list[0], list);
                  }}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[#E11D48] px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-[#BE123C]"
                >
                  <Play className="h-3.5 w-3.5 fill-white" />
                  播放全部
                </button>
              </div>
            </div>

            {nav.kind === "favorites" &&
              renderTrackList(favorites.map(storeItemToSearchTrack), "还没有喜欢的音乐，点击歌曲右侧红心即可收藏")}
            {nav.kind === "recent" &&
              renderTrackList(recentPlays.map(storeItemToSearchTrack), "还没有播放记录")}
            {nav.kind === "cached" &&
              renderTrackList(
                cachedFiles.map((f) => localFileToSearchTrack(f, "已缓存")),
                "试听缓存目录暂无音频，边下边播后将自动出现在这里",
                { showReveal: true }
              )}
            {nav.kind === "downloaded" &&
              renderTrackList(
                downloadedFiles.map((f) => localFileToSearchTrack(f, "已下载")),
                "下载目录暂无音频，去搜索或工作台下载无损曲目吧",
                { showReveal: true }
              )}
            {nav.kind === "playlist" &&
              renderTrackList(
                activePlaylistTracks.map(storeItemToSearchTrack),
                "这个歌单还是空的，点击歌曲右侧 + 即可加入",
                { playlistId: nav.id }
              )}
          </div>
        )}
      </main>
    </div>
  );
};
