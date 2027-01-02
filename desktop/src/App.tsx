import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeftRight,
  Download,
  FileUp,
  Info,
  Library,
  RefreshCw,
  Settings,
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
import { PlayerBar } from "./components/PlayerBar";
import { LyricsDrawer } from "./components/LyricsDrawer";
import { FullscreenLyrics } from "./components/FullscreenLyrics";
import { playerClock } from "./playerClock";
import {
  DEFAULT_SOURCE_IDS,
  type AppMode,
  type DownloadTask,
  type HistoryItem,
  type LocalAudioFile,
  type LoopMode,
  type LyricLine,
  type PlayerNav,
  type RightDrawer,
  type SearchTrack,
  type SidecarSettings,
  type SourceInfo,
  findMatchingLocalFile,
  makeTrackKey,
  parseLrc,
  searchTrackToStoreItem,
} from "./types/music";

const DEFAULT_SETTINGS: SidecarSettings = {
  workers: 3,
  lyric: true,
  limit: 20,
  sources: [...DEFAULT_SOURCE_IDS],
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

const SOURCE_ORDER = ["kuwo", "netease", "kugou", "qq", "yinyueku"];

function isSameRuntime(a: RuntimeStatus | null, b: RuntimeStatus | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.started === b.started &&
    a.fastAlive === b.fastAlive &&
    a.searchAlive === b.searchAlive &&
    a.sidecarUrl === b.sidecarUrl &&
    a.mediaBaseUrl === b.mediaBaseUrl &&
    a.pluginOk === b.pluginOk &&
    a.pluginStatus === b.pluginStatus &&
    a.sourcesCount === b.sourcesCount &&
    a.lastError === b.lastError
  );
}

function isAbortError(err: unknown): boolean {
  return (
    (err instanceof DOMException && err.name === "AbortError") ||
    (err instanceof Error && err.name === "AbortError")
  );
}

function filterValidSources(ids: string[]): string[] {
  return ids.filter((id) => id && id !== "migu");
}

function formatMediaError(err: MediaError | null): string {
  if (!err) return "音频流不可用或直链已失效";
  switch (err.code) {
    case 1:
      return "加载被中断 (code 1)";
    case 2:
      return "网络或代理流中断 (code 2)";
    case 3:
      return "音频解码失败 (code 3)";
    case 4:
      return "音频格式或直链不受支持 (code 4)";
    default:
      return err.message ? `${err.message} (code ${err.code})` : `媒体错误 (code ${err.code})`;
  }
}

export function App() {
  const [runtime, setRuntime] = useState<RuntimeStatus | null>(null);
  const [restartingSidecar, setRestartingSidecar] = useState(false);
  const [runtimePollEpoch, setRuntimePollEpoch] = useState(0);

  const sidecarStarted = Boolean(runtime?.started);
  const mediaBaseUrl = runtime?.mediaBaseUrl || "";
  const client = useMemo(
    () =>
      sidecarStarted && mediaBaseUrl
        ? new SidecarClient({ started: sidecarStarted, mediaBaseUrl })
        : null,
    [sidecarStarted, mediaBaseUrl]
  );

  const [mode, setMode] = useState<AppMode>("player");
  const [playerNav, setPlayerNav] = useState<PlayerNav>({ kind: "search" });
  const [modal, setModal] = useState<ActiveModal>(null);
  const [rightDrawer, setRightDrawer] = useState<RightDrawer>(null);
  const [fullscreenLyricsOpen, setFullscreenLyricsOpen] = useState(false);
  const [toast, setToast] = useState<string>("");

  // 搜索与音源状态（双模式共享）
  const [keyword, setKeyword] = useState("");
  const [searching, setSearching] = useState(false);
  const [searchingKeyword, setSearchingKeyword] = useState("");
  const [searchSeq, setSearchSeq] = useState(0);
  const [searchProgress, setSearchProgress] = useState({ completed: 0, total: 0 });
  const [probing, setProbing] = useState(false);
  const [searchResults, setSearchResults] = useState<SearchTrack[]>([]);
  const [sources, setSources] = useState<SourceInfo[]>([]);
  const [selectedSources, setSelectedSources] = useState<string[]>([...DEFAULT_SOURCE_IDS]);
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
  const [playlistLoading, setPlaylistLoading] = useState(false);

  // 全局共享播放状态（高频 currentTime/duration 已下沉至 playerClock，App 播放期 0 重渲染）
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [queue, setQueue] = useState<SearchTrack[]>([]);
  const [currentTrack, setCurrentTrack] = useState<SearchTrack | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [volume, setVolume] = useState(100);
  const [muted, setMuted] = useState(false);
  const [loopMode, setLoopMode] = useState<LoopMode>("list");
  const [lyrics, setLyrics] = useState<LyricLine[]>([]);
  const [lyricsLoading, setLyricsLoading] = useState(false);
  const [activePlaySeq, setActivePlaySeq] = useState(0);
  const [coverUnlockedSeq, setCoverUnlockedSeq] = useState(0);

  // 各类防竞态与防陈旧闭包 Ref
  const searchAbortRef = useRef<AbortController | null>(null);
  const searchGenRef = useRef(0);
  const playSeqRef = useRef(0);
  const startedPlaySeqRef = useRef(0);
  const matchedLocalHitSeqRef = useRef(0);
  const lyricAbortRef = useRef<AbortController | null>(null);
  const cacheTimerRef = useRef<number | null>(null);
  const coverUnlockTimerRef = useRef<number | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const volumeSaveTimerRef = useRef<number | null>(null);
  const playlistReqSeqRef = useRef(0);
  const activePlaylistIdRef = useRef<number | null>(null);
  const playHistoryRef = useRef<SearchTrack[]>([]);
  const prefsLoadedRef = useRef<Set<string>>(new Set());
  const audioRetryRef = useRef<{ seq: number; retriedRefresh: boolean; triedOnlineFallback: boolean }>({
    seq: 0,
    retriedRefresh: false,
    triedOnlineFallback: false,
  });

  const clientRef = useRef(client);
  clientRef.current = client;
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const volumeRef = useRef(volume);
  volumeRef.current = volume;
  const mutedRef = useRef(muted);
  mutedRef.current = muted;
  const currentTrackRef = useRef(currentTrack);
  currentTrackRef.current = currentTrack;
  const queueRef = useRef(queue);
  queueRef.current = queue;
  const loopModeRef = useRef(loopMode);
  loopModeRef.current = loopMode;
  const localFilesRef = useRef<{ downloaded: LocalAudioFile[]; cached: LocalAudioFile[] }>({
    downloaded: downloadedFiles,
    cached: cachedFiles,
  });
  localFilesRef.current = { downloaded: downloadedFiles, cached: cachedFiles };

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setToast("");
      toastTimerRef.current = null;
    }, 2800);
  }, []);

  const persistPref = useCallback((key: string, value: string) => {
    void MusicStoreService.setPref(key, value).catch(() => {});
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
      setFavorites(Array.isArray(favs) ? favs : []);
      setRecentPlays(Array.isArray(rec) ? rec : []);
      setPlaylists(Array.isArray(pls) ? pls : []);
    } catch {
      // 非 MyGo 预览环境下静默跳过
    }
  }, []);

  const refreshLocalFiles = useCallback(
    async (c?: SidecarClient | null, outdirOverride?: string, cachedirOverride?: string) => {
      const activeClient = c ?? clientRef.current;
      const outdir = outdirOverride ?? settingsRef.current.outdir;
      const cachedir = cachedirOverride ?? settingsRef.current.cachedir;
      try {
        const res = activeClient
          ? await activeClient.getLocalFiles(outdir, cachedir)
          : await AppService.listLocalFiles(outdir, cachedir);
        const nextDownloaded = Array.isArray(res.downloaded) ? res.downloaded : [];
        const nextCached = Array.isArray(res.cached) ? res.cached : [];
        localFilesRef.current = { downloaded: nextDownloaded, cached: nextCached };
        setDownloadedFiles(nextDownloaded);
        setCachedFiles(nextCached);
        setHistory(Array.isArray(res.history) ? res.history : []);
      } catch {
        // ignore in browser preview
      }
    },
    []
  );

  // 1) 初始化 SQLite 偏好 + 轮询运行状态（仅挂载执行一次）
  useEffect(() => {
    let alive = true;
    const updateRuntimeIfChanged = (rt: RuntimeStatus) => {
      setRuntime((prev) => (isSameRuntime(prev, rt) ? prev : rt));
    };

    async function bootNative() {
      try {
        const [rt, prefs] = await Promise.all([
          AppService.getRuntimeStatus(),
          MusicStoreService.getPrefs().catch(() => ({} as Record<string, string>)),
        ]);
        if (!alive) return;
        updateRuntimeIfChanged(rt);

        const loadedKeys = new Set<string>();
        if (prefs.app_mode === "player" || prefs.app_mode === "workbench") {
          setMode(prefs.app_mode);
          loadedKeys.add("app_mode");
        }
        if (prefs.volume !== undefined) {
          const parsedVol = Math.max(0, Math.min(100, Number(prefs.volume)));
          if (Number.isFinite(parsedVol)) {
            setVolume(parsedVol);
            volumeRef.current = parsedVol;
            loadedKeys.add("volume");
          }
        }
        if (prefs.muted === "true" || prefs.muted === "false") {
          const isMuted = prefs.muted === "true";
          setMuted(isMuted);
          mutedRef.current = isMuted;
          loadedKeys.add("muted");
        }
        if (prefs.loop_mode === "list" || prefs.loop_mode === "one" || prefs.loop_mode === "shuffle") {
          setLoopMode(prefs.loop_mode);
          loopModeRef.current = prefs.loop_mode;
          loadedKeys.add("loop_mode");
        }
        if (prefs.selected_sources) {
          try {
            const arr = JSON.parse(prefs.selected_sources) as unknown;
            if (Array.isArray(arr)) {
              const cleaned = filterValidSources(arr.filter((x): x is string => typeof x === "string"));
              if (cleaned.length > 0) {
                setSelectedSources(cleaned);
                loadedKeys.add("selected_sources");
              }
            }
          } catch {
            // ignore bad pref json
          }
        }
        if (prefs.search_limit !== undefined) {
          const parsedLimit = Math.max(5, Math.min(50, Number(prefs.search_limit)));
          if (Number.isFinite(parsedLimit)) {
            setLimit(parsedLimit);
            loadedKeys.add("search_limit");
          }
        }
        if (prefs.want_lyric === "true" || prefs.want_lyric === "false") {
          setWantLyric(prefs.want_lyric === "true");
          loadedKeys.add("want_lyric");
        }
        prefsLoadedRef.current = loadedKeys;

        if (audioRef.current) {
          audioRef.current.volume = mutedRef.current ? 0 : volumeRef.current / 100;
        }
        await Promise.all([refreshStore(), refreshLocalFiles(null, "", "")]);
      } catch (err) {
        console.error("init error:", err);
      }
    }

    void bootNative();

    return () => {
      alive = false;
      searchAbortRef.current?.abort();
      lyricAbortRef.current?.abort();
      if (cacheTimerRef.current !== null) window.clearTimeout(cacheTimerRef.current);
      if (coverUnlockTimerRef.current !== null) window.clearTimeout(coverUnlockTimerRef.current);
      if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
      if (volumeSaveTimerRef.current !== null) window.clearTimeout(volumeSaveTimerRef.current);
    };
  }, [refreshStore, refreshLocalFiles]);

  // 1b) 自适应 Sidecar 状态轮询：启动中每 400ms 快查（最长 20s 退避至 15s），就绪后立即切回 15s 保活
  useEffect(() => {
    let alive = true;
    let timerId: number | null = null;
    const fastDeadline = Date.now() + 20_000;

    const schedule = (delayMs: number) => {
      if (!alive) return;
      timerId = window.setTimeout(() => {
        void poll();
      }, delayMs);
    };

    const poll = async () => {
      if (!alive) return;
      let started = sidecarStarted;
      try {
        const rt = await AppService.getRuntimeStatus();
        if (!alive) return;
        started = rt.started;
        setRuntime((prev) => (isSameRuntime(prev, rt) ? prev : rt));
      } catch {
        // ignore
      }
      if (!alive) return;
      const nextDelay = !started && Date.now() < fastDeadline ? 400 : 15_000;
      schedule(nextDelay);
    };

    schedule(sidecarStarted ? 15_000 : 400);

    return () => {
      alive = false;
      if (timerId !== null) window.clearTimeout(timerId);
    };
  }, [sidecarStarted, runtimePollEpoch]);

  // 2) Sidecar 就绪水合（彻底修复晚启动 / 重启后 sources/settings/localFiles 永不加载的问题）
  useEffect(() => {
    if (!client) return;
    let alive = true;
    const ctrl = new AbortController();

    async function hydrateSidecar(activeClient: SidecarClient) {
      try {
        const [srcRes, setRes] = await Promise.all([
          activeClient.getSources(ctrl.signal),
          activeClient.getSettings(ctrl.signal),
        ]);
        if (!alive) return;
        const cleanSources = (srcRes.sources || []).filter((s) => s.id !== "migu");
        setSources(cleanSources);
        if (setRes.settings) {
          setSettings(setRes.settings);
          settingsRef.current = setRes.settings;

          if (!prefsLoadedRef.current.has("search_limit") && setRes.settings.limit) {
            setLimit(Math.max(5, Math.min(50, setRes.settings.limit)));
          }
          if (!prefsLoadedRef.current.has("want_lyric")) {
            setWantLyric(setRes.settings.lyric ?? true);
          }
          if (!prefsLoadedRef.current.has("volume")) {
            const v = Math.max(0, Math.min(100, setRes.settings.volume ?? 100));
            setVolume(v);
            volumeRef.current = v;
            if (audioRef.current) {
              audioRef.current.volume = mutedRef.current ? 0 : v / 100;
            }
          }
          if (!prefsLoadedRef.current.has("selected_sources")) {
            if (setRes.settings.sourcesSet && setRes.settings.sources.length > 0) {
              const cleaned = filterValidSources(setRes.settings.sources);
              setSelectedSources(cleaned.length > 0 ? cleaned : [...DEFAULT_SOURCE_IDS]);
            } else {
              const availIds = cleanSources.filter((s) => s.avail).map((s) => s.id);
              setSelectedSources(availIds.length > 0 ? availIds : [...DEFAULT_SOURCE_IDS]);
            }
          }
          if (setRes.settings.nameorder) {
            await MusicStoreService.setPref("nameorder", setRes.settings.nameorder).catch(() => {});
          }
          await refreshLocalFiles(activeClient, setRes.settings.outdir, setRes.settings.cachedir);
        }
      } catch (err) {
        if (!isAbortError(err)) {
          console.error("hydrate sidecar error:", err);
        }
      }
    }

    void hydrateSidecar(client);
    return () => {
      alive = false;
      ctrl.abort();
    };
  }, [client, refreshLocalFiles]);

  const handleRestartSidecar = useCallback(async () => {
    setRestartingSidecar(true);
    try {
      const rt = await AppService.restartSidecar();
      setRuntime((prev) => (isSameRuntime(prev, rt) ? prev : rt));
      if (!rt.started) {
        setRuntimePollEpoch((n) => n + 1);
      }
      showToast(rt.started ? "Sidecar 已重启就绪" : rt.lastError || "Sidecar 重启未就绪");
    } catch (err) {
      showToast(`重启 Sidecar 失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setRestartingSidecar(false);
    }
  }, [showToast]);

  const switchMode = useCallback(
    (next: AppMode) => {
      setMode(next);
      persistPref("app_mode", next);
    },
    [persistPref]
  );

  // 中断当前搜索
  const handleCancelSearch = useCallback(() => {
    searchGenRef.current += 1;
    if (searchAbortRef.current) {
      searchAbortRef.current.abort();
      searchAbortRef.current = null;
    }
    setSearching(false);
    setSearchingKeyword("");
    setStatusMessage("已取消搜索");
    showToast("已中断搜索");
    if (clientRef.current) {
      void clientRef.current.cancelSearch().catch(() => {});
    }
  }, [showToast]);

  // 搜索（逐源渐进式拉取，单源超时通知后端取消，防 45s 死占 searchLane）
  const handleSearch = useCallback(
    async (kwOverride?: string) => {
      const q = (kwOverride ?? keyword).trim();
      if (!q) {
        showToast("请输入歌名或歌手关键词");
        return;
      }
      const activeClient = clientRef.current;
      if (!activeClient) {
        showToast("Sidecar 尚未就绪，请稍候或点击顶部重启");
        return;
      }
      if (searchAbortRef.current) {
        searchAbortRef.current.abort();
      }
      const myGen = ++searchGenRef.current;
      const ctrl = new AbortController();
      searchAbortRef.current = ctrl;
      setSearchSeq((s) => s + 1);
      setSearching(true);
      setSearchingKeyword(q);
      setSearchResults([]);

      const cleanedSelected = filterValidSources(selectedSources);
      const activeSrcs = cleanedSelected.length > 0 ? [...cleanedSelected] : ["kuwo"];
      activeSrcs.sort((a, b) => {
        const ia = SOURCE_ORDER.indexOf(a);
        const ib = SOURCE_ORDER.indexOf(b);
        return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
      });

      setSearchProgress({ completed: 0, total: activeSrcs.length });
      const nameMap = new Map(sources.map((s) => [s.id, s.name]));
      let accumulated: SearchTrack[] = [];
      let lastError = "";

      try {
        for (let i = 0; i < activeSrcs.length; i++) {
          if (ctrl.signal.aborted || searchGenRef.current !== myGen) break;
          const sid = activeSrcs[i];
          const sname = nameMap.get(sid) || sid;
          setStatusMessage(
            `正在搜索 ${sname} (${i + 1}/${activeSrcs.length}) · 已找到 ${accumulated.length} 首...`
          );

          const srcCtrl = new AbortController();
          let timedOut = false;
          const onParentAbort = () => srcCtrl.abort();
          ctrl.signal.addEventListener("abort", onParentAbort, { once: true });
          const timer = window.setTimeout(() => {
            timedOut = true;
            srcCtrl.abort();
          }, 12000);

          try {
            const res = await activeClient.search(
              {
                keyword: q,
                sources: [sid],
                limit,
                probe: true,
                probeBudget: 5000,
              },
              srcCtrl.signal
            );
            if (ctrl.signal.aborted || searchGenRef.current !== myGen) break;
            const part = Array.isArray(res.items) ? res.items : [];
            if (part.length > 0) {
              accumulated = [...accumulated, ...part];
              setSearchResults(accumulated);
            }
            if (Array.isArray(res.errors) && res.errors.length > 0) {
              lastError = `${sname}: ${res.errors[0]}`;
            }
          } catch (err) {
            if (!ctrl.signal.aborted && searchGenRef.current === myGen) {
              if (timedOut) {
                lastError = `${sname}: 请求超时 (12s)`;
                // 主动通知后端取消，防止最后一个超时音源继续死占 searchLane
                void activeClient.cancelSearch().catch(() => {});
              } else if (!isAbortError(err)) {
                lastError = `${sname}: ${err instanceof Error ? err.message : String(err)}`;
              }
            }
          } finally {
            window.clearTimeout(timer);
            ctrl.signal.removeEventListener("abort", onParentAbort);
            if (!ctrl.signal.aborted && searchGenRef.current === myGen) {
              setSearchProgress({ completed: i + 1, total: activeSrcs.length });
            }
          }
        }

        if (!ctrl.signal.aborted && searchGenRef.current === myGen) {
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
    [keyword, selectedSources, sources, limit, showToast]
  );

  // 重试隐藏（重新探链，校验搜索代次防覆盖新搜索）
  const handleRetryHidden = useCallback(
    async (hiddenRows: SearchTrack[]) => {
      const activeClient = clientRef.current;
      if (!activeClient || hiddenRows.length === 0 || searching) return;
      const genAtStart = searchGenRef.current;
      setProbing(true);
      setStatusMessage(`正在重试探测 ${hiddenRows.length} 首未找到直链的曲目...`);
      try {
        const res = await activeClient.probeRows(hiddenRows);
        if (searchGenRef.current !== genAtStart) return;
        const items = Array.isArray(res.items) ? res.items : [];
        const updatedMap = new Map(items.map((it) => [makeTrackKey(it), it]));
        setSearchResults((prev) => prev.map((r) => updatedMap.get(makeTrackKey(r)) || r));
        const recovered = items.filter((i) => i.downloadable).length;
        setStatusMessage(`重试完成：新找回 ${recovered} 首可用直链`);
        showToast(`重试完成，找回 ${recovered} 首`);
      } catch (err) {
        if (searchGenRef.current === genAtStart) {
          showToast(`重试失败：${err instanceof Error ? err.message : String(err)}`);
        }
      } finally {
        setProbing(false);
      }
    },
    [searching, showToast]
  );

  // 批量下载（使用 settingsRef 防闭包陈旧 + 并发池 + 传递 cover/coverUrl + 修复 lyricOnly 文案）
  const handleDownloadBatch = useCallback(
    async (tracks: SearchTrack[], lyricOnly = false, dlMode: "download" | "cache" = "download") => {
      const activeClient = clientRef.current;
      if (!activeClient || tracks.length === 0) return;

      const curSettings = settingsRef.current;
      const newTasks: DownloadTask[] = tracks.map((track) => ({
        taskId: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        track,
        mode: dlMode,
        status: "queued",
        createdAt: Date.now(),
      }));
      setTasks((prev) => [...newTasks, ...prev].slice(0, 200));
      if (dlMode === "download") {
        showToast(
          lyricOnly
            ? `正在下载歌词：${tracks.length} 首`
            : `已加入下载队列：${tracks.length} 首`
        );
      }

      const concurrency = dlMode === "cache" ? 1 : Math.max(1, Math.min(4, curSettings.workers || 3));
      let cursor = 0;

      const worker = async () => {
        while (cursor < newTasks.length) {
          const task = newTasks[cursor++];
          setTasks((prev) =>
            prev.map((t) => (t.taskId === task.taskId ? { ...t, status: "downloading" } : t))
          );
          try {
            const latestSettings = settingsRef.current;
            const res = await activeClient.downloadOne({
              track: task.track,
              outdir: latestSettings.outdir,
              cachedir: latestSettings.cachedir,
              nameorder: latestSettings.nameorder,
              wantLyric,
              lyricOnly,
              cover: latestSettings.cover,
              mode: dlMode,
            });
            const errText =
              res.error || (res.status === "no_lyric" ? "暂无歌词" : res.ok ? "" : "下载失败");
            setTasks((prev) =>
              prev.map((t) =>
                t.taskId === task.taskId
                  ? {
                      ...t,
                      status: res.ok ? (res.status === "exists" ? "exists" : "done") : "failed",
                      path: res.path,
                      sizetext: res.sizetext,
                      error: errText || undefined,
                    }
                  : t
              )
            );
            if (dlMode === "download") {
              if (res.ok) {
                if (lyricOnly) {
                  showToast(`歌词已保存：${task.track.name}`);
                } else if (res.status === "exists") {
                  showToast(`本地已存在，跳过重复下载：${task.track.name}`);
                } else {
                  const sizeSuffix = res.sizetext ? ` (${res.sizetext})` : "";
                  showToast(`下载完成：${task.track.name}${sizeSuffix}`);
                }
              } else {
                showToast(`下载失败：${task.track.name} (${errText})`);
              }
            }
          } catch (err) {
            const errMsg = err instanceof Error ? err.message : String(err);
            setTasks((prev) =>
              prev.map((t) =>
                t.taskId === task.taskId ? { ...t, status: "failed", error: errMsg } : t
              )
            );
            if (dlMode === "download") {
              showToast(`下载失败：${task.track.name} (${errMsg})`);
            }
          }
        }
      };

      await Promise.all(Array.from({ length: Math.min(concurrency, newTasks.length) }, () => worker()));
      await refreshLocalFiles(activeClient, settingsRef.current.outdir, settingsRef.current.cachedir);
    },
    [wantLyric, refreshLocalFiles, showToast]
  );

  // 拉取歌词：本地/已缓存优先读同级 .lrc，再按需回落在线抓取（带 seq 与 AbortController 守卫）
  const fetchLyricsForTrack = useCallback((track: SearchTrack, seq: number) => {
    const localPath = (track.localPath || "").trim();
    const canFetchOnline = Boolean(
      clientRef.current && track.src && track.src !== "local" && track.id
    );
    if (!localPath && !canFetchOnline) {
      setLyrics([]);
      setLyricsLoading(false);
      return;
    }

    lyricAbortRef.current?.abort();
    const ctrl = new AbortController();
    lyricAbortRef.current = ctrl;
    setLyricsLoading(true);

    void (async () => {
      try {
        if (localPath) {
          try {
            const localLrc = await AppService.readLocalLyric(localPath);
            if (playSeqRef.current !== seq || ctrl.signal.aborted) return;
            if (localLrc && localLrc.trim()) {
              setLyrics(parseLrc(localLrc));
              return;
            }
          } catch {
            // 本地歌词读取失败时若有在线身份则继续回落在线抓取
          }
        }

        if (playSeqRef.current !== seq || ctrl.signal.aborted) return;

        const activeClient = clientRef.current;
        if (activeClient && track.src && track.src !== "local" && track.id) {
          const res = await activeClient.getTrackLyric(track, ctrl.signal);
          if (playSeqRef.current !== seq || ctrl.signal.aborted) return;
          setLyrics(res.ok && res.lrc ? parseLrc(res.lrc) : []);
          return;
        }

        if (playSeqRef.current === seq && !ctrl.signal.aborted) {
          setLyrics([]);
        }
      } catch {
        if (playSeqRef.current === seq && !ctrl.signal.aborted) {
          setLyrics([]);
        }
      } finally {
        if (playSeqRef.current === seq && !ctrl.signal.aborted) {
          setLyricsLoading(false);
        }
      }
    })();
  }, []);

  const syncNowPlaying = useCallback((track: SearchTrack | null, playing: boolean, posSec?: number) => {
    if (!track) return;
    const snap = playerClock.getSnapshot();
    const dur = snap.duration > 0 ? snap.duration : track.duration || 0;
    const pos = posSec !== undefined ? posSec : snap.currentTime;
    void AppService.updateNowPlaying(
      track.name || "",
      track.artist || "",
      track.album || "",
      playing,
      Number.isFinite(dur) ? dur : 0,
      Number.isFinite(pos) ? pos : 0
    ).catch(() => {});
  }, []);

  // 播放真正启动后执行一次副作用（记录最近播放、拉取歌词、延迟 3s 试听缓存；兼容首次直链失效后 refresh=1 重试成功场景）
  const onPlaybackConfirmed = useCallback(
    (track: SearchTrack, seq: number) => {
      if (playSeqRef.current !== seq || startedPlaySeqRef.current === seq) return;
      startedPlaySeqRef.current = seq;

      void MusicStoreService.addRecent(searchTrackToStoreItem(track))
        .then(() => refreshStore())
        .catch(() => {});
      syncNowPlaying(track, true, 0);
      fetchLyricsForTrack(track, seq);

      // 延迟 3s 落盘到试听缓存：
      // - 纯在线曲目（无本地文件）：缓存音频 + 同级 .lrc + 封面 .jpg；
      // - 搜索/收藏命中已有本地文件的在线曲目：不重复下载音频，仅借 Go exists 快速路径补齐缺失的 .lrc / .jpg，且无新音频落盘时不触发多余刷新。
      const isOnlineIdentity = Boolean(track.src && track.src !== "local" && track.id);
      const shouldScheduleCache =
        (!track.localPath && track.src !== "local") ||
        (matchedLocalHitSeqRef.current === seq && isOnlineIdentity);
      if (shouldScheduleCache) {
        if (cacheTimerRef.current !== null) {
          window.clearTimeout(cacheTimerRef.current);
        }
        cacheTimerRef.current = window.setTimeout(() => {
          cacheTimerRef.current = null;
          if (playSeqRef.current !== seq || !clientRef.current) return;
          const latestSettings = settingsRef.current;
          void clientRef.current
            .downloadOne({
              track,
              outdir: latestSettings.outdir,
              cachedir: latestSettings.cachedir,
              nameorder: latestSettings.nameorder,
              wantLyric: true,
              cover: latestSettings.cover !== false,
              mode: "cache",
            })
            .then((res) => {
              if (playSeqRef.current === seq && res.ok && res.status !== "exists") {
                void refreshLocalFiles(
                  clientRef.current,
                  settingsRef.current.outdir,
                  settingsRef.current.cachedir
                );
              }
            })
            .catch(() => {});
        }, 3000);
      }
    },
    [fetchLyricsForTrack, refreshLocalFiles, refreshStore, syncNowPlaying]
  );

  // 播放歌曲（playSeqRef 防快切竞态、AbortError 静默、失败不污染历史/NowPlaying、延迟 3s 缓存）
  const handlePlayTrack = useCallback(
    async (track: SearchTrack, nextQueue?: SearchTrack[], opts?: { fromHistory?: boolean }) => {
      const activeClient = clientRef.current;
      if (!activeClient) {
        showToast("Sidecar 尚未就绪，暂无法播放");
        return;
      }

      if (cacheTimerRef.current !== null) {
        window.clearTimeout(cacheTimerRef.current);
        cacheTimerRef.current = null;
      }
      if (coverUnlockTimerRef.current !== null) {
        window.clearTimeout(coverUnlockTimerRef.current);
        coverUnlockTimerRef.current = null;
      }

      // 本地已下载/已缓存同歌匹配（忽略格式）：命中即零流量秒播本地文件，同时保留原在线 src/id/cover 供歌词/封面/404 回落
      const matchedLocal = !track.localPath
        ? findMatchingLocalFile(
            track,
            localFilesRef.current.downloaded,
            localFilesRef.current.cached
          )
        : null;
      const effectiveTrack: SearchTrack = matchedLocal
        ? { ...track, localPath: matchedLocal.path }
        : track;

      const prevTrack = currentTrackRef.current;
      if (
        !opts?.fromHistory &&
        prevTrack &&
        makeTrackKey(prevTrack) !== makeTrackKey(effectiveTrack)
      ) {
        playHistoryRef.current = [...playHistoryRef.current.slice(-49), prevTrack];
      }

      if (nextQueue && nextQueue.length > 0) {
        setQueue(nextQueue);
        queueRef.current = nextQueue;
      } else if (queueRef.current.length === 0) {
        setQueue([effectiveTrack]);
        queueRef.current = [effectiveTrack];
      }

      const seq = ++playSeqRef.current;
      matchedLocalHitSeqRef.current = matchedLocal ? seq : 0;
      audioRetryRef.current = { seq, retriedRefresh: false, triedOnlineFallback: false };
      setActivePlaySeq(seq);

      // 本地曲目或已自带 http(s) 封面直链时立即解锁（直接读盘或外链，不占 fastLane）；否则错峰等待音频流先拿下 fastLane
      if (effectiveTrack.localPath || /^https?:\/\//i.test(effectiveTrack.cover || "")) {
        setCoverUnlockedSeq(seq);
      } else {
        coverUnlockTimerRef.current = window.setTimeout(() => {
          coverUnlockTimerRef.current = null;
          if (playSeqRef.current === seq) {
            setCoverUnlockedSeq(seq);
          }
        }, 450);
      }

      setCurrentTrack(effectiveTrack);
      currentTrackRef.current = effectiveTrack;
      setLyrics([]);
      setLyricsLoading(false);
      playerClock.reset(effectiveTrack.duration || 0);
      playerClock.setBuffering(true);

      const audio = audioRef.current;
      if (!audio) return;

      const srcUrl = effectiveTrack.localPath
        ? activeClient.buildLocalFileUrl(effectiveTrack.localPath)
        : activeClient.buildStreamUrl(effectiveTrack);
      if (!srcUrl) {
        playerClock.setBuffering(false);
        showToast("媒体代理尚未就绪");
        return;
      }

      audio.src = srcUrl;
      audio.volume = mutedRef.current ? 0 : volumeRef.current / 100;

      try {
        await audio.play();
      } catch (err) {
        if (playSeqRef.current !== seq || isAbortError(err)) {
          return;
        }
        playerClock.setBuffering(false);
        setIsPlaying(false);
        // 交由 <audio> error 事件负责一次自动重解析重试；若为策略/解码拒绝直接提示
        if (audio.error == null) {
          showToast(`播放失败：${err instanceof Error ? err.message : "请检查直链"}`);
        }
        return;
      }

      if (playSeqRef.current !== seq) return;

      setIsPlaying(true);
      playerClock.setBuffering(false);
      onPlaybackConfirmed(effectiveTrack, seq);
    },
    [onPlaybackConfirmed, showToast]
  );

  // 上一首 / 下一首（随机模式不重复当前首 + 上一首支持回退历史）
  const playStep = useCallback(
    (delta: 1 | -1) => {
      const track = currentTrackRef.current;
      const list = queueRef.current;
      if (!track || list.length === 0) return;

      if (loopModeRef.current === "shuffle" && list.length > 1) {
        if (delta === -1 && playHistoryRef.current.length > 0) {
          const prev = playHistoryRef.current.pop()!;
          void handlePlayTrack(prev, undefined, { fromHistory: true });
          return;
        }
        const curKey = makeTrackKey(track);
        const candidates = list.filter((t) => makeTrackKey(t) !== curKey);
        const pool = candidates.length > 0 ? candidates : list;
        const randIdx = Math.floor(Math.random() * pool.length);
        void handlePlayTrack(pool[randIdx]);
        return;
      }

      const curKey = makeTrackKey(track);
      const idx = list.findIndex((t) => makeTrackKey(t) === curKey);
      if (idx === -1) {
        void handlePlayTrack(delta === 1 ? list[0] : list[list.length - 1]);
        return;
      }
      const nextIdx = (idx + delta + list.length) % list.length;
      void handlePlayTrack(list[nextIdx]);
    },
    [handlePlayTrack]
  );

  // 完整 <audio> 生命周期事件监听（不依赖 volume，彻底杜绝拖音量拆装监听）
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;

    const onTime = () => {
      playerClock.setCurrentTime(audio.currentTime);
    };
    const onDuration = () => {
      const seq = playSeqRef.current;
      if (seq > 0) setCoverUnlockedSeq((cur) => (cur === seq ? cur : seq));
      if (Number.isFinite(audio.duration) && audio.duration > 0) {
        playerClock.setDuration(audio.duration);
        syncNowPlaying(currentTrackRef.current, !audio.paused, audio.currentTime);
      }
    };
    const onPlay = () => {
      const seq = playSeqRef.current;
      setIsPlaying(true);
      playerClock.setBuffering(false);
      if (seq > 0) setCoverUnlockedSeq((cur) => (cur === seq ? cur : seq));
      const track = currentTrackRef.current;
      if (track) {
        onPlaybackConfirmed(track, seq);
      }
      syncNowPlaying(track, true, audio.currentTime);
    };
    const onPause = () => {
      setIsPlaying(false);
      syncNowPlaying(currentTrackRef.current, false, audio.currentTime);
    };
    const onWaiting = () => {
      playerClock.setBuffering(true);
    };
    const onPlaying = () => {
      playerClock.setBuffering(false);
    };
    const onEnded = () => {
      if (loopModeRef.current === "one") {
        audio.currentTime = 0;
        playerClock.setCurrentTime(0);
        void audio.play().catch((err) => {
          if (!isAbortError(err)) {
            setIsPlaying(false);
            showToast(`单曲重播失败：${err instanceof Error ? err.message : "未知错误"}`);
          }
        });
      } else {
        playStep(1);
      }
    };
    const onError = () => {
      const seq = playSeqRef.current;
      const track = currentTrackRef.current;
      const activeClient = clientRef.current;
      const retry = audioRetryRef.current;
      if (!track || !activeClient || retry.seq !== seq) {
        playerClock.setBuffering(false);
        setIsPlaying(false);
        return;
      }

      // 1) 本地文件失效（404）且有在线身份时自动回退在线流，并清除失效 localPath 以便重新缓存
      if (
        track.localPath &&
        track.src &&
        track.src !== "local" &&
        track.id &&
        !retry.triedOnlineFallback
      ) {
        retry.triedOnlineFallback = true;
        retry.retriedRefresh = true;
        matchedLocalHitSeqRef.current = 0;
        const onlineTrack: SearchTrack = { ...track, localPath: undefined };
        currentTrackRef.current = onlineTrack;
        setCurrentTrack(onlineTrack);
        playerClock.setBuffering(true);
        audio.src = activeClient.buildStreamUrl(onlineTrack, { refresh: true });
        void audio.play().catch(() => {});
        return;
      }

      // 2) 在线流报错（如 CDN 签名过期）自动带 refresh=1 重解析重试 1 次
      if (!track.localPath && track.src !== "local" && !retry.retriedRefresh) {
        retry.retriedRefresh = true;
        playerClock.setBuffering(true);
        audio.src = activeClient.buildStreamUrl(track, { refresh: true });
        void audio.play().catch(() => {});
        return;
      }

      playerClock.setBuffering(false);
      setIsPlaying(false);
      syncNowPlaying(track, false, audio.currentTime);
      const reason = formatMediaError(audio.error);
      console.error("[audio error]", {
        src: track.src,
        id: track.id,
        ext: track.ext,
        localPath: track.localPath,
        code: audio.error?.code,
        message: audio.error?.message,
      });
      showToast(`播放失败：「${track.name}」${reason}`);
    };

    audio.addEventListener("timeupdate", onTime);
    audio.addEventListener("loadedmetadata", onDuration);
    audio.addEventListener("durationchange", onDuration);
    audio.addEventListener("play", onPlay);
    audio.addEventListener("pause", onPause);
    audio.addEventListener("waiting", onWaiting);
    audio.addEventListener("stalled", onWaiting);
    audio.addEventListener("playing", onPlaying);
    audio.addEventListener("canplay", onPlaying);
    audio.addEventListener("ended", onEnded);
    audio.addEventListener("error", onError);

    return () => {
      audio.removeEventListener("timeupdate", onTime);
      audio.removeEventListener("loadedmetadata", onDuration);
      audio.removeEventListener("durationchange", onDuration);
      audio.removeEventListener("play", onPlay);
      audio.removeEventListener("pause", onPause);
      audio.removeEventListener("waiting", onWaiting);
      audio.removeEventListener("stalled", onWaiting);
      audio.removeEventListener("playing", onPlaying);
      audio.removeEventListener("canplay", onPlaying);
      audio.removeEventListener("ended", onEnded);
      audio.removeEventListener("error", onError);
    };
  }, [onPlaybackConfirmed, playStep, showToast, syncNowPlaying]);

  const togglePlayPause = useCallback(() => {
    const audio = audioRef.current;
    const track = currentTrackRef.current;
    if (!audio || !track) return;
    if (!audio.paused) {
      audio.pause();
    } else {
      void audio.play().catch((err) => {
        if (!isAbortError(err)) {
          setIsPlaying(false);
          showToast(`无法继续播放：${err instanceof Error ? err.message : "请重试"}`);
        }
      });
    }
  }, [showToast]);

  const handleSeekCommit = useCallback(
    (timeSec: number) => {
      const audio = audioRef.current;
      if (!audio || !currentTrackRef.current) return;
      const safe = Math.max(0, Math.min(timeSec, audio.duration || timeSec));
      audio.currentTime = safe;
      playerClock.setCurrentTime(safe);
      syncNowPlaying(currentTrackRef.current, !audio.paused, safe);
    },
    [syncNowPlaying]
  );

  const handleSeekToLine = useCallback(
    (timeSec: number) => {
      handleSeekCommit(timeSec);
      const audio = audioRef.current;
      if (audio && audio.paused && currentTrackRef.current) {
        void audio.play().catch(() => {});
      }
    },
    [handleSeekCommit]
  );

  const handleCycleLoopMode = useCallback(() => {
    setLoopMode((m) => {
      const next: LoopMode = m === "list" ? "one" : m === "one" ? "shuffle" : "list";
      loopModeRef.current = next;
      persistPref("loop_mode", next);
      return next;
    });
  }, [persistPref]);

  const handleVolumeChange = useCallback(
    (v: number) => {
      const clamped = Math.max(0, Math.min(100, Math.round(v)));
      setVolume(clamped);
      volumeRef.current = clamped;
      const nextMuted = clamped === 0;
      setMuted(nextMuted);
      mutedRef.current = nextMuted;
      if (audioRef.current) {
        audioRef.current.volume = clamped / 100;
      }
      if (volumeSaveTimerRef.current !== null) {
        window.clearTimeout(volumeSaveTimerRef.current);
      }
      volumeSaveTimerRef.current = window.setTimeout(() => {
        persistPref("volume", String(clamped));
        persistPref("muted", String(nextMuted));
        volumeSaveTimerRef.current = null;
      }, 280);
    },
    [persistPref]
  );

  const handleToggleMute = useCallback(() => {
    const nextMuted = !mutedRef.current;
    let nextVol = volumeRef.current;
    if (!nextMuted && nextVol === 0) {
      nextVol = 50;
      setVolume(nextVol);
      volumeRef.current = nextVol;
      persistPref("volume", String(nextVol));
    }
    setMuted(nextMuted);
    mutedRef.current = nextMuted;
    if (audioRef.current) {
      audioRef.current.volume = nextMuted ? 0 : nextVol / 100;
    }
    persistPref("muted", String(nextMuted));
  }, [persistPref]);

  const handleToggleSource = useCallback(
    (id: string) => {
      setSelectedSources((prev) => {
        const next = prev.includes(id) ? prev.filter((s) => s !== id) : [...prev, id];
        persistPref("selected_sources", JSON.stringify(next));
        return next;
      });
    },
    [persistPref]
  );

  const handleLimitChange = useCallback(
    (n: number) => {
      const clamped = Math.max(5, Math.min(50, n));
      setLimit(clamped);
      persistPref("search_limit", String(clamped));
    },
    [persistPref]
  );

  const handleWantLyricChange = useCallback(
    (v: boolean) => {
      setWantLyric(v);
      persistPref("want_lyric", String(v));
    },
    [persistPref]
  );

  const handleToggleFavorite = useCallback(
    async (t: SearchTrack) => {
      try {
        const liked = await MusicStoreService.toggleFavorite(searchTrackToStoreItem(t));
        await refreshStore();
        showToast(liked ? `已收藏「${t.name}」` : `已取消收藏「${t.name}」`);
      } catch (err) {
        showToast(`收藏操作失败：${err instanceof Error ? err.message : String(err)}`);
      }
    },
    [refreshStore, showToast]
  );

  const handleOpenAddToPlaylist = useCallback((t: SearchTrack) => {
    setModal({ kind: "addToPlaylist", track: t });
  }, []);

  const handleCreatePlaylist = useCallback(
    async (name: string) => {
      try {
        await MusicStoreService.createPlaylist(name, "");
        await refreshStore();
        showToast(`已创建歌单「${name}」`);
      } catch (err) {
        showToast(`创建歌单失败：${err instanceof Error ? err.message : String(err)}`);
        throw err;
      }
    },
    [refreshStore, showToast]
  );

  const handleRenamePlaylist = useCallback(
    async (id: number, name: string) => {
      try {
        await MusicStoreService.renamePlaylist(id, name);
        await refreshStore();
        showToast(`已重命名为「${name}」`);
      } catch (err) {
        showToast(`重命名失败：${err instanceof Error ? err.message : String(err)}`);
        throw err;
      }
    },
    [refreshStore, showToast]
  );

  const handleDeletePlaylist = useCallback(
    async (id: number) => {
      try {
        await MusicStoreService.deletePlaylist(id);
        if (activePlaylistIdRef.current === id) {
          activePlaylistIdRef.current = null;
          setActivePlaylistTracks([]);
        }
        await refreshStore();
        showToast("已删除歌单");
      } catch (err) {
        showToast(`删除歌单失败：${err instanceof Error ? err.message : String(err)}`);
      }
    },
    [refreshStore, showToast]
  );

  const handleSelectPlaylist = useCallback(
    async (id: number) => {
      const reqSeq = ++playlistReqSeqRef.current;
      activePlaylistIdRef.current = id;
      setPlaylistLoading(true);
      setActivePlaylistTracks([]);
      try {
        const tracks = await MusicStoreService.getPlaylistTracks(id);
        if (playlistReqSeqRef.current !== reqSeq) return;
        setActivePlaylistTracks(Array.isArray(tracks) ? tracks : []);
      } catch (err) {
        if (playlistReqSeqRef.current === reqSeq) {
          showToast(`读取歌单失败：${err instanceof Error ? err.message : String(err)}`);
        }
      } finally {
        if (playlistReqSeqRef.current === reqSeq) {
          setPlaylistLoading(false);
        }
      }
    },
    [showToast]
  );

  const handleRemoveFromPlaylist = useCallback(
    async (plId: number, trackKey: string) => {
      try {
        await MusicStoreService.removeTrackFromPlaylist(plId, trackKey);
        if (activePlaylistIdRef.current === plId) {
          const reqSeq = ++playlistReqSeqRef.current;
          const tracks = await MusicStoreService.getPlaylistTracks(plId);
          if (playlistReqSeqRef.current === reqSeq) {
            setActivePlaylistTracks(Array.isArray(tracks) ? tracks : []);
          }
        }
        await refreshStore();
      } catch (err) {
        showToast(`移除曲目失败：${err instanceof Error ? err.message : String(err)}`);
      }
    },
    [refreshStore, showToast]
  );

  const handleDownloadSingle = useCallback(
    (t: SearchTrack) => {
      void handleDownloadBatch([t], false, "download");
    },
    [handleDownloadBatch]
  );

  const handleDownloadWorkbenchBatch = useCallback(
    (rows: SearchTrack[], lyricOnly?: boolean) => {
      void handleDownloadBatch(rows, Boolean(lyricOnly), "download");
    },
    [handleDownloadBatch]
  );

  const handleRevealPath = useCallback(
    (p: string) => {
      void AppService.revealPath(p).catch((err) => {
        showToast(`无法定位文件：${err instanceof Error ? err.message : String(err)}`);
      });
    },
    [showToast]
  );

  const handleOpenDirectory = useCallback(
    (dir: string) => {
      void AppService.openDirectory(dir).catch((err) => {
        showToast(`无法打开目录：${err instanceof Error ? err.message : String(err)}`);
      });
    },
    [showToast]
  );

  const handleToggleDrawer = useCallback((drawer: Exclude<RightDrawer, null>) => {
    setRightDrawer((cur) => (cur === drawer ? null : drawer));
  }, []);

  const handleToggleLyricsDrawer = useCallback(() => {
    setRightDrawer((cur) => (cur === "lyrics" ? null : "lyrics"));
  }, []);

  const handleRescanLocal = useCallback(async () => {
    await refreshLocalFiles(clientRef.current, settingsRef.current.outdir, settingsRef.current.cachedir);
    await refreshStore();
    showToast("已重扫本地缓存与已下载曲库");
  }, [refreshLocalFiles, refreshStore, showToast]);

  const handleSaveSettings = useCallback(
    async (patch: Partial<SidecarSettings>) => {
      const activeClient = clientRef.current;
      if (!activeClient) {
        showToast("Sidecar 未就绪，无法保存设置");
        return;
      }
      try {
        const res = await activeClient.saveSettings(patch);
        if (res.settings) {
          setSettings(res.settings);
          settingsRef.current = res.settings;
          if (res.settings.nameorder) {
            await MusicStoreService.setPref("nameorder", res.settings.nameorder).catch(() => {});
          }
          if (patch.nameorder !== undefined) {
            await refreshLocalFiles(activeClient, res.settings.outdir, res.settings.cachedir);
          }
        }
        showToast("设置已保存");
      } catch (err) {
        showToast(`保存设置失败：${err instanceof Error ? err.message : String(err)}`);
      }
    },
    [refreshLocalFiles, showToast]
  );

  const handlePickDirectory = useCallback(
    async (target: "outdir" | "cachedir") => {
      try {
        const dir = await AppService.pickDirectory(
          target === "outdir" ? "选择下载输出目录" : "选择试听缓存目录"
        );
        if (dir && clientRef.current) {
          const res = await clientRef.current.saveSettings(
            target === "outdir" ? { outdir: dir } : { cachedir: dir }
          );
          if (res.settings) {
            setSettings(res.settings);
            settingsRef.current = res.settings;
            await refreshLocalFiles(clientRef.current, res.settings.outdir, res.settings.cachedir);
            showToast(target === "outdir" ? "已更新下载目录" : "已更新缓存目录");
          }
        }
      } catch (err) {
        showToast(`选择目录失败：${err instanceof Error ? err.message : String(err)}`);
      }
    },
    [refreshLocalFiles, showToast]
  );

  const handleClearHistory = useCallback(async () => {
    try {
      await MusicStoreService.clearDownloadHistory();
      await refreshLocalFiles(clientRef.current, settingsRef.current.outdir, settingsRef.current.cachedir);
      showToast("下载历史已清空");
    } catch (err) {
      showToast(`清空历史失败：${err instanceof Error ? err.message : String(err)}`);
    }
  }, [refreshLocalFiles, showToast]);

  const handleAddTrackToPlaylist = useCallback(
    async (plId: number, track: SearchTrack) => {
      try {
        await MusicStoreService.addTrackToPlaylist(plId, searchTrackToStoreItem(track));
        if (activePlaylistIdRef.current === plId) {
          const tracks = await MusicStoreService.getPlaylistTracks(plId);
          setActivePlaylistTracks(Array.isArray(tracks) ? tracks : []);
        }
        await refreshStore();
        showToast(`已将「${track.name}」加入歌单`);
      } catch (err) {
        showToast(`加入歌单失败：${err instanceof Error ? err.message : String(err)}`);
      }
    },
    [refreshStore, showToast]
  );

  const handleCreatePlaylistAndAdd = useCallback(
    async (name: string, track: SearchTrack) => {
      try {
        const pl = await MusicStoreService.createPlaylist(name, "");
        await MusicStoreService.addTrackToPlaylist(pl.id, searchTrackToStoreItem(track));
        await refreshStore();
        showToast(`已新建「${name}」并加入曲目`);
      } catch (err) {
        showToast(`新建歌单失败：${err instanceof Error ? err.message : String(err)}`);
      }
    },
    [refreshStore, showToast]
  );

  const handleParseImport = useCallback(async (text: string) => {
    const activeClient = clientRef.current;
    if (!activeClient) {
      return { ok: false, error: "Sidecar 未就绪", playlistName: "", items: [] };
    }
    return activeClient.parseImport({ text });
  }, []);

  const handleScanLibrary = useCallback(async (dir?: string) => {
    const activeClient = clientRef.current;
    if (!activeClient) {
      throw new Error("Sidecar 未就绪");
    }
    return activeClient.scanLibrary(dir);
  }, []);

  const handleQuickSearch = useCallback(
    (kw: string) => {
      setPlayerNav({ kind: "search" });
      setKeyword(kw);
      void handleSearch(kw);
    },
    [handleSearch]
  );

  const handleClearFinishedTasks = useCallback(() => {
    setTasks((prev) =>
      prev.filter((t) => t.status === "queued" || t.status === "downloading")
    );
  }, []);

  const handleRetryLyrics = useCallback(() => {
    const track = currentTrackRef.current;
    if (!track) return;
    fetchLyricsForTrack(track, playSeqRef.current);
  }, [fetchLyricsForTrack]);

  // 全局快捷键：Esc 逐层关闭（全屏歌词 -> 弹窗 -> 右侧抽屉），Space 播放/暂停（自动避开输入控件）
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (fullscreenLyricsOpen) {
          e.preventDefault();
          setFullscreenLyricsOpen(false);
          return;
        }
        if (modal) {
          e.preventDefault();
          setModal(null);
          return;
        }
        if (rightDrawer) {
          e.preventDefault();
          setRightDrawer(null);
        }
        return;
      }

      if (e.code === "Space" && !e.metaKey && !e.ctrlKey && !e.altKey) {
        if (modal) return;
        const target = e.target as HTMLElement | null;
        if (target) {
          const tag = target.tagName;
          if (
            tag === "INPUT" ||
            tag === "TEXTAREA" ||
            tag === "SELECT" ||
            tag === "BUTTON" ||
            tag === "A" ||
            target.isContentEditable
          ) {
            return;
          }
        }
        if (currentTrackRef.current) {
          e.preventDefault();
          togglePlayPause();
        }
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [fullscreenLyricsOpen, modal, rightDrawer, togglePlayPause]);

  const currentTrackKey = currentTrack ? makeTrackKey(currentTrack) : "";
  const currentCoverUrl = useMemo(() => {
    if (!client || !currentTrack) return "";
    if (activePlaySeq === 0 || coverUnlockedSeq !== activePlaySeq) return "";
    return client.buildCoverUrl(currentTrack);
  }, [client, currentTrack, activePlaySeq, coverUnlockedSeq]);
  const currentTrackLiked = Boolean(currentTrackKey && favoriteKeys.has(currentTrackKey));
  const onlineSourcesCount = runtime?.sourcesCount || sources.filter((s) => s.avail).length;

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-[#FAFAFA] text-[#09090B]">
      <audio ref={audioRef} preload="metadata" />

      {/* 顶部单窗口共享标题栏（恒定浅色模式） */}
      <header className="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-[#E4E4E7] bg-white px-4">
        <div className="flex shrink-0 items-center gap-3">
          <div className="flex items-center gap-2">
            <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-[#E11D48] text-xs font-black text-white">
              L
            </span>
            <span className="text-sm font-extrabold tracking-tight whitespace-nowrap text-[#09090B]">
              LenoMusic
            </span>
          </div>

          <button
            type="button"
            onClick={() => switchMode(mode === "player" ? "workbench" : "player")}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-[#E11D48]/30 bg-[#E11D48]/[0.08] px-3 py-1 text-xs font-semibold whitespace-nowrap text-[#E11D48] transition active:scale-[0.97] hover:bg-[#E11D48]/15"
            title="在现代音乐播放器与 LenoMusic 工作台之间一键切换"
          >
            <ArrowLeftRight className="h-3.5 w-3.5" />
            <span>{mode === "player" ? "切换到：下载工作台" : "切换到：现代音乐播放器"}</span>
          </button>
        </div>

        <div className="flex min-w-0 items-center gap-1">
          <span
            title={runtime?.lastError || runtime?.pluginStatus || ""}
            className="mr-1 inline-flex max-w-[220px] items-center gap-1.5 rounded-full bg-[#F4F4F5] px-2.5 py-1 text-[11px] font-medium text-[#52525B]"
          >
            <span
              className={`h-2 w-2 shrink-0 rounded-full ${
                runtime?.started && runtime?.pluginOk !== false ? "bg-[#16A34A]" : "bg-amber-500"
              }`}
            />
            <span className="truncate">
              {runtime?.started
                ? `Sidecar · ${onlineSourcesCount} 音源在线`
                : runtime?.lastError || "Sidecar 启动中..."}
            </span>
          </span>

          {!runtime?.started && (
            <button
              type="button"
              disabled={restartingSidecar}
              onClick={() => void handleRestartSidecar()}
              aria-label="重试启动 Sidecar"
              title="重试启动 Sidecar"
              className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-amber-300 bg-amber-50 px-2 py-1 text-[11px] font-semibold whitespace-nowrap text-amber-800 hover:bg-amber-100 disabled:opacity-50"
            >
              <RefreshCw className={`h-3 w-3 ${restartingSidecar ? "animate-spin" : ""}`} />
              <span>重试</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => setModal("import")}
            className="inline-flex shrink-0 items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-medium whitespace-nowrap text-[#52525B] hover:bg-[#F4F4F5] hover:text-[#09090B]"
            title="歌单导入"
          >
            <FileUp className="h-3.5 w-3.5" />
            <span>歌单导入</span>
          </button>
          <button
            type="button"
            onClick={() => setModal("library")}
            className="inline-flex shrink-0 items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-medium whitespace-nowrap text-[#52525B] hover:bg-[#F4F4F5] hover:text-[#09090B]"
            title="本地音乐库"
          >
            <Library className="h-3.5 w-3.5" />
            <span>音乐库</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setModal("downloads");
              void refreshLocalFiles(
                clientRef.current,
                settingsRef.current.outdir,
                settingsRef.current.cachedir
              );
            }}
            aria-label="下载管理"
            className="relative shrink-0 rounded-lg p-1.5 text-[#52525B] hover:bg-[#F4F4F5] hover:text-[#09090B]"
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
              if (clientRef.current) {
                clientRef.current
                  .getSettings()
                  .then((r) => {
                    if (r.settings) {
                      setSettings(r.settings);
                      settingsRef.current = r.settings;
                    }
                  })
                  .catch(() => {});
              }
            }}
            aria-label="设置"
            className="shrink-0 rounded-lg p-1.5 text-[#52525B] hover:bg-[#F4F4F5] hover:text-[#09090B]"
            title="设置"
          >
            <Settings className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => setModal("about")}
            aria-label="关于"
            className="shrink-0 rounded-lg p-1.5 text-[#52525B] hover:bg-[#F4F4F5] hover:text-[#09090B]"
            title="关于"
          >
            <Info className="h-4 w-4" />
          </button>
        </div>
      </header>

      {/* 主工作区（模式一：现代播放器 / 模式二：下载工作台） */}
      <div className="relative min-h-0 flex-1 overflow-hidden">
        {mode === "player" ? (
          <PlayerMode
            nav={playerNav}
            onNavChange={setPlayerNav}
            searchSeq={searchSeq}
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
            playlistLoading={playlistLoading}
            cachedFiles={cachedFiles}
            downloadedFiles={downloadedFiles}
            currentTrackKey={currentTrackKey}
            onPlayTrack={handlePlayTrack}
            onToggleFavorite={handleToggleFavorite}
            onOpenAddToPlaylist={handleOpenAddToPlaylist}
            onCreatePlaylist={handleCreatePlaylist}
            onRenamePlaylist={handleRenamePlaylist}
            onDeletePlaylist={handleDeletePlaylist}
            onSelectPlaylist={handleSelectPlaylist}
            onRemoveFromPlaylist={handleRemoveFromPlaylist}
            onDownloadTrack={handleDownloadSingle}
            onRevealPath={handleRevealPath}
            onToggleLyricsDrawer={handleToggleLyricsDrawer}
            statusMessage={statusMessage}
          />
        ) : (
          <WorkbenchMode
            keyword={keyword}
            onKeywordChange={setKeyword}
            searching={searching}
            searchingKeyword={searchingKeyword}
            searchSeq={searchSeq}
            searchProgress={searchProgress}
            probing={probing}
            searchResults={searchResults}
            sources={sources}
            selectedSources={selectedSources}
            onToggleSource={handleToggleSource}
            limit={limit}
            onLimitChange={handleLimitChange}
            wantLyric={wantLyric}
            onWantLyricChange={handleWantLyricChange}
            onSearch={handleSearch}
            onCancelSearch={handleCancelSearch}
            onRetryHidden={handleRetryHidden}
            onDownloadBatch={handleDownloadWorkbenchBatch}
            onPlayTrack={handlePlayTrack}
            onToggleFavorite={handleToggleFavorite}
            onOpenAddToPlaylist={handleOpenAddToPlaylist}
            favoriteKeys={favoriteKeys}
            currentTrackKey={currentTrackKey}
            statusMessage={statusMessage}
          />
        )}

        {/* 互斥右侧歌词抽屉 */}
        {rightDrawer === "lyrics" && (
          <LyricsDrawer
            currentTrack={currentTrack}
            lyrics={lyrics}
            lyricsLoading={lyricsLoading}
            onSeekToLine={handleSeekToLine}
            onRetryLyrics={handleRetryLyrics}
            onExpandFullscreen={() => {
              setRightDrawer(null);
              setFullscreenLyricsOpen(true);
            }}
            onClose={() => setRightDrawer(null)}
          />
        )}

        {/* 互斥右侧播放队列抽屉 */}
        {rightDrawer === "queue" && (
          <aside
            aria-label="播放队列"
            className="absolute top-0 right-0 z-30 flex h-full w-80 flex-col border-l border-[#E4E4E7] bg-white/95 shadow-xl backdrop-blur-md"
          >
            <div className="flex items-center justify-between border-b border-[#E4E4E7] px-4 py-3">
              <span className="text-xs font-bold">当前播放队列 ({queue.length})</span>
              <button
                type="button"
                onClick={() => setRightDrawer(null)}
                aria-label="关闭播放队列"
                className="rounded p-1 text-[#71717A] hover:bg-[#F4F4F5]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="flex-1 divide-y divide-[#F4F4F5] overflow-y-auto">
              {queue.length === 0 ? (
                <div className="py-16 text-center text-xs text-[#A1A1AA]">队列为空</div>
              ) : (
                queue.map((t, idx) => {
                  const active = makeTrackKey(t) === currentTrackKey;
                  return (
                    <button
                      key={`${makeTrackKey(t)}-${idx}`}
                      type="button"
                      onClick={() => void handlePlayTrack(t)}
                      className={`flex w-full cursor-pointer items-center justify-between px-4 py-2 text-left text-xs transition-colors ${
                        active
                          ? "bg-[#E11D48]/10 font-semibold text-[#E11D48]"
                          : "hover:bg-[#F4F4F5]"
                      }`}
                    >
                      <span className="truncate">{t.name}</span>
                      <span className="ml-2 shrink-0 text-[11px] text-[#71717A]">{t.artist}</span>
                    </button>
                  );
                })
              )}
            </div>
          </aside>
        )}
      </div>

      {/* 底部全局共享播放条（含专辑封面 + Hover 向上箭头展开全屏歌词） */}
      <PlayerBar
        currentTrack={currentTrack}
        coverUrl={currentCoverUrl}
        isPlaying={isPlaying}
        loopMode={loopMode}
        volume={volume}
        muted={muted}
        rightDrawer={rightDrawer}
        onTogglePlayPause={togglePlayPause}
        onStep={playStep}
        onSeekCommit={handleSeekCommit}
        onCycleLoopMode={handleCycleLoopMode}
        onVolumeChange={handleVolumeChange}
        onToggleMute={handleToggleMute}
        onRescanLocal={() => void handleRescanLocal()}
        onToggleDrawer={handleToggleDrawer}
        onOpenFullscreenLyrics={() => {
          setRightDrawer(null);
          setFullscreenLyricsOpen(true);
        }}
      />

      {/* 从屏幕底部平滑弹出的沉浸式全屏歌词页面 */}
      <FullscreenLyrics
        open={fullscreenLyricsOpen}
        track={currentTrack}
        coverUrl={currentCoverUrl}
        isPlaying={isPlaying}
        liked={currentTrackLiked}
        lyrics={lyrics}
        lyricsLoading={lyricsLoading}
        onClose={() => setFullscreenLyricsOpen(false)}
        onTogglePlayPause={togglePlayPause}
        onStep={playStep}
        onSeekCommit={handleSeekCommit}
        onSeekToLine={handleSeekToLine}
        onToggleFavorite={handleToggleFavorite}
        onDownloadTrack={handleDownloadSingle}
        onRevealPath={handleRevealPath}
        onRetryLyrics={handleRetryLyrics}
      />

      {/* 弹窗集合 */}
      <Modals
        modal={modal}
        onClose={() => setModal(null)}
        runtime={runtime}
        restartingSidecar={restartingSidecar}
        onRestartSidecar={handleRestartSidecar}
        tasks={tasks}
        onClearFinishedTasks={handleClearFinishedTasks}
        history={history}
        downloadedFiles={downloadedFiles}
        settings={settings}
        playlists={playlists}
        onSaveSettings={handleSaveSettings}
        onPickDirectory={handlePickDirectory}
        onOpenDirectory={handleOpenDirectory}
        onClearHistory={handleClearHistory}
        onRevealPath={handleRevealPath}
        onPlayTrack={handlePlayTrack}
        onAddTrackToPlaylist={handleAddTrackToPlaylist}
        onCreatePlaylistAndAdd={handleCreatePlaylistAndAdd}
        onParseImport={handleParseImport}
        onScanLibrary={handleScanLibrary}
        onQuickSearch={handleQuickSearch}
      />

      {/* 轻量 Toast */}
      {toast && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-20 left-1/2 z-50 -translate-x-1/2 rounded-full bg-[#18181B] px-4 py-2 text-xs font-medium text-white shadow-lg"
        >
          {toast}
        </div>
      )}
    </div>
  );
}

export default App;
