import type { CameraMode, CameraPrefs, RaceState } from './types';
import { clamp } from './rng';

/**
 * Camera model. It decides what the camera should look at (focus point and
 * zoom) for each mode. The display layer applies smoothing and drawing.
 * Nothing here depends on the DOM, so every mode is covered by tests.
 */

export interface CamCar {
  driverId: string;
  distance: number;
  lat: number;
  status: string;
  lapMs?: number;
  position?: number;
}

export interface CameraModeInfo {
  id: CameraMode;
  label: string;
  baseZoom: number;
  help: string;
}

export const CAMERA_MODES: CameraModeInfo[] = [
  { id: 'overview', label: 'Overview', baseZoom: 1, help: 'Shows the whole circuit.' },
  { id: 'follow', label: 'Follow car', baseZoom: 2.0, help: 'Follows one driver.' },
  { id: 'battle', label: 'Battle', baseZoom: 2.3, help: 'Looks at the closest pair of cars.' },
  { id: 'leader', label: 'Leader', baseZoom: 1.8, help: 'Follows the race leader.' },
  { id: 'incident', label: 'Incident', baseZoom: 2.3, help: 'Looks at the latest incident.' },
  { id: 'sector', label: 'Sector', baseZoom: 1.8, help: 'Shows one sector of the lap.' },
  { id: 'manual', label: 'Manual', baseZoom: 1.6, help: 'Move the camera by hand.' },
];

export const CAMERA_ZOOM_MIN = 0.7;
export const CAMERA_ZOOM_MAX = 4.5;
export const CAMERA_SMOOTH_MIN = 0.02;
export const CAMERA_SMOOTH_MAX = 0.6;
export const CAMERA_DISTANCE_MIN = 0.5;
export const CAMERA_DISTANCE_MAX = 2;
export const CAMERA_SPEED_MIN = 0.2;
export const CAMERA_SPEED_MAX = 2;
/** A pair counts as a battle when the gap is under this many seconds. */
export const BATTLE_GAP_SEC = 1.0;

export function defaultCamera(): CameraPrefs {
  return {
    mode: 'overview',
    zoom: 1,
    smoothing: 0.18,
    moveSpeed: 1,
    followDistance: 1,
    autoSwitch: true,
    showLabels: true,
    showInfo: true,
    paused: false,
    targetId: null,
    sector: 1,
  };
}

/** Fill missing fields and clamp every number into its real range. */
export function normaliseCamera(input: Partial<CameraPrefs> | null | undefined): CameraPrefs {
  const d = defaultCamera();
  const p = input ?? {};
  const mode = CAMERA_MODES.some((m) => m.id === p.mode) ? (p.mode as CameraMode) : d.mode;
  const num = (v: unknown, fallback: number, min: number, max: number): number => {
    const n = typeof v === 'number' && Number.isFinite(v) ? v : fallback;
    return clamp(n, min, max);
  };
  const sector = p.sector === 2 || p.sector === 3 ? p.sector : 1;
  return {
    mode,
    zoom: num(p.zoom, d.zoom, CAMERA_ZOOM_MIN, CAMERA_ZOOM_MAX),
    smoothing: num(p.smoothing, d.smoothing, CAMERA_SMOOTH_MIN, CAMERA_SMOOTH_MAX),
    moveSpeed: num(p.moveSpeed, d.moveSpeed, CAMERA_SPEED_MIN, CAMERA_SPEED_MAX),
    followDistance: num(p.followDistance, d.followDistance, CAMERA_DISTANCE_MIN, CAMERA_DISTANCE_MAX),
    autoSwitch: p.autoSwitch !== false,
    showLabels: p.showLabels !== false,
    showInfo: p.showInfo !== false,
    paused: p.paused === true,
    targetId: typeof p.targetId === 'string' && p.targetId ? p.targetId : null,
    sector,
  };
}

export function modeInfo(mode: CameraMode): CameraModeInfo {
  return CAMERA_MODES.find((m) => m.id === mode) ?? CAMERA_MODES[0];
}

function fracOf(distance: number): number {
  const f = distance % 1;
  return f < 0 ? f + 1 : f;
}

/** Cars that are on track or classified, sorted by track position (leader first). */
export function orderedCars(cars: CamCar[]): CamCar[] {
  return cars
    .filter((c) => c.status !== 'retired' && c.status !== 'dsq')
    .sort((a, b) => b.distance - a.distance || (a.position ?? 99) - (b.position ?? 99));
}

export interface Battle {
  aheadId: string;
  behindId: string;
  gapSec: number;
  frac: number;
  lat: number;
}

/** The closest adjacent pair of cars on the same lap, when the gap is under one second. */
export function pickBattle(cars: CamCar[]): Battle | null {
  const order = orderedCars(cars);
  let best: Battle | null = null;
  for (let i = 1; i < order.length; i++) {
    const ahead = order[i - 1];
    const behind = order[i];
    const gapLaps = ahead.distance - behind.distance;
    if (gapLaps <= 0 || gapLaps > 0.5) continue;
    const lapSec = (behind.lapMs ?? 90000) / 1000;
    const gapSec = gapLaps * lapSec;
    if (gapSec > BATTLE_GAP_SEC) continue;
    if (!best || gapSec < best.gapSec) {
      best = {
        aheadId: ahead.driverId,
        behindId: behind.driverId,
        gapSec,
        frac: fracOf((ahead.distance + behind.distance) / 2),
        lat: (ahead.lat + behind.lat) / 2,
      };
    }
  }
  return best;
}

export interface CameraView {
  mode: CameraMode;
  label: string;
  /** Lap fraction to centre on. Null = canvas centre (overview or manual pan). */
  focusFrac: number | null;
  focusLat: number;
  zoom: number;
  targetIds: string[];
  note: string;
}

function leaderView(prefs: CameraPrefs, cars: CamCar[], mode: CameraMode, note: string, zoom: number): CameraView {
  const order = orderedCars(cars);
  const leader = order[0] ?? null;
  if (!leader) {
    return { mode, label: modeInfo(mode).label, focusFrac: null, focusLat: 0, zoom: 1, targetIds: [], note: 'No car is on track.' };
  }
  return {
    mode,
    label: modeInfo(mode).label,
    focusFrac: fracOf(leader.distance),
    focusLat: prefs.mode === 'follow' ? leader.lat : 0,
    zoom,
    targetIds: [leader.driverId],
    note,
  };
}

/**
 * Resolve the camera for the current preferences and race state.
 * `cars` can be the live cars or the cars decoded from a replay frame.
 */
export function resolveCamera(prefs: CameraPrefs, race: RaceState, cars?: CamCar[]): CameraView {
  const list: CamCar[] = cars ?? race.cars;
  const p = normaliseCamera(prefs);
  const info = modeInfo(p.mode);
  const zoomed = (base: number): number => clamp(base * p.zoom, 1.02, CAMERA_ZOOM_MAX);

  if (p.mode === 'overview') {
    return { mode: 'overview', label: info.label, focusFrac: null, focusLat: 0, zoom: 1, targetIds: [], note: 'The whole circuit is in view.' };
  }
  if (p.mode === 'manual') {
    return { mode: 'manual', label: info.label, focusFrac: null, focusLat: 0, zoom: zoomed(info.baseZoom), targetIds: [], note: 'Drag the map or use the arrow buttons to move the camera.' };
  }
  if (p.mode === 'sector') {
    const sector = p.sector === 2 ? 2 : p.sector === 3 ? 3 : 1;
    const mid = (sector - 0.5) / 3;
    const targetIds = list
      .filter((c) => c.status !== 'retired' && c.status !== 'dsq' && Math.min(2, Math.floor(fracOf(c.distance) * 3)) === sector - 1)
      .map((c) => c.driverId);
    return {
      mode: 'sector',
      label: info.label,
      focusFrac: mid,
      focusLat: 0,
      zoom: zoomed(info.baseZoom),
      targetIds,
      note: `Sector ${sector} of 3 is in view.`,
    };
  }
  if (p.mode === 'battle') {
    const pair = pickBattle(list);
    if (!pair) {
      return leaderView(p, list, 'battle', 'No pair is within one second. The camera shows the leader.', zoomed(info.baseZoom));
    }
    return {
      mode: 'battle',
      label: info.label,
      focusFrac: pair.frac,
      focusLat: pair.lat,
      zoom: zoomed(info.baseZoom),
      targetIds: [pair.aheadId, pair.behindId],
      note: `Gap ${pair.gapSec.toFixed(1)} s.`,
    };
  }
  if (p.mode === 'incident') {
    const inc = race.incidents[0] ?? null;
    if (!inc) {
      return leaderView(p, list, 'incident', 'No incident yet. The camera shows the leader.', zoomed(info.baseZoom));
    }
    return {
      mode: 'incident',
      label: info.label,
      focusFrac: clamp(inc.frac, 0, 0.999),
      focusLat: inc.lat ?? 0,
      zoom: zoomed(info.baseZoom),
      targetIds: inc.cars.slice(0, 3),
      note: `Latest incident: lap ${inc.lap}.`,
    };
  }
  if (p.mode === 'leader') {
    return leaderView(p, list, 'leader', 'Following the race leader.', zoomed(info.baseZoom / p.followDistance));
  }
  // Follow car.
  const chosen =
    list.find((c) => c.driverId === p.targetId && c.status !== 'retired' && c.status !== 'dsq') ??
    orderedCars(list)[0] ??
    null;
  if (!chosen) {
    return { mode: 'follow', label: info.label, focusFrac: null, focusLat: 0, zoom: 1, targetIds: [], note: 'No car is on track.' };
  }
  return {
    mode: 'follow',
    label: info.label,
    focusFrac: fracOf(chosen.distance),
    focusLat: chosen.lat,
    zoom: zoomed(info.baseZoom / p.followDistance),
    targetIds: [chosen.driverId],
    note: 'Following the selected driver.',
  };
}

/** True when the camera should switch to a new incident on its own. */
export function shouldAutoSwitch(prefs: CameraPrefs, race: RaceState, lastIncidentId: string | null): boolean {
  const p = normaliseCamera(prefs);
  if (!p.autoSwitch || p.paused || p.mode === 'manual') return false;
  const latest = race.incidents[0] ?? null;
  if (!latest || latest.id === lastIncidentId) return false;
  return true;
}

/**
 * Smooth step for a focus point. Returns the new focus after one frame.
 * `smoothing` is per frame at 60 fps, so longer frames move further.
 */
export function smoothFocus(current: number, target: number, smoothing: number, dtMs: number): number {
  const s = clamp(smoothing, CAMERA_SMOOTH_MIN, CAMERA_SMOOTH_MAX);
  const frames = clamp(dtMs / (1000 / 60), 0, 6);
  const k = 1 - Math.pow(1 - s, frames);
  return current + (target - current) * k;
}

/** Shortest signed difference between two angles, radians. */
export function angleDelta(from: number, to: number): number {
  let d = (to - from) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return d;
}
