import type {
  Driver,
  RaceCar,
  RaceState,
  StewardCallType,
  StewardDecision,
  StewardIncident,
  StewardOffence,
  StewardPenalty,
  StewardState,
  StewardVerdict,
  Team,
  World,
} from './types';
import { addNews, getDriver, getTeam, openCase, recalculatePoints, rngOf, saveRng } from './world';
import { Rng, clamp, uid } from './rng';
import { buildTrack, turnNumberAt } from './track';

/* ------------------------------------------------------------------ */
/* Rulebook                                                            */
/* ------------------------------------------------------------------ */

export interface StewardRule {
  id: StewardOffence;
  name: string;
  usual: StewardPenalty;
  reasonable: StewardPenalty[];
  /** Harsher calls that are fair only when the incident is severe. */
  harsh: StewardPenalty[];
  letGoOk: boolean;
  rule: string;
  hint: string;
}

export const PENALTY_LABELS: Record<StewardPenalty, string> = {
  nfa: 'No further action',
  warning: 'Warning or reprimand',
  '5s': '5 second penalty',
  '10s': '10 second penalty',
  'drive-through': 'Drive-through',
  'stop-go': 'Stop-and-go',
  'grid-drop': 'Grid drop next race',
  points: 'Points deduction',
  dsq: 'Disqualification',
};

export const PENALTY_SHORT: Record<StewardPenalty, string> = {
  nfa: 'No action',
  warning: 'Warning',
  '5s': '+5s',
  '10s': '+10s',
  'drive-through': 'Drive-through',
  'stop-go': 'Stop-and-go',
  'grid-drop': 'Grid drop',
  points: 'Points deducted',
  dsq: 'DSQ',
};

/** Penalties offered first in the panel: fast, common calls. */
export const QUICK_PENALTIES: StewardPenalty[] = ['nfa', 'warning', '5s', '10s'];
export const HEAVY_PENALTIES: StewardPenalty[] = ['drive-through', 'stop-go', 'grid-drop', 'points', 'dsq'];

export const RULEBOOK: StewardRule[] = [
  {
    id: 'contact',
    name: 'Contact between cars',
    usual: '5s',
    reasonable: ['5s', '10s', 'drive-through'],
    harsh: ['points', 'dsq'],
    letGoOk: false,
    rule: 'A driver who causes contact is penalised. If the other car retires, the penalty is heavier.',
    hint: 'Racing incident with no fault: let it go. Clear fault: 5s. Car forced out: 10s or more. A severe crash: points deduction or disqualification.',
  },
  {
    id: 'track-limits',
    name: 'Track limits',
    usual: 'warning',
    reasonable: ['nfa', 'warning', '5s'],
    harsh: [],
    letGoOk: true,
    rule: 'A driver must keep one wheel inside the white line. Repeated abuse gains a time penalty.',
    hint: 'First or small offence: let it go or give a warning. Gain of time: 5s.',
  },
  {
    id: 'unsafe-release',
    name: 'Unsafe release from the pits',
    usual: '10s',
    reasonable: ['5s', '10s', 'stop-go', 'drive-through'],
    harsh: ['points'],
    letGoOk: false,
    rule: 'A car released into the path of another car is unsafe. The team is responsible.',
    hint: 'No contact: 5s. Contact or forced avoidance: 10s. A serious release: a points deduction is also fair.',
  },
  {
    id: 'blocking',
    name: 'Blocking on track',
    usual: '5s',
    reasonable: ['warning', '5s', '10s'],
    harsh: [],
    letGoOk: false,
    rule: 'A driver must not move in reaction to another car and must leave a car width.',
    hint: 'Warning for a first light case. 5s for a clear block.',
  },
  {
    id: 'jump-start',
    name: 'Jump start',
    usual: '5s',
    reasonable: ['5s', 'drive-through', 'stop-go'],
    harsh: [],
    letGoOk: false,
    rule: 'A car that moves before the start signal receives a penalty.',
    hint: 'Usual call is a 5 second penalty.',
  },
  {
    id: 'yellow-flag',
    name: 'Ignoring yellow flags',
    usual: '10s',
    reasonable: ['10s', 'drive-through', 'stop-go'],
    harsh: ['points', 'dsq'],
    letGoOk: false,
    rule: 'Under yellow flags a driver must slow down and must not overtake. Abuse is heavily penalised.',
    hint: 'Usual call is a 10 second penalty. A serious breach: points deduction or disqualification.',
  },
  {
    id: 'blue-flag',
    name: 'Ignoring blue flags',
    usual: '5s',
    reasonable: ['warning', '5s', '10s'],
    harsh: [],
    letGoOk: false,
    rule: 'A lapped car must let a faster car through when blue flags are shown.',
    hint: 'Warning for a first case. 5s when the car holds up another car.',
  },
];

export function ruleFor(offence: StewardOffence): StewardRule {
  return RULEBOOK.find((r) => r.id === offence) ?? RULEBOOK[0];
}

export function emptyStewardState(): StewardState {
  return { pending: null, nextLap: 3, decisions: [], correct: 0, wrong: 0, streak: 0, pressure: 0, complaints: 0 };
}

/* ------------------------------------------------------------------ */
/* Incident generation                                                 */
/* ------------------------------------------------------------------ */

const OFFENCE_TYPE: Record<StewardOffence, 'collision' | 'track-limits' | 'procedural' | 'dangerous-driving'> = {
  contact: 'collision',
  'track-limits': 'track-limits',
  'unsafe-release': 'procedural',
  blocking: 'dangerous-driving',
  'jump-start': 'procedural',
  'yellow-flag': 'dangerous-driving',
  'blue-flag': 'dangerous-driving',
};

/** Create the next steward incident and pause the race on it. */
export function createStewardIncident(world: World, race: RaceState, rng: Rng, forceOffence?: StewardOffence): StewardIncident | null {
  const running = race.cars.filter((c) => c.status === 'running');
  if (!running.length) return null;
  const st = world.steward;

  const weights: [StewardOffence, number][] = [];
  const twoCars = running.length >= 2;
  weights.push(['contact', twoCars ? 4 : 0]);
  weights.push(['track-limits', 3]);
  weights.push(['unsafe-release', running.some((c) => c.stops > 0 || c.pitTimer > 0) ? 2 : 0]);
  weights.push(['blocking', twoCars ? 2 : 0]);
  weights.push(['jump-start', race.lap <= 2 ? 3 : 0]);
  const neutral = race.flag === 'yellow' || race.flag === 'double-yellow' || race.flag === 'sc' || race.flag === 'vsc';
  weights.push(['yellow-flag', neutral ? 6 : 0]);
  weights.push(['blue-flag', 2]);

  let offence: StewardOffence;
  if (forceOffence) {
    offence = forceOffence;
  } else {
    const total = weights.reduce((s, [, w]) => s + w, 0);
    if (total <= 0) return null;
    let roll = rng.next() * total;
    offence = weights[0][0];
    for (const [id, w] of weights) {
      roll -= w;
      if (roll <= 0) {
        offence = id;
        break;
      }
    }
  }

  const pickCar = (exclude?: string): RaceCar => {
    const pool = running.filter((c) => c.driverId !== exclude);
    return rng.pick(pool.length ? pool : running);
  };

  // Real location: the corner nearest the cars, and the closest pair on track.
  const geo = buildTrack(race.circuit);
  const fracOf = (d: number): number => {
    const f = d % 1;
    return f < 0 ? f + 1 : f;
  };
  const ordered = [...running].sort((a, b) => b.distance - a.distance || a.grid - b.grid);
  let pair: { behind: RaceCar; ahead: RaceCar; frac: number; gapSec: number } | null = null;
  for (let i = 1; i < ordered.length; i++) {
    const ahead = ordered[i - 1];
    const behind = ordered[i];
    const gapLaps = ahead.distance - behind.distance;
    if (gapLaps < 0 || gapLaps > 0.05) continue;
    const gapSec = gapLaps * (behind.lapMs / 1000);
    if (!pair || gapSec < pair.gapSec) pair = { behind, ahead, frac: fracOf((ahead.distance + behind.distance) / 2), gapSec };
  }
  const closePair = pair && pair.gapSec < 5 ? pair : null;
  let frac = closePair ? closePair.frac : fracOf(pickCar().distance);
  let turn = turnNumberAt(geo, frac) || rng.int(1, Math.max(1, race.circuit.corners));
  let culprit = pickCar();
  let other: RaceCar | null = null;
  let description = '';
  let severity: StewardIncident['severity'] = 'medium';

  if (offence === 'contact' || offence === 'blocking') {
    if (!twoCars) return null;
    // Use the two cars that are really closest on track, not two random cars.
    if (closePair) {
      culprit = closePair.behind;
      other = closePair.ahead;
    } else {
      culprit = pickCar();
      other = pickCar(culprit.driverId);
    }
    frac = closePair ? closePair.frac : fracOf(culprit.distance);
    turn = turnNumberAt(geo, frac) || turn;
    const a = getDriver(world, culprit.driverId);
    const b = getDriver(world, other.driverId);
    if (offence === 'contact') {
      severity = rng.chance(0.35) ? 'high' : 'medium';
      description = `${a.name} makes contact with ${b.name} at turn ${turn}. ${severity === 'high' ? 'The other car takes damage.' : 'Both cars stay on track.'}`;
      other.damage = clamp(other.damage + (severity === 'high' ? rng.int(10, 25) : 3), 0, 100);
      culprit.distance -= 0.004;
    } else {
      description = `${a.name} moves across on ${b.name} at turn ${turn} and blocks the pass.`;
    }
  } else if (offence === 'unsafe-release') {
    const pitCars = running.filter((c) => c.stops > 0 || c.pitTimer > 0);
    culprit = pitCars.length ? rng.pick(pitCars) : pickCar();
    other = pickCar(culprit.driverId);
    const a = getDriver(world, culprit.driverId);
    const b = getDriver(world, other.driverId);
    severity = rng.chance(0.4) ? 'high' : 'medium';
    description = `${a.name} is released from the pits into the path of ${b.name}. ${severity === 'high' ? 'The cars make light contact.' : 'The other car takes avoiding action.'}`;
  } else if (offence === 'track-limits') {
    const a = getDriver(world, culprit.driverId);
    severity = 'low';
    description = `${a.name} runs wide at turn ${turn}. All four wheels are beyond the white line and time is gained.`;
  } else if (offence === 'jump-start') {
    const a = getDriver(world, culprit.driverId);
    severity = 'low';
    description = `${a.name} moves before the start signal. The car leaves its grid box early.`;
  } else if (offence === 'yellow-flag') {
    const a = getDriver(world, culprit.driverId);
    severity = 'high';
    description = `${a.name} does not slow down under yellow flags at turn ${turn}.`;
  } else {
    const a = getDriver(world, culprit.driverId);
    other = pickCar(culprit.driverId);
    const b = other ? getDriver(world, other.driverId) : null;
    severity = 'medium';
    description = b
      ? `${a.name} holds up ${b.name} at turn ${turn} and ignores the blue flags.`
      : `${a.name} ignores the blue flags at turn ${turn}.`;
  }

  if (offence !== 'contact' && offence !== 'blocking') {
    frac = fracOf(culprit.distance);
    turn = turnNumberAt(geo, frac) || turn;
  }
  const incident: StewardIncident = {
    id: uid('stwd'),
    year: world.year,
    round: race.round,
    lap: Math.min(race.lap, race.totalLaps),
    t: race.elapsed,
    offence,
    culpritId: culprit.driverId,
    otherId: other ? other.driverId : null,
    turn: offence === 'jump-start' || offence === 'unsafe-release' ? null : turn,
    frac,
    lat: culprit.lat ?? 0,
    description,
    severity,
  };

  st.pending = incident;
  race.log.unshift({
    t: race.elapsed,
    lap: race.lap,
    text: `STEWARDS: ${ruleFor(offence).name} involving ${getDriver(world, culprit.driverId).name}. The race is paused for the call.`,
    kind: 'incident',
  });
  return incident;
}

/** Called from the race loop. Creates at most one pending incident at a time. */
export function maybeSpawnStewardIncident(world: World, race: RaceState, rng: Rng): void {
  const st = world.steward;
  if (!st || st.pending) return;
  if (race.finalized || race.status !== 'running') return;
  if (race.lap < st.nextLap) return;
  if (!rng.chance(0.035)) return;
  const incident = createStewardIncident(world, race, rng);
  if (incident) st.nextLap = race.lap + rng.int(2, 4);
}

/* ------------------------------------------------------------------ */
/* Applying a penalty                                                  */
/* ------------------------------------------------------------------ */

export interface PenaltyEffect {
  result: string;
  reversible: boolean;
  undo: () => void;
}

function applyPenalty(world: World, race: RaceState, car: RaceCar, penalty: StewardPenalty): PenaltyEffect {
  const d = getDriver(world, car.driverId);
  const tag = PENALTY_SHORT[penalty];
  const log = (text: string): void => {
    race.log.unshift({ t: race.elapsed, lap: race.lap, text, kind: 'penalty' });
  };
  if (penalty === 'nfa') {
    return { result: 'No further action. Racing continues.', reversible: false, undo: () => undefined };
  }
  car.penaltyNotes = car.penaltyNotes ?? [];
  car.penaltyNotes.push(tag);
  race.penaltiesIssued.push(`${d.name}: ${PENALTY_LABELS[penalty]}`);

  if (penalty === 'warning') {
    d.penaltyPoints += 1;
    log(`REPRIMAND: ${d.name} receives an official warning.`);
    return {
      result: `${d.name} receives a warning.`,
      reversible: false,
      undo: () => undefined,
    };
  }
  if (penalty === '5s' || penalty === '10s' || penalty === 'drive-through' || penalty === 'stop-go') {
    const secs = penalty === '5s' ? 5 : penalty === '10s' ? 10 : penalty === 'drive-through' ? 15 : 20;
    car.penaltySeconds += secs;
    d.penaltyPoints += secs >= 10 ? 2 : 1;
    log(`PENALTY: ${d.name} receives a ${PENALTY_LABELS[penalty]} (${secs}s added to race time).`);
    return {
      result: `${d.name}: ${PENALTY_LABELS[penalty]} applied (+${secs}s).`,
      reversible: true,
      undo: () => {
        car.penaltySeconds = Math.max(0, car.penaltySeconds - secs);
        d.penaltyPoints = Math.max(0, d.penaltyPoints - (secs >= 10 ? 2 : 1));
        car.penaltyNotes = (car.penaltyNotes ?? []).filter((n) => n !== tag);
        log(`APPEAL UPHELD: ${PENALTY_LABELS[penalty]} for ${d.name} is removed.`);
      },
    };
  }
  if (penalty === 'grid-drop') {
    const drop = 3;
    world.gridPenalties[car.driverId] = (world.gridPenalties[car.driverId] ?? 0) + drop;
    d.penaltyPoints += 1;
    log(`GRID PENALTY: ${d.name} must drop ${drop} places at the next race.`);
    return {
      result: `${d.name}: ${drop}-place grid drop for the next race.`,
      reversible: true,
      undo: () => {
        world.gridPenalties[car.driverId] = Math.max(0, (world.gridPenalties[car.driverId] ?? 0) - drop);
        d.penaltyPoints = Math.max(0, d.penaltyPoints - 1);
        car.penaltyNotes = (car.penaltyNotes ?? []).filter((n) => n !== tag);
      },
    };
  }
  if (penalty === 'points') {
    const lost = 2;
    world.pointDeductions = world.pointDeductions ?? {};
    const before = world.pointDeductions[car.driverId] ?? 0;
    world.pointDeductions[car.driverId] = before + lost;
    recalculatePoints(world);
    log(`POINTS DEDUCTION: ${d.name} loses ${lost} championship points.`);
    return {
      result: `${d.name}: ${lost} championship points deducted from the standings.`,
      reversible: true,
      undo: () => {
        world.pointDeductions[car.driverId] = before;
        recalculatePoints(world);
        car.penaltyNotes = (car.penaltyNotes ?? []).filter((n) => n !== tag);
      },
    };
  }
  // Disqualification.
  const before = car.status;
  car.status = 'dsq';
  car.finishTime = null;
  log(`DISQUALIFIED: ${d.name} is excluded from the session.`);
  return {
    result: `${d.name} is disqualified.`,
    reversible: true,
    undo: () => {
      if (before === 'running' || before === 'finished') {
        car.status = 'running';
        car.finishTime = null;
      }
      car.penaltyNotes = (car.penaltyNotes ?? []).filter((n) => n !== tag);
    },
  };
}

/* ------------------------------------------------------------------ */
/* The player's call                                                   */
/* ------------------------------------------------------------------ */

export interface StewardCallResult {
  ok: boolean;
  message: string;
  decision: StewardDecision | null;
  tone: 'good' | 'bad' | 'info';
}

const CASE_FOR_OFFENCE: Record<StewardOffence, 'collision' | 'track-limits' | 'procedural' | 'dangerous-driving'> = OFFENCE_TYPE;

/**
 * Make the player's call on the pending incident.
 * `let-go` and `investigate` need no penalty. `penalty` needs one of StewardPenalty.
 */
export function decideStewardCall(world: World, call: StewardCallType, penalty?: StewardPenalty | null): StewardCallResult {
  const st = world.steward;
  const race = world.lastRace;
  const inc = st?.pending;
  if (!st || !race || !inc) return { ok: false, message: 'No incident is waiting for a call.', decision: null, tone: 'bad' };
  if (call === 'penalty' && !penalty) return { ok: false, message: 'Choose a penalty first.', decision: null, tone: 'bad' };

  const rule = ruleFor(inc.offence);
  const culprit = getDriver(world, inc.culpritId);
  const car = race.cars.find((c) => c.driverId === inc.culpritId) ?? null;
  const rng = rngOf(world);

  let verdict: StewardVerdict;
  let expected: StewardPenalty | null = null;
  let result = '';
  let reversible = false;
  let undo: () => void = () => undefined;

  if (call === 'investigate') {
    verdict = 'deferred';
    const c = openCase(world, {
      type: CASE_FOR_OFFENCE[inc.offence],
      driverIds: inc.otherId ? [inc.culpritId, inc.otherId] : [inc.culpritId],
      description: `${inc.description} (Lap ${inc.lap}, ${race.circuit.name})`,
      createdBy: 'race',
      round: race.round,
      circuit: race.circuit.name,
    });
    result = `Under investigation after the race: ${c.title}`;
  } else if (call === 'let-go') {
    verdict = rule.letGoOk ? 'correct' : 'wrong';
    expected = rule.letGoOk ? null : rule.usual;
    result = rule.letGoOk ? 'Racing incident. No further action.' : 'The stewards saw nothing wrong.';
  } else {
    const p = penalty as StewardPenalty;
    // A harsh call is fair only when the incident is severe.
    verdict = rule.reasonable.includes(p) || (inc.severity === 'high' && rule.harsh.includes(p)) ? 'correct' : 'wrong';
    expected = rule.usual;
    if (car) {
      const effect = applyPenalty(world, race, car, p);
      result = effect.result;
      reversible = effect.reversible;
      undo = effect.undo;
    } else {
      result = `${culprit.name}: ${PENALTY_LABELS[p]}.`;
    }
  }

  // Consistency: did the same offence get a different penalty this season?
  let inconsistent = false;
  if (call === 'penalty' && penalty) {
    const earlier = st.decisions.filter((d) => d.year === world.year && d.offence === inc.offence && d.call === 'penalty' && d.penalty);
    const other = earlier.find((d) => d.penalty !== penalty);
    if (other) inconsistent = true;
  }

  // Repeat offender: how often has this driver been penalised this season?
  let repeat = 0;
  if (call === 'penalty' && penalty && penalty !== 'nfa') {
    repeat = st.decisions.filter((d) => d.year === world.year && d.culpritId === inc.culpritId && d.penalty && d.penalty !== 'nfa' && d.penalty !== 'warning').length + 1;
  }

  // Fairness scoring, reputation, complaints and pressure.
  let reputationDelta = 0;
  let appeal: StewardDecision['appeal'] = 'none';
  let note = '';

  if (verdict === 'correct') {
    st.correct += 1;
    st.streak = 0;
    st.pressure = clamp(st.pressure - 8, 0, 100);
    reputationDelta = 0.35;
    note = 'Correct call. The rulebook supports it.';
  } else if (verdict === 'wrong') {
    st.wrong += 1;
    st.streak += 1;
    st.complaints += 1;
    st.pressure = clamp(st.pressure + 22, 0, 100);
    reputationDelta = -1.6;
    note = `Wrong call. Usual call for ${rule.name.toLowerCase()}: ${PENALTY_LABELS[rule.usual]}.`;
    const team = getTeam(world, culprit.teamId);
    addNews(
      world,
      `${team.name} complains about the stewards`,
      `${team.name} says the call on ${culprit.name} (${rule.name.toLowerCase()}, lap ${inc.lap}) was wrong. The team asks for a review.`,
      'bad',
    );
    // An appeal can follow a wrong call.
    const appealChance = call === 'penalty' && penalty && HEAVY_PENALTIES.includes(penalty) ? 0.45 : call === 'penalty' && penalty && penalty !== 'nfa' ? 0.2 : 0;
    if (appealChance > 0 && rng.chance(appealChance)) {
      appeal = rng.chance(0.55) ? 'upheld' : 'rejected';
      if (appeal === 'upheld' && reversible) {
        undo();
        result += ' The appeal is upheld. The penalty is removed.';
        reputationDelta -= 0.8;
        note += ' Appeal upheld: the penalty is removed.';
        addNews(world, `Appeal upheld: ${culprit.name} penalty removed`, `${getTeam(world, culprit.teamId).name} wins the appeal against the ${PENALTY_LABELS[penalty as StewardPenalty].toLowerCase()}. The stewards are criticised.`, 'bad');
      } else if (appeal === 'upheld') {
        result += ' The appeal is upheld. The stewards are criticised.';
        reputationDelta -= 0.8;
        note += ' Appeal upheld.';
      } else {
        result += ' The team appeals. The appeal is rejected.';
        note += ' Appeal rejected.';
      }
    }
    if (st.streak >= 3) {
      reputationDelta -= 1.5;
      addNews(
        world,
        'Pressure grows on the FIA President',
        `Teams and the press question the refereeing after ${st.streak} wrong calls in a row. The FIA President must restore confidence.`,
        'critical',
      );
      note += ` ${st.streak} wrong calls in a row: teams and press put on pressure.`;
    } else if (st.pressure >= 60) {
      addNews(world, 'Teams raise concerns about stewarding', `Teams say the calls are not consistent. Pressure on the FIA President is ${Math.round(st.pressure)} out of 100.`, 'bad');
    }
  } else {
    note = 'The case goes to a full investigation after the race.';
  }

  world.reputation = clamp(world.reputation + reputationDelta, 0, 100);
  if (st.pressure >= 60) world.publicOpinion = clamp(world.publicOpinion - 0.6, 0, 100);

  const decision: StewardDecision = {
    id: uid('sdec'),
    year: world.year,
    round: race.round,
    circuitName: race.circuit.name,
    lap: inc.lap,
    offence: inc.offence,
    culpritId: inc.culpritId,
    otherId: inc.otherId,
    call,
    penalty: call === 'penalty' ? penalty ?? null : null,
    verdict,
    expected,
    inconsistent,
    repeat,
    appeal,
    result,
    reputationDelta,
    note,
    at: Date.now(),
  };
  st.decisions.unshift(decision);
  if (st.decisions.length > 400) st.decisions.length = 400;
  st.pending = null;
  saveRng(world, rng);

  race.log.unshift({
    t: race.elapsed,
    lap: race.lap,
    text: `STEWARDS' DECISION: ${getDriver(world, inc.culpritId).name} — ${rule.name}: ${
      call === 'penalty' ? PENALTY_LABELS[penalty as StewardPenalty] : call === 'investigate' ? 'investigation opened' : 'no further action'
    }. ${verdict === 'wrong' ? 'Rated wrong.' : verdict === 'correct' ? 'Rated correct.' : 'Deferred.'}`,
    kind: 'penalty',
  });
  world.updated = Date.now();

  const sign = reputationDelta >= 0 ? '+' : '';
  const message =
    verdict === 'correct'
      ? `Correct call. ${result}`
      : verdict === 'wrong'
        ? `Wrong call. ${result} Reputation ${sign}${reputationDelta.toFixed(1)}.`
        : 'Investigation opened. The case will be decided after the race.';
  return { ok: true, message, decision, tone: verdict === 'wrong' ? 'bad' : verdict === 'correct' ? 'good' : 'info' };
}

/**
 * Resolve the pending incident for AI-only runs (quick sim, scenarios, headless).
 * The usual call takes effect on the race, but it is not the President's call:
 * it does not touch the fairness record, reputation, pressure or the season log.
 */
export function autoResolveSteward(world: World): void {
  const st = world.steward;
  const inc = st?.pending;
  const race = world.lastRace;
  if (!st || !inc) return;
  const rule = ruleFor(inc.offence);
  const car = race?.cars.find((c) => c.driverId === inc.culpritId) ?? null;
  if (race && car && !rule.letGoOk) applyPenalty(world, race, car, rule.usual);
  if (race) {
    race.log.unshift({
      t: race.elapsed,
      lap: race.lap,
      text: `STEWARDS: ${getDriver(world, inc.culpritId).name} — ${rule.name}. Usual call applied by the panel: ${rule.letGoOk ? 'no further action' : PENALTY_LABELS[rule.usual]}.`,
      kind: 'penalty',
    });
  }
  st.pending = null;
  world.updated = Date.now();
}

/** Summaries for the log screen. */
export function repeatOffenders(world: World): { driverId: string; name: string; teamName: string; count: number }[] {
  const st = world.steward;
  const counts = new Map<string, number>();
  for (const d of st.decisions) {
    if (d.year !== world.year) continue;
    if (d.penalty && d.penalty !== 'nfa') counts.set(d.culpritId, (counts.get(d.culpritId) ?? 0) + 1);
  }
  return [...counts.entries()]
    .filter(([, n]) => n >= 2)
    .map(([driverId, count]) => {
      const d = getDriver(world, driverId);
      const t = getTeam(world, d.teamId);
      return { driverId, name: d.name, teamName: t.short, count };
    })
    .sort((a, b) => b.count - a.count);
}

export function inaccurateCalls(world: World): StewardDecision[] {
  return world.steward.decisions.filter((d) => d.year === world.year && d.inconsistent);
}

export type { Driver, Team };
