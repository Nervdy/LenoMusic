import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeftRight,
  Download,
  FileUp,
  Info,
  Library,
  ListMusic,
  Pause,
  Play,
  Repeat,
  Repeat1,
  Settings,
  Shuffle,
  SkipBack,
  SkipForward,
  Volume2,
  X,
} from "lucide-react";
import {
  AppService,
  MusicStoreService,
  type Playlist,
  type RuntimeStatus,
  type TrackItem,
} from "./mygo";
import { SidecarClient } from "./api/sidecar";
import { PlayerMode } from "./components/PlayerMode";
import { WorkbenchMode } from "./components/WorkbenchMode";
import { Modals, type ActiveModal } from "./components/Modals";
import {
  type AppMode,
  type DownloadTask,
  type HistoryItem,
  type LocalAudioFile,
  type LoopMode,
  type LyricLine,
  type SearchTrack,
  type SidecarSettings,
  type SourceInfo,
  formatSec,
  makeTrackKey,
  parseLrc,
  searchTrackToStoreItem,
} from "./types/music";

const DEFAULT_SETTINGS: SidecarSettings = {
  workers: 4,
  lyric: true,
  limit: 20,
  sources: ["kuwo", "netease", "kugou", "qq", "migu", "yinyueku"],
  sourcesSet: false,
  volume: 100,
  loop: 1,
  outdir: "",
  fmt: "",
  cachedir: "",
  nameorder: "name_artist",
  fontscale: 100,
  lyricmode: "both",
  cover: true,
  embed: false,
  pathTpl: "",
  nameTpl: "",
  conflict: "skip",
};

function isSameRuntime(a: RuntimeStatus | null, b: RuntimeStatus | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.started === b.started &&
    a.sidecarUrl === b.sidecarUrl &&
    a.sidecarToken === b.sidecarToken &&
    a.mediaBaseUrl === b.mediaBaseUrl &&
    a.pluginOk === b.pluginOk &&
    a.pluginStatus === b.pluginStatus &&
    a.sourcesCount === b.sourcesCount &&
    a.lastError === b.lastError
  );
}

export function App() {
  const [runtime, setRuntime] = useState<RuntimeStatus | null>(null);
  const client = useMemo(
    () => (runtime?.started ? new SidecarClient(runtime) : null),
    [runtime?.started, runtime?.sidecarToken, runtime?.mediaBaseUrl]
  );

  const [mode, setMode] = useState<AppMode>("player");
  const [modal, setModal] = useState<ActiveModal>(null);
  const [toast, setToast] = useState<string>("");

  // 搜索与音源状态（双模式共享）
  const searchAbortRef = useRef<AbortController | null>(null);
  const [keyword, setKeyword] = useState("周杰伦");
  const [searching, setSearching] = useState(false);
  const [searchingKeyword, setSearchingKeyword] = useState("");
  const [probing, setProbing] = useState(false);
  const [searchResults, setSearchResults] = useState<SearchTrack[]>([]);
  const [sources, setSources] = useState<SourceInfo[]>([]);
  const [selectedSources, setSelectedSources] = useState<string[]>([
    "kuwo",
    "netease",
    "kugou",
    "qq",
    "migu",
    "yinyueku",
  ]);
  const [limit, setLimit] = useState(20);
  const [wantLyric, setWantLyric] = useState(true);
  const [statusMessage, setStatusMessage] = useState("就绪");

  // 本地配置、已缓存、已下载、历史与任务队列
  const [settings, setSettings] = useState<SidecarSettings>(DEFAULT_SETTINGS);
  const [cachedFiles, setCachedFiles] = useState<LocalAudioFile[]>([]);
  const [downloadedFiles, setDownloadedFiles] = useState<LocalAudioFile[]>([]);
  const [history, setHistory] = useState<HistoryItem[]>([]);
  const [tasks, setTasks] = useState<DownloadTask[]>([]);

  // SQLite 收藏、自建歌单、最近播放
  const [favorites, setFavorites] = useState<TrackItem[]>([]);
  const [recentPlays, setRecentPlays] = useState<TrackItem[]>([]);
  const [playlists, setPlaylists] = useState<Playlist[]>([]);
  const [activePlaylistTracks, setActivePlaylistTracks] = useState<TrackItem[]>([]);

  // 全局共享播放状态
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [queue, setQueue] = useState<SearchTrack[]>([]);
  const [currentTrack, setCurrentTrack] = useState<SearchTrack | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [volume, setVolume] = useState(100);
  const [loopMode, setLoopMode] = useState<LoopMode>("list");
  const [lyrics, setLyrics] = useState<LyricLine[]>([]);
  const [showLyrics, setShowLyrics] = useState(false);
  const [showQueue, setShowQueue] = useState(false);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    setTimeout(() => setToast((cur) => (cur === msg ? "" : cur)), 2800);
  }, []);

  const favoriteKeys = useMemo(
    () => new Set(favorites.map((f) => f.trackKey || makeTrackKey(f))),
    [favorites]
  );

  const refreshStore = useCallback(async () => {
    try {
      const [favs, rec, pls] = await Promise.all([
        MusicStoreService.listFavorites(),
        MusicStoreService.listRecent(),
        MusicStoreService.listPlaylists(),
      ]);
      setFavorites(favs || []);
      setRecentPlays(rec || []);
      setPlaylists(pls || []);
    } catch {
      // 非 MyGo 预览环境下静默跳过
    }
  }, []);

  const refreshLocalFiles = useCallback(
    async (c?: SidecarClient | null, outdirOverride?: string) => {
      const activeClient = c ?? client;
      if (!activeClient) return;
      try {
        const res = await activeClient.getLocalFiles(outdirOverride);
        setDownloadedFiles(res.downloaded || []);
        setCachedFiles(res.cached || []);
        setHistory(res.history || []);
      } catch {
        // ignore
      }
    },
    [client]
  );

  // 初始化连接 MyGo + Leno Sidecar（仅挂载时执行一次，避免因 client/refreshLocalFiles 变化陷入死循环）
  useEffect(() => {
    let alive = true;
    const updateRuntimeIfChanged = (rt: RuntimeStatus) => {
      setRuntime((prev) => (isSameRuntime(prev, rt) ? prev : rt));
    };
    async function boot() {
      try {
        const [rt, savedMode] = await Promise.all([
          AppService.getRuntimeInfo(),
          MusicStoreService.getPref("app_mode", "player"),
        ]);
        if (!alive) return;
        updateRuntimeIfChanged(rt);
        if (savedMode === "player" || savedMode === "workbench") {
          setMode(savedMode);
        }
        await refreshStore();
        if (rt.started) {
          const c = new SidecarClient(rt);
          const [srcRes, setRes] = await Promise.all([c.getSources(), c.getSettings()]);
          if (!alive) return;
          setSources(srcRes.sources || []);
          setSettings(setRes.settings);
          setLimit(setRes.settings.limit || 20);
          setWantLyric(setRes.settings.lyric ?? true);
          setVolume(setRes.settings.volume ?? 100);
          if (setRes.settings.sourcesSet && setRes.settings.sources.length > 0) {
            setSelectedSources(setRes.settings.sources);
          } else {
            const availIds = (srcRes.sources || [])
              .filter((s) => s.avail)
              .map((s) => s.id);
            setSelectedSources(
              availIds.length > 0
                ? availIds
                : ["kuwo", "netease", "kugou", "qq", "migu", "yinyueku"]
            );
          }
          await refreshLocalFiles(c, setRes.settings.outdir);
        }
      } catch (err) {
        console.error("init error:", err);
      }
    }
    void boot();
    const timer = window.setInterval(async () => {
      if (!alive) return;
      try {
        const rt = await AppService.getRuntimeInfo();
        if (alive) updateRuntimeIfChanged(rt);
      } catch {
        // ignore
      }
    }, 15000);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const switchMode = async (next: AppMode) => {
    setMode(next);
    try {
      await MusicStoreService.setPref("app_mode", next);
    } catch {
      // ignore
    }
  };

  // 中断当前搜索
  const handleCancelSearch = useCallback(() => {
    if (searchAbortRef.current) {
      searchAbortRef.current.abort();
      searchAbortRef.current = null;
    }
    setSearching(false);
    setSearchingKeyword("");
    setStatusMessage("已取消搜索");
    showToast("已中断搜索");
    if (client) {
      void client.cancelSearch().catch(() => {});
    }
  }, [client, showToast]);

  // 搜索（按音源快慢优先级逐源渐进式拉取，首批结果 <1s 即展示，单源超时自动跳过）
  const handleSearch = useCallback(
    async (kwOverride?: string) => {
      const q = (kwOverride ?? keyword).trim();
      if (!q || !client) return;
      if (searchAbortRef.current) {
        searchAbortRef.current.abort();
      }
      const ctrl = new AbortController();
      searchAbortRef.current = ctrl;
      setSearching(true);
      setSearchingKeyword(q);
      setSearchResults([]);

      const order = ["kuwo", "netease", "kugou", "qq", "yinyueku", "migu"];
      const activeSrcs = selectedSources.length > 0 ? [...selectedSources] : ["kuwo"];
      activeSrcs.sort((a, b) => {
        const ia = order.indexOf(a);
        const ib = order.indexOf(b);
        return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
      });

      const nameMap = new Map(sources.map((s) => [s.id, s.name]));
      let accumulated: SearchTrack[] = [];
      let lastError = "";

      try {
        for (let i = 0; i < activeSrcs.length; i++) {
          if (ctrl.signal.aborted) break;
          const sid = activeSrcs[i];
          const sname = nameMap.get(sid) || sid;
          setStatusMessage(
            `正在搜索 ${sname} (${i + 1}/${activeSrcs.length}) · 已找到 ${accumulated.length} 首...`
          );

          const srcCtrl = new AbortController();
          const onParentAbort = () => srcCtrl.abort();
          ctrl.signal.addEventListener("abort", onParentAbort, { once: true });
          const timer = window.setTimeout(() => srcCtrl.abort(), 12000);

          try {
            const res = await client.search(
              {
                keyword: q,
                sources: [sid],
                limit,
                probe: true,
                probeBudget: 5000,
              },
              srcCtrl.signal
            );
            if (ctrl.signal.aborted) break;
            const part = Array.isArray(res.items) ? res.items : [];
            if (part.length > 0) {
              accumulated = [...accumulated, ...part];
              setSearchResults(accumulated);
            }
          } catch (err) {
            if (!ctrl.signal.aborted) {
              lastError = `${sname}: ${err instanceof Error ? err.message : String(err)}`;
            }
          } finally {
            window.clearTimeout(timer);
            ctrl.signal.removeEventListener("abort", onParentAbort);
          }
        }

        if (!ctrl.signal.aborted) {
          const downloadableCount = accumulated.filter((i) => i.downloadable).length;
          setStatusMessage(
            accumulated.length > 0
              ? `搜索完成：共 ${accumulated.length} 首，可用直链 ${downloadableCount} 首（默认不勾选）`
              : `搜索完成：共 0 首${lastError ? `（最近错误：${lastError}）` : ""}`
          );
        }
      } finally {
        if (searchAbortRef.current === ctrl) {
          searchAbortRef.current = null;
          setSearching(false);
          setSearchingKeyword("");
        }
      }
    },
    [client, keyword, selectedSources, sources, limit]
  );

  // 重试隐藏（重新探链）
  const handleRetryHidden = useCallback(
    async (hiddenRows: SearchTrack[]) => {
      if (!client || hiddenRows.length === 0) return;
      setProbing(true);
      setStatusMessage(`正在重试探测 ${hiddenRows.length} 首未找到直链的曲目...`);
      try {
        const res = await client.probeRows(hiddenRows);
        const updatedMap = new Map(res.items.map((it) => [makeTrackKey(it), it]));
        setSearchResults((prev) => prev.map((r) => updatedMap.get(makeTrackKey(r)) || r));
        const recovered = res.items.filter((i) => i.downloadable).length;
        setStatusMessage(`重试完成：新找回 ${recovered} 首可用直链`);
        showToast(`重试完成，找回 ${recovered} 首`);
      } catch (err) {
        showToast(`重试失败：${err instanceof Error ? err.message : String(err)}`);
      } finally {
        setProbing(false);
      }
    },
    [client, showToast]
  );

  // 下载（支持单首或批量，以及仅下载歌词）
  const handleDownloadBatch = useCallback(
    async (tracks: SearchTrack[], lyricOnly = false, dlMode: "download" | "cache" = "download") => {
      if (!client || tracks.length === 0) return;
      const newTasks: DownloadTask[] = tracks.map((track) => ({
        taskId: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        track,
        mode: dlMode,
        status: "queued",
        createdAt: Date.now(),
      }));
      setTasks((prev) => [...newTasks, ...prev]);
      if (dlMode === "download") {
        showToast(`已加入下载队列：${tracks.length} 首`);
      }

      for (const task of newTasks) {
        setTasks((prev) =>
          prev.map((t) => (t.taskId === task.taskId ? { ...t, status: "downloading" } : t))
        );
        try {
          const res = await client.downloadOne({
            track: task.track,
            outdir: settings?.outdir,
            cachedir: settings?.cachedir,
            nameorder: settings?.nameorder,
            wantLyric,
            lyricOnly,
            mode: dlMode,
          });
          setTasks((prev) =>
            prev.map((t) =>
              t.taskId === task.taskId
                ? {
                    ...t,
                    status: res.ok ? (res.status === "exists" ? "exists" : "done") : "failed",
                    path: res.path,
                    sizetext: res.sizetext,
                    error: res.error,
                  }
                : t
            )
          );
          if (dlMode === "download") {
            if (res.ok) {
              showToast(`下载完成：${task.track.name} (${res.sizetext || ""})`);
            } else {
              showToast(`下载失败：${task.track.name} (${res.error || "未知错误"})`);
            }
          }
        } catch (err) {
          setTasks((prev) =>
            prev.map((t) =>
              t.taskId === task.taskId
                ? { ...t, status: "failed", error: err instanceof Error ? err.message : String(err) }
                : t
            )
          );
        }
      }
      await refreshLocalFiles(client, settings?.outdir);
    },
    [client, settings?.outdir, wantLyric, refreshLocalFiles, showToast]
  );

  // 播放歌曲（优先本地文件，否则走 Go Range 代理 + 独立 fastLane 边下边播，不打断后台搜索）
  const handlePlayTrack = useCallback(
    async (track: SearchTrack, nextQueue?: SearchTrack[]) => {
      if (!client) return;
      if (nextQueue && nextQueue.length > 0) {
        setQueue(nextQueue);
      }
      setCurrentTrack(track);
      setCurrentTime(0);
      setLyrics([]);

      const audio = audioRef.current;
      if (audio) {
        const srcUrl = track.localPath
          ? client.buildLocalFileUrl(track.localPath)
          : client.buildStreamUrl(track);
        audio.src = srcUrl;
        audio.volume = volume / 100;
        try {
          await audio.play();
          setIsPlaying(true);
        } catch (err) {
          setIsPlaying(false);
          showToast(`播放失败：${err instanceof Error ? err.message : "请检查直链"}`);
        }
      }

      // 记录最近播放 & 同步系统 Now Playing
      try {
        await MusicStoreService.addRecent(searchTrackToStoreItem(track));
        void refreshStore();
        await AppService.updateNowPlaying(
          track.name,
          track.artist,
          track.album,
          true,
          track.duration || 0,
          0
        );
      } catch {
        // ignore
      }

      // 异步拉取歌词
      if (track.src !== "local") {
        client
          .getTrackLyric(track)
          .then((res) => {
            if (res.ok && res.lrc) setLyrics(parseLrc(res.lrc));
          })
          .catch(() => {});
        // 异步落盘到试听缓存目录（支撑「已缓存」视图）
        if (!track.localPath) {
          client
            .downloadOne({
              track,
              outdir: settings?.outdir,
              cachedir: settings?.cachedir,
              nameorder: settings?.nameorder,
              wantLyric: true,
              mode: "cache",
            })
            .then(() => refreshLocalFiles(client, settings?.outdir))
            .catch(() => {});
        }
      }
    },
    [client, volume, settings?.outdir, refreshStore, refreshLocalFiles, showToast]
  );

  const playStep = useCallback(
    (delta: 1 | -1) => {
      if (!currentTrack || queue.length === 0) return;
      if (loopMode === "shuffle" && queue.length > 1) {
        const randIdx = Math.floor(Math.random() * queue.length);
        void handlePlayTrack(queue[randIdx]);
        return;
      }
      const curKey = makeTrackKey(currentTrack);
      const idx = queue.findIndex((t) => makeTrackKey(t) === curKey);
      const nextIdx = (idx + delta + queue.length) % queue.length;
      void handlePlayTrack(queue[nextIdx]);
    },
    [currentTrack, queue, loopMode, handlePlayTrack]
  );

  // 音频事件绑定
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;
    const onTime = () => setCurrentTime(audio.currentTime);
    const onMeta = () => setDuration(audio.duration || 0);
    const onEnded = () => {
      if (loopMode === "one") {
        audio.currentTime = 0;
        void audio.play();
      } else {
        playStep(1);
      }
    };
    audio.addEventListener("timeupdate", onTime);
    audio.addEventListener("loadedmetadata", onMeta);
    audio.addEventListener("ended", onEnded);
    return () => {
      audio.removeEventListener("timeupdate", onTime);
      audio.removeEventListener("loadedmetadata", onMeta);
      audio.removeEventListener("ended", onEnded);
    };
  }, [loopMode, playStep]);

  const togglePlayPause = () => {
    const audio = audioRef.current;
    if (!audio || !currentTrack) return;
    if (isPlaying) {
      audio.pause();
      setIsPlaying(false);
    } else {
      void audio.play();
      setIsPlaying(true);
    }
  };

  const activeLyricIndex = useMemo(() => {
    let idx = -1;
    for (let i = 0; i < lyrics.length; i++) {
      if (lyrics[i].timeSec <= currentTime + 0.25) idx = i;
      else break;
    }
    return idx;
  }, [lyrics, currentTime]);

  const currentTrackKey = currentTrack ? makeTrackKey(currentTrack) : "";

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-[#FAFAFA] text-[#09090B]">
      <audio ref={audioRef} preload="metadata" />

      {/* 顶部单窗口共享标题栏 */}
      <header className="flex h-12 shrink-0 items-center justify-between border-b border-[#E4E4E7] bg-white px-4">
        <div className="flex items-center gap-3">
          <div className="flex items-center gap-2">
            <span className="flex h-6 w-6 items-center justify-center rounded-md bg-[#E11D48] text-xs font-black text-white">
              L
            </span>
            <span className="text-sm font-extrabold tracking-tight text-[#09090B]">LenoMusic</span>
          </div>

          <button
            type="button"
            onClick={() => void switchMode(mode === "player" ? "workbench" : "player")}
            className="inline-flex items-center gap-1.5 rounded-full border border-[#E11D48]/30 bg-[#E11D48]/[0.08] px-3 py-1 text-xs font-semibold text-[#E11D48] transition hover:bg-[#E11D48]/15"
            title="在现代音乐播放器与 LenoMusic 工作台之间一键切换"
          >
            <ArrowLeftRight className="h-3.5 w-3.5" />
            <span>{mode === "player" ? "切换到：下载工作台" : "切换到：现代音乐播放器"}</span>
          </button>
        </div>

        <div className="flex items-center gap-1.5">
          <span
            title={runtime?.lastError || runtime?.pluginStatus || ""}
            className="mr-2 inline-flex max-w-[240px] items-center gap-1.5 rounded-full bg-[#F4F4F5] px-2.5 py-1 text-[11px] font-medium text-[#52525B]"
          >
            <span
              className={`h-2 w-2 shrink-0 rounded-full ${
                runtime?.pluginOk ? "bg-[#16A34A]" : "bg-amber-500"
              }`}
            />
            <span className="truncate">
              {runtime?.started
                ? `Sidecar · ${runtime.sourcesCount} 音源在线`
                : runtime?.lastError || "Sidecar 启动中..."}
            </span>
          </span>

          <button
            type="button"
            onClick={() => setModal("import")}
            className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-medium text-[#52525B] hover:bg-[#F4F4F5] hover:text-[#09090B]"
            title="歌单导入"
          >
            <FileUp className="h-3.5 w-3.5" />
            <span>歌单导入</span>
          </button>
          <button
            type="button"
            onClick={() => setModal("library")}
            className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-medium text-[#52525B] hover:bg-[#F4F4F5] hover:text-[#09090B]"
            title="本地音乐库"
          >
            <Library className="h-3.5 w-3.5" />
            <span>音乐库</span>
          </button>
          <button
            type="button"
            onClick={() => setModal("downloads")}
            className="relative rounded-lg p-1.5 text-[#52525B] hover:bg-[#F4F4F5] hover:text-[#09090B]"
            title="下载管理"
          >
            <Download className="h-4 w-4" />
            {tasks.some((t) => t.status === "downloading") && (
              <span className="absolute top-1 right-1 h-2 w-2 rounded-full bg-[#16A34A]" />
            )}
          </button>
          <button
            type="button"
            onClick={() => {
              setModal("settings");
              if (client) {
                client
                  .getSettings()
                  .then((r) => r.settings && setSettings(r.settings))
                  .catch(() => {});
              }
            }}
            className="rounded-lg p-1.5 text-[#52525B] hover:bg-[#F4F4F5] hover:text-[#09090B]"
            title="设置"
          >
            <Settings className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => setModal("about")}
            className="rounded-lg p-1.5 text-[#52525B] hover:bg-[#F4F4F5] hover:text-[#09090B]"
            title="关于"
          >
            <Info className="h-4 w-4" />
          </button>
        </div>
      </header>

      {/* 主工作区（模式一：方案 B 现代播放器 / 模式二：方案 A 官方工作台） */}
      <div className="relative min-h-0 flex-1 overflow-hidden">
        {mode === "player" ? (
          <PlayerMode
            keyword={keyword}
            onKeywordChange={setKeyword}
            searching={searching}
            searchingKeyword={searchingKeyword}
            searchResults={searchResults}
            onSearch={handleSearch}
            onCancelSearch={handleCancelSearch}
            favorites={favorites}
            favoriteKeys={favoriteKeys}
            recentPlays={recentPlays}
            playlists={playlists}
            activePlaylistTracks={activePlaylistTracks}
            cachedFiles={cachedFiles}
            downloadedFiles={downloadedFiles}
            currentTrackKey={currentTrackKey}
            onPlayTrack={handlePlayTrack}
            onToggleFavorite={async (t) => {
              const liked = await MusicStoreService.toggleFavorite(searchTrackToStoreItem(t));
              await refreshStore();
              showToast(liked ? `已收藏「${t.name}」` : `已取消收藏「${t.name}」`);
            }}
            onOpenAddToPlaylist={(t) => setModal({ kind: "addToPlaylist", track: t })}
            onCreatePlaylist={async (name) => {
              await MusicStoreService.createPlaylist(name, "");
              await refreshStore();
              showToast(`已创建歌单「${name}」`);
            }}
            onDeletePlaylist={async (id) => {
              await MusicStoreService.deletePlaylist(id);
              await refreshStore();
              showToast("已删除歌单");
            }}
            onSelectPlaylist={async (id) => {
              const tracks = await MusicStoreService.getPlaylistTracks(id);
              setActivePlaylistTracks(tracks || []);
            }}
            onRemoveFromPlaylist={async (plId, trackKey) => {
              await MusicStoreService.removeTrackFromPlaylist(plId, trackKey);
              const tracks = await MusicStoreService.getPlaylistTracks(plId);
              setActivePlaylistTracks(tracks || []);
              await refreshStore();
            }}
            onDownloadTrack={(t) => void handleDownloadBatch([t], false, "download")}
            onRevealPath={(p) => void AppService.revealPath(p)}
            onToggleLyricsDrawer={() => setShowLyrics((v) => !v)}
            statusMessage={statusMessage}
          />
        ) : (
          <WorkbenchMode
            keyword={keyword}
            onKeywordChange={setKeyword}
            searching={searching}
            searchingKeyword={searchingKeyword}
            probing={probing}
            searchResults={searchResults}
            sources={sources}
            selectedSources={selectedSources}
            onToggleSource={(id) => {
              setSelectedSources((prev) =>
                prev.includes(id) ? prev.filter((s) => s !== id) : [...prev, id]
              );
            }}
            limit={limit}
            onLimitChange={setLimit}
            wantLyric={wantLyric}
            onWantLyricChange={setWantLyric}
            onSearch={() => void handleSearch()}
            onCancelSearch={handleCancelSearch}
            onRetryHidden={(rows) => void handleRetryHidden(rows)}
            onDownloadBatch={(rows, lyricOnly) => void handleDownloadBatch(rows, lyricOnly, "download")}
            onPlayTrack={handlePlayTrack}
            onToggleFavorite={async (t) => {
              const liked = await MusicStoreService.toggleFavorite(searchTrackToStoreItem(t));
              await refreshStore();
              showToast(liked ? `已收藏「${t.name}」` : `已取消收藏「${t.name}」`);
            }}
            onOpenAddToPlaylist={(t) => setModal({ kind: "addToPlaylist", track: t })}
            currentTrackKey={currentTrackKey}
            statusMessage={statusMessage}
          />
        )}

        {/* 按需展开的右侧歌词抽屉 */}
        {showLyrics && (
          <aside className="absolute top-0 right-0 z-30 flex h-full w-80 flex-col border-l border-[#E4E4E7] bg-white/95 shadow-xl backdrop-blur-md">
            <div className="flex items-center justify-between border-b border-[#E4E4E7] px-4 py-3">
              <div>
                <div className="text-xs font-bold">{currentTrack?.name || "实时歌词"}</div>
                <div className="text-[11px] text-[#71717A]">双击任意一行跳转播放</div>
              </div>
              <button
                type="button"
                onClick={() => setShowLyrics(false)}
                className="rounded p-1 text-[#71717A] hover:bg-[#F4F4F5]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="flex-1 space-y-2 overflow-y-auto px-4 py-4 text-center">
              {lyrics.length === 0 ? (
                <div className="py-16 text-xs text-[#A1A1AA]">暂无歌词</div>
              ) : (
                lyrics.map((line, i) => (
                  <div
                    key={`${line.timeSec}-${i}`}
                    onDoubleClick={() => {
                      if (audioRef.current) audioRef.current.currentTime = line.timeSec;
                    }}
                    className={`cursor-pointer rounded px-2 py-1 text-xs transition ${
                      i === activeLyricIndex
                        ? "bg-[#E11D48]/10 text-sm font-bold text-[#E11D48]"
                        : "text-[#52525B] hover:bg-[#F4F4F5]"
                    }`}
                  >
                    {line.text}
                  </div>
                ))
              )}
            </div>
          </aside>
        )}

        {/* 播放队列抽屉 */}
        {showQueue && (
          <aside className="absolute top-0 right-0 z-30 flex h-full w-80 flex-col border-l border-[#E4E4E7] bg-white/95 shadow-xl backdrop-blur-md">
            <div className="flex items-center justify-between border-b border-[#E4E4E7] px-4 py-3">
              <span className="text-xs font-bold">当前播放队列 ({queue.length})</span>
              <button
                type="button"
                onClick={() => setShowQueue(false)}
                className="rounded p-1 text-[#71717A] hover:bg-[#F4F4F5]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="flex-1 divide-y divide-[#F4F4F5] overflow-y-auto">
              {queue.map((t, idx) => {
                const active = makeTrackKey(t) === currentTrackKey;
                return (
                  <div
                    key={`${makeTrackKey(t)}-${idx}`}
                    onClick={() => void handlePlayTrack(t)}
                    className={`flex cursor-pointer items-center justify-between px-4 py-2 text-xs ${
                      active ? "bg-[#E11D48]/10 font-semibold text-[#E11D48]" : "hover:bg-[#F4F4F5]"
                    }`}
                  >
                    <span className="truncate">{t.name}</span>
                    <span className="ml-2 shrink-0 text-[11px] text-[#71717A]">{t.artist}</span>
                  </div>
                );
              })}
            </div>
          </aside>
        )}
      </div>

      {/* 底部全局共享播放条（完整对齐官方截图） */}
      <footer className="grid h-16 shrink-0 grid-cols-[1.2fr_1.6fr_1.2fr] items-center gap-4 border-t border-[#E4E4E7] bg-white px-4">
        <div className="flex min-w-0 items-center gap-3">
          <div
            className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-[#E4E4E7] bg-[#18181B] text-white ${
              isPlaying ? "animate-spin" : ""
            }`}
            style={{ animationDuration: "8s" }}
          >
            <div className="h-3 w-3 rounded-full bg-[#E11D48]" />
          </div>
          <div className="min-w-0">
            <div className="truncate text-[13px] font-bold text-[#09090B]">
              {currentTrack ? currentTrack.name : "未在播放"}
            </div>
            <div className="truncate text-[11px] text-[#71717A]">
              {currentTrack
                ? `${currentTrack.artist}${currentTrack.ext ? ` · ${currentTrack.ext.toUpperCase()}` : ""}`
                : "双击任意歌曲即可边下边播"}
            </div>
          </div>
        </div>

        <div className="flex flex-col items-center gap-1">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => playStep(-1)}
              className="rounded-full p-1 text-[#52525B] hover:bg-[#F4F4F5] hover:text-[#09090B]"
              title="上一首"
            >
              <SkipBack className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={togglePlayPause}
              className="flex h-8 w-8 items-center justify-center rounded-full bg-[#18181B] text-white hover:bg-[#E11D48]"
              title="播放 / 暂停"
            >
              {isPlaying ? <Pause className="h-4 w-4" /> : <Play className="ml-0.5 h-4 w-4 fill-white" />}
            </button>
            <button
              type="button"
              onClick={() => playStep(1)}
              className="rounded-full p-1 text-[#52525B] hover:bg-[#F4F4F5] hover:text-[#09090B]"
              title="下一首"
            >
              <SkipForward className="h-4 w-4" />
            </button>
          </div>
          <div className="flex w-full items-center gap-2 font-mono text-[10px] text-[#71717A]">
            <span>{formatSec(currentTime)}</span>
            <input
              type="range"
              min={0}
              max={Math.max(duration, 1)}
              value={Math.min(currentTime, Math.max(duration, 1))}
              onChange={(e) => {
                const v = Number(e.target.value);
                if (audioRef.current) audioRef.current.currentTime = v;
                setCurrentTime(v);
              }}
              className="h-1 flex-1 cursor-pointer accent-[#E11D48]"
            />
            <span>{formatSec(duration)}</span>
          </div>
        </div>

        <div className="flex items-center justify-end gap-2.5 text-xs text-[#52525B]">
          <button
            type="button"
            onClick={() =>
              setLoopMode((m) => (m === "list" ? "one" : m === "one" ? "shuffle" : "list"))
            }
            className="rounded-md p-1 hover:bg-[#F4F4F5] hover:text-[#09090B]"
            title={
              loopMode === "list" ? "列表循环" : loopMode === "one" ? "单曲循环" : "随机播放"
            }
          >
            {loopMode === "list" && <Repeat className="h-4 w-4" />}
            {loopMode === "one" && <Repeat1 className="h-4 w-4 text-[#E11D48]" />}
            {loopMode === "shuffle" && <Shuffle className="h-4 w-4 text-[#E11D48]" />}
          </button>

          <div className="flex items-center gap-1.5">
            <Volume2 className="h-4 w-4" />
            <span className="w-8 text-right font-mono text-[11px]">{volume}%</span>
            <input
              type="range"
              min={0}
              max={100}
              value={volume}
              onChange={(e) => {
                const v = Number(e.target.value);
                setVolume(v);
                if (audioRef.current) audioRef.current.volume = v / 100;
              }}
              className="h-1 w-20 cursor-pointer accent-[#2563EB]"
            />
          </div>

          <button
            type="button"
            onClick={async () => {
              await refreshLocalFiles(client, settings?.outdir);
              await refreshStore();
              showToast("已重扫本地缓存与已下载曲库");
            }}
            className="rounded-md bg-[#18181B] px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-[#27272A]"
            title="重扫已缓存与已下载目录"
          >
            重扫
          </button>

          <button
            type="button"
            onClick={() => {
              setShowQueue(false);
              setShowLyrics((v) => !v);
            }}
            className={`rounded-md px-2 py-1 text-xs font-bold ${
              showLyrics ? "bg-[#E11D48]/10 text-[#E11D48]" : "hover:bg-[#F4F4F5]"
            }`}
            title="歌词面板"
          >
            词
          </button>

          <button
            type="button"
            onClick={() => {
              setShowLyrics(false);
              setShowQueue((v) => !v);
            }}
            className={`rounded-md p-1 ${
              showQueue ? "bg-[#E11D48]/10 text-[#E11D48]" : "hover:bg-[#F4F4F5]"
            }`}
            title="播放队列"
          >
            <ListMusic className="h-4 w-4" />
          </button>
        </div>
      </footer>

      {/* 弹窗集合 */}
      <Modals
        modal={modal}
        onClose={() => setModal(null)}
        runtime={runtime}
        tasks={tasks}
        history={history}
        downloadedFiles={downloadedFiles}
        settings={settings}
        playlists={playlists}
        onSaveSettings={async (patch) => {
          if (!client) return;
          const res = await client.saveSettings(patch);
          setSettings(res.settings);
          showToast("设置已保存");
        }}
        onPickDirectory={async (target) => {
          const dir = await AppService.pickDirectory(
            target === "outdir" ? "选择下载输出目录" : "选择试听缓存目录"
          );
          if (dir && client) {
            const res = await client.saveSettings(target === "outdir" ? { outdir: dir } : { cachedir: dir });
            setSettings(res.settings);
            await refreshLocalFiles(client, res.settings.outdir);
          }
        }}
        onOpenDirectory={(dir) => void AppService.openDirectory(dir)}
        onClearHistory={async () => {
          if (!client) return;
          await client.clearHistory();
          await refreshLocalFiles(client, settings?.outdir);
          showToast("下载历史已清空");
        }}
        onRevealPath={(p) => void AppService.revealPath(p)}
        onPlayTrack={(t) => void handlePlayTrack(t)}
        onAddTrackToPlaylist={async (plId, track) => {
          await MusicStoreService.addTrackToPlaylist(plId, searchTrackToStoreItem(track));
          await refreshStore();
          showToast(`已将「${track.name}」加入歌单`);
        }}
        onCreatePlaylistAndAdd={async (name, track) => {
          const pl = await MusicStoreService.createPlaylist(name, "");
          await MusicStoreService.addTrackToPlaylist(pl.id, searchTrackToStoreItem(track));
          await refreshStore();
          showToast(`已新建「${name}」并加入曲目`);
        }}
        onParseImport={async (text) => {
          if (!client) return { ok: false, error: "Sidecar 未就绪", playlistName: "", items: [] };
          return client.parseImport({ text });
        }}
        onScanLibrary={async (dir) => {
          if (!client) return { dir: "", total: 0, items: [] };
          return client.scanLibrary(dir);
        }}
        onQuickSearch={(kw) => {
          setKeyword(kw);
          void handleSearch(kw);
        }}
      />

      {/* 轻量 Toast */}
      {toast && (
        <div className="fixed bottom-20 left-1/2 z-50 -translate-x-1/2 rounded-full bg-[#18181B] px-4 py-2 text-xs font-medium text-white shadow-lg">
          {toast}
        </div>
      )}
    </div>
  );
}

export default App;
