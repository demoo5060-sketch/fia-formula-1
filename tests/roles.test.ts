import { describe, expect, it } from 'vitest';
import { createWorld, computeStandings, getDriver, recalculatePoints } from '../src/engine/world';
import { startRace, simulateActiveRaceHeadless, sectorOfFrac } from '../src/engine/race';
import {
  CHIEF_PENALTIES,
  MAJOR_PENALTIES,
  MIN_RELIABILITY_INDEX,
  MESSAGE_KIND_LABEL,
  PERMISSION_LABEL,
  ROLE_AGENT_SEEDS,
  ROLE_DEFS,
  ROLE_IDS,
  STEWARD_PENALTIES,
  can,
  permissionsOf,
  roleTitle,
} from '../src/engine/role-defs';
import {
  doRoleAction,
  inbox,
  markMessagesRead,
  nextPublishable,
  roleDashboard,
  roleAgent,
  roundKey,
  runRoleAgents,
  setActiveRole,
  setRoleMode,
  unreadCount,
} from '../src/engine/roles';
import { migrateWorld, exportWorld, importWorld } from '../src/engine/save';
import type { DeptMessage, DeptPenalty, FiaRoleId, MessageKind, RaceIncident, RolePermission, World } from '../src/engine/types';

function newWorld(seed = 5151): World {
  return createWorld({ mode: 'career', preset: 'fictional', seed, races: 5, presidentName: 'Adam' });
}

function runRace(world: World): void {
  startRace(world, { autoControl: true });
  simulateActiveRaceHeadless(world);
}

function liveRace(world: World) {
  return startRace(world, { autoControl: false });
}

function addIncident(world: World, race: NonNullable<World['lastRace']>, over: Partial<RaceIncident> & { type: RaceIncident['type'] }): RaceIncident {
  const car = race.cars.find((c) => c.status === 'running') ?? race.cars[0];
  const ri: RaceIncident = {
    id: `ri-roles-${race.incidents.length}-${over.type}`,
    t: race.elapsed,
    lap: Math.max(1, race.lap),
    cars: [car.driverId],
    frac: 0.4,
    lat: 0.8,
    description: `Recorded ${over.type} event on lap ${Math.max(1, race.lap)} at turn 4.`,
    severity: 'medium',
    recommended: 'Review the event.',
    handled: false,
    caseId: null,
    ...over,
  };
  race.incidents.unshift(ri);
  // These test records stand for incidents the referee saw and let go: no referee call is linked to them,
  // so the Stewarding Department opens its own case from the recorded incident.
  if (['collision', 'track-limits', 'yellow-flag', 'unsafe-release'].includes(ri.type)) world.steward.reviewedIds.push(ri.id);
  return ri;
}

/** A finished race with one guaranteed real case that waits for the player (career role: FIA Steward). */
function raceWithWaitingCase(world: World, extra?: (race: NonNullable<World['lastRace']>) => void) {
  world.stewardDept.career.role = 'FIA Steward';
  startRace(world, { autoControl: true });
  const race = world.lastRace!;
  const car = race.cars.find((c) => c.status === 'running')!;
  const d = getDriver(world, car.driverId);
  race.incidents.unshift({
    id: 'ri-case-1',
    t: race.elapsed,
    lap: 3,
    type: 'collision',
    cars: [car.driverId],
    frac: 0.5,
    lat: 0.8,
    description: `Recorded test contact involving ${d.name} on lap 3.`,
    severity: 'medium',
    recommended: 'Review the event.',
    handled: false,
    caseId: null,
  });
  world.steward.reviewedIds.push('ri-case-1');
  if (extra) extra(race);
  simulateActiveRaceHeadless(world);
  const inc = world.stewardDept.incidents.find((i) => i.year === world.year && i.round === race.round && i.description.includes('Recorded test contact'))!;
  return { race: world.lastRace!, inc };
}

function messagesOf(world: World, kind: MessageKind): DeptMessage[] {
  return world.roles.messages.filter((m) => m.kind === kind);
}

describe('role definitions and permissions', () => {
  it('has 15 roles, each with its own duties, permissions and a named AI agent', () => {
    expect(ROLE_DEFS).toHaveLength(15);
    expect(ROLE_IDS).toHaveLength(15);
    expect(new Set(ROLE_DEFS.map((r) => r.title)).size).toBe(15);
    for (const def of ROLE_DEFS) {
      expect(def.responsibilities.length).toBeGreaterThanOrEqual(3);
      expect(def.permissions.length).toBeGreaterThanOrEqual(1);
      expect(ROLE_AGENT_SEEDS[def.id].name.length).toBeGreaterThan(4);
      expect(ROLE_AGENT_SEEDS[def.id].authority.length).toBeGreaterThan(30);
      for (const p of def.permissions) expect(PERMISSION_LABEL[p].length).toBeGreaterThan(12);
    }
    // Every permission exists in a role and has a label.
    const all = new Set(ROLE_DEFS.flatMap((r) => r.permissions));
    for (const p of Object.keys(PERMISSION_LABEL) as RolePermission[]) expect(all.has(p)).toBe(true);
    // Every role has a distinct permission set: no role is a renamed copy of another.
    const sets = ROLE_DEFS.map((r) => [...r.permissions].sort().join('|'));
    expect(new Set(sets).size).toBe(15);
    // Every role has at least one permission no other role has.
    for (const def of ROLE_DEFS) {
      const unique = def.permissions.some((p) => ROLE_DEFS.filter((r) => r.permissions.includes(p)).length === 1);
      expect(unique, `${def.id} has no unique permission`).toBe(true);
    }
  });

  it('refuses restricted actions and writes the refusal to the action log', () => {
    const world = newWorld();
    const race = liveRace(world);
    const driverId = race.cars[0].driverId;
    const cases: [FiaRoleId, RolePermission][] = [
      ['marshal', 'steward.decide'],
      ['marshal', 'race.flag'],
      ['marshal', 'race.penalty'],
      ['timing-official', 'steward.decide'],
      ['timing-official', 'race.flag'],
      ['president', 'steward.decide'],
      ['president', 'race.flag'],
      ['president', 'race.penalty'],
      ['race-director', 'steward.decide'],
      ['chief-steward', 'race.penalty'],
      ['steward', 'race.flag'],
      ['comms-officer', 'race.penalty'],
      ['technical-delegate', 'steward.decide'],
      ['clerk', 'marshal.flag'],
      ['scrutineer', 'steward.decide'],
      ['safety-delegate', 'race.flag'],
    ];
    for (const [role, action] of cases) {
      setActiveRole(world, role);
      const before = world.roles.log.length;
      const res = doRoleAction(world, { action, driverId, quickPenalty: '5s', flag: 'red' });
      expect(res.ok, `${role} ${action}`).toBe(false);
      expect(res.message).toContain('not allowed');
      expect(res.message).toContain(roleTitle(role));
      expect(world.roles.log.length).toBe(before + 1);
      expect(world.roles.log[0].ok).toBe(false);
      expect(world.roles.log[0].role).toBe(role);
      expect(world.roles.log[0].summary).toContain('REFUSED');
    }
    // None of the refused actions changed the race.
    expect(race.flag).toBe('green');
    expect(race.status).toBe('running');
    expect(race.cars[0].penaltySeconds).toBe(0);
    expect(world.stewardDept.incidents.filter((i) => i.status === 'decided')).toHaveLength(0);
  });

  it('switching roles keeps permissions, decisions, messages and the log', () => {
    const world = newWorld();
    const { inc } = raceWithWaitingCase(world);
    // Clear the AI recommendation so the Steward can decide directly.
    setActiveRole(world, 'steward');
    const decide = doRoleAction(world, { action: 'steward.decide', incidentId: inc.id, penalty: '5s' });
    expect(decide.ok).toBe(true);
    expect(world.stewardDept.incidents.find((i) => i.id === inc.id)!.status).toBe('decided');
    const logLen = world.roles.log.length;
    const msgLen = world.roles.messages.length;

    // Switch to the Marshal: the Steward decision stays, the Steward permission does not come along.
    const sw = setActiveRole(world, 'marshal');
    expect(sw.ok).toBe(true);
    expect(world.roles.activeRole).toBe('marshal');
    expect(world.stewardDept.incidents.find((i) => i.id === inc.id)!.penalty).toBe('5s');
    expect(world.roles.messages.length).toBe(msgLen);
    expect(world.roles.log.length).toBe(logLen + 1);
    expect(world.roles.log[0].action).toBe('role.switch');
    const refused = doRoleAction(world, { action: 'steward.decide', incidentId: inc.id, penalty: 'nfa' });
    expect(refused.ok).toBe(false);
    expect(world.stewardDept.incidents.find((i) => i.id === inc.id)!.penalty).toBe('5s');

    // Individual Role Mode does not change the permission check.
    expect(setRoleMode(world, 'individual').ok).toBe(true);
    expect(world.roles.mode).toBe('individual');
    expect(doRoleAction(world, { action: 'steward.decide', incidentId: inc.id, penalty: 'nfa' }).ok).toBe(false);
    expect(setActiveRole(world, 'steward').ok).toBe(true);
    expect(doRoleAction(world, { action: 'steward.investigate', incidentId: inc.id }).ok).toBe(false); // already decided
    expect(setRoleMode(world, 'management').ok).toBe(true);
    expect(world.roles.mode).toBe('management');
  });

  it('has an explicit authority list for stewards, chief stewards and the president', () => {
    expect(STEWARD_PENALTIES).toEqual(['nfa', 'warning', 'reprimand', '5s']);
    expect(CHIEF_PENALTIES).toContain('10s');
    expect(CHIEF_PENALTIES).toContain('grid-drop');
    expect(CHIEF_PENALTIES.some((p) => MAJOR_PENALTIES.includes(p))).toBe(false);
    expect(MAJOR_PENALTIES).toEqual(['points', 'dsq', 'suspension']);
    expect(can('president', 'steward.decide')).toBe(false);
    expect(can('president', 'president.approve')).toBe(true);
    expect(can('race-director', 'race.flag')).toBe(true);
    expect(can('chief-steward', 'steward.assign')).toBe(true);
    expect(permissionsOf('marshal')).not.toContain('steward.decide');
  });
});

describe('role dashboards', () => {
  it('gives each of the 15 roles its own dashboard with duties, tasks, race info and agent', () => {
    const world = newWorld();
    raceWithWaitingCase(world);
    const race = world.lastRace!;
    const texts = new Set<string>();
    for (const def of ROLE_DEFS) {
      const db = roleDashboard(world, def.id);
      expect(db.title).toBe(def.title);
      expect(db.responsibilities).toEqual(def.responsibilities);
      expect(db.permissions.map((p) => p.id)).toEqual(def.permissions);
      expect(db.deptName.length).toBeGreaterThan(2);
      expect(db.raceInfo.length).toBeGreaterThanOrEqual(1);
      expect(db.raceInfo[0]).toContain(race.circuit.name);
      expect(db.raceInfo[0]).toContain(String(race.totalLaps));
      expect(db.agent.name).toBe(ROLE_AGENT_SEEDS[def.id].name);
      expect(db.agent.authority).toBe(ROLE_AGENT_SEEDS[def.id].authority);
      expect(Array.isArray(db.notifications)).toBe(true);
      expect(Array.isArray(db.recent)).toBe(true);
      expect(db.tasks.length + db.decisions.length + db.recent.length).toBeGreaterThan(0);
      const uniq = db.raceInfo.join(' | ');
      texts.add(uniq);
    }
    // Every role shows different race information for its job.
    expect(texts.size).toBe(15);
  });

  it('shows pending decisions only to the roles that can act on them', () => {
    const world = newWorld();
    const { inc } = raceWithWaitingCase(world);
    // The panel's recommended call for this case is a major one (disqualification).
    inc.recommended = 'dsq';
    const stewardDb = roleDashboard(world, 'steward');
    const chiefDb = roleDashboard(world, 'chief-steward');
    const marshalDb = roleDashboard(world, 'marshal');
    const presidentDb = roleDashboard(world, 'president');
    const stewardDecision = stewardDb.decisions.find((d) => d.incidentId === inc.id)!;
    expect(stewardDecision).toBeTruthy();
    expect(stewardDecision.action).toBe('steward.decide');
    expect(stewardDecision.penalty).toBe(inc.recommended);
    expect(stewardDecision.detail).toContain('Recommended');
    expect(stewardDecision.detail).toContain("Above a Steward's authority");
    expect(chiefDb.decisions.find((d) => d.incidentId === inc.id)!.detail).toContain('Major penalty: needs FIA President approval');
    expect(marshalDb.decisions.some((d) => d.action === 'steward.decide')).toBe(false);
    expect(presidentDb.decisions).toHaveLength(0);

    // A major call moves the decision to the President and nobody else.
    setActiveRole(world, 'chief-steward');
    const esc = doRoleAction(world, { action: 'steward.decide', incidentId: inc.id, penalty: 'dsq' });
    expect(esc.ok).toBe(true);
    expect(esc.message).toContain('Approval requested');
    const pres = roleDashboard(world, 'president');
    expect(pres.decisions).toHaveLength(1);
    expect(pres.decisions[0].action).toBe('president.approve');
    expect(pres.decisions[0].approvalId).toBeTruthy();
    expect(pres.decisions[0].detail).toContain('Requested by the Chief Steward');
    expect(roleDashboard(world, 'steward').decisions.find((d) => d.incidentId === inc.id)!.detail).toContain("Above a Steward's authority");
    expect(roleDashboard(world, 'chief-steward').decisions.find((d) => d.incidentId === inc.id)!.detail).toContain('Major penalty: needs FIA President approval');
  });

  it('tracks unread notifications per role and marks them read', () => {
    const world = newWorld();
    raceWithWaitingCase(world);
    const before = unreadCount(world, 'race-director');
    expect(before).toBeGreaterThan(0);
    expect(inbox(world, 'race-director').length).toBeGreaterThan(0);
    const commsBefore = unreadCount(world, 'comms-officer');
    const marked = markMessagesRead(world, 'race-director');
    expect(marked).toBe(before);
    expect(unreadCount(world, 'race-director')).toBe(0);
    expect(unreadCount(world, 'comms-officer')).toBe(commsBefore);
    for (const m of inbox(world, 'race-director')) expect(m.to).toBe('race-director');
  });
});

describe('race control and field roles', () => {
  it('Race Director sets real flags, the pit lane, race penalties and restarts', () => {
    const world = newWorld();
    const race = liveRace(world);
    setActiveRole(world, 'race-director');
    const driverId = race.cars[0].driverId;
    const name = getDriver(world, driverId).name;

    const y = doRoleAction(world, { action: 'race.flag', flag: 'yellow', sector: 2 });
    expect(y.ok).toBe(true);
    expect(race.flag).toBe('yellow');
    expect(race.flagSector).toBe(2);
    expect(race.flagCause).toContain('YELLOW FLAG (sector 2)');
    expect(race.flagSource).toBe('race-control');
    expect(race.log[0].text).toContain('YELLOW FLAG (sector 2)');

    expect(doRoleAction(world, { action: 'race.flag', flag: 'green' }).ok).toBe(true);
    expect(race.flag).toBe('green');
    expect(race.flagSector).toBeNull();

    const close = doRoleAction(world, { action: 'race.pit-lane', pitClosed: true });
    expect(close.ok).toBe(true);
    expect(race.pitClosed).toBe(true);
    expect(doRoleAction(world, { action: 'race.pit-lane', pitClosed: true }).ok).toBe(false);
    expect(doRoleAction(world, { action: 'race.pit-lane', pitClosed: false }).ok).toBe(true);
    expect(race.pitClosed).toBe(false);

    const pen = doRoleAction(world, { action: 'race.penalty', driverId, quickPenalty: '5s' });
    expect(pen.ok).toBe(true);
    expect(pen.message).toContain(name);
    expect(race.cars[0].penaltySeconds).toBe(5);
    expect(world.decisions[0].title).toContain(`Race Control penalty — ${name}`);
    expect(world.decisions[0].title).toContain('Race Control');

    const brief = doRoleAction(world, { action: 'race.brief' });
    expect(brief.ok).toBe(true);
    expect(brief.message).toContain(race.circuit.name);
    const briefMsg = world.roles.messages.find((m) => m.kind === 'race-control' && m.subject.includes('Race control brief'))!;
    expect(briefMsg).toBeTruthy();
    for (const to of ['clerk', 'marshal', 'chief-steward', 'comms-officer']) {
      expect(world.roles.messages.some((m) => m.from === 'race-director' && m.to === to && m.kind === 'race-control' && m.subject.includes('Race control brief'))).toBe(true);
    }
    expect(briefMsg.body).toContain('Pit lane: OPEN');
    expect(briefMsg.body).toContain('Cars running:');

    // Red flag suspends the session; only a restart resumes it.
    expect(doRoleAction(world, { action: 'race.flag', flag: 'red' }).ok).toBe(true);
    expect(race.status).toBe('suspended');
    expect(race.flag).toBe('red');
    expect(doRoleAction(world, { action: 'race.flag', flag: 'green' }).ok).toBe(false);
    const restart = doRoleAction(world, { action: 'race.flag', flag: 'restart' });
    expect(restart.ok).toBe(true);
    expect(race.status).toBe('running');
    expect(race.flag).toBe('sc');
    // Red flag again: a yellow flag is refused while the session is suspended.
    doRoleAction(world, { action: 'race.flag', flag: 'red' });
    expect(doRoleAction(world, { action: 'race.flag', flag: 'yellow' }).ok).toBe(false);

    // Every successful action is in the log under the Race Director role.
    const logs = world.roles.log.filter((l) => l.role === 'race-director' && l.ok);
    expect(logs.length).toBeGreaterThanOrEqual(10);
  });

  it('Marshal reports and flags only real recorded incidents in the assigned sector', () => {
    const world = newWorld();
    const race = liveRace(world);
    const riA = addIncident(world, race, { type: 'collision', frac: 0.52, description: 'Recorded contact at turn 7, sector 2.' });
    const riB = addIncident(world, race, { type: 'barrier', frac: 0.58, description: 'Recorded barrier hit at turn 9, sector 2.' });
    addIncident(world, race, { type: 'off-track', frac: 0.1, description: 'Recorded off-track at turn 1, sector 1.' });

    // The Clerk assigns the marshal post to the sector with the most recorded incidents.
    setActiveRole(world, 'clerk');
    const assign = doRoleAction(world, { action: 'clerk.assign-marshals' });
    expect(assign.ok).toBe(true);
    expect(world.roles.marshalSector).toBe(2);
    expect(sectorOfFrac(riA.frac)).toBe(2);
    const instr = world.roles.messages.find((m) => m.from === 'clerk' && m.to === 'marshal' && m.kind === 'official-instruction')!;
    expect(instr.subject).toContain('sector 2');
    expect(instr.body).toContain('S1 1, S2 2, S3 0');

    // The Marshal reports the recorded incidents; nothing is decided and no penalty is issued.
    setActiveRole(world, 'marshal');
    const rep = doRoleAction(world, { action: 'marshal.report', raceIncidentId: riA.id });
    expect(rep.ok).toBe(true);
    expect(rep.message).toContain(riA.description);
    const msg = world.roles.messages.find((m) => m.from === 'marshal' && m.to === 'race-director' && m.kind === 'incident-report')!;
    expect(msg.body).toContain(riA.description);
    expect(msg.body).toContain('lap fraction 0.520');
    expect(msg.body).toContain('Recorded by the race simulation');
    expect(world.roles.messages.some((m) => m.from === 'marshal' && m.to === 'chief-steward' && m.refId === riA.id)).toBe(true);
    expect(doRoleAction(world, { action: 'marshal.report', raceIncidentId: riA.id }).ok).toBe(false); // no repeat
    expect(doRoleAction(world, { action: 'marshal.report', raceIncidentId: 'no-such-incident' }).ok).toBe(false);

    // Marshal flag: a real incident in the sector, and only while the track is green.
    const flag = doRoleAction(world, { action: 'marshal.flag' });
    expect(flag.ok).toBe(true);
    expect(race.flag).toBe('yellow');
    expect(race.flagSector).toBe(2);
    expect(race.flagCause).toContain('Marshal post reports');
    expect(race.flagCause).toContain(riB.description); // newest recorded incident in the sector
    expect(race.flagSource).toBe('incident');
    // A flag is already active: the marshal cannot change it.
    expect(doRoleAction(world, { action: 'marshal.flag' }).ok).toBe(false);
    expect(world.stewardDept.incidents).toHaveLength(0);
    expect(race.penaltiesIssued).toHaveLength(0);

    const cond = doRoleAction(world, { action: 'marshal.conditions' });
    expect(cond.ok).toBe(true);
    expect(cond.message).toContain('Sector 2');
    expect(world.roles.messages.some((m) => m.from === 'marshal' && m.to === 'clerk' && m.kind === 'race-control')).toBe(true);
  });

  it('Marshal has nothing to report when no incident is recorded in the sector', () => {
    const world = newWorld();
    const race = liveRace(world);
    world.roles.marshalSector = 3;
    addIncident(world, race, { type: 'collision', frac: 0.1, description: 'Sector 1 only.' });
    setActiveRole(world, 'marshal');
    const rep = doRoleAction(world, { action: 'marshal.report' });
    expect(rep.ok).toBe(false);
    expect(rep.message).toContain('No unreported incident');
    const flag = doRoleAction(world, { action: 'marshal.flag' });
    expect(flag.ok).toBe(false);
    expect(flag.message).toContain('No recorded incident in the marshal sector');
    expect(race.flag).toBe('green');
  });

  it('Safety Delegate recommends a suspension from real conditions but cannot stop the session', () => {
    const world = newWorld();
    const race = liveRace(world);
    setActiveRole(world, 'safety-delegate');
    // Dry, quiet session: no recommendation.
    const calm = doRoleAction(world, { action: 'safety.assess' });
    expect(calm.ok).toBe(true);
    expect(calm.message).toContain('no suspension recommended');
    expect(messagesOf(world, 'urgent-notice').filter((m) => m.from === 'safety-delegate')).toHaveLength(0);

    // Heavy rain: the recorded wetness reaches the 60% model threshold.
    race.weather = { ...race.weather, condition: 'Heavy rain', wetness: 0.82 };
    const wet = doRoleAction(world, { action: 'safety.assess' });
    expect(wet.ok).toBe(true);
    expect(wet.message).toContain('recommending a session suspension');
    const urgent = messagesOf(world, 'urgent-notice').find((m) => m.from === 'safety-delegate')!;
    expect(urgent).toBeTruthy();
    expect(urgent.to).toBe('race-director');
    expect(urgent.body).toContain('wetness 82%');
    expect(urgent.body).toContain('The Race Director decides');
    // The Race Director decides: the safety role did not set a flag itself.
    expect(race.flag).toBe('green');
    expect(race.status).toBe('running');

    // A high-severity barrier hit in the last 3 laps is the second model trigger.
    race.weather = { ...race.weather, condition: 'Clear', wetness: 0 };
    addIncident(world, race, { type: 'barrier', severity: 'high', description: 'Recorded heavy barrier impact at turn 12.' });
    const crash = doRoleAction(world, { action: 'safety.assess' });
    expect(crash.ok).toBe(true);
    expect(crash.message).toContain('dangerous conditions recorded');
    const crashUrgent = messagesOf(world, 'urgent-notice').find((m) => m.from === 'safety-delegate' && m.to === 'race-director' && m.body.includes('high-severity barrier'))!;
    expect(crashUrgent.body).toContain('a high-severity barrier or off-track event within the last 3 laps');
    expect(crashUrgent.body).toContain('Recorded heavy barrier impact at turn 12.');
    expect(race.flag).toBe('green');

    const report = doRoleAction(world, { action: 'safety.report' });
    expect(report.ok).toBe(true);
    const rep = world.roles.messages.find((m) => m.from === 'safety-delegate' && m.kind === 'safety-report' && m.subject.startsWith('Safety review'))!;
    expect(rep).toBeTruthy();
    expect(rep.body).toContain('barrier events 1');
    expect(rep.body).toContain('does not simulate barrier condition');
  });

  it('Medical Delegate reports recorded incident exposure and never invents injuries', () => {
    const world = newWorld();
    const race = liveRace(world);
    setActiveRole(world, 'medical-delegate');
    const calm = doRoleAction(world, { action: 'medical.assess' });
    expect(calm.ok).toBe(true);
    expect(calm.message).toContain('no high-severity incident');

    const ri = addIncident(world, race, { type: 'collision', severity: 'high', description: 'Recorded heavy contact at turn 1 involving two cars.' });
    const heavy = doRoleAction(world, { action: 'medical.assess' });
    expect(heavy.ok).toBe(true);
    const urgent = messagesOf(world, 'urgent-notice').find((m) => m.from === 'medical-delegate' && m.to === 'race-director')!;
    expect(urgent).toBeTruthy();
    expect(urgent.body).toContain(ri.description);
    expect(urgent.body).toContain('does not simulate injuries');
    expect(urgent.body).toContain('not a medical diagnosis');
    expect(urgent.body).toContain('A driver check is advised');

    const stmt = doRoleAction(world, { action: 'medical.report' });
    expect(stmt.ok).toBe(true);
    expect(stmt.message).toContain('no injuries, fitness or medical car are simulated');
    const ready = world.roles.messages.find((m) => m.from === 'medical-delegate' && m.to === 'race-director' && m.subject.includes('Medical readiness'))!;
    expect(ready).toBeTruthy();
    expect(ready.body).toContain('no medical status field');
    // Nothing in the world was marked injured or unfit.
    expect(JSON.stringify(world.drivers).toLowerCase()).not.toContain('injur');
    expect(race.cars.every((c) => ['running', 'retired', 'finished', 'dsq'].includes(c.status))).toBe(true);
  });

  it('Clerk reports real track conditions and weather to the safety and race-control roles', () => {
    const world = newWorld();
    const race = liveRace(world);
    addIncident(world, race, { type: 'off-track', frac: 0.8, description: 'Sector 3 run wide.' });
    setActiveRole(world, 'clerk');
    const cond = doRoleAction(world, { action: 'clerk.conditions' });
    expect(cond.ok).toBe(true);
    expect(cond.message).toContain(race.weather.condition);
    expect(cond.message).toContain('S1 0 / S2 0 / S3 1');
    const msg = world.roles.messages.find((m) => m.from === 'clerk' && m.to === 'safety-delegate' && m.kind === 'safety-report' && m.subject.startsWith('Track conditions'))!;
    expect(msg).toBeTruthy();
    expect(world.roles.messages.some((m) => m.from === 'clerk' && m.to === 'race-director' && m.kind === 'safety-report')).toBe(true);
    expect(msg.body).toContain(race.weather.condition);
    expect(msg.body).toContain(`air ${race.weather.airTemp} °C`);
  });
});

describe('stewarding roles and approvals', () => {
  it('Steward investigates a real case, reviews the recorded replay and recommends to the Chief Steward', () => {
    const world = newWorld();
    const { race, inc } = raceWithWaitingCase(world);
    // Remove the automatic recommendation so the manual flow is visible.
    world.roles.messages = world.roles.messages.filter((m) => !(m.from === 'steward' && m.refId === inc.id));
    setActiveRole(world, 'steward');
    expect(inc.raceIncidentId).toBe('ri-case-1');
    const ri = race.incidents.find((i) => i.id === 'ri-case-1')!;
    expect(race.replay.length).toBeGreaterThan(0);

    const rv = doRoleAction(world, { action: 'steward.review-replay', incidentId: inc.id });
    expect(rv.ok).toBe(true);
    expect(rv.message).toContain('Replay review');
    expect(rv.message).toContain(`lap fraction ${ri.frac.toFixed(3)}`);
    expect(rv.message).toContain('nearest recorded replay sample');
    expect(inc.findings.some((f) => f.includes('Replay review'))).toBe(true);

    const inv = doRoleAction(world, { action: 'steward.investigate', incidentId: inc.id });
    expect(inv.ok).toBe(true);
    expect(inc.findings[inc.findings.length - 1]).toContain('opened the investigation');
    expect(inc.assignedTo).toBe(ROLE_AGENT_SEEDS.steward.name);

    const rec = doRoleAction(world, { action: 'steward.recommend', incidentId: inc.id });
    expect(rec.ok).toBe(true);
    expect(rec.message).toContain('Recommendation sent to the Chief Steward');
    const msg = world.roles.messages.find((m) => m.from === 'steward' && m.to === 'chief-steward' && m.refId === inc.id && m.kind === 'incident-report')!;
    expect(msg.body).toContain('recommends');
    expect(msg.body).toContain('Evidence available:');
    // The recommendation only goes to the Chief Steward, not to other departments.
    expect(world.roles.messages.filter((m) => m.refId === inc.id && m.from === 'steward').every((m) => m.to === 'chief-steward')).toBe(true);
    // A second recommendation for the same case is refused.
    expect(doRoleAction(world, { action: 'steward.recommend', incidentId: inc.id }).ok).toBe(false);
    // No penalty was applied by any of this work.
    expect(inc.status).not.toBe('decided');
  });

  it('a Steward may issue standard penalties only; 10s is refused and the case stays open', () => {
    const world = newWorld();
    const { inc } = raceWithWaitingCase(world);
    setActiveRole(world, 'steward');
    const big = doRoleAction(world, { action: 'steward.decide', incidentId: inc.id, penalty: '10s' });
    expect(big.ok).toBe(false);
    expect(big.message).toContain('needs the Chief Steward');
    expect(world.stewardDept.incidents.find((i) => i.id === inc.id)!.status).not.toBe('decided');
    const dt = doRoleAction(world, { action: 'steward.decide', incidentId: inc.id, penalty: 'drive-through' });
    expect(dt.ok).toBe(false);

    const fine = doRoleAction(world, { action: 'steward.decide', incidentId: inc.id, penalty: '5s' });
    expect(fine.ok).toBe(true);
    const decided = world.stewardDept.incidents.find((i) => i.id === inc.id)!;
    expect(decided.status).toBe('decided');
    expect(decided.penalty).toBe('5s');
    expect(decided.decidedBy).toContain('Steward');
    expect(world.roles.messages.some((m) => m.kind === 'stewarding-decision' && m.to === 'chief-steward' && m.refId === inc.id)).toBe(true);
    expect(world.roles.messages.some((m) => m.kind === 'stewarding-decision' && m.to === 'comms-officer' && m.refId === inc.id)).toBe(true);
    // Rule text is our model, never an invented FIA article.
    expect(world.roles.messages.find((m) => m.kind === 'stewarding-decision')!.body).toContain('Game rulebook (model)');
  });

  it('Chief Steward issues 10s directly; a major penalty becomes a President approval request', () => {
    const world = newWorld();
    const { inc } = raceWithWaitingCase(world);
    setActiveRole(world, 'chief-steward');
    const ten = doRoleAction(world, { action: 'steward.decide', incidentId: inc.id, penalty: '10s' });
    expect(ten.ok).toBe(true);
    expect(world.stewardDept.incidents.find((i) => i.id === inc.id)!.penalty).toBe('10s');
    expect(world.stewardDept.incidents.find((i) => i.id === inc.id)!.decidedBy).toContain('Chief Steward');
    expect(world.roles.messages.some((m) => m.kind === 'stewarding-decision' && m.to === 'comms-officer' && m.refId === inc.id)).toBe(true);
    // The decision reached the classification when the car has a race time.
    expect(world.results[0].classification.some((e) => e.penaltySeconds >= 10)).toBe(true);

    // Second case: major penalty needs the President.
    const second = raceWithWaitingCase(world);
    const esc = doRoleAction(world, { action: 'steward.decide', incidentId: second.inc.id, penalty: 'dsq' });
    expect(esc.ok).toBe(true);
    expect(esc.message).toContain('No penalty is applied until the President decides');
    expect(world.stewardDept.incidents.find((i) => i.id === second.inc.id)!.status).not.toBe('decided');
    const req = world.roles.approvals.find((a) => a.status === 'pending')!;
    expect(req.incidentId).toBe(second.inc.id);
    expect(req.penalty).toBe('dsq');
    expect(req.requestedBy).toBe('chief-steward');
    const urgent = messagesOf(world, 'urgent-notice').find((m) => m.from === 'chief-steward' && m.to === 'president')!;
    expect(urgent).toBeTruthy();
    expect(urgent.body).toContain('Evidence:');
    expect(urgent.body).toContain('No penalty is applied until the President decides');
    // A second request for the same case is refused.
    expect(doRoleAction(world, { action: 'steward.decide', incidentId: second.inc.id, penalty: 'dsq' }).ok).toBe(false);

    // The President approves: the decision is published and applied.
    setActiveRole(world, 'president');
    const approve = doRoleAction(world, { action: 'president.approve', approvalId: req.id });
    expect(approve.ok).toBe(true);
    const decided = world.stewardDept.incidents.find((i) => i.id === second.inc.id)!;
    expect(decided.status).toBe('decided');
    expect(decided.penalty).toBe('dsq');
    expect(decided.decidedBy).toContain('FIA President');
    expect(world.roles.approvals.find((a) => a.id === req.id)!.status).toBe('approved');
    expect(world.roles.messages.some((m) => m.from === 'president' && m.to === 'chief-steward' && m.kind === 'official-instruction' && m.refId === second.inc.id)).toBe(true);
    expect(world.roles.messages.some((m) => m.from === 'president' && m.to === 'comms-officer' && m.kind === 'official-instruction')).toBe(true);
    expect(doRoleAction(world, { action: 'president.approve', approvalId: req.id }).ok).toBe(false);
  });

  it('President can reject a major penalty and the case returns to the Chief Steward', () => {
    const world = newWorld();
    const { inc } = raceWithWaitingCase(world);
    setActiveRole(world, 'chief-steward');
    expect(doRoleAction(world, { action: 'steward.decide', incidentId: inc.id, penalty: 'suspension' }).ok).toBe(true);
    const req = world.roles.approvals[0];
    setActiveRole(world, 'president');
    const reject = doRoleAction(world, { action: 'president.reject', approvalId: req.id });
    expect(reject.ok).toBe(true);
    expect(world.roles.approvals[0].status).toBe('rejected');
    expect(world.stewardDept.incidents.find((i) => i.id === inc.id)!.status).not.toBe('decided');
    const back = world.roles.messages.find((m) => m.from === 'president' && m.to === 'chief-steward' && m.kind === 'official-instruction')!;
    expect(back.body).toContain('No penalty has been applied');
    // The case is open again for the Chief Steward, who can now issue a standard penalty.
    setActiveRole(world, 'chief-steward');
    expect(roleDashboard(world, 'chief-steward').decisions.some((d) => d.incidentId === inc.id)).toBe(true);
    const lesser = doRoleAction(world, { action: 'steward.decide', incidentId: inc.id, penalty: '10s' });
    expect(lesser.ok).toBe(true);
    expect(world.stewardDept.incidents.find((i) => i.id === inc.id)!.penalty).toBe('10s');
  });

  it('Timing Official cannot change a steward decision', () => {
    const world = newWorld();
    const { inc } = raceWithWaitingCase(world);
    setActiveRole(world, 'steward');
    expect(doRoleAction(world, { action: 'steward.decide', incidentId: inc.id, penalty: '5s' }).ok).toBe(true);
    const msgLen = world.roles.messages.length;
    setActiveRole(world, 'timing-official');
    const res = doRoleAction(world, { action: 'steward.decide', incidentId: inc.id, penalty: 'dsq' });
    expect(res.ok).toBe(false);
    expect(res.message).toContain('Timing Official');
    const decided = world.stewardDept.incidents.find((i) => i.id === inc.id)!;
    expect(decided.penalty).toBe('5s');
    expect(decided.status).toBe('decided');
    expect(world.roles.messages.length).toBe(msgLen);
    expect(world.roles.log[0].ok).toBe(false);
  });
});

describe('technical, sporting, pit, timing and championship roles', () => {
  it('Technical Delegate and Scrutineer report a real recorded finding and never issue a penalty', () => {
    const world = newWorld();
    runRace(world);
    setActiveRole(world, 'technical-delegate');
    const clean = doRoleAction(world, { action: 'tech.inspect' });
    expect(clean.ok).toBe(true);
    expect(clean.message).toContain('no finding');
    expect(messagesOf(world, 'investigation-request')).toHaveLength(0);

    // A real recorded team index below the model minimum (60) is the trigger.
    const team = world.teams[3];
    team.reliability = MIN_RELIABILITY_INDEX - 8;
    const bad = doRoleAction(world, { action: 'tech.inspect' });
    expect(bad.ok).toBe(true);
    expect(bad.message).toContain('finding');
    const report = messagesOf(world, 'technical-report').find((m) => m.from === 'technical-delegate')!;
    expect(report.to).toBe('chief-steward');
    expect(report.body).toContain(team.name);
    expect(report.body).toContain('Game scrutineering model (our model)');
    expect(report.body).toContain(`reliability index must be ${MIN_RELIABILITY_INDEX} or more`);
    expect(report.body).toContain('records no component parts');
    const req = messagesOf(world, 'investigation-request').find((m) => m.from === 'technical-delegate')!;
    expect(req.to).toBe('chief-steward');
    expect(req.body).toContain('cannot issue a penalty');
    expect(world.stewardDept.incidents.every((i) => i.status === 'decided')).toBe(true); // nothing new was decided
    expect(world.stewardDept.incidents.some((i) => i.offence === 'team-violation')).toBe(false);

    setActiveRole(world, 'scrutineer');
    const scr = doRoleAction(world, { action: 'scrutineer.inspect' });
    expect(scr.ok).toBe(true);
    expect(scr.message).toContain('suspected technical violation');
    expect(scr.message).toContain(team.name);
    const scrMsg = messagesOf(world, 'technical-report').find((m) => m.from === 'scrutineer')!;
    expect(scrMsg.to).toBe('technical-delegate');
    expect(scrMsg.body).toContain('Recorded tyres on these cars');
    expect(scrMsg.body).toContain('Recorded car damage');
    expect(scrMsg.body).toContain('records no component parts');
  });

  it('Pit Lane Official reports real pit stops and recorded unsafe releases', () => {
    const world = newWorld();
    const { race, inc } = raceWithWaitingCase(world, (r) => {
      addIncident(world, r, {
        id: 'ri-unsafe-1',
        type: 'unsafe-release',
        frac: 0.02,
        lat: 2.0,
        description: 'Unsafe release: car released into the path of another car in the pit lane.',
        severity: 'high',
        detail: 'Gap recorded: 420 ms.',
      });
    });
    // The AI Pit Lane Official already reported the unsafe release during the round.
    const aiMsg = world.roles.messages.find((m) => m.from === 'pit-official' && m.to === 'chief-steward' && m.kind === 'incident-report' && m.refId === 'ri-unsafe-1')!;
    expect(aiMsg).toBeTruthy();
    expect(aiMsg.body).toContain('recorded unsafe release, incident ri-unsafe-1');
    expect(aiMsg.body).toContain('Gap recorded: 420 ms.');
    expect(aiMsg.body).toContain('the Stewarding Department decides any penalty');
    expect(race.incidents.find((i) => i.id === 'ri-unsafe-1')).toBeTruthy();
    expect(inc.status).not.toBe('decided');

    setActiveRole(world, 'pit-official');
    // Remove the AI report to exercise the manual report path.
    world.roles.messages = world.roles.messages.filter((m) => m.id !== aiMsg.id);
    const rep = doRoleAction(world, { action: 'pit.report', raceIncidentId: 'ri-unsafe-1' });
    expect(rep.ok).toBe(true);
    expect(rep.message).toContain('Unsafe release report sent to the Chief Steward');
    expect(doRoleAction(world, { action: 'pit.report', raceIncidentId: 'ri-unsafe-1' }).ok).toBe(false);

    const mon = doRoleAction(world, { action: 'pit.monitor' });
    expect(mon.ok).toBe(true);
    expect(mon.message).toContain('stop(s)');
    const monMsg = world.roles.messages.find((m) => m.from === 'pit-official' && m.kind === 'incident-report' && m.subject.startsWith('Pit lane report'))!;
    expect(monMsg.body).toContain('Recorded unsafe releases:');
    expect(monMsg.body).toContain('no pit-lane speed trace');
  });

  it('Timing Official validates the recorded classification and reports an irregularity', () => {
    const world = newWorld();
    raceWithWaitingCase(world);
    setActiveRole(world, 'timing-official');
    const okRes = doRoleAction(world, { action: 'timing.validate' });
    expect(okRes.ok).toBe(true);
    expect(okRes.message).toContain('no irregularity');
    const valid = world.roles.messages.find((m) => m.from === 'timing-official' && m.to === 'championship-admin' && m.subject.startsWith('Timing validated'))!;
    expect(valid).toBeTruthy();
    expect(valid.body).toContain('No timing irregularity found');

    // Damage the recorded classification: put the last car first without changing its time.
    const result = world.results[0];
    const last = result.classification[result.classification.length - 1];
    const first = result.classification[0];
    result.classification[0] = last;
    result.classification[result.classification.length - 1] = first;
    const bad = doRoleAction(world, { action: 'timing.validate' });
    expect(bad.ok).toBe(true);
    expect(bad.message).toContain('irregularity');
    const urgent = messagesOf(world, 'urgent-notice').find((m) => m.from === 'timing-official' && m.to === 'race-director')!;
    expect(urgent).toBeTruthy();
    expect(urgent.body).toContain('irregularity');

    recalculatePoints(world);
    const sum = doRoleAction(world, { action: 'timing.report' });
    expect(sum.ok).toBe(true);
    expect(sum.message).toContain('Official timing summary sent');
    const timingMsg = world.roles.messages.find((m) => m.from === 'timing-official' && m.to === 'championship-admin' && m.subject.startsWith('Official timing summary'))!;
    expect(timingMsg).toBeTruthy();
    expect(world.roles.messages.some((m) => m.from === 'timing-official' && m.to === 'comms-officer' && m.subject.startsWith('Official timing summary'))).toBe(true);
    expect(timingMsg.body).toContain('Classified cars:');
  });

  it('Championship Administrator checks and corrects points from recorded results; Sporting Delegate flags a pending disqualification', () => {
    const world = newWorld();
    raceWithWaitingCase(world);
    setActiveRole(world, 'championship-admin');
    const good = doRoleAction(world, { action: 'champ.verify' });
    expect(good.ok).toBe(true);
    expect(good.message).toContain('match the recorded results');

    const standings = computeStandings(world);
    const leader = getDriver(world, standings[0].driverId);
    const real = leader.points;
    leader.points = real + 50;
    const fixed = doRoleAction(world, { action: 'champ.verify' });
    expect(fixed.ok).toBe(true);
    expect(fixed.message).toContain('mismatch');
    expect(leader.points).toBe(real);

    const st = doRoleAction(world, { action: 'champ.standings' });
    expect(st.ok).toBe(true);
    const msg = world.roles.messages.find((m) => m.from === 'championship-admin' && m.to === 'comms-officer' && m.kind === 'official-instruction' && m.subject.startsWith('Standings after round'))!;
    expect(msg).toBeTruthy();
    expect(msg.body).toContain('points scale');
    expect(msg.body).toContain(standings[0].name);

    // Sporting Delegate: a real pending disqualification creates an urgent notice.
    setActiveRole(world, 'sporting-delegate');
    const calm = doRoleAction(world, { action: 'sporting.monitor' });
    expect(calm.ok).toBe(true);
    expect(calm.message).toContain('pending disqualification(s)');
    world.pendingDsq.push({ driverId: leader.id, teamId: leader.teamId, caseId: 'case-test', year: world.year, round: world.raceIndex + 1 });
    const warn = doRoleAction(world, { action: 'sporting.monitor' });
    expect(warn.ok).toBe(true);
    expect(warn.message).toContain('1 pending disqualification(s)');
    const urgent = messagesOf(world, 'urgent-notice').find((m) => m.from === 'sporting-delegate' && m.to === 'race-director')!;
    expect(urgent).toBeTruthy();
    expect(urgent.body).toContain(leader.name);
  });

  it('Communications Officer publishes only recorded decisions and results', () => {
    const world = newWorld();
    raceWithWaitingCase(world);
    setActiveRole(world, 'comms-officer');
    // The AI already published the first item of the round; publish all remaining items.
    let guard = 0;
    while (nextPublishable(world) && guard++ < 5) {
      const res = doRoleAction(world, { action: 'comms.publish' });
      expect(res.ok).toBe(true);
      expect(res.message).toContain('Official announcement published');
    }
    expect(nextPublishable(world)).toBeNull();
    const none = doRoleAction(world, { action: 'comms.publish' });
    expect(none.ok).toBe(false);
    expect(none.message).toContain('Nothing new to publish');
    const official = world.news.filter((n) => n.title.startsWith('FIA official:'));
    expect(official.length).toBeGreaterThan(0);
    const winner = world.results[0].classification[0];
    const winnerNews = official.find((n) => n.title.includes(`wins the ${world.results[0].circuitName} Grand Prix`))!;
    expect(winnerNews).toBeTruthy();
    expect(winnerNews.body).toContain(getDriver(world, winner.driverId).name);
    expect(winnerNews.body).toContain('Points scale:');
    expect(world.roles.messages.some((m) => m.from === 'comms-officer' && m.to === 'president' && m.kind === 'official-instruction')).toBe(true);
  });
});

describe('department communication and AI agents', () => {
  it('runs one agent per role once per round, from real data, with every message kind delivered to the right role', () => {
    const world = newWorld();
    // Real triggers so every message kind has a true cause.
    world.teams[2].reliability = 50;
    world.stewardDept.career.role = 'FIA Steward';
    startRace(world, { autoControl: true });
    const race = world.lastRace!;
    const car = race.cars.find((c) => c.status === 'running')!;
    const name = getDriver(world, car.driverId).name;
    race.incidents.unshift({
      id: 'ri-round-1',
      t: race.elapsed,
      lap: 2,
      type: 'collision',
      cars: [car.driverId],
      frac: 0.55,
      lat: 1.2,
      description: `Recorded heavy contact involving ${name} on lap 2.`,
      severity: 'high',
      recommended: 'Review.',
      handled: false,
      caseId: null,
    });
    world.steward.reviewedIds.push('ri-round-1');
    addIncident(world, race, { id: 'ri-round-2', type: 'unsafe-release', frac: 0.02, lat: 2.0, description: 'Unsafe release in the pit lane, gap 380 ms.', severity: 'high', detail: 'Gap recorded: 380 ms.' });
    simulateActiveRaceHeadless(world);

    // The agents ran once at the end of the race.
    expect(world.roles.agentRound).toBe(roundKey(world));
    const again = runRoleAgents(world);
    expect(again.ran).toBe(false);
    expect(again.actions).toHaveLength(0);

    // AI work is logged as AI and never refuses its own permissions or decides penalties.
    const aiLogs = world.roles.log.filter((l) => l.actor === 'ai');
    expect(aiLogs.length).toBeGreaterThan(10);
    expect(aiLogs.every((l) => l.ok)).toBe(true);
    const forbidden: RolePermission[] = ['steward.decide', 'president.approve', 'president.reject', 'race.flag', 'race.penalty', 'race.pit-lane', 'marshal.flag'];
    expect(aiLogs.some((l) => forbidden.includes(l.action as RolePermission))).toBe(false);
    for (const agent of world.roles.agents) {
      if (agent.decisions > 0) {
        expect(agent.history.length).toBeGreaterThan(0);
        expect(agent.history[0].text.startsWith('AI:')).toBe(true);
      }
      expect(agent.refused).toBe(0);
    }
    // Agents that do work from real data keep an activity history.
    for (const role of ['race-director', 'marshal', 'clerk', 'scrutineer', 'technical-delegate', 'safety-delegate', 'medical-delegate', 'pit-official', 'timing-official', 'championship-admin', 'comms-officer', 'sporting-delegate', 'president', 'steward', 'chief-steward'] as FiaRoleId[]) {
      expect(roleAgent(world, role).decisions, `${role} agent acted`).toBeGreaterThan(0);
    }
    // No steward case was decided by an AI.
    expect(world.stewardDept.incidents.every((i) => i.status !== 'decided')).toBe(true);

    // The player, as Steward, issues a standard penalty -> the stewarding-decision message kind exists.
    setActiveRole(world, 'steward');
    const inc = world.stewardDept.incidents.find((i) => i.raceIncidentId === 'ri-round-1')!;
    expect(inc).toBeTruthy();
    expect(doRoleAction(world, { action: 'steward.decide', incidentId: inc.id, penalty: '5s' }).ok).toBe(true);

    // All eight message kinds exist and each goes to a role that has business with it.
    const kinds = Object.keys(MESSAGE_KIND_LABEL) as MessageKind[];
    for (const kind of kinds) {
      const list = messagesOf(world, kind);
      expect(list.length, `message kind ${kind}`).toBeGreaterThan(0);
      for (const m of list) {
        expect(m.from).not.toBe(m.to);
        expect(ROLE_IDS.includes(m.from)).toBe(true);
        expect(ROLE_IDS.includes(m.to)).toBe(true);
        expect(m.subject.length).toBeGreaterThan(3);
        expect(m.body.length).toBeGreaterThan(20);
        expect(m.body).not.toMatch(/FIA Sporting Regulations|Appendix L|Article \d|Art\. \d/);
      }
    }
    // Routing checks: the right department gets the right report.
    const marshalReport = messagesOf(world, 'incident-report').find((m) => m.from === 'marshal' && m.to === 'race-director')!;
    expect(marshalReport).toBeTruthy();
    expect(world.roles.messages.some((m) => m.from === 'marshal' && m.to === 'chief-steward' && m.kind === 'incident-report')).toBe(true);
    expect(inbox(world, 'race-director').some((m) => m.id === marshalReport.id)).toBe(true);
    expect(inbox(world, 'comms-officer').some((m) => m.id === marshalReport.id)).toBe(false);
    const techMsg = messagesOf(world, 'technical-report').find((m) => m.from === 'scrutineer')!;
    expect(techMsg.to).toBe('technical-delegate');
    expect(messagesOf(world, 'investigation-request').every((m) => m.to === 'chief-steward')).toBe(true);
    const urgentFromMedical = messagesOf(world, 'urgent-notice').find((m) => m.from === 'medical-delegate')!;
    expect(urgentFromMedical.to).toBe('race-director');
    expect(urgentFromMedical.body).toContain('Recorded heavy contact');
    const stewardDecision = messagesOf(world, 'stewarding-decision').find((m) => m.refId === inc.id && m.to === 'comms-officer')!;
    expect(stewardDecision).toBeTruthy();
    expect(stewardDecision.from).toBe('steward');
    // Marshal report quotes the real recorded incident.
    const realIncident = race.incidents.find((i) => i.id === marshalReport.refId)!;
    expect(realIncident).toBeTruthy();
    expect(sectorOfFrac(realIncident.frac)).toBe(world.roles.marshalSector);
    expect(marshalReport.body).toContain(realIncident.description);
    expect(marshalReport.body).toContain(`lap fraction ${realIncident.frac.toFixed(3)}`);
  });

  it('role agents record different work for different roles (no two agents do the same job)', () => {
    const world = newWorld();
    world.stewardDept.career.role = 'FIA Steward';
    runRace(world);
    const byRole = new Map<string, string>();
    // The log is newest first: walk it backwards so the map keeps each role's first automatic action.
    for (const l of world.roles.log.filter((x) => x.actor === 'ai').reverse()) {
      if (!byRole.has(l.role)) byRole.set(l.role, l.action);
    }
    // Each role's first automatic action is its own permission.
    for (const [role, action] of byRole) {
      expect(permissionsOf(role as FiaRoleId)).toContain(action as RolePermission);
    }
    const actions = new Set([...byRole.values()]);
    expect(actions.size).toBe(byRole.size); // no two acting roles share the same first action
    expect(byRole.get('marshal')).toBe('marshal.report');
    expect(byRole.get('comms-officer')).toBe('comms.publish');
    expect(byRole.get('president')).toBe('president.oversee');
  });

  it('old saves without a roles record get the full 15-role state; export and import keep it', () => {
    const world = newWorld();
    runRace(world);
    const raw = JSON.parse(exportWorld(world));
    delete raw.roles;
    const migrated = importWorld(JSON.stringify(raw));
    expect(migrated.roles).toBeTruthy();
    expect(migrated.roles.agents).toHaveLength(15);
    expect(migrated.roles.activeRole).toBe('president');
    expect(migrated.roles.mode).toBe('management');
    expect(ROLE_IDS.every((r) => migrated.roles.agents.some((a) => a.role === r))).toBe(true);
    expect(roleDashboard(migrated, 'president').responsibilities.length).toBeGreaterThan(2);

    // A damaged roles record is repaired, not trusted.
    const bad = JSON.parse(exportWorld(world));
    bad.roles = { activeRole: 'not-a-role', mode: 'weird', agents: [{ role: 'marshal', name: 5 }], log: 'x', messages: [null] };
    const repaired = migrateWorld(bad as World);
    expect(repaired.roles.activeRole).toBe('president');
    expect(repaired.roles.mode).toBe('management');
    expect(repaired.roles.agents).toHaveLength(15);
    expect(Array.isArray(repaired.roles.log)).toBe(true);
    expect(repaired.roles.messages).toHaveLength(0);

    // The real state survives an export/import round trip.
    const again = importWorld(exportWorld(world));
    expect(again.roles.log.length).toBe(world.roles.log.length);
    expect(again.roles.messages.length).toBe(world.roles.messages.length);
    expect(again.roles.activeRole).toBe(world.roles.activeRole);
    expect(again.roles.publishedRefs.length).toBe(world.roles.publishedRefs.length);
  });

  it('every role action has a handler and every permission is reachable through its roles', () => {
    const world = newWorld();
    const perms = Object.keys(PERMISSION_LABEL) as RolePermission[];
    for (const p of perms) {
      const holders = ROLE_IDS.filter((r) => can(r, p));
      expect(holders.length, `${p} has a role`).toBeGreaterThan(0);
    }
    // An action without the permission never runs the handler: no state change and one refused log entry.
    const before = world.roles.log.length;
    const res = doRoleAction(world, { action: 'president.approve' }, { role: 'steward' });
    expect(res.ok).toBe(false);
    expect(world.roles.log.length).toBe(before + 1);
    expect(world.roles.log[0].action).toBe('president.approve');
  });
});
