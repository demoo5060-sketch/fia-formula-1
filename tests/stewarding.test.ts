import { describe, expect, it } from 'vitest';
import { createWorld, decideCase, openCase } from '../src/engine/world';
import { runStewardDepartment, decideIncident, setCareerRole, buildEvidence, recommendPenalty, pendingForPlayer } from '../src/engine/stewarding';
import { OFFENCE_GUIDE, PLAYER_DECIDES_ROLES, createStewardDept, rankFor } from '../src/engine/steward-dept';
import { simulateActiveRaceHeadless, startRace } from '../src/engine/race';
import { exportWorld, importWorld, migrateWorld } from '../src/engine/save';
import type { DeptIncident, RaceIncident, World } from '../src/engine/types';

function newWorld(seed = 8181): World {
  return createWorld({ mode: 'career', preset: 'fictional', seed, races: 4, presidentName: 'Adam' });
}

function runOneRace(world: World): void {
  startRace(world, { autoControl: true });
  simulateActiveRaceHeadless(world);
}

function injectIncident(world: World, overrides: Partial<RaceIncident> = {}): void {
  const race = world.lastRace!;
  // Use a car with a classification time, so the penalty has a real race time to change.
  const result = world.results[world.results.length - 1];
  const finisher = result?.classification.find((e) => e.status === 'Finished' && e.time != null);
  const driver = (finisher ? world.drivers.find((d) => d.id === finisher.driverId) : world.drivers.find((d) => !d.retired))!;
  race.incidents.push({
    id: `test-${race.incidents.length}`,
    t: race.elapsed,
    lap: 12,
    type: 'collision',
    cars: [driver.id],
    frac: 0.4,
    lat: 0,
    description: `Test contact involving ${driver.name}.`,
    severity: 'medium',
    recommended: '5s',
    handled: false,
    caseId: null,
    ...overrides,
  });
}

describe('stewarding department', () => {
  it('has ten agents with a job, a rank and an authority', () => {
    const world = newWorld();
    const dept = world.stewardDept;
    expect(dept.agents).toHaveLength(10);
    const roles = dept.agents.map((a) => a.role);
    expect(roles.some((r) => r.includes('Chief Steward'))).toBe(true);
    expect(roles.filter((r) => /^Steward [1-4]/.test(r))).toHaveLength(4);
    for (const agent of dept.agents) {
      expect(agent.name.length).toBeGreaterThan(2);
      expect(agent.authority.length).toBeGreaterThan(20);
      expect(agent.rank.length).toBeGreaterThan(2);
      expect(agent.skill).toBeGreaterThan(50);
    }
    const ids = dept.agents.map((a) => a.id);
    expect(new Set(ids).size).toBe(10);
  });

  it('reads evidence from the race and names what is missing', () => {
    const world = newWorld();
    runOneRace(world);
    const race = world.lastRace!;
    const driver = world.drivers.find((d) => !d.retired)!;
    const evidence = buildEvidence(world, race, driver.id, 12, 'medium');
    expect(evidence).toHaveLength(9);
    expect(evidence.find((e) => e.source === 'timing')!.available).toBe(true);
    expect(evidence.find((e) => e.source === 'race-control')!.available).toBe(true);
    const limited = buildEvidence(world, race, 'no-such-driver', 12, 'medium');
    const onboard = limited.find((e) => e.source === 'onboard')!;
    expect(onboard.available).toBe(false);
    expect(onboard.detail).toContain('does not record onboard video');
    expect(limited.find((e) => e.source === 'timing')!.available).toBe(false);
    expect(limited.find((e) => e.source === 'positioning')!.available).toBe(false);
    expect(limited.find((e) => e.source === 'speed')!.available).toBe(false);
    expect(buildEvidence(world, race, driver.id, 12, 'medium').length).toBe(9);
  });

  it('marks only sources that a real race field backs as available', () => {
    const world = newWorld();
    runOneRace(world);
    const race = world.lastRace!;
    const driver = world.drivers.find((d) => !d.retired)!;
    const evidence = buildEvidence(world, race, driver.id, 12, 'high');
    const by = (s: string) => evidence.find((e) => e.source === s)!;
    // The game stores no video, radio audio or throttle trace.
    for (const s of ['onboard', 'external', 'driver-radio', 'team-radio', 'telemetry']) {
      expect(by(s).available).toBe(false);
      expect(by(s).detail.toLowerCase()).toMatch(/does not record|stores no/);
    }
    expect(by('speed').available).toBe(true);
    expect(by('positioning').available).toBe(true);
    expect(by('timing').available).toBe(true);
    expect(by('race-control').available).toBe(true);
    expect(by('timing').detail).toContain('Official timing');
    expect(by('speed').detail).toContain('average speed');
  });

  it('applies the guideline when at least three real records exist, else a warning', () => {
    const world = newWorld();
    runOneRace(world);
    const race = world.lastRace!;
    const driver = world.drivers.find((d) => !d.retired)!;
    const evidence = buildEvidence(world, race, driver.id, 10, 'high');
    expect(evidence.filter((e) => e.available).length).toBeGreaterThanOrEqual(3);
    expect(recommendPenalty(world, 'causing-collision', 'high', evidence, driver.id)).toBe(OFFENCE_GUIDE['causing-collision'].severe);
    const thin = evidence.map((e, i) => ({ ...e, available: i < 2 }));
    expect(recommendPenalty(world, 'causing-collision', 'high', thin, driver.id)).toBe('warning');
  });

  it('opens an investigation and publishes a decision after a race', () => {
    const world = newWorld();
    runOneRace(world);
    injectIncident(world);
    const before = world.stewardDept.incidents.length;
    const res = runStewardDepartment(world, world.lastRace!, world.results[0]);
    expect(res.created).toBe(1);
    expect(res.published).toBe(1);
    expect(world.stewardDept.incidents.length).toBe(before + 1);
    const inc = world.stewardDept.incidents[0];
    expect(inc.status).toBe('decided');
    expect(inc.penalty).toBe(inc.recommended);
    expect(inc.reportedToRaceControl).toBe(true);
    const doc = world.stewardDept.documents.find((d) => d.incidentId === inc.id)!;
    expect(doc).toBeTruthy();
    expect(doc.number).toContain(String(world.year));
    expect(doc.grandPrix).toBe(world.lastRace!.circuit.name);
    expect(doc.driver).toBe(world.drivers.find((d) => d.id === inc.driverId)!.name);
    expect(doc.evidenceReviewed.length).toBeGreaterThan(0);
    expect(doc.regulations[0]).toContain('Game rulebook (model)');
    expect(doc.decision.length).toBeGreaterThan(10);
    expect(doc.decidedBy).toContain('Chief Steward');
    // Missing sources are listed as limits, and invented ones are not claimed as reviewed.
    expect(doc.evidenceLimits.length).toBeGreaterThan(0);
    expect(doc.evidenceLimits.join(' ').toLowerCase()).toContain('does not record');
    expect(doc.evidenceReviewed.join(' ')).not.toContain('Onboard camera');
    expect(doc.evidenceReviewed.join(' ')).not.toContain('Team radio');
  });

  it('applies the penalty to the championship', () => {
    const world = newWorld();
    runOneRace(world);
    injectIncident(world, { type: 'track-limits', severity: 'high', description: 'Test track limits.' });
    runStewardDepartment(world, world.lastRace!, world.results[0]);
    const inc = world.stewardDept.incidents[0];
    expect(inc.offence).toBe('track-limits');
    expect(inc.penalty).toBe('5s');
    // The time goes onto this round's classification, not onto the next race.
    const entry = world.results[0].classification.find((e) => e.driverId === inc.driverId)!;
    expect(entry.penaltySeconds).toBeGreaterThanOrEqual(5);
    expect(world.timePenalties[inc.driverId]).toBeUndefined();
    expect(world.drivers.find((d) => d.id === inc.driverId)!.penaltyPoints).toBeGreaterThan(0);
  });

  it('does not investigate the same incident twice', () => {
    const world = newWorld();
    runOneRace(world);
    injectIncident(world);
    runStewardDepartment(world, world.lastRace!, world.results[0]);
    const docs = world.stewardDept.documents.length;
    const res = runStewardDepartment(world, world.lastRace!, world.results[0]);
    expect(res.created).toBe(0);
    expect(world.stewardDept.documents.length).toBe(docs);
  });

  it('lets the player decide when the player holds a steward role', () => {
    const world = newWorld();
    expect(PLAYER_DECIDES_ROLES).toContain('Chief Steward');
    setCareerRole(world, 'Chief Steward');
    expect(world.stewardDept.career.role).toBe('Chief Steward');
    runOneRace(world);
    injectIncident(world);
    const res = runStewardDepartment(world, world.lastRace!, world.results[0]);
    expect(res.awaiting).toBe(1);
    const inc = pendingForPlayer(world)[0];
    expect(inc).toBeTruthy();
    const entry = world.results[0].classification.find((e) => e.driverId === inc.driverId)!;
    const timeBefore = entry.time!;
    expect(inc.status).toBe('awaiting-player');
    expect(inc.penalty).toBeNull();
    expect(world.stewardDept.documents.some((d) => d.incidentId === inc.id)).toBe(false);
    const call = decideIncident(world, inc.id, '5s');
    expect(call.ok).toBe(true);
    expect(inc.status).toBe('decided');
    expect(inc.penalty).toBe('5s');
    expect(inc.decidedBy).toBe('Chief Steward');
    expect(entry.penaltySeconds).toBe(5);
    expect(entry.time).toBeCloseTo(timeBefore + 5, 2);
    expect(pendingForPlayer(world).some((i) => i.id === inc.id)).toBe(false);
  });

  it('runs on its own when the player is the President', () => {
    const world = newWorld();
    expect(world.stewardDept.career.role).toBe('FIA President');
    runOneRace(world);
    injectIncident(world);
    const res = runStewardDepartment(world, world.lastRace!, world.results[0]);
    expect(res.published).toBe(1);
    expect(res.awaiting).toBe(0);
  });

  it('gives a recommendation from the guideline, not a random roll', () => {
    const world = newWorld();
    runOneRace(world);
    const race = world.lastRace!;
    const driver = world.drivers.find((d) => !d.retired)!;
    const evidence = buildEvidence(world, race, driver.id, 10, 'high');
    const high = recommendPenalty(world, 'causing-collision', 'high', evidence, driver.id);
    const light = recommendPenalty(world, 'causing-collision', 'low', evidence, driver.id);
    expect(high).toBe(OFFENCE_GUIDE['causing-collision'].severe);
    expect(light).toBe(OFFENCE_GUIDE['causing-collision'].light);
    expect(recommendPenalty(world, 'causing-collision', 'high', evidence, driver.id)).toBe(high);
  });

  it('records agent activity and a performance review', () => {
    const world = newWorld();
    setCareerRole(world, 'Chief Steward');
    runOneRace(world);
    for (let i = 0; i < 5; i++) {
      injectIncident(world, { description: `Test contact number ${i}.` });
      runStewardDepartment(world, world.lastRace!, world.results[0]);
      const inc = pendingForPlayer(world)[0];
      decideIncident(world, inc.id, i === 0 ? 'nfa' : '5s');
    }
    const dept = world.stewardDept;
    expect(dept.career.decided).toBe(5);
    expect(dept.career.reviews).toHaveLength(1);
    expect(dept.career.rank).toBe(rankFor('Chief Steward', 5));
    const decision = dept.agents.find((a) => a.id === 'decision')!;
    expect(decision.signed).toBeGreaterThan(0);
    expect(decision.cases).toBeGreaterThan(0);
    expect(decision.history.length).toBeGreaterThan(0);
    const investigation = dept.agents.find((a) => a.id === 'investigation')!;
    expect(investigation.cases).toBeGreaterThan(0);
    // Every fifth case records a review and changes merit, so the numbers are real.
    const evidenceAgent = dept.agents.find((a) => a.id === 'evidence')!;
    expect(evidenceAgent.cases).toBeGreaterThanOrEqual(5);
    expect(evidenceAgent.reviews).toBeGreaterThan(0);
    expect(evidenceAgent.merit).not.toBe(70);
    expect(dept.agents.find((a) => a.id === 'decision')!.reviews).toBeGreaterThan(0);
  });

  it('documents the referee calls made during a race', () => {
    const world = newWorld();
    runOneRace(world);
    // Create one referee decision by hand, as the race view would.
    world.steward.decisions.unshift({
      id: 'sdec-test',
      year: world.year,
      round: world.lastRace!.round,
      circuitName: world.lastRace!.circuit.name,
      lap: 5,
      offence: 'contact',
      culpritId: world.drivers[0].id,
      otherId: null,
      call: 'penalty',
      penalty: '5s',
      verdict: 'correct',
      expected: '5s',
      inconsistent: false,
      repeat: 0,
      appeal: 'none',
      result: 'Five seconds added.',
      reputationDelta: 0.3,
      note: 'Correct call.',
      at: Date.now(),
    });
    runStewardDepartment(world, world.lastRace!, world.results[0]);
    const doc = world.stewardDept.documents.find((d) => d.incidentId === 'sdec-test')!;
    expect(doc).toBeTruthy();
    expect(doc.decision).toContain('5-second');
    expect(doc.decidedBy).toContain('race referee');
    expect(doc.evidenceLimits.length).toBeGreaterThan(0);
    expect(doc.evidenceReviewed.join(' ')).not.toContain('Onboard camera');
  });
});

describe('review 3 fixes', () => {
  it('never reports more completed laps than the race distance', () => {
    const world = newWorld();
    runOneRace(world);
    const race = world.lastRace!;
    const finishedCar = race.cars.find((c) => c.status === 'finished')!;
    expect(finishedCar.lap).toBeGreaterThan(race.totalLaps);
    const evidence = buildEvidence(world, race, finishedCar.driverId, race.totalLaps, 'medium');
    const timing = evidence.find((e) => e.source === 'timing')!;
    expect(timing.detail).toContain(`${race.totalLaps} of ${race.totalLaps} laps completed`);
    expect(timing.detail).not.toContain(`${race.totalLaps + 1} lap`);
    const extra = buildEvidence(world, race, finishedCar.driverId, race.totalLaps + 4, 'medium');
    for (const item of extra) {
      expect(item.detail).not.toContain(`lap ${race.totalLaps + 4}`);
      expect(item.detail).not.toContain(`${race.totalLaps + 4} of`);
    }
  });

  it('writes the no-further-action decision line once', () => {
    const world = newWorld();
    setCareerRole(world, 'Chief Steward');
    runOneRace(world);
    injectIncident(world);
    runStewardDepartment(world, world.lastRace!, world.results[0]);
    const inc = pendingForPlayer(world)[0];
    const res = decideIncident(world, inc.id, 'nfa');
    expect(res.ok).toBe(true);
    const doc = world.stewardDept.documents.find((d) => d.incidentId === inc.id)!;
    expect(doc.decision).toBe('No further action. The incident is closed.');
    expect(doc.decision.match(/no further action/gi)?.length).toBe(1);
    expect(res.message.match(/no further action/gi)?.length).toBe(1);
  });

  it('writes a referee let-go decision line once', () => {
    const world = newWorld();
    runOneRace(world);
    world.steward.decisions.unshift({
      id: 'sdec-letgo',
      year: world.year,
      round: world.lastRace!.round,
      circuitName: world.lastRace!.circuit.name,
      lap: 4,
      offence: 'contact',
      culpritId: world.drivers[0].id,
      otherId: null,
      call: 'let-go',
      penalty: null,
      verdict: 'correct',
      expected: null,
      inconsistent: false,
      repeat: 0,
      appeal: 'none',
      result: 'Racing incident. No further action.',
      reputationDelta: 0.3,
      note: 'Correct call.',
      at: Date.now(),
    });
    runStewardDepartment(world, world.lastRace!, world.results[0]);
    const doc = world.stewardDept.documents.find((d) => d.incidentId === 'sdec-letgo')!;
    expect(doc).toBeTruthy();
    expect(doc.decision).toBe('Racing incident. No further action.');
    expect(doc.decision.match(/no further action/gi)?.length).toBe(1);
  });

  it('puts a pending DSQ car at the bottom and saves the car as DSQ', () => {
    const world = newWorld();
    const driver = world.drivers[0];
    world.pendingDsq.push({
      driverId: driver.id,
      teamId: driver.teamId,
      caseId: 'case-test',
      year: world.year,
      round: world.calendar[world.raceIndex].round,
    });
    runOneRace(world);
    const result = world.results[0];
    const entry = result.classification.find((e) => e.driverId === driver.id)!;
    expect(entry.dsq).toBe(true);
    expect(entry.status).toBe('DSQ');
    expect(entry.points).toBe(0);
    expect(result.classification[result.classification.length - 1].driverId).toBe(driver.id);
    expect(entry.position).toBe(result.classification.length);
    result.classification.forEach((e, i) => expect(e.position).toBe(i + 1));
    const firstDsq = result.classification.findIndex((e) => e.dsq);
    expect(result.classification.slice(firstDsq).every((e) => e.dsq)).toBe(true);
    expect(world.lastRace!.cars.find((c) => c.driverId === driver.id)!.status).toBe('dsq');
    const loaded = importWorld(exportWorld(world));
    const lr = loaded.results[0];
    expect(lr.classification[lr.classification.length - 1].driverId).toBe(driver.id);
    expect(lr.classification[lr.classification.length - 1].status).toBe('DSQ');
    expect(loaded.lastRace!.cars.find((c) => c.driverId === driver.id)!.status).toBe('dsq');
  });

  it('moves a post-race DSQ below every classified car and updates the saved race', () => {
    const world = newWorld();
    runOneRace(world);
    const result = world.results[0];
    const winner = result.classification[0];
    const runnerUp = result.classification[1];
    const c = openCase(world, { type: 'technical', driverIds: [winner.driverId], description: 'Test scrutineering.' });
    expect(decideCase(world, c.id, 'dsq').ok).toBe(true);
    const dsqEntry = result.classification.find((e) => e.driverId === winner.driverId)!;
    expect(dsqEntry.dsq).toBe(true);
    expect(dsqEntry.status).toBe('DSQ');
    expect(dsqEntry.position).toBe(result.classification.length);
    expect(result.classification[result.classification.length - 1].driverId).toBe(winner.driverId);
    expect(result.classification[0].driverId).toBe(runnerUp.driverId);
    expect(result.classification[0].position).toBe(1);
    expect(result.classification[0].points).toBeGreaterThanOrEqual(25);
    result.classification.forEach((e, i) => expect(e.position).toBe(i + 1));
    expect(world.lastRace!.cars.find((car) => car.driverId === winner.driverId)!.status).toBe('dsq');
    const loaded = importWorld(exportWorld(world));
    const lr = loaded.results[0];
    expect(lr.classification[lr.classification.length - 1].driverId).toBe(winner.driverId);
    expect(lr.classification[lr.classification.length - 1].status).toBe('DSQ');
    expect(loaded.lastRace!.cars.find((car) => car.driverId === winner.driverId)!.status).toBe('dsq');
    expect(loaded.results[0].classification[0].driverId).toBe(runnerUp.driverId);
  });
});

describe('stewarding saves', () => {
  it('keeps the department in a save file', () => {
    const world = newWorld();
    runOneRace(world);
    injectIncident(world);
    runStewardDepartment(world, world.lastRace!, world.results[0]);
    const loaded = importWorld(exportWorld(world));
    expect(loaded.stewardDept.agents).toHaveLength(10);
    expect(loaded.stewardDept.incidents.length).toBe(world.stewardDept.incidents.length);
    expect(loaded.stewardDept.documents.length).toBe(world.stewardDept.documents.length);
  });

  it('gives an older save a working department', () => {
    const world = newWorld();
    delete (world as Partial<World>).stewardDept;
    const migrated = migrateWorld(world);
    expect(migrated.stewardDept.agents).toHaveLength(10);
    expect(migrated.stewardDept.career.role).toBe('FIA President');
    expect(createStewardDept().stats.published).toBe(0);
  });
});
