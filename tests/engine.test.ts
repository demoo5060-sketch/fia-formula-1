import { describe, expect, it } from 'vitest';
import { createWorld, prepareWeekend, setRegulation, openCase, decideCase, computeStandings, computeTeamStandings, advanceSeason, candidatesFor, hireStaff, setDeptBudget, countOpenCases } from '../src/engine/world';
import { startRace, stepRace, setRaceFlag, restartRace, finalizeRace, simulateRaceHeadless, racePenalty, timingTower } from '../src/engine/race';
import { exportWorld, importWorld, loadSaveIndex } from '../src/engine/save';
import { createScenario } from '../src/engine/scenarios';
import { autoResolveSteward } from '../src/engine/stewards';

function newWorld(seed = 12345) {
  return createWorld({ mode: 'career', preset: 'fictional', seed, races: 12, presidentName: 'Adam' });
}

function runRound(world: ReturnType<typeof newWorld>) {
  prepareWeekend(world);
  const result = simulateRaceHeadless(world);
  expect(result).not.toBeNull();
  return result!;
}

describe('world creation', () => {
  it('creates ten departments, a full grid and a calendar', () => {
    const world = newWorld();
    expect(world.departments).toHaveLength(10);
    expect(world.teams).toHaveLength(10);
    expect(world.drivers).toHaveLength(20);
    expect(world.calendar).toHaveLength(12);
    expect(world.regulations.length).toBeGreaterThanOrEqual(9);
    expect(world.regulations.some((r) => r.id === 'sprintRaces')).toBe(false);
    for (const team of world.teams) {
      expect(team.driverIds).toHaveLength(2);
    }
    expect(world.departments.map((d) => d.id)).toContain('racecontrol');
    expect(world.departments.map((d) => d.id)).toContain('stewards');
  });

  it('creates a full grid for every preset and field size', () => {
    for (const preset of ['fictional', 'real-inspired'] as const) {
      for (const teams of [6, 10]) {
        const world = createWorld({ mode: 'custom', preset, seed: 77, teamCount: teams, races: 5 });
        expect(world.teams).toHaveLength(teams);
        expect(world.drivers.filter((d) => !d.retired)).toHaveLength(teams * 2);
        expect(world.calendar).toHaveLength(5);
      }
    }
  });
});

describe('race simulation', () => {
  it('runs a complete race and produces a valid official result', () => {
    const world = newWorld(2468);
    const result = runRound(world);
    const entries = result.classification;
    expect(entries.length).toBe(20);
    expect(entries[0].position).toBe(1);
    expect(entries[0].points).toBeGreaterThanOrEqual(25);
    expect(world.results).toHaveLength(1);
    expect(world.raceIndex).toBe(1);
    expect(world.lastRace?.finalized).toBe(true);
    const standings = computeStandings(world);
    expect(standings[0].points).toBeGreaterThanOrEqual(25);
    const teams = computeTeamStandings(world);
    expect(teams.reduce((s, t) => s + t.points, 0)).toBeGreaterThan(0);
    expect(world.news.length).toBeGreaterThan(2);
    // Every result row maps to a real driver.
    for (const entry of entries) {
      expect(world.drivers.some((d) => d.id === entry.driverId)).toBe(true);
    }
  });

  it('freezes the session under a red flag and restarts behind the safety car', () => {
    const world = newWorld(999);
    const race = startRace(world, { autoControl: false });
    stepRace(world, 100);
    const car = race.cars[0];
    const distance = car.distance;
    setRaceFlag(world, 'red', 'RED FLAG: barrier damage.');
    expect(race.status).toBe('suspended');
    stepRace(world, 500);
    expect(car.distance).toBe(distance);
    restartRace(world);
    expect(race.status).toBe('running');
    expect(race.flag).toBe('sc');
    stepRace(world, 100);
    expect(car.distance).toBeGreaterThan(distance);
  });

  it('applies a time penalty to the classification', () => {
    const world = newWorld(555);
    const race = startRace(world, { autoControl: true });
    const leader = race.cars.find((c) => c.grid === 1)!;
    const msg = racePenalty(world, leader.driverId, '10s');
    expect(msg).toContain('10s');
    expect(leader.penaltySeconds).toBe(10);
    race.speed = 20;
    let guard = 0;
    while (!race.finalized && guard++ < 5000) {
      if (world.steward.pending) autoResolveSteward(world);
      stepRace(world, 100);
      if (!race.cars.some((c) => c.status === 'running')) break;
    }
    const result = finalizeRace(world);
    expect(result).not.toBeNull();
    const entry = result!.classification.find((c) => c.driverId === leader.driverId)!;
    // The 10 s from Race Control is there. If the leader was also in a real reviewed incident,
    // the referee adds its usual call, so the total can be higher in steps of 5 s.
    expect(entry.penaltySeconds).toBeGreaterThanOrEqual(10);
    expect((entry.penaltySeconds - 10) % 5).toBe(0);
    expect(world.decisions.some((d) => d.title.includes('Race Control penalty'))).toBe(true);
  });

  it('produces a live timing tower with gaps and tyre data', () => {
    const world = newWorld(31337);
    const race = startRace(world, { autoControl: false });
    race.speed = 4;
    for (let i = 0; i < 200 && !race.cars.some((c) => c.lap > 2); i++) stepRace(world, 100);
    const rows = timingTower(world);
    expect(rows).toHaveLength(20);
    expect(rows[0].gap).toBe('LEADER');
    expect(rows.every((r) => r.lastLap.length > 0)).toBe(true);
    expect(race.cars.some((c) => c.tyreWear > 0)).toBe(true);
    expect(rows.every((r) => ['soft', 'medium', 'hard', 'inter', 'wet'].includes(r.tyre))).toBe(true);
  });
});

describe('governance', () => {
  it('changes a regulation, spends reputation and records history', () => {
    const world = newWorld();
    const before = world.reputation;
    const res = setRegulation(world, 'budgetCap', 110);
    expect(res.ok).toBe(true);
    expect(world.regulations.find((r) => r.id === 'budgetCap')!.value).toBe(110);
    expect(world.reputation).toBeLessThan(before);
    expect(world.regulationHistory).toHaveLength(1);
    expect(world.news[0].title).toContain('Regulation change');
  });

  it('opens an investigation, records a decision and applies a grid penalty', () => {
    const world = newWorld();
    const driver = world.drivers[3];
    const c = openCase(world, { type: 'collision', driverIds: [driver.id], description: 'Test contact.' });
    expect(world.cases).toHaveLength(1);
    expect(c.evidence.length).toBeGreaterThan(2);
    expect(countOpenCases(world)).toBe(1);
    const res = decideCase(world, c.id, 'grid3');
    expect(res.ok).toBe(true);
    expect(world.cases[0].status).toBe('resolved');
    expect(world.gridPenalties[driver.id]).toBe(3);
    expect(world.decisions).toHaveLength(1);
    expect(driver.penaltyPoints).toBeGreaterThan(0);
  });

  it('amends the official result when a driver is disqualified', () => {
    const world = newWorld(9876);
    const result = runRound(world);
    const winner = result.classification[0];
    const c = openCase(world, { type: 'technical', driverIds: [winner.driverId], description: 'Post-race scrutineering.' });
    const pointsBefore = computeStandings(world).find((s) => s.driverId === winner.driverId)!.points;
    const res = decideCase(world, c.id, 'dsq');
    expect(res.ok).toBe(true);
    const updated = world.results[0].classification.find((e) => e.driverId === winner.driverId)!;
    expect(updated.dsq).toBe(true);
    expect(updated.points).toBe(0);
    const pointsAfter = computeStandings(world).find((s) => s.driverId === winner.driverId)!.points;
    expect(pointsAfter).toBeLessThan(pointsBefore);
  });

  it('lets the president hire staff and change a department budget', () => {
    const world = newWorld();
    const dept = world.departments.find((d) => d.id === 'racecontrol')!;
    const staffBefore = dept.staff.length;
    const fundsBefore = world.fiaFunds;
    const candidates = candidatesFor(world, 'racecontrol');
    expect(candidates.length).toBe(3);
    const res = hireStaff(world, 'racecontrol', candidates[0]);
    expect(res.ok).toBe(true);
    expect(dept.staff.length).toBe(staffBefore + 1);
    expect(world.fiaFunds).toBeLessThan(fundsBefore);
    const budgetRes = setDeptBudget(world, 'racecontrol', dept.baseBudget + 4);
    expect(budgetRes.ok).toBe(true);
    expect(dept.budget).toBeCloseTo(dept.baseBudget + 4, 5);
  });
});

describe('season and persistence', () => {
  it('completes a season and advances to the next year with a full grid', () => {
    const world = newWorld(2027);
    let guard = 0;
    while (!world.seasonComplete && guard++ < 20) {
      runRound(world);
    }
    expect(world.seasonComplete).toBe(true);
    expect(world.results).toHaveLength(12);
    const championPoints = computeStandings(world)[0].points;
    expect(championPoints).toBeGreaterThan(0);
    const yearBefore = world.year;
    const res = advanceSeason(world);
    expect(res.ok).toBe(true);
    expect(world.year).toBe(yearBefore + 1);
    expect(world.archive).toHaveLength(1);
    expect(world.raceIndex).toBe(0);
    expect(world.seasonComplete).toBe(false);
    expect(world.results).toHaveLength(12);
    expect(computeStandings(world)[0].points).toBe(0);
    for (const team of world.teams) {
      const active = world.drivers.filter((d) => d.teamId === team.id && !d.retired);
      expect(active).toHaveLength(2);
    }
    expect(world.drivers.some((d) => d.rookie)).toBe(true);
  });

  it('exports and imports a world without losing state', () => {
    const world = newWorld(606);
    runRound(world);
    const json = exportWorld(world);
    const restored = importWorld(json);
    expect(restored.year).toBe(world.year);
    expect(restored.results).toHaveLength(world.results.length);
    expect(restored.teams).toHaveLength(world.teams.length);
    expect(restored.lastRace?.finalized).toBe(true);
    expect(computeStandings(restored).map((s) => s.points)).toEqual(computeStandings(world).map((s) => s.points));
  });

  it('handles the absence of localStorage gracefully', () => {
    expect(loadSaveIndex()).toEqual([]);
  });
});

describe('scenarios', () => {
  it('creates a scripted world with the expected state', () => {
    const world = createScenario('rain-chaos', 'Adam');
    expect(world.mode).toBe('scenario');
    expect(world.scenarioId).toBe('rain-chaos');
    expect(world.results.length).toBe(2);
    expect(world.raceIndex).toBe(2);
    expect(world.forcedWeather).toBeGreaterThan(0.5);
    expect(world.news.length).toBeGreaterThan(0);
  });
});
