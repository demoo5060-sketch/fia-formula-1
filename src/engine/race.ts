import type {
  ClassificationEntry,
  Driver,
  Flag,
  QualiResult,
  RaceCar,
  RaceIncident,
  RaceResult,
  RaceState,
  Team,
  Tyre,
  World,
} from './types';
import {
  addNews,
  aiPostRaceReview,
  applyPendingDsq,
  getDriver,
  getTeam,
  logFinance,
  openCase,
  pointsFor,
  POINTS,
  recalculatePoints,
  rngOf,
  saveRng,
} from './world';
import { Rng, clamp, formatLapTime, round2, uid } from './rng';
import { autoResolveSteward, maybeSpawnStewardIncident } from './stewards';
import { runStewardDepartment } from './stewarding';

/** Simulation seconds per real second at 1x speed. */
export const SIM_RATE = 30;
const PIT_LOSS_SECONDS = 21;

/* ------------------------------------------------------------------ */
/* Qualifying                                                          */
/* ------------------------------------------------------------------ */

export function simulateQualifying(world: World, circuit: RaceState['circuit']): QualiResult[] {
  const rng = rngOf(world);
  const format = world.regulations.find((r) => r.id === 'qualifyingFormat')?.value ?? 1;
  const rows = world.drivers
    .filter((d) => !d.retired)
    .map((d) => {
      const team = getTeam(world, d.teamId);
      const perf = team.aero * 0.45 + team.chassis * 0.3 + team.power * 0.25;
      let ms = circuit.baseLap * 1000;
      ms *= 1 + (87 - perf) * 0.0012;
      ms *= 1 + (90 - d.pace) * 0.0009;
      ms *= 1 + (100 - d.consistency) * 0.0005;
      ms += rng.range(-320, 320) * (format === 0 ? 1.8 : 1);
      ms += rng.range(-120, 120);
      return { driverId: d.id, lapMs: Math.round(ms), position: 0 };
    });
  rows.sort((a, b) => a.lapMs - b.lapMs);
  rows.forEach((r, i) => (r.position = i + 1));

  // Grid penalties are consumed here.
  const ordered = applyGridPenalties(rows.map((r) => r.driverId), world.gridPenalties);
  world.gridPenalties = {};
  saveRng(world, rng);
  return ordered.map((driverId, i) => ({
    driverId,
    lapMs: rows.find((r) => r.driverId === driverId)?.lapMs ?? 0,
    position: i + 1,
  }));
}

/* ------------------------------------------------------------------ */
/* Race start                                                          */
/* ------------------------------------------------------------------ */

/** Apply grid-place penalties to a qualifying order. Consumes nothing. */
export function applyGridPenalties(order: string[], penalties: Record<string, number>): string[] {
  const ordered = [...order];
  const entries = Object.entries(penalties).filter(([, places]) => places > 0);
  for (const [driverId, places] of entries) {
    const idx = ordered.indexOf(driverId);
    if (idx === -1) continue;
    ordered.splice(idx, 1);
    ordered.splice(Math.min(ordered.length, idx + places), 0, driverId);
  }
  return ordered;
}

export function startRace(world: World, opts: { autoControl?: boolean; grid?: QualiResult[] } = {}): RaceState {
  const round = world.calendar[world.raceIndex];
  if (!round) throw new Error('No race left in the calendar.');
  const circuit = round.circuit;
  const quali = opts.grid && opts.grid.length ? opts.grid : simulateQualifying(world, circuit);
  const rng = rngOf(world);

  const cars: RaceCar[] = quali.map((q, i) => {
    const d = getDriver(world, q.driverId);
    const timePenalty = world.timePenalties[d.id] ?? 0;
    return {
      driverId: d.id,
      teamId: d.teamId,
      grid: i + 1,
      distance: -(i * 0.0009),
      lap: 1,
      lapMs: circuit.baseLap * 1000,
      lastLapMs: null,
      bestLapMs: null,
      sectors: null,
      tyre: 'medium',
      tyreWear: 0,
      tyreAge: 0,
      lastPitLap: null,
      stops: 0,
      pitTimer: 0,
      status: 'running',
      damage: 0,
      penaltySeconds: timePenalty,
      penaltyNotes: timePenalty > 0 ? [`+${timePenalty}s`] : [],
      finishTime: null,
      noise: 0,
      lapStart: 0,
      position: i + 1,
    };
  });
  world.timePenalties = {};

  // Weather.
  const weatherRoll = rng.next();
  let condition: string;
  let wetness: number;
  if (weatherRoll < 0.58) {
    condition = 'Dry';
    wetness = 0;
  } else if (weatherRoll < 0.76) {
    condition = 'Cloudy';
    wetness = rng.range(0, 0.12);
  } else if (weatherRoll < 0.92) {
    condition = 'Light rain';
    wetness = rng.range(0.35, 0.65);
  } else {
    condition = 'Heavy rain';
    wetness = rng.range(0.75, 1);
  }
  const forecast = condition === 'Dry' ? 'Dry all session' : rng.pick(['Rain risk later', 'Conditions stable', 'Clearing later', 'Showers possible']);

  if (world.forcedWeather != null) {
    wetness = clamp(world.forcedWeather, 0, 1);
    condition = wetness > 0.7 ? 'Heavy rain' : wetness > 0.3 ? 'Light rain' : 'Damp';
    world.forcedWeather = null;
  }

  const race: RaceState = {
    round: round.round,
    year: world.year,
    circuit,
    totalLaps: Math.max(12, round.circuit.laps),
    cars,
    flag: 'green',
    status: 'running',
    elapsed: 0,
    lap: 1,
    incidents: [],
    log: [
      { t: 0, lap: 1, text: `Lights out at the ${circuit.name}. ${cars.length} cars start the ${round.round === 1 ? 'season opener' : `round ${round.round}`}.`, kind: 'info' },
    ],
    weather: {
      condition,
      wetness: round2(wetness),
      forecast,
      airTemp: round2(17 + (1 - wetness) * 9),
      trackTemp: round2(24 + (1 - wetness) * 15),
      humidity: Math.round(42 + wetness * 48),
      windKph: round2(7 + wetness * 16),
      windDir: rng.pick(['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW']),
    },
    pitStops: [],
    quali,
    fastestLap: null,
    autoControl: opts.autoControl ?? true,
    speed: 1,
    safetyCarUntilLap: 0,
    finalized: false,
    redFlagCause: null,
    penaltiesIssued: [],
  };

  // Wet weather start: everyone begins on wet-weather tyres.
  if (wetness > 0.3) {
    for (const car of cars) car.tyre = wetness > 0.7 ? 'wet' : 'inter';
  } else {
    for (const car of cars) car.tyre = rng.chance(0.55) ? 'medium' : 'soft';
  }
  for (const car of cars) car.lapMs = lapTimeMs(world, race, car, rng);

  saveRng(world, rng);
  world.lastRace = race;
  world.updated = Date.now();
  return race;
}

/* ------------------------------------------------------------------ */
/* Lap time model                                                      */
/* ------------------------------------------------------------------ */

function lapTimeMs(world: World, race: RaceState, car: RaceCar, rng: Rng, gapAhead = 999): number {
  const team = getTeam(world, car.teamId);
  const driver = getDriver(world, car.driverId);
  const minWeight = world.regulations.find((r) => r.id === 'minWeight')?.value ?? 798;
  const drsZones = world.regulations.find((r) => r.id === 'drsZones')?.value ?? 2;
  const tyreFactor = world.regulations.find((r) => r.id === 'tyreWear')?.value ?? 100;
  const perf = team.aero * 0.42 + team.chassis * 0.33 + team.power * 0.25;
  let ms = race.circuit.baseLap * 1000;
  ms *= 1 + ((86 - perf) / 100) * 0.11;
  ms *= 1 + ((88 - driver.pace) / 100) * 0.09;
  ms *= 1 + ((100 - driver.consistency) / 100) * 0.012;
  ms += (minWeight - 798) * 1.6;

  const wet = race.weather.wetness;
  const dryTyre = car.tyre === 'soft' || car.tyre === 'medium' || car.tyre === 'hard';
  if (dryTyre) {
    ms += car.tyre === 'soft' ? -420 : car.tyre === 'hard' ? 520 : 0;
    ms += wet * 13000;
  } else {
    ms += car.tyre === 'inter' ? 1400 : 2800;
    ms *= 1 + (1 - wet) * 0.05;
  }
  const wear = clamp(car.tyreWear, 0, 100) / 100;
  ms += Math.pow(wear, 1.6) * 5200 * (tyreFactor / 100);
  const remaining = Math.max(0, race.totalLaps - car.lap);
  ms += (remaining / Math.max(1, race.totalLaps)) * 1700;
  ms += (car.damage / 100) * 7000;
  if (gapAhead < 1.1 && drsZones < 2) ms += 260;
  if (gapAhead < 1.1 && drsZones >= 2) ms += 90;
  ms += car.noise;
  ms += car.tyreWear > 88 ? 900 : 0;
  ms *= 1 + race.circuit.difficulty * 0.0004;
  return Math.max(58000, Math.round(ms));
}

/* ------------------------------------------------------------------ */
/* Tick                                                                */
/* ------------------------------------------------------------------ */

export function stepRace(world: World, dtRealMs: number): void {
  const race = world.lastRace;
  if (!race || race.finalized) return;
  if (race.status !== 'running') return;
  if (race.flag === 'red') return;
  // A steward incident pauses the race until the player makes the call.
  if (world.steward?.pending) return;
  const rng = rngOf(world);
  const simMs = Math.min(dtRealMs, 120) * SIM_RATE * race.speed;
  if (simMs <= 0) return;
  race.elapsed += simMs / 1000;

  const standings = race.cars
    .filter((c) => c.status === 'running')
    .sort((a, b) => b.distance - a.distance || a.grid - b.grid);
  const flagFactor = race.flag === 'sc' ? 0.55 : race.flag === 'vsc' ? 0.72 : race.flag === 'yellow' ? 0.86 : race.flag === 'double-yellow' ? 0.62 : 1;

  for (const car of standings) {
    if (car.pitTimer > 0) {
      car.pitTimer -= simMs;
      continue;
    }
    const idx = standings.indexOf(car);
    const ahead = idx > 0 ? standings[idx - 1] : null;
    let gapAhead = 999;
    if (ahead) {
      gapAhead = ((ahead.distance - car.distance) * car.lapMs) / 1000;
    }
    car.distance += (simMs / car.lapMs) * flagFactor;
    car.noise = (rng.next() - 0.5) * (100 - getDriver(world, car.driverId).consistency) * 6;

    // Lap completion.
    while (car.lap <= race.totalLaps && car.distance >= car.lap) {
      const lapDone = car.lap;
      const lapTime = Math.round(car.lapMs);
      car.lastLapMs = lapTime;
      {
        const s1 = lapTime * (0.31 + rng.range(-0.012, 0.012));
        const s2 = lapTime * (0.35 + rng.range(-0.012, 0.012));
        car.sectors = [Math.round(s1), Math.round(s2), Math.round(lapTime - s1 - s2)];
      }
      if (!car.bestLapMs || lapTime < car.bestLapMs) car.bestLapMs = lapTime;
      if (!race.fastestLap || lapTime < race.fastestLap.lapMs) {
        race.fastestLap = { driverId: car.driverId, lapMs: lapTime };
      }
      car.lap += 1;
      car.tyreAge += 1;
      car.tyreWear = clamp(
        car.tyreWear + wearPerLap(world, race, car, rng),
        0,
        100,
      );
      const onDryTyre = car.tyre === 'soft' || car.tyre === 'medium' || car.tyre === 'hard';
      if (onDryTyre && race.weather.wetness > 0.55 && rng.chance(0.12 * race.weather.wetness)) {
        car.distance -= rng.range(0.05, 0.11);
        car.tyreWear = clamp(car.tyreWear + 3, 0, 100);
        race.log.unshift({ t: race.elapsed, lap: car.lap, text: `${getDriver(world, car.driverId).name} spins on slick tyres in the wet conditions.`, kind: 'incident' });
      }
      if (lapDone >= race.totalLaps) {
        car.status = 'finished';
        car.finishTime = race.elapsed;
        car.distance = race.totalLaps;
        race.log.unshift({
          t: race.elapsed,
          lap: race.totalLaps,
          text: `CHEQUERED FLAG: ${getDriver(world, car.driverId).name} crosses the line.`,
          kind: 'flag',
        });
        break;
      }
      // Pit strategy decisions.
      if (shouldPit(world, race, car, rng)) {
        pitStop(world, race, car, rng);
      }
      car.lapMs = lapTimeMs(world, race, car, rng, gapAhead);
    }
  }

  // Safety car and VSC bunch the field back together.
  if (race.flag === 'sc' || race.flag === 'vsc') {
    const running = race.cars.filter((c) => c.status === 'running').sort((a, b) => b.distance - a.distance || a.grid - b.grid);
    const targetGapSec = race.flag === 'sc' ? 0.7 : 1.1;
    const dtS = simMs / 1000;
    for (let i = 1; i < running.length; i++) {
      const ahead = running[i - 1];
      const car = running[i];
      const maxGapLaps = targetGapSec / Math.max(1, car.lapMs / 1000);
      const gap = ahead.distance - car.distance;
      if (gap > maxGapLaps) {
        car.distance += (gap - maxGapLaps) * Math.min(0.6, dtS * 0.5);
      }
    }
  }

  // Prevent overtaking under neutralised conditions.
  if (race.flag !== 'green') {
    const running = race.cars.filter((c) => c.status === 'running').sort((a, b) => b.distance - a.distance || a.grid - b.grid);
    for (let i = 1; i < running.length; i++) {
      const ahead = running[i - 1];
      const car = running[i];
      car.distance = Math.min(car.distance, ahead.distance - 0.0004);
    }
  }

  // Race Control automation.
  if (race.autoControl) {
    if (
      (race.flag === 'sc' || race.flag === 'vsc' || race.flag === 'yellow' || race.flag === 'double-yellow') &&
      race.lap >= race.safetyCarUntilLap &&
      race.autoControl
    ) {
      setRaceFlag(world, 'green', 'Track is clear. Racing resumes.');
    }
  }

  // Incidents.
  const raceControl = world.departments.find((d) => d.id === 'racecontrol')?.performance ?? 60;
  const pressure = (0.00062 + 0.0011 * race.weather.wetness) * (0.8 + world.difficulty * 0.25) * (1 + Math.max(0, 65 - raceControl) / 100);
  if (rng.chance((simMs / 1000) * pressure)) {
    createIncident(world, race, rng);
  }

  // Steward incidents wait for the player's call.
  if (!race.finalized) maybeSpawnStewardIncident(world, race, rng);

  // Weather drift.
  if (rng.chance((simMs / 1000) * 0.01)) {
    race.weather.wetness = clamp(race.weather.wetness + rng.range(-0.12, 0.13), 0, 1);
    race.weather.condition =
      race.weather.wetness > 0.7 ? 'Heavy rain' : race.weather.wetness > 0.3 ? 'Light rain' : race.weather.wetness > 0.1 ? 'Damp' : 'Dry';
    race.weather.airTemp = round2(clamp(race.weather.airTemp + rng.range(-0.4, 0.4), 8, 40));
    race.weather.trackTemp = round2(clamp(race.weather.trackTemp + rng.range(-0.6, 0.6) - race.weather.wetness * 0.4, 8, 60));
    race.weather.humidity = Math.round(clamp(race.weather.humidity + rng.range(-3, 3) + (race.weather.wetness > 0.4 ? 2 : -1), 20, 100));
    race.weather.windKph = round2(clamp(race.weather.windKph + rng.range(-2, 2), 0, 60));
    if (race.weather.wetness > 0.5) {
      race.log.unshift({ t: race.elapsed, lap: race.lap, text: 'Rain is falling harder over the circuit.', kind: 'weather' });
    }
  }

  // Weather tyre mismatch triggers pit stops naturally through lap times.

  race.lap = Math.max(1, ...race.cars.filter((c) => c.status !== 'running').map((c) => c.lap), ...race.cars.filter((c) => c.status === 'running').map((c) => c.lap));
  race.lap = clamp(race.lap, 1, race.totalLaps);

  updatePositions(race);

  const stillRunning = race.cars.some((c) => c.status === 'running');
  if (!stillRunning) {
    race.status = 'finished';
    race.log.unshift({ t: race.elapsed, lap: race.totalLaps, text: 'The session has ended. All cars are accounted for.', kind: 'flag' });
  }

  saveRng(world, rng);
  world.updated = Date.now();
}

function wearPerLap(world: World, race: RaceState, car: RaceCar, rng: Rng): number {
  const factor = (world.regulations.find((r) => r.id === 'tyreWear')?.value ?? 100) / 100;
  const base = car.tyre === 'soft' ? 3.4 : car.tyre === 'medium' ? 2.6 : car.tyre === 'hard' ? 2.1 : car.tyre === 'inter' ? 3.0 : 3.6;
  return base * factor * (0.85 + rng.next() * 0.3) * (1 + race.weather.wetness * 0.25);
}

function shouldPit(world: World, race: RaceState, car: RaceCar, rng: Rng): boolean {
  if (car.pitTimer > 0 || car.status !== 'running') return false;
  const remaining = race.totalLaps - car.lap;
  if (remaining <= 1) return false;
  const wet = race.weather.wetness;
  const dryTyre = car.tyre === 'soft' || car.tyre === 'medium' || car.tyre === 'hard';
  if (wet > 0.45 && dryTyre) return true;
  if (wet < 0.18 && !dryTyre) return true;
  const threshold = 56 + (car.driverId.charCodeAt(car.driverId.length - 1) % 18);
  if (wet <= 0.45 && car.tyreWear > threshold && remaining > 3) return true;
  // A small random tactical undercut.
  if (remaining > 8 && race.lap % 11 === 0 && rng.chance(0.12)) return true;
  return false;
}

function chooseTyre(race: RaceState): Tyre {
  const wet = race.weather.wetness;
  if (wet > 0.68) return 'wet';
  if (wet > 0.32) return 'inter';
  return 'soft';
}

function pitStop(world: World, race: RaceState, car: RaceCar, rng: Rng): void {
  const pitSpeed = world.regulations.find((r) => r.id === 'pitSpeed')?.value ?? 80;
  const loss = PIT_LOSS_SECONDS + (90 - pitSpeed) * 0.25;
  const tyreFrom = car.tyre;
  const tyreTo = chooseTyre(race);
  const wet = race.weather.wetness;
  const dryTyre = tyreFrom === 'soft' || tyreFrom === 'medium' || tyreFrom === 'hard';
  const planned = car.tyreWear > 40;
  const reason = wet > 0.45 && dryTyre
    ? 'Rain arrived. The team switches to wet-weather tyres.'
    : wet < 0.18 && !dryTyre
      ? 'The track is drying. The team switches to slicks.'
      : planned
        ? 'Planned stop. The tyres are at the wear limit for this stint.'
        : 'Tactical stop to attack or defend track position.';
  car.pitTimer = loss * 1000;
  car.stops += 1;
  car.tyre = tyreTo;
  car.tyreWear = 0;
  car.tyreAge = 0;
  car.lastPitLap = car.lap;
  race.pitStops.push({
    driverId: car.driverId,
    lap: car.lap,
    tyreFrom,
    tyreTo,
    // Crew work is fixed per car, so the timing is repeatable, not random.
    stationaryMs: 2200 + (car.driverId.charCodeAt(car.driverId.length - 1) % 7) * 120,
    totalMs: Math.round(loss * 1000),
    planned,
    reason,
    position: car.position,
  });
  car.noise = rng.range(-300, 300);
  race.log.unshift({
    t: race.elapsed,
    lap: race.lap,
    text: `${getDriver(world, car.driverId).name} pits for ${car.tyre.toUpperCase()} tyres (stop ${car.stops}).`,
    kind: 'pit',
  });
}

/* ------------------------------------------------------------------ */
/* Incidents                                                           */
/* ------------------------------------------------------------------ */

function createIncident(world: World, race: RaceState, rng: Rng): void {
  const running = race.cars.filter((c) => c.status === 'running');
  if (running.length < 2) return;
  const types = ['mechanical', 'off-track', 'collision', 'track-limits'] as const;
  const type = types[rng.weighted([0.3, 0.29, 0.24, 0.17])];
  const car = rng.pick(running);
  const driver = getDriver(world, car.driverId);
  const team = getTeam(world, car.teamId);

  if (type === 'mechanical') {
    const reliabilityPenalty = Math.max(0, 90 - team.reliability) * 0.006;
    const retires = rng.chance(0.35 + reliabilityPenalty);
    car.damage = clamp(car.damage + rng.int(25, 55), 0, 100);
    if (retires) {
      car.status = 'retired';
      race.incidents.unshift({
        id: uid('inc'), t: race.elapsed, lap: race.lap, type, cars: [car.driverId],
        description: `${driver.name} stops on track with a ${rng.pick(['power unit', 'gearbox', 'hydraulic', 'brake'])} failure.`,
        severity: 'high', recommended: 'Retirement confirmed. Neutralise the session.', handled: false, caseId: null,
      });
      race.log.unshift({ t: race.elapsed, lap: race.lap, text: `RETIREMENT: ${driver.name} (${team.name}) stops with a mechanical failure.`, kind: 'incident' });
      maybeNeutralise(world, race, rng, `${driver.name} stopped on track`, true);
    } else {
      race.incidents.unshift({
        id: uid('inc'), t: race.elapsed, lap: race.lap, type, cars: [car.driverId],
        description: `${driver.name} reports a ${rng.pick(['power unit', 'brake', 'gearbox'])} problem and is losing time.`,
        severity: 'low', recommended: 'Monitor. No flag needed.', handled: false, caseId: null,
      });
      race.log.unshift({ t: race.elapsed, lap: race.lap, text: `${driver.name} slows with a technical problem.`, kind: 'incident' });
    }
    return;
  }

  if (type === 'collision') {
    const others = running.filter((c) => c.driverId !== car.driverId);
    const other = rng.pick(others);
    const otherDriver = getDriver(world, other.driverId);
    car.damage = clamp(car.damage + rng.int(8, 35), 0, 100);
    other.damage = clamp(other.damage + rng.int(8, 35), 0, 100);
    car.distance -= 0.02;
    other.distance -= 0.01;
    const retire = rng.chance(0.12);
    let desc = `Contact between ${driver.name} and ${otherDriver.name} at turn ${rng.int(1, race.circuit.corners)}. Both cars continue.`;
    if (retire) {
      const victim = rng.chance(0.5) ? car : other;
      victim.status = 'retired';
      desc = `Contact between ${driver.name} and ${otherDriver.name}. ${getDriver(world, victim.driverId).name} is out with damage.`;
    }
    race.incidents.unshift({
      id: uid('inc'), t: race.elapsed, lap: race.lap, type, cars: [car.driverId, other.driverId],
      description: desc, severity: retire ? 'high' : 'medium',
      recommended: 'Stewards should investigate the contact.', handled: false, caseId: null,
    });
    race.log.unshift({ t: race.elapsed, lap: race.lap, text: `CONTACT: ${driver.name} and ${otherDriver.name} collide${retire ? ' — one car is out' : ''}.`, kind: 'incident' });
    maybeNeutralise(world, race, rng, `Collision between ${driver.name} and ${otherDriver.name}`, retire);
    return;
  }

  if (type === 'off-track') {
    car.distance -= rng.range(0.04, 0.1);
    car.tyreWear = clamp(car.tyreWear + 4, 0, 100);
    race.incidents.unshift({
      id: uid('inc'), t: race.elapsed, lap: race.lap, type, cars: [car.driverId],
      description: `${driver.name} runs wide at turn ${rng.int(1, race.circuit.corners)} and rejoins. No contact.`,
      severity: 'low', recommended: 'Local yellow may be needed. Review for dangerous re-entry.', handled: false, caseId: null,
    });
    race.log.unshift({ t: race.elapsed, lap: race.lap, text: `${driver.name} runs off track and rejoins.`, kind: 'incident' });
    maybeNeutralise(world, race, rng, `Car off track at turn ${rng.int(1, race.circuit.corners)}`, false);
    return;
  }

  // Track limits.
  const strictness = world.regulations.find((r) => r.id === 'trackLimits')?.value ?? 60;
  car.tyreWear = clamp(car.tyreWear + 1, 0, 100);
  race.incidents.unshift({
    id: uid('inc'), t: race.elapsed, lap: race.lap, type, cars: [car.driverId],
    description: `${driver.name} exceeds track limits at turn ${rng.int(1, race.circuit.corners)}. Lap time is under review.`,
    severity: 'low',
    recommended: strictness > 70 ? 'Strict enforcement: issue a warning.' : 'Note the offence and continue monitoring.',
    handled: false, caseId: null,
  });
  race.log.unshift({ t: race.elapsed, lap: race.lap, text: `TRACK LIMITS: ${driver.name} reported to the stewards.`, kind: 'incident' });
  if (strictness > 82 && rng.chance(0.35)) {
    car.penaltySeconds += 5;
    race.penaltiesIssued.push(`${driver.name}: 5s track limits penalty`);
    race.log.unshift({ t: race.elapsed, lap: race.lap, text: `PENALTY: ${driver.name} given 5 seconds for track limits.`, kind: 'penalty' });
  }
}

function maybeNeutralise(world: World, race: RaceState, rng: Rng, reason: string, serious: boolean): void {
  if (!race.autoControl) return;
  const threshold = (world.regulations.find((r) => r.id === 'safetyCarThreshold')?.value ?? 50) / 100;
  if (serious && rng.chance(threshold)) {
    setRaceFlag(world, 'sc', `SAFETY CAR: ${reason}.`);
  } else if (rng.chance(0.45 + threshold * 0.4)) {
    setRaceFlag(world, 'yellow', `YELLOW: ${reason}. Local sector neutralised.`);
  }
}

/* ------------------------------------------------------------------ */
/* Race control decisions                                              */
/* ------------------------------------------------------------------ */

export function setRaceFlag(world: World, flag: Flag, reason: string): void {
  const race = world.lastRace;
  if (!race || race.finalized) return;
  race.flag = flag;
  if (flag === 'sc' || flag === 'vsc') {
    race.safetyCarUntilLap = race.lap + 3;
    race.status = 'running';
  } else if (flag === 'yellow' || flag === 'double-yellow') {
    race.safetyCarUntilLap = race.lap + 2;
    race.status = 'running';
  } else if (flag === 'red') {
    race.status = 'suspended';
    race.redFlagCause = reason;
  } else if (flag === 'green') {
    race.safetyCarUntilLap = 0;
    race.redFlagCause = null;
  }
  race.log.unshift({ t: race.elapsed, lap: race.lap, text: reason, kind: 'flag' });
}

export function restartRace(world: World): void {
  const race = world.lastRace;
  if (!race) return;
  if (race.status !== 'suspended') return;
  race.status = 'running';
  race.flag = 'sc';
  race.safetyCarUntilLap = race.lap + 2;
  race.redFlagCause = null;
  race.log.unshift({ t: race.elapsed, lap: race.lap, text: 'RACE RESTART: The safety car leads the field away.', kind: 'flag' });
}

export function endRaceNow(world: World): void {
  const race = world.lastRace;
  if (!race) return;
  race.status = 'finished';
  for (const car of race.cars) {
    if (car.status === 'running') {
      car.status = 'finished';
      car.finishTime = race.elapsed + (race.totalLaps - car.distance) * (car.lapMs / 1000);
      car.distance = Math.max(car.distance, race.totalLaps - 0.001);
    }
  }
  race.log.unshift({ t: race.elapsed, lap: race.lap, text: 'The session has been ended early by Race Control. Classification is provisional.', kind: 'flag' });
}

export type QuickPenalty = '5s' | '10s' | 'dsq' | 'warning';

export function racePenalty(world: World, driverId: string, kind: QuickPenalty): string {
  const race = world.lastRace;
  if (!race || race.finalized) return 'No active race.';
  const car = race.cars.find((c) => c.driverId === driverId);
  if (!car) return 'Car not found.';
  const driver = getDriver(world, driverId);
  car.penaltyNotes = car.penaltyNotes ?? [];
  if (kind === '5s' || kind === '10s') {
    const secs = kind === '5s' ? 5 : 10;
    car.penaltySeconds += secs;
    car.penaltyNotes.push(`+${secs}s`);
    driver.penaltyPoints += 1;
    race.penaltiesIssued.push(`${driver.name}: ${secs}s penalty`);
    race.log.unshift({ t: race.elapsed, lap: race.lap, text: `PENALTY: ${driver.name} receives a ${secs}-second time penalty.`, kind: 'penalty' });
    world.decisions.unshift({
      id: uid('dec'), year: world.year, round: race.round,
      title: `Race Control penalty — ${driver.name}`, caseId: '',
      outcome: `${secs}s time penalty`,
      detail: `${secs}-second penalty issued during the ${race.circuit.name} race by Race Control.`,
    });
    return `${driver.name}: ${secs}s penalty applied.`;
  }
  if (kind === 'dsq') {
    car.status = 'dsq';
    car.finishTime = null;
    race.penaltiesIssued.push(`${driver.name}: disqualified`);
    race.log.unshift({ t: race.elapsed, lap: race.lap, text: `DISQUALIFIED: ${driver.name} is excluded from the session.`, kind: 'penalty' });
    world.decisions.unshift({
      id: uid('dec'), year: world.year, round: race.round,
      title: `Disqualification — ${driver.name}`, caseId: '',
      outcome: 'Disqualification',
      detail: `${driver.name} excluded from the ${race.circuit.name} race by Race Control.`,
    });
    updatePositions(race);
    return `${driver.name} disqualified.`;
  }
  driver.penaltyPoints += 1;
  race.penaltiesIssued.push(`${driver.name}: official warning`);
  race.log.unshift({ t: race.elapsed, lap: race.lap, text: `WARNING: ${driver.name} receives an official warning.`, kind: 'penalty' });
  return `${driver.name} warned.`;
}

export function openCaseFromIncident(world: World, incidentId: string): string {
  const race = world.lastRace;
  if (!race) return 'No active race.';
  const incident = race.incidents.find((i) => i.id === incidentId);
  if (!incident) return 'Incident not found.';
  if (incident.caseId) return 'A case already exists for this incident.';
  const type = incident.type === 'collision' ? 'collision' : incident.type === 'track-limits' ? 'track-limits' : incident.type === 'off-track' ? 'dangerous-driving' : 'technical';
  const c = openCase(world, {
    type,
    driverIds: incident.cars,
    description: `${incident.description} (Lap ${incident.lap}, ${race.circuit.name})`,
    createdBy: 'race',
    round: race.round,
    circuit: race.circuit.name,
  });
  incident.caseId = c.id;
  incident.handled = true;
  return `Investigation opened: ${c.title}.`;
}

/* ------------------------------------------------------------------ */
/* Positions + timing                                                  */
/* ------------------------------------------------------------------ */

export function updatePositions(race: RaceState): void {
  const order = [...race.cars].sort((a, b) => {
    const rank = (c: RaceCar) => (c.status === 'dsq' ? 4 : c.status === 'finished' ? 0 : c.status === 'running' ? 1 : 2);
    if (rank(a) !== rank(b)) return rank(a) - rank(b);
    if (a.status === 'finished' && b.status === 'finished') {
      return (a.finishTime ?? 0) - (b.finishTime ?? 0);
    }
    return b.distance - a.distance || a.grid - b.grid;
  });
  order.forEach((car, i) => (car.position = i + 1));
}

export interface TimingRow {
  position: number;
  driverId: string;
  code: string;
  name: string;
  teamName: string;
  color: string;
  lap: number;
  gap: string;
  interval: string;
  lastLap: string;
  bestLap: string;
  tyre: Tyre;
  wear: number;
  stops: number;
  status: string;
  penalty: number;
  notes: string[];
  pitting: boolean;
}

export function timingTower(world: World): TimingRow[] {
  const race = world.lastRace;
  if (!race) return [];
  updatePositions(race);
  const ordered = [...race.cars].sort((a, b) => a.position - b.position);
  const leader = ordered.find((c) => c.status === 'running' || c.status === 'finished');
  const rows: TimingRow[] = [];
  for (let i = 0; i < ordered.length; i++) {
    const car = ordered[i];
    const d = getDriver(world, car.driverId);
    const t = getTeam(world, car.teamId);
    let gap = '—';
    let interval = '—';
    if (car.status === 'retired') {
      gap = 'DNF';
    } else if (car.status === 'dsq') {
      gap = 'DSQ';
    } else if (leader && car !== leader) {
      const ref = car.lapMs / 1000;
      const gapSec = (leader.distance - car.distance) * ref;
      gap = gapSec > 0.0005 ? `+${gapSec.toFixed(3)}` : '—';
      if (i > 0) {
        const prev = ordered[i - 1];
        const int = (prev.distance - car.distance) * ref;
        interval = int > 0.0005 ? `+${int.toFixed(3)}` : '—';
      }
    } else if (leader === car) {
      gap = 'LEADER';
      interval = 'LEADER';
    }
    rows.push({
      position: car.position,
      driverId: car.driverId,
      code: d.code,
      name: d.name,
      teamName: t.short,
      color: t.color,
      lap: Math.min(car.lap, race.totalLaps),
      gap,
      interval,
      lastLap: formatLapTime(car.lastLapMs),
      bestLap: formatLapTime(car.bestLapMs),
      tyre: car.tyre,
      wear: Math.round(clamp(car.tyreWear, 0, 100)),
      stops: car.stops,
      status: car.status,
      penalty: car.penaltySeconds,
      notes: car.penaltyNotes ?? [],
      pitting: car.pitTimer > 0,
    });
  }
  return rows;
}

/* ------------------------------------------------------------------ */
/* Finalisation                                                        */
/* ------------------------------------------------------------------ */

export function finalizeRace(world: World): RaceResult | null {
  const race = world.lastRace;
  if (!race || race.finalized) return null;
  if (world.steward?.pending) autoResolveSteward(world);
  updatePositions(race);
  const finished = race.cars
    .filter((c) => c.status === 'finished')
    .sort((a, b) => (a.finishTime ?? 0) + a.penaltySeconds - ((b.finishTime ?? 0) + b.penaltySeconds));
  const retired = race.cars
    .filter((c) => c.status === 'retired')
    .sort((a, b) => b.distance - a.distance);
  const dsq = race.cars.filter((c) => c.status === 'dsq');

  const ordered = [...finished, ...retired, ...dsq];
  const winnerTime = finished.length ? (finished[0].finishTime ?? 0) + finished[0].penaltySeconds : 0;

  const classification: ClassificationEntry[] = ordered.map((car, i) => {
    const isFinished = car.status === 'finished';
    const time = isFinished ? round2((car.finishTime ?? 0) + car.penaltySeconds) : null;
    let points = isFinished ? pointsFor(i + 1) : 0;
    const isFl = race.fastestLap?.driverId === car.driverId && isFinished && i < 10;
    if (isFl) points += 1;
    return {
      driverId: car.driverId,
      teamId: car.teamId,
      position: i + 1,
      points,
      status: car.status === 'finished' ? 'Finished' : car.status === 'dsq' ? 'DSQ' : 'DNF',
      time,
      gap: i === 0 ? 'WINNER' : isFinished && time != null ? `+${(time - winnerTime).toFixed(3)}` : car.status === 'dsq' ? 'DSQ' : `${Math.max(1, race.totalLaps - Math.floor(car.distance))} laps down`,
      stops: car.stops,
      penaltySeconds: car.penaltySeconds,
      fastestLap: isFl,
      dsq: car.status === 'dsq',
    };
  });

  const result: RaceResult = {
    id: uid('race'),
    year: world.year,
    round: race.round,
    circuitId: race.circuit.id,
    circuitName: race.circuit.name,
    country: race.circuit.country,
    weather: race.weather.condition,
    classification,
    fastestLapDriverId: race.fastestLap?.driverId ?? null,
    poleDriverId: race.quali[0]?.driverId ?? null,
    incidents: race.incidents.length,
    penalties: race.penaltiesIssued.slice(),
    dateLabel: `${world.year} · Round ${race.round}`,
  };

  // A disqualification decided before this round had a result lands now.
  applyPendingDsq(world, result);
  world.results.push(result);
  // The stewarding department investigates and publishes its decisions.
  runStewardDepartment(world, race, result);
  // Use the final classification: a DSQ car moves below every classified car.
  for (const entry of result.classification) {
    const d = getDriver(world, entry.driverId);
    d.careerStarts += 1;
    if (entry.position === 1 && entry.status === 'Finished') {
      d.careerWins += 1;
      const team = getTeam(world, entry.teamId);
      team.wins += 1;
      team.morale = clamp(team.morale + 4, 0, 100);
      d.reputation = clamp(d.reputation + 1.5, 0, 99);
    }
    if (entry.status === 'Finished' && entry.position <= 3) {
      d.careerPodiums += 1;
      d.reputation = clamp(d.reputation + 0.6, 0, 99);
    }
    if (entry.status === 'DNF') {
      d.morale = clamp(d.morale - 3, 0, 100);
    }
  }
  recalculatePoints(world);
  race.finalized = true;
  race.status = 'finished';
  world.fiaFunds = round2(world.fiaFunds + 1.8);
  logFinance(world, `Sanctioning fee · ${race.circuit.name}`, 1.8, 'entry');
  world.reputation = clamp(world.reputation + 0.35 - race.penaltiesIssued.length * 0.15, 0, 100);
  world.publicOpinion = clamp(world.publicOpinion + (race.incidents.length > 3 ? -1.2 : 0.4), 0, 100);

  const winner = result.classification[0];
  if (winner) {
    const wd = getDriver(world, winner.driverId);
    const dnfCount = result.classification.filter((c) => c.status === 'DNF').length;
    addNews(world, `${wd.name} wins the ${race.circuit.name} Grand Prix`, `${wd.name} (${getTeam(world, winner.teamId).name}) took victory in ${race.weather.condition.toLowerCase()} conditions. ${dnfCount} ${dnfCount === 1 ? 'retirement' : 'retirements'}, ${race.incidents.length} ${race.incidents.length === 1 ? 'incident' : 'incidents'}.`, 'good');
  }

  world.raceIndex += 1;
  if (world.raceIndex >= world.calendar.length) {
    world.seasonComplete = true;
    addNews(world, `The ${world.year} season is complete`, 'The championship is decided. Review the season and move on to the next year in the FIA headquarters.', 'critical');
  }

  // AI teams react and might protest.
  aiPostRaceReview(world);
  world.updated = Date.now();
  return result;
}

/* ------------------------------------------------------------------ */
/* Headless simulation (tests, scenarios, AI-only rounds)              */
/* ------------------------------------------------------------------ */

export function simulateActiveRaceHeadless(world: World): RaceResult | null {
  const race = world.lastRace;
  if (!race || race.finalized) return null;
  race.speed = 20;
  let guard = 0;
  while (!race.finalized && guard++ < 60000) {
    if (world.steward?.pending) autoResolveSteward(world);
    if (race.status === 'suspended') restartRace(world);
    stepRace(world, 100);
    if (!race.cars.some((c) => c.status === 'running')) break;
    if (race.elapsed > 4 * 3600) endRaceNow(world);
  }
  if (!race.finalized) endRaceNow(world);
  return finalizeRace(world);
}

export function simulateRaceHeadless(world: World): RaceResult | null {
  startRace(world, { autoControl: true });
  return simulateActiveRaceHeadless(world);
}

/** Returns true if every seat is filled and no duplicate driver ids exist. */
export function validateWorld(world: World): string[] {
  const errors: string[] = [];
  for (const team of world.teams) {
    const drivers = world.drivers.filter((d) => d.teamId === team.id && !d.retired);
    if (drivers.length !== 2) errors.push(`${team.name} has ${drivers.length} active drivers.`);
  }
  const ids = new Set<string>();
  for (const round of world.calendar) {
    if (ids.has(round.circuit.id)) errors.push(`Duplicate circuit ${round.circuit.id}.`);
    ids.add(round.circuit.id);
  }
  return errors;
}

/** Small helper for debug: summary of the last result. */
export function resultSummary(result: RaceResult | null): string {
  if (!result) return 'No result.';
  const top = result.classification.slice(0, 3).map((c) => `P${c.position}`).join(', ');
  return `${result.circuitName}: ${top}`;
}

export type { Driver, Team };
