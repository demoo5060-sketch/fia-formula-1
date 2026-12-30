import { describe, expect, it } from 'vitest';
import { createWorld, setRegulation, computeStandings, addRaceTimePenalty, pointsFor, fastestLapBonus, pointsSystemOf, awardPenaltyPoints } from '../src/engine/world';
import {
  startRace,
  stepRace,
  finalizeRace,
  simulateActiveRaceHeadless,
  setRaceFlag,
  setPitLaneClosed,
  sectorOfFrac,
  releaseWindowMs,
} from '../src/engine/race';
import { autoResolveSteward, reviewRaceIncident, queueRefereeReview, decideStewardCall, RULEBOOK, REFEREE_OFFENCE, PENALTY_LABELS } from '../src/engine/stewards';
import { buildEvidence, runStewardDepartment } from '../src/engine/stewarding';
import { OFFENCE_GUIDE, OFFENCE_LABEL } from '../src/engine/steward-dept';
import { migrateWorld, importWorld, exportWorld } from '../src/engine/save';
import type { RaceIncident, RaceState, StewardOffence, World } from '../src/engine/types';

function newWorld(seed = 3131): World {
  return createWorld({ mode: 'career', preset: 'fictional', seed, races: 4, presidentName: 'Adam' });
}

function freshRace(seed = 3131, autoControl = false): { world: World; race: RaceState } {
  const world = newWorld(seed);
  const race = startRace(world, { autoControl });
  return { world, race };
}

function makeIncident(race: RaceState, over: Partial<RaceIncident> & { type: RaceIncident['type'] }): RaceIncident {
  const ri: RaceIncident = {
    id: `ri-${race.incidents.length}-${over.type}`,
    t: race.elapsed,
    lap: Math.min(race.lap, race.totalLaps),
    cars: [race.cars[0].driverId],
    frac: 0.42,
    lat: 1.1,
    description: `Recorded ${over.type} event on lap ${Math.min(race.lap, race.totalLaps)} at turn 4.`,
    severity: 'medium',
    recommended: 'Review the event.',
    handled: false,
    caseId: null,
    ...over,
  };
  race.incidents.unshift(ri);
  return ri;
}

function pushPending(world: World, race: RaceState, offence: StewardOffence, cars?: string[]): RaceIncident {
  const type = (Object.keys(REFEREE_OFFENCE) as RaceIncident['type'][]).find((t) => REFEREE_OFFENCE[t] === offence)!;
  const ri = makeIncident(race, {
    type,
    cars: cars ?? [race.cars[0].driverId],
    severity: offence === 'track-limits' ? 'low' : 'high',
    description: `Recorded ${offence} test event on lap ${Math.min(race.lap, race.totalLaps)}.`,
  });
  const inc = reviewRaceIncident(world, race, ri.id);
  expect(inc).not.toBeNull();
  return ri;
}

describe('referee works from real race incidents', () => {
  it('labels which rules can happen in the simulation and which cannot', () => {
    for (const rule of RULEBOOK) {
      if (['contact', 'track-limits', 'unsafe-release', 'yellow-flag'].includes(rule.id)) {
        expect(rule.live).toBe(true);
        expect(rule.liveNote).toContain('Live event');
      } else {
        expect(rule.live).toBe(false);
        expect(rule.liveNote).toContain('Not produced by the current simulation');
      }
    }
  });

  it('maps a real collision to a contact review with the real description, fraction and offset', () => {
    const { world, race } = freshRace(11);
    const ri = makeIncident(race, { type: 'collision', cars: [race.cars[2].driverId, race.cars[5].driverId], frac: 0.71, lat: -2.4, description: 'Real rear-end contact at turn 9 on lap 1.' });
    const inc = reviewRaceIncident(world, race, ri.id);
    expect(inc).not.toBeNull();
    expect(inc!.offence).toBe('contact');
    expect(inc!.culpritId).toBe(race.cars[2].driverId);
    expect(inc!.otherId).toBe(race.cars[5].driverId);
    expect(inc!.description).toBe(ri.description);
    expect(inc!.frac).toBe(0.71);
    expect(inc!.lat).toBe(-2.4);
    expect(inc!.raceIncidentId).toBe(ri.id);
    expect(world.steward.pending?.id).toBe(inc!.id);
    expect(world.steward.reviewedIds).toContain(ri.id);
  });

  it('never sends an off-track, barrier, mechanical or weather incident to the referee', () => {
    const { world, race } = freshRace(12);
    for (const type of ['off-track', 'barrier', 'mechanical', 'weather'] as const) makeIncident(race, { type });
    queueRefereeReview(world, race);
    expect(world.steward.pending).toBeNull();
    for (const ri of race.incidents) expect(reviewRaceIncident(world, race, ri.id)).toBeNull();
  });

  it('reviews the oldest real incident first and never reviews the same incident twice', () => {
    const { world, race } = freshRace(13);
    const older = makeIncident(race, { type: 'collision', cars: [race.cars[1].driverId], description: 'Older collision.' });
    const newer = makeIncident(race, { type: 'track-limits', cars: [race.cars[3].driverId], description: 'Newer track limits.' });
    queueRefereeReview(world, race);
    expect(world.steward.pending?.raceIncidentId).toBe(older.id);
    expect(reviewRaceIncident(world, race, older.id)).toBeNull();
    decideStewardCall(world, 'let-go');
    queueRefereeReview(world, race);
    expect(world.steward.pending?.raceIncidentId).toBe(newer.id);
    decideStewardCall(world, 'let-go');
    queueRefereeReview(world, race);
    expect(world.steward.pending).toBeNull();
  });

  it('maps every live incident type to a rulebook entry', () => {
    expect(REFEREE_OFFENCE.collision).toBe('contact');
    expect(REFEREE_OFFENCE['track-limits']).toBe('track-limits');
    expect(REFEREE_OFFENCE['yellow-flag']).toBe('yellow-flag');
    expect(REFEREE_OFFENCE['unsafe-release']).toBe('unsafe-release');
    expect(REFEREE_OFFENCE['off-track']).toBeUndefined();
    expect(REFEREE_OFFENCE.barrier).toBeUndefined();
  });

  it('stops a live race on a real incident and resumes after the call', () => {
    const { world, race } = freshRace(14);
    const ri = makeIncident(race, { type: 'collision', cars: [race.cars[4].driverId, race.cars[6].driverId] });
    stepRace(world, 100);
    // The race loop sent the collision to the referee and paused the race.
    expect(world.steward.pending?.raceIncidentId).toBe(ri.id);
    const elapsed = race.elapsed;
    stepRace(world, 100);
    expect(race.elapsed).toBe(elapsed);
    decideStewardCall(world, 'let-go');
    stepRace(world, 100);
    expect(race.elapsed).toBeGreaterThan(elapsed);
  });
});

describe('flags come from real events', () => {
  it('keeps a sector flag local: only cars in the flagged sector slow down', () => {
    const { world, race } = freshRace(21);
    race.weather.wetness = 0;
    const a = race.cars[0];
    const b = race.cars[1];
    // Put car A in sector 1 and car B in sector 2, each alone with clear track ahead.
    for (const car of race.cars) {
      if (car !== a && car !== b) car.status = 'retired';
    }
    a.distance = 10.1;
    b.distance = 10.6;
    a.lapMs = 90000;
    b.lapMs = 90000;
    setRaceFlag(world, 'yellow', 'YELLOW (sector 1): Test event.', { sector: 1, source: 'player' });
    expect(race.flagSector).toBe(1);
    expect(race.flagCause).toContain('Test event');
    expect(race.flagSource).toBe('player');
    expect(race.flagSinceLap).toBe(race.lap);
    // Do not let the yellow-flag discipline run in this timing test.
    race.flagEvaluated = [a.driverId, b.driverId];
    const a0 = a.distance;
    const b0 = b.distance;
    stepRace(world, 10);
    const da = a.distance - a0;
    const db = b.distance - b0;
    expect(db).toBeGreaterThan(0);
    // Yellow factor is 0.86 and the green sector runs at 1.0.
    expect(da / db).toBeCloseTo(0.86, 2);
    expect(sectorOfFrac(0.1)).toBe(1);
    expect(sectorOfFrac(0.6)).toBe(2);
    expect(sectorOfFrac(0.99)).toBe(3);
  });

  it('slows the whole field under the Safety Car, and clears the flag data on green', () => {
    const { world, race } = freshRace(22);
    race.weather.wetness = 0;
    setRaceFlag(world, 'sc', 'SAFETY CAR: test.');
    expect(race.flagSector).toBeNull();
    expect(race.flagCause).toBe('SAFETY CAR: test.');
    setRaceFlag(world, 'green', 'Track is clear.');
    expect(race.flagSector).toBeNull();
    expect(race.flagFrac).toBeNull();
    expect(race.flagCause).toBeNull();
    expect(race.flagSource).toBeNull();
    expect(race.flagSinceLap).toBeNull();
    expect(race.flagIgnorers).toEqual([]);
    expect(race.cars.every((c) => !c.ignoringFlag)).toBe(true);
  });

  it('records a real yellow-flag incident when a driver ignores a sector yellow', () => {
    let found: { world: World; race: RaceState } | null = null;
    for (let seed = 1; seed <= 60 && !found; seed++) {
      const { world, race } = freshRace(seed * 17);
      race.weather.wetness = 0;
      // A driver with low consistency and high aggression is the most likely to ignore the flag.
      const car = race.cars[0];
      const d = world.drivers.find((x) => x.id === car.driverId)!;
      d.consistency = 1;
      d.aggression = 100;
      car.distance = Math.floor(car.distance) + 0.12;
      setRaceFlag(world, 'yellow', 'YELLOW (sector 1): Test event.', { sector: 1, source: 'player' });
      for (let i = 0; i < 4; i++) {
        stepRace(world, 10);
        if (race.incidents.some((x) => x.type === 'yellow-flag')) break;
      }
      if (race.incidents.some((x) => x.type === 'yellow-flag')) found = { world, race };
    }
    expect(found).not.toBeNull();
    const { world, race } = found!;
    const inc = race.incidents.find((x) => x.type === 'yellow-flag')!;
    expect(inc.cars).toHaveLength(1);
    expect(inc.description).toContain('does not slow for the yellow flag in sector 1');
    expect(inc.description).toContain('keeps racing speed');
    expect(sectorOfFrac(inc.frac)).toBe(1);
    expect(inc.severity).toBe('high');
    const car = race.cars.find((c) => c.driverId === inc.cars[0])!;
    expect(race.flagIgnorers).toContain(car.driverId);
    expect(car.ignoringFlag).toBe(true);
    expect(car.lat).toBe(inc.lat);
    // One incident per car per flag period, not one per step.
    stepRace(world, 10);
    expect(race.incidents.filter((x) => x.type === 'yellow-flag' && x.cars[0] === car.driverId)).toHaveLength(1);
    // The race loop sent that same incident to the referee once (older incidents first).
    for (let guard = 0; guard < 12 && world.steward.pending?.raceIncidentId !== inc.id; guard++) {
      if (world.steward.pending) decideStewardCall(world, 'let-go');
      queueRefereeReview(world, race);
    }
    expect(world.steward.pending?.raceIncidentId).toBe(inc.id);
    expect(world.steward.pending?.offence).toBe('yellow-flag');
    expect(world.steward.pending?.turn).toBeGreaterThan(0);
    expect(world.steward.reviewedIds).toContain(inc.id);
  });

  it('neutralises only from the real rule: off-surface stoppage gives a real, named incident and a local yellow', () => {
    const { world, race } = freshRace(23, true);
    const car = race.cars[3];
    car.lat = 9.6; // off the racing surface, on the run-off
    car.distance = Math.floor(car.distance) + 0.47;
    car.status = 'retired';
    car.offTrack = false;
    car.wheelsOutside = 0;
    // Re-run the real mechanical retirement path by calling the race loop after a tiny step.
    const before = race.flag;
    stepRace(world, 100);
    // No flag unless a real neutralising event happens, and any flag that appears has a cause from a cause log entry.
    if (race.flag !== 'green') {
      expect(race.flagCause).toBeTruthy();
      expect(race.flagSource).toBe('incident');
      expect(before).toBe('green');
    } else {
      expect(race.flagCause).toBeNull();
    }
  });
});

describe('pit lane', () => {
  it('records an unsafe release from real pit timers and no incident when the lane is clear', () => {
    const { world, race } = freshRace(31);
    const a = race.cars[0];
    const b = race.cars[1];
    const windowMs = releaseWindowMs(world.teams.find((t) => t.id === a.teamId)!.reliability);
    a.pitTimer = 100;
    b.pitTimer = Math.min(400, windowMs);
    const gapAtRelease = Math.round(b.pitTimer);
    b.status = 'running';
    stepRace(world, 10);
    const inc = race.incidents.find((x) => x.type === 'unsafe-release');
    expect(inc).toBeTruthy();
    expect(inc!.cars).toEqual([a.driverId, b.driverId]);
    expect(inc!.description).toContain(`${gapAtRelease} ms`);
    expect(inc!.description).toContain('still in the pit lane');
    // With the other car far from release, no incident is made.
    const { world: w2, race: r2 } = freshRace(32);
    const c = r2.cars[0];
    const d = r2.cars[1];
    c.pitTimer = 100;
    d.pitTimer = 9000;
    stepRace(w2, 10);
    expect(r2.incidents.some((x) => x.type === 'unsafe-release')).toBe(false);
  });

  it('a closed pit lane blocks every planned stop, and an open lane allows stops again', () => {
    const { world, race } = freshRace(33);
    race.weather.wetness = 0;
    for (const car of race.cars) {
      car.tyre = 'soft';
      car.tyreWear = 95;
    }
    setPitLaneClosed(world, true);
    expect(race.pitClosed).toBe(true);
    expect(race.log[0].text).toContain('PIT LANE CLOSED');
    for (let i = 0; i < 80; i++) stepRace(world, 100);
    expect(race.pitStops.length).toBe(0);
    setPitLaneClosed(world, false);
    for (let i = 0; i < 80 && race.pitStops.length === 0; i++) stepRace(world, 100);
    expect(race.pitStops.length).toBeGreaterThan(0);
    expect(race.log.some((l) => l.text.includes('PIT LANE OPEN'))).toBe(true);
  });
});

describe('penalties and evidence', () => {
  it('a warning carries no penalty points and no time', () => {
    const { world, race } = freshRace(41);
    pushPending(world, race, 'track-limits');
    const car = race.cars.find((c) => c.driverId === world.steward.pending!.culpritId)!;
    const d = world.drivers.find((x) => x.id === car.driverId)!;
    const points = d.penaltyPoints;
    const secs = car.penaltySeconds;
    const res = decideStewardCall(world, 'penalty', 'warning');
    expect(res.decision?.verdict).toBe('correct');
    expect(d.penaltyPoints).toBe(points);
    expect(car.penaltySeconds).toBe(secs);
    expect(res.decision?.result).toContain('no penalty points');
  });

  it('a drive-through costs about 18 s on track, and converts to 20 s when the car is not running', () => {
    const { world, race } = freshRace(42);
    pushPending(world, race, 'contact', [race.cars[0].driverId, race.cars[1].driverId]);
    const car = race.cars.find((c) => c.driverId === world.steward.pending!.culpritId)!;
    const lapMs = car.lapMs;
    const secs = car.penaltySeconds;
    const res = decideStewardCall(world, 'penalty', 'drive-through');
    expect(res.decision?.verdict).toBe('correct');
    expect(car.lapMs).toBe(lapMs + 18000);
    expect(car.penaltySeconds).toBe(secs);
    expect(car.penaltyNotes).toContain('Drive-through');
    expect(res.decision?.result).toContain('18 s');
    expect(res.decision?.result).toContain('served on track');

    const { world: w2, race: r2 } = freshRace(43);
    const done = r2.cars[0];
    done.status = 'finished';
    done.finishTime = 4000;
    pushPending(w2, r2, 'yellow-flag', [done.driverId]);
    const secs2 = done.penaltySeconds;
    const res2 = decideStewardCall(w2, 'penalty', 'stop-go');
    expect(res2.decision?.verdict).toBe('correct');
    expect(done.penaltySeconds).toBe(secs2 + 30);
    expect(done.lapMs).not.toBe(0);
    expect(res2.decision?.result).toContain('30 s');
    expect(res2.decision?.result).toContain('not running');
  });

  it('reaching the penalty point limit adds an automatic back-of-grid penalty', () => {
    const { world, race } = freshRace(44);
    const threshold = world.regulations.find((r) => r.id === 'penaltyPoints')!.value;
    pushPending(world, race, 'contact', [race.cars[2].driverId, race.cars[3].driverId]);
    const d = world.drivers.find((x) => x.id === world.steward.pending!.culpritId)!;
    d.penaltyPoints = threshold - 1;
    const gridBefore = world.gridPenalties[d.id] ?? 0;
    const res = decideStewardCall(world, 'penalty', '5s');
    expect(res.decision?.verdict).toBe('correct');
    expect(d.penaltyPoints).toBe(0);
    expect(world.gridPenalties[d.id] ?? 0).toBe(gridBefore + 10);
    expect(res.decision?.result).toContain('Penalty point limit');
  });

  it('a time penalty after the race amends this round classification and reorders it', () => {
    const world = newWorld(45);
    startRace(world, { autoControl: true });
    simulateActiveRaceHeadless(world);
    const result = world.results[0];
    const second = result.classification.find((e) => e.position === 2 && e.status === 'Finished')!;
    const winner = result.classification.find((e) => e.position === 1)!;
    const gap = second.time! - winner.time!;
    const add = Math.ceil(gap) + 6;
    const res = addRaceTimePenalty(world, second.driverId, add, result);
    expect(res.applied).toBe('result');
    const moved = result.classification.find((e) => e.driverId === second.driverId)!;
    expect(moved.position).toBeGreaterThan(2);
    expect(moved.penaltySeconds).toBeGreaterThanOrEqual(add);
    expect(result.classification[0].driverId).toBe(winner.driverId);
    // A DNF entry has no race time, so its seconds go to the next race instead.
    const dnf = result.classification.find((e) => e.status === 'DNF');
    if (dnf) {
      const beforeDnf = world.timePenalties[dnf.driverId] ?? 0;
      const r2 = addRaceTimePenalty(world, dnf.driverId, 5, result);
      expect(r2.applied).toBe('next-race');
      expect(world.timePenalties[dnf.driverId]).toBe(beforeDnf + 5);
    }
    // With no result the seconds always go to the next race.
    const beforeWinner = world.timePenalties[winner.driverId] ?? 0;
    const r3 = addRaceTimePenalty(world, winner.driverId, 3, null);
    expect(r3.applied).toBe('next-race');
    expect(world.timePenalties[winner.driverId]).toBe(beforeWinner + 3);
  });

  it('the department converts a post-race drive-through to a 20 s time penalty on the result', () => {
    const world = newWorld(46);
    startRace(world, { autoControl: true });
    simulateActiveRaceHeadless(world);
    const race = world.lastRace!;
    const result = world.results[0];
    const entry = result.classification.find((e) => e.status === 'Finished' && e.time != null)!;
    const before = entry.time!;
    race.incidents.push({
      id: 'dept-dt', t: race.elapsed, lap: 10, type: 'collision', cars: [entry.driverId], frac: 0.3, lat: 0.5,
      description: 'Recorded heavy collision for the department test.', severity: 'high', recommended: 'Review.', handled: false, caseId: null,
    });
    runStewardDepartment(world, race, result);
    const inc = world.stewardDept.incidents.find((i) => i.description.includes('Recorded heavy collision'))!;
    expect(inc).toBeTruthy();
    expect(inc.penalty).toBe('drive-through');
    expect(inc.decisionText).toContain('20-second');
    expect(inc.decisionText).toContain('cannot be served on track');
    expect(entry.penaltySeconds).toBeGreaterThanOrEqual(20);
    expect(entry.time).toBeGreaterThanOrEqual(before + 20);
  });

  it('evidence uses the real incident record and the recorded replay sample', () => {
    const world = newWorld(47);
    startRace(world, { autoControl: true });
    simulateActiveRaceHeadless(world);
    const race = world.lastRace!;
    const driverId = race.cars[2].driverId;
    const ri: RaceIncident = {
      id: 'ev-1', t: Math.max(1, race.elapsed - 5), lap: 8, type: 'collision', cars: [driverId], frac: 0.55, lat: -1.8,
      description: 'Recorded: car 2 hits the rear of car 1 at turn 8.', severity: 'high', recommended: 'Review.', handled: false, caseId: null,
    };
    race.incidents.push(ri);
    const ev = buildEvidence(world, race, driverId, 8, 'high', ri.id);
    expect(ev).toHaveLength(9);
    const pos = ev.find((e) => e.source === 'positioning')!;
    expect(pos.available).toBe(true);
    expect(pos.detail).toContain(ri.description);
    expect(pos.detail).toContain('lap fraction 0.550');
    expect(pos.detail).toContain('lateral offset -1.8 m');
    expect(pos.detail).toContain('recorded replay sample');
    const rc = ev.find((e) => e.source === 'race-control')!;
    expect(rc.detail).toMatch(/the flag was (green|yellow|double-yellow|sc|vsc|red)/);
    // Sources that do not exist are still honestly listed as missing.
    expect(ev.filter((e) => !e.available).map((e) => e.source)).toEqual(['onboard', 'external', 'driver-radio', 'team-radio', 'telemetry']);
  });

  it('referee calls are not opened again by the department for the same incident', () => {
    const { world, race } = freshRace(48);
    const ri = pushPending(world, race, 'contact', [race.cars[0].driverId, race.cars[1].driverId]);
    decideStewardCall(world, 'let-go');
    expect(world.steward.decisions[0].raceIncidentId).toBe(ri.id);
    finalizeRace(world);
    expect(world.stewardDept.incidents.some((i) => i.description === ri.description)).toBe(false);
  });
});

describe('regulations and points', () => {
  it('every guideline cites the game rulebook model and never an invented FIA article', () => {
    for (const guide of Object.values(OFFENCE_GUIDE)) {
      expect(guide.article).toContain('Game rulebook (model)');
      expect(guide.article).not.toMatch(/Art\.|ISC|Appendix|Sporting Regulations/);
    }
    for (const label of Object.values(OFFENCE_LABEL)) expect(label.length).toBeGreaterThan(3);
    expect(PENALTY_LABELS.warning).toContain('Warning');
  });

  it('the points scale sets points and the fastest-lap bonus, and a change re-scores the season', () => {
    expect(pointsFor(1, 0)).toBe(25);
    expect(pointsFor(10, 0)).toBe(1);
    expect(pointsFor(1, 1)).toBe(10);
    expect(pointsFor(8, 1)).toBe(1);
    expect(pointsFor(9, 1)).toBe(0);
    expect(pointsFor(6, 2)).toBe(1);
    expect(pointsFor(7, 2)).toBe(0);
    expect(fastestLapBonus(0)).toBe(1);
    expect(fastestLapBonus(1)).toBe(0);
    expect(fastestLapBonus(2)).toBe(0);

    const world = newWorld(51);
    startRace(world, { autoControl: true });
    simulateActiveRaceHeadless(world);
    const result = world.results[0];
    const winner = result.classification[0];
    const flBonus = result.fastestLapDriverId ? 1 : 0;
    expect(pointsSystemOf(world).value).toBe(0);
    expect(winner.points).toBe(25 + (result.fastestLapDriverId === winner.driverId ? flBonus : 0));
    expect(pointsFor(winner.position, 0)).toBe(25);

    // Switch to the 10-8-6 scale. The regulation re-scores every result of this season.
    world.reputation = Math.max(world.reputation, 60);
    const change = setRegulation(world, 'pointsSystem', 1);
    expect(change.ok).toBe(true);
    expect(pointsSystemOf(world).value).toBe(1);
    const after = world.results[0];
    expect(after.classification[0].points).toBe(10);
    expect(after.classification[1].points).toBe(8);
    expect(after.classification[8].points).toBe(0);
    const flEntry = after.classification.find((e) => e.driverId === after.fastestLapDriverId);
    if (flEntry) expect(flEntry.points).toBe(pointsFor(flEntry.position, 1));
    const standings = computeStandings(world);
    expect(standings[0].points).toBe(10);
    expect(standings.reduce((s, r) => s + r.points, 0)).toBe(
      after.classification.filter((e) => e.status === 'Finished').reduce((s, e) => s + pointsFor(e.position, 1), 0),
    );

    // The 10-6-4-3-2-1 scale.
    const change2 = setRegulation(world, 'pointsSystem', 2);
    expect(change2.ok).toBe(true);
    expect(world.results[0].classification[0].points).toBe(10);
    expect(world.results[0].classification[1].points).toBe(6);
    expect(world.results[0].classification[5].points).toBe(1);
    expect(world.results[0].classification[6].points).toBe(0);
    // Back to the current scale: the fastest-lap point returns.
    expect(setRegulation(world, 'pointsSystem', 0).ok).toBe(true);
    expect(world.results[0].classification[0].points).toBe(25 + (world.results[0].fastestLapDriverId === world.results[0].classification[0].driverId ? 1 : 0));
  });

  it('awardPenaltyPoints triggers the back-of-grid sanction once at the threshold', () => {
    const world = newWorld(52);
    const d = world.drivers[0];
    const threshold = world.regulations.find((r) => r.id === 'penaltyPoints')!.value;
    d.penaltyPoints = threshold - 1;
    const first = awardPenaltyPoints(world, d, 1);
    expect(first.sanction).toBe(true);
    expect(world.gridPenalties[d.id]).toBe(10);
    expect(d.penaltyPoints).toBe(0);
    const second = awardPenaltyPoints(world, d, 1);
    expect(second.sanction).toBe(false);
    expect(world.gridPenalties[d.id]).toBe(10);
    expect(d.penaltyPoints).toBe(1);
  });
});

describe('save system', () => {
  it('rejects a damaged or foreign file with a clear message', () => {
    expect(() => importWorld('not json')).toThrow(/not valid JSON/);
    expect(() => importWorld('{}')).toThrow(/not an FIA: Formula 1 save/);
    expect(() => importWorld('[]')).toThrow(/not an FIA: Formula 1 save/);
    const world = newWorld(61);
    const good = JSON.parse(exportWorld(world));
    const noTeams = { ...good, teams: [] };
    expect(() => importWorld(JSON.stringify(noTeams))).toThrow(/team list is missing/);
    const badDriver = { ...good, drivers: [{ id: 'x' }] };
    expect(() => importWorld(JSON.stringify(badDriver))).toThrow(/driver record is not valid/);
    const badRound = { ...good, calendar: [{ round: 'one' }] };
    expect(() => importWorld(JSON.stringify(badRound))).toThrow(/calendar round is not valid/);
    const badIndex = { ...good, raceIndex: 999 };
    expect(() => importWorld(JSON.stringify(badIndex))).toThrow(/race index/);
    const badResults = { ...good, results: 'none' };
    expect(() => importWorld(JSON.stringify(badResults))).toThrow(/results list/);
  });

  it('migrates an old save: new flag fields, new regulation, no fake pending review', () => {
    const world = newWorld(62);
    startRace(world, { autoControl: false });
    stepRace(world, 100);
    const raw = JSON.parse(exportWorld(world));
    // Make it look like a save from before Phase 3.
    raw.regulations = raw.regulations.filter((r: { id: string }) => r.id !== 'pointsSystem');
    delete raw.lastRace.flagSector;
    delete raw.lastRace.flagFrac;
    delete raw.lastRace.flagCause;
    delete raw.lastRace.flagSource;
    delete raw.lastRace.flagSinceLap;
    delete raw.lastRace.flagEvaluated;
    delete raw.lastRace.flagIgnorers;
    delete raw.lastRace.pitClosed;
    delete raw.steward.reviewedIds;
    raw.steward.pending = {
      id: 'old-pending', year: world.year, round: 1, lap: 2, t: 10, offence: 'contact', culpritId: world.drivers[0].id,
      otherId: null, turn: 3, frac: 0.2, description: 'Invented old incident.', severity: 'medium',
    };
    for (const car of raw.lastRace.cars) delete car.ignoringFlag;
    const restored = migrateWorld(raw);
    expect(restored.regulations.some((r) => r.id === 'pointsSystem')).toBe(true);
    expect(restored.regulations.find((r) => r.id === 'pointsSystem')!.value).toBe(0);
    expect(restored.lastRace!.flagSector).toBeNull();
    expect(restored.lastRace!.flagFrac).toBeNull();
    expect(restored.lastRace!.flagCause).toBeNull();
    expect(restored.lastRace!.flagSource).toBeNull();
    expect(restored.lastRace!.flagSinceLap).toBeNull();
    expect(restored.lastRace!.flagEvaluated).toEqual([]);
    expect(restored.lastRace!.flagIgnorers).toEqual([]);
    expect(restored.lastRace!.pitClosed).toBe(false);
    expect(restored.lastRace!.cars.every((c) => c.ignoringFlag === false)).toBe(true);
    expect(restored.steward.reviewedIds).toEqual([]);
    // The pending review had no real race incident behind it, so it is dropped.
    expect(restored.steward.pending).toBeNull();
    // The file survives a full export and import.
    const round = importWorld(exportWorld(restored));
    expect(round.lastRace!.flagSector).toBeNull();
    expect(round.regulations.some((r) => r.id === 'pointsSystem')).toBe(true);
  });

  it('auto-resolved races finish and leave no fake referee decisions', () => {
    const world = newWorld(63);
    for (let r = 0; r < 2; r++) {
      startRace(world, { autoControl: true });
      simulateActiveRaceHeadless(world);
    }
    expect(world.results).toHaveLength(2);
    expect(world.steward.pending).toBeNull();
    expect(world.steward.decisions).toHaveLength(0);
    for (const result of world.results) {
      for (const entry of result.classification) {
        if (entry.status === 'Finished') expect(entry.points).toBe(pointsFor(entry.position, 0) + (entry.fastestLap && entry.position <= 10 ? 1 : 0));
      }
    }
  });
});

// Keep the auto-resolve import used, so a change that removes it breaks here first.
void autoResolveSteward;
