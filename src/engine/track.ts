import type { Circuit } from './types';
import { clamp } from './rng';

/**
 * Track geometry and track-limit model.
 *
 * The circuit stores a closed top-down layout line in layout units. This module
 * adds a metric scale derived from the reference lap time, a track width, kerbs,
 * run-off, a gravel bed, a barrier line, corner positions, DRS zones and a pit
 * lane. Widths and the length scale are model values, not measured track data.
 */

/* Car dimensions: typical Formula 1 car values (model constants). */
export const CAR_LENGTH_M = 5.6;
export const CAR_WIDTH_M = 2.0;
/** Wheel centre offset from the car centre line, metres. */
export const WHEEL_HALF_M = 0.8;
/** Half of the tyre width, metres. */
export const TYRE_HALF_WIDTH_M = 0.21;

/* Track widths: model values, not measured at each circuit. */
export const TRACK_HALF_WIDTH_M = 6.0;
export const KERB_WIDTH_M = 1.0;
export const RUNOFF_WIDTH_M = 10.0;
export const GRAVEL_WIDTH_M = 8.0;
export const BARRIER_M = TRACK_HALF_WIDTH_M + KERB_WIDTH_M + RUNOFF_WIDTH_M + GRAVEL_WIDTH_M;
/** Average speed used to turn the reference lap time into an estimated length. */
export const AVG_LAP_KPH = 212;

/** Minimum centre-to-centre gap of two cars following each other, in metres. */
export const HOLD_GAP_M = CAR_LENGTH_M + 0.6;
/** Lateral centre-to-centre gap needed for a clean pass, in metres. */
export const PASS_CLEAR_M = CAR_WIDTH_M + 0.35;

export interface TrackCorner {
  number: number;
  frac: number;
  /** +1 = right-hand turn on screen, -1 = left-hand turn. */
  direction: 1 | -1;
  /** 0-100, from the layout turn angle. */
  sharpness: number;
}

export interface DrsZone {
  from: number;
  to: number;
}

export interface PitLane {
  entry: number;
  exit: number;
  /** +1 = inside is the positive lateral side, -1 = negative side. */
  side: 1 | -1;
  /** Distance from the track centre line to the pit lane centre, metres. */
  offsetM: number;
}

export interface TrackGeo {
  circuitId: string;
  /** Closed layout line: first point is repeated at the end. Layout units. */
  pts: [number, number][];
  cum: number[];
  totalUnits: number;
  /** Estimated lap length in metres. */
  lengthM: number;
  metresPerUnit: number;
  /** Widths in layout units. */
  halfWidthU: number;
  kerbU: number;
  runoffU: number;
  gravelU: number;
  barrierU: number;
  corners: TrackCorner[];
  drs: DrsZone[];
  /** Sector boundary fractions. */
  sectors: [number, number];
  pit: PitLane;
}

export interface TrackPoint {
  x: number;
  y: number;
  angle: number;
}

/** Estimated circuit length in kilometres. Labelled as an estimate in the UI. */
export function estimateLengthKm(circuit: Circuit): number {
  return Math.round(((circuit.baseLap * AVG_LAP_KPH) / 3600) * 100) / 100;
}

const cache = new Map<string, TrackGeo>();

/** Build, or return the cached copy of, the track geometry for a circuit. */
export function buildTrack(circuit: Circuit): TrackGeo {
  const l0 = circuit.layout[0] ?? [0, 0];
  const key = `${circuit.id}|${circuit.baseLap}|${circuit.corners}|${circuit.drsZones}|${circuit.layout.length}|${l0[0].toFixed(2)},${l0[1].toFixed(2)}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const geo = computeTrack(circuit);
  if (cache.size > 40) cache.clear();
  cache.set(key, geo);
  return geo;
}

function computeTrack(circuit: Circuit): TrackGeo {
  const layout = circuit.layout.length >= 3 ? circuit.layout : ([[0, 0], [1, 0], [1, 1], [0, 1]] as [number, number][]);
  const pts: [number, number][] = layout.map((p) => [p[0], p[1]]);
  pts.push([pts[0][0], pts[0][1]]);
  const cum = [0];
  let totalUnits = 0;
  for (let i = 1; i < pts.length; i++) {
    totalUnits += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
    cum.push(totalUnits);
  }
  totalUnits = Math.max(totalUnits, 1e-6);
  const lengthM = estimateLengthKm(circuit) * 1000;
  const metresPerUnit = lengthM / totalUnits;
  const corners = detectCorners(pts, cum, totalUnits, circuit.corners);
  const drs = pickDrsZones(pts, cum, totalUnits, Math.max(0, Math.round(circuit.drsZones)));

  // Pit lane sits on the inside of the loop beside the start and finish line.
  let cx = 0;
  let cy = 0;
  for (const p of layout) {
    cx += p[0];
    cy += p[1];
  }
  cx /= layout.length;
  cy /= layout.length;
  const p0 = pts[0];
  const p1 = pts[1];
  const seg = Math.atan2(p1[1] - p0[1], p1[0] - p0[0]);
  // Normal pointing toward the centre of the loop.
  const nx = -Math.sin(seg);
  const ny = Math.cos(seg);
  const side: 1 | -1 = nx * (cx - p0[0]) + ny * (cy - p0[1]) >= 0 ? 1 : -1;

  const geo: TrackGeo = {
    circuitId: circuit.id,
    pts,
    cum,
    totalUnits,
    lengthM,
    metresPerUnit,
    halfWidthU: TRACK_HALF_WIDTH_M / metresPerUnit,
    kerbU: KERB_WIDTH_M / metresPerUnit,
    runoffU: RUNOFF_WIDTH_M / metresPerUnit,
    gravelU: GRAVEL_WIDTH_M / metresPerUnit,
    barrierU: BARRIER_M / metresPerUnit,
    corners,
    drs,
    sectors: [1 / 3, 2 / 3],
    pit: { entry: 0.94, exit: 0.06, side, offsetM: TRACK_HALF_WIDTH_M + KERB_WIDTH_M + 2.6 },
  };
  return geo;
}

function detectCorners(pts: [number, number][], cum: number[], total: number, count: number): TrackCorner[] {
  const n = pts.length - 1;
  if (n < 4) return [];
  const turn: number[] = [];
  for (let i = 0; i < n; i++) {
    const a = pts[(i - 1 + n) % n];
    const b = pts[i];
    const c = pts[(i + 1) % n];
    const a1 = Math.atan2(b[1] - a[1], b[0] - a[0]);
    const a2 = Math.atan2(c[1] - b[1], c[0] - b[0]);
    let d = a2 - a1;
    while (d > Math.PI) d -= Math.PI * 2;
    while (d < -Math.PI) d += Math.PI * 2;
    turn.push(d);
  }
  const score = turn.map((_, i) => Math.abs(turn[(i - 1 + n) % n]) + 2 * Math.abs(turn[i]) + Math.abs(turn[(i + 1) % n]));
  const picks: number[] = [];
  const order = Array.from({ length: n }, (_, i) => i).sort((i, j) => score[j] - score[i]);
  for (const i of order) {
    if (picks.length >= Math.max(0, count)) break;
    if (score[i] <= 0.02) break;
    if (picks.some((p) => Math.min(Math.abs(p - i), n - Math.abs(p - i)) < 3)) continue;
    picks.push(i);
  }
  picks.sort((a, b) => a - b);
  return picks.map((i, k) => ({
    number: k + 1,
    frac: cum[i] / total,
    direction: turn[i] >= 0 ? 1 : -1,
    sharpness: clamp(Math.round((Math.abs(turn[i]) / 0.3) * 100), 0, 100),
  }));
}

function pickDrsZones(pts: [number, number][], cum: number[], total: number, count: number): DrsZone[] {
  if (count <= 0) return [];
  const bins = 50;
  const turn = new Array<number>(bins).fill(0);
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[(i - 1 + pts.length) % (pts.length - 1)];
    const b = pts[i];
    const c = pts[i + 1];
    const a1 = Math.atan2(b[1] - a[1], b[0] - a[0]);
    const a2 = Math.atan2(c[1] - b[1], c[0] - b[0]);
    let d = a2 - a1;
    while (d > Math.PI) d -= Math.PI * 2;
    while (d < -Math.PI) d += Math.PI * 2;
    const bin = Math.min(bins - 1, Math.floor((cum[i] / total) * bins));
    turn[bin] += Math.abs(d);
  }
  const width = 4; // 8 % of the lap: about 300-500 m
  const starts: { start: number; cost: number }[] = [];
  for (let s = 1; s < bins - width - 1; s++) {
    let cost = 0;
    for (let k = -1; k <= width; k++) cost += turn[(s + k + bins) % bins] * (k === -1 || k === width ? 1.5 : 1);
    starts.push({ start: s, cost });
  }
  starts.sort((a, b) => a.cost - b.cost);
  const chosen: number[] = [];
  for (const c of starts) {
    if (chosen.length >= count) break;
    const gap = 2;
    if (chosen.some((s) => c.start < s + width + gap && s < c.start + width + gap)) continue;
    chosen.push(c.start);
  }
  chosen.sort((a, b) => a - b);
  return chosen.map((s) => ({ from: s / bins, to: (s + width) / bins }));
}

/** Point and heading on the track centre line at a lap fraction. */
export function trackPoint(geo: TrackGeo, frac: number): TrackPoint {
  let f = frac % 1;
  if (f < 0) f += 1;
  const target = f * geo.totalUnits;
  let lo = 0;
  let hi = geo.cum.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (geo.cum[mid] < target) lo = mid + 1;
    else hi = mid;
  }
  const i = Math.max(1, lo);
  const segLen = geo.cum[i] - geo.cum[i - 1] || 1;
  const t = (target - geo.cum[i - 1]) / segLen;
  const a = geo.pts[i - 1];
  const b = geo.pts[i];
  return {
    x: a[0] + (b[0] - a[0]) * t,
    y: a[1] + (b[1] - a[1]) * t,
    angle: Math.atan2(b[1] - a[1], b[0] - a[0]),
  };
}

/** Point on the track at a lap fraction and a lateral offset in metres (positive = driver's right). */
export function pointWithOffset(geo: TrackGeo, frac: number, latM: number): TrackPoint {
  const p = trackPoint(geo, frac);
  const u = latM / geo.metresPerUnit;
  return { x: p.x - Math.sin(p.angle) * u, y: p.y + Math.cos(p.angle) * u, angle: p.angle };
}

/** Normalised offset of a point from the centre line, in metres. Positive = right of the direction of travel. */
export function lateralOfPoint(geo: TrackGeo, frac: number, x: number, y: number): number {
  const p = trackPoint(geo, frac);
  const dx = x - p.x;
  const dy = y - p.y;
  const u = -Math.sin(p.angle) * dx + Math.cos(p.angle) * dy;
  return u * geo.metresPerUnit;
}

/* ------------------------------------------------------------------ */
/* Track limits                                                        */
/* ------------------------------------------------------------------ */

export type WheelState = 'track' | 'kerb' | 'outside';
export type TrackZone = 'track' | 'kerb' | 'runoff' | 'gravel' | 'barrier';

export interface TrackLimitState {
  /** Front left, front right, rear left, rear right. */
  wheels: [WheelState, WheelState, WheelState, WheelState];
  /** Number of wheels completely outside the white line. */
  wheelsOutside: number;
  /** A wheel is over the white line or on a kerb, but no wheel is completely outside. */
  onKerb: boolean;
  /** All four wheels are completely outside the white line. */
  offTrack: boolean;
  /** Where the car centre is, measured from the white line outward. */
  zone: TrackZone;
  /** Car centre offset from the track centre line, metres. */
  latM: number;
}

/**
 * Track limits for a car at a lap fraction with a lateral offset in metres.
 * A wheel counts as outside only when the whole tyre is beyond the white line.
 * Touching the line or riding the kerb is legal in this model.
 */
export function trackLimitState(geo: TrackGeo, frac: number, latM: number): TrackLimitState {
  void frac;
  const limit = TRACK_HALF_WIDTH_M;
  const wheels: [WheelState, WheelState, WheelState, WheelState] = ['track', 'track', 'track', 'track'];
  let outsideSides = 0;
  let touchSides = 0;
  const sides = [-1, 1];
  for (let si = 0; si < 2; si++) {
    const wl = latM + sides[si] * WHEEL_HALF_M;
    const dist = Math.abs(wl);
    let state: WheelState = 'track';
    if (dist - TYRE_HALF_WIDTH_M > limit) {
      state = 'outside';
      outsideSides += 1;
    } else if (dist + TYRE_HALF_WIDTH_M > limit) {
      state = 'kerb';
      touchSides += 1;
    }
    // Each side has a front wheel and a rear wheel.
    wheels[si === 0 ? 0 : 1] = state;
    wheels[si === 0 ? 2 : 3] = state;
  }
  const wheelsOutside = outsideSides * 2;
  const touching = touchSides * 2;
  const d = Math.abs(latM);
  const zone: TrackZone =
    d <= limit ? 'track'
      : d <= limit + KERB_WIDTH_M ? 'kerb'
        : d <= limit + KERB_WIDTH_M + RUNOFF_WIDTH_M ? 'runoff'
          : d <= BARRIER_M ? 'gravel' : 'barrier';
  return {
    wheels,
    wheelsOutside,
    onKerb: touching > 0 && wheelsOutside === 0,
    offTrack: outsideSides === 2,
    zone,
    latM,
  };
}

/** Nearest corner to a lap fraction, or null when the car is far from every corner. */
export function cornerNear(geo: TrackGeo, frac: number, maxFrac = 0.035): TrackCorner | null {
  let best: TrackCorner | null = null;
  let bestD = Infinity;
  for (const c of geo.corners) {
    let d = Math.abs(c.frac - frac);
    d = Math.min(d, 1 - d);
    if (d < bestD) {
      bestD = d;
      best = c;
    }
  }
  return best && bestD <= maxFrac ? best : null;
}

/** Turn number for a lap fraction. Uses the nearest corner, else 0 (not at a corner). */
export function turnNumberAt(geo: TrackGeo, frac: number): number {
  return cornerNear(geo, frac)?.number ?? 0;
}

/** Text for the wheels that are outside the white line, for example "left front and left rear". */
export function wheelNames(state: TrackLimitState): string {
  const names = ['front left', 'front right', 'rear left', 'rear right'];
  return state.wheels.map((w, i) => (w === 'outside' ? names[i] : '')).filter(Boolean).join(', ');
}
