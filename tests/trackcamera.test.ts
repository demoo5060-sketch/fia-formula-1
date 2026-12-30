import { describe, expect, it } from 'vitest';
import { createWorld, prepareWeekend } from '../src/engine/world';
import { finalizeRace, startRace, stepRace } from '../src/engine/race';
import { autoResolveSteward } from '../src/engine/stewards';
import {
  BARRIER_M,
  GRAVEL_WIDTH_M,
  KERB_WIDTH_M,
  RUNOFF_WIDTH_M,
  TRACK_HALF_WIDTH_M,
  buildTrack,
  cornerNear,
  estimateLengthKm,
  lateralOfPoint,
  pointWithOffset,
  trackLimitState,
  trackPoint,
  turnNumberAt,
  wheelNames,
} from '../src/engine/track';
import {
  BATTLE_GAP_SEC,
  CAMERA_ZOOM_MAX,
  defaultCamera,
  normaliseCamera,
  pickBattle,
  resolveCamera,
  shouldAutoSwitch,
  smoothFocus,
  angleDelta,
} from '../src/engine/camera';
import {
  REPLAY_STEP_S,
  recordReplayFrame,
  replayDuration,
  replayMarkers,
  replayRange,
  replaySize,
  replayStatesAt,
  replayWindow,
} from '../src/engine/replay';
import type { CameraPrefs, RaceState } from '../src/engine/types';

function newWorld(seed = 2026) {
  return createWorld({ mode: 'career', preset: 'fictional', seed, races: 5, presidentName: 'Adam' });
}

function newRace(seed = 4040) {
  const world = newWorld(seed);
  prepareWeekend(world);
  const race = startRace(world, { autoControl: false });
  return { world, race };
}

describe('track geometry', () => {
  it('builds a closed circuit with the recorded corner count and DRS zones', () => {
    const world = newWorld(77);
    for (const round of world.calendar) {
      const geo = buildTrack(round.circuit);
      expect(geo.pts[0]).toEqual(geo.pts[geo.pts.length - 1]);
      expect(geo.corners).toHaveLength(round.circuit.corners);
      expect(geo.drs.length).toBeGreaterThanOrEqual(1);
      expect(geo.drs.length).toBeLessThanOrEqual(round.circuit.drsZones);
      // Length is the labelled estimate from the reference lap time.
      expect(geo.lengthM).toBeCloseTo(estimateLengthKm(round.circuit) * 1000, 3);
      expect(geo.lengthM).toBeGreaterThan(2500);
      expect(geo.lengthM).toBeLessThan(8000);
      // Corners are numbered in lap order and sit inside the lap.
      for (let i = 0; i < geo.corners.length; i++) {
        expect(geo.corners[i].number).toBe(i + 1);
        expect(geo.corners[i].frac).toBeGreaterThanOrEqual(0);
        expect(geo.corners[i].frac).toBeLessThan(1);
        if (i > 0) expect(geo.corners[i].frac).toBeGreaterThan(geo.corners[i - 1].frac);
        expect([1, -1]).toContain(geo.corners[i].direction);
      }
      for (const z of geo.drs) {
        expect(z.from).toBeGreaterThanOrEqual(0);
        expect(z.to).toBeGreaterThan(z.from);
        expect(z.to).toBeLessThan(1);
      }
    }
  });

  it('returns a continuous point and heading for a lap fraction', () => {
    const geo = buildTrack(newWorld().calendar[0].circuit);
    const start = trackPoint(geo, 0);
    expect(start.x).toBeCloseTo(geo.pts[0][0], 6);
    expect(start.y).toBeCloseTo(geo.pts[0][1], 6);
    // Fraction 1 is the same point as fraction 0.
    const wrap = trackPoint(geo, 1);
    expect(wrap.x).toBeCloseTo(start.x, 6);
    // A small step along the lap moves a small distance.
    const a = trackPoint(geo, 0.4);
    const b = trackPoint(geo, 0.405);
    const movedM = Math.hypot(b.x - a.x, b.y - a.y) * geo.metresPerUnit;
    expect(movedM).toBeGreaterThan(1);
    expect(movedM).toBeLessThan(geo.lengthM * 0.05);
  });

  it('converts between lateral metres and a point on the track', () => {
    const geo = buildTrack(newWorld().calendar[0].circuit);
    for (const lat of [-5, 0, 3.5, 9]) {
      const p = pointWithOffset(geo, 0.28, lat);
      expect(lateralOfPoint(geo, 0.28, p.x, p.y)).toBeCloseTo(lat, 5);
    }
    // Positive lateral offset is to the right of the direction of travel.
    const c = trackPoint(geo, 0.2);
    const r = pointWithOffset(geo, 0.2, 5);
    const dx = r.x - c.x;
    const dy = r.y - c.y;
    const normal = -Math.sin(c.angle) * dx + Math.cos(c.angle) * dy;
    expect(normal).toBeGreaterThan(0);
  });

  it('finds the nearest corner and turn number', () => {
    const geo = buildTrack(newWorld().calendar[0].circuit);
    for (const corner of geo.corners) {
      expect(turnNumberAt(geo, corner.frac)).toBe(corner.number);
    }
    // Find a point at least 0.04 of a lap from every corner: no turn number there.
    let far: number | null = null;
    for (let f = 0; f < 0.05 && far === null; f += 0.001) {
      if (!cornerNear(geo, f, 0.035)) far = f;
    }
    if (far !== null) expect(turnNumberAt(geo, far)).toBe(0);
  });
});

describe('track limits model', () => {
  const geo = buildTrack(newWorld().calendar[0].circuit);

  it('keeps a car inside the white line on track', () => {
    const s = trackLimitState(geo, 0.3, 0);
    expect(s.wheelsOutside).toBe(0);
    expect(s.offTrack).toBe(false);
    expect(s.onKerb).toBe(false);
    expect(s.zone).toBe('track');
    expect(s.wheels).toEqual(['track', 'track', 'track', 'track']);
  });

  it('does not call a car off track when it touches the line or rides a kerb', () => {
    const kerb = trackLimitState(geo, 0.3, 5.4);
    expect(kerb.onKerb).toBe(true);
    expect(kerb.wheelsOutside).toBe(0);
    expect(kerb.offTrack).toBe(false);
    // Two wheels are fully over the line, but not all four: still not off track.
    const two = trackLimitState(geo, 0.3, 6.2);
    expect(two.wheelsOutside).toBe(2);
    expect(two.offTrack).toBe(false);
    expect(wheelNames(two)).toBe('front right, rear right');
  });

  it('counts a car as off track only when all four wheels are outside the white line', () => {
    // Two wheels over the line: outside the track, but not off track.
    const two = trackLimitState(geo, 0.3, 6.5);
    expect(two.wheelsOutside).toBe(2);
    expect(two.offTrack).toBe(false);
    expect(wheelNames(two)).toBe('front right, rear right');
    // Just before the inside wheel crosses: still two wheels.
    expect(trackLimitState(geo, 0.3, 7.0).offTrack).toBe(false);
    // Just after: all four wheels are outside.
    expect(trackLimitState(geo, 0.3, 7.02).offTrack).toBe(true);
    const off = trackLimitState(geo, 0.3, 7.2);
    expect(off.wheelsOutside).toBe(4);
    expect(off.offTrack).toBe(true);
    expect(off.wheels).toEqual(['outside', 'outside', 'outside', 'outside']);
    expect(wheelNames(off)).toBe('front left, front right, rear left, rear right');
    // Left side: two wheels over the line first, then all four.
    const leftTwo = trackLimitState(geo, 0.3, -7.0);
    expect(leftTwo.wheelsOutside).toBe(2);
    expect(leftTwo.offTrack).toBe(false);
    expect(wheelNames(leftTwo)).toBe('front left, rear left');
    const left = trackLimitState(geo, 0.3, -7.5);
    expect(left.wheelsOutside).toBe(4);
    expect(left.offTrack).toBe(true);
  });

  it('reports the zone outward from the white line: kerb, run-off, gravel, barrier', () => {
    const at = (lat: number) => trackLimitState(geo, 0.3, lat).zone;
    expect(at(TRACK_HALF_WIDTH_M)).toBe('track');
    expect(at(TRACK_HALF_WIDTH_M + KERB_WIDTH_M - 0.01)).toBe('kerb');
    expect(at(TRACK_HALF_WIDTH_M + KERB_WIDTH_M + 0.01)).toBe('runoff');
    expect(at(TRACK_HALF_WIDTH_M + KERB_WIDTH_M + RUNOFF_WIDTH_M - 0.01)).toBe('runoff');
    expect(at(TRACK_HALF_WIDTH_M + KERB_WIDTH_M + RUNOFF_WIDTH_M + 0.01)).toBe('gravel');
    expect(at(TRACK_HALF_WIDTH_M + KERB_WIDTH_M + RUNOFF_WIDTH_M + GRAVEL_WIDTH_M + 0.01)).toBe('barrier');
    expect(BARRIER_M).toBeCloseTo(TRACK_HALF_WIDTH_M + KERB_WIDTH_M + RUNOFF_WIDTH_M + GRAVEL_WIDTH_M, 6);
  });
});

function raceForCamera(): RaceState {
  const { race } = newRace(505);
  // Put the field on known positions.
  race.cars.forEach((c, i) => {
    c.distance = 10 - i * 0.03;
    c.lat = (i % 3) * 1.5 - 1.5;
    c.status = 'running';
    c.position = i + 1;
    c.lapMs = 90000;
  });
  race.incidents.unshift({
    id: 'inc-1', t: 100, lap: 4, type: 'collision', cars: [race.cars[2].driverId, race.cars[3].driverId],
    frac: 0.42, lat: 2.5, description: 'Contact.', severity: 'medium', recommended: 'Review.', handled: false, caseId: null,
  });
  return race;
}

describe('camera system', () => {
  it('starts in overview with safe defaults', () => {
    const d = defaultCamera();
    expect(d.mode).toBe('overview');
    expect(d.zoom).toBe(1);
    expect(d.autoSwitch).toBe(true);
    expect(d.showLabels).toBe(true);
    expect(d.targetId).toBeNull();
  });

  it('clamps every camera setting into its real range', () => {
    const p = normaliseCamera({ mode: 'bogus' as CameraPrefs['mode'], zoom: 99, smoothing: 0, moveSpeed: -5, followDistance: 9, sector: 7 as 1, targetId: '' });
    expect(p.mode).toBe('overview');
    expect(p.zoom).toBe(CAMERA_ZOOM_MAX);
    expect(p.smoothing).toBeGreaterThan(0);
    expect(p.moveSpeed).toBeGreaterThan(0);
    expect(p.followDistance).toBeLessThanOrEqual(2);
    expect(p.sector).toBe(1);
    expect(p.targetId).toBeNull();
    const low = normaliseCamera({ zoom: -3, followDistance: 0 });
    expect(low.zoom).toBeGreaterThan(0);
    expect(low.followDistance).toBe(0.5);
    // Missing input gives defaults, never undefined.
    expect(normaliseCamera(null).mode).toBe('overview');
  });

  it('overview shows the whole circuit at zoom 1', () => {
    const race = raceForCamera();
    const v = resolveCamera({ ...defaultCamera(), mode: 'overview', zoom: 3 }, race);
    expect(v.focusFrac).toBeNull();
    expect(v.zoom).toBe(1);
  });

  it('follow camera centres on the selected driver and uses the follow distance', () => {
    const race = raceForCamera();
    const target = race.cars[4];
    const v = resolveCamera({ ...defaultCamera(), mode: 'follow', targetId: target.driverId, followDistance: 2 }, race);
    expect(v.targetIds).toEqual([target.driverId]);
    expect(v.focusFrac).toBeCloseTo(target.distance % 1, 6);
    expect(v.focusLat).toBeCloseTo(target.lat, 6);
    // A longer follow distance shows more track: lower zoom.
    const close = resolveCamera({ ...defaultCamera(), mode: 'follow', targetId: target.driverId, followDistance: 0.5 }, race);
    expect(close.zoom).toBeGreaterThan(v.zoom);
    // Unknown target falls back to the leader.
    const fallback = resolveCamera({ ...defaultCamera(), mode: 'follow', targetId: 'nobody' }, race);
    expect(fallback.targetIds).toEqual([race.cars[0].driverId]);
  });

  it('leader camera follows the race leader', () => {
    const race = raceForCamera();
    const v = resolveCamera({ ...defaultCamera(), mode: 'leader' }, race);
    expect(v.targetIds).toEqual([race.cars[0].driverId]);
    expect(v.focusFrac).toBeCloseTo(race.cars[0].distance % 1, 6);
    expect(v.zoom).toBeGreaterThan(1);
  });

  it('battle camera finds the closest pair within one second', () => {
    const race = raceForCamera();
    // Make cars 1 and 2 a half-second apart, the rest far back.
    race.cars[0].distance = 10;
    race.cars[1].distance = 10 - 0.5 / 90;
    for (let i = 2; i < race.cars.length; i++) race.cars[i].distance = 8 - i * 0.05;
    const pair = pickBattle(race.cars);
    expect(pair).not.toBeNull();
    expect([pair!.aheadId, pair!.behindId]).toEqual([race.cars[0].driverId, race.cars[1].driverId]);
    expect(pair!.gapSec).toBeCloseTo(0.5, 1);
    expect(pair!.gapSec).toBeLessThan(BATTLE_GAP_SEC);
    const v = resolveCamera({ ...defaultCamera(), mode: 'battle' }, race);
    expect(v.targetIds).toEqual([race.cars[0].driverId, race.cars[1].driverId]);
    expect(v.zoom).toBeGreaterThan(1.5);
    // No close pair: the camera falls back to the leader and says so.
    for (let i = 1; i < race.cars.length; i++) race.cars[i].distance = 5 - i * 0.1;
    const none = resolveCamera({ ...defaultCamera(), mode: 'battle' }, race);
    expect(none.targetIds).toEqual([race.cars[0].driverId]);
    expect(none.note).toContain('leader');
  });

  it('incident camera centres on the latest incident position', () => {
    const race = raceForCamera();
    const v = resolveCamera({ ...defaultCamera(), mode: 'incident' }, race);
    expect(v.focusFrac).toBeCloseTo(0.42, 6);
    expect(v.focusLat).toBeCloseTo(2.5, 6);
    expect(v.targetIds).toEqual([race.cars[2].driverId, race.cars[3].driverId]);
    // No incident yet: fall back to the leader.
    race.incidents = [];
    const none = resolveCamera({ ...defaultCamera(), mode: 'incident' }, race);
    expect(none.targetIds).toEqual([race.cars[0].driverId]);
  });

  it('sector camera shows the middle of each sector', () => {
    const race = raceForCamera();
    const mids = [1, 2, 3].map((s) => resolveCamera({ ...defaultCamera(), mode: 'sector', sector: s as 1 | 2 | 3 }, race).focusFrac);
    expect(mids[0]).toBeCloseTo(1 / 6, 6);
    expect(mids[1]).toBeCloseTo(1 / 2, 6);
    expect(mids[2]).toBeCloseTo(5 / 6, 6);
    // Target list holds the cars that are in that sector.
    race.cars[7].distance = 20 + 0.42; // sector 2
    const v = resolveCamera({ ...defaultCamera(), mode: 'sector', sector: 2 }, race);
    expect(v.targetIds).toContain(race.cars[7].driverId);
    expect(v.targetIds).not.toContain(race.cars[0].driverId);
  });

  it('manual camera keeps the zoom and pans by hand', () => {
    const race = raceForCamera();
    const v = resolveCamera({ ...defaultCamera(), mode: 'manual', zoom: 2 }, race);
    expect(v.focusFrac).toBeNull();
    expect(v.zoom).toBeCloseTo(3.2, 5);
    expect(v.note).toContain('Drag');
    // Very large zoom is clamped.
    const max = resolveCamera({ ...defaultCamera(), mode: 'manual', zoom: 100 }, race);
    expect(max.zoom).toBeLessThanOrEqual(CAMERA_ZOOM_MAX);
  });

  it('works with replay cars instead of live cars', () => {
    const race = raceForCamera();
    const replayCars = race.cars.map((c, i) => ({ driverId: c.driverId, distance: i === 0 ? 20.55 : 5, lat: i === 0 ? 1.2 : 0, status: 'running', lapMs: 90000 }));
    const v = resolveCamera({ ...defaultCamera(), mode: 'follow', targetId: race.cars[0].driverId }, race, replayCars);
    expect(v.focusFrac).toBeCloseTo(0.55, 6);
    expect(v.focusLat).toBeCloseTo(1.2, 6);
  });

  it('auto-switches to a new incident unless it is off, paused or in manual mode', () => {
    const race = raceForCamera();
    const base = { ...defaultCamera(), mode: 'leader' as const };
    expect(shouldAutoSwitch(base, race, null)).toBe(true);
    expect(shouldAutoSwitch(base, race, 'inc-1')).toBe(false);
    expect(shouldAutoSwitch({ ...base, autoSwitch: false }, race, null)).toBe(false);
    expect(shouldAutoSwitch({ ...base, paused: true }, race, null)).toBe(false);
    expect(shouldAutoSwitch({ ...base, mode: 'manual' }, race, null)).toBe(false);
    race.incidents = [];
    expect(shouldAutoSwitch(base, race, null)).toBe(false);
  });

  it('smooths focus without overshooting and settles on the target', () => {
    let f = 0;
    let last = 0;
    for (let i = 0; i < 120; i++) {
      f = smoothFocus(f, 10, 0.18, 1000 / 60);
      expect(f).toBeGreaterThanOrEqual(last);
      expect(f).toBeLessThanOrEqual(10);
      last = f;
    }
    expect(f).toBeCloseTo(10, 2);
    // One long frame moves further than one short frame.
    expect(smoothFocus(0, 10, 0.18, 100)).toBeGreaterThan(smoothFocus(0, 10, 0.18, 16));
    // Angle difference takes the short way round.
    expect(angleDelta(0.1, 6.2)).toBeCloseTo(6.2 - 0.1 - Math.PI * 2, 6);
    expect(angleDelta(6.2, 0.1)).toBeCloseTo(0.1 - 6.2 + Math.PI * 2, 6);
  });
});

describe('recorded replay', () => {
  it('records a frame at the start and then one sample every few sim seconds', () => {
    const { world, race } = newRace(9001);
    expect(race.replay).toHaveLength(1);
    expect(race.replay[0].t).toBe(0);
    expect(race.replay[0].c).toHaveLength(race.cars.length * 4);
    race.speed = 1; // 3 sim seconds per 100 ms step
    for (let i = 0; i < 30; i++) {
      if (world.steward.pending) autoResolveSteward(world);
      stepRace(world, 100);
    }
    expect(race.replay.length).toBeGreaterThanOrEqual(25);
    for (let i = 1; i < race.replay.length; i++) {
      const gap = race.replay[i].t - race.replay[i - 1].t;
      expect(gap).toBeGreaterThanOrEqual(REPLAY_STEP_S - 1e-6);
      expect(gap).toBeLessThan(3.5);
    }
    expect(replayDuration(race)).toBeCloseTo(race.elapsed, 2);
  });

  it('reproduces the recorded position, lateral offset, spin and status', () => {
    const { race } = newRace(9002);
    const car = race.cars[3];
    car.distance = 4.3219;
    car.lat = -2.37;
    car.yaw = 0.56;
    car.status = 'running';
    race.elapsed = 10.5;
    recordReplayFrame(race, true);
    const states = replayStatesAt(race, 10.5)!;
    expect(states).toHaveLength(race.cars.length);
    const s = states[3];
    expect(s.driverId).toBe(car.driverId);
    expect(s.distance).toBeCloseTo(4.3219, 3);
    expect(s.frac).toBeCloseTo(0.3219, 3);
    expect(s.lat).toBeCloseTo(-2.37, 1);
    expect(s.yaw).toBeCloseTo(0.56, 2);
    expect(s.status).toBe('running');
  });

  it('interpolates between samples and never changes the race', () => {
    const { race } = newRace(9003);
    const n = race.cars.length;
    const zero = new Array(n * 4).fill(0);
    const later = new Array(n * 4).fill(0);
    for (let i = 0; i < n; i++) {
      zero[i * 4] = 10 * 10000;
      later[i * 4] = Math.round(10.04 * 10000);
      later[i * 4 + 1] = 40; // 4.0 m
    }
    race.replay = [{ t: 100, c: zero }, { t: 104, c: later }];
    race.elapsed = 200;
    const before = JSON.stringify({ cars: race.cars, incidents: race.incidents, replay: race.replay, elapsed: race.elapsed });
    const mid = replayStatesAt(race, 102)!;
    expect(mid[0].distance).toBeCloseTo(10.02, 4);
    expect(mid[0].lat).toBeCloseTo(2.0, 4);
    const start = replayStatesAt(race, 50)!;
    expect(start[0].distance).toBeCloseTo(10, 4);
    const end = replayStatesAt(race, 500)!;
    expect(end[0].distance).toBeCloseTo(10.04, 4);
    const after = JSON.stringify({ cars: race.cars, incidents: race.incidents, replay: race.replay, elapsed: race.elapsed });
    expect(after).toBe(before);
  });

  it('offers jump markers and a clamped window around an incident', () => {
    const { race } = newRace(9004);
    race.incidents = [
      { id: 'b', t: 50, lap: 2, type: 'off-track', cars: [race.cars[0].driverId], frac: 0.3, lat: 0, description: 'B', severity: 'low', recommended: 'None.', handled: false, caseId: null },
      { id: 'a', t: 20, lap: 1, type: 'collision', cars: [race.cars[1].driverId], frac: 0.2, lat: 0, description: 'A', severity: 'medium', recommended: 'Review.', handled: false, caseId: null },
    ];
    race.replay = [{ t: 5, c: new Array(race.cars.length * 4).fill(0) }, { t: 60, c: new Array(race.cars.length * 4).fill(0) }];
    const markers = replayMarkers(race);
    expect(markers.map((m) => m.id)).toEqual(['a', 'b']);
    expect(markers[0].label).toContain('Lap 1');
    expect(markers[0].label).toContain('collision');
    const win = replayWindow(race, 20, 4, 4);
    expect(win.from).toBe(16);
    expect(win.to).toBe(24);
    // A window near the edges is clamped to the recording.
    expect(replayWindow(race, 5, 4, 4).from).toBe(5);
    expect(replayWindow(race, 60, 4, 4).to).toBe(60);
    expect(replayRange(race)).toEqual({ from: 5, to: 60 });
  });

  it('keeps a full race replay inside a small save budget', () => {
    const { world, race } = newRace(9005);
    race.speed = 1; // 3 sim seconds per 100 ms step
    let ticks = 0;
    while (!race.finalized && ticks++ < 3000 && race.cars.some((c) => c.status === 'running')) {
      if (world.steward.pending) autoResolveSteward(world);
      stepRace(world, 100);
    }
    expect(race.cars.some((c) => c.status === 'running')).toBe(false);
    expect(race.replay.length).toBeGreaterThan(600);
    const bytes = JSON.stringify(race.replay).length;
    expect(bytes).toBeLessThan(500000);
    expect(replaySize(race)).toBeGreaterThan(0);
  });

  it('adds a final frame at the exact finish time when the race is published', () => {
    const { world, race } = newRace(9006);
    race.speed = 2;
    world.steward.pending = null;
    race.status = 'finished';
    for (const c of race.cars) c.status = 'finished';
    const last = race.replay[race.replay.length - 1];
    const result = finalizeRace(world);
    expect(result).not.toBeNull();
    expect(race.finalized).toBe(true);
    const finalFrame = race.replay[race.replay.length - 1];
    expect(finalFrame.t).toBeCloseTo(race.elapsed, 3);
    expect(race.replay.length).toBeGreaterThanOrEqual(1);
    void last;
  });
});
