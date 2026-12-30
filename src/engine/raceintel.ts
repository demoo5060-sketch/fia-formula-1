/** Live Race Intelligence.
 *
 *  Every value here is read from the race simulation. Where the simulation has
 *  no measured value (gear, RPM, throttle, brake, tyre temperature), the number
 *  comes from a simple deterministic model and is labelled as an estimate.
 *  Nothing is invented and nothing is random.
 */
import type {
  Circuit,
  Driver,
  PitStop,
  RaceCar,
  RaceState,
  Tyre,
  WeatherState,
  World,
} from './types';
import { TYRE_LABELS } from './data';
import { clamp, formatLapTime, round2 } from './rng';

/* ------------------------------------------------------------------ */
/* Agents                                                              */
/* ------------------------------------------------------------------ */

export interface IntelAgentDef {
  id: string;
  name: string;
  role: string;
  rank: string;
  job: string;
}

export const INTEL_AGENTS: IntelAgentDef[] = [
  { id: 'race', name: 'Iris Vale', role: 'Race Analyst AI', rank: 'Lead Analyst', job: 'Tracks the order, the gaps, the battles and the fastest lap.' },
  { id: 'track', name: 'Mateo Ríos', role: 'Track Analyst AI', rank: 'Circuit Specialist', job: 'Explains the circuit, the sectors and where overtaking is possible.' },
  { id: 'vehicle', name: 'Priya Nair', role: 'Vehicle Engineer AI', rank: 'Race Engineer', job: 'Reports damage, penalties and the state of each car.' },
  { id: 'tyre', name: 'Jonas Weber', role: 'Tyre Engineer AI', rank: 'Tyre Specialist', job: 'Reads compound, age, wear and remaining tyre life.' },
  { id: 'strategy', name: 'Amara Diallo', role: 'Pit Strategy AI', rank: 'Strategy Lead', job: 'Explains why a stop happens, undercuts and the next stop window.' },
  { id: 'crew', name: 'Finn O’Connell', role: 'Pit Crew Coordinator AI', rank: 'Crew Chief', job: 'Monitors the stop itself, the stationary time and the release.' },
  { id: 'weather', name: 'Lena Hoff', role: 'Weather Analyst AI', rank: 'Meteorologist', job: 'Reads air and track temperature, rain, wind and grip.' },
  { id: 'control', name: 'Ravi Menon', role: 'Race Control AI', rank: 'Race Director Support', job: 'Explains every flag, Safety Car and restart.' },
  { id: 'telemetry', name: 'Chloé Martin', role: 'Telemetry Analyst AI', rank: 'Data Engineer', job: 'Reads speed, gear, RPM, throttle and brake from the model.' },
  { id: 'broadcast', name: 'Sam Okoro', role: 'Broadcast Commentary AI', rank: 'Commentator', job: 'Summarises the race in clear language and links the other agents.' },
];

export function intelAgent(id: string): IntelAgentDef {
  return INTEL_AGENTS.find((a) => a.id === id) ?? INTEL_AGENTS[0];
}

export interface IntelNote {
  id: string;
  agentId: string;
  agent: string;
  role: string;
  headline: string;
  simple: string;
  advanced: string;
  tone: 'info' | 'watch' | 'alert';
  driverIds: string[];
}

/* ------------------------------------------------------------------ */
/* Track                                                               */
/* ------------------------------------------------------------------ */

export interface TrackInfo {
  name: string;
  city: string;
  country: string;
  lengthKm: number;
  corners: number;
  straights: number;
  drsZones: number;
  sectors: { id: 1 | 2 | 3; share: string; note: string }[];
  elevationM: number;
  brakingZones: number;
  overtaking: 'High' | 'Medium' | 'Low';
  surface: string;
  startFinish: string;
  pitEntry: string;
  pitExit: string;
  estimated: string[];
  /** Plain statement of what is measured from the circuit and what is only a generic guide. */
  guide: string;
}

export const TRACK_GUIDE =
  'The race simulation stores the circuit layout, reference lap time, corner count and DRS zones. Surface, pit entry and exit, sector notes, braking zones and corner types are a generic guide, not measured data for this track.';

/** Length, corners and DRS zones come from the circuit. Other track notes are a labelled guide. */
export function trackInfo(circuit: Circuit): TrackInfo {
  const avgSpeed = 212;
  const lengthKm = round2((circuit.baseLap * avgSpeed) / 3600);
  const street = circuit.corners >= 19 && circuit.baseLap > 90;
  const drsWord = circuit.drsZones === 1 ? 'zone' : 'zones';
  return {
    name: circuit.name,
    city: circuit.city,
    country: circuit.country,
    lengthKm,
    corners: circuit.corners,
    straights: circuit.drsZones + (circuit.corners < 14 ? 3 : 2),
    drsZones: circuit.drsZones,
    sectors: [
      { id: 1, share: '0–33%', note: 'Generic guide: the start and first braking zone. Cars are usually close and cold.' },
      { id: 2, share: '33–66%', note: 'Generic guide: the middle of the lap, where traction and tyre care usually decide the time.' },
      { id: 3, share: '66–100%', note: 'Generic guide: the run to the line, where DRS and slipstream usually matter most.' },
    ],
    elevationM: Math.round(6 + circuit.difficulty * 0.55),
    brakingZones: Math.max(2, Math.round(circuit.corners * 0.35)),
    overtaking: circuit.drsZones >= 2 && circuit.difficulty < 82 ? 'High' : circuit.drsZones >= 2 ? 'Medium' : 'Low',
    surface: street ? 'Generic guide: street asphalt, low grip, slippery when wet.' : circuit.difficulty > 78 ? 'Generic guide: abrasive asphalt, usually high tyre wear.' : 'Generic guide: smooth asphalt, usually medium grip.',
    startFinish: 'Generic guide: the main straight, before Turn 1.',
    pitEntry: 'Generic guide: right side after the final corner.',
    pitExit: 'Generic guide: left side onto the main straight.',
    guide: TRACK_GUIDE,
    estimated: [
      'Circuit length is derived from the reference lap time at 212 km/h. It is an estimate, not a measured value.',
      `Straights and braking zones are model estimates. The circuit has ${circuit.drsZones} recorded DRS ${drsWord}.`,
      'Elevation is a model estimate.',
      'Surface, pit entry, pit exit, sector notes and corner types are a generic guide, not data for this circuit.',
    ],
  };
}

export interface CornerInfo {
  number: number;
  name: string;
  sector: 1 | 2 | 3;
  type: string;
  direction: 'left' | 'right';
  gear: number;
  racingLine: string;
  difficulty: string;
  overtaking: string;
  mistake: string;
  /** Says plainly that this is a generic corner guide, not measured track data. */
  guide: string;
}

/** Typical corners, used as a generic guide. The simulation stores no real corner shapes. */
const CORNER_TYPES = [
  { type: 'Heavy braking hairpin', gear: 2, line: 'Brake late, wide entry, tight apex, early throttle.', mistake: 'Locking a front wheel and running wide on exit.' },
  { type: 'Slow corner', gear: 3, line: 'Brake in a straight line, clip the apex, open the wheel.', mistake: 'Braking while turning and losing the rear.' },
  { type: 'Medium-speed corner', gear: 4, line: 'Small lift, one smooth steering input, full throttle at the exit.', mistake: 'Carrying too much speed and missing the apex.' },
  { type: 'Fast sweeper', gear: 6, line: 'Stay wide, keep the minimum speed, use all the exit kerb.', mistake: 'Lifting mid-corner and losing the run to the next straight.' },
  { type: 'Chicane', gear: 4, line: 'Attack the first kerb, compromise the second, prioritise the exit.', mistake: 'Cutting the first kerb and gaining an unfair advantage.' },
];

export function cornerInfo(circuit: Circuit, number: number): CornerInfo {
  const n = clamp(Math.round(number), 1, Math.max(1, circuit.corners));
  const profile = CORNER_TYPES[(n - 1) % CORNER_TYPES.length];
  const sector: 1 | 2 | 3 = n <= circuit.corners / 3 ? 1 : n <= (circuit.corners * 2) / 3 ? 2 : 3;
  const chance = circuit.drsZones > 1 && n % 5 === 1 ? 'Good' : n % 4 === 0 ? 'Poor' : 'Limited';
  return {
    number: n,
    name: `Turn ${n}`,
    sector,
    type: profile.type,
    direction: n % 2 === 0 ? 'right' : 'left',
    gear: profile.gear,
    racingLine: profile.line,
    difficulty: circuit.difficulty > 80 ? 'Very hard on tyres and brakes (model note).' : circuit.difficulty > 65 ? 'Demanding. A small error costs a lot of time (model note).' : 'Manageable when the car is stable (model note).',
    overtaking: `${chance} (generic guide). The circuit has ${circuit.drsZones} recorded DRS zone${circuit.drsZones === 1 ? '' : 's'}.`,
    mistake: profile.mistake,
    guide: 'Generic corner guide, not measured data for this circuit. The simulation stores the corner count and the circuit layout only, not the real corner shape, gear or racing line.',
  };
}

/* ------------------------------------------------------------------ */
/* Telemetry model                                                     */
/* ------------------------------------------------------------------ */

export interface CarTelemetry {
  speedKph: number;
  gear: number;
  rpm: number;
  throttle: number;
  brake: number;
  drs: 'OPEN' | 'AVAILABLE' | 'CLOSED';
  lapFraction: number;
  estimated: true;
  note: string;
}

/**
 * Deterministic model used by the intelligence layer. Speed follows the real
 * lap time and track length. Gear, RPM, throttle and brake follow speed.
 */
export function carTelemetry(circuit: Circuit, car: RaceCar, gapAheadSec: number): CarTelemetry {
  const lengthKm = (circuit.baseLap * 212) / 3600;
  const avgKph = (lengthKm / (car.lapMs / 1000)) * 3600;
  const frac = ((car.distance % 1) + 1) % 1;
  const waves = Math.max(3, Math.round(circuit.corners / 2));
  const phase = Math.sin(frac * Math.PI * 2 * waves);
  const maxKph = avgKph * 1.24;
  const speedKph = Math.round(avgKph * 0.55 + (maxKph - avgKph * 0.55) * (0.5 + 0.5 * phase));
  const gear = clamp(Math.round(speedKph / 42) + 1, 1, 8);
  const rpm = clamp(Math.round(4200 + (speedKph / Math.max(1, maxKph)) * 7600), 4200, 11800);
  // Every channel stays inside its real range: brake and throttle are 0-100 %.
  const brake = phase < -0.55 ? Math.round(clamp((0.55 - phase) * 120, 0, 100)) : 0;
  const throttle = brake > 0 ? 0 : Math.round(clamp((speedKph / Math.max(1, maxKph)) * 108, 0, 100));
  const inDrsZone = frac > 0.52 && frac < 0.52 + circuit.drsZones * 0.06;
  const drs: CarTelemetry['drs'] = !inDrsZone ? 'CLOSED' : gapAheadSec <= 1 ? 'OPEN' : 'AVAILABLE';
  return {
    speedKph,
    gear,
    rpm,
    throttle,
    brake,
    drs,
    lapFraction: clamp(round2(frac), 0, 1),
    estimated: true,
    note: 'Speed follows the real lap time and track length. Gear, RPM, throttle, brake and DRS are model estimates. RPM and fuel are not simulated physics.',
  };
}

/* ------------------------------------------------------------------ */
/* Tyres                                                               */
/* ------------------------------------------------------------------ */

export interface TyreInfo {
  compound: Tyre;
  label: string;
  ageLaps: number;
  wearPct: number;
  tempC: number;
  gripPct: number;
  degradationPerLap: number;
  remainingLaps: number;
  advice: string;
  estimated: string[];
}

const TYRE_WEAR_PER_LAP: Record<Tyre, number> = { soft: 3.4, medium: 2.6, hard: 2.1, inter: 3.0, wet: 3.6 };

export function tyreInfo(car: RaceCar, weather: WeatherState): TyreInfo {
  const base = TYRE_WEAR_PER_LAP[car.tyre];
  const degradation = round2(base * (1 + weather.wetness * 0.25));
  const dryTyre = car.tyre === 'soft' || car.tyre === 'medium' || car.tyre === 'hard';
  const mismatch = (weather.wetness > 0.45 && dryTyre) || (weather.wetness < 0.15 && !dryTyre);
  const grip = Math.round(clamp(100 - car.tyreWear * 0.68 - (mismatch ? 30 : 0), 5, 100));
  const temp = Math.round(weather.trackTemp + 9 - car.tyreWear * 0.07 + (dryTyre ? 4 : -8));
  const remaining = Math.max(0, Math.round((100 - car.tyreWear) / Math.max(0.5, degradation)));
  const advice = mismatch
    ? weather.wetness > 0.45
      ? 'The track is wet and this is a dry tyre. A stop is likely and lap time will be lost.'
      : 'The track is dry and this is a wet-weather tyre. The team should switch to slicks.'
    : car.tyreWear > 85
      ? 'The tyre is at the end of its life. A stop is needed soon.'
      : car.tyreWear > 60
        ? 'Performance is falling. The team is close to the stop window.'
        : 'The tyre is in good condition for this stage of the stint.';
  return {
    compound: car.tyre,
    label: TYRE_LABELS[car.tyre],
    ageLaps: car.tyreAge,
    wearPct: Math.round(clamp(car.tyreWear, 0, 100)),
    tempC: temp,
    gripPct: grip,
    degradationPerLap: degradation,
    remainingLaps: remaining,
    advice,
    estimated: ['Tyre wear and age are simulated values.', 'Temperature, grip and remaining life are model estimates.'],
  };
}

/* ------------------------------------------------------------------ */
/* Pit stops                                                           */
/* ------------------------------------------------------------------ */

export const PIT_CREW_ROLES = [
  'Front jack operator',
  'Rear jack operator',
  'Front-left tyre changer',
  'Front-right tyre changer',
  'Rear-left tyre changer',
  'Rear-right tyre changer',
  'Wing adjustment crew',
  'Release controller',
];

export interface PitStatus {
  inPit: boolean;
  secondsLeft: number;
  phase: 'entering' | 'stationary' | 'releasing' | 'none';
  stationaryMs: number | null;
  totalMs: number | null;
  tyreChange: string | null;
  reason: string;
  planned: string;
  undercut: string;
  nextStop: string;
  last: PitStop | null;
  /** True only while the real recorded crew work time is still running. */
  crewWorking: boolean;
  /** Real stationary work time of the current stop in ms, or 0. */
  crewStopMs: number;
}

/** The stationary phase window in the pit model, in ms. */
const STATIONARY_WINDOW_MS = 9000;

export function pitStatus(world: World, race: RaceState, car: RaceCar): PitStatus {
  const last = [...race.pitStops].reverse().find((p) => p.driverId === car.driverId) ?? null;
  const ahead = race.cars
    .filter((c) => c.status === 'running' && c.distance > car.distance)
    .sort((a, b) => a.distance - b.distance)[0] ?? null;
  const gapAhead = ahead ? ((ahead.distance - car.distance) * car.lapMs) / 1000 : 999;
  const undercut = car.pitTimer > 0
    ? 'The car is in the pit lane. The stop is in progress.'
    : gapAhead < 1.5 && ahead && car.tyreAge + 3 < ahead.tyreAge
      ? 'Undercut possible: this car has fresher tyres and is within 1.5 seconds.'
      : gapAhead < 1.5
        ? 'Overcut possible: stay out, keep the gap and use clean air.'
        : 'No undercut or overcut is active. The gap is too large.';
  const tyre = tyreInfo(car, race.weather);
  const inPit = car.pitTimer > 0;
  const phase: PitStatus['phase'] = inPit ? (car.pitTimer > 15000 ? 'entering' : car.pitTimer > 6000 ? 'stationary' : 'releasing') : 'none';
  const crewStopMs = inPit ? last?.stationaryMs ?? 0 : 0;
  // The crew works for the recorded stop time, then waits for the release.
  const stationaryElapsedMs = inPit ? Math.max(0, STATIONARY_WINDOW_MS - (car.pitTimer - 6000)) : 0;
  const crewWorking = inPit && phase === 'stationary' && crewStopMs > 0 && stationaryElapsedMs < crewStopMs;
  return {
    inPit,
    secondsLeft: inPit ? round2(car.pitTimer / 1000) : 0,
    phase,
    crewWorking,
    crewStopMs,
    stationaryMs: last?.stationaryMs ?? null,
    totalMs: last?.totalMs ?? null,
    tyreChange: last ? `${TYRE_LABELS[last.tyreFrom]} to ${TYRE_LABELS[last.tyreTo]}` : null,
    reason: last?.reason ?? 'This car has not stopped yet.',
    planned: last ? (last.planned ? 'Planned stop.' : 'Unplanned or tactical stop.') : 'First stop is still to come.',
    undercut,
    nextStop: car.tyreWear > 85 ? 'Stop expected within 1–2 laps.' : tyre.remainingLaps <= 5 ? `About ${tyre.remainingLaps} laps of tyre life left.` : 'No stop expected soon on this tyre.',
    last,
  };
}

export function recentPitStops(race: RaceState, limit = 8): PitStop[] {
  return race.pitStops.slice(-limit).reverse();
}

/* ------------------------------------------------------------------ */
/* Weather and flags                                                   */
/* ------------------------------------------------------------------ */

export interface WeatherInfo {
  condition: string;
  wetnessPct: number;
  airTemp: number;
  trackTemp: number;
  humidity: number;
  wind: string;
  grip: string;
  wetSections: string;
  effect: string;
}

export function weatherInfo(race: RaceState): WeatherInfo {
  const w = race.weather;
  const wet = w.wetness;
  return {
    condition: w.condition,
    wetnessPct: clamp(Math.round(wet * 100), 0, 100),
    airTemp: w.airTemp,
    trackTemp: w.trackTemp,
    humidity: clamp(Math.round(w.humidity), 0, 100),
    wind: `${w.windKph.toFixed(1)} km/h from ${w.windDir}`,
    grip: wet > 0.7 ? 'Very low. Standing water and aquaplaning risk.' : wet > 0.3 ? 'Low. The racing line is wet and slippery.' : wet > 0.1 ? 'Reducing. A damp line remains off the racing line.' : 'High. The track is dry and rubbered in.',
    wetSections: wet > 0.6 ? 'Most of the lap is wet. The kerbs and painted lines are very slippery.' : wet > 0.2 ? 'Some corners hold water, mainly the low-grip exits and the pit lane.' : 'No significant wet sections.',
    effect: wet > 0.5
      ? 'Lap times rise, braking points move earlier, and a wet tyre is faster than a slick. Teams watch for a drying line.'
      : wet > 0.1
        ? 'Grip is lower on the damp parts. Slick tyres can work but the driver must avoid the wet patches.'
        : 'Dry conditions. Tyre wear and track temperature decide the strategy.',
  };
}

export interface FlagMeaning {
  flag: string;
  meaning: string;
  appliesTo: string;
  status: string;
}

export function flagMeanings(race: RaceState): FlagMeaning[] {
  return [
    { flag: 'Green', meaning: 'The track is clear and racing is at full speed.', appliesTo: 'All cars', status: race.flag === 'green' ? 'ACTIVE' : 'Not active' },
    { flag: 'Yellow', meaning: 'Danger ahead. Slow down, do not overtake, be ready to stop.', appliesTo: 'The affected sector', status: race.flag === 'yellow' ? 'ACTIVE' : 'Not active' },
    { flag: 'Double yellow', meaning: 'Serious danger. Slow a lot and be ready to stop.', appliesTo: 'The affected sector', status: race.flag === 'double-yellow' ? 'ACTIVE' : 'Not active' },
    { flag: 'Red', meaning: 'Session stopped. Cars return to the pit lane.', appliesTo: 'All cars', status: race.flag === 'red' ? 'ACTIVE' : 'Not active' },
    { flag: 'Blue', meaning: 'A lapped car must let a faster car through. This rule exists, but the current simulation does not show blue flags.', appliesTo: 'Lapped cars', status: 'Not used in this build' },
    { flag: 'Black', meaning: 'A car must return to the pits and stop.', appliesTo: 'One car', status: 'Not used in this build' },
    { flag: 'Black and white', meaning: 'Warning for unsporting behaviour.', appliesTo: 'One car', status: 'Not used in this build' },
    { flag: 'Chequered', meaning: 'The session is complete.', appliesTo: 'All cars', status: race.status === 'finished' ? 'ACTIVE' : 'Not yet' },
  ];
}

export interface ControlInfo {
  active: string;
  meaning: string;
  affected: string[];
  safetyCar: string;
  restart: string;
  incidents: number;
  /** The recorded cause of the active flag, else null. */
  cause: string | null;
  /** The sector under a local yellow or double yellow, else null. */
  sector: number | null;
}

export function controlInfo(world: World, race: RaceState): ControlInfo {
  const sector = race.flag === 'yellow' || race.flag === 'double-yellow' ? race.flagSector ?? null : null;
  const where = sector ? `sector ${sector}` : 'the whole track';
  const meanings: Record<RaceState['flag'], { active: string; meaning: string }> = {
    green: { active: 'Green flag', meaning: 'The track is clear. Racing continues at full speed.' },
    yellow: { active: 'Yellow flag', meaning: `Danger in ${where}. Cars in ${where} slow down and must not overtake (model). Cars outside ${where} race at full speed.` },
    'double-yellow': { active: 'Double yellow flag', meaning: `Serious danger in ${where}. Cars in ${where} slow a lot and must be ready to stop (model).` },
    vsc: { active: 'Virtual Safety Car', meaning: 'All cars must hold the delta time. Overtaking is not allowed.' },
    sc: { active: 'Safety Car', meaning: 'The field follows the Safety Car. Overtaking is not allowed and the gaps are compressed.' },
    red: { active: 'Red flag', meaning: 'The session is stopped. Cars return to the pit lane.' },
  };
  const affected: string[] = [];
  if (race.flag === 'yellow' || race.flag === 'double-yellow' || race.flag === 'red' || race.flag === 'sc' || race.flag === 'vsc') {
    // Prefer the incident that sits at the flag's recorded lap fraction; otherwise use the oldest report.
    const linked = race.flagFrac != null ? race.incidents.find((i) => Math.abs(i.frac - (race.flagFrac as number)) < 0.005 && i.cars.length) : undefined;
    const incident = linked ?? race.incidents[race.incidents.length - 1];
    for (const id of incident?.cars ?? []) {
      const d = world.drivers.find((x) => x.id === id);
      if (d) affected.push(d.name);
    }
  }
  // A green flag affects no single car. Lapped cars are not affected by the flag.
  return {
    active: meanings[race.flag].active,
    meaning: meanings[race.flag].meaning,
    affected,
    safetyCar: race.flag === 'sc' ? `Safety Car is on track. It returns to the pits after lap ${race.safetyCarUntilLap}.` : race.flag === 'vsc' ? 'VSC is active. The field is held to a fixed delta.' : 'No Safety Car or VSC at this moment.',
    restart: race.flag === 'red' ? 'The session restarts with a standing restart after the track is clear.' : race.flag === 'sc' || race.flag === 'vsc' ? 'When the incident is clear, the race resumes with a rolling restart.' : 'A restart is only needed after a red flag or a Safety Car period.',
    incidents: race.incidents.length,
    cause: race.flagCause ?? null,
    sector,
  };
}

/* ------------------------------------------------------------------ */
/* Live feed                                                           */
/* ------------------------------------------------------------------ */

function gapToAhead(race: RaceState, car: RaceCar): number {
  const ahead = race.cars
    .filter((c) => c.status === 'running' && c.distance > car.distance)
    .sort((a, b) => a.distance - b.distance)[0];
  return ahead ? round2(((ahead.distance - car.distance) * car.lapMs) / 1000) : 999;
}

function driverOf(world: World, id: string): Driver | undefined {
  return world.drivers.find((d) => d.id === id);
}

function nameOf(world: World, id: string): string {
  return driverOf(world, id)?.name ?? 'Unknown driver';
}

/** Every note is built from race state. Agents read the same live context. */
export function buildIntelFeed(world: World, race: RaceState): IntelNote[] {
  const notes: IntelNote[] = [];
  const running = race.cars.filter((c) => c.status === 'running').sort((a, b) => b.distance - a.distance);
  const leader = running[0] ?? null;
  const push = (note: Omit<IntelNote, 'id' | 'agent' | 'role'>) => {
    const agent = intelAgent(note.agentId);
    notes.push({ ...note, id: `note-${notes.length}-${note.agentId}`, agent: agent.name, role: agent.role });
  };

  if (leader) {
    const leaderName = nameOf(world, leader.driverId);
    const second = running[1];
    push({
      agentId: 'race',
      headline: `${leaderName} leads on lap ${Math.min(race.lap, race.totalLaps)}`,
      simple: second
        ? `${leaderName} is in front. The gap to the next car is ${(((leader.distance - second.distance) * leader.lapMs) / 1000).toFixed(1)} seconds.`
        : `${leaderName} leads the race.`,
      advanced: `Leader's last lap ${leader.lastLapMs ? formatLapTime(leader.lastLapMs) : 'not set'}. ${race.fastestLap ? `Fastest lap: ${formatLapTime(race.fastestLap.lapMs)}.` : 'No fastest lap yet.'} ${running.length} cars are still running.`,
      tone: 'info',
      driverIds: [leader.driverId],
    });
  }

  // Close battles.
  for (let i = 1; i < running.length; i++) {
    const car = running[i];
    const gap = gapToAhead(race, car);
    if (gap > 1.2) continue;
    push({
      agentId: 'race',
      headline: `Battle for P${i + 1}`,
      simple: `${nameOf(world, car.driverId)} is ${gap.toFixed(2)} seconds behind the car ahead. A pass may be possible.`,
      advanced: `${nameOf(world, car.driverId)} has ${Math.round(car.tyreWear)}% tyre wear with ${car.tyreAge} laps on this set. The gap is inside one second, so DRS can open if the car is in a zone.`,
      tone: 'watch',
      driverIds: [car.driverId],
    });
    break;
  }

  // Tyres.
  const worst = [...running].sort((a, b) => b.tyreWear - a.tyreWear)[0];
  if (worst && worst.tyreWear > 55) {
    const info = tyreInfo(worst, race.weather);
    push({
      agentId: 'tyre',
      headline: `${nameOf(world, worst.driverId)} is losing tyre performance`,
      simple: `${nameOf(world, worst.driverId)} has ${info.wearPct}% tyre wear. The grip is falling and lap times will rise.`,
      advanced: `${info.label} tyre, ${info.ageLaps} laps old. Estimated grip ${info.gripPct}%. Degradation about ${info.degradationPerLap}% per lap, so ${info.remainingLaps} laps remain.`,
      tone: worst.tyreWear > 82 ? 'alert' : 'watch',
      driverIds: [worst.driverId],
    });
  }

  // Pit activity.
  const inPit = running.filter((c) => c.pitTimer > 0);
  for (const car of inPit) {
    push({
      agentId: 'strategy',
      headline: `${nameOf(world, car.driverId)} is in the pit lane`,
      simple: `${nameOf(world, car.driverId)} entered the pit lane for a tyre change. The team will lose about ${(car.pitTimer / 1000).toFixed(0)} more seconds.`,
      advanced: pitStatus(world, race, car).undercut,
      tone: 'watch',
      driverIds: [car.driverId],
    });
  }
  const lastStop = race.pitStops[race.pitStops.length - 1];
  if (lastStop) {
    push({
      agentId: 'crew',
      headline: `Pit crew completed a stop for ${nameOf(world, lastStop.driverId)}`,
      simple: `The crew changed the tyres in ${(lastStop.stationaryMs / 1000).toFixed(1)} seconds. The car lost ${(lastStop.totalMs / 1000).toFixed(1)} seconds in the pit lane.`,
      advanced: `${TYRE_LABELS[lastStop.tyreFrom]} to ${TYRE_LABELS[lastStop.tyreTo]} on lap ${lastStop.lap}. ${lastStop.reason} ${lastStop.planned ? 'Planned stop.' : 'Unplanned or tactical stop.'}`,
      tone: 'info',
      driverIds: [lastStop.driverId],
    });
  }

  // Weather.
  const weather = weatherInfo(race);
  push({
    agentId: 'weather',
    headline: `${weather.condition} · track ${weather.trackTemp}°C`,
    simple: `${weather.wetnessPct}% of the track is wet. ${weather.grip}`,
    advanced: `${weather.effect} Air ${weather.airTemp}°C, humidity ${weather.humidity}%, wind ${weather.wind}.`,
    tone: race.weather.wetness > 0.5 ? 'watch' : 'info',
    driverIds: [],
  });

  // Race control.
  const control = controlInfo(world, race);
  push({
    agentId: 'control',
    headline: control.active,
    simple: control.meaning,
    advanced: `${control.safetyCar} ${control.restart} ${control.incidents} incident(s) have been recorded in this session.`,
    tone: race.flag === 'green' ? 'info' : 'alert',
    driverIds: [],
  });

  // Track.
  const track = trackInfo(race.circuit);
  push({
    agentId: 'track',
    headline: `${track.name} · ${track.lengthKm} km`,
    simple: `${track.corners} corners and ${track.drsZones} DRS zone${track.drsZones === 1 ? '' : 's'}. Overtaking rating (model estimate): ${track.overtaking.toLowerCase()}.`,
    advanced: `${track.guide} ${track.sectors[2].note} Braking zones (model estimate): ${track.brakingZones}. ${track.surface}`,
    tone: 'info',
    driverIds: [],
  });

  // Vehicle condition.
  const damaged = running.filter((c) => c.damage > 20).sort((a, b) => b.damage - a.damage)[0];
  if (damaged) {
    push({
      agentId: 'vehicle',
      headline: `${nameOf(world, damaged.driverId)} carries damage`,
      simple: `${nameOf(world, damaged.driverId)} has ${Math.round(damaged.damage)}% damage. The car will be slower and harder to drive.`,
      advanced: `Damage reduces aerodynamic balance and can cost lap time. The driver has ${damaged.penaltySeconds > 0 ? `${damaged.penaltySeconds} seconds of penalties` : 'no time penalties'}.`,
      tone: 'alert',
      driverIds: [damaged.driverId],
    });
  }

  // Telemetry.
  if (leader) {
    const telemetry = carTelemetry(race.circuit, leader, gapToAhead(race, leader));
    push({
      agentId: 'telemetry',
      headline: `Telemetry: ${nameOf(world, leader.driverId)} at ${telemetry.speedKph} km/h`,
      simple: `The leader is in gear ${telemetry.gear} at ${telemetry.speedKph} km/h. DRS is ${telemetry.drs.toLowerCase()}.`,
      advanced: `Model values: ${telemetry.rpm} RPM, ${telemetry.throttle}% throttle, ${telemetry.brake}% brake. ${telemetry.note}`,
      tone: 'info',
      driverIds: [leader.driverId],
    });
  }

  // Broadcast summary uses the facts above.
  const battle = notes.find((n) => n.agentId === 'race' && n.tone === 'watch');
  const alert = notes.find((n) => n.tone === 'alert');
  push({
    agentId: 'broadcast',
    headline: 'Race summary',
    simple: `${leader ? `${nameOf(world, leader.driverId)} leads` : 'The race is neutralised'}. ${battle ? battle.simple : 'The field is spread out.'} ${alert ? alert.simple : ''}`,
    advanced: `${notes.length} live notes from ${new Set(notes.map((n) => n.agentId)).size} agents. Flag state: ${control.active}. Weather: ${weather.condition}.`,
    tone: 'info',
    driverIds: leader ? [leader.driverId] : [],
  });

  return notes;
}

/* ------------------------------------------------------------------ */
/* Learning mode                                                       */
/* ------------------------------------------------------------------ */

export interface Explanation {
  title: string;
  simple: string;
  advanced: string;
  estimated?: string[];
}

export function explain(kind: 'car' | 'corner' | 'tyre' | 'pit' | 'incident' | 'flag' | 'telemetry', id: string, world: World, race: RaceState): Explanation {
  if (kind === 'corner') {
    const info = cornerInfo(race.circuit, Number(id) || 1);
    return {
      title: `${info.name} · ${race.circuit.name}`,
      simple: `Generic corner guide, not measured data for ${race.circuit.name}. ${info.name} sits in sector ${info.sector}. A corner of this type is usually a ${info.type.toLowerCase()}, taken in about gear ${info.gear}.`,
      advanced: `Generic corner guide: ${info.racingLine} Overtaking outlook (generic guide): ${info.overtaking} Common mistake: ${info.mistake}`,
      estimated: [info.guide],
    };
  }
  if (kind === 'flag') {
    const item = flagMeanings(race).find((f) => f.flag.toLowerCase() === id.toLowerCase()) ?? flagMeanings(race)[0];
    return {
      title: `${item.flag} flag`,
      simple: item.meaning,
      advanced: `Applies to: ${item.appliesTo}. Status: ${item.status}.`,
    };
  }
  if (kind === 'incident') {
    const incident = race.incidents.find((i) => i.id === id) ?? race.incidents[race.incidents.length - 1];
    if (!incident) return { title: 'No incident', simple: 'No incident has been recorded in this session.', advanced: 'The incident feed is empty.' };
    return {
      title: `Lap ${incident.lap} · ${incident.type.replace('-', ' ')}`,
      simple: incident.description,
      advanced: `Severity: ${incident.severity}. Steward guidance: ${incident.recommended}. ${incident.handled ? 'The incident has been handled.' : 'The incident is open.'}`,
    };
  }
  const car = race.cars.find((c) => c.driverId === id) ?? race.cars.find((c) => c.position === 1) ?? race.cars[0];
  if (!car) return { title: 'No car', simple: 'No car is on track.', advanced: 'The session has no cars.' };
  const driver = world.drivers.find((d) => d.id === car.driverId);
  const team = world.teams.find((t) => t.id === car.teamId);
  const tyre = tyreInfo(car, race.weather);
  const telemetry = carTelemetry(race.circuit, car, gapToAhead(race, car));
  const pit = pitStatus(world, race, car);
  if (kind === 'tyre') {
    return {
      title: `${driver?.name ?? 'Car'} · ${tyre.label} tyre`,
      simple: `The ${tyre.label.toLowerCase()} tyre is ${tyre.ageLaps} laps old and ${tyre.wearPct}% worn. ${tyre.advice}`,
      advanced: `Estimated grip ${tyre.gripPct}%, temperature ${tyre.tempC}°C, degradation ${tyre.degradationPerLap}% per lap, about ${tyre.remainingLaps} laps left. ${tyre.estimated.join(' ')}`,
      estimated: tyre.estimated,
    };
  }
  if (kind === 'pit') {
    return {
      title: `${driver?.name ?? 'Car'} · pit strategy`,
      simple: pit.reason,
      advanced: `${pit.planned} Last stop: ${pit.tyreChange ?? 'none'} · stationary ${pit.stationaryMs ? (pit.stationaryMs / 1000).toFixed(1) : '—'} s · pit lane ${pit.totalMs ? (pit.totalMs / 1000).toFixed(1) : '—'} s. ${pit.undercut} ${pit.nextStop}`,
    };
  }
  if (kind === 'telemetry') {
    return {
      title: `${driver?.name ?? 'Car'} · live telemetry`,
      simple: `Speed ${telemetry.speedKph} km/h, gear ${telemetry.gear}, throttle ${telemetry.throttle}%, brake ${telemetry.brake}%, DRS ${telemetry.drs.toLowerCase()}.`,
      advanced: `${telemetry.rpm} RPM under the model. ${telemetry.note}`,
      estimated: [telemetry.note],
    };
  }
  return {
    title: `${driver?.name ?? 'Car'} · ${team?.name ?? 'Unknown team'}`,
    simple: `${driver?.name ?? 'The driver'} is in position ${car.position}, on ${tyre.label.toLowerCase()} tyres with ${tyre.wearPct}% wear. ${car.status === 'running' ? 'The car is running.' : `The car is ${car.status}.`}`,
    advanced: `Lap ${Math.min(car.lap, race.totalLaps)}/${race.totalLaps}. Last lap ${car.lastLapMs ? formatLapTime(car.lastLapMs) : '—'}, best ${car.bestLapMs ? formatLapTime(car.bestLapMs) : '—'}. Gap ahead ${gapToAhead(race, car) === 999 ? 'none' : `${gapToAhead(race, car).toFixed(1)} s`}. Estimated ${telemetry.speedKph} km/h in gear ${telemetry.gear}. ${pit.reason}`,
    estimated: ['Gear, RPM, throttle and brake are model estimates.'],
  };
}

export function sectorInfo(circuit: Circuit, sector: 1 | 2 | 3): string {
  const info = trackInfo(circuit);
  const found = info.sectors.find((s) => s.id === sector);
  return found ? `Sector ${sector} (${found.share}) generic guide, not measured sector data for this circuit: ${found.note}` : 'Sector data is not available.';
}
