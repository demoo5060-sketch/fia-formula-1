/** FIA money and contracts.
 *
 *  This module is pure calculation. It never imports the UI and it never
 *  imports `world.ts`, so the engine can call it without a cycle.
 *  The President governs the sport: the FIA does not own a team. */
import type {
  Contract,
  Driver,
  FinanceBudget,
  FinanceState,
  TeamAgreement,
  World,
} from './types';
import { clamp, round2 } from './rng';

/* ------------------------------------------------------------------ */
/* Limits                                                              */
/* ------------------------------------------------------------------ */

export const BUDGET_LIMITS: Record<keyof FinanceBudget, { min: number; max: number; step: number; label: string; note: string }> = {
  staff: {
    min: 10,
    max: 60,
    step: 1,
    label: 'Staff',
    note: 'Pays FIA salaries. Below the salary bill, morale and performance fall.',
  },
  travel: {
    min: 4,
    max: 30,
    step: 1,
    label: 'Travel',
    note: 'Moves officials to each round. Under $6M the FIA looks unprepared.',
  },
  development: {
    min: 4,
    max: 40,
    step: 1,
    label: 'Development',
    note: 'Funds cost cap audits. Each $8M buys one audit.',
  },
};

export const CONTRACT_LIMITS = {
  maxSeasons: { min: 1, max: 4 },
  maxValue: { min: 6, max: 24 },
};

/** Cost cap tolerance: spend inside this band is not a breach. */
export const CAP_TOLERANCE = 0.5;
/** Sanctioning fee the promoter pays the FIA for each round. */
export const SANCTION_FEE = 1.8;
/** Points removed per $1M over the cap. */
export const POINTS_PER_MILLION = 5;

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

function deptPerf(world: World, id: string): number {
  return world.departments.find((d) => d.id === id)?.performance ?? 60;
}

export function budgetCapLevel(world: World): number {
  return world.regulations.find((r) => r.id === 'budgetCap')?.value ?? 135;
}

export function requiredStaffCost(world: World): number {
  return round2(world.departments.reduce((sum, d) => sum + d.staff.reduce((s, x) => s + x.salary, 0), 0));
}

export function auditAllowance(world: World): number {
  const development = world.finance?.budget.development ?? 12;
  return clamp(1 + Math.floor(development / 8), 1, 5);
}

/* ------------------------------------------------------------------ */
/* Income and costs                                                    */
/* ------------------------------------------------------------------ */

export function entryFeeIncome(world: World): number {
  return round2((world.finance?.agreements ?? []).reduce((s, a) => s + a.entryFee, 0));
}

export function broadcastIncome(world: World): number {
  return round2(24 + world.reputation * 0.3 + (deptPerf(world, 'comms') - 60) * 0.08);
}

export function sponsorshipIncome(world: World): number {
  return round2(6 + world.publicOpinion * 0.2 + (deptPerf(world, 'finance') - 60) * 0.05);
}

export function fineIncome(world: World): number {
  return round2(
    world.financeLog
      .filter((e) => e.year === world.year && e.category === 'fine')
      .reduce((s, e) => s + e.amount, 0),
  );
}

/** Fees for rounds that have actually run. Paid at the chequered flag. */
export function sanctionFeeIncome(world: World): number {
  const races = world.results.filter((r) => r.year === world.year).length;
  return round2(races * SANCTION_FEE);
}

export interface MoneyLine {
  label: string;
  amount: number;
}

/** Commercial income the FIA can plan for. Billed once per round. */
export function recurringIncomeLines(world: World): MoneyLine[] {
  return [
    { label: 'Team entry fees', amount: entryFeeIncome(world) },
    { label: 'Broadcast share', amount: broadcastIncome(world) },
    { label: 'Sponsorship', amount: sponsorshipIncome(world) },
  ];
}

/** Money already banked: sanctioning fees and fines. Never billed again. */
export function oneOffIncomeLines(world: World): MoneyLine[] {
  return [
    { label: 'Race sanctioning fees', amount: sanctionFeeIncome(world) },
    { label: 'Fines', amount: fineIncome(world) },
  ];
}

/** All income lines shown in the season accounts. */
export function incomeLines(world: World): MoneyLine[] {
  return [...recurringIncomeLines(world), ...oneOffIncomeLines(world)];
}

export function recurringIncome(world: World): number {
  return round2(recurringIncomeLines(world).reduce((s, l) => s + l.amount, 0));
}

export function costLines(world: World): MoneyLine[] {
  const budget = world.finance?.budget;
  return [
    { label: 'FIA salaries', amount: requiredStaffCost(world) },
    { label: 'Travel and logistics', amount: round2(budget?.travel ?? 8) },
    { label: 'Development and audits', amount: round2(budget?.development ?? 12) },
  ];
}

export function seasonIncome(world: World): number {
  return round2(incomeLines(world).reduce((s, l) => s + l.amount, 0));
}

export function seasonCost(world: World): number {
  return round2(costLines(world).reduce((s, l) => s + l.amount, 0));
}

/** The one balance rule used by the badge, the debt check and the season close. */
export function balance(world: World): { income: number; cost: number; prize: number; net: number } {
  const income = seasonIncome(world);
  const cost = seasonCost(world);
  const prize = prizePot(world);
  return { income, cost, prize, net: round2(income - cost - prize) };
}

/** Prize money is half of the broadcast money. It leaves the FIA at season end. */
export function prizePot(world: World): number {
  return round2(broadcastIncome(world) * 0.5);
}

/** Share of the prize fund for one team, by championship position. */
export function prizePayout(world: World, teamId: string, position: number, teamCount: number): number {
  const agreement = world.finance?.agreements.find((a) => a.teamId === teamId);
  const share = agreement?.prizeShare ?? 100 / Math.max(1, teamCount);
  const middle = (teamCount + 1) / 2;
  const weight = clamp(1 + (middle - position) * 0.03, 0.7, 1.3);
  return round2((prizePot(world) * share * weight) / 100);
}

/* ------------------------------------------------------------------ */
/* Budget plan                                                         */
/* ------------------------------------------------------------------ */

export function clampBudgetLine(line: keyof FinanceBudget, value: number): number {
  const limit = BUDGET_LIMITS[line];
  const stepped = Math.round(value / limit.step) * limit.step;
  return round2(clamp(stepped, limit.min, limit.max));
}

/** True when the staff line does not cover the salary bill. */
export function staffShortfall(world: World): number {
  return round2(Math.max(0, requiredStaffCost(world) - (world.finance?.budget.staff ?? 0)));
}

export function budgetWarnings(world: World): string[] {
  const warnings: string[] = [];
  const short = staffShortfall(world);
  if (short > 0) warnings.push(`Staff line is $${short.toFixed(1)}M below the salary bill. Morale falls each round.`);
  if ((world.finance?.budget.travel ?? 0) < 6) warnings.push('Travel line is under $6M. The FIA looks unprepared and reputation falls.');
  if ((world.finance?.budget.development ?? 0) < 8) warnings.push('Development line is under $8M. Only one cost cap audit is possible.');
  return warnings;
}

/* ------------------------------------------------------------------ */
/* Cost cap                                                            */
/* ------------------------------------------------------------------ */

export interface CapBreach {
  teamId: string;
  capLevel: number;
  spend: number;
  overage: number;
}

/** Teams whose declared spend is over their agreement level. Pure: no cases. */
export function findCapBreaches(world: World): CapBreach[] {
  const breaches: CapBreach[] = [];
  for (const team of world.teams) {
    const agreement = world.finance?.agreements.find((a) => a.teamId === team.id);
    const capLevel = round2(agreement?.capLevel ?? budgetCapLevel(world));
    const spend = round2(team.budget);
    if (spend > capLevel + CAP_TOLERANCE) {
      breaches.push({ teamId: team.id, capLevel, spend, overage: round2(spend - capLevel) });
    }
  }
  return breaches;
}

export function pointsForOverage(overage: number): number {
  return clamp(Math.round(overage * POINTS_PER_MILLION), POINTS_PER_MILLION, 25);
}

export function fineForOverage(overage: number): number {
  return round2(Math.max(1, overage * 2));
}

/* ------------------------------------------------------------------ */
/* Contracts                                                           */
/* ------------------------------------------------------------------ */

export function driverTarget(driver: Driver): number {
  return Math.round((driver.pace * 0.4 + driver.racecraft * 0.3) * 0.5);
}

export function makeDriverContract(world: World, driver: Driver): Contract {
  const seasons = clamp(Math.round(driver.contractYears) || 1, 1, 4);
  return {
    id: `ctr-${driver.id}`,
    kind: 'driver',
    subjectId: driver.id,
    teamId: driver.teamId,
    startYear: world.year,
    seasons,
    value: round2(driver.salary),
    performance: driverTarget(driver),
    exitFee: round2(driver.salary * 0.5),
    status: 'active',
  };
}

export function activeContracts(world: World, kind?: 'driver' | 'staff'): Contract[] {
  const list = (world.finance?.contracts ?? []).filter((c) => c.status === 'active');
  return kind ? list.filter((c) => c.kind === kind) : list;
}

/** Contracts above the limits the President set. */
export function contractBreaches(world: World): Contract[] {
  const limits = world.finance?.limits ?? { maxSeasons: 3, maxValue: 12 };
  return activeContracts(world).filter((c) => c.seasons > limits.maxSeasons || c.value > limits.maxValue + 0.001);
}

export function contractSubjectName(world: World, contract: Contract): string {
  if (contract.kind === 'driver') {
    return world.drivers.find((d) => d.id === contract.subjectId)?.name ?? 'Unknown driver';
  }
  for (const dept of world.departments) {
    const staff = dept.staff.find((s) => s.id === contract.subjectId);
    if (staff) return staff.name;
  }
  return 'Unknown staff';
}

/* ------------------------------------------------------------------ */
/* Initial state                                                       */
/* ------------------------------------------------------------------ */

export function createFinanceState(world: World): FinanceState {
  const cap = budgetCapLevel(world);
  const teamCount = Math.max(1, world.teams.length);
  const agreements: TeamAgreement[] = world.teams.map((t) => ({
    teamId: t.id,
    entryFee: round2(1.2 + t.budget / 45),
    prizeShare: round2(100 / teamCount),
    capLevel: cap,
    startYear: world.year,
    endYear: world.year,
  }));
  const contracts: Contract[] = [];
  for (const d of world.drivers) {
    if (!d.retired) contracts.push(makeDriverContract(world, d));
  }
  for (const dept of world.departments) {
    for (const s of dept.staff) {
      contracts.push({
        id: `ctr-${s.id}`,
        kind: 'staff',
        subjectId: s.id,
        teamId: null,
        startYear: s.since,
        seasons: 2,
        value: round2(s.salary),
        performance: s.skill,
        exitFee: round2(s.salary * 0.6),
        status: 'active',
      });
    }
  }
  const staff = round2(clamp(requiredStaffCost(world) + 4, BUDGET_LIMITS.staff.min, BUDGET_LIMITS.staff.max));
  return {
    budget: { staff, travel: 8, development: 16 },
    agreements,
    contracts,
    capCases: [],
    // Defaults cover the real market: no contract starts over the limit.
    limits: { maxSeasons: 4, maxValue: 18 },
    auditsLeft: clamp(1 + Math.floor(16 / 8), 1, 5),
    paidRound: null,
  };
}
