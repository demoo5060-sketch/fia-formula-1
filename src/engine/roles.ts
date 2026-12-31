/** FIA roles and departments: permissions, role actions, dashboards, messages and AI agents.
 *
 *  Every role action comes from real game data: the race record, the race
 *  incidents, the recorded replay, the stewarding department cases and the
 *  championship results. No handler invents evidence, injuries or FIA articles.
 *  Rules of our own are marked as model rules.
 */
import type {
  ApprovalRequest,
  DeptIncident,
  DeptMessage,
  DeptPenalty,
  FiaRoleId,
  MessageKind,
  RaceIncident,
  RaceResult,
  RaceState,
  RoleAgentState,
  RoleLogAction,
  RoleMode,
  RolePermission,
  World,
} from './types';
import { addNews, computeStandings, countOpenCases, getDriver, getTeam, pointsSystemOf, recalculatePoints } from './world';
import { racePenalty, restartRace, sectorOfFrac, setPitLaneClosed, setRaceFlag, type QuickPenalty } from './race';
import { publishDecision, recommendPenalty, MIN_EVIDENCE_SOURCES } from './stewarding';
import { OFFENCE_GUIDE, OFFENCE_LABEL, PENALTY_TEXT, agentForOffence } from './steward-dept';
import { REPLAY_STRIDE } from './replay';
import { clamp, formatLapTime, round2, uid } from './rng';
import {
  CHIEF_PENALTIES,
  MAJOR_PENALTIES,
  MESSAGE_KIND_LABEL,
  MIN_RELIABILITY_INDEX,
  PERMISSION_LABEL,
  ROLE_BY_ID,
  ROLE_DEFS,
  ROLE_IDS,
  STEWARD_PENALTIES,
  can,
  newApprovalId,
  newMessageId,
  permissionsOf,
  roleTitle,
} from './role-defs';

/* ------------------------------------------------------------------ */
/* Types                                                               */
/* ------------------------------------------------------------------ */

export type RoleFlagChoice = 'yellow' | 'double-yellow' | 'sc' | 'vsc' | 'red' | 'green' | 'restart';

export interface RoleActionInput {
  action: RolePermission;
  /** DeptIncident id (steward cases). */
  incidentId?: string;
  /** RaceIncident id (recorded race incident). */
  raceIncidentId?: string;
  penalty?: DeptPenalty;
  teamId?: string;
  driverId?: string;
  quickPenalty?: QuickPenalty;
  flag?: RoleFlagChoice;
  sector?: 1 | 2 | 3 | null;
  pitClosed?: boolean;
  approvalId?: string;
}

export interface RoleActionResult {
  ok: boolean;
  message: string;
}

export interface RoleTaskItem {
  id: string;
  title: string;
  detail: string;
  kind: 'task' | 'decision';
  action?: RolePermission;
  incidentId?: string;
  raceIncidentId?: string;
  penalty?: DeptPenalty;
  approvalId?: string;
}

export interface RoleDashboard {
  role: FiaRoleId;
  title: string;
  deptId: string;
  deptName: string;
  deptHead: string;
  deptPerformance: number;
  deptBudget: number;
  deptStaff: number;
  deptMorale: number;
  mode: RoleMode;
  active: boolean;
  responsibilities: string[];
  permissions: { id: RolePermission; label: string }[];
  tasks: RoleTaskItem[];
  decisions: RoleTaskItem[];
  notifications: DeptMessage[];
  unread: number;
  recent: import('./types').ActionLogEntry[];
  raceInfo: string[];
  agent: { name: string; authority: string; decisions: number; refused: number; history: import('./types').AgentLogEntry[] };
  oversight: { role: FiaRoleId; title: string; unread: number; pending: number; lastAction: string }[];
}

const ok = (message: string): RoleActionResult => ({ ok: true, message });
const fail = (message: string): RoleActionResult => ({ ok: false, message });

/* ------------------------------------------------------------------ */
/* Small helpers                                                       */
/* ------------------------------------------------------------------ */

function activeRound(world: World): number {
  const r = world.lastRace;
  if (r) return r.round;
  return Math.min(Math.max(1, world.raceIndex + 1), Math.max(1, world.calendar.length));
}

/** Round key for automatic agent runs and marshal post assignments. */
export function roundKey(world: World): string {
  return `${world.year}-r${activeRound(world)}`;
}

function agentOf(world: World, role: FiaRoleId): RoleAgentState {
  let agent = world.roles.agents.find((a) => a.role === role);
  if (!agent) {
    agent = { role, name: roleTitle(role), authority: '', decisions: 0, refused: 0, history: [] };
    world.roles.agents.push(agent);
  }
  return agent;
}

export function roleAgent(world: World, role: FiaRoleId): RoleAgentState {
  return agentOf(world, role);
}

function logAction(world: World, role: FiaRoleId, actor: 'player' | 'ai', action: RoleLogAction, okFlag: boolean, summary: string): void {
  world.roles.log.unshift({
    id: uid('act'),
    at: Date.now(),
    year: world.year,
    round: activeRound(world),
    role,
    actor,
    action,
    ok: okFlag,
    summary,
  });
  if (world.roles.log.length > 300) world.roles.log.length = 300;
}

function driverName(world: World, id: string): string {
  return world.drivers.find((d) => d.id === id)?.name ?? id;
}

function driverCode(world: World, id: string): string {
  return world.drivers.find((d) => d.id === id)?.code ?? id;
}

function namesOf(world: World, ids: string[]): string {
  return ids.map((id) => driverName(world, id)).join(' and ') || 'no car';
}

function pct(n: number): string {
  return `${Math.round(clamp(n, 0, 1) * 100)}%`;
}

function regValue(world: World, id: string, fallback: number): number {
  return world.regulations.find((r) => r.id === id)?.value ?? fallback;
}

function undecidedCases(world: World): DeptIncident[] {
  return world.stewardDept.incidents.filter((i) => i.status !== 'decided');
}

function findCase(world: World, incidentId?: string): DeptIncident | null {
  if (incidentId) return world.stewardDept.incidents.find((i) => i.id === incidentId) ?? null;
  return undecidedCases(world)[0] ?? null;
}

function resultOf(world: World, year: number, round: number): RaceResult | null {
  return world.results.find((r) => r.year === year && r.round === round) ?? null;
}

function hasMessage(world: World, from: FiaRoleId, to: FiaRoleId, kind: MessageKind, refId: string): boolean {
  return world.roles.messages.some((m) => m.from === from && m.to === to && m.kind === kind && m.refId === refId);
}

/* ------------------------------------------------------------------ */
/* Mode and role switching                                             */
/* ------------------------------------------------------------------ */

/** Switch between Individual Role Mode and FIA Management Mode. Decisions and records stay. */
export function setRoleMode(world: World, mode: RoleMode): { ok: boolean; message: string } {
  const next: RoleMode = mode === 'individual' ? 'individual' : 'management';
  if (world.roles.mode === next) return { ok: true, message: `Already in ${next === 'individual' ? 'Individual Role Mode' : 'FIA Management Mode'}.` };
  world.roles.mode = next;
  const text =
    next === 'individual'
      ? `Individual Role Mode: you work in the ${roleTitle(world.roles.activeRole)} role. Switch role at any time; every role keeps its permissions.`
      : 'FIA Management Mode: you supervise every department, see all tasks and approvals, and may switch into a role to act.';
  logAction(world, world.roles.activeRole, 'player', 'role.mode', true, text);
  world.updated = Date.now();
  return { ok: true, message: text };
}

/**
 * Take another role. Allowed for every role and does not bypass permissions:
 * actions are always checked against the role that is active when they run.
 * Earlier decisions, messages and the log are kept.
 */
export function setActiveRole(world: World, role: FiaRoleId): { ok: boolean; message: string } {
  if (!ROLE_IDS.includes(role)) return { ok: false, message: 'Unknown role.' };
  const old = world.roles.activeRole;
  if (old === role) return { ok: true, message: `You are already the ${roleTitle(role)}.` };
  world.roles.activeRole = role;
  const text = `${world.presidentName} now holds the ${roleTitle(role)} role (was ${roleTitle(old)}). Earlier decisions, messages and the log are kept. Permissions are those of the ${roleTitle(role)}.`;
  logAction(world, role, 'player', 'role.switch', true, text);
  world.updated = Date.now();
  return { ok: true, message: text };
}

export function markMessagesRead(world: World, role: FiaRoleId): number {
  let n = 0;
  for (const m of world.roles.messages) {
    if (m.to === role && !m.read) {
      m.read = true;
      n += 1;
    }
  }
  return n;
}

export function unreadCount(world: World, role: FiaRoleId): number {
  return world.roles.messages.filter((m) => m.to === role && !m.read).length;
}

/* ------------------------------------------------------------------ */
/* Department messages                                                 */
/* ------------------------------------------------------------------ */

/** Send one internal FIA message to one or more roles. */
export function sendMessage(
  world: World,
  from: FiaRoleId,
  to: FiaRoleId | FiaRoleId[],
  kind: MessageKind,
  subject: string,
  body: string,
  refId: string | null = null,
): DeptMessage[] {
  const targets = Array.isArray(to) ? to : [to];
  const created: DeptMessage[] = [];
  for (const target of targets) {
    const msg: DeptMessage = {
      id: newMessageId(),
      at: Date.now(),
      year: world.year,
      round: activeRound(world),
      from,
      to: target,
      kind,
      subject,
      body,
      refId,
      read: false,
    };
    world.roles.messages.unshift(msg);
    created.push(msg);
  }
  if (world.roles.messages.length > 250) world.roles.messages.length = 250;
  world.updated = Date.now();
  return created;
}

export function inbox(world: World, role: FiaRoleId): DeptMessage[] {
  return world.roles.messages.filter((m) => m.to === role).slice(0, 12);
}

/* ------------------------------------------------------------------ */
/* Action dispatcher                                                   */
/* ------------------------------------------------------------------ */

type Handler = (world: World, role: FiaRoleId, input: RoleActionInput) => RoleActionResult;

/**
 * Run one role action. The role must hold the permission for the action;
 * otherwise the action is refused and the refusal is written to the action log.
 */
export function doRoleAction(world: World, input: RoleActionInput, opts: { role?: FiaRoleId; actor?: 'player' | 'ai' } = {}): RoleActionResult {
  const role = opts.role ?? world.roles.activeRole;
  const actor = opts.actor ?? 'player';
  const agent = agentOf(world, role);
  if (!can(role, input.action)) {
    const label = PERMISSION_LABEL[input.action] ?? input.action;
    const msg = `${roleTitle(role)} is not allowed to do this: ${label}. The action is outside this role's authority.`;
    logAction(world, role, actor, input.action, false, `REFUSED — ${msg}`);
    if (actor === 'ai') agent.refused += 1;
    world.updated = Date.now();
    return { ok: false, message: msg };
  }
  let res: RoleActionResult;
  try {
    res = HANDLERS[input.action](world, role, input);
  } catch (err) {
    res = fail(`The action failed: ${(err as Error).message}`);
  }
  logAction(world, role, actor, input.action, res.ok, res.message);
  // The role agent keeps an activity history of the role's work, player and AI alike.
  agent.history.unshift({ at: Date.now(), year: world.year, round: activeRound(world), text: `${actor === 'ai' ? 'AI' : 'Role holder'}: ${res.message}` });
  if (agent.history.length > 30) agent.history.length = 30;
  if (res.ok) agent.decisions += 1;
  world.updated = Date.now();
  return res;
}

/* ------------------------------------------------------------------ */
/* Handlers: President                                                 */
/* ------------------------------------------------------------------ */

const HANDLERS: Record<RolePermission, Handler> = {
  'president.oversee': (world) => {
    const depts = world.departments.map((d) => ({ name: d.name, perf: d.performance })).sort((a, b) => a.perf - b.perf);
    const avg = depts.length ? Math.round(depts.reduce((s, d) => s + d.perf, 0) / depts.length) : 0;
    const low = depts[0];
    const high = depts[depts.length - 1];
    const pending = world.roles.approvals.filter((a) => a.status === 'pending').length;
    const open = countOpenCases(world);
    const drivers = world.drivers.filter((d) => !d.retired);
    const leader = computeStandings(world)[0];
    const text = `Oversight review, ${world.year} round ${activeRound(world)}: FIA reputation ${world.reputation.toFixed(0)}/100, public opinion ${world.publicOpinion.toFixed(0)}/100. Department performance averages ${avg} (lowest: ${low ? `${low.name} ${low.perf}` : 'none'}; highest: ${high ? `${high.name} ${high.perf}` : 'none'}). ${open} open case(s); ${pending} major penalty approval(s) waiting for the President. Championship after ${world.results.length} recorded round(s): ${leader ? `${leader.name} leads with ${leader.points} points` : 'no points scored yet'}. Regulation changes this season: ${world.regulationHistory.filter((c) => c.year === world.year).length}.`;
    return ok(text);
  },

  'president.approve': (world, role, input) => decideApproval(world, role, input.approvalId, true),
  'president.reject': (world, role, input) => decideApproval(world, role, input.approvalId, false),

  /* ---------------------------------------------------------------- */
  /* Handlers: Race Director                                          */
  /* ---------------------------------------------------------------- */

  'race.flag': (world, role, input) => {
    const race = world.lastRace;
    if (!race) return fail('No session data. Start a session first.');
    const choice = input.flag;
    if (!choice) return fail('Choose a flag.');
    if (choice === 'restart') {
      if (race.finalized) return fail('The session is over. There is nothing to restart.');
      if (race.status !== 'suspended') return fail('The session is not suspended, so there is nothing to restart.');
      restartRace(world);
      const msg = `Race restart: the session resumes behind the Safety Car on lap ${race.lap}.`;
      sendMessage(world, role, ['clerk', 'marshal', 'chief-steward', 'comms-officer'], 'race-control', 'Race restart', msg, null);
      return ok(msg);
    }
    if (race.finalized) return fail('The session is over. Flags can be set only during a live session.');
    if (choice === 'green') {
      if (race.status === 'suspended') return fail('The session is suspended under a red flag. Use Restart to resume it behind the Safety Car.');
      const reason = 'GREEN FLAG: The track is clear. Racing resumes.';
      setRaceFlag(world, 'green', reason, { source: 'race-control' });
      sendMessage(world, role, ['clerk', 'marshal', 'chief-steward', 'comms-officer'], 'race-control', 'Green flag', reason, null);
      return ok(reason);
    }
    if (race.flag === 'red' && choice !== 'sc' && choice !== 'vsc') {
      return fail('The session is suspended under a red flag. Set the Safety Car or use Restart.');
    }
    const lapText = `Lap ${race.lap} of ${race.totalLaps}.`;
    let reason: string;
    if (choice === 'yellow' || choice === 'double-yellow') {
      const sector = input.sector ?? null;
      reason = `${choice === 'yellow' ? 'YELLOW FLAG' : 'DOUBLE YELLOW FLAG'}${sector ? ` (sector ${sector})` : ''}: Set by the Race Director. ${lapText}`;
      setRaceFlag(world, choice, reason, { sector, source: 'race-control' });
    } else if (choice === 'sc') {
      reason = `SAFETY CAR: Deployed by the Race Director. ${lapText}`;
      setRaceFlag(world, 'sc', reason, { source: 'race-control' });
    } else if (choice === 'vsc') {
      reason = `VIRTUAL SAFETY CAR: Deployed by the Race Director. ${lapText}`;
      setRaceFlag(world, 'vsc', reason, { source: 'race-control' });
    } else {
      reason = `RED FLAG: Session suspended by the Race Director. ${lapText}`;
      setRaceFlag(world, 'red', reason, { source: 'race-control' });
    }
    sendMessage(world, role, ['clerk', 'marshal', 'chief-steward', 'comms-officer'], 'race-control', `Race control: ${choice} flag`, reason, null);
    return ok(reason);
  },

  'race.pit-lane': (world, role, input) => {
    const race = world.lastRace;
    if (!race) return fail('No session data. Start a session first.');
    if (race.finalized) return fail('The session is over. The pit lane control works only during a live session.');
    const closed = typeof input.pitClosed === 'boolean' ? input.pitClosed : !race.pitClosed;
    if (race.pitClosed === closed) return fail(`The pit lane is already ${closed ? 'closed' : 'open'}.`);
    setPitLaneClosed(world, closed);
    const msg = closed ? 'PIT LANE CLOSED: No car may enter the pit lane. Planned stops are blocked.' : 'PIT LANE OPEN: Cars may stop.';
    sendMessage(world, role, ['clerk', 'pit-official', 'chief-steward', 'comms-officer'], 'race-control', `Pit lane ${closed ? 'closed' : 'open'}`, `${msg} Lap ${race.lap} of ${race.totalLaps}.`, null);
    return ok(msg);
  },

  'race.penalty': (world, role, input) => {
    const race = world.lastRace;
    if (!race) return fail('No session data. Start a session first.');
    if (race.finalized) return fail('The race is over. Post-race penalties go through the steward process.');
    if (race.status === 'finished') return fail('The race is over. Post-race penalties go through the steward process.');
    const driverId = input.driverId;
    const kind = input.quickPenalty;
    if (!driverId || !kind) return fail('Choose a driver and a penalty.');
    const car = race.cars.find((c) => c.driverId === driverId);
    if (!car) return fail('That car is not in the session.');
    const text = racePenalty(world, driverId, kind);
    if (text === 'No active race.' || text === 'Car not found.') return fail(text);
    const name = driverName(world, driverId);
    sendMessage(world, role, ['chief-steward', 'timing-official', 'comms-officer'], 'race-control', `Race Control penalty — ${name}`, `${text} Issued during the ${race.circuit.name} race on lap ${race.lap}.`, null);
    return ok(text);
  },

  'race.brief': (world, role) => {
    const race = world.lastRace;
    if (!race) return fail('No session data. Start a session first.');
    const running = race.cars.filter((c) => c.status === 'running').length;
    const retired = race.cars.filter((c) => c.status === 'retired').length;
    const byType = new Map<string, number>();
    for (const i of race.incidents) byType.set(i.type, (byType.get(i.type) ?? 0) + 1);
    const typeText = byType.size ? ` (${[...byType.entries()].map(([t, n]) => `${t} ${n}`).join(', ')})` : '';
    const body = `Race Control brief — ${race.circuit.name}, round ${race.round} of ${world.year}. Session: ${race.finalized ? 'finished' : race.status}. Lap ${race.lap} of ${race.totalLaps}. Flag: ${race.flag}${race.flagCause ? ` — ${race.flagCause}` : ''}${race.flagSector ? ` (sector ${race.flagSector})` : ''}. Pit lane: ${race.pitClosed ? 'CLOSED' : 'OPEN'}. Cars running: ${running} of ${race.cars.length}; retired: ${retired}. Recorded incidents: ${race.incidents.length}${typeText}. Penalties issued in the session: ${race.penaltiesIssued.length}. Weather: ${race.weather.condition}, wetness ${pct(race.weather.wetness)}.`;
    sendMessage(world, role, ['clerk', 'marshal', 'chief-steward', 'comms-officer'], 'race-control', `Race control brief — ${race.circuit.name}`, body, `race-${race.round}`);
    return ok(`Race control brief sent to the Clerk, the Marshal, the Chief Steward and Communications. ${body}`);
  },

  /* ---------------------------------------------------------------- */
  /* Handlers: Chief Steward and Steward                              */
  /* ---------------------------------------------------------------- */

  'steward.assign': (world, role, input) => {
    const inc = findCase(world, input.incidentId);
    if (!inc) return fail('No open investigation to assign.');
    if (inc.status === 'decided') return fail('This case is already decided.');
    const agent = agentForOffence(world.stewardDept, inc.offence);
    inc.assignedTo = agent.name;
    if (inc.status === 'detected') inc.status = 'investigating';
    const d = getDriver(world, inc.driverId);
    const avail = inc.evidence.filter((e) => e.available).length;
    const body = `Case ${inc.id}: ${OFFENCE_LABEL[inc.offence]} involving ${d.name} on lap ${inc.lap} at ${inc.grandPrix}. Recorded: ${inc.description} Evidence: ${avail} of ${inc.evidence.length} sources available. Assigned to ${agent.name}. Review the evidence and recommend a call to the Chief Steward. The current recommendation is ${PENALTY_TEXT[inc.recommended]}.`;
    sendMessage(world, role, 'steward', 'official-instruction', `Assigned: ${OFFENCE_LABEL[inc.offence]} — ${d.name}`, body, inc.id);
    return ok(`Case ${OFFENCE_LABEL[inc.offence].toLowerCase()} for ${d.name} assigned to ${agent.name}. Instruction sent to the Steward.`);
  },

  'steward.review': (world, role, input) => {
    const inc = findCase(world, input.incidentId);
    if (!inc) return fail('No open investigation to review.');
    const prior = world.stewardDept.incidents.filter((i) => i.status === 'decided' && i.offence === inc.offence && i.year === inc.year && i.id !== inc.id);
    const calls = prior.map((p) => PENALTY_TEXT[p.penalty ?? 'nfa']);
    const unique = [...new Set(calls)];
    const text = `Consistency review for ${OFFENCE_LABEL[inc.offence].toLowerCase()}: ${prior.length} decided case(s) of this kind in ${inc.year}${prior.length ? ` (${unique.map((c) => `${c} ×${calls.filter((x) => x === c).length}`).join(', ')})` : ''}. Recommended call for this case: ${PENALTY_TEXT[inc.recommended]}. Evidence: ${inc.evidence.filter((e) => e.available).length} of ${inc.evidence.length} sources.`;
    inc.findings.push(`Chief Steward: ${text}`);
    const d = getDriver(world, inc.driverId);
    sendMessage(world, role, 'steward', 'official-instruction', `Consistency review: ${OFFENCE_LABEL[inc.offence]} — ${d.name}`, `${text} ${OFFENCE_GUIDE[inc.offence].article}: ${OFFENCE_GUIDE[inc.offence].rule}`, inc.id);
    return ok(text);
  },

  'steward.investigate': (world, role, input) => {
    const inc = findCase(world, input.incidentId);
    if (!inc) return fail('No open investigation to investigate.');
    if (inc.status === 'decided') return fail('This case is already decided.');
    if (inc.status === 'detected') inc.status = 'investigating';
    const agent = agentOf(world, role);
    const d = getDriver(world, inc.driverId);
    const avail = inc.evidence.filter((e) => e.available).length;
    const note = `Steward ${agent.name} opened the investigation: ${OFFENCE_LABEL[inc.offence].toLowerCase()} on lap ${inc.lap}, ${inc.description} Evidence sources available: ${avail} of ${inc.evidence.length}.`;
    inc.findings.push(note);
    inc.assignedTo = agent.name;
    return ok(`${note} Driver: ${d.name}.`);
  },

  'steward.review-replay': (world, role, input) => {
    const inc = findCase(world, input.incidentId);
    if (!inc) return fail('No open investigation to review.');
    const race = world.lastRace;
    if (!race) return fail('No session record. The replay review needs the recorded session.');
    const ri = race.incidents.find((i) => i.id === inc.raceIncidentId) ?? null;
    if (!ri) return fail('No recorded race incident is linked to this case, so no replay sample can be reviewed.');
    if (!race.replay.length) return fail('The session has no recorded replay frames.');
    const idx = race.cars.findIndex((c) => c.driverId === inc.driverId);
    let best: { t: number; distance: number; lat: number } | null = null;
    let bestDt = Number.POSITIVE_INFINITY;
    if (idx >= 0) {
      for (const frame of race.replay) {
        const dt = Math.abs(frame.t - ri.t);
        if (dt >= bestDt) continue;
        const o = idx * REPLAY_STRIDE;
        if (frame.c.length < o + REPLAY_STRIDE) continue;
        bestDt = dt;
        best = { t: frame.t, distance: frame.c[o] / 10000, lat: frame.c[o + 1] / 10 };
      }
    }
    const code = driverCode(world, inc.driverId);
    const replayText = best
      ? `The nearest recorded replay sample at ${best.t.toFixed(1)} s places ${code} at lap fraction ${(((best.distance % 1) + 1) % 1).toFixed(3)} and lateral offset ${best.lat.toFixed(1)} m from the centre line.`
      : `The replay frames hold no sample for ${code}.`;
    const text = `Replay review for ${driverName(world, inc.driverId)}: recorded incident ${ri.id} on lap ${ri.lap}. ${ri.description} Incident position: lap fraction ${ri.frac.toFixed(3)}, lateral offset ${ri.lat.toFixed(1)} m, severity ${ri.severity}. ${replayText}`;
    inc.findings.push(`Steward replay review: ${text}`);
    return ok(text);
  },

  'steward.recommend': (world, role, input) => {
    const inc = findCase(world, input.incidentId);
    if (!inc) return fail('No open investigation to recommend on.');
    if (inc.status === 'decided') return fail('This case is already decided.');
    if (hasMessage(world, 'steward', 'chief-steward', 'incident-report', inc.id)) {
      return fail('A recommendation for this case is already with the Chief Steward.');
    }
    const rec = recommendPenalty(world, inc.offence, inc.severity, inc.evidence, inc.driverId);
    inc.recommended = rec;
    const d = getDriver(world, inc.driverId);
    const avail = inc.evidence.filter((e) => e.available).length;
    const guide = OFFENCE_GUIDE[inc.offence];
    const prior = world.stewardDept.incidents.filter((i) => i.status === 'decided' && i.driverId === inc.driverId && i.year === inc.year && i.penalty && !['nfa', 'warning', 'reprimand'].includes(i.penalty)).length;
    const body = `${roleTitle(role)} recommends ${PENALTY_TEXT[rec]} for ${d.name} (${OFFENCE_LABEL[inc.offence].toLowerCase()}, lap ${inc.lap}, ${inc.grandPrix}). ${inc.description} Evidence available: ${avail} of ${inc.evidence.length} sources${avail < MIN_EVIDENCE_SOURCES ? ` (fewer than ${MIN_EVIDENCE_SOURCES}, so the guide limits the call to a warning)` : ''}. Severity ${inc.severity}. Guideline usual call: ${PENALTY_TEXT[guide.usual]}. Earlier non-warning penalties for this driver in ${inc.year}: ${prior}. ${guide.article}: ${guide.rule}`;
    sendMessage(world, role, 'chief-steward', 'incident-report', `Recommendation: ${OFFENCE_LABEL[inc.offence]} — ${d.name}`, body, inc.id);
    return ok(`Recommendation sent to the Chief Steward: ${PENALTY_TEXT[rec]} for ${d.name}.`);
  },

  'steward.decide': (world, role, input) => decideCaseAs(world, role, input.incidentId, input.penalty),

  /* ---------------------------------------------------------------- */
  /* Handlers: Technical Delegate and Scrutineer                      */
  /* ---------------------------------------------------------------- */

  'tech.inspect': (world, role, input) => {
    const teams = input.teamId ? world.teams.filter((t) => t.id === input.teamId) : world.teams;
    if (!teams.length) return fail('Team not found.');
    const below = teams.filter((t) => t.reliability < MIN_RELIABILITY_INDEX);
    const counts = new Map<number, string[]>();
    for (const d of world.drivers.filter((x) => !x.retired)) {
      const list = counts.get(d.number) ?? [];
      list.push(d.name);
      counts.set(d.number, list);
    }
    const dups = [...counts.entries()].filter(([, names]) => names.length > 1);
    const lowest = teams.slice().sort((a, b) => a.reliability - b.reliability)[0];
    const findings: string[] = [];
    findings.push(`Technical inspection of ${teams.length} team(s) in ${world.year}. Game scrutineering model (our model): the recorded team reliability index must be ${MIN_RELIABILITY_INDEX} or more; car numbers must be unique and between 2 and 99.`);
    findings.push(`Lowest recorded reliability index: ${lowest.name} ${lowest.reliability.toFixed(1)}.`);
    findings.push(below.length ? `Below the model minimum: ${below.map((t) => `${t.name} (${t.reliability.toFixed(1)})`).join(', ')}.` : 'No team is below the model minimum.');
    findings.push(dups.length ? `Duplicate car numbers: ${dups.map(([n, names]) => `#${n} (${names.join(', ')})`).join('; ')}.` : 'Car numbers are unique and in the 2-99 range.');
    findings.push('The simulation records no component parts, car weights or power-unit counts, so no other technical check is made.');
    const body = findings.join(' ');
    const violated = below.length > 0 || dups.length > 0;
    const findingCount = below.length + dups.length;
    sendMessage(world, role, 'chief-steward', 'technical-report', violated ? `Technical report: ${findingCount} compliance finding(s)` : 'Technical report: no compliance finding', body, `tech-${roundKey(world)}`);
    if (violated) {
      sendMessage(world, role, 'chief-steward', 'investigation-request', 'Request for technical investigation', `${body} The Technical Delegate asks the Chief Steward to consider a technical investigation. The Technical Delegate cannot issue a penalty.`, `tech-req-${roundKey(world)}`);
    }
    return ok(violated ? `Technical inspection: ${findingCount} finding(s) against the game scrutineering model. Report sent to the Chief Steward.` : `Technical inspection of ${teams.length} team(s): no finding against the game scrutineering model. Report sent to the Chief Steward.`);
  },

  'scrutineer.inspect': (world, role, input) => {
    const race = world.lastRace;
    if (!race) return fail('No session data to inspect.');
    const cars = race.cars.filter((c) => !input.teamId || c.teamId === input.teamId);
    if (!cars.length) return fail('No car in the last session matches the request.');
    const teamIds = [...new Set(cars.map((c) => c.teamId))];
    const below = world.teams.filter((t) => teamIds.includes(t.id) && t.reliability < MIN_RELIABILITY_INDEX);
    const damaged = cars.filter((c) => c.damage > 0).sort((a, b) => b.damage - a.damage).slice(0, 5);
    const compounds = [...new Set(cars.map((c) => c.tyre))];
    const stops = race.pitStops.filter((s) => cars.some((c) => c.driverId === s.driverId));
    const stationary = stops.map((s) => s.stationaryMs);
    const stopText = stops.length ? `${stops.length} stop(s), stationary time ${Math.min(...stationary)}–${Math.max(...stationary)} ms` : 'no stops recorded';
    const damageText = damaged.length ? damaged.map((c) => `${driverCode(world, c.driverId)} ${Math.round(c.damage)}%`).join(', ') : 'none';
    const body = `Scrutineering of ${cars.length} car(s) in the ${race.circuit.name} session (round ${race.round}, lap ${race.lap} of ${race.totalLaps}). Recorded tyres on these cars: ${compounds.join(', ')}. Recorded pit stops: ${stopText}. Recorded car damage: ${damageText}. Teams below the model scrutineering minimum (reliability index under ${MIN_RELIABILITY_INDEX}): ${below.length ? below.map((t) => `${t.name} (${t.reliability.toFixed(1)})`).join(', ') : 'none'}. The game records no component parts, so the inspection uses the recorded car and team fields only (our model).`;
    const violated = below.length > 0;
    sendMessage(world, role, 'technical-delegate', 'technical-report', violated ? `Scrutineering report: ${below.length} suspected technical violation(s)` : 'Scrutineering report: no suspected violation', body, `scrut-${roundKey(world)}`);
    return ok(violated ? `Scrutineering of ${cars.length} car(s): suspected technical violation for ${below.map((t) => t.name).join(', ')}. Report sent to the Technical Delegate.` : `Scrutineering of ${cars.length} car(s): no suspected technical violation. Report sent to the Technical Delegate.`);
  },

  /* ---------------------------------------------------------------- */
  /* Handlers: Sporting, Safety and Medical Delegates                 */
  /* ---------------------------------------------------------------- */

  'sporting.monitor': (world, role) => {
    const threshold = regValue(world, 'penaltyPoints', 12);
    const near = world.drivers
      .filter((d) => !d.retired && d.penaltyPoints >= threshold - 2)
      .sort((a, b) => b.penaltyPoints - a.penaltyPoints);
    const gridList = Object.entries(world.gridPenalties)
      .filter(([, v]) => v > 0)
      .map(([id, v]) => `${driverName(world, id)} (${v} places)`);
    const timeList = Object.entries(world.timePenalties)
      .filter(([, v]) => v > 0)
      .map(([id, v]) => `${driverName(world, id)} (+${round2(v)} s)`);
    const dsqList = world.pendingDsq.map((p) => `${driverName(world, p.driverId)} (due at round ${p.round})`);
    const openCases = world.cases.filter((c) => c.status === 'open').length;
    const body = `Sporting compliance check, ${world.year} after ${world.results.length} recorded round(s). Penalty-point limit: ${threshold}. Drivers within 2 points of the limit: ${near.length ? near.map((d) => `${d.name} (${d.penaltyPoints})`).join(', ') : 'none'}. Pending grid penalties: ${gridList.join(', ') || 'none'}. Pending time penalties: ${timeList.join(', ') || 'none'}. Pending disqualifications: ${dsqList.join(', ') || 'none'}. Open cases: ${openCases}.`;
    sendMessage(world, role, ['race-director', 'chief-steward'], 'official-instruction', `Sporting compliance — ${world.year}`, body, `sporting-${roundKey(world)}`);
    if (world.pendingDsq.length) {
      sendMessage(world, role, 'race-director', 'urgent-notice', `Suspended driver(s) due at round ${world.pendingDsq[0].round}`, `${dsqList.join(', ')}: the car may not be classified at that round. The Race Director and timing must apply the pending disqualification. Recorded in the steward decisions.`, `sporting-dsq-${roundKey(world)}`);
    }
    return ok(`Sporting compliance check complete: ${near.length} driver(s) within 2 points of the limit, ${gridList.length} pending grid penalty(ies), ${timeList.length} pending time penalty(ies), ${dsqList.length} pending disqualification(s). Sent to the Race Director and the Chief Steward.`);
  },

  'safety.assess': (world, role) => {
    const race = world.lastRace;
    if (!race) return fail('No session data to assess.');
    const wet = race.weather.wetness;
    const barriers = race.incidents.filter((i) => i.type === 'barrier' || i.type === 'off-track');
    const heavy = barriers.filter((i) => i.severity === 'high');
    const recent = heavy.filter((i) => race.lap - i.lap <= 3);
    const facts = `Recorded conditions at ${race.circuit.name}: weather ${race.weather.condition}, wetness ${pct(wet)}, circuit difficulty ${race.circuit.difficulty}/100, lap ${race.lap} of ${race.totalLaps}. Recorded barrier or off-track events: ${barriers.length} (high severity: ${heavy.length}; in the last 3 laps: ${recent.length}).`;
    if (!race.finalized) {
      const wetDanger = wet >= 0.6;
      const danger = wetDanger || recent.length > 0;
      if (danger) {
        const cause = wetDanger
          ? `wetness ${pct(wet)} is at or above the 60% model threshold`
          : `a high-severity barrier or off-track event within the last 3 laps (lap ${recent[0].lap}: ${recent[0].description})`;
        sendMessage(world, role, 'race-director', 'urgent-notice', 'Safety recommendation: suspend the session', `${facts} The Safety Delegate recommends that the Race Director suspend the session (red flag). Recorded cause: ${cause}. The Race Director decides.`, null);
        return ok(`Safety assessment: dangerous conditions recorded. Urgent notice sent to the Race Director recommending a session suspension. ${facts}`);
      }
      sendMessage(world, role, 'race-director', 'safety-report', 'Safety assessment: no suspension recommended', `${facts} No condition reaches the model threshold for a suspension recommendation (wetness 60% or more, or a high-severity barrier or off-track event in the last 3 laps).`, null);
      return ok('Safety assessment: no suspension recommended. Report sent to the Race Director.');
    }
    sendMessage(world, role, ['race-director', 'clerk'], 'safety-report', `Safety assessment after the ${race.circuit.name} session`, `${facts} The session is finished, so no suspension is possible. This is the recorded safety picture for the session.`, null);
    return ok(`Safety assessment (finished session): ${barriers.length} barrier or off-track event(s) recorded, wetness ${pct(wet)}. Report sent to the Race Director and the Clerk.`);
  },

  'safety.report': (world, role) => {
    const race = world.lastRace;
    if (!race) return fail('No session data for a safety review.');
    const count = (type: RaceIncident['type']) => race.incidents.filter((i) => i.type === type).length;
    const retired = race.cars.filter((c) => c.status === 'retired').length;
    const sc = regValue(world, 'safetyCarThreshold', 50);
    const pitSpeed = regValue(world, 'pitSpeed', 80);
    const body = `Circuit safety review — ${race.circuit.name} (difficulty ${race.circuit.difficulty}/100, ${race.circuit.corners} corners). Recorded in the session: barrier events ${count('barrier')}, off-track events ${count('off-track')}, collisions ${count('collision')}, retirements ${retired}. Weather at the end: ${race.weather.condition}, wetness ${pct(race.weather.wetness)}. Rules in force: Safety Car deployment ${sc}%, pit lane speed limit ${pitSpeed} km/h. The game does not simulate barrier condition or track surface wear; it records when a car reaches the barrier or leaves the surface.`;
    sendMessage(world, role, ['race-director', 'clerk', 'president'], 'safety-report', `Safety review — ${race.circuit.name}`, body, `safety-${roundKey(world)}`);
    return ok(`Safety review sent to the Race Director, the Clerk and the FIA President: ${count('barrier')} barrier event(s), ${count('off-track')} off-track event(s), wetness ${pct(race.weather.wetness)}.`);
  },

  'medical.assess': (world, role) => {
    const race = world.lastRace;
    if (!race) return fail('No session data for a medical review.');
    const heavy = race.incidents.filter((i) => i.severity === 'high');
    const rows = heavy.map((i) => `Lap ${i.lap}: ${i.description} Cars: ${namesOf(world, i.cars)}.`);
    const involved = [...new Set(heavy.flatMap((i) => i.cars))];
    const didNotFinish = involved.filter((id) => race.cars.find((c) => c.driverId === id)?.status === 'retired');
    const body = `Medical review of the ${race.circuit.name} session (round ${race.round}, lap ${race.lap} of ${race.totalLaps}). The game does not simulate injuries, a medical car or medical records, so this review reports recorded incident exposure only. It is not a medical diagnosis. High-severity incidents recorded: ${heavy.length}${heavy.length ? `: ${rows.join(' ')}` : '.'} Drivers involved who did not finish: ${didNotFinish.length ? didNotFinish.map((id) => driverName(world, id)).join(', ') : 'none'}. Weather: ${race.weather.condition}, wetness ${pct(race.weather.wetness)}.`;
    if (heavy.length) {
      sendMessage(world, role, 'race-director', 'urgent-notice', `Medical review: ${heavy.length} high-severity incident(s)`, `${body} A driver check is advised for: ${involved.map((id) => driverName(world, id)).join(', ')}.`, `medical-${roundKey(world)}`);
      return ok(`Medical review: ${heavy.length} high-severity incident(s) recorded. Urgent notice sent to the Race Director. The game records no injuries.`);
    }
    sendMessage(world, role, 'race-director', 'safety-report', `Medical review: no high-severity incident`, body, `medical-${roundKey(world)}`);
    return ok('Medical review: no high-severity incident was recorded. Report sent to the Race Director.');
  },

  'medical.report': (world, role) => {
    const race = world.lastRace;
    const active = world.drivers.filter((d) => !d.retired).length;
    const heavy = race ? race.incidents.filter((i) => i.severity === 'high').length : 0;
    const body = `Medical readiness statement, ${world.year} round ${activeRound(world)}. Recorded facts: ${active} active drivers, ${world.pendingDsq.length} pending disqualification(s), ${heavy} high-severity incident(s) recorded in the last session. The game has no medical status field, no injury model and no medical car simulation. No driver is recorded as medically unfit, because the simulation does not record medical fitness. This statement reports only what the game records.`;
    sendMessage(world, role, ['race-director', 'president'], 'safety-report', 'Medical readiness statement (recorded data only)', body, `medical-ready-${roundKey(world)}`);
    return ok('Medical readiness statement sent to the Race Director and the FIA President. It states the recorded limits: no injuries, fitness or medical car are simulated.');
  },

  /* ---------------------------------------------------------------- */
  /* Handlers: Clerk of the Course and Marshal                        */
  /* ---------------------------------------------------------------- */

  'clerk.assign-marshals': (world, role) => {
    const race = world.lastRace;
    const counts: Record<1 | 2 | 3, number> = { 1: 0, 2: 0, 3: 0 };
    if (race) for (const i of race.incidents) counts[sectorOfFrac(i.frac)] += 1;
    let sector: 1 | 2 | 3 = 1;
    if (counts[2] > counts[sector]) sector = 2;
    if (counts[3] > counts[sector]) sector = 3;
    world.roles.marshalSector = sector;
    world.roles.marshalAssignedRound = roundKey(world);
    const body = `The Clerk of the Course assigns the marshal post to track sector ${sector}${race ? ` after the ${race.circuit.name} session` : ''}. Recorded incidents by sector in the last session: S1 ${counts[1]}, S2 ${counts[2]}, S3 ${counts[3]}. The post goes to the sector with the most recorded incidents (ties go to the lower sector).`;
    sendMessage(world, role, 'marshal', 'official-instruction', `Marshal post: sector ${sector}`, body, `marshal-post-${roundKey(world)}`);
    return ok(`Marshal post assigned to sector ${sector}. Recorded incidents by sector in the last session: S1 ${counts[1]}, S2 ${counts[2]}, S3 ${counts[3]}. Instruction sent to the Marshal.`);
  },

  'clerk.conditions': (world, role) => {
    const race = world.lastRace;
    if (!race) return fail('No session record for track conditions.');
    const counts: Record<1 | 2 | 3, number> = { 1: 0, 2: 0, 3: 0 };
    for (const i of race.incidents) counts[sectorOfFrac(i.frac)] += 1;
    const w = race.weather;
    const body = `Track conditions — ${race.circuit.name}: ${w.condition}, wetness ${pct(w.wetness)}, air ${w.airTemp} °C, track ${w.trackTemp} °C, humidity ${w.humidity}%, wind ${w.windKph} km/h. Flag: ${race.flag}${race.flagCause ? ` (${race.flagCause})` : ''}${race.flagSector ? `, sector ${race.flagSector}` : ''}. Pit lane: ${race.pitClosed ? 'closed' : 'open'}. Recorded incidents by sector: S1 ${counts[1]}, S2 ${counts[2]}, S3 ${counts[3]}.`;
    sendMessage(world, role, ['safety-delegate', 'race-director'], 'safety-report', `Track conditions — ${race.circuit.name}`, body, `conditions-${roundKey(world)}`);
    return ok(`Track conditions sent to the Safety Delegate and the Race Director: ${w.condition}, wetness ${pct(w.wetness)}, incidents S1 ${counts[1]} / S2 ${counts[2]} / S3 ${counts[3]}.`);
  },

  'marshal.report': (world, role, input) => {
    const race = world.lastRace;
    if (!race) return fail('No session record. The marshal post reports recorded incidents only.');
    const sector = world.roles.marshalSector;
    const candidates = race.incidents.filter((i) => sectorOfFrac(i.frac) === sector);
    const target = input.raceIncidentId
      ? candidates.find((i) => i.id === input.raceIncidentId)
      : candidates.find((i) => !hasMessage(world, 'marshal', 'race-director', 'incident-report', i.id));
    if (!target) {
      return fail(input.raceIncidentId ? `Incident ${input.raceIncidentId} is not recorded in the marshal sector (sector ${sector}).` : `No unreported incident is recorded in the marshal sector (sector ${sector}).`);
    }
    if (input.raceIncidentId && hasMessage(world, 'marshal', 'race-director', 'incident-report', target.id)) {
      return fail('This incident is already reported by the marshal post.');
    }
    const body = `Marshal post, sector ${sector}: ${target.description} Recorded incident ${target.id} on lap ${target.lap}, lap fraction ${target.frac.toFixed(3)}, lateral offset ${target.lat.toFixed(1)} m, severity ${target.severity}. Cars: ${namesOf(world, target.cars)}. Recorded by the race simulation.`;
    sendMessage(world, role, ['race-director', 'chief-steward'], 'incident-report', `Marshal report — sector ${sector}, lap ${target.lap}`, body, target.id);
    return ok(`Incident report sent to Race Control and the stewards: ${target.description}`);
  },

  'marshal.flag': (world, role) => {
    const race = world.lastRace;
    if (!race || race.finalized) return fail('No live session. A marshal flag is shown only during a running session.');
    const sector = world.roles.marshalSector;
    if (race.flag !== 'green') return fail(`A ${race.flag} flag is already active. The Race Director controls the change of flag.`);
    const target = race.incidents.filter((i) => sectorOfFrac(i.frac) === sector).sort((a, b) => b.t - a.t)[0];
    if (!target) return fail(`No recorded incident in the marshal sector (sector ${sector}) justifies a yellow flag.`);
    const reason = `YELLOW FLAG (sector ${sector}): Marshal post reports ${target.description}`;
    setRaceFlag(world, 'yellow', reason, { frac: target.frac, sector, source: 'incident' });
    sendMessage(world, role, ['race-director', 'clerk'], 'race-control', `Flag shown — sector ${sector}`, `${reason} Recorded incident ${target.id} on lap ${target.lap}. The Race Director controls the flag from here.`, target.id);
    return ok(reason);
  },

  'marshal.conditions': (world, role) => {
    const race = world.lastRace;
    if (!race) return fail('No session record for sector conditions.');
    const sector = world.roles.marshalSector;
    const inc = race.incidents.filter((i) => sectorOfFrac(i.frac) === sector);
    const latest = inc[0];
    const flagText = race.flagSector === sector ? `sector flag: ${race.flag}` : race.flagSector ? `no local flag (sector ${race.flagSector} is flagged)` : `flag: ${race.flag}`;
    const body = `Sector ${sector} report — ${race.circuit.name}: ${race.weather.condition}, wetness ${pct(race.weather.wetness)}. Recorded incidents in the sector: ${inc.length}${latest ? `; latest: ${latest.description}` : ''}. Local flag state: ${flagText}.`;
    sendMessage(world, role, ['clerk', 'race-director'], 'race-control', `Sector ${sector} conditions — ${race.circuit.name}`, body, `sector-cond-${roundKey(world)}`);
    return ok(`Sector ${sector} conditions sent to the Clerk and the Race Director: ${inc.length} recorded incident(s), wetness ${pct(race.weather.wetness)}.`);
  },

  /* ---------------------------------------------------------------- */
  /* Handlers: Pit Lane Official                                      */
  /* ---------------------------------------------------------------- */

  'pit.monitor': (world, role) => {
    const race = world.lastRace;
    if (!race) return fail('No session record for pit-lane monitoring.');
    const stops = race.pitStops;
    const unsafe = race.incidents.filter((i) => i.type === 'unsafe-release');
    let stopText = 'no pit stops recorded';
    if (stops.length) {
      const sorted = stops.slice().sort((a, b) => a.stationaryMs - b.stationaryMs);
      const fast = sorted[0];
      const slow = sorted[sorted.length - 1];
      stopText = `${stops.length} pit stop(s) recorded; fastest stationary time ${fast.stationaryMs} ms (${driverName(world, fast.driverId)}, lap ${fast.lap}), slowest ${slow.stationaryMs} ms (${driverName(world, slow.driverId)}, lap ${slow.lap})`;
    }
    const unsafeText = unsafe.length ? ` Recorded unsafe releases: ${unsafe.length}: ${unsafe.map((i) => `${i.description} (incident ${i.id}, lap ${i.lap})`).join(' ')}` : ' No unsafe release is recorded.';
    const body = `Pit lane monitoring — ${race.circuit.name}, round ${race.round}: ${stopText}.${unsafeText} Pit lane is ${race.pitClosed ? 'CLOSED' : 'OPEN'}. The simulation records no pit-lane speed trace, so no pit-lane speeding can be reported.`;
    sendMessage(world, role, ['race-director', 'chief-steward'], 'incident-report', `Pit lane report — ${race.circuit.name}`, body, `pit-${roundKey(world)}`);
    return ok(`Pit lane report sent to the Race Director and the Chief Steward: ${stops.length} stop(s), ${unsafe.length} recorded unsafe release(s).`);
  },

  'pit.report': (world, role, input) => {
    const race = world.lastRace;
    if (!race) return fail('No session record for the pit-lane report.');
    const unsafe = race.incidents.filter((i) => i.type === 'unsafe-release');
    const target = input.raceIncidentId
      ? unsafe.find((i) => i.id === input.raceIncidentId)
      : unsafe.find((i) => !hasMessage(world, 'pit-official', 'chief-steward', 'incident-report', i.id));
    if (!target) {
      return fail(input.raceIncidentId ? `Incident ${input.raceIncidentId} is not a recorded unsafe release.` : 'No unreported unsafe release is recorded.');
    }
    if (input.raceIncidentId && hasMessage(world, 'pit-official', 'chief-steward', 'incident-report', target.id)) {
      return fail('This unsafe release is already reported by the Pit Lane Official.');
    }
    const body = `Pit Lane Official record: recorded unsafe release, incident ${target.id}, lap ${target.lap}, lap fraction ${target.frac.toFixed(3)}, lateral offset ${target.lat.toFixed(1)} m, severity ${target.severity}. ${target.description}${target.detail ? ` ${target.detail}` : ''} Cars: ${namesOf(world, target.cars)}. This reports the recorded incident only; the Stewarding Department decides any penalty.`;
    sendMessage(world, role, 'chief-steward', 'incident-report', `Unsafe release report — lap ${target.lap}`, body, target.id);
    return ok(`Unsafe release report sent to the Chief Steward: ${target.description}`);
  },

  /* ---------------------------------------------------------------- */
  /* Handlers: Timing Official                                        */
  /* ---------------------------------------------------------------- */

  'timing.validate': (world, role) => {
    const race = world.lastRace;
    if (!race) return fail('No session record to validate.');
    const result = resultOf(world, race.year, race.round);
    if (!result) return fail('The session has no official result yet. Finish the session first.');
    const anomalies: string[] = [];
    const cls = result.classification;
    const seen = new Set<string>();
    cls.forEach((e, i) => {
      if (e.position !== i + 1) anomalies.push(`${driverCode(world, e.driverId)} is listed with position ${e.position} in slot ${i + 1}.`);
      if (seen.has(e.driverId)) anomalies.push(`${driverCode(world, e.driverId)} is classified twice.`);
      seen.add(e.driverId);
      const car = race.cars.find((c) => c.driverId === e.driverId);
      if (!car) {
        anomalies.push(`${driverCode(world, e.driverId)} is classified but has no car record in the session.`);
        return;
      }
      if (e.status === 'Finished') {
        if (car.status !== 'finished') anomalies.push(`${driverCode(world, e.driverId)} is classified as finished, but the session record shows status ${car.status}.`);
        if (car.distance < race.totalLaps - 0.01) anomalies.push(`${driverCode(world, e.driverId)} is classified as finished on ${car.distance.toFixed(2)} laps of ${race.totalLaps}.`);
      }
      if ((e.status === 'DNF' || e.status === 'DSQ') && e.time != null) anomalies.push(`${driverCode(world, e.driverId)} has no finishing time but a time is recorded.`);
    });
    for (let i = 1; i < cls.length; i++) {
      const a = cls[i - 1];
      const b = cls[i];
      if (a.status === 'Finished' && b.status === 'Finished' && a.time != null && b.time != null && b.time < a.time - 0.001) {
        anomalies.push(`${driverCode(world, b.driverId)} (${b.time.toFixed(3)} s) is classified behind ${driverCode(world, a.driverId)} (${a.time.toFixed(3)} s) with a shorter time.`);
      }
    }
    const fl = race.fastestLap;
    let flText = 'no fastest lap is recorded';
    if (fl) {
      const best = race.cars.reduce<number | null>((m, c) => (c.bestLapMs != null && (m == null || c.bestLapMs < m) ? c.bestLapMs : m), null);
      const entry = cls.find((e) => e.driverId === fl.driverId);
      flText = `fastest lap recorded for ${driverName(world, fl.driverId)} at ${formatLapTime(fl.lapMs)}`;
      if (best != null && Math.abs(best - fl.lapMs) > 0.51) anomalies.push(`The recorded fastest lap ${(fl.lapMs / 1000).toFixed(3)} s does not match the lowest recorded best lap in the session ${(best / 1000).toFixed(3)} s.`);
      if (!entry) anomalies.push(`The fastest-lap driver ${driverCode(world, fl.driverId)} is not in the classification.`);
      if (result.fastestLapDriverId && result.fastestLapDriverId !== fl.driverId) anomalies.push('The result fastest-lap driver differs from the session record.');
    }
    const head = `Timing validation for the ${race.circuit.name} result (round ${race.round}, ${cls.length} classified cars): positions ${cls.every((e, i) => e.position === i + 1) ? 'contiguous' : 'not contiguous'}; ${flText}.`;
    const body = `${head} ${anomalies.length ? `${anomalies.length} irregularity(ies) found: ${anomalies.join(' ')}` : 'No timing irregularity found in the recorded classification, finish times, lap counts or fastest lap.'}`;
    if (anomalies.length) {
      sendMessage(world, role, ['race-director', 'championship-admin'], 'urgent-notice', `Timing irregularities — ${race.circuit.name}`, body, `timing-${roundKey(world)}`);
      return ok(`Timing validation: ${anomalies.length} irregularity(ies) found. Urgent notice sent to the Race Director and the Championship Administrator. ${anomalies.join(' ')}`);
    }
    sendMessage(world, role, ['championship-admin', 'race-director'], 'race-control', `Timing validated — ${race.circuit.name}`, body, `timing-${roundKey(world)}`);
    return ok(`Timing validated for the ${race.circuit.name}: no irregularity in ${cls.length} classified cars. Report sent to the Championship Administrator and the Race Director.`);
  },

  'timing.report': (world, role) => {
    const race = world.lastRace;
    if (!race) return fail('No session record for the timing summary.');
    const result = resultOf(world, race.year, race.round);
    if (!result) return fail('The session has no official result yet. Finish the session first.');
    const top = result.classification.slice(0, 5).map((e) => `${e.position}. ${driverName(world, e.driverId)} (${getTeam(world, e.teamId).short})${e.time != null ? ` ${e.time.toFixed(3)} s` : ` ${e.status}`}${e.penaltySeconds ? ` [${e.penaltySeconds} s penalty]` : ''}`);
    const fl = result.classification.find((e) => e.fastestLap);
    const body = `Official timing summary — ${race.circuit.name}, round ${result.round} of ${result.year}. Classified cars: ${result.classification.filter((e) => !e.dsq).length}; disqualified: ${result.classification.filter((e) => e.dsq).length}. Leading classification: ${top.join('; ')}. Fastest lap: ${race.fastestLap ? `${driverName(world, race.fastestLap.driverId)} ${formatLapTime(race.fastestLap.lapMs)}` : 'none recorded'}${fl ? ` (fastest-lap point: yes, top ten)` : ''}. Recorded incidents: ${race.incidents.length}.`;
    sendMessage(world, role, ['championship-admin', 'comms-officer'], 'official-instruction', `Official timing summary — ${race.circuit.name}`, body, `timing-sum-${roundKey(world)}`);
    return ok(`Official timing summary sent to the Championship Administrator and Communications: ${top[0] ?? 'no classified car'}.`);
  },

  /* ---------------------------------------------------------------- */
  /* Handlers: Championship Administrator and Communications          */
  /* ---------------------------------------------------------------- */

  'champ.verify': (world, role) => {
    const standings = computeStandings(world);
    const system = pointsSystemOf(world);
    const driverMismatch = standings.filter((s) => getDriver(world, s.driverId).points !== s.points);
    const teamMismatch = world.teams.filter((t) => {
      const sum = standings.filter((s) => s.teamId === t.id).reduce((a, s) => a + s.points, 0);
      return t.points !== sum;
    });
    const mismatches = driverMismatch.length + teamMismatch.length;
    if (mismatches) recalculatePoints(world);
    const leader = standings[0];
    const text = `Championship check: standings recomputed from ${world.results.length} recorded result(s) using the ${system.label} points scale. ${mismatches ? `${mismatches} mismatch(es) between stored points and the recorded results were found and corrected by recalculating the standings.` : 'Stored driver and constructor points match the recorded results.'} Leader: ${leader ? `${leader.name} (${leader.teamName}) ${leader.points} points` : 'no points scored yet'}.`;
    sendMessage(world, role, ['president', 'comms-officer'], 'official-instruction', `Championship check — ${world.year}`, text, `champ-check-${roundKey(world)}`);
    return ok(text);
  },

  'champ.standings': (world, role) => {
    if (!world.results.length) return fail('No race result is recorded yet, so there are no standings to publish.');
    const standings = computeStandings(world);
    const system = pointsSystemOf(world);
    const drivers = standings.slice(0, 5).map((s) => `${s.position}. ${s.name} (${s.teamName}) ${s.points} pts, ${s.wins} win(s)`);
    const teams = world.teams
      .slice()
      .sort((a, b) => b.points - a.points)
      .slice(0, 3)
      .map((t, i) => `${i + 1}. ${t.name} ${t.points} pts`);
    const body = `Standings after round ${world.results[world.results.length - 1].round} of ${world.year}, points scale: ${system.label}. Drivers: ${drivers.join('; ')}. Constructors: ${teams.join('; ')}. Points include deductions recorded by FIA decisions.`;
    sendMessage(world, role, ['comms-officer', 'president'], 'official-instruction', `Standings after round ${world.results[world.results.length - 1].round}`, body, `champ-standings-${roundKey(world)}`);
    return ok(`Standings sent to Communications and the FIA President: ${drivers[0] ?? 'no driver'} leads.`);
  },

  'comms.publish': (world, role) => {
    const next = nextPublishable(world);
    if (!next) return fail('Nothing new to publish. Every decision document and race result is already announced.');
    addNews(world, next.title, next.body, next.tone);
    world.roles.publishedRefs.unshift(next.refId);
    if (world.roles.publishedRefs.length > 100) world.roles.publishedRefs.length = 100;
    sendMessage(world, role, ['president', 'race-director', 'championship-admin'], 'official-instruction', `Published: ${next.title}`, `${next.body} Published in the official FIA news feed from recorded data only.`, next.refId);
    return ok(`Official announcement published: ${next.title}`);
  },
};

/* ------------------------------------------------------------------ */
/* President approvals                                                 */
/* ------------------------------------------------------------------ */

function decideApproval(world: World, role: FiaRoleId, approvalId: string | undefined, approve: boolean): RoleActionResult {
  const req: ApprovalRequest | undefined = approvalId
    ? world.roles.approvals.find((a) => a.id === approvalId)
    : world.roles.approvals.find((a) => a.status === 'pending');
  if (!req) return fail('Approval request not found.');
  if (req.status !== 'pending') return fail(`This approval request is already ${req.status}.`);
  const inc = world.stewardDept.incidents.find((i) => i.id === req.incidentId) ?? null;
  if (!inc) return fail('The case for this approval request no longer exists.');
  if (inc.status === 'decided') {
    req.status = 'rejected';
    req.decidedBy = role;
    req.note = 'The case was already decided.';
    return fail('The case was already decided. The approval request is closed.');
  }
  const d = getDriver(world, inc.driverId);
  const label = `${OFFENCE_LABEL[inc.offence]} — ${d.name}`;
  if (!approve) {
    req.status = 'rejected';
    req.decidedBy = role;
    req.note = `Rejected by the FIA President (${world.presidentName}).`;
    sendMessage(world, role, req.requestedBy, 'official-instruction', `Major penalty rejected: ${label}`, `The FIA President (${world.presidentName}) rejected the request for a ${PENALTY_TEXT[req.penalty]} for ${d.name} (case ${inc.id}). No penalty has been applied. The case returns to the ${roleTitle(req.requestedBy)} for a new call within the guideline.`, inc.id);
    return ok(`Rejected the ${PENALTY_TEXT[req.penalty]} request for ${d.name}. No penalty applied; the case returns to the Chief Steward.`);
  }
  const result = resultOf(world, inc.year, inc.round);
  const res = publishDecision(world, inc.id, req.penalty, `FIA President — ${world.presidentName} (approved Chief Steward request)`, result);
  if (!res.ok) return fail(res.message);
  req.status = 'approved';
  req.decidedBy = role;
  req.note = `Approved by the FIA President (${world.presidentName}).`;
  sendMessage(world, role, req.requestedBy, 'official-instruction', `Major penalty approved: ${label}`, `The FIA President (${world.presidentName}) approved the ${PENALTY_TEXT[req.penalty]} requested by the Chief Steward. ${res.message}`, inc.id);
  sendMessage(world, role, 'comms-officer', 'official-instruction', `Publish decision: ${label}`, `The FIA President approved the ${PENALTY_TEXT[req.penalty]} for ${d.name}. ${res.message}`, inc.id);
  return ok(`Approved. ${res.message}`);
}

/* ------------------------------------------------------------------ */
/* Steward and Chief Steward decisions                                 */
/* ------------------------------------------------------------------ */

function decideCaseAs(world: World, role: FiaRoleId, incidentId: string | undefined, penaltyInput: DeptPenalty | undefined): RoleActionResult {
  const inc = findCase(world, incidentId);
  if (!inc) return fail('No open investigation to decide.');
  if (inc.status === 'decided') return fail('This case is already decided.');
  const penalty = penaltyInput ?? inc.recommended;
  const d = getDriver(world, inc.driverId);
  const offence = OFFENCE_LABEL[inc.offence];
  const agent = agentOf(world, role);

  if (role === 'steward') {
    if (!STEWARD_PENALTIES.includes(penalty)) {
      return fail(`A Steward cannot issue ${PENALTY_TEXT[penalty]}. A Steward may issue no further action, a warning, a reprimand or a 5-second penalty; ${PENALTY_TEXT[penalty]} needs the Chief Steward.`);
    }
    const result = resultOf(world, inc.year, inc.round);
    const res = publishDecision(world, inc.id, penalty, `Steward — ${agent.name}`, result);
    if (!res.ok) return fail(res.message);
    sendMessage(world, role, ['chief-steward', 'comms-officer'], 'stewarding-decision', `Steward decision: ${offence} — ${d.name}`, `${res.message} Case: ${offence} on lap ${inc.lap} at ${inc.grandPrix}. Decided by Steward ${agent.name}. Evidence: ${inc.evidence.filter((e) => e.available).length} of ${inc.evidence.length} sources. Rule: ${inc.regulations.join(', ')}.`, inc.id);
    return ok(res.message);
  }

  // Chief Steward.
  if (MAJOR_PENALTIES.includes(penalty)) {
    if (world.roles.approvals.some((a) => a.incidentId === inc.id && a.status === 'pending')) {
      return fail('An approval request for this case is already waiting for the FIA President.');
    }
    const avail = inc.evidence.filter((e) => e.available).length;
    const req: ApprovalRequest = {
      id: newApprovalId(),
      at: Date.now(),
      year: inc.year,
      round: inc.round,
      incidentId: inc.id,
      penalty,
      requestedBy: role,
      status: 'pending',
      decidedBy: null,
      note: '',
    };
    world.roles.approvals.unshift(req);
    if (world.roles.approvals.length > 40) world.roles.approvals.length = 40;
    sendMessage(world, role, 'president', 'urgent-notice', `Approval needed: ${PENALTY_TEXT[penalty]} — ${d.name}`, `The Chief Steward (${agent.name}) asks the FIA President to approve a ${PENALTY_TEXT[penalty]} for ${d.name} (${offence}, lap ${inc.lap}, ${inc.grandPrix}). Recorded: ${inc.description} Evidence: ${avail} of ${inc.evidence.length} sources. Recommended call: ${PENALTY_TEXT[inc.recommended]}. ${OFFENCE_GUIDE[inc.offence].article}: ${OFFENCE_GUIDE[inc.offence].rule} No penalty is applied until the President decides.`, inc.id);
    return ok(`Approval requested from the FIA President: ${PENALTY_TEXT[penalty]} for ${d.name}. No penalty is applied until the President decides.`);
  }
  if (!CHIEF_PENALTIES.includes(penalty)) return fail(`${PENALTY_TEXT[penalty]} is not a penalty the Chief Steward can issue.`);
  const result = resultOf(world, inc.year, inc.round);
  const res = publishDecision(world, inc.id, penalty, `Chief Steward — ${agent.name}`, result);
  if (!res.ok) return fail(res.message);
  sendMessage(world, role, ['comms-officer', 'race-director'], 'stewarding-decision', `Stewarding decision: ${offence} — ${d.name}`, `${res.message} Case: ${offence} on lap ${inc.lap} at ${inc.grandPrix}. Decided by Chief Steward ${agent.name}. Evidence: ${inc.evidence.filter((e) => e.available).length} of ${inc.evidence.length} sources. Rule: ${inc.regulations.join(', ')}.`, inc.id);
  return ok(res.message);
}

/* ------------------------------------------------------------------ */
/* Publishing source                                                   */
/* ------------------------------------------------------------------ */

interface Publishable {
  refId: string;
  title: string;
  body: string;
  tone: 'info' | 'good' | 'bad' | 'critical';
  already: boolean;
}

/** The next recorded decision document or race result that has not been announced. */
export function nextPublishable(world: World): Publishable | null {
  const pub = new Set(world.roles.publishedRefs);
  const doc = world.stewardDept.documents.find((d) => d && !pub.has(d.id));
  if (doc) {
    return {
      refId: doc.id,
      title: `FIA official: ${doc.number} — ${doc.driver}: ${doc.penalty}`,
      body: `${doc.decision} Grand Prix: ${doc.grandPrix}, round ${doc.round}, session ${doc.session}. Decided by: ${doc.decidedBy}. The decision is made under our Game rulebook (model).`,
      tone: doc.penalty === 'No further action' ? 'info' : 'critical',
      already: false,
    };
  }
  const result = [...world.results].reverse().find((r) => r && !pub.has(r.id));
  if (result) {
    const win = result.classification[0];
    if (!win) return null;
    const winner = driverName(world, win.driverId);
    const team = getTeam(world, win.teamId);
    const fl = result.classification.find((e) => e.fastestLap);
    return {
      refId: result.id,
      title: `FIA official: ${winner} wins the ${result.circuitName} Grand Prix`,
      body: `${winner} (${team.name}) is classified first${win.time != null ? ` with a time of ${win.time.toFixed(3)} s` : ''}. Classified cars: ${result.classification.filter((e) => !e.dsq).length}; disqualified: ${result.classification.filter((e) => e.dsq).length}. Fastest lap: ${fl ? driverName(world, fl.driverId) : 'none'}. Weather: ${result.weather}. Points scale: ${pointsSystemOf(world).label}. Round ${result.round} of ${result.year}.`,
      tone: 'good',
      already: false,
    };
  }
  return null;
}

/* ------------------------------------------------------------------ */
/* Dashboards                                                          */
/* ------------------------------------------------------------------ */

function raceInfoFor(world: World, role: FiaRoleId): string[] {
  const r = world.lastRace;
  if (!r) return ['No session has been run yet. Start a race weekend from the HQ to give this role data.'];
  const lines: string[] = [];
  const running = r.cars.filter((c) => c.status === 'running').length;
  lines.push(`Round ${r.round} · ${r.circuit.name} · lap ${r.lap} of ${r.totalLaps} · ${r.finalized ? 'finished' : r.status} · flag ${r.flag}${r.flagCause ? ` (${r.flagCause})` : ''} · ${running}/${r.cars.length} cars running`);
  const sector = world.roles.marshalSector;
  switch (role) {
    case 'president':
      lines.push(`Reputation ${world.reputation.toFixed(0)}/100 · public opinion ${world.publicOpinion.toFixed(0)}/100 · open cases ${countOpenCases(world)} · pending approvals ${world.roles.approvals.filter((a) => a.status === 'pending').length}`);
      break;
    case 'race-director':
      lines.push(`Pit lane ${r.pitClosed ? 'CLOSED' : 'OPEN'} · penalties issued ${r.penaltiesIssued.length} · recorded incidents ${r.incidents.length} · safety car until lap ${r.safetyCarUntilLap}`);
      break;
    case 'chief-steward': {
      const open = undecidedCases(world);
      const referrals = world.roles.approvals.filter((a) => a.status === 'pending').length;
      lines.push(`Open steward cases ${open.length} · major penalties waiting for the FIA President ${referrals} · department documents ${world.stewardDept.documents.length} · referee calls this round ${world.steward.decisions.filter((d) => d.year === world.year && d.round === r.round).length}`);
      break;
    }
    case 'steward': {
      const open = undecidedCases(world);
      const next = open[0];
      lines.push(`Cases waiting for a steward ${open.length} · next case ${next ? `${OFFENCE_LABEL[next.offence]} — ${driverName(world, next.driverId)} (lap ${next.lap}, evidence ${next.evidence.filter((e) => e.available).length} of ${next.evidence.length} sources)` : 'none'} · recommendations with the Chief Steward ${world.roles.messages.filter((m) => m.from === 'steward' && m.to === 'chief-steward' && m.kind === 'incident-report').length}`);
      break;
    }
    case 'technical-delegate': {
      const lowest = world.teams.slice().sort((a, b) => a.reliability - b.reliability)[0];
      const below = world.teams.filter((t) => t.reliability < MIN_RELIABILITY_INDEX).length;
      lines.push(`Teams inspected ${world.teams.length} · teams below the model scrutineering minimum (${MIN_RELIABILITY_INDEX}) ${below} · lowest team reliability index ${lowest ? `${lowest.name} ${lowest.reliability.toFixed(1)}` : 'none'} · car numbers on the grid ${new Set(world.drivers.filter((d) => !d.retired).map((d) => d.number)).size} of ${world.drivers.filter((d) => !d.retired).length}`);
      break;
    }
    case 'scrutineer': {
      const damaged = r.cars.filter((c) => c.damage > 0).length;
      const compounds = [...new Set(r.cars.map((c) => c.tyre))];
      lines.push(`Cars in the last session ${r.cars.length} · tyres on the cars ${compounds.join(', ')} · recorded pit stops ${r.pitStops.length} · cars with recorded damage ${damaged} · component parts recorded by the game: none`);
      break;
    }
    case 'sporting-delegate': {
      const threshold = regValue(world, 'penaltyPoints', 12);
      const near = world.drivers.filter((d) => !d.retired && d.penaltyPoints >= threshold - 2).length;
      lines.push(`Penalty-point limit ${threshold} · drivers within 2 points ${near} · pending grid penalties ${Object.values(world.gridPenalties).filter((v) => v > 0).length} · pending time penalties ${Object.values(world.timePenalties).filter((v) => v > 0).length} · pending disqualifications ${world.pendingDsq.length}`);
      break;
    }
    case 'safety-delegate': {
      const barriers = r.incidents.filter((i) => i.type === 'barrier' || i.type === 'off-track').length;
      lines.push(`Weather ${r.weather.condition}, wetness ${pct(r.weather.wetness)} · circuit difficulty ${r.circuit.difficulty}/100 · barrier or off-track events ${barriers} · high severity ${r.incidents.filter((i) => i.severity === 'high').length}`);
      break;
    }
    case 'medical-delegate': {
      const heavy = r.incidents.filter((i) => i.severity === 'high');
      lines.push(`High-severity incidents ${heavy.length} · drivers involved ${new Set(heavy.flatMap((i) => i.cars)).size} · retirements ${r.cars.filter((c) => c.status === 'retired').length} · injuries recorded by the game: none (not simulated)`);
      break;
    }
    case 'clerk': {
      const counts: Record<1 | 2 | 3, number> = { 1: 0, 2: 0, 3: 0 };
      for (const i of r.incidents) counts[sectorOfFrac(i.frac)] += 1;
      lines.push(`Track ${r.weather.condition}, wetness ${pct(r.weather.wetness)} · incidents by sector S1 ${counts[1]} / S2 ${counts[2]} / S3 ${counts[3]} · marshal post sector ${sector}`);
      break;
    }
    case 'marshal': {
      const inc = r.incidents.filter((i) => sectorOfFrac(i.frac) === sector);
      const latest = inc[0];
      lines.push(`Assigned sector ${sector} · recorded incidents in the sector ${inc.length}${latest ? ` · latest: ${latest.description}` : ''} · local flag ${r.flagSector === sector ? r.flag : 'none'}`);
      break;
    }
    case 'pit-official':
      lines.push(`Pit lane ${r.pitClosed ? 'CLOSED' : 'OPEN'} · pit stops recorded ${r.pitStops.length} · unsafe releases recorded ${r.incidents.filter((i) => i.type === 'unsafe-release').length} · pit-lane speed trace: not recorded`);
      break;
    case 'timing-official': {
      const result = resultOf(world, r.year, r.round);
      lines.push(`Fastest lap ${r.fastestLap ? `${driverName(world, r.fastestLap.driverId)} ${formatLapTime(r.fastestLap.lapMs)}` : 'none recorded'} · classification ${result ? `${result.classification.length} cars` : 'not published yet'} · replay frames ${r.replay.length}`);
      break;
    }
    case 'championship-admin': {
      const leader = computeStandings(world)[0];
      lines.push(`Recorded results ${world.results.length} · points scale ${pointsSystemOf(world).label} · leader ${leader ? `${leader.name} ${leader.points} pts` : 'none yet'}`);
      break;
    }
    case 'comms-officer': {
      const next = nextPublishable(world);
      lines.push(`Decision documents ${world.stewardDept.documents.length} · recorded results ${world.results.length} · published items ${world.roles.publishedRefs.length} · next to publish: ${next ? next.title : 'nothing new'}`);
      break;
    }
  }
  return lines;
}

function routineTasks(world: World, role: FiaRoleId): RoleTaskItem[] {
  const tasks: RoleTaskItem[] = [];
  const round = activeRound(world);
  const done = (action: RolePermission) => world.roles.log.some((l) => l.ok && l.role === role && l.action === action && l.round === round && l.year === world.year);
  const add = (action: RolePermission, title: string, detail: string) => tasks.push({ id: `task-${action}`, title, detail, kind: 'task', action });
  const race = world.lastRace;
  const sector = world.roles.marshalSector;

  switch (role) {
    case 'president':
      if (!done('president.oversee')) add('president.oversee', 'Review the whole FIA', 'Check department performance, open cases and pending approvals.');
      break;
    case 'race-director':
      if (race && !done('race.brief')) add('race.brief', 'Send the Race Control brief', 'Summarise the recorded session for the Clerk, Marshal, Chief Steward and Communications.');
      if (race && !race.finalized && race.flag === 'red') tasks.push({ id: 'task-restart', title: 'Session suspended', detail: 'Decide when to restart the session. Restart sends the cars out behind the Safety Car.', kind: 'decision', action: 'race.flag' });
      break;
    case 'chief-steward': {
      const open = undecidedCases(world);
      if (open.length && !done('steward.review')) add('steward.review', `Consistency review: ${OFFENCE_LABEL[open[0].offence]}`, `Compare the case for ${driverName(world, open[0].driverId)} with earlier calls this season.`);
      break;
    }
    case 'steward': {
      const inc = undecidedCases(world)[0];
      if (inc && !hasMessage(world, 'steward', 'chief-steward', 'incident-report', inc.id)) {
        tasks.push({ id: `task-rec-${inc.id}`, title: `Recommend a call: ${OFFENCE_LABEL[inc.offence]} — ${driverName(world, inc.driverId)}`, detail: `Lap ${inc.lap}, ${inc.grandPrix}. No recommendation is with the Chief Steward yet.`, kind: 'task', action: 'steward.recommend', incidentId: inc.id });
      }
      break;
    }
    case 'technical-delegate':
      if (!done('tech.inspect')) add('tech.inspect', 'Technical compliance inspection', 'Check the recorded team technical indices and car numbers against the game scrutineering model.');
      break;
    case 'sporting-delegate':
      if (!done('sporting.monitor')) add('sporting.monitor', 'Sporting compliance check', 'Check pending grid and time penalties, pending disqualifications and penalty points.');
      break;
    case 'safety-delegate':
      if (race && !done('safety.assess')) {
        const danger = !race.finalized && (race.weather.wetness >= 0.6 || race.incidents.some((i) => i.severity === 'high' && (i.type === 'barrier' || i.type === 'off-track') && race.lap - i.lap <= 3));
        add('safety.assess', danger ? 'Assess dangerous conditions' : 'Assess safety conditions', danger ? 'Recorded conditions reach the model threshold for a suspension recommendation. The Race Director decides.' : 'Review weather and recorded barrier events from the session.');
      }
      if (race && !done('safety.report')) add('safety.report', 'Publish the safety review', 'Send the circuit and session safety review to the Race Director, Clerk and President.');
      break;
    case 'medical-delegate':
      if (race && !done('medical.assess')) add('medical.assess', 'Review driver incident exposure', 'List drivers in recorded high-severity incidents. The game records no injuries.');
      if (!done('medical.report')) add('medical.report', 'Send the medical readiness statement', 'State what the game records and what it does not (no injuries, fitness or medical car).');
      break;
    case 'clerk':
      if (race) {
        if (world.roles.marshalAssignedRound !== roundKey(world)) add('clerk.assign-marshals', 'Assign the marshal post', 'Give the marshal post to the sector with the most recorded incidents.');
        if (!done('clerk.conditions')) add('clerk.conditions', 'Report track conditions', 'Send weather, flag, pit lane and incidents by sector to the Safety Delegate and Race Director.');
      }
      break;
    case 'marshal':
      if (race) {
        if (!done('marshal.conditions')) add('marshal.conditions', `Report sector ${sector} conditions`, 'Send the weather and recorded incidents in the assigned sector.');
        const unreported = race.incidents.filter((i) => sectorOfFrac(i.frac) === sector && !hasMessage(world, 'marshal', 'race-director', 'incident-report', i.id)).slice(0, 3);
        for (const ri of unreported) {
          tasks.push({ id: `task-mrep-${ri.id}`, title: `Report incident: ${ri.description}`, detail: `Sector ${sector}, lap ${ri.lap}, lap fraction ${ri.frac.toFixed(3)}. Not yet reported to Race Control.`, kind: 'task', action: 'marshal.report', raceIncidentId: ri.id });
        }
        if (!race.finalized && race.flag === 'green') {
          const target = race.incidents.filter((i) => sectorOfFrac(i.frac) === sector).sort((a, b) => b.t - a.t)[0];
          if (target) tasks.push({ id: 'task-mflag', title: `Show a local yellow in sector ${sector}`, detail: `Recorded incident: ${target.description}`, kind: 'decision', action: 'marshal.flag', raceIncidentId: target.id });
        }
      }
      break;
    case 'scrutineer':
      if (race && !done('scrutineer.inspect')) add('scrutineer.inspect', 'Scrutinise the cars', 'Inspect the recorded tyres, damage, stops and team indices of the last session.');
      break;
    case 'pit-official': {
      if (race && !done('pit.monitor')) add('pit.monitor', 'Monitor pit stops', 'Report stops, stationary times, unsafe releases and the pit-lane state.');
      const unreported = (race ? race.incidents.filter((i) => i.type === 'unsafe-release' && !hasMessage(world, 'pit-official', 'chief-steward', 'incident-report', i.id)) : []).slice(0, 3);
      for (const ri of unreported) {
        tasks.push({ id: `task-pit-${ri.id}`, title: `Report unsafe release: lap ${ri.lap}`, detail: ri.description, kind: 'task', action: 'pit.report', raceIncidentId: ri.id });
      }
      break;
    }
    case 'timing-official':
      if (race && resultOf(world, race.year, race.round)) {
        if (!done('timing.validate')) add('timing.validate', 'Validate timing', 'Check positions, finish times, lap counts and the fastest lap against the race record.');
        if (!done('timing.report')) add('timing.report', 'Send the official timing summary', 'Send the classification summary to the Championship Administrator and Communications.');
      }
      break;
    case 'championship-admin':
      if (!done('champ.verify')) add('champ.verify', 'Check championship points', 'Recompute the standings from the recorded results and correct any mismatch.');
      if (world.results.length && !done('champ.standings')) add('champ.standings', 'Publish the standings', 'Send the standings calculated from the recorded results to Communications and the President.');
      break;
    case 'comms-officer': {
      const next = nextPublishable(world);
      if (next) tasks.push({ id: 'task-comms.publish', title: `Publish: ${next.title}`, detail: 'Compiled from recorded decisions and results only.', kind: 'task', action: 'comms.publish' });
      break;
    }
  }
  return tasks;
}

function pendingDecisions(world: World, role: FiaRoleId): RoleTaskItem[] {
  const decisions: RoleTaskItem[] = [];
  if (role === 'president') {
    for (const a of world.roles.approvals.filter((x) => x.status === 'pending').slice(0, 5)) {
      const inc = world.stewardDept.incidents.find((i) => i.id === a.incidentId);
      const d = inc ? driverName(world, inc.driverId) : 'unknown driver';
      decisions.push({
        id: `dec-apr-${a.id}`,
        title: `Approve ${PENALTY_TEXT[a.penalty]}: ${inc ? OFFENCE_LABEL[inc.offence] : 'case'} — ${d}`,
        detail: inc ? `Lap ${inc.lap}, ${inc.grandPrix}. Requested by the Chief Steward. Recommended call: ${PENALTY_TEXT[inc.recommended]}. Evidence: ${inc.evidence.filter((e) => e.available).length} of ${inc.evidence.length} sources.` : 'The case record is missing.',
        kind: 'decision',
        action: 'president.approve',
        approvalId: a.id,
        penalty: a.penalty,
      });
    }
    return decisions;
  }
  if (role === 'steward' || role === 'chief-steward') {
    for (const inc of undecidedCases(world).slice(0, 5)) {
      const d = driverName(world, inc.driverId);
      const rec = inc.recommended;
      let note = '';
      if (role === 'steward' && !STEWARD_PENALTIES.includes(rec)) note = ` Above a Steward's authority: the Chief Steward decides. A Steward may still issue no further action, a warning, a reprimand or a 5-second penalty.`;
      if (role === 'chief-steward' && MAJOR_PENALTIES.includes(rec)) note = ' Major penalty: needs FIA President approval. The request is sent when the Chief Steward rules.';
      decisions.push({
        id: `dec-${inc.id}`,
        title: `${OFFENCE_LABEL[inc.offence]} — ${d}`,
        detail: `Lap ${inc.lap}, ${inc.grandPrix}. Recommended: ${PENALTY_TEXT[rec]}.${note}`,
        kind: 'decision',
        action: 'steward.decide',
        incidentId: inc.id,
        penalty: rec,
      });
    }
  }
  return decisions;
}

/** Everything the dashboard of one role shows. All lines come from real game state. */
export function roleDashboard(world: World, role: FiaRoleId): RoleDashboard {
  const def = ROLE_BY_ID[role];
  const dept = world.departments.find((d) => d.id === def.dept);
  const staff = dept?.staff ?? [];
  const morale = staff.length ? Math.round(staff.reduce((s, x) => s + x.morale, 0) / staff.length) : 0;
  const agent = agentOf(world, role);
  const inboxMessages = inbox(world, role);
  const tasks = [...pendingDecisions(world, role), ...routineTasks(world, role)];
  const recent = world.roles.log.filter((l) => l.role === role).slice(0, 8);
  const oversight = ROLE_DEFS.map((r) => {
    const last = world.roles.log.find((l) => l.role === r.id);
    return {
      role: r.id,
      title: r.title,
      unread: unreadCount(world, r.id),
      pending: pendingDecisions(world, r.id).length + routineTasks(world, r.id).length,
      lastAction: last ? last.summary : 'No action yet.',
    };
  });
  return {
    role,
    title: def.title,
    deptId: def.dept,
    deptName: dept?.name ?? def.dept,
    deptHead: dept?.head ?? '—',
    deptPerformance: dept?.performance ?? 0,
    deptBudget: dept?.budget ?? 0,
    deptStaff: staff.length,
    deptMorale: morale,
    mode: world.roles.mode,
    active: world.roles.activeRole === role,
    responsibilities: def.responsibilities,
    permissions: permissionsOf(role).map((id) => ({ id, label: PERMISSION_LABEL[id] })),
    tasks: tasks.filter((t) => t.kind === 'task'),
    decisions: tasks.filter((t) => t.kind === 'decision'),
    notifications: inboxMessages,
    unread: unreadCount(world, role),
    recent,
    raceInfo: raceInfoFor(world, role),
    agent: { name: agent.name, authority: agent.authority, decisions: agent.decisions, refused: agent.refused, history: agent.history.slice(0, 8) },
    oversight,
  };
}

/* ------------------------------------------------------------------ */
/* AI agents: one per role, routine round work from real data          */
/* ------------------------------------------------------------------ */

export interface AgentRunResult {
  ran: boolean;
  acted: number;
  refused: number;
  round: string;
  actions: { role: FiaRoleId; action: RolePermission; ok: boolean; message: string }[];
}

/**
 * Run the role agents for the current round. Each agent uses only its own
 * permissions through `doRoleAction`, so an out-of-authority action would be
 * refused and logged. Agents never issue penalties, approve major penalties,
 * set flags or change steward decisions: those wait for the role holder.
 * Runs once per round; safe to call again.
 */
export function runRoleAgents(world: World): AgentRunResult {
  const key = roundKey(world);
  if (world.roles.agentRound === key) return { ran: false, acted: 0, refused: 0, round: key, actions: [] };
  const race = world.lastRace;
  const calls: { role: FiaRoleId; input: RoleActionInput }[] = [];
  const add = (role: FiaRoleId, input: RoleActionInput) => calls.push({ role, input });

  // Marshal: report recorded incidents in the assigned sector that have no report yet.
  const sector = world.roles.marshalSector;
  if (race) {
    let marshalReports = 0;
    for (const ri of race.incidents) {
      if (sectorOfFrac(ri.frac) !== sector) continue;
      if (hasMessage(world, 'marshal', 'race-director', 'incident-report', ri.id)) continue;
      add('marshal', { action: 'marshal.report', raceIncidentId: ri.id });
      marshalReports += 1;
      if (marshalReports >= 3) break;
    }
    add('marshal', { action: 'marshal.conditions' });
    if (world.roles.marshalAssignedRound !== key) add('clerk', { action: 'clerk.assign-marshals' });
    add('clerk', { action: 'clerk.conditions' });
    add('race-director', { action: 'race.brief' });
    add('scrutineer', { action: 'scrutineer.inspect' });
    add('technical-delegate', { action: 'tech.inspect' });
    add('pit-official', { action: 'pit.monitor' });
    for (const ri of race.incidents.filter((i) => i.type === 'unsafe-release' && !hasMessage(world, 'pit-official', 'chief-steward', 'incident-report', i.id)).slice(0, 3)) {
      add('pit-official', { action: 'pit.report', raceIncidentId: ri.id });
    }
    add('safety-delegate', { action: 'safety.assess' });
    add('safety-delegate', { action: 'safety.report' });
    add('medical-delegate', { action: 'medical.assess' });
    add('medical-delegate', { action: 'medical.report' });
    if (resultOf(world, race.year, race.round)) {
      add('timing-official', { action: 'timing.validate' });
      add('timing-official', { action: 'timing.report' });
    }
  }
  add('sporting-delegate', { action: 'sporting.monitor' });
  add('championship-admin', { action: 'champ.verify' });
  if (world.results.length) add('championship-admin', { action: 'champ.standings' });
  add('president', { action: 'president.oversee' });

  // Steward and Chief Steward agents prepare and review open cases. They never decide a case.
  const openCase = undecidedCases(world)[0] ?? null;
  if (openCase) {
    if (!hasMessage(world, 'steward', 'chief-steward', 'incident-report', openCase.id)) {
      add('steward', { action: 'steward.recommend', incidentId: openCase.id });
    }
    if (!hasMessage(world, 'chief-steward', 'steward', 'official-instruction', openCase.id)) {
      add('chief-steward', { action: 'steward.review', incidentId: openCase.id });
    }
  }

  if (nextPublishable(world)) add('comms-officer', { action: 'comms.publish' });

  const actions: AgentRunResult['actions'] = [];
  let acted = 0;
  let refused = 0;
  for (const c of calls) {
    const res = doRoleAction(world, c.input, { role: c.role, actor: 'ai' });
    actions.push({ role: c.role, action: c.input.action, ok: res.ok, message: res.message });
    if (res.ok) acted += 1;
    else refused += 1;
  }
  world.roles.agentRound = key;
  return { ran: true, acted, refused, round: key, actions };
}
