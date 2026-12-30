import type {
  ClassificationEntry,
  Driver,
  Flag,
  IncidentType,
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
import {
  BARRIER_M,
  CAR_LENGTH_M,
  CAR_WIDTH_M,
  HOLD_GAP_M,
  PASS_CLEAR_M,
  TYRE_HALF_WIDTH_M,
  TRACK_HALF_WIDTH_M,
  WHEEL_HALF_M,
  buildTrack,
  cornerNear,
  trackLimitState,
  turnNumberAt,
  type TrackGeo,
} from './track';
import { recordReplayFrame } from './replay';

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
  const geo = buildTrack(circuit);
  const quali = opts.grid && opts.grid.length ? opts.grid : simulateQualifying(world, circuit);
  const rng = rngOf(world);
  // Grid slots are 8 m apart and alternate left and right of the centre line.
  const gridGap = 8 / geo.lengthM;

  const cars: RaceCar[] = quali.map((q, i) => {
    const d = getDriver(world, q.driverId);
    const timePenalty = world.timePenalties[d.id] ?? 0;
    return {
      driverId: d.id,
      teamId: d.teamId,
      grid: i + 1,
      distance: -(i * gridGap),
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
      lat: i % 2 === 0 ? 1.3 : -1.3,
      yaw: 0,
      offTrack: false,
      wheelsOutside: 0,
      trackLimitStrikes: 0,
      offSinceT: null,
      offAheadId: null,
      offLat: 0,
      contactCooldown: 0,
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
    replay: [],
  };

  // Wet weather start: everyone begins on wet-weather tyres.
  if (wetness > 0.3) {
    for (const car of cars) car.tyre = wetness > 0.7 ? 'wet' : 'inter';
  } else {
    for (const car of cars) car.tyre = rng.chance(0.55) ? 'medium' : 'soft';
  }
  for (const car of cars) car.lapMs = lapTimeMs(world, race, car, rng);
  recordReplayFrame(race);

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
  const simS = simMs / 1000;
  race.elapsed += simS;
  const geo = buildTrack(race.circuit);
  const green = race.flag === 'green';
  const flagFactor = race.flag === 'sc' ? 0.55 : race.flag === 'vsc' ? 0.72 : race.flag === 'yellow' ? 0.86 : race.flag === 'double-yellow' ? 0.62 : 1;
  const holdGap = HOLD_GAP_M / geo.lengthM;
  const queueGap = (CAR_LENGTH_M + 0.35) / geo.lengthM;

  const standings = race.cars
    .filter((c) => c.status === 'running')
    .sort((a, b) => b.distance - a.distance || a.grid - b.grid);

  // 1. Lateral movement, spins and contact cool-downs.
  for (let i = 0; i < standings.length; i++) {
    const car = standings[i];
    if (car.contactCooldown > 0) car.contactCooldown = Math.max(0, car.contactCooldown - simS);
    if (car.yaw !== 0) {
      const decay = simS * 3.2;
      car.yaw = Math.sign(car.yaw) * Math.max(0, Math.abs(car.yaw) - decay);
    }
    if (car.pitTimer > 0) continue;
    const ahead = i > 0 ? standings[i - 1] : null;
    const behind = i < standings.length - 1 ? standings[i + 1] : null;
    updateLateral(world, race, geo, car, ahead, behind, simS, rng, green);
  }

  // 2. Distance, laps and pit stops.
  for (let idx = 0; idx < standings.length; idx++) {
    const car = standings[idx];
    if (car.pitTimer > 0) {
      car.pitTimer -= simMs;
      if (car.pitTimer <= 0) {
        car.pitTimer = 0;
        car.lat = geo.pit.side * (TRACK_HALF_WIDTH_M - 0.5);
      }
      continue;
    }
    const ahead = idx > 0 ? standings[idx - 1] : null;
    let gapAhead = 999;
    if (ahead) gapAhead = ((ahead.distance - car.distance) * car.lapMs) / 1000;
    let step = (simMs / car.lapMs) * flagFactor;
    // A car cannot pass through the car ahead unless there is room beside it.
    if (ahead && ahead.pitTimer <= 0) {
      const gap = ahead.distance - car.distance;
      const sep = Math.abs(car.lat - ahead.lat);
      if (green) {
        if (gap < holdGap * 4 && sep < PASS_CLEAR_M && car.distance + step > ahead.distance - holdGap) {
          step = Math.max(0, ahead.distance - holdGap - car.distance);
        }
      } else {
        // Under a neutralised track the field queues nose to tail and cannot overtake.
        const limit = ahead.distance - queueGap;
        if (car.distance + step > limit) step = Math.max(0, limit - car.distance);
      }
    }
    car.distance += step;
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
      car.tyreWear = clamp(car.tyreWear + wearPerLap(world, race, car, rng), 0, 100);
      const onDryTyre = car.tyre === 'soft' || car.tyre === 'medium' || car.tyre === 'hard';
      if (onDryTyre && race.weather.wetness > 0.55 && rng.chance(0.12 * race.weather.wetness)) {
        wetSpin(world, race, car, rng);
      }
      if (lapDone >= race.totalLaps) {
        // Exact finish time: remove the part of this step that is past the line.
        const overshoot = Math.max(0, car.distance - race.totalLaps);
        car.status = 'finished';
        car.finishTime = Math.max(0, race.elapsed - overshoot * (car.lapMs / 1000));
        car.distance = race.totalLaps;
        car.offTrack = false;
        car.wheelsOutside = 0;
        car.offSinceT = null;
        car.offAheadId = null;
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

  // 3. Contact between cars that overlap on track.
  detectContacts(world, race, geo, rng);

  // 4. Track limits, off-track episodes and barrier hits.
  updateTrackLimits(world, race, geo, rng);

  // Safety car and VSC bunch the field back together.
  if (race.flag === 'sc' || race.flag === 'vsc') {
    const bunch = race.cars.filter((c) => c.status === 'running' && c.pitTimer <= 0).sort((a, b) => b.distance - a.distance || a.grid - b.grid);
    const targetGapSec = race.flag === 'sc' ? 0.7 : 1.1;
    for (let i = 1; i < bunch.length; i++) {
      const ahead = bunch[i - 1];
      const car = bunch[i];
      const maxGapLaps = targetGapSec / Math.max(1, car.lapMs / 1000);
      const gap = ahead.distance - car.distance;
      if (gap > maxGapLaps) {
        car.distance += (gap - maxGapLaps) * Math.min(0.6, simS * 0.5);
      }
    }
  }

  // Prevent overtaking under neutralised conditions.
  if (race.flag !== 'green') {
    const queue = race.cars.filter((c) => c.status === 'running' && c.pitTimer <= 0).sort((a, b) => b.distance - a.distance || a.grid - b.grid);
    for (let i = 1; i < queue.length; i++) {
      const ahead = queue[i - 1];
      const car = queue[i];
      car.distance = Math.min(car.distance, ahead.distance - queueGap);
    }
  }

  // Race Control automation.
  if (race.autoControl) {
    if (
      (race.flag === 'sc' || race.flag === 'vsc' || race.flag === 'yellow' || race.flag === 'double-yellow') &&
      race.lap >= race.safetyCarUntilLap
    ) {
      setRaceFlag(world, 'green', 'Track is clear. Racing resumes.');
    }
  }

  // Mechanical failures are random events. Contact and off-track events come from positions above.
  const raceControl = world.departments.find((d) => d.id === 'racecontrol')?.performance ?? 60;
  const pressure = (0.00062 + 0.0011 * race.weather.wetness) * (0.8 + world.difficulty * 0.25) * (1 + Math.max(0, 65 - raceControl) / 100);
  if (rng.chance(simS * pressure)) {
    createIncident(world, race, rng);
  }

  // Steward incidents wait for the player's call.
  if (!race.finalized) maybeSpawnStewardIncident(world, race, rng);

  // Weather drift.
  if (rng.chance(simS * 0.01)) {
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

  race.lap = Math.max(1, ...race.cars.map((c) => c.lap));
  race.lap = clamp(race.lap, 1, race.totalLaps);

  updatePositions(race);
  recordReplayFrame(race);

  const stillRunning = race.cars.some((c) => c.status === 'running');
  if (!stillRunning) {
    race.status = 'finished';
    race.log.unshift({ t: race.elapsed, lap: race.totalLaps, text: 'The session has ended. All cars are accounted for.', kind: 'flag' });
  }

  saveRng(world, rng);
  world.updated = Date.now();
}

/** Lap fraction 0-1 of a distance in laps. */
export function lapFractionOf(distance: number): number {
  const f = distance % 1;
  return f < 0 ? f + 1 : f;
}

/** Number of four-wheel-off episodes that makes a repeated track-limits offence. */
export function trackLimitThreshold(world: World): number {
  const strictness = world.regulations.find((r) => r.id === 'trackLimits')?.value ?? 60;
  return strictness >= 75 ? 2 : strictness >= 45 ? 3 : 4;
}

function moveToward(value: number, target: number, maxStep: number): number {
  if (value < target) return Math.min(target, value + maxStep);
  if (value > target) return Math.max(target, value - maxStep);
  return value;
}

function ordinal(n: number): string {
  const s = ['th', 'st', 'nd', 'rd'];
  const v = n % 100;
  return `${n}${s[(v - 20) % 10] || s[v] || s[0]}`;
}

function addRaceIncident(race: RaceState, inc: Omit<RaceIncident, 'id' | 'handled' | 'caseId'>): RaceIncident {
  const full: RaceIncident = { ...inc, id: uid('inc'), handled: false, caseId: null };
  race.incidents.unshift(full);
  return full;
}

/** A stable attacking side for a car: alternates by driver id. */
function attackSide(car: RaceCar): number {
  let sum = 0;
  for (let i = 0; i < car.driverId.length; i++) sum += car.driverId.charCodeAt(i);
  return sum % 2 === 0 ? 1 : -1;
}

/**
 * Lateral model for one car: racing line, attacking and defending, mistakes,
 * squeezing and keeping a clear gap beside a car that is alongside.
 */
function updateLateral(
  world: World,
  race: RaceState,
  geo: TrackGeo,
  car: RaceCar,
  ahead: RaceCar | null,
  behind: RaceCar | null,
  simS: number,
  rng: Rng,
  green: boolean,
): void {
  const frac = lapFractionOf(car.distance);
  const driver = getDriver(world, car.driverId);
  const corner = cornerNear(geo, frac, 0.045);
  // Model racing line: move toward the inside of the nearest corner.
  let target = corner ? corner.direction * 2.8 : 0;
  const neutral = !green;
  let misstepped = false;
  const gapAheadSec = ahead ? ((ahead.distance - car.distance) * car.lapMs) / 1000 : 999;
  const gapBehindSec = behind ? ((car.distance - behind.distance) * behind.lapMs) / 1000 : 999;
  const alongside: RaceCar[] = [];
  for (const other of [ahead, behind]) {
    if (!other || other.pitTimer > 0) continue;
    const gapM = Math.abs(other.distance - car.distance) * geo.lengthM;
    if (gapM < CAR_LENGTH_M * 1.8) alongside.push(other);
  }
  if (neutral) {
    target = 0;
  } else {
    if (ahead && ahead.pitTimer <= 0 && gapAheadSec < 0.45 && ahead.distance - car.distance < 0.02) {
      // Attack: choose the side away from the car ahead.
      // Stay on the side already chosen; only pick a new side when not yet committed.
      const side = Math.abs(car.lat - ahead.lat) > 0.6 ? (car.lat >= ahead.lat ? 1 : -1) : ahead.lat > 0.4 ? -1 : ahead.lat < -0.4 ? 1 : attackSide(car);
      let t = ahead.lat + side * (PASS_CLEAR_M + 0.1);
      if (alongside.some((o) => o !== ahead && Math.abs(o.lat - t) < PASS_CLEAR_M)) t = ahead.lat - side * (PASS_CLEAR_M + 0.1);
      target = t;
    } else if (behind && gapBehindSec < 0.45) {
      // Defend: move toward the attacker, but stay inside the white line.
      // Hold the side already taken; do not swing across the track while the attacker is close.
      const dside = Math.abs(car.lat) > 0.3 ? Math.sign(car.lat) : Math.sign(behind.lat || attackSide(behind));
      target = dside * 1.6;
    }
    // Mistake model: more likely for low consistency, in the wet and in a damaged car.
    const wet = race.weather.wetness;
    const mistakeRate = (1 - driver.consistency / 100) * 0.0005 * (1 + wet * 3) * (0.8 + world.difficulty * 0.2) * (1 + car.damage / 200);
    if (rng.chance(simS * mistakeRate)) {
      const dir = rng.chance(0.5) ? 1 : -1;
      if (rng.chance(0.3)) {
        // Lock-up: lose time, no sideways movement. A close follower may run into the back.
        car.lapMs += rng.range(700, 2000);
        if (behind && gapBehindSec < 0.9) {
          const aware = clamp((getDriver(world, behind.driverId).racecraft - 45) / 55, 0.1, 1);
          if (!rng.chance(aware) && Math.abs(behind.lat - car.lat) < CAR_WIDTH_M) {
            behind.lat = car.lat + (rng.chance(0.5) ? 1 : -1) * 0.45;
            behind.distance = Math.min(behind.distance, car.distance - (CAR_LENGTH_M * 0.82) / geo.lengthM);
            behind.contactCooldown = 0;
            car.contactCooldown = 0;
          }
        }
      } else {
        const big = rng.chance(0.04);
        // Wide: the car runs to the outside of the corner, onto the kerb or the run-off.
        const out = corner ? -corner.direction : dir;
        const wide = big ? rng.range(12, 30) : rng.range(5.0, 11.0);
        car.lat = clamp(out * wide, -40, 40);
        car.lapMs += big ? rng.range(1500, 3500) : rng.range(200, 700);
        car.yaw += out * (big ? rng.range(0.3, 0.9) : rng.range(0.05, 0.25));
        // Hold the car at the edge for the rest of this step so the off-track state is observed.
        misstepped = true;
      }
    }
  }
  // Keep clear track space beside a car that is alongside.
  for (const other of alongside) {
    if (other.lat >= 0) {
      if (target > other.lat - PASS_CLEAR_M && target < other.lat) target = other.lat - PASS_CLEAR_M;
    } else if (target < other.lat + PASS_CLEAR_M && target > other.lat) {
      target = other.lat + PASS_CLEAR_M;
    }
  }
  // Occasional squeeze: a low-awareness driver does not leave room to a car alongside.
  if (green) {
    for (const other of alongside) {
      const gapM = Math.abs(other.distance - car.distance) * geo.lengthM;
      const sep = Math.abs(car.lat - other.lat);
      if (gapM < CAR_LENGTH_M * 0.95 && sep < PASS_CLEAR_M + 0.4) {
        const aware = clamp((driver.racecraft - 45) / 55, 0, 1);
        const squeezeRate = (1 - aware) * 0.05 * (0.4 + driver.aggression / 100);
        if (rng.chance(simS * squeezeRate)) {
          car.lat = other.lat + (car.lat >= other.lat ? 1 : -1) * (CAR_WIDTH_M - 0.12);
        }
      }
    }
  }
  // A car that is off the track rejoins more slowly, so the episode lasts a real amount of time.
  const offNow = Math.abs(car.lat) > TRACK_HALF_WIDTH_M + 0.5;
  const rate = offNow ? 1.4 : (1.8 + (driver.racecraft / 100) * 2.4) * (neutral ? 2.5 : 1);
  if (!misstepped) car.lat = moveToward(car.lat, target, rate * simS);
  car.lat = clamp(car.lat, -(BARRIER_M + 1), BARRIER_M + 1);
}

/** Contact when two cars overlap on track: same space, less than a car length apart. */
function detectContacts(world: World, race: RaceState, geo: TrackGeo, rng: Rng): void {
  const order = race.cars.filter((c) => c.status === 'running' && c.pitTimer <= 0).sort((a, b) => b.distance - a.distance || a.grid - b.grid);
  for (let i = 1; i < order.length; i++) {
    const ahead = order[i - 1];
    const behind = order[i];
    if (behind.contactCooldown > 0 || ahead.contactCooldown > 0) continue;
    const gapM = (ahead.distance - behind.distance) * geo.lengthM;
    if (gapM > CAR_LENGTH_M) continue;
    const sep = Math.abs(behind.lat - ahead.lat);
    if (sep >= CAR_WIDTH_M) continue;
    handleContact(world, race, geo, behind, ahead, gapM, sep, rng);
  }
}

function handleContact(world: World, race: RaceState, geo: TrackGeo, behind: RaceCar, ahead: RaceCar, gapM: number, sep: number, rng: Rng): void {
  const frac = lapFractionOf((ahead.distance + behind.distance) / 2);
  const turn = turnNumberAt(geo, frac);
  const where = turn ? `turn ${turn}` : 'the main straight';
  const b = getDriver(world, behind.driverId);
  const a = getDriver(world, ahead.driverId);
  behind.contactCooldown = 5;
  ahead.contactCooldown = 5;
  const rearEnd = gapM < CAR_LENGTH_M * 0.9 && sep < CAR_WIDTH_M * 0.6;
  const kind = rearEnd ? 'rear-end contact' : 'side-to-side contact';
  const paceGap = clamp(Math.abs(behind.lapMs - ahead.lapMs) / 1000, 0, 1.5);
  const impact = clamp((1 - gapM / CAR_LENGTH_M) * 0.7 + (1 - sep / CAR_WIDTH_M) * 0.3 + paceGap * 0.15, 0.2, 1);
  behind.damage = clamp(behind.damage + rng.int(3, 10) + Math.round(impact * 12), 0, 100);
  ahead.damage = clamp(ahead.damage + rng.int(2, 8) + Math.round(impact * 8), 0, 100);
  // The car behind loses time. On a rear-end hit the car ahead also loses a little.
  behind.distance -= rng.range(0.0006, 0.0018) * (0.7 + impact);
  if (rearEnd) ahead.distance -= rng.range(0.0002, 0.0007);
  const dir = behind.lat >= ahead.lat ? 1 : -1;
  behind.lat = clamp(behind.lat + dir * rng.range(0.4, 1.1) * (0.6 + impact), -40, 40);
  ahead.lat = clamp(ahead.lat - dir * rng.range(0.2, 0.6), -40, 40);
  let out = false;
  let spun = false;
  let victim: RaceCar | null = null;
  const retChance = 0.03 + (impact > 0.75 ? 0.05 : 0) + (behind.damage > 82 ? 0.2 : 0);
  if (rng.chance(retChance)) {
    victim = rng.chance(0.65) ? behind : ahead;
    out = true;
    victim.status = 'retired';
    victim.offTrack = false;
    victim.wheelsOutside = 0;
    victim.offSinceT = null;
    victim.offAheadId = null;
  } else if (impact > 0.6 && rng.chance(0.3)) {
    spun = true;
    const c = rng.chance(0.6) ? behind : ahead;
    c.yaw = (rng.chance(0.5) ? 1 : -1) * rng.range(0.9, 2.2);
    c.distance -= rng.range(0.001, 0.003);
  }
  const outcome = out && victim ? `${getDriver(world, victim.driverId).name} stops with damage.` : spun ? 'One car spins but continues.' : 'Both cars continue.';
  addRaceIncident(race, {
    t: race.elapsed,
    lap: Math.min(race.lap, race.totalLaps),
    type: 'collision',
    cars: [behind.driverId, ahead.driverId],
    frac,
    lat: (behind.lat + ahead.lat) / 2,
    description: `${b.name} and ${a.name} make ${kind} at ${where} on lap ${Math.min(race.lap, race.totalLaps)}. ${outcome}`,
    severity: out ? 'high' : impact > 0.55 || spun ? 'medium' : 'low',
    recommended: out || impact > 0.6 ? 'Stewards should review the contact for a possible penalty.' : 'Review the contact. A warning may be enough.',
  });
  race.log.unshift({
    t: race.elapsed,
    lap: race.lap,
    text: `CONTACT: ${b.name} and ${a.name} make ${kind} at ${where}${out ? ' — one car is out' : ''}.`,
    kind: 'incident',
  });
  if (out || impact > 0.6) maybeNeutralise(world, race, rng, `Contact between ${b.name} and ${a.name}`, out);
}

/** Off-track, barrier and wheel state for every car that is on track. */
function updateTrackLimits(world: World, race: RaceState, geo: TrackGeo, rng: Rng): void {
  const order = race.cars.filter((c) => c.status === 'running' && c.pitTimer <= 0).sort((a, b) => b.distance - a.distance || a.grid - b.grid);
  for (let i = 0; i < order.length; i++) {
    const car = order[i];
    const frac = lapFractionOf(car.distance);
    const st = trackLimitState(geo, frac, car.lat);
    const wasOff = car.offTrack;
    car.wheelsOutside = st.wheelsOutside;
    car.offTrack = st.offTrack;
    if (st.zone === 'barrier' && car.contactCooldown <= 0) {
      barrierHit(world, race, geo, car, rng, frac);
      continue;
    }
    if (st.offTrack && (!wasOff || Math.abs(car.lat) > Math.abs(car.offLat))) car.offLat = car.lat;
    if (!wasOff && st.offTrack) {
      const ahead = i > 0 ? order[i - 1] : null;
      const gapSec = ahead ? (ahead.distance - car.distance) * (car.lapMs / 1000) : 999;
      car.offSinceT = race.elapsed;
      car.offAheadId = ahead && ahead.status === 'running' && gapSec <= 3 ? ahead.driverId : null;
    } else if (wasOff && !st.offTrack) {
      finishOffTrackEpisode(world, race, geo, car, frac);
    }
  }
}

function finishOffTrackEpisode(world: World, race: RaceState, geo: TrackGeo, car: RaceCar, frac: number): void {
  car.offSinceT = null;
  const aheadId = car.offAheadId;
  car.offAheadId = null;
  const offLat = car.offLat || car.lat;
  car.offLat = 0;
  if (car.status !== 'running') return;
  car.trackLimitStrikes += 1;
  // Time lost on the run-off or kerb before the car is back on the racing surface.
  car.lapMs += 1400;
  const corner = cornerNear(geo, frac);
  const turn = corner?.number ?? 0;
  const where = turn ? `turn ${turn}` : 'the run-off area';
  const driver = getDriver(world, car.driverId);
  const ahead = aheadId ? race.cars.find((c) => c.driverId === aheadId) ?? null : null;
  const gained = !!ahead && ahead.status === 'running' && car.distance > ahead.distance;
  const limit = trackLimitThreshold(world);
  const repeat = car.trackLimitStrikes >= limit;
  const type: IncidentType = gained || repeat ? 'track-limits' : 'off-track';
  const aheadName = ahead ? getDriver(world, ahead.driverId).name : null;
  const description = gained
    ? `${driver.name} leaves the track at ${where}. All four wheels are outside the white line and the car rejoins ahead of ${aheadName}. An advantage is gained.`
    : repeat
      ? `${driver.name} leaves the track at ${where}. All four wheels are outside the white line. This is the ${ordinal(car.trackLimitStrikes)} time in this race. No place is gained.`
      : `${driver.name} runs wide at ${where}. All four wheels are outside the white line. The car rejoins with no place gained.`;
  const recommended = gained && repeat
    ? 'Repeated track limits with an advantage gained. A time penalty may be justified.'
    : gained
      ? 'Review the move. The driver gained an advantage by leaving the track.'
      : repeat
        ? `Repeated track limits (${car.trackLimitStrikes} in this race). A warning or penalty may be justified.`
        : 'No action. Monitor the driver for repeated offences.';
  addRaceIncident(race, {
    t: race.elapsed,
    lap: Math.min(race.lap, race.totalLaps),
    type,
    cars: [car.driverId],
    frac,
    lat: offLat,
    description,
    severity: gained && repeat ? 'medium' : 'low',
    recommended,
  });
  race.log.unshift({
    t: race.elapsed,
    lap: race.lap,
    text: `TRACK LIMITS: ${driver.name} — all four wheels off at ${where}${gained ? ', advantage gained' : ''}.`,
    kind: 'incident',
  });
}

function barrierHit(world: World, race: RaceState, geo: TrackGeo, car: RaceCar, rng: Rng, frac: number): void {
  car.contactCooldown = 6;
  const driver = getDriver(world, car.driverId);
  const corner = cornerNear(geo, frac);
  const where = corner ? `turn ${corner.number}` : 'the barrier';
  const out = rng.chance(0.55);
  car.damage = clamp(car.damage + rng.int(30, 60), 0, 100);
  car.yaw = (car.lat >= 0 ? 1 : -1) * rng.range(0.5, 1.4);
  car.distance -= rng.range(0.002, 0.006);
  car.lat = Math.sign(car.lat || 1) * (BARRIER_M - 1.2);
  car.offTrack = false;
  car.offSinceT = null;
  car.offAheadId = null;
  if (out) {
    car.status = 'retired';
    car.wheelsOutside = 0;
  }
  addRaceIncident(race, {
    t: race.elapsed,
    lap: Math.min(race.lap, race.totalLaps),
    type: 'barrier',
    cars: [car.driverId],
    frac,
    lat: car.lat,
    description: `${driver.name} hits the barrier at ${where}. ${out ? 'The car is out of the race.' : 'The car returns to the track with heavy damage.'}`,
    severity: 'high',
    recommended: 'Safety car or yellow flag. Check the barrier and the driver.',
  });
  race.log.unshift({
    t: race.elapsed,
    lap: race.lap,
    text: `BARRIER: ${driver.name} hits the barrier at ${where}${out ? ' and is out.' : '.'}`,
    kind: 'incident',
  });
  maybeNeutralise(world, race, rng, `${driver.name} has hit the barrier at ${where}`, true);
}

function wetSpin(world: World, race: RaceState, car: RaceCar, rng: Rng): void {
  const driver = getDriver(world, car.driverId);
  const frac = lapFractionOf(car.distance);
  const dir = rng.chance(0.5) ? 1 : -1;
  car.distance -= rng.range(0.05, 0.11);
  car.tyreWear = clamp(car.tyreWear + 3, 0, 100);
  car.lat = clamp(car.lat + dir * rng.range(1.5, 4.0), -40, 40);
  car.yaw += dir * rng.range(1.2, 2.6);
  addRaceIncident(race, {
    t: race.elapsed,
    lap: Math.min(race.lap, race.totalLaps),
    type: 'weather',
    cars: [car.driverId],
    frac,
    lat: car.lat,
    description: `${driver.name} spins on slick tyres in the wet conditions.`,
    severity: 'low',
    recommended: 'No action unless the car rejoins unsafely.',
  });
  race.log.unshift({ t: race.elapsed, lap: car.lap, text: `${driver.name} spins on slick tyres in the wet conditions.`, kind: 'incident' });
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
  const geo = buildTrack(race.circuit);
  car.pitTimer = loss * 1000;
  car.stops += 1;
  car.tyre = tyreTo;
  car.tyreWear = 0;
  car.tyreAge = 0;
  car.lastPitLap = car.lap;
  // The car is in the pit lane, so it is not on the racing surface.
  car.lat = geo.pit.side * geo.pit.offsetM;
  car.yaw = 0;
  car.offTrack = false;
  car.wheelsOutside = 0;
  car.offSinceT = null;
  car.offAheadId = null;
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

/**
 * Mechanical failures are the only random race incidents. Contact, off-track,
 * track-limits, barrier and spin incidents are created from real car positions
 * in detectContacts() and updateTrackLimits().
 */
function createIncident(world: World, race: RaceState, rng: Rng): void {
  const running = race.cars.filter((c) => c.status === 'running');
  if (!running.length) return;
  const car = rng.pick(running);
  const driver = getDriver(world, car.driverId);
  const team = getTeam(world, car.teamId);
  const reliabilityPenalty = Math.max(0, 90 - team.reliability) * 0.006;
  const retires = rng.chance(0.35 + reliabilityPenalty);
  const frac = lapFractionOf(car.distance);
  const turn = turnNumberAt(buildTrack(race.circuit), frac);
  const where = turn ? `at turn ${turn}` : 'on track';
  car.damage = clamp(car.damage + rng.int(25, 55), 0, 100);
  if (retires) {
    car.status = 'retired';
    car.offTrack = false;
    car.wheelsOutside = 0;
    car.offSinceT = null;
    car.offAheadId = null;
    addRaceIncident(race, {
      t: race.elapsed, lap: Math.min(race.lap, race.totalLaps), type: 'mechanical', cars: [car.driverId], frac, lat: car.lat,
      description: `${driver.name} stops ${where} with a ${rng.pick(['power unit', 'gearbox', 'hydraulic', 'brake'])} failure.`,
      severity: 'high', recommended: 'Retirement confirmed. Neutralise the session.',
    });
    race.log.unshift({ t: race.elapsed, lap: race.lap, text: `RETIREMENT: ${driver.name} (${team.name}) stops with a mechanical failure.`, kind: 'incident' });
    maybeNeutralise(world, race, rng, `${driver.name} stopped on track`, true);
  } else {
    addRaceIncident(race, {
      t: race.elapsed, lap: Math.min(race.lap, race.totalLaps), type: 'mechanical', cars: [car.driverId], frac, lat: car.lat,
      description: `${driver.name} reports a ${rng.pick(['power unit', 'brake', 'gearbox'])} problem and is losing time.`,
      severity: 'low', recommended: 'Monitor. No flag needed.',
    });
    race.log.unshift({ t: race.elapsed, lap: race.lap, text: `${driver.name} slows with a technical problem.`, kind: 'incident' });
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
      car.offTrack = false;
      car.wheelsOutside = 0;
    }
  }
  recordReplayFrame(race, true);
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
  const type = incident.type === 'collision' ? 'collision' : incident.type === 'track-limits' ? 'track-limits' : incident.type === 'off-track' || incident.type === 'barrier' || incident.type === 'weather' ? 'dangerous-driving' : 'technical';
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
      // Time penalties count in the provisional order, as they do in the final classification.
      return (a.finishTime ?? 0) + a.penaltySeconds - ((b.finishTime ?? 0) + b.penaltySeconds);
    }
    return b.distance - a.distance || a.grid - b.grid;
  });
  order.forEach((car, i) => (car.position = i + 1));
}

export interface TimingRow {
  position: number;
  driverId: string;
  code: string;
  number: number;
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
  const leaderTime = leader && leader.status === 'finished' ? (leader.finishTime ?? 0) + leader.penaltySeconds : null;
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
    } else if (leader === car) {
      gap = 'LEADER';
      interval = 'LEADER';
    } else if (leader && car.status === 'finished' && leaderTime != null && car.finishTime != null) {
      // Classified cars show the real time gap to the winner.
      const time = car.finishTime + car.penaltySeconds;
      gap = `+${(time - leaderTime).toFixed(3)}`;
      const prev = i > 0 ? ordered[i - 1] : null;
      if (prev && prev.status === 'finished' && prev.finishTime != null) {
        interval = `+${(time - (prev.finishTime + prev.penaltySeconds)).toFixed(3)}`;
      }
    } else if (leader) {
      const ref = car.lapMs / 1000;
      const gapSec = (leader.distance - car.distance) * ref;
      gap = gapSec > 0.0005 ? `+${gapSec.toFixed(3)}` : '—';
      const prev = i > 0 ? ordered[i - 1] : null;
      if (prev && (prev.status === 'running' || prev.status === 'finished')) {
        const int = (prev.distance - car.distance) * ref;
        interval = int > 0.0005 ? `+${int.toFixed(3)}` : '—';
      }
    }
    rows.push({
      position: car.position,
      driverId: car.driverId,
      code: d.code,
      number: d.number,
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
  recordReplayFrame(race, true);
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
