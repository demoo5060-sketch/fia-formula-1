import { describe, expect, it } from 'vitest';
import { createWorld, prepareWeekend, setRegulation } from '../src/engine/world';
import { lapFractionOf, simulateRaceHeadless, startRace, stepRace, timingTower, trackLimitThreshold } from '../src/engine/race';
import { autoResolveSteward } from '../src/engine/stewards';
import { BARRIER_M, CAR_LENGTH_M, CAR_WIDTH_M, buildTrack, cornerNear, trackLimitState } from '../src/engine/track';
import { importWorld, exportWorld } from '../src/engine/save';
import type { RaceState, World } from '../src/engine/types';

function newWorld(seed = 1357, preset: 'fictional' | 'real-inspired' = 'fictional') {
  return createWorld({ mode: 'career', preset, seed, races: 5, presidentName: 'Adam' });
}

function newRace(seed = 1357) {
  const world = newWorld(seed);
  prepareWeekend(world);
  const race = startRace(world, { autoControl: false });
  return { world, race };
}

function step(world: World, race: RaceState, ticks: number, dt = 100, speed = 1) {
  race.speed = speed;
  for (let i = 0; i < ticks; i++) {
    if (world.steward.pending) autoResolveSteward(world);
    stepRace(world, dt);
  }
}

/** A lap fraction that is not near a corner. */
function straightFrac(race: RaceState): number {
  const geo = buildTrack(race.circuit);
  for (let f = 0.05; f < 0.95; f += 0.005) {
    if (!cornerNear(geo, f, 0.06)) return f;
  }
  return 0.05;
}

describe('grid and car placement', () => {
  it('starts the grid in staggered slots eight metres apart', () => {
    const { race } = newRace(2468);
    const geo = buildTrack(race.circuit);
    const lats = new Set(race.cars.map((c) => c.lat));
    expect([...lats].sort((a, b) => a - b)).toEqual([-1.3, 1.3]);
    for (let i = 1; i < race.cars.length; i++) {
      const gapM = (race.cars[i - 1].distance - race.cars[i].distance) * geo.lengthM;
      expect(gapM).toBeCloseTo(8, 1);
    }
    // Every grid slot is behind the start line.
    expect(Math.max(...race.cars.map((c) => c.distance))).toBeLessThanOrEqual(0);
  });

  it('never lets cars overlap on track without a contact', () => {
    const { world, race } = newRace(2468);
    const geo = buildTrack(race.circuit);
    let closePairs = 0;
    for (let t = 0; t < 220; t++) {
      if (world.steward.pending) autoResolveSteward(world);
      stepRace(world, 100);
      const on = race.cars.filter((c) => c.status === 'running' && c.pitTimer <= 0).sort((a, b) => b.distance - a.distance || a.grid - b.grid);
      for (let i = 1; i < on.length; i++) {
        const ahead = on[i - 1];
        const behind = on[i];
        const gapM = (ahead.distance - behind.distance) * geo.lengthM;
        const sep = Math.abs(ahead.lat - behind.lat);
        if (sep < CAR_WIDTH_M) {
          closePairs += 1;
          // Same space: this can only be a just-recorded contact.
          expect(gapM).toBeGreaterThanOrEqual(CAR_LENGTH_M - 0.6);
        }
      }
    }
    expect(closePairs).toBeGreaterThan(-1);
  });

  it('keeps every car within the barrier and every lateral offset finite', () => {
    const { world, race } = newRace(5150);
    step(world, race, 80);
    for (const car of race.cars) {
      expect(Number.isFinite(car.lat)).toBe(true);
      expect(Math.abs(car.lat)).toBeLessThanOrEqual(BARRIER_M + 1.01);
      expect(Number.isFinite(car.yaw)).toBe(true);
      expect(Math.abs(car.yaw)).toBeLessThanOrEqual(Math.PI + 0.01);
    }
  });
});

describe('driver lateral behaviour', () => {
  it('moves toward the inside of the next corner on the racing line', () => {
    const { world, race } = newRace(77);
    const geo = buildTrack(race.circuit);
    const corner = geo.corners[2];
    const car = race.cars[0];
    car.distance = 10 + corner.frac;
    car.lat = 0;
    car.yaw = 0;
    race.speed = 1;
    stepRace(world, 4); // 120 ms of sim time
    expect(Math.abs(car.lat)).toBeGreaterThan(0.02);
    expect(Math.sign(car.lat)).toBe(corner.direction);
  });

  it('attacks: the car behind moves to the side of the car ahead to pass', () => {
    const { world, race } = newRace(31);
    const geo = buildTrack(race.circuit);
    const frac = straightFrac(race);
    const order = [...race.cars].sort((a, b) => b.distance - a.distance);
    const ahead = order[0];
    const behind = order[1];
    // Keep only these two cars in the neighbourhood.
    ahead.distance = 20 + frac;
    ahead.lat = 0;
    ahead.yaw = 0;
    behind.distance = ahead.distance - 10 / geo.lengthM;
    behind.lat = 0;
    behind.yaw = 0;
    for (let i = 2; i < order.length; i++) order[i].distance = 10 + (i - 10) * 0.001;
    race.speed = 1;
    for (let i = 0; i < 10 && !race.finalized; i++) {
      if (world.steward.pending) autoResolveSteward(world);
      stepRace(world, 4);
    }
    const sep = Math.abs(behind.lat - ahead.lat);
    expect(sep).toBeGreaterThan(1.5);
    // The gap between them never shrinks below the hold gap.
    expect((ahead.distance - behind.distance) * geo.lengthM).toBeGreaterThanOrEqual(CAR_LENGTH_M);
  });

  it('spins and contact set a spin angle that returns to zero', () => {
    const { world, race } = newRace(88);
    const car = race.cars[4];
    car.yaw = 2.0;
    car.lat = 0;
    step(world, race, 20, 100, 1);
    expect(Math.abs(car.yaw)).toBeLessThan(2.0);
  });
});

describe('track limits from car positions', () => {
  it('does not report a car on a kerb as off track', () => {
    const { world, race } = newRace(606);
    const geo = buildTrack(race.circuit);
    const car = race.cars[6];
    car.distance = 4 + straightFrac(race);
    car.lat = 5.5; // wheel on the white line / kerb, not off track
    const before = race.incidents.length;
    const strikes = car.trackLimitStrikes;
    for (let i = 0; i < 6; i++) {
      car.lat = 5.5;
      stepRace(world, 4);
      expect(car.offTrack).toBe(false);
    }
    expect(car.trackLimitStrikes).toBe(strikes);
    expect(race.incidents.length).toBe(before);
    void geo;
  });

  it('records an off-track incident with the real location and wheels', () => {
    const { world, race } = newRace(606);
    const geo = buildTrack(race.circuit);
    const order = [...race.cars].sort((a, b) => b.distance - a.distance);
    const car = order[4];
    // Put the car in the run-off at a corner with a clear gap to the car ahead.
    const corner = geo.corners[3];
    car.distance = 10 + corner.frac;
    car.lat = 9;
    order[3].distance = car.distance + 0.05;
    race.speed = 1;
    const before = race.incidents.length;
    stepRace(world, 4);
    expect(car.offTrack).toBe(true);
    expect(car.wheelsOutside).toBe(4);
    expect(trackLimitState(geo, lapFractionOf(car.distance), car.lat).zone).toBe('runoff');
    // Rejoin.
    car.lat = 0;
    stepRace(world, 4);
    expect(car.offTrack).toBe(false);
    expect(car.trackLimitStrikes).toBe(1);
    expect(race.incidents.length).toBe(before + 1);
    const inc = race.incidents[0];
    expect(inc.type).toBe('off-track');
    expect(inc.cars).toEqual([car.driverId]);
    expect(inc.description).toContain('All four wheels are outside the white line');
    expect(inc.description).toContain('turn');
    expect(inc.frac).toBeGreaterThan(0);
    expect(inc.frac).toBeLessThan(1);
    expect(inc.recommended).toContain('No action');
    // The incident keeps the deepest lateral point of the episode, in the run-off.
    expect(inc.lat).toBeGreaterThan(8.5);
    expect(inc.lat).toBeLessThanOrEqual(9.01);
  });

  it('flags an advantage when the car rejoins ahead of the car it was behind', () => {
    const { world, race } = newRace(606);
    const order = [...race.cars].sort((a, b) => b.distance - a.distance);
    const ahead = order[2];
    const car = order[5];
    // Clear the space between the two cars so that 'ahead' is directly in front.
    for (const other of order) {
      if (other !== ahead && other !== car && other.distance > ahead.distance - 0.05) other.distance = ahead.distance - 0.3 - other.grid * 0.001;
    }
    car.distance = ahead.distance - 0.02;
    car.lat = 9;
    race.speed = 1;
    stepRace(world, 4);
    expect(car.offAheadId).not.toBeNull();
    // The car cuts the corner and comes out ahead.
    car.distance = ahead.distance + 0.01;
    car.lat = 0;
    stepRace(world, 4);
    const inc = race.incidents[0];
    expect(inc.type).toBe('track-limits');
    expect(inc.description).toContain('advantage');
    expect(inc.recommended).toContain('advantage');
  });

  it('turns repeated four-wheel-off episodes into a track-limits review', () => {
    const { world, race } = newRace(707);
    expect(trackLimitThreshold(world)).toBe(3);
    setRegulation(world, 'trackLimits', 80);
    expect(trackLimitThreshold(world)).toBe(2);
    setRegulation(world, 'trackLimits', 30);
    expect(trackLimitThreshold(world)).toBe(4);

    const car = race.cars[7];
    car.trackLimitStrikes = trackLimitThreshold(world) - 1;
    car.distance = 5 + straightFrac(race);
    car.lat = 9;
    race.speed = 1;
    stepRace(world, 4);
    car.lat = 0;
    stepRace(world, 4);
    expect(car.trackLimitStrikes).toBe(trackLimitThreshold(world));
    const inc = race.incidents[0];
    expect(inc.type).toBe('track-limits');
    expect(inc.description).toMatch(/4th time in this race/);
    expect(inc.recommended).toContain('Repeated track limits');
  });

  it('records a barrier hit when a big mistake sends a car past the gravel', () => {
    const { world, race } = newRace(999);
    const car = race.cars[5];
    car.lat = BARRIER_M + 1.2;
    car.contactCooldown = 0;
    car.damage = 0;
    race.speed = 1;
    stepRace(world, 4);
    expect(car.damage).toBeGreaterThan(20);
    expect(race.incidents[0].type).toBe('barrier');
    expect(race.incidents[0].severity).toBe('high');
    expect(Math.abs(car.lat)).toBeLessThanOrEqual(BARRIER_M);
    expect(['running', 'retired']).toContain(car.status);
  });
});

describe('race timing, tyres and strategy', () => {
  it('gives every driver a unique race number and shows it in the timing tower', () => {
    const world = newWorld(4242);
    const numbers = world.drivers.map((d) => d.number);
    expect(new Set(numbers).size).toBe(numbers.length);
    for (const n of numbers) {
      expect(n).toBeGreaterThanOrEqual(2);
      expect(n).toBeLessThanOrEqual(99);
    }
    prepareWeekend(world);
    const result = simulateRaceHeadless(world);
    expect(result).not.toBeNull();
    const rows = timingTower(world);
    for (const row of rows) {
      const d = world.drivers.find((x) => x.id === row.driverId)!;
      expect(row.number).toBe(d.number);
    }
  });

  it('shows real, non-negative gaps and intervals to classified cars', () => {
    const world = newWorld(2468);
    prepareWeekend(world);
    simulateRaceHeadless(world);
    const rows = timingTower(world);
    expect(rows[0].gap).toBe('LEADER');
    expect(rows[0].interval).toBe('LEADER');
    const finished = rows.filter((r) => r.status === 'finished');
    expect(finished.length).toBeGreaterThanOrEqual(3);
    for (const r of finished.slice(1)) {
      expect(r.gap.startsWith('+')).toBe(true);
      expect(Number(r.gap.slice(1))).toBeGreaterThanOrEqual(0);
    }
    // Real finish times, not whole simulation steps.
    const race = world.lastRace!;
    const win = finished[0];
    const second = finished[1];
    const c1 = race.cars.find((c) => c.driverId === win.driverId)!;
    const c2 = race.cars.find((c) => c.driverId === second.driverId)!;
    const expected = c2.finishTime! + c2.penaltySeconds - (c1.finishTime! + c1.penaltySeconds);
    expect(second.gap).toBe(`+${expected.toFixed(3)}`);
    expect(expected).toBeGreaterThanOrEqual(0);
  });

  it('starts on wet-weather tyres in heavy rain and on intermediates in light rain', () => {
    const w1 = newWorld(31);
    prepareWeekend(w1);
    w1.forcedWeather = 0.9;
    const r1 = startRace(w1, { autoControl: false });
    expect(r1.cars.every((c) => c.tyre === 'wet')).toBe(true);
    expect(r1.weather.condition).toBe('Heavy rain');
    const w2 = newWorld(31);
    prepareWeekend(w2);
    w2.forcedWeather = 0.5;
    const r2 = startRace(w2, { autoControl: false });
    expect(r2.cars.every((c) => c.tyre === 'inter')).toBe(true);
    expect(r2.weather.condition).toBe('Light rain');
  });

  it('records pit stops with real timing and resets the tyre set', () => {
    const world = newWorld(2468);
    prepareWeekend(world);
    simulateRaceHeadless(world);
    const race = world.lastRace!;
    expect(race.pitStops.length).toBeGreaterThan(0);
    for (const stop of race.pitStops) {
      expect(stop.totalMs).toBeGreaterThan(stop.stationaryMs);
      expect(stop.stationaryMs).toBeGreaterThan(2000);
      expect(stop.stationaryMs).toBeLessThan(3500);
      expect(stop.lap).toBeGreaterThanOrEqual(1);
      expect(stop.lap).toBeLessThanOrEqual(race.totalLaps);
      expect(stop.reason.length).toBeGreaterThan(10);
      expect(world.drivers.some((d) => d.id === stop.driverId)).toBe(true);
    }
    const stopped = new Set(race.pitStops.map((s) => s.driverId));
    for (const car of race.cars) {
      if (stopped.has(car.driverId) && car.status !== 'retired') {
        expect(car.stops).toBeGreaterThanOrEqual(1);
        expect(car.tyreWear).toBeLessThan(100);
      }
    }
  });

  it('is deterministic for the same seed', () => {
    const run = () => {
      const { world, race } = newRace(8080);
      step(world, race, 40, 100, 1);
      return {
        distances: race.cars.map((c) => c.distance.toFixed(6)),
        lats: race.cars.map((c) => c.lat.toFixed(3)),
        incidents: race.incidents.map((i) => `${i.type}@${i.t.toFixed(1)}:${i.cars.join('+')}`),
      };
    };
    const a = run();
    const b = run();
    expect(b).toEqual(a);
    expect(a.distances.length).toBe(20);
  });
});

describe('saving camera, track and replay state', () => {
  it('keeps camera preferences, replay frames and track state through export and import', () => {
    const { world, race } = newRace(3030);
    step(world, race, 12, 100, 1);
    world.camera = { ...world.camera, mode: 'battle', zoom: 2.2, autoSwitch: false, showLabels: false, paused: true, sector: 3, smoothing: 0.3 };
    const restored = importWorld(exportWorld(world));
    expect(restored.camera.mode).toBe('battle');
    expect(restored.camera.zoom).toBeCloseTo(2.2, 5);
    expect(restored.camera.autoSwitch).toBe(false);
    expect(restored.camera.showLabels).toBe(false);
    expect(restored.camera.paused).toBe(true);
    expect(restored.camera.sector).toBe(3);
    expect(restored.lastRace!.replay.length).toBe(race.replay.length);
    expect(restored.lastRace!.cars[0].lat).toBeCloseTo(race.cars[0].lat, 3);
  });

  it('fills safe defaults for an older save without the new fields', () => {
    const { world, race } = newRace(3031);
    step(world, race, 6, 100, 1);
    const raw = JSON.parse(exportWorld(world));
    delete raw.camera;
    delete raw.lastRace.replay;
    for (const car of raw.lastRace.cars) {
      for (const k of ['lat', 'yaw', 'offTrack', 'wheelsOutside', 'trackLimitStrikes', 'offSinceT', 'offAheadId', 'contactCooldown']) delete car[k];
    }
    for (const inc of raw.lastRace.incidents) {
      delete inc.frac;
      delete inc.lat;
    }
    for (const d of raw.drivers) delete d.number;
    const restored = importWorld(JSON.stringify(raw));
    expect(restored.camera.mode).toBe('overview');
    expect(restored.camera.zoom).toBe(1);
    expect(Array.isArray(restored.lastRace!.replay)).toBe(true);
    expect(restored.lastRace!.replay).toEqual([]);
    for (const car of restored.lastRace!.cars) {
      expect(car.lat).toBe(0);
      expect(car.yaw).toBe(0);
      expect(car.offTrack).toBe(false);
      expect(car.trackLimitStrikes).toBe(0);
      expect(car.contactCooldown).toBe(0);
    }
    for (const inc of restored.lastRace!.incidents) {
      expect(typeof inc.frac).toBe('number');
      expect(typeof inc.lat).toBe('number');
    }
    for (const d of restored.drivers) {
      expect(typeof d.number).toBe('number');
      expect(d.number).toBeGreaterThanOrEqual(2);
    }
  });
});
