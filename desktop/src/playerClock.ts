import { useCallback, useSyncExternalStore } from "react";
import type { LyricLine } from "./types/music";

export interface PlayerClockSnapshot {
  currentTime: number;
  duration: number;
  isBuffering: boolean;
}

type Listener = () => void;

class PlayerClockStore {
  private snapshot: PlayerClockSnapshot = {
    currentTime: 0,
    duration: 0,
    isBuffering: false,
  };
  private listeners = new Set<Listener>();

  subscribe = (listener: Listener): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getSnapshot = (): PlayerClockSnapshot => this.snapshot;

  private emit() {
    for (const listener of this.listeners) {
      listener();
    }
  }

  setCurrentTime(time: number) {
    const safe = Number.isFinite(time) && time >= 0 ? time : 0;
    if (Math.abs(safe - this.snapshot.currentTime) < 0.04 && safe !== 0) {
      return;
    }
    this.snapshot = { ...this.snapshot, currentTime: safe };
    this.emit();
  }

  setDuration(duration: number) {
    const safe = Number.isFinite(duration) && duration >= 0 ? duration : 0;
    if (Math.abs(safe - this.snapshot.duration) < 0.01) {
      return;
    }
    this.snapshot = { ...this.snapshot, duration: safe };
    this.emit();
  }

  setBuffering(isBuffering: boolean) {
    if (this.snapshot.isBuffering === isBuffering) return;
    this.snapshot = { ...this.snapshot, isBuffering };
    this.emit();
  }

  reset(duration = 0) {
    const safeDur = Number.isFinite(duration) && duration >= 0 ? duration : 0;
    this.snapshot = {
      currentTime: 0,
      duration: safeDur,
      isBuffering: false,
    };
    this.emit();
  }
}

export const playerClock = new PlayerClockStore();

export function usePlayerClock(): PlayerClockSnapshot {
  return useSyncExternalStore(playerClock.subscribe, playerClock.getSnapshot, playerClock.getSnapshot);
}

/**
 * Only re-renders the consumer when the active lyric line index actually changes
 * (typically once every 3-5 seconds instead of 4 times per second).
 */
export function useActiveLyricIndex(lyrics: LyricLine[]): number {
  const getIndex = useCallback(() => {
    if (lyrics.length === 0) return -1;
    const t = playerClock.getSnapshot().currentTime;
    let idx = -1;
    for (let i = 0; i < lyrics.length; i++) {
      if (lyrics[i].timeSec <= t + 0.25) {
        idx = i;
      } else {
        break;
      }
    }
    return idx;
  }, [lyrics]);

  return useSyncExternalStore(playerClock.subscribe, getIndex, getIndex);
}
