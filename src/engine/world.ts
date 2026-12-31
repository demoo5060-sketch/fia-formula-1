import type {
  CaseType,
  Contract,
  Department,
  DeptId,
  Driver,
  FinanceBudget,
  FinanceCategory,
  Investigation,
  Mode,
  NewsItem,
  RaceResult,
  Regulation,
  SeasonArchive,
  StandingsRow,
  Staff,
  Team,
  World,
  WorldPreset,
} from './types';
import {
  buildCircuits,
  buildDepartments,
  buildDeptReport,
  buildDrivers,
  buildTeams,
  cloneRegulations,
  departmentPerformance,
  driverCode,
  personName,
  pickRaceNumber,
  TEAM_TEMPLATES,
} from './data';
import { defaultCamera } from './camera';
import { Rng, clamp, round2, uid } from './rng';
import { createStewardDept } from './steward-dept';
import { createRolesState } from './role-defs';
import {
  BUDGET_LIMITS,
  auditAllowance,
  balance,
  budgetCapLevel,
  clampBudgetLine,
  contractBreaches,
  contractSubjectName,
  createFinanceState,
  fineForOverage,
  makeDriverContract,
  pointsForOverage,
  prizePayout,
  prizePot,
  recurringIncome,
  seasonCost,
  seasonIncome,
  staffShortfall,
} from './finance';

export const POINTS = [25, 18, 15, 12, 10, 8, 6, 4, 2, 1];
/**
 * Points scales. Index matches the `pointsSystem` regulation value.
 * These are our model of each era's scale: 0 = 2010-2026 scale with a
 * fastest-lap point for the top ten, 1 = 2003-2009, 2 = 1991-2002.
 */
export const POINTS_SYSTEMS: { points: number[]; fastestLapPoint: boolean; label: string }[] = [
  { points: [25, 18, 15, 12, 10, 8, 6, 4, 2, 1], fastestLapPoint: true, label: '25-18-15-12-10-8-6-4-2-1 + fastest lap point (2010-2026 scale)' },
  { points: [10, 8, 6, 5, 4, 3, 2, 1], fastestLapPoint: false, label: '10-8-6-5-4-3-2-1, no fastest lap point (2003-2009 scale)' },
  { points: [10, 6, 4, 3, 2, 1], fastestLapPoint: false, label: '10-6-4-3-2-1, no fastest lap point (1992-2002 scale)' },
];
export const WORLD_VERSION = 2;

/** The points scale in force for this world. */
export function pointsSystemOf(world: World): { value: number; points: number[]; fastestLapPoint: boolean; label: string } {
  const raw = world.regulations?.find((r) => r.id === 'pointsSystem')?.value ?? 0;
  const value = clamp(Math.round(raw), 0, POINTS_SYSTEMS.length - 1);
  return { value, ...POINTS_SYSTEMS[value] };
}

export interface CreateOptions {
  mode: Mode;
  preset?: WorldPreset;
  seed?: number;
  races?: number;
  difficulty?: number;
  presidentName?: string;
  championshipName?: string;
  teamCount?: number;
  scenarioId?: string;
  year?: number;
}

export function rngOf(world: World): Rng {
  return new Rng(world.rngState);
}

export function saveRng(world: World, rng: Rng): void {
  world.rngState = rng.state >>> 0;
}

export function getDriver(world: World, id: string): Driver {
  const d = world.drivers.find((x) => x.id === id);
  if (!d) throw new Error(`Unknown driver ${id}`);
  return d;
}

export function getTeam(world: World, id: string): Team {
  const t = world.teams.find((x) => x.id === id);
  if (!t) throw new Error(`Unknown team ${id}`);
  return t;
}

export function getDept(world: World, id: DeptId): Department | undefined {
  return world.departments.find((d) => d.id === id);
}

export function shortDriverName(name: string): string {
  const parts = name.split(' ');
  return `${parts[0][0]}. ${parts.slice(1).join(' ')}`;
}

export function driverRating(d: Driver): number {
  return Math.round(d.pace * 0.4 + d.racecraft * 0.26 + d.consistency * 0.2 + d.fitness * 0.14);
}

export function addNews(world: World, title: string, body: string, tone: NewsItem['tone'] = 'info'): void {
  world.news.unshift({
    id: uid('news'),
    year: world.year,
    round: world.raceIndex + 1,
    title,
    body,
    tone,
  });
  if (world.news.length > 80) world.news.length = 80;
}

export function logFinance(world: World, label: string, amount: number, category: FinanceCategory = 'entry'): void {
  world.financeLog.unshift({
    year: world.year,
    round: world.raceIndex + 1,
    label,
    amount: round2(amount),
    category,
  });
  if (world.financeLog.length > 200) world.financeLog.length = 200;
}

/** Points for a finishing position under a points scale (0 = current scale). */
export function pointsFor(position: number, systemValue = 0): number {
  const sys = POINTS_SYSTEMS[clamp(Math.round(systemValue), 0, POINTS_SYSTEMS.length - 1)];
  return position >= 1 && position <= sys.points.length ? sys.points[position - 1] : 0;
}

/** The fastest-lap bonus in this scale (0 when the scale has no bonus). */
export function fastestLapBonus(systemValue = 0): number {
  return POINTS_SYSTEMS[clamp(Math.round(systemValue), 0, POINTS_SYSTEMS.length - 1)].fastestLapPoint ? 1 : 0;
}

/* ------------------------------------------------------------------ */
/* World creation                                                      */
/* ------------------------------------------------------------------ */

export function createWorld(opts: CreateOptions): World {
  const seedNum = (opts.seed ?? Math.floor(Math.random() * 2 ** 31)) >>> 0;
  const rng = new Rng(seedNum);
  const preset = opts.preset ?? 'fictional';
  const year = opts.year ?? 2027;
  const regulations = cloneRegulations();
  const budgetCap = regulations.find((r) => r.id === 'budgetCap')?.value ?? 135;
  const templates = TEAM_TEMPLATES[preset].slice(0, clamp(opts.teamCount ?? 10, 6, 10));
  const teams = buildTeams(templates, rng, budgetCap);
  const drivers = buildDrivers(rng, teams, year);
  for (const d of drivers) {
    const t = teams.find((x) => x.id === d.teamId);
    if (t) t.driverIds.push(d.id);
  }
  const departments = buildDepartments(rng, year);
  const circuits = buildCircuits(preset);
  const raceCount = clamp(opts.races ?? 12, 3, circuits.length);
  const calendar = circuits.slice(0, raceCount).map((circuit, i) => ({
    round: i + 1,
    circuit,
  }));

  const world: World = {
    version: WORLD_VERSION,
    mode: opts.mode,
    preset,
    championshipName: opts.championshipName ?? 'FIA Formula 1 World Championship',
    presidentName: opts.presidentName?.trim() || 'Adam',
    year,
    difficulty: opts.difficulty ?? 1,
    seed: String(seedNum),
    rngState: (seedNum ^ 0x9e3779b9) >>> 0,
    teams,
    drivers,
    departments,
    regulations,
    calendar,
    raceIndex: 0,
    results: [],
    cases: [],
    decisions: [],
    news: [],
    regulationHistory: [],
    archive: [],
    reputation: 62,
    publicOpinion: 55,
    fiaFunds: 85,
    gridPenalties: {},
    timePenalties: {},
    pointDeductions: {},
    seasonComplete: false,
    scenarioId: opts.scenarioId ?? null,
    forcedWeather: null,
    created: Date.now(),
    updated: Date.now(),
    lastRace: null,
    quali: null,
    financeLog: [],
    pendingDsq: [],
    // Replaced at once by createFinanceState, which needs the finished world.
    finance: {
      budget: { staff: 20, travel: 8, development: 16 },
      agreements: [],
      contracts: [],
      capCases: [],
      limits: { maxSeasons: 4, maxValue: 18 },
      auditsLeft: 1,
      paidRound: null,
    },
    steward: { pending: null, nextLap: 3, decisions: [], correct: 0, wrong: 0, streak: 0, pressure: 0, complaints: 0, reviewedIds: [] },
    stewardDept: createStewardDept(),
    roles: createRolesState(),
    camera: defaultCamera(),
  };

  addNews(
    world,
    `${world.presidentName} elected FIA President`,
    `The FIA General Assembly has confirmed ${world.presidentName} as President. The new administration inherits a ${world.calendar.length}-round championship and a mandate to modernise governance.`,
    'good',
  );
  world.finance = createFinanceState(world);
  addNews(
    world,
    'Season opens with a full grid',
    `${world.teams.length} teams and ${world.drivers.length} drivers are entered for ${world.year}. The first round is the ${world.calendar[0].circuit.name}.`,
    'info',
  );
  return world;
}


/* ------------------------------------------------------------------ */
/* Standings                                                           */
/* ------------------------------------------------------------------ */

export function seasonResults(world: World): RaceResult[] {
  return world.results.filter((r) => r.year === world.year);
}

export function computeStandings(world: World): StandingsRow[] {
  const rows = new Map<string, StandingsRow>();
  for (const d of world.drivers) {
    if (d.retired) continue;
    const t = world.teams.find((x) => x.id === d.teamId);
    if (!t) continue;
    rows.set(d.id, {
      driverId: d.id,
      name: d.name,
      code: d.code,
      teamId: t.id,
      teamName: t.name,
      color: t.color,
      points: 0,
      wins: 0,
      position: 0,
    });
  }
  for (const result of seasonResults(world)) {
    for (const entry of result.classification) {
      const row = rows.get(entry.driverId);
      if (!row) continue;
      row.points += entry.dsq ? 0 : entry.points;
      if (!entry.dsq && entry.position === 1) row.wins += 1;
    }
  }
  // Steward points deductions come off the championship total.
  for (const row of rows.values()) {
    const deduction = world.pointDeductions?.[row.driverId] ?? 0;
    if (deduction > 0) row.points = Math.max(0, row.points - deduction);
  }
  const sorted = [...rows.values()].sort((a, b) => b.points - a.points || b.wins - a.wins || a.name.localeCompare(b.name));
  sorted.forEach((r, i) => {
    r.points = round2(r.points);
    r.position = i + 1;
  });
  return sorted;
}

export function computeTeamStandings(world: World): { teamId: string; name: string; color: string; points: number; wins: number; position: number }[] {
  const rows = world.teams.map((t) => ({ teamId: t.id, name: t.name, color: t.color, points: 0, wins: 0, position: 0 }));
  const byId = new Map(rows.map((r) => [r.teamId, r]));
  for (const result of seasonResults(world)) {
    for (const entry of result.classification) {
      const row = byId.get(entry.teamId);
      if (!row) continue;
      row.points += entry.dsq ? 0 : entry.points;
    }
    if (result.classification[0] && !result.classification[0].dsq) {
      const winnerTeam = byId.get(result.classification[0].teamId);
      if (winnerTeam) winnerTeam.wins += 1;
    }
  }
  const sorted = rows.sort((a, b) => b.points - a.points || b.wins - a.wins || a.name.localeCompare(b.name));
  sorted.forEach((r, i) => {
    r.points = round2(r.points);
    r.position = i + 1;
  });
  return sorted;
}

/** Recompute season points stored on drivers and teams. */
export function recalculatePoints(world: World): void {
  const standings = computeStandings(world);
  for (const d of world.drivers) d.points = 0;
  for (const row of standings) {
    const d = world.drivers.find((x) => x.id === row.driverId);
    if (d) d.points = row.points;
  }
  const teamStandings = computeTeamStandings(world);
  for (const t of world.teams) t.points = 0;
  for (const row of teamStandings) {
    const t = world.teams.find((x) => x.id === row.teamId);
    if (t) t.points = row.points;
  }
}

export function nextRound(world: World): { round: number; circuitName: string; country: string } | null {
  const round = world.calendar[world.raceIndex];
  if (!round) return null;
  return { round: round.round, circuitName: round.circuit.name, country: round.circuit.country };
}

/* ------------------------------------------------------------------ */
/* Departments                                                         */
/* ------------------------------------------------------------------ */

export function refreshDepartment(world: World, dept: Department): void {
  dept.performance = departmentPerformance(dept);
  dept.head = dept.staff.length ? dept.staff[0].name : 'Vacant';
  dept.report = buildDeptReport(dept);
  const presidency = getDept(world, 'presidency');
  if (presidency) presidency.head = world.presidentName;
}

export function candidatesFor(world: World, deptId: DeptId): Staff[] {
  const dept = getDept(world, deptId);
  if (!dept) return [];
  const rng = rngOf(world);
  const role = dept.staff[0]?.role ?? 'Specialist';
  const list: Staff[] = [];
  for (let i = 0; i < 3; i++) {
    const skill = rng.int(62, 95);
    list.push({
      id: uid('cand'),
      name: personName(rng),
      role,
      skill,
      salary: Math.round((0.9 + skill * 0.022 + rng.range(0, 0.4)) * 10) / 10,
      morale: rng.int(66, 90),
      since: world.year,
    });
  }
  saveRng(world, rng);
  return list.sort((a, b) => b.skill - a.skill);
}

export function hireStaff(world: World, deptId: DeptId, candidate: Staff): { ok: boolean; message: string } {
  const dept = getDept(world, deptId);
  if (!dept) return { ok: false, message: 'Department not found.' };
  const fee = Math.max(0.5, candidate.salary * 0.6);
  if (world.fiaFunds < fee) return { ok: false, message: `Not enough FIA funds. Signing fee is $${fee.toFixed(1)}M.` };
  world.fiaFunds = round2(world.fiaFunds - fee);
  logFinance(world, `Signing fee · ${candidate.name} (${dept.short})`, -fee, 'staff');
  dept.staff.push({ ...candidate, since: world.year });
  refreshDepartment(world, dept);
  addNews(world, `${dept.name} hires ${candidate.name}`, `${candidate.name} joins as ${candidate.role} with a skill rating of ${candidate.skill}. Signing fee: $${fee.toFixed(1)}M.`, 'info');
  return { ok: true, message: `${candidate.name} hired by ${dept.name}.` };
}

export function dismissStaff(world: World, deptId: DeptId, staffId: string): { ok: boolean; message: string } {
  const dept = getDept(world, deptId);
  if (!dept) return { ok: false, message: 'Department not found.' };
  if (dept.staff.length <= 1) return { ok: false, message: 'A department must keep at least one staff member.' };
  const staff = dept.staff.find((s) => s.id === staffId);
  if (!staff) return { ok: false, message: 'Staff member not found.' };
  const severance = Math.max(0.3, staff.salary * 0.5);
  world.fiaFunds = round2(world.fiaFunds - severance);
  logFinance(world, `Severance · ${staff.name} (${dept.short})`, -severance, 'staff');
  dept.staff = dept.staff.filter((s) => s.id !== staffId);
  refreshDepartment(world, dept);
  addNews(world, `${dept.name} dismisses ${staff.name}`, `${staff.name} leaves the FIA after a review of performance. Severance: $${severance.toFixed(1)}M.`, 'bad');
  return { ok: true, message: `${staff.name} dismissed.` };
}

export function promoteStaff(world: World, deptId: DeptId, staffId: string): { ok: boolean; message: string } {
  const dept = getDept(world, deptId);
  if (!dept) return { ok: false, message: 'Department not found.' };
  const staff = dept.staff.find((s) => s.id === staffId);
  if (!staff) return { ok: false, message: 'Staff member not found.' };
  dept.staff = [staff, ...dept.staff.filter((s) => s.id !== staffId)];
  staff.role = 'Department Head';
  staff.salary = round2(staff.salary * 1.15);
  staff.morale = clamp(staff.morale + 8, 0, 100);
  if (deptId === 'presidency') dept.head = world.presidentName;
  refreshDepartment(world, dept);
  addNews(world, `${staff.name} promoted to head ${dept.name}`, `The FIA has promoted ${staff.name} to lead the department. Performance is expected to improve.`, 'good');
  return { ok: true, message: `${staff.name} promoted.` };
}

export function setDeptBudget(world: World, deptId: DeptId, budget: number): { ok: boolean; message: string } {
  const dept = getDept(world, deptId);
  if (!dept) return { ok: false, message: 'Department not found.' };
  const next = round2(clamp(budget, 2, dept.baseBudget * 2.5));
  const delta = round2(next - dept.budget);
  if (delta > world.fiaFunds) return { ok: false, message: 'Not enough FIA funds for this budget.' };
  world.fiaFunds = round2(world.fiaFunds - delta);
  if (delta !== 0) logFinance(world, `${delta > 0 ? 'Budget increase' : 'Budget release'} · ${dept.short}`, -delta, 'budget');
  dept.budget = next;
  for (const s of dept.staff) s.morale = clamp(s.morale + (delta > 0 ? 3 : delta < 0 ? -4 : 0), 0, 100);
  refreshDepartment(world, dept);
  return { ok: true, message: `${dept.name} budget set to $${next.toFixed(1)}M.` };
}

/* ------------------------------------------------------------------ */
/* Finance and contracts                                               */
/* ------------------------------------------------------------------ */

export function findStaffMember(world: World, staffId: string): { dept: Department; staff: Staff } | null {
  for (const dept of world.departments) {
    const staff = dept.staff.find((s) => s.id === staffId);
    if (staff) return { dept, staff };
  }
  return null;
}

/** Set one season budget line. The plan may not run the FIA into debt. */
export function setFinanceBudget(world: World, line: keyof FinanceBudget, value: number): { ok: boolean; message: string } {
  if (!(line in BUDGET_LIMITS)) return { ok: false, message: 'Unknown budget line.' };
  const previous = world.finance.budget[line];
  const next = clampBudgetLine(line, value);
  world.finance.budget[line] = next;
  // The audit allowance follows the development line in both directions.
  if (line === 'development') {
    world.finance.auditsLeft = clamp(world.finance.auditsLeft, 0, auditAllowance(world));
  }
  const result = balance(world);
  if (next > previous && result.net < -world.fiaFunds) {
    world.finance.budget[line] = previous;
    return { ok: false, message: `The plan would need $${Math.abs(result.net).toFixed(1)}M and the FIA holds $${world.fiaFunds.toFixed(1)}M.` };
  }
  if (next === previous) return { ok: true, message: `${BUDGET_LIMITS[line].label} line stays at $${next.toFixed(1)}M.` };
  addNews(
    world,
    `FIA budget: ${BUDGET_LIMITS[line].label} set to $${next.toFixed(1)}M`,
    `The presidency set the ${line} line for ${world.year}. The season balance is now $${result.net.toFixed(1)}M.`,
    next > previous ? 'info' : 'bad',
  );
  world.updated = Date.now();
  return { ok: true, message: `${BUDGET_LIMITS[line].label} line set to $${next.toFixed(1)}M.` };
}

/** Bill one round of FIA income and costs. Safe to call twice for one round. */
export function settleRoundFinance(world: World): { income: number; cost: number; net: number } {
  const f = world.finance;
  const round = Math.min(world.raceIndex + 1, world.calendar.length);
  const key = `${world.year}:${round}`;
  if (f.paidRound === key) return { income: 0, cost: 0, net: 0 };
  const rounds = Math.max(1, world.calendar.length);
  // Only planned commercial income is billed here. Fees and fines are banked
  // when they happen, so they are never counted a second time.
  const income = round2(recurringIncome(world) / rounds);
  const cost = round2(seasonCost(world) / rounds);
  f.paidRound = key;
  world.fiaFunds = round2(world.fiaFunds + income - cost);
  logFinance(world, `Round ${round} commercial income`, income, 'broadcast');
  logFinance(world, `Round ${round} running costs`, -cost, 'staff');

  // A short staff line hurts the people who run the sport.
  const short = staffShortfall(world);
  if (short > 0) {
    for (const dept of world.departments) {
      if (dept.id === 'presidency') continue;
      for (const s of dept.staff) s.morale = clamp(s.morale - 2, 0, 100);
    }
    world.reputation = clamp(round2(world.reputation - 0.3), 0, 100);
    world.publicOpinion = clamp(round2(world.publicOpinion - 0.2), 0, 100);
  } else {
    for (const dept of world.departments) {
      for (const s of dept.staff) s.morale = clamp(s.morale + 1, 0, 100);
    }
  }
  if (f.budget.travel < 6) {
    world.reputation = clamp(round2(world.reputation - 0.4), 0, 100);
    world.publicOpinion = clamp(round2(world.publicOpinion - 0.3), 0, 100);
  }
  world.updated = Date.now();
  return { income, cost, net: round2(income - cost) };
}

/** Audit the cost cap. A breach becomes a real investigation with real penalties. */
export function auditCostCap(world: World): { ok: boolean; message: string; breaches: number } {
  const f = world.finance;
  if (f.auditsLeft <= 0) {
    return { ok: false, message: 'No audits left. Raise the development line for the next season.', breaches: 0 };
  }
  f.auditsLeft -= 1;
  let breaches = 0;
  for (const team of world.teams) {
    const agreement = f.agreements.find((a) => a.teamId === team.id);
    const capLevel = round2(agreement?.capLevel ?? budgetCapLevel(world));
    const spend = round2(team.budget);
    if (spend <= capLevel + 0.5) continue;
    if (f.capCases.some((c) => c.teamId === team.id && c.year === world.year)) continue;
    const overage = round2(spend - capLevel);
    // The audit sits at the round that Finance shows for the cap case.
    const auditRound = world.raceIndex + 1;
    const auditCircuit = world.calendar[Math.min(world.raceIndex, world.calendar.length - 1)]?.circuit.name;
    const investigation = openCase(world, {
      type: 'technical',
      teamIds: [team.id],
      driverIds: [...team.driverIds],
      title: `Cost cap breach — ${team.name}`,
      round: auditRound,
      circuit: auditCircuit,
      description: `${team.name} declared $${spend.toFixed(1)}M of performance spend against a cost cap level of $${capLevel.toFixed(1)}M. The overage is $${overage.toFixed(1)}M. The panel must choose a financial or a sporting penalty.`,
      createdBy: 'player',
    });
    f.capCases.unshift({
      id: uid('cap'),
      caseId: investigation.id,
      teamId: team.id,
      year: world.year,
      round: world.raceIndex + 1,
      capLevel,
      spend,
      overage,
      decision: 'pending',
    });
    team.morale = clamp(team.morale - 6, 0, 100);
    breaches += 1;
    addNews(
      world,
      `Cost cap audit finds a breach at ${team.name}`,
      `The FIA audit measured $${overage.toFixed(1)}M over the cap. The case is with the technical panel. A fine, a points deduction or a disqualification from a round is possible.`,
      'critical',
    );
  }
  if (!breaches) {
    for (const team of world.teams) team.morale = clamp(team.morale + 1, 0, 100);
    addNews(world, 'Cost cap audit finds every team compliant', 'All declarations are inside the cost cap. Teams welcome the clarity.', 'good');
  }
  world.updated = Date.now();
  return {
    ok: true,
    message: breaches ? `${breaches} cost cap breach(es) found. Cases opened.` : 'No cost cap breach. Every team is compliant.',
    breaches,
  };
}

/** Check driver and staff contracts against the limits the President set. */
export function auditContracts(world: World): { ok: boolean; message: string; breaches: number } {
  const found = contractBreaches(world);
  let opened = 0;
  for (const contract of found) {
    const already = world.cases.some((c) => c.status === 'open' && c.title.includes(contractSubjectName(world, contract)));
    if (already) continue;
    const team = contract.teamId ? world.teams.find((t) => t.id === contract.teamId) : null;
    openCase(world, {
      type: 'procedural',
      teamIds: team ? [team.id] : [],
      driverIds: contract.kind === 'driver' ? [contract.subjectId] : [],
      title: `Contract breach — ${contractSubjectName(world, contract)}`,
      description: `${contractSubjectName(world, contract)} holds a ${contract.seasons}-season contract worth $${contract.value.toFixed(1)}M a season. The FIA limits are ${world.finance.limits.maxSeasons} seasons and $${world.finance.limits.maxValue.toFixed(1)}M. The contract must be reviewed.`,
      createdBy: 'player',
    });
    opened += 1;
  }
  if (!opened) {
    return { ok: true, message: 'Every contract is inside the FIA limits.', breaches: 0 };
  }
  addNews(world, 'Contract review opens cases', `${opened} contract(s) break the FIA limits. The legal department must act.`, 'bad');
  world.updated = Date.now();
  return { ok: true, message: `${opened} contract case(s) opened.`, breaches: opened };
}

/** Extend an FIA staff contract. The FIA does not sign drivers. */
export function renewContract(world: World, contractId: string): { ok: boolean; message: string } {
  const contract = world.finance.contracts.find((c) => c.id === contractId);
  if (!contract) return { ok: false, message: 'Contract not found.' };
  if (contract.status !== 'active') return { ok: false, message: 'This contract is not active.' };
  if (contract.kind !== 'staff') return { ok: false, message: 'The FIA does not employ drivers. Teams sign drivers.' };
  if (contract.seasons >= world.finance.limits.maxSeasons) {
    return { ok: false, message: `The FIA limit is ${world.finance.limits.maxSeasons} seasons. This contract is at the limit.` };
  }
  const fee = round2(Math.max(0.2, contract.value * 0.25));
  if (world.fiaFunds < fee) return { ok: false, message: `The renewal fee is $${fee.toFixed(1)}M and the FIA holds $${world.fiaFunds.toFixed(1)}M.` };
  world.fiaFunds = round2(world.fiaFunds - fee);
  contract.seasons += 1;
  contract.value = round2(contract.value * 1.05);
  contract.exitFee = round2(contract.value * 0.6);
  const member = findStaffMember(world, contract.subjectId);
  if (member) {
    member.staff.salary = contract.value;
    member.staff.morale = clamp(member.staff.morale + 5, 0, 100);
    refreshDepartment(world, member.dept);
  }
  logFinance(world, `Contract renewal · ${contractSubjectName(world, contract)}`, -fee, 'contract');
  addNews(world, `${contractSubjectName(world, contract)} signs a new FIA contract`, `The contract now runs for ${contract.seasons} more season(s) at $${contract.value.toFixed(1)}M a season. Renewal fee: $${fee.toFixed(1)}M.`, 'good');
  world.updated = Date.now();
  return { ok: true, message: `Contract extended to ${contract.seasons} seasons.` };
}

export function releaseContract(world: World, contractId: string): { ok: boolean; message: string } {
  const contract = world.finance.contracts.find((c) => c.id === contractId);
  if (!contract) return { ok: false, message: 'Contract not found.' };
  if (contract.status !== 'active') return { ok: false, message: 'This contract is not active.' };
  if (contract.kind !== 'staff') return { ok: false, message: 'Only FIA staff contracts can be released here.' };
  const member = findStaffMember(world, contract.subjectId);
  if (!member) return { ok: false, message: 'Staff member not found.' };
  if (member.dept.staff.length <= 1) return { ok: false, message: 'A department must keep at least one staff member.' };
  const fee = round2(contract.exitFee);
  if (world.fiaFunds < fee) return { ok: false, message: `The exit clause costs $${fee.toFixed(1)}M and the FIA holds $${world.fiaFunds.toFixed(1)}M.` };
  world.fiaFunds = round2(world.fiaFunds - fee);
  logFinance(world, `Exit clause paid · ${contractSubjectName(world, contract)}`, -fee, 'contract');
  member.dept.staff = member.dept.staff.filter((s) => s.id !== contract.subjectId);
  contract.status = 'released';
  refreshDepartment(world, member.dept);
  addNews(world, `${contractSubjectName(world, contract)} leaves the FIA`, `The FIA paid the $${fee.toFixed(1)}M exit clause. ${member.dept.name} must replace the role.`, 'bad');
  world.updated = Date.now();
  return { ok: true, message: `Contract ended. Exit clause: $${fee.toFixed(1)}M.` };
}

/** Reorder a result so every DSQ car sits below all classified cars. Uses the world's points scale when given. */
export function reorderClassification(result: RaceResult, world?: World | null): void {
  const systemValue = world ? pointsSystemOf(world).value : 0;
  const flBonus = fastestLapBonus(systemValue);
  const kept = result.classification.filter((e) => !e.dsq);
  const dsq = result.classification.filter((e) => e.dsq);
  const ordered = [...kept, ...dsq].sort((a, b) => {
    // Classified cars by time (cars with a time first), then DSQ at the bottom.
    if (a.dsq !== b.dsq) return a.dsq ? 1 : -1;
    const at = a.status === 'Finished' && a.time != null ? a.time : Number.POSITIVE_INFINITY;
    const bt = b.status === 'Finished' && b.time != null ? b.time : Number.POSITIVE_INFINITY;
    if (at !== bt) return at - bt;
    return a.position - b.position;
  });
  ordered.forEach((e, i) => {
    e.position = i + 1;
    if (e.dsq) {
      e.status = 'DSQ';
      e.points = 0;
      e.fastestLap = false;
      e.gap = 'DSQ';
      return;
    }
    if (e.status === 'Finished') {
      e.points = pointsFor(i + 1, systemValue) + (e.fastestLap && i < 10 ? flBonus : 0);
    } else {
      e.points = 0;
    }
  });
  const winner = ordered.find((e) => e.status === 'Finished' && e.time != null) ?? null;
  const winnerTime = winner?.time ?? null;
  ordered.forEach((e, i) => {
    if (e.dsq) return;
    if (e.status === 'Finished' && e.time != null) {
      e.gap = winner === e ? 'WINNER' : winnerTime != null ? `+${(e.time - winnerTime).toFixed(3)}` : e.gap;
    }
  });
  result.classification = ordered;
  if (result.fastestLapDriverId) {
    const fl = ordered.find((e) => e.driverId === result.fastestLapDriverId);
    if (!fl || fl.dsq) {
      if (fl) fl.fastestLap = false;
      result.fastestLapDriverId = null;
    }
    // The fastest-lap flag shows the fastest lap of the race for a classified car in the top ten.
    for (const e of ordered) {
      e.fastestLap = !e.dsq && e.status === 'Finished' && e.position <= 10 && e.driverId === result.fastestLapDriverId;
    }
  } else {
    for (const e of ordered) e.fastestLap = false;
  }
}

/**
 * Add a time penalty to a driver. If the round result exists and the car has a
 * classification time, the time is added to that result and the order is
 * recalculated. Otherwise the seconds carry to the next race.
 */
export function addRaceTimePenalty(world: World, driverId: string, secs: number, result?: RaceResult | null): { applied: 'result' | 'next-race' | 'none'; text: string } {
  const entry = result?.classification.find((e) => e.driverId === driverId) ?? null;
  if (result && entry) {
    if (entry.dsq) return { applied: 'none', text: 'The car is already disqualified. No time is added.' };
    if (entry.time != null) {
      entry.time = round2(entry.time + secs);
      entry.penaltySeconds = round2(entry.penaltySeconds + secs);
      reorderClassification(result, world);
      recalculatePoints(world);
      return { applied: 'result', text: `${secs} seconds added to the ${result.circuitName} race time.` };
    }
  }
  world.timePenalties[driverId] = round2((world.timePenalties[driverId] ?? 0) + secs);
  return { applied: 'next-race', text: `${secs} seconds added to the next race time.` };
}

/** Add penalty points. When the threshold is reached the driver gets an automatic back-of-grid penalty. */
export function awardPenaltyPoints(world: World, driver: Driver, points: number): { total: number; sanction: boolean } {
  if (points > 0) driver.penaltyPoints += points;
  const threshold = world.regulations.find((r) => r.id === 'penaltyPoints')?.value ?? 12;
  if (driver.penaltyPoints >= threshold) {
    driver.penaltyPoints = 0;
    world.gridPenalties[driver.id] = (world.gridPenalties[driver.id] ?? 0) + 10;
    addNews(world, `${driver.name} reaches penalty point limit`, `${driver.name} collected ${threshold} penalty points. An automatic back-of-grid penalty applies at the next race.`, 'bad');
    return { total: threshold, sanction: true };
  }
  return { total: driver.penaltyPoints, sanction: false };
}

/** Score every result of the current season again (for example after a points system change). */
export function rescoreResults(world: World): void {
  for (const result of world.results) {
    if (result.year !== world.year) continue;
    reorderClassification(result, world);
  }
  recalculatePoints(world);
}

/** Keep the positions of the saved race cars in step with a result change. */
function updateSavedRacePositions(race: NonNullable<World['lastRace']>): void {
  const rank = (s: string) => (s === 'dsq' ? 4 : s === 'finished' ? 0 : s === 'running' ? 1 : 2);
  const order = [...race.cars].sort((a, b) => {
    if (rank(a.status) !== rank(b.status)) return rank(a.status) - rank(b.status);
    if (a.status === 'finished' && b.status === 'finished') return (a.finishTime ?? 0) - (b.finishTime ?? 0);
    return b.distance - a.distance || a.grid - b.grid;
  });
  order.forEach((car, i) => (car.position = i + 1));
}

/**
 * Mark a driver as DSQ in a saved result, move the car to the bottom of the
 * classification and save the car status as DSQ in the live race record.
 */
export function markResultDsq(world: World, result: RaceResult, driverId: string): boolean {
  const entry = result.classification.find((e) => e.driverId === driverId);
  if (!entry) return false;
  const newly = !entry.dsq;
  entry.dsq = true;
  entry.points = 0;
  entry.status = 'DSQ';
  entry.fastestLap = false;
  if (result.fastestLapDriverId === driverId) result.fastestLapDriverId = null;
  const lastRace = world.lastRace;
  if (lastRace && lastRace.year === result.year && lastRace.round === result.round) {
    const car = lastRace.cars.find((c) => c.driverId === driverId);
    if (car) {
      car.status = 'dsq';
      car.finishTime = null;
      updateSavedRacePositions(lastRace);
    }
  }
  reorderClassification(result, world);
  return newly;
}

/** Apply a DSQ that was decided before the round had a result. */
export function applyPendingDsq(world: World, result: RaceResult): number {
  if (!world.pendingDsq?.length) return 0;
  let applied = 0;
  for (const pending of [...world.pendingDsq]) {
    const entry = result.classification.find((e) => e.driverId === pending.driverId);
    if (!entry) continue;
    const d = world.drivers.find((x) => x.id === pending.driverId);
    if (d) {
      d.morale = clamp(d.morale - 6, 0, 100);
    }
    if (markResultDsq(world, result, pending.driverId)) applied += 1;
    result.penalties.push(`${d?.name ?? 'Car'} disqualified by a pending decision`);
    world.pendingDsq = world.pendingDsq.filter((p) => p !== pending);
  }
  if (applied) addNews(world, 'Pending disqualification applied', `${applied} car(s) were disqualified from the ${result.circuitName}. The decision was taken before the round.`, 'critical');
  return applied;
}

/** Keep contract records in step with the paddock after the driver market. */
export function syncContracts(world: World): void {
  const f = world.finance;
  for (const contract of f.contracts) {
    if (contract.status !== 'active' || contract.kind !== 'staff') continue;
    contract.seasons -= 1;
    if (contract.seasons <= 0) contract.status = 'expired';
  }
  for (const d of world.drivers) {
    if (d.retired) continue;
    const existing = f.contracts.find((c) => c.kind === 'driver' && c.subjectId === d.id && c.status === 'active');
    if (existing) {
      existing.teamId = d.teamId;
      existing.value = round2(d.salary);
      existing.seasons = clamp(Math.round(d.contractYears) || 1, 1, 4);
      existing.exitFee = round2(d.salary * 0.5);
    } else {
      f.contracts.push(makeDriverContract(world, d));
    }
  }
  // Only live contracts stay in the save. Released and expired records go.
  f.contracts = f.contracts.filter((c) => c.status === 'active');
  for (const team of world.teams) {
    for (const id of team.driverIds) {
      const d = world.drivers.find((x) => x.id === id);
      if (d && d.contractYears <= 0) d.contractYears = 1;
    }
  }
}

/* ------------------------------------------------------------------ */
/* Regulations                                                         */
/* ------------------------------------------------------------------ */

export function setRegulation(world: World, regulationId: string, value: number): { ok: boolean; message: string } {
  const reg = world.regulations.find((r) => r.id === regulationId);
  if (!reg) return { ok: false, message: 'Regulation not found.' };
  const next = clamp(Math.round(value / reg.step) * reg.step, reg.min, reg.max);
  if (next === reg.value) return { ok: false, message: 'That value is already in force.' };
  const previous = reg.value;
  const politicalCost = Math.round(2 + Math.abs(next - previous) / Math.max(1, reg.max - reg.min) * 8);
  if (world.reputation < politicalCost + 5) {
    return { ok: false, message: `Not enough political capital. This change needs about ${politicalCost} reputation points of support.` };
  }
  reg.value = next;
  world.reputation = clamp(round2(world.reputation - politicalCost), 0, 100);
  world.regulationHistory.unshift({
    year: world.year,
    round: world.raceIndex + 1,
    regulationId: reg.id,
    name: reg.name,
    from: previous,
    to: next,
    note: 'Presidential decree',
  });
  if (reg.id === 'budgetCap') {
    // The regulation is the cap. Agreements and audits follow it at once.
    for (const agreement of world.finance?.agreements ?? []) {
      agreement.capLevel = next;
      agreement.startYear = world.year;
    }
    for (const t of world.teams) {
      if (t.budget > next) t.morale = clamp(t.morale - 10, 0, 100);
      else t.morale = clamp(t.morale + 3, 0, 100);
    }
    world.publicOpinion = clamp(world.publicOpinion + (next < 135 ? 3 : -2), 0, 100);
  }
  if (reg.id === 'pointsSystem') {
    // The points scale applies to every result of this season at once.
    rescoreResults(world);
  }
  if (reg.id === 'trackLimits' && next > 80) world.publicOpinion = clamp(world.publicOpinion - 2, 0, 100);
  if (reg.id === 'minWeight' && next < 780) {
    const safety = getDept(world, 'safety');
    if (safety) safety.staff.forEach((s) => (s.morale = clamp(s.morale - 6, 0, 100)));
  }
  // A big technical change reshuffles the competitive order.
  if (reg.category === 'Technical') {
    const rng = rngOf(world);
    for (const t of world.teams) {
      t.aero = clamp(t.aero + rng.int(-4, 4), 50, 98);
      t.chassis = clamp(t.chassis + rng.int(-4, 4), 50, 98);
      t.morale = clamp(t.morale - 4, 0, 100);
    }
    saveRng(world, rng);
    addNews(world, 'Teams brace for technical reset', `The new ${reg.name} value of ${next} ${reg.unit} forces every team to review its design philosophy. Engineers expect the order to shift.`, 'bad');
  }
  const friendly = describeRegValue(reg, next);
  addNews(world, `Regulation change: ${reg.name}`, `The FIA has set ${reg.name} to ${friendly}. The change costs the presidency ${politicalCost} reputation points of political capital.`, 'critical');
  world.updated = Date.now();
  return { ok: true, message: `${reg.name} changed to ${friendly}.` };
}

export function describeRegValue(reg: Regulation, value: number): string {
  if (reg.labels) return reg.labels[value] ?? String(value);
  if (reg.category === 'Financial') return `$${value}M`;
  return `${value} ${reg.unit}`.trim();
}

/* ------------------------------------------------------------------ */
/* Investigations                                                      */
/* ------------------------------------------------------------------ */

export interface CaseInput {
  type: CaseType;
  driverIds?: string[];
  teamIds?: string[];
  description?: string;
  createdBy?: 'player' | 'ai' | 'race';
  year?: number;
  round?: number;
  circuit?: string;
  title?: string;
}

const CASE_TITLES: Record<CaseType, string> = {
  collision: 'Collision between cars',
  'dangerous-driving': 'Dangerous driving',
  'track-limits': 'Repeated track limits',
  technical: 'Technical irregularity',
  'illegal-component': 'Alleged illegal component',
  procedural: 'Procedural violation',
  misconduct: 'Sporting misconduct',
  protest: 'Team protest',
  appeal: 'Appeal against a decision',
};

const CASE_EVIDENCE: Record<CaseType, string[]> = {
  collision: [
    'Onboard video from both cars, turns 4 and 5',
    'High-speed camera footage from marshal post 7',
    'Telemetry trace: brake pressure and steering angle',
    'Marshal incident report, signed by post chief',
    'Race Control radio transcript',
  ],
  'dangerous-driving': [
    'Onboard video of the full lap',
    'GPS speed trace through the marshal sector',
    'Blue-flag light activation log',
    'Driver radio transcript',
  ],
  'track-limits': [
    'Loop sensor log at turns 9, 10 and 11',
    'CCTV frames of all four wheels',
    'Lap-time delta analysis',
    'Race Control warning log',
  ],
  technical: [
    'Scrutineering report from the technical delegate',
    'Component measurement sheet',
    'FIA homologation certificate',
    'Team declaration form',
  ],
  'illegal-component': [
    'Photographs of the removed component',
    'Material composition analysis',
    'Design submission vs. as-built drawings',
    'Sealed sample reference',
  ],
  procedural: [
    'Pit lane timing log',
    'Team radio transcript',
    'Steward observation report',
    'Session control checklist',
  ],
  misconduct: [
    'Paddock witness statements',
    'Broadcast audio recording',
    'Social media archive',
    'Team principal correspondence',
  ],
  protest: [
    'Formal protest lodged by the team',
    'Sporting regulations article 14.2',
    'Video evidence supplied by the protestor',
    'Clerk of the course response',
  ],
  appeal: [
    'Original steward decision document',
    'Notice of intention to appeal',
    'Legal submission from the team',
    'FIA counsel assessment',
  ],
};

const CASE_REPORTS: Record<CaseType, string[]> = {
  collision: ['Steward panel split 2-1 on primary responsibility.', 'The driver on the inside line held his line but braked late.', 'Damage to car 16 was consistent with wheel-to-wheel contact.'],
  'dangerous-driving': ['Repeated failure to slow under yellow flags.', 'Marshals report a near miss at the recovery zone.', 'The team states a dashboard warning failure.'],
  'track-limits': ['Four lap times were set with all four wheels off track.', 'The driver was warned twice before the final offence.', 'The team argues the kerb height is inconsistent.'],
  technical: ['The floor flexes beyond the permitted deflection.', 'The component measured 4 mm outside the tolerance.', 'The team states the part is a pre-season carry-over.'],
  'illegal-component': ['The rear wing assembly does not match the submitted design.', 'A rival team submitted photographic evidence.', 'The component was sealed and removed for analysis.'],
  procedural: ['A mechanic was in the fast lane without permission.', 'The pit stop began before the car was stationary.', 'The team accepts the sequence was incorrect.'],
  misconduct: ['A team representative used abusive language toward an official.', 'The incident was captured on broadcast audio.', 'The team has issued a private apology.'],
  protest: ['The protest was lodged within the permitted 30-minute window.', 'The protestor claims a sporting advantage was gained.', 'The stewards must decide whether the matter is admissible.'],
  appeal: ['The appeal challenges the proportionality of the penalty.', 'FIA counsel believes the original decision is defensible.', 'The team asks for the penalty to be reduced.'],
};

export function openCase(world: World, input: CaseInput): Investigation {
  const type = input.type;
  const stewards = getDept(world, 'stewards');
  const official = stewards && stewards.staff.length ? stewards.staff[Math.floor(rngOf(world).next() * stewards.staff.length)].name : 'Permanent Steward';
  const drivers = (input.driverIds ?? []).filter((id) => world.drivers.some((d) => d.id === id));
  const teamIds = new Set<string>(input.teamIds ?? []);
  for (const id of drivers) teamIds.add(getDriver(world, id).teamId);
  const rng = rngOf(world);
  const evidence = [...CASE_EVIDENCE[type]];
  const reports = [...CASE_REPORTS[type]];
  if (drivers.length > 0) {
    evidence.unshift(`Involved car(s): ${drivers.map((id) => getDriver(world, id).name).join(', ')}`);
  }
  const lastCompleted = world.lastRace && world.lastRace.finalized ? world.lastRace : null;
  const defaultRound = lastCompleted ? lastCompleted.round : world.raceIndex + 1;
  const circuit = input.circuit ?? lastCompleted?.circuit.name ?? world.calendar[Math.min(world.raceIndex, world.calendar.length - 1)]?.circuit.name ?? 'Unknown circuit';
  const investigation: Investigation = {
    id: uid('case'),
    title: input.title ?? `${CASE_TITLES[type]} — ${circuit}`,
    type,
    year: input.year ?? world.year,
    round: input.round ?? defaultRound,
    circuit,
    driverIds: drivers,
    teamIds: [...teamIds],
    description: input.description ?? `${CASE_TITLES[type]} referred to the stewards at the ${circuit}. The panel must review the evidence and issue a decision.`,
    evidence,
    reports,
    assignedTo: official,
    status: 'open',
    createdBy: input.createdBy ?? 'player',
    decision: null,
    outcome: null,
    appeal: type === 'appeal',
  };
  world.cases.unshift(investigation);
  saveRng(world, rng);
  addNews(world, 'Investigation opened', `${investigation.title}. Assigned to ${official}.`, 'info');
  return investigation;
}

export type CaseOutcome = 'none' | 'warning' | 'time5' | 'time10' | 'grid3' | 'points' | 'dsq' | 'fine';

export const CASE_OUTCOMES: { id: CaseOutcome; label: string; description: string }[] = [
  { id: 'none', label: 'No further action', description: 'Close the case. Public may see this as lenient.' },
  { id: 'warning', label: 'Official warning', description: 'Add 1 penalty point. No sporting effect.' },
  { id: 'time5', label: '5-second penalty', description: 'Add 2 penalty points. Applies to the next race.' },
  { id: 'time10', label: '10-second penalty', description: 'Add 2 penalty points. Applies to the next race.' },
  { id: 'grid3', label: '3-place grid penalty', description: 'Drop 3 grid places at the next race. Add 2 penalty points.' },
  { id: 'points', label: 'Points deduction', description: 'Remove championship points. Use it for a serious technical or financial breach.' },
  { id: 'dsq', label: 'Disqualification', description: 'Remove the team from the result of the round.' },
  { id: 'fine', label: 'Fine', description: 'A financial penalty. The FIA receives the money.' },
];

export function decideCase(world: World, caseId: string, outcome: CaseOutcome): { ok: boolean; message: string } {
  const c = world.cases.find((x) => x.id === caseId);
  if (!c) return { ok: false, message: 'Case not found.' };
  if (c.status === 'resolved') return { ok: false, message: 'This case is already resolved.' };
  const outcomeDef = CASE_OUTCOMES.find((o) => o.id === outcome);
  if (!outcomeDef) return { ok: false, message: 'Unknown outcome.' };
  const rng = rngOf(world);
  c.status = 'resolved';
  c.outcome = outcome;
  c.decision = `${outcomeDef.label}`;
  let detail = '';
  const mainDriver = c.driverIds[0] ? getDriver(world, c.driverIds[0]) : null;
  const mainTeam = c.teamIds[0] ? getTeam(world, c.teamIds[0]) : null;
  const capCase = world.finance?.capCases.find((x) => x.caseId === c.id) ?? null;

  if (outcome === 'none') {
    world.publicOpinion = clamp(world.publicOpinion - 1, 0, 100);
    detail = 'The stewards closed the matter with no further action.';
  } else if (outcome === 'warning') {
    if (mainDriver) mainDriver.penaltyPoints += 1;
    detail = 'The driver received an official warning and one penalty point.';
  } else if (outcome === 'time5' || outcome === 'time10') {
    const secs = outcome === 'time5' ? 5 : 10;
    if (mainDriver) {
      mainDriver.penaltyPoints += 2;
      world.timePenalties[mainDriver.id] = (world.timePenalties[mainDriver.id] ?? 0) + secs;
      mainDriver.morale = clamp(mainDriver.morale - 6, 0, 100);
    }
    if (mainTeam) mainTeam.morale = clamp(mainTeam.morale - 4, 0, 100);
    world.reputation = clamp(world.reputation + 1, 0, 100);
    detail = `A ${secs}-second penalty will apply at the next race.`;
  } else if (outcome === 'grid3') {
    if (mainDriver) {
      mainDriver.penaltyPoints += 2;
      world.gridPenalties[mainDriver.id] = (world.gridPenalties[mainDriver.id] ?? 0) + 3;
      mainDriver.morale = clamp(mainDriver.morale - 8, 0, 100);
    }
    if (mainTeam) mainTeam.morale = clamp(mainTeam.morale - 5, 0, 100);
    world.reputation = clamp(world.reputation + 1, 0, 100);
    detail = 'The driver will drop three places on the next starting grid.';
  } else if (outcome === 'points') {
    const amount = capCase ? pointsForOverage(capCase.overage) : 5;
    for (const id of c.driverIds) {
      const d = getDriver(world, id);
      world.pointDeductions[d.id] = (world.pointDeductions[d.id] ?? 0) + amount;
      d.morale = clamp(d.morale - 8, 0, 100);
    }
    if (mainTeam) mainTeam.morale = clamp(mainTeam.morale - 6, 0, 100);
    recalculatePoints(world);
    world.reputation = clamp(world.reputation + 2, 0, 100);
    world.publicOpinion = clamp(world.publicOpinion + 3, 0, 100);
    detail = `${amount} championship points were deducted. The standings have changed.`;
  } else if (outcome === 'dsq') {
    const result = world.results.find((r) => r.year === c.year && r.round === c.round);
    let applied = false;
    for (const id of c.driverIds) {
      const d = getDriver(world, id);
      d.penaltyPoints += 3;
      d.morale = clamp(d.morale - 14, 0, 100);
      if (result) {
        const entry = result.classification.find((e) => e.driverId === d.id);
        if (entry && !entry.dsq) {
          markResultDsq(world, result, d.id);
          result.penalties.push(`${d.name} disqualified after investigation`);
          applied = true;
        }
      } else if (!world.pendingDsq.some((p) => p.driverId === d.id && p.caseId === c.id)) {
        // No result to amend yet: hold the DSQ until the car next races.
        world.pendingDsq.push({ driverId: d.id, teamId: d.teamId, caseId: c.id, year: c.year, round: c.round });
      }
    }
    if (result) recalculatePoints(world);
    if (mainTeam) mainTeam.morale = clamp(mainTeam.morale - 10, 0, 100);
    world.reputation = clamp(world.reputation + 2, 0, 100);
    world.publicOpinion = clamp(world.publicOpinion + 4, 0, 100);
    detail = applied
      ? 'The cars were disqualified from the round. The official result has been amended.'
      : 'The disqualification is now pending and will apply at the next round the cars enter.';
  } else if (outcome === 'fine') {
    const amount = capCase ? fineForOverage(capCase.overage) : 1;
    world.fiaFunds = round2(world.fiaFunds + amount);
    logFinance(world, `Fine paid to the FIA · ${mainTeam?.name ?? c.title}`, amount, 'fine');
    if (mainTeam) mainTeam.morale = clamp(mainTeam.morale - 3, 0, 100);
    detail = `A fine of $${amount.toFixed(1)}M was paid to the FIA.`;
  }

  if (capCase) {
    capCase.decision = outcome === 'fine' || outcome === 'points' || outcome === 'dsq' ? outcome : 'none';
  }

  // Penalty point threshold reached -> automatic grid penalty.
  if (mainDriver) awardPenaltyPoints(world, mainDriver, 0);

  world.decisions.unshift({
    id: uid('dec'),
    year: world.year,
    round: world.raceIndex + 1,
    title: c.title,
    caseId: c.id,
    outcome: outcomeDef.label,
    detail,
  });
  addNews(world, `Decision: ${outcomeDef.label}`, `${c.title}. ${detail}`, outcome === 'none' ? 'info' : 'critical');

  // Teams may appeal severe decisions.
  const legal = getDept(world, 'legal');
  const appealChance = 0.32 - ((legal?.performance ?? 60) - 60) * 0.003;
  if (['dsq', 'grid3', 'time10', 'points'].includes(outcome) && rng.chance(clamp(appealChance, 0.05, 0.4))) {
    openCase(world, {
      type: 'appeal',
      driverIds: c.driverIds,
      teamIds: c.teamIds,
      description: `${mainTeam?.name ?? 'The team'} has lodged an appeal against the ${outcomeDef.label.toLowerCase()} issued at the ${c.circuit}.`,
      createdBy: 'ai',
    });
    addNews(world, 'Appeal lodged', `${mainTeam?.name ?? 'A team'} will challenge the decision. The Legal Department must respond.`, 'bad');
  }
  saveRng(world, rng);
  world.updated = Date.now();
  return { ok: true, message: `Decision recorded: ${outcomeDef.label}. ${detail}` };
}

/** AI teams occasionally protest after a race. */
export function aiPostRaceReview(world: World): void {
  const rng = rngOf(world);
  const legalPerf = getDept(world, 'legal')?.performance ?? 60;
  if (rng.chance(0.55)) {
    const type: CaseType = rng.pick(['protest', 'technical', 'illegal-component', 'track-limits']);
    const driver = rng.pick(world.drivers.filter((d) => !d.retired));
    openCase(world, {
      type,
      driverIds: [driver.id],
      description: `${getTeam(world, driver.teamId).name} has referred an incident involving ${driver.name} to the stewards after the ${world.calendar[Math.max(0, world.raceIndex - 1)]?.circuit.name ?? 'race'}.`,
      createdBy: 'ai',
    });
  }
  if (rng.chance(0.25) && legalPerf < 65) {
    addNews(world, 'Legal pressure on the FIA', 'Teams question the consistency of recent decisions. The Legal Department is under strain.', 'bad');
    world.reputation = clamp(world.reputation - 1, 0, 100);
  }
  saveRng(world, rng);
}

/* ------------------------------------------------------------------ */
/* Weekend preparation + AI world evolution                            */
/* ------------------------------------------------------------------ */

export function prepareWeekend(world: World): void {
  // Money moves before the paddock does: one round of income and costs.
  settleRoundFinance(world);
  const rng = rngOf(world);
  // Team development and politics.
  for (const t of world.teams) {
    const spend = Math.min(t.budget, world.regulations.find((r) => r.id === 'budgetCap')?.value ?? 135);
    const gain = rng.range(-0.5, 1.1) * (spend / 135);
    const part = rng.int(0, 2);
    if (part === 0) t.aero = clamp(t.aero + gain, 50, 98);
    if (part === 1) t.chassis = clamp(t.chassis + gain, 50, 98);
    if (part === 2) t.power = clamp(t.power + gain, 50, 98);
    t.reliability = clamp(t.reliability + rng.range(-0.6, 0.4), 55, 98);
    t.morale = clamp(t.morale + rng.int(-3, 3), 20, 99);
  }
  // Driver form and morale.
  for (const d of world.drivers) {
    d.morale = clamp(d.morale + rng.int(-3, 3), 15, 99);
    d.fitness = clamp(d.fitness + rng.int(-1, 1), 50, 99);
  }
  // Departments operate on their own.
  for (const dept of world.departments) {
    const staff = dept.staff;
    if (staff.length) {
      const drift = dept.budget >= dept.baseBudget ? rng.int(-1, 2) : rng.int(-3, 1);
      for (const s of staff) s.morale = clamp(s.morale + rng.int(-2, 2) + drift, 10, 100);
    }
    refreshDepartment(world, dept);
    if (dept.id === 'comms') {
      world.publicOpinion = clamp(world.publicOpinion + (dept.performance - 60) * 0.06, 0, 100);
    }
    if (dept.id === 'finance' && dept.performance < 55) {
      addNews(world, 'Finance department under review', 'The audit trail is incomplete and the President wants answers. Sponsors ask questions.', 'bad');
    }
    if (dept.id === 'stewards' && dept.performance < 55) {
      addNews(world, 'Steward consistency criticised', 'Teams and media question the consistency of steward decisions. The FIA is under pressure to act.', 'bad');
      world.reputation = clamp(world.reputation - 0.6, 0, 100);
    }
  }
  addNews(
    world,
    `Round ${world.raceIndex + 1} preview: ${world.calendar[world.raceIndex]?.circuit.name ?? 'season end'}`,
    `The paddock arrives in ${world.calendar[world.raceIndex]?.circuit.country ?? 'Europe'} with ${world.cases.filter((c) => c.status === 'open').length} open investigation(s) and ${world.drivers.filter((d) => !d.retired).length} drivers entered.`,
    'info',
  );
  saveRng(world, rng);
  world.updated = Date.now();
}

/* ------------------------------------------------------------------ */
/* Season rollover                                                     */
/* ------------------------------------------------------------------ */

export function advanceSeason(world: World): { ok: boolean; message: string; summary: SeasonArchive | null } {
  if (!world.seasonComplete) return { ok: false, message: 'The season is not complete yet.', summary: null };
  const standings = computeStandings(world);
  const teamStandings = computeTeamStandings(world);
  const champion = getDriver(world, standings[0].driverId);
  const championTeam = getTeam(world, teamStandings[0].teamId);
  champion.championships += 1;
  championTeam.championships += 1;
  const archive: SeasonArchive = {
    year: world.year,
    championDriverId: champion.id,
    championTeamId: championTeam.id,
    driverStandings: standings.map((s) => ({ driverId: s.driverId, name: s.name, teamId: s.teamId, points: s.points, wins: s.wins })),
    teamStandings: teamStandings.map((s) => ({ teamId: s.teamId, name: s.name, points: s.points, wins: s.wins })),
    deductions: { ...world.pointDeductions },
    races: seasonResults(world).length,
    fiaDecisions: world.decisions.filter((d) => d.year === world.year).length,
    regulationChanges: world.regulationHistory.filter((r) => r.year === world.year).length,
    summary: `${champion.name} (${getTeam(world, champion.teamId).name}) won the ${world.year} drivers' title with ${standings[0].points} points. ${championTeam.name} took the constructors' crown.`,
  };
  world.archive.unshift(archive);

  // Prize money leaves the FIA and goes to the teams, by position and share.
  // The payouts add up to exactly the pot shown in the accounts.
  const pot = prizePot(world);
  const raw = teamStandings.map((row) => prizePayout(world, row.teamId, row.position, world.teams.length));
  const rawTotal = raw.reduce((s, x) => s + x, 0) || 1;
  let paid = 0;
  teamStandings.forEach((row, i) => {
    const last = i === teamStandings.length - 1;
    const amount = last ? round2(pot - paid) : round2((raw[i] * pot) / rawTotal);
    paid = round2(paid + amount);
    logFinance(world, `${world.year} prize money · ${row.name} (P${row.position})`, -amount, 'prize');
  });
  world.fiaFunds = round2(world.fiaFunds - paid);
  addNews(
    world,
    `FIA pays $${paid.toFixed(1)}M of prize money`,
    `The ${world.year} prize fund of $${pot.toFixed(1)}M was split between ${world.teams.length} teams under the commercial agreements.`, 
    'info',
  );
  addNews(world, `${champion.name} is the ${world.year} World Champion`, archive.summary, 'good');

  const rng = rngOf(world);
  // Contracts, ageing and retirements.
  for (const d of world.drivers) {
    d.age += 1;
    d.contractYears -= 1;
    d.penaltyPoints = Math.max(0, d.penaltyPoints - 2);
    if (d.retired) continue;
    if ((d.age >= 37 && rng.chance(0.35)) || (d.age >= 34 && d.reputation < 60 && rng.chance(0.3))) {
      d.retired = true;
      addNews(world, `${d.name} retires from Formula 1`, `${d.name} ends a career with ${d.careerStarts} starts and ${d.careerWins} wins.`, 'info');
    }
  }

  // Constructors' development with a cost-cap squeeze and convergence.
  for (const t of teamStandings) {
    const team = getTeam(world, t.teamId);
    const cap = world.regulations.find((r) => r.id === 'budgetCap')?.value ?? 135;
    const convergence = (78 - (team.aero + team.chassis + team.power) / 3) * 0.12;
    team.aero = clamp(team.aero + convergence + rng.range(-2.2, 2.5), 50, 98);
    team.chassis = clamp(team.chassis + convergence + rng.range(-2.2, 2.5), 50, 98);
    team.power = clamp(team.power + convergence + rng.range(-2.4, 2.2), 50, 98);
    team.budget = round2(Math.min(cap + 8, cap * (0.92 + rng.range(0, 0.1))));
    team.morale = clamp(team.morale + (t.position <= 3 ? 5 : -2) + rng.int(-4, 4), 20, 99);
    if (rng.chance(0.16)) {
      team.principal = personName(rng);
      addNews(world, `${team.name} changes team principal`, `${team.principal} takes charge at ${team.name} for ${world.year + 1}.`, 'info');
    }
  }

  // Driver market: teams re-sign, release and hire; rookies join.
  for (const team of world.teams) {
    team.driverIds = [];
  }
  const active = world.drivers.filter((d) => !d.retired);
  const previousSeats = new Map(active.map((d) => [d.id, d.teamId]));
  for (const d of active) {
    d.teamId = '';
  }
  const marketScores = new Map(active.map((d) => [d.id, driverRating(d) + d.reputation * 0.25 + rng.range(0, 8)]));
  const sortedDrivers = [...active].sort((a, b) => (marketScores.get(b.id) ?? 0) - (marketScores.get(a.id) ?? 0));
  const teamOrder = [...world.teams].sort((a, b) => b.aero + b.chassis + b.power - (a.aero + a.chassis + a.power));
  for (const team of teamOrder) {
    const kept = active.filter((d) => previousSeats.get(d.id) === team.id);
    // Keep one existing driver with a contract; otherwise pick from the market.
    let retained: Driver | undefined;
    for (const d of kept) {
      if (d.teamId === '' && d.contractYears > 0 && rng.chance(0.8)) {
        retained = d;
        break;
      }
    }
    if (retained) {
      retained.teamId = team.id;
      retained.contractYears = Math.max(1, retained.contractYears);
      team.driverIds.push(retained.id);
    }
    while (team.driverIds.length < 2) {
      const candidate = sortedDrivers.find((d) => d.teamId === '' && !team.driverIds.includes(d.id));
      if (candidate) {
        candidate.teamId = team.id;
        candidate.contractYears = rng.int(1, 3);
        candidate.salary = round2(1.5 + driverRating(candidate) * 0.09);
        candidate.morale = rng.int(58, 88);
        team.driverIds.push(candidate.id);
        continue;
      }
      // No free agent left: generate a rookie to fill the seat.
      const name = personName(rng);
      const base = rng.int(68, 84);
      const rookieNumber = pickRaceNumber(new Set(world.drivers.map((d) => d.number)), rng);
      const rookie: Driver = {
        id: uid('drv'),
        name,
        code: driverCode(name, rng),
        number: rookieNumber,
        teamId: team.id,
        age: rng.int(18, 22),
        country: rng.pick(['Italy', 'France', 'Germany', 'UK', 'Spain', 'Brazil', 'Japan', 'Finland', 'USA']),
        pace: base, racecraft: base - rng.int(0, 6), consistency: base - rng.int(2, 8),
        fitness: rng.int(80, 96), aggression: rng.int(40, 85),
        reputation: rng.int(28, 46), morale: rng.int(65, 88),
        salary: 1.2, contractYears: 2, points: 0, careerStarts: 0, careerWins: 0,
        careerPodiums: 0, championships: 0, penaltyPoints: 0, rivalId: null, retired: false, rookie: true,
      };
      world.drivers.push(rookie);
      team.driverIds.push(rookie.id);
      addNews(world, `${name} graduates to Formula 1`, `${name} signs with ${team.name} as a rookie for ${world.year + 1}.`, 'info');
    }
  }
  // Rebuild every roster from the actual driver-team links.
  for (const team of world.teams) {
    team.driverIds = world.drivers.filter((d) => d.teamId === team.id && !d.retired).map((d) => d.id);
  }
  // Any driver without a seat retires from the championship.
  for (const d of active) {
    if (d.teamId === '') d.retired = true;
  }
  for (const team of world.teams) {
    team.driverIds = world.drivers.filter((d) => d.teamId === team.id && !d.retired).map((d) => d.id);
  }

  // Reset season state.
  world.year += 1;
  world.raceIndex = 0;
  world.seasonComplete = false;
  world.gridPenalties = {};
  world.timePenalties = {};
  world.pointDeductions = {};
  world.pendingDsq = world.pendingDsq.filter((p) => world.drivers.some((d) => d.id === p.driverId && !d.retired));
  world.quali = null;
  // Contracts follow the driver market, and the commercial agreements renew.
  syncContracts(world);
  world.finance.paidRound = null;
  world.finance.auditsLeft = auditAllowance(world);
  world.finance.capCases = world.finance.capCases.filter((c) => c.year >= world.year - 1);
  for (const agreement of world.finance.agreements) {
    const team = world.teams.find((t) => t.id === agreement.teamId);
    agreement.capLevel = budgetCapLevel(world);
    agreement.endYear = world.year;
    agreement.entryFee = round2(1.2 + (team?.budget ?? 120) / 45);
  }
  for (const contract of world.finance.contracts) {
    if (contract.kind === 'driver') contract.startYear = world.year;
  }
  for (const d of world.drivers) {
    d.points = 0;
  }
  for (const t of world.teams) {
    t.points = 0;
  }
  // Rotate the calendar order a little for variety.
  if (world.calendar.length > 3) {
    const first = world.calendar.shift();
    if (first) world.calendar.push(first);
    world.calendar.forEach((r, i) => {
      r.round = i + 1;
      r.circuit = { ...r.circuit };
    });
  }
  for (const dept of world.departments) refreshDepartment(world, dept);
  world.updated = Date.now();
  saveRng(world, rng);
  addNews(world, `${world.year} season begins`, `A new championship starts with ${world.teams.length} teams. Champion: ${champion.name} (${archive.year}).`, 'info');
  return { ok: true, message: archive.summary, summary: archive };
}

/* ------------------------------------------------------------------ */
/* Utility                                                             */
/* ------------------------------------------------------------------ */

export function regulationById(world: World, id: string): Regulation | undefined {
  return world.regulations.find((r) => r.id === id);
}

export function countOpenCases(world: World): number {
  return world.cases.filter((c) => c.status === 'open').length;
}

export function topDrivers(world: World, n: number): Driver[] {
  return [...world.drivers].filter((d) => !d.retired).sort((a, b) => b.reputation - a.reputation).slice(0, n);
}

export function worldHealth(world: World): string {
  if (world.reputation > 75 && world.publicOpinion > 65) return 'Strong mandate. Teams and fans back the presidency.';
  if (world.reputation < 40) return 'Weak mandate. The paddock is questioning your leadership.';
  if (world.publicOpinion < 40) return 'Public confidence is low. Communications must improve.';
  return 'Stable. The FIA is governing with moderate support.';
}
