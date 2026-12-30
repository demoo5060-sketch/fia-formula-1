import { describe, expect, it } from 'vitest';
import { advanceSeason, computeStandings, createWorld } from '../src/engine/world';
import { startRace, stepRace, simulateActiveRaceHeadless, timingTower } from '../src/engine/race';
import { importWorld, exportWorld } from '../src/engine/save';
import type { IncidentType, RaceIncident, RaceState, StewardOffence, World } from '../src/engine/types';
import {
  decideStewardCall,
  emptyStewardState,
  HEAVY_PENALTIES,
  PENALTY_LABELS,
  QUICK_PENALTIES,
  repeatOffenders,
  reviewRaceIncident,
  RULEBOOK,
  ruleFor,
} from '../src/engine/stewards';

function newRace(seed = 4242) {
  const world = createWorld({ mode: 'career', preset: 'fictional', seed, races: 4, presidentName: 'Adam' });
  const race = startRace(world, { autoControl: false });
  return { world, race };
}

/**
 * Add a real race incident to the race, then send it to the referee. The referee
 * has no incident generator of its own: every review comes from a race incident.
 */
const SPAWN_TYPE: Record<StewardOffence, [IncidentType, RaceIncident['severity']]> = {
  contact: ['collision', 'high'],
  'track-limits': ['track-limits', 'low'],
  'unsafe-release': ['unsafe-release', 'medium'],
  blocking: ['collision', 'medium'],
  'jump-start': ['collision', 'low'],
  'yellow-flag': ['yellow-flag', 'high'],
  'blue-flag': ['collision', 'low'],
};
let spawnCount = 0;

function spawn(world: World, race: RaceState, offence: StewardOffence) {
  const [type, severity] = SPAWN_TYPE[offence];
  spawnCount += 1;
  const twoCars = type === 'collision' || type === 'unsafe-release';
  const ri: RaceIncident = {
    id: `inc-test-${spawnCount}`,
    t: race.elapsed,
    lap: Math.min(race.lap, race.totalLaps),
    type,
    cars: race.cars.slice(0, twoCars ? 2 : 1).map((c) => c.driverId),
    frac: 0.42,
    lat: 1.2,
    description: `Recorded ${type} test event on lap ${Math.min(race.lap, race.totalLaps)} at turn 4.`,
    severity,
    recommended: 'Review the event.',
    handled: false,
    caseId: null,
  };
  race.incidents.unshift(ri);
  const inc = reviewRaceIncident(world, race, ri.id);
  expect(inc).not.toBeNull();
  return inc!;
}

describe('steward rulebook', () => {
  it('lists every offence with a usual penalty the rulebook accepts', () => {
    expect(RULEBOOK.length).toBe(7);
    for (const rule of RULEBOOK) {
      expect(rule.reasonable).toContain(rule.usual);
      expect(PENALTY_LABELS[rule.usual].length).toBeGreaterThan(3);
      expect(rule.rule.length).toBeGreaterThan(10);
    }
    expect(RULEBOOK.map((r) => r.id)).toEqual([
      'contact',
      'track-limits',
      'unsafe-release',
      'blocking',
      'jump-start',
      'yellow-flag',
      'blue-flag',
    ]);
    for (const p of [...QUICK_PENALTIES, ...HEAVY_PENALTIES]) expect(PENALTY_LABELS[p]).toBeTruthy();
  });
});

describe('steward incidents', () => {
  it('pauses the race until the player makes the call', () => {
    const { world, race } = newRace();
    stepRace(world, 100);
    spawn(world, race, 'contact');
    expect(world.steward.pending).not.toBeNull();
    const elapsed = race.elapsed;
    const distance = race.cars[0].distance;
    stepRace(world, 120);
    stepRace(world, 120);
    expect(race.elapsed).toBe(elapsed);
    expect(race.cars[0].distance).toBe(distance);
    expect(world.steward.pending?.offence).toBe('contact');
  });

  it('does not stack a second incident while one is pending', () => {
    const { world, race } = newRace(77);
    spawn(world, race, 'track-limits');
    const first = world.steward.pending!.id;
    world.steward.nextLap = 1;
    for (let i = 0; i < 40; i++) stepRace(world, 120);
    expect(world.steward.pending!.id).toBe(first);
  });

  it('applies the time penalty at once and resumes the race', () => {
    const { world, race } = newRace(999);
    const inc = spawn(world, race, 'contact');
    const car = race.cars.find((c) => c.driverId === inc.culpritId)!;
    const before = world.reputation;
    const res = decideStewardCall(world, 'penalty', '5s');
    expect(res.ok).toBe(true);
    expect(res.decision?.verdict).toBe('correct');
    expect(car.penaltySeconds).toBe(5);
    expect(car.penaltyNotes).toContain('+5s');
    expect(world.steward.pending).toBeNull();
    expect(world.reputation).toBeGreaterThan(before);
    expect(race.penaltiesIssued.some((p) => p.includes('5 second'))).toBe(true);
    const rows = timingTower(world);
    expect(rows.find((r) => r.driverId === inc.culpritId)?.notes).toContain('+5s');
    const elapsed = race.elapsed;
    stepRace(world, 120);
    expect(race.elapsed).toBeGreaterThan(elapsed);
  });

  it('lets a light offence go for free', () => {
    const { world, race } = newRace(31337);
    spawn(world, race, 'track-limits');
    const before = world.reputation;
    const res = decideStewardCall(world, 'let-go');
    expect(res.decision?.verdict).toBe('correct');
    expect(world.reputation).toBeGreaterThan(before);
    expect(world.steward.correct).toBe(1);
    expect(world.steward.wrong).toBe(0);
  });

  it('marks a wrong call, costs reputation and brings a team complaint', () => {
    const { world, race } = newRace(555);
    spawn(world, race, 'contact');
    const before = world.reputation;
    const newsBefore = world.news.length;
    const res = decideStewardCall(world, 'let-go');
    expect(res.decision?.verdict).toBe('wrong');
    expect(world.reputation).toBeLessThan(before);
    expect(world.steward.wrong).toBe(1);
    expect(world.steward.complaints).toBe(1);
    expect(world.news.length).toBeGreaterThan(newsBefore);
    expect(world.news[0].title).toContain('complains');
  });

  it('flags the same offence when it gets different penalties', () => {
    const { world, race } = newRace(2024);
    spawn(world, race, 'track-limits');
    const firstRes = decideStewardCall(world, 'penalty', 'warning');
    expect(firstRes.decision?.inconsistent).toBe(false);
    spawn(world, race, 'track-limits');
    const secondRes = decideStewardCall(world, 'penalty', '5s');
    expect(secondRes.decision?.inconsistent).toBe(true);
    expect(ruleFor('track-limits').reasonable).toContain('5s');
  });

  it('counts a repeat offender and notes it in the log', () => {
    const { world, race } = newRace(8080);
    const driverId = world.drivers[2].id;
    for (let i = 0; i < 3; i++) {
      const inc = spawn(world, race, 'contact');
      world.steward.pending!.culpritId = driverId;
      world.steward.pending!.id = inc.id;
      decideStewardCall(world, 'penalty', '5s');
    }
    const last = world.steward.decisions[0];
    expect(last.culpritId).toBe(driverId);
    expect(last.repeat).toBe(3);
    const repeat = repeatOffenders(world);
    expect(repeat[0].driverId).toBe(driverId);
    expect(repeat[0].count).toBe(3);
  });

  it('opens an investigation and defers the call', () => {
    const { world, race } = newRace(1212);
    spawn(world, race, 'contact');
    const res = decideStewardCall(world, 'investigate');
    expect(res.decision?.verdict).toBe('deferred');
    expect(world.steward.pending).toBeNull();
    expect(world.cases.length).toBe(1);
    expect(world.cases[0].status).toBe('open');
  });

  it('keeps the stewards state with the saved world', () => {
    const { world, race } = newRace(6161);
    spawn(world, race, 'yellow-flag');
    decideStewardCall(world, 'penalty', '10s');
    const restored = importWorld(exportWorld(world));
    expect(restored.steward.decisions).toHaveLength(1);
    expect(restored.steward.decisions[0].penalty).toBe('10s');
    expect(restored.steward.correct).toBe(1);
    const stripped = JSON.parse(exportWorld(world));
    delete stripped.steward;
    const migrated = importWorld(JSON.stringify(stripped));
    expect(migrated.steward.decisions).toEqual([]);
    expect(migrated.steward.pending).toBeNull();
    expect(emptyStewardState().nextLap).toBe(3);
  });

  it('resolves pending incidents during an AI-only race and finishes', () => {
    const { world, race } = newRace(4321);
    spawn(world, race, 'contact');
    const result = simulateActiveRaceHeadless(world);
    expect(result).not.toBeNull();
    expect(world.steward.pending).toBeNull();
    expect(race.finalized).toBe(true);
  });

  it('keeps automatic calls out of the fairness record', () => {
    const { world, race } = newRace(4321);
    spawn(world, race, 'contact');
    const reputation = world.reputation;
    simulateActiveRaceHeadless(world);
    expect(world.steward.decisions).toHaveLength(0);
    expect(world.steward.correct).toBe(0);
    expect(world.steward.wrong).toBe(0);
    expect(world.steward.complaints).toBe(0);
    expect(world.steward.pressure).toBe(0);
    expect(world.reputation).toBeGreaterThan(reputation - 1);
  });
});

describe('steward penalties bite', () => {
  it('takes a points deduction off the championship standings', () => {
    const { world, race } = newRace(5150);
    simulateActiveRaceHeadless(world);
    const next = startRace(world, { autoControl: false });
    const leader = computeStandings(world)[0];
    expect(leader.points).toBeGreaterThan(2);
    const inc = spawn(world, next, 'yellow-flag');
    world.steward.pending!.culpritId = leader.driverId;
    world.steward.pending!.id = inc.id;
    const res = decideStewardCall(world, 'penalty', 'points');
    expect(res.decision?.verdict).toBe('correct');
    const after = computeStandings(world).find((r) => r.driverId === leader.driverId)!;
    expect(after.points).toBe(leader.points - 2);
    expect(world.pointDeductions[leader.driverId]).toBe(2);
    expect(race.finalized).toBe(true);
  });

  it('allows a disqualification as a correct call for a severe offence', () => {
    const { world, race } = newRace(6162);
    spawn(world, race, 'yellow-flag');
    expect(world.steward.pending?.severity).toBe('high');
    const res = decideStewardCall(world, 'penalty', 'dsq');
    expect(res.decision?.verdict).toBe('correct');
    expect(world.steward.correct).toBe(1);
    expect(race.cars.find((c) => c.status === 'dsq')).toBeTruthy();
  });

  it('still marks a harsh call wrong on a light offence', () => {
    const { world, race } = newRace(6163);
    spawn(world, race, 'track-limits');
    const res = decideStewardCall(world, 'penalty', 'dsq');
    expect(res.decision?.verdict).toBe('wrong');
  });
});

describe('season review', () => {
  it('advances to a clean second season with its own standings', () => {
    const world = createWorld({ mode: 'career', preset: 'fictional', seed: 9090, races: 3, presidentName: 'Adam' });
    for (let i = 0; i < 3; i++) {
      startRace(world, { autoControl: true });
      simulateActiveRaceHeadless(world);
    }
    expect(world.seasonComplete).toBe(true);
    const year = world.year;
    expect(world.archive).toHaveLength(0);
    const advanced = advanceSeason(world);
    expect(advanced.ok).toBe(true);
    expect(world.year).toBe(year + 1);
    expect(world.seasonComplete).toBe(false);
    expect(world.pointDeductions).toEqual({});
    expect(world.archive.find((a) => a.year === year)).toBeTruthy();
    expect(world.archive.find((a) => a.year === world.year)).toBeUndefined();
    expect(computeStandings(world).every((r) => r.points === 0)).toBe(true);
    expect(world.calendar.every((r) => !('sprint' in r))).toBe(true);
    expect(world.regulations.some((r) => r.id === 'sprintRaces')).toBe(false);
  });
});
