import type {
  Driver,
  IncidentType,
  RaceCar,
  RaceIncident,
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
import { addNews, awardPenaltyPoints, getDriver, getTeam, openCase, recalculatePoints, rngOf, saveRng } from './world';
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
  /** True when the race simulation can produce this incident from a real event. */
  live: boolean;
  /** Where the real incident comes from, or an honest note when it cannot happen yet. */
  liveNote: string;
}

/** Shown with the rulebook so no player takes our rules for FIA regulations. */
export const RULEBOOK_MODEL_NOTE = 'Game rulebook (model). These are our rules for this game, not FIA regulations.';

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
    live: true,
    liveNote: 'Live event: two cars overlap on track and make contact.',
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
    live: true,
    liveNote: 'Live event: all four wheels are outside the white line or a place is gained off track.',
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
    live: true,
    liveNote: 'Live event: a car leaves its pit box into the path of a car in the pit lane.',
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
    live: false,
    liveNote: 'Not produced by the current simulation. No blocking event exists yet.',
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
    live: false,
    liveNote: 'Not produced by the current simulation. Races start with no jump-start check.',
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
    live: true,
    liveNote: 'Live event: a driver keeps racing speed in a sector under yellow or double yellow.',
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
    live: false,
    liveNote: 'Not produced by the current simulation. No blue flags are shown.',
  },
];

export function ruleFor(offence: StewardOffence): StewardRule {
  return RULEBOOK.find((r) => r.id === offence) ?? RULEBOOK[0];
}

export function emptyStewardState(): StewardState {
  return { pending: null, nextLap: 3, decisions: [], correct: 0, wrong: 0, streak: 0, pressure: 0, complaints: 0, reviewedIds: [] };
}

/* ------------------------------------------------------------------ */
/* Referee reviews from real race incidents                            */
/* ------------------------------------------------------------------ */

/** Race incident types that the referee reviews, and the rulebook entry for each. */
export const REFEREE_OFFENCE: Partial<Record<IncidentType, StewardOffence>> = {
  collision: 'contact',
  'track-limits': 'track-limits',
  'unsafe-release': 'unsafe-release',
  'yellow-flag': 'yellow-flag',
};

/**
 * Turn a real race incident into a referee review and pause the race on it.
 * The description, location, cars and severity come from the incident itself.
 * Returns null when the incident type has no referee review, or when it was
 * already reviewed.
 */
export function reviewRaceIncident(world: World, race: RaceState, raceIncidentId: string): StewardIncident | null {
  const st = world.steward;
  if (!st) return null;
  const inc: RaceIncident | undefined = race.incidents.find((x) => x.id === raceIncidentId);
  if (!inc) return null;
  const offence = REFEREE_OFFENCE[inc.type];
  if (!offence) return null;
  if (st.reviewedIds.includes(inc.id)) return null;
  const culpritId = inc.cars[0];
  if (!culpritId) return null;
  const geo = buildTrack(race.circuit);
  st.reviewedIds.push(inc.id);
  const incident: StewardIncident = {
    id: uid('stwd'),
    year: world.year,
    round: race.round,
    lap: inc.lap,
    t: inc.t,
    offence,
    culpritId,
    otherId: inc.cars[1] ?? null,
    turn: inc.type === 'unsafe-release' ? null : turnNumberAt(geo, inc.frac) || null,
    frac: inc.frac,
    lat: inc.lat,
    raceIncidentId: inc.id,
    description: inc.description,
    severity: inc.severity,
  };
  st.pending = incident;
  race.log.unshift({
    t: race.elapsed,
    lap: race.lap,
    text: `STEWARDS REVIEW: ${ruleFor(offence).name} — lap ${inc.lap}, ${inc.description} The race is paused for the call.`,
    kind: 'incident',
  });
  return incident;
}

/**
 * Called from the race loop. Sends the oldest real race incident that the referee
 * has not reviewed yet. Never creates an incident and never uses a random roll.
 */
export function queueRefereeReview(world: World, race: RaceState): void {
  const st = world.steward;
  if (!st || st.pending) return;
  if (race.finalized || race.status !== 'running') return;
  st.reviewedIds = st.reviewedIds ?? [];
  // race.incidents is newest first, so walk it backwards for the oldest unreviewed incident.
  for (let i = race.incidents.length - 1; i >= 0; i--) {
    const inc = race.incidents[i];
    if (!REFEREE_OFFENCE[inc.type]) continue;
    if (st.reviewedIds.includes(inc.id)) continue;
    if (reviewRaceIncident(world, race, inc.id)) return;
  }
}

/* ------------------------------------------------------------------ */
/* Applying a penalty                                                  */
/* ------------------------------------------------------------------ */

export interface PenaltyEffect {
  result: string;
  reversible: boolean;
  undo: () => void;
}

/**
 * Penalty points are our model: 2 for a time penalty, drive-through or stop-go,
 * 3 for a disqualification, 1 for a grid drop and 0 for a warning.
 * Award through this helper so an undo can restore the previous state.
 */
function awardWithUndo(world: World, d: Driver, points: number): { sanction: boolean; undoPoints: () => void } {
  const prevPoints = d.penaltyPoints;
  const prevGrid = world.gridPenalties[d.id];
  const res = awardPenaltyPoints(world, d, points);
  return {
    sanction: res.sanction,
    undoPoints: () => {
      d.penaltyPoints = prevPoints;
      if (prevGrid == null) delete world.gridPenalties[d.id];
      else world.gridPenalties[d.id] = prevGrid;
    },
  };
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
    // A warning is a reprimand: no penalty points (model).
    log(`REPRIMAND: ${d.name} receives an official warning. It carries no penalty points.`);
    return {
      result: `${d.name} receives a warning (no penalty points).`,
      reversible: false,
      undo: () => undefined,
    };
  }
  if (penalty === '5s' || penalty === '10s') {
    const secs = penalty === '5s' ? 5 : 10;
    car.penaltySeconds += secs;
    const pts = awardWithUndo(world, d, 2);
    log(`PENALTY: ${d.name} receives a ${secs}-second time penalty.${pts.sanction ? ' Penalty point limit reached: back of grid at the next race.' : ''}`);
    return {
      result: `${d.name}: ${secs}s time penalty applied${pts.sanction ? '. Penalty point limit reached: back of grid at the next race' : ''}.`,
      reversible: true,
      undo: () => {
        car.penaltySeconds = Math.max(0, car.penaltySeconds - secs);
        pts.undoPoints();
        car.penaltyNotes = (car.penaltyNotes ?? []).filter((n) => n !== tag);
        log(`APPEAL UPHELD: the ${secs}s penalty for ${d.name} is removed.`);
      },
    };
  }
  if (penalty === 'drive-through' || penalty === 'stop-go') {
    // Our model: a drive-through costs 18 s and a stop-go costs 22 s when the car serves it on track.
    // A car that is not running (finished, retired or already excluded) cannot serve it, so it
    // converts to a 20 s (drive-through) or 30 s (stop-go) time penalty. The conversion is our model.
    const servedMs = penalty === 'drive-through' ? 18000 : 22000;
    const converted = penalty === 'drive-through' ? 20 : 30;
    const served = car.status === 'running';
    const amount = served ? servedMs : converted;
    if (served) car.lapMs += servedMs;
    else car.penaltySeconds += converted;
    const pts = awardWithUndo(world, d, 2);
    const how = served
      ? `served on track, about ${servedMs / 1000} s lost (model)`
      : `converted to ${converted} s added to the race time because the car is not running (model)`;
    log(`PENALTY: ${d.name} receives a ${PENALTY_LABELS[penalty].toLowerCase()}, ${how}.${pts.sanction ? ' Penalty point limit reached: back of grid at the next race.' : ''}`);
    return {
      result: `${d.name}: ${PENALTY_LABELS[penalty]}, ${how}${pts.sanction ? '. Penalty point limit reached: back of grid at the next race' : ''}.`,
      reversible: true,
      undo: () => {
        if (served) car.lapMs = Math.max(1000, car.lapMs - servedMs);
        else car.penaltySeconds = Math.max(0, car.penaltySeconds - converted);
        pts.undoPoints();
        car.penaltyNotes = (car.penaltyNotes ?? []).filter((n) => n !== tag);
        log(`APPEAL UPHELD: the ${PENALTY_LABELS[penalty].toLowerCase()} for ${d.name} is removed.`);
      },
    };
  }
  if (penalty === 'grid-drop') {
    const drop = 3;
    world.gridPenalties[car.driverId] = (world.gridPenalties[car.driverId] ?? 0) + drop;
    const pts = awardWithUndo(world, d, 1);
    log(`GRID PENALTY: ${d.name} must drop ${drop} places at the next race.`);
    return {
      result: `${d.name}: ${drop}-place grid drop for the next race.`,
      reversible: true,
      undo: () => {
        world.gridPenalties[car.driverId] = Math.max(0, (world.gridPenalties[car.driverId] ?? 0) - drop);
        pts.undoPoints();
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
  const pts = awardWithUndo(world, d, 3);
  log(`DISQUALIFIED: ${d.name} is excluded from the session.${pts.sanction ? ' Penalty point limit reached: back of grid at the next race.' : ''}`);
  return {
    result: `${d.name} is disqualified.`,
    reversible: true,
    undo: () => {
      if (before === 'running' || before === 'finished') {
        car.status = before;
        car.finishTime = null;
      }
      pts.undoPoints();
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

const CASE_FOR_OFFENCE: Record<StewardOffence, 'collision' | 'track-limits' | 'procedural' | 'dangerous-driving'> = {
  contact: 'collision',
  'track-limits': 'track-limits',
  'unsafe-release': 'procedural',
  blocking: 'dangerous-driving',
  'jump-start': 'procedural',
  'yellow-flag': 'dangerous-driving',
  'blue-flag': 'dangerous-driving',
};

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
    raceIncidentId: inc.raceIncidentId ?? null,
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
  // The real incident is now handled by the referee, so the department does not open it again.
  // This avoids two penalties for one event in AI-only races.
  const linked = inc.raceIncidentId ? race?.incidents.find((ri) => ri.id === inc.raceIncidentId) : undefined;
  if (linked) {
    linked.handled = true;
    linked.caseId = linked.caseId ?? 'referee-auto';
  }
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
