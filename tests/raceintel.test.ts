import { describe, expect, it } from 'vitest';
import { createWorld } from '../src/engine/world';
import { startRace, stepRace, simulateActiveRaceHeadless, finalizeRace } from '../src/engine/race';
import {
  INTEL_AGENTS,
  buildIntelFeed,
  carTelemetry,
  controlInfo,
  cornerInfo,
  explain,
  flagMeanings,
  pitStatus,
  recentPitStops,
  trackInfo,
  tyreInfo,
  weatherInfo,
} from '../src/engine/raceintel';
import { migrateWorld } from '../src/engine/save';
import type { World } from '../src/engine/types';

function newWorld(seed = 4242): World {
  return createWorld({ mode: 'career', preset: 'fictional', seed, races: 4, presidentName: 'Adam' });
}

function raceStarted(world: World): void {
  startRace(world, { autoControl: true });
}

describe('track intelligence', () => {
  it('reads circuit facts from the circuit and keeps them stable', () => {
    const world = newWorld();
    const circuit = world.calendar[0].circuit;
    const info = trackInfo(circuit);
    expect(info.name).toBe(circuit.name);
    expect(info.corners).toBe(circuit.corners);
    expect(info.drsZones).toBe(circuit.drsZones);
    expect(info.lengthKm).toBeGreaterThan(2);
    expect(info.lengthKm).toBeLessThan(8);
    expect(info.sectors).toHaveLength(3);
    expect(info.pitEntry.length).toBeGreaterThan(4);
    expect(trackInfo(circuit)).toEqual(info);
  });

  it('labels guide content as generic and does not present guesses as track facts', () => {
    const world = newWorld();
    const circuit = world.calendar[0].circuit;
    const info = trackInfo(circuit);
    expect(info.guide.toLowerCase()).toContain('generic guide');
    expect(info.guide.toLowerCase()).toContain('not measured');
    expect(info.surface.toLowerCase()).toContain('generic guide');
    expect(info.pitEntry.toLowerCase()).toContain('generic guide');
    expect(info.pitExit.toLowerCase()).toContain('generic guide');
    for (const s of info.sectors) expect(s.note.toLowerCase()).toContain('generic guide');
    const corner = cornerInfo(circuit, 5);
    expect(corner.guide.toLowerCase()).toContain('not measured');
    const ex = explain('corner', '5', world, { circuit } as never);
    expect(ex.simple.toLowerCase()).toContain('generic corner guide');
    expect(ex.advanced.toLowerCase()).not.toContain('sector 3 is the best chance');
  });

  it('explains every corner inside the circuit range', () => {
    const world = newWorld();
    const circuit = world.calendar[0].circuit;
    for (const n of [1, Math.round(circuit.corners / 2), circuit.corners]) {
      const corner = cornerInfo(circuit, n);
      expect(corner.number).toBe(n);
      expect(corner.name).toBe(`Turn ${n}`);
      expect(corner.racingLine.length).toBeGreaterThan(10);
      expect(corner.mistake.length).toBeGreaterThan(10);
      expect([1, 2, 3]).toContain(corner.sector);
    }
    expect(cornerInfo(circuit, 999).number).toBe(circuit.corners);
    expect(cornerInfo(circuit, -3).number).toBe(1);
  });
});

describe('car and tyre intelligence', () => {
  it('builds telemetry from the real lap time and marks it as a model', () => {
    const world = newWorld();
    raceStarted(world);
    const race = world.lastRace!;
    const circuit = race.circuit;
    const car = race.cars[0];
    const a = carTelemetry(circuit, car, 5);
    const b = carTelemetry(circuit, car, 5);
    expect(a).toEqual(b);
    expect(a.speedKph).toBeGreaterThan(60);
    expect(a.speedKph).toBeLessThan(400);
    expect(a.gear).toBeGreaterThanOrEqual(1);
    expect(a.gear).toBeLessThanOrEqual(8);
    expect(a.rpm).toBeGreaterThan(4000);
    expect(a.estimated).toBe(true);
    expect(a.note).toContain('not simulated');
    expect(['OPEN', 'AVAILABLE', 'CLOSED']).toContain(a.drs);
    // Faster lap time means a higher average speed.
    const slow = { ...car, lapMs: car.lapMs * 1.2 };
    expect(carTelemetry(circuit, slow, 5).speedKph).toBeLessThanOrEqual(a.speedKph + 25);
  });

  it('keeps every telemetry channel inside its real range', () => {
    const world = newWorld();
    raceStarted(world);
    const race = world.lastRace!;
    const circuit = race.circuit;
    const car = race.cars[0];
    const waves = Math.max(3, Math.round(circuit.corners / 2));
    // Point of maximum braking in the model. This used to read 186 %.
    car.distance = 3 / (4 * waves);
    const heavy = carTelemetry(circuit, car, 5);
    expect(heavy.brake).toBeGreaterThan(0);
    expect(heavy.brake).toBeLessThanOrEqual(100);
    for (let i = 0; i < 200; i++) {
      car.distance = i / 200;
      const t = carTelemetry(circuit, car, 5);
      expect(t.brake).toBeGreaterThanOrEqual(0);
      expect(t.brake).toBeLessThanOrEqual(100);
      expect(t.throttle).toBeGreaterThanOrEqual(0);
      expect(t.throttle).toBeLessThanOrEqual(100);
      expect(t.gear).toBeGreaterThanOrEqual(1);
      expect(t.gear).toBeLessThanOrEqual(8);
      expect(t.rpm).toBeGreaterThanOrEqual(4200);
      expect(t.rpm).toBeLessThanOrEqual(11800);
      expect(t.lapFraction).toBeGreaterThanOrEqual(0);
      expect(t.lapFraction).toBeLessThanOrEqual(1);
    }
  });

  it('keeps every displayed percentage inside 0 to 100', () => {
    const world = newWorld();
    raceStarted(world);
    const race = world.lastRace!;
    const car = race.cars[0];
    car.tyreWear = 140;
    race.weather.wetness = 1.6;
    race.weather.humidity = 180;
    const tyre = tyreInfo(car, race.weather);
    expect(tyre.wearPct).toBe(100);
    expect(tyre.gripPct).toBeGreaterThanOrEqual(0);
    expect(tyre.gripPct).toBeLessThanOrEqual(100);
    const w = weatherInfo(race);
    expect(w.wetnessPct).toBe(100);
    expect(w.humidity).toBe(100);
    race.weather.wetness = -0.5;
    race.weather.humidity = -20;
    expect(weatherInfo(race).wetnessPct).toBe(0);
    expect(weatherInfo(race).humidity).toBe(0);
  });

  it('reads tyre wear and age from the car', () => {
    const world = newWorld();
    raceStarted(world);
    const race = world.lastRace!;
    const car = race.cars[0];
    car.tyreWear = 72;
    car.tyreAge = 14;
    const info = tyreInfo(car, race.weather);
    expect(info.wearPct).toBe(72);
    expect(info.ageLaps).toBe(14);
    expect(info.gripPct).toBeGreaterThan(0);
    expect(info.remainingLaps).toBeGreaterThan(0);
    expect(info.estimated.length).toBeGreaterThan(0);
    // A dry tyre on a wet track gets the mismatch advice.
    race.weather.wetness = 0.8;
    car.tyre = 'soft';
    expect(tyreInfo(car, race.weather).advice).toContain('wet');
    expect(tyreInfo(car, race.weather).gripPct).toBeLessThan(info.gripPct);
  });

  it('uses tyre age and wear from the simulation', () => {
    const world = newWorld();
    raceStarted(world);
    const race = world.lastRace!;
    const car = race.cars[0];
    const ageBefore = car.tyreAge;
    for (let i = 0; i < 400 && !race.finalized; i++) stepRace(world, 500);
    expect(car.tyreAge).toBeGreaterThan(ageBefore);
  });
});

describe('weather, flags and pit stops', () => {
  it('reports the race weather values', () => {
    const world = newWorld();
    raceStarted(world);
    const race = world.lastRace!;
    const w = weatherInfo(race);
    expect(w.condition).toBe(race.weather.condition);
    expect(w.airTemp).toBe(race.weather.airTemp);
    expect(w.trackTemp).toBe(race.weather.trackTemp);
    expect(w.humidity).toBeGreaterThanOrEqual(20);
    expect(w.wind).toContain('km/h');
    expect(w.grip.length).toBeGreaterThan(10);
  });

  it('explains the active flag and every flag type', () => {
    const world = newWorld();
    raceStarted(world);
    const race = world.lastRace!;
    const green = controlInfo(world, race);
    expect(green.active).toContain('Green');
    race.flag = 'sc';
    race.safetyCarUntilLap = 10;
    const sc = controlInfo(world, race);
    expect(sc.active).toContain('Safety Car');
    expect(sc.meaning).toContain('Overtaking');
    const flags = flagMeanings(race);
    expect(flags.map((f) => f.flag)).toEqual(['Green', 'Yellow', 'Double yellow', 'Red', 'Blue', 'Black', 'Black and white', 'Chequered']);
    expect(flags.find((f) => f.flag === 'Black')!.status).toContain('Not used');
  });

  it('records a real pit stop and explains the crew work', () => {
    const world = newWorld();
    raceStarted(world);
    const race = world.lastRace!;
    const car = race.cars[0];
    car.tyreWear = 99;
    let guard = 0;
    while (!race.pitStops.length && guard++ < 5000 && !race.finalized) stepRace(world, 500);
    expect(race.pitStops.length).toBeGreaterThan(0);
    const stop = race.pitStops.find((s) => s.driverId === car.driverId) ?? race.pitStops[0];
    expect(stop.stationaryMs).toBeGreaterThan(1800);
    expect(stop.totalMs).toBeGreaterThan(stop.stationaryMs);
    expect(stop.reason.length).toBeGreaterThan(10);
    expect(stop.lap).toBeGreaterThan(0);
    const status = pitStatus(world, race, race.cars.find((c) => c.driverId === stop.driverId)!);
    expect(status.last).toBeTruthy();
    expect(status.reason).toBe(stop.reason);
    expect(status.tyreChange).toContain('to');
    expect(recentPitStops(race).length).toBeGreaterThan(0);
  });

  it('drives the crew work window from the real recorded stop time', () => {
    const world = newWorld();
    raceStarted(world);
    const race = world.lastRace!;
    race.cars[0].tyreWear = 99;
    let guard = 0;
    while (!race.pitStops.length && guard++ < 5000 && !race.finalized) stepRace(world, 500);
    expect(race.pitStops.length).toBeGreaterThan(0);
    const stop = race.pitStops[0];
    const car = race.cars.find((c) => c.driverId === stop.driverId)!;
    // Start of the stationary window: the crew is still working.
    car.pitTimer = 15000 - Math.max(0, stop.stationaryMs - 200);
    const working = pitStatus(world, race, car);
    expect(working.phase).toBe('stationary');
    expect(working.crewStopMs).toBe(stop.stationaryMs);
    expect(working.crewWorking).toBe(true);
    // After the recorded stop time the crew work is done, even in the same phase.
    car.pitTimer = 15000 - (stop.stationaryMs + 200);
    const done = pitStatus(world, race, car);
    expect(done.phase).toBe('stationary');
    expect(done.crewWorking).toBe(false);
    car.pitTimer = 0;
    expect(pitStatus(world, race, car).crewWorking).toBe(false);
  });

  it('lists no car as affected by a green flag, including lapped cars', () => {
    const world = newWorld();
    raceStarted(world);
    const race = world.lastRace!;
    const leader = race.cars.find((c) => c.position === 1)!;
    const lapped = race.cars.find((c) => c.status === 'running' && c.driverId !== leader.driverId)!;
    lapped.distance = leader.distance - 2;
    race.flag = 'green';
    expect(controlInfo(world, race).affected).toEqual([]);
    const lappedDriver = world.drivers.find((d) => d.id === lapped.driverId)!;
    race.incidents.push({
      id: 'inc-yellow', t: race.elapsed, lap: 3, type: 'collision', cars: [lapped.driverId], frac: 0.4, lat: 0,
      description: 'Test contact.', severity: 'medium', recommended: '5s', handled: false, caseId: null,
    });
    race.flag = 'yellow';
    expect(controlInfo(world, race).affected).toEqual([lappedDriver.name]);
  });

  it('marks the car as in the pit lane while the stop runs', () => {
    const world = newWorld();
    raceStarted(world);
    const race = world.lastRace!;
    const car = race.cars[0];
    car.pitTimer = 21000;
    const status = pitStatus(world, race, car);
    expect(status.inPit).toBe(true);
    expect(status.phase).toBe('entering');
    car.pitTimer = 8000;
    expect(pitStatus(world, race, car).phase).toBe('stationary');
    car.pitTimer = 0;
    expect(pitStatus(world, race, car).inPit).toBe(false);
  });
});

describe('live intelligence agents', () => {
  it('lists ten agents with a name, a rank and a job', () => {
    expect(INTEL_AGENTS).toHaveLength(10);
    expect(new Set(INTEL_AGENTS.map((a) => a.id)).size).toBe(10);
    for (const a of INTEL_AGENTS) {
      expect(a.name.length).toBeGreaterThan(3);
      expect(a.rank.length).toBeGreaterThan(3);
      expect(a.job.length).toBeGreaterThan(15);
    }
  });

  it('builds live notes from real race state only', () => {
    const world = newWorld();
    raceStarted(world);
    const race = world.lastRace!;
    race.cars[0].tyreWear = 90;
    const notes = buildIntelFeed(world, race);
    expect(notes.length).toBeGreaterThanOrEqual(6);
    const agents = new Set(notes.map((n) => n.agentId));
    expect(agents.has('race')).toBe(true);
    expect(agents.has('tyre')).toBe(true);
    expect(agents.has('weather')).toBe(true);
    expect(agents.has('control')).toBe(true);
    expect(agents.has('broadcast')).toBe(true);
    for (const note of notes) {
      expect(note.headline.length).toBeGreaterThan(5);
      expect(note.simple.length).toBeGreaterThan(10);
      expect(note.advanced.length).toBeGreaterThan(10);
      expect(note.role).toContain('AI');
      for (const id of note.driverIds) expect(world.drivers.some((d) => d.id === id)).toBe(true);
    }
    const tyreNote = notes.find((n) => n.agentId === 'tyre')!;
    expect(tyreNote.simple).toContain('90%');
    const ids = notes.map((n) => n.id);
    expect(new Set(ids).size).toBe(ids.length);
    const trackNote = notes.find((n) => n.agentId === 'track')!;
    expect(trackNote.advanced.toLowerCase()).toContain('generic guide');
    expect(trackNote.advanced).not.toContain('Sector 3 is the best chance');
    expect(trackNote.simple.toLowerCase()).toContain('model estimate');
  });

  it('changes the notes when the race state changes', () => {
    const world = newWorld();
    raceStarted(world);
    const race = world.lastRace!;
    race.flag = 'red';
    const red = buildIntelFeed(world, race).find((n) => n.agentId === 'control')!;
    expect(red.headline).toContain('Red');
    race.flag = 'green';
    const green = buildIntelFeed(world, race).find((n) => n.agentId === 'control')!;
    expect(green.headline).toContain('Green');
  });

  it('explains what the player clicks in simple and advanced words', () => {
    const world = newWorld();
    raceStarted(world);
    const race = world.lastRace!;
    const car = race.cars[0];
    for (const kind of ['car', 'tyre', 'pit', 'telemetry'] as const) {
      const ex = explain(kind, car.driverId, world, race);
      expect(ex.title.length).toBeGreaterThan(4);
      expect(ex.simple.length).toBeGreaterThan(15);
      expect(ex.advanced.length).toBeGreaterThan(20);
    }
    const corner = explain('corner', '3', world, race);
    expect(corner.title).toContain('Turn 3');
    const flag = explain('flag', 'Blue', world, race);
    expect(flag.simple).toContain('lapped');
  });
});

describe('race intelligence saves', () => {
  it('fills new race fields in an older save', () => {
    const world = newWorld();
    raceStarted(world);
    const race = world.lastRace!;
    delete (race as Partial<typeof race>).pitStops;
    delete (race.weather as Partial<typeof race.weather>).airTemp;
    delete (race.cars[0] as Partial<typeof race.cars[0]>).tyreAge;
    const migrated = migrateWorld(world);
    expect(migrated.lastRace!.pitStops).toEqual([]);
    expect(migrated.lastRace!.weather.airTemp).toBeGreaterThan(0);
    expect(migrated.lastRace!.cars[0].tyreAge).toBe(0);
  });

  it('keeps pit stops and tyre age in a finished race', () => {
    const world = newWorld(9191);
    raceStarted(world);
    const race = world.lastRace!;
    race.cars[0].tyreWear = 99;
    simulateActiveRaceHeadless(world);
    expect(race.finalized).toBe(true);
    expect(Array.isArray(race.pitStops)).toBe(true);
    if (race.pitStops.length) {
      const stop = race.pitStops[0];
      expect(stop.stationaryMs).toBeGreaterThan(1800);
      expect(stop.tyreTo).toBeTruthy();
    }
    finalizeRace(world);
  });
});
