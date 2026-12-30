import type { RaceState, ReplayFrame } from './types';
import { clamp } from './rng';
import { angleDelta } from './camera';

/**
 * Race replay recorder and playback helpers.
 *
 * The race loop writes one small sample per sim second: for every car the
 * distance in laps, the lateral offset in metres, the spin angle and the
 * status. Playback interpolates between recorded samples. It never runs the
 * simulation again, so a replay cannot produce a different incident.
 */

export const REPLAY_STEP_S = 2;
export const REPLAY_MAX_FRAMES = 2200;
/** Values per car in a frame: distance, lat, yaw, status. */
export const REPLAY_STRIDE = 4;
export const REPLAY_SPEEDS = [0.25, 0.5, 1, 2, 4];
export const STATUS_CODES = ['running', 'retired', 'finished', 'dsq'] as const;
export type ReplayStatus = (typeof STATUS_CODES)[number];

function statusCode(status: string): number {
  const i = STATUS_CODES.indexOf(status as ReplayStatus);
  return i < 0 ? 0 : i;
}

/** True when the recorder may add a frame for the current sim time. */
export function canRecordFrame(race: RaceState, force = false): boolean {
  if (!race.replay) return false;
  const last = race.replay[race.replay.length - 1];
  if (force) return !last || race.elapsed - last.t > 0.001;
  if (race.replay.length >= REPLAY_MAX_FRAMES) return false;
  if (!last) return true;
  return race.elapsed - last.t >= REPLAY_STEP_S - 1e-6;
}

/** Record the current positions of every car. `force` adds a final frame at the exact time. */
export function recordReplayFrame(race: RaceState, force = false): ReplayFrame | null {
  if (!canRecordFrame(race, force)) return null;
  const c: number[] = [];
  for (const car of race.cars) {
    c.push(Math.round(clamp(car.distance, -2, 999.9999) * 10000));
    c.push(Math.round(clamp(car.lat ?? 0, -40, 40) * 10));
    c.push(Math.round(clamp(car.yaw ?? 0, -Math.PI, Math.PI) * 100));
    c.push(statusCode(car.status));
  }
  const frame: ReplayFrame = { t: Math.round(race.elapsed * 1000) / 1000, c };
  race.replay.push(frame);
  return frame;
}

export interface ReplayCarState {
  driverId: string;
  distance: number;
  lat: number;
  yaw: number;
  status: ReplayStatus;
  /** Lap fraction 0-1 for drawing on the track. */
  frac: number;
}

function decode(frame: ReplayFrame, driverIds: string[]): ReplayCarState[] {
  const out: ReplayCarState[] = [];
  const n = Math.min(driverIds.length, Math.floor(frame.c.length / REPLAY_STRIDE));
  for (let i = 0; i < n; i++) {
    const o = i * REPLAY_STRIDE;
    const distance = frame.c[o] / 10000;
    const f = ((distance % 1) + 1) % 1;
    out.push({
      driverId: driverIds[i],
      distance,
      lat: frame.c[o + 1] / 10,
      yaw: frame.c[o + 2] / 100,
      status: STATUS_CODES[frame.c[o + 3]] ?? 'running',
      frac: f,
    });
  }
  return out;
}

/** Index of the last frame at or before time t. -1 when no frame exists. */
export function replayFrameIndex(race: RaceState, t: number): number {
  const frames = race.replay ?? [];
  if (!frames.length) return -1;
  let lo = 0;
  let hi = frames.length - 1;
  if (t <= frames[0].t) return 0;
  if (t >= frames[hi].t) return hi;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (frames[mid].t <= t) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

export function replayDuration(race: RaceState): number {
  const frames = race.replay ?? [];
  return frames.length ? frames[frames.length - 1].t : 0;
}

export function replayRange(race: RaceState): { from: number; to: number } {
  const frames = race.replay ?? [];
  if (!frames.length) return { from: 0, to: 0 };
  return { from: frames[0].t, to: frames[frames.length - 1].t };
}

/**
 * Car positions at replay time t, interpolated between the recorded samples.
 * Returns null when the race has no recorded frames.
 */
export function replayStatesAt(race: RaceState, t: number): ReplayCarState[] | null {
  const frames = race.replay ?? [];
  if (!frames.length) return null;
  const ids = race.cars.map((c) => c.driverId);
  const i = replayFrameIndex(race, t);
  const f0 = frames[i];
  const f1 = frames[Math.min(frames.length - 1, i + 1)];
  const a = decode(f0, ids);
  if (f1 === f0 || f1.t <= f0.t) return a;
  const k = clamp((t - f0.t) / (f1.t - f0.t), 0, 1);
  const b = decode(f1, ids);
  return a.map((car, idx) => {
    const next = b[idx];
    if (!next || next.status === 'finished') {
      return { ...car, status: k >= 0.5 ? next?.status ?? car.status : car.status };
    }
    const distance = car.distance + (next.distance - car.distance) * k;
    const lat = car.lat + (next.lat - car.lat) * k;
    const yaw = car.yaw + angleDelta(car.yaw, next.yaw) * k;
    const f = ((distance % 1) + 1) % 1;
    return {
      driverId: car.driverId,
      distance,
      lat,
      yaw,
      status: k >= 0.5 ? next.status : car.status,
      frac: f,
    };
  });
}

/** Replay time window around a moment, for example an incident. */
export function replayWindow(race: RaceState, t: number, before = 4, after = 4): { from: number; to: number } {
  const range = replayRange(race);
  if (range.to <= range.from) return { from: range.from, to: range.to };
  return { from: Math.max(range.from, t - before), to: Math.min(range.to, t + after) };
}

export interface ReplayMarker {
  id: string;
  t: number;
  label: string;
}

/** Moments the player can jump to in the replay: every recorded incident. */
export function replayMarkers(race: RaceState): ReplayMarker[] {
  return [...race.incidents]
    .sort((a, b) => a.t - b.t)
    .map((inc) => ({
      id: inc.id,
      t: clamp(inc.t, 0, Math.max(0, replayDuration(race))),
      label: `Lap ${Math.min(inc.lap, race.totalLaps)} · ${inc.type.replace('-', ' ')}`,
    }));
}

/** Estimate of the saved size of the replay in bytes, for the save limit check. */
export function replaySize(race: RaceState): number {
  return (race.replay ?? []).reduce((sum, f) => sum + 12 + f.c.length * 6, 0);
}
