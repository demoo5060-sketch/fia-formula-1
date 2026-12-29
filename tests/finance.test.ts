import { describe, expect, it } from 'vitest';
import {
  advanceSeason,
  auditContracts,
  auditCostCap,
  computeStandings,
  createWorld,
  decideCase,
  openCase,
  prepareWeekend,
  releaseContract,
  renewContract,
  setFinanceBudget,
  setRegulation,
  settleRoundFinance,
  syncContracts,
} from '../src/engine/world';
import {
  BUDGET_LIMITS,
  activeContracts,
  auditAllowance,
  balance,
  budgetCapLevel,
  contractBreaches,
  costLines,
  findCapBreaches,
  fineForOverage,
  incomeLines,
  pointsForOverage,
  prizePayout,
  prizePot,
  recurringIncome,
  requiredStaffCost,
  SANCTION_FEE,
  seasonCost,
  seasonIncome,
  staffShortfall,
} from '../src/engine/finance';
import { exportWorld, importWorld, migrateWorld } from '../src/engine/save';
import { simulateActiveRaceHeadless, startRace } from '../src/engine/race';
import type { World } from '../src/engine/types';

function newWorld(seed = 5150, races = 4): World {
  return createWorld({ mode: 'career', preset: 'fictional', seed, races, presidentName: 'Adam' });
}

function runOneRace(world: World): void {
  startRace(world, { autoControl: true });
  simulateActiveRaceHeadless(world);
}

function capCaseFor(world: World, overage: number) {
  const team = world.teams[0];
  const c = openCase(world, {
    type: 'technical',
    teamIds: [team.id],
    driverIds: [...team.driverIds],
    title: `Cost cap breach — ${team.name}`,
  });
  const capCase = {
    id: 'cap-test',
    caseId: c.id,
    teamId: team.id,
    year: world.year,
    round: 1,
    capLevel: 135,
    spend: 135 + overage,
    overage,
    decision: 'pending' as const,
  };
  world.finance.capCases.push(capCase);
  return { team, c, capCase };
}

describe('FIA accounts', () => {
  it('builds income lines with no random values', () => {
    const world = newWorld();
    const first = incomeLines(world);
    expect(incomeLines(world)).toEqual(first);
    expect(first.slice(0, 3).map((l) => l.label)).toEqual(['Team entry fees', 'Broadcast share', 'Sponsorship']);
    expect(first[0].amount).toBeCloseTo(
      world.finance.agreements.reduce((s, a) => s + a.entryFee, 0),
      2,
    );
    expect(seasonIncome(world)).toBeCloseTo(first.reduce((s, l) => s + l.amount, 0), 2);
    expect(seasonIncome(world)).toBeGreaterThan(seasonCost(world));
  });

  it('follows reputation and public opinion', () => {
    const world = newWorld();
    const before = balance(world).income;
    world.reputation = 95;
    world.publicOpinion = 90;
    expect(balance(world).income).toBeGreaterThan(before);
  });

  it('keeps every budget line inside its limits', () => {
    const world = newWorld();
    expect(setFinanceBudget(world, 'travel', -50).ok).toBe(true);
    expect(world.finance.budget.travel).toBe(BUDGET_LIMITS.travel.min);
    setFinanceBudget(world, 'travel', 999);
    expect(world.finance.budget.travel).toBe(BUDGET_LIMITS.travel.max);
  });

  it('refuses a plan that would run the FIA into debt', () => {
    const world = newWorld();
    world.fiaFunds = 1;
    for (const line of ['staff', 'travel', 'development'] as const) {
      world.finance.budget[line] = BUDGET_LIMITS[line].max;
    }
    world.finance.budget.staff = BUDGET_LIMITS.staff.min;
    const res = setFinanceBudget(world, 'staff', BUDGET_LIMITS.staff.max);
    expect(res.ok).toBe(false);
    expect(world.finance.budget.staff).toBe(BUDGET_LIMITS.staff.min);
  });

  it('bills one round of money once', () => {
    const world = newWorld();
    const funds = world.fiaFunds;
    const first = settleRoundFinance(world);
    expect(first.income).toBeGreaterThan(0);
    expect(first.cost).toBeGreaterThan(0);
    expect(world.fiaFunds).toBeCloseTo(funds + first.net, 2);
    const second = settleRoundFinance(world);
    expect(second.income).toBe(0);
    expect(world.fiaFunds).toBeCloseTo(funds + first.net, 2);
  });

  it('hurts morale and reputation when the staff line is below the salary bill', () => {
    const world = newWorld();
    world.finance.budget.staff = BUDGET_LIMITS.staff.min;
    expect(staffShortfall(world)).toBeGreaterThan(0);
    world.reputation = 60;
    const morale = world.departments.find((d) => d.id === 'sporting')!.staff[0].morale;
    prepareWeekend(world);
    expect(world.reputation).toBeLessThan(60);
    expect(world.departments.find((d) => d.id === 'sporting')!.staff[0].morale).toBeLessThan(morale + 2);
  });

  it('pays prize money to the teams at the season end', () => {
    const world = newWorld();
    const team = world.teams[0];
    team.budget = budgetCapLevel(world);
    expect(prizePot(world)).toBeGreaterThan(0);
    const total = world.teams.reduce(
      (s, t, i) => s + prizePayout(world, t.id, i + 1, world.teams.length),
      0,
    );
    expect(total).toBeGreaterThan(prizePot(world) * 0.8);
    expect(total).toBeLessThan(prizePot(world) * 1.2);

    world.seasonComplete = true;
    const funds = world.fiaFunds;
    const res = advanceSeason(world);
    expect(res.ok).toBe(true);
    const paid = world.financeLog.filter((e) => e.year === world.year - 1 && e.category === 'prize');
    expect(paid.length).toBe(world.teams.length);
    const totalPaid = paid.reduce((s, e) => s - e.amount, 0);
    expect(totalPaid).toBeCloseTo(prizePot(world), 0);
    expect(world.fiaFunds).toBeLessThan(funds);
  });
});

describe('money rules from the review', () => {
  it('uses one surplus rule, with prize money inside it', () => {
    const world = newWorld();
    const bal = balance(world);
    expect(bal.prize).toBeCloseTo(prizePot(world), 2);
    expect(bal.net).toBeCloseTo(bal.income - bal.cost - bal.prize, 2);
    expect(balance(world)).toEqual(bal);
  });

  it('does not bill a fine again in later rounds', () => {
    const world = newWorld(5151, 6);
    world.financeLog.unshift({ year: world.year, round: 1, label: 'Fine paid to the FIA', amount: 22, category: 'fine' });
    world.fiaFunds = 100;
    const rounds = world.calendar.length;
    const first = settleRoundFinance(world);
    expect(first.income).toBeCloseTo(recurringIncome(world) / rounds, 1);
    expect(first.income).toBeLessThan(recurringIncome(world) / rounds + 0.01);
    for (let i = 2; i <= 4; i++) {
      world.raceIndex = i - 1;
      const funds = world.fiaFunds;
      const bill = settleRoundFinance(world);
      expect(bill.income).toBeCloseTo(recurringIncome(world) / rounds, 1);
      expect(world.fiaFunds).toBeCloseTo(funds + bill.net, 2);
    }
  });

  it('shows the race sanctioning fee in the income lines', () => {
    const world = newWorld();
    runOneRace(world);
    const line = incomeLines(world).find((l) => l.label === 'Race sanctioning fees');
    expect(line).toBeTruthy();
    expect(line!.amount).toBeCloseTo(SANCTION_FEE * world.results.filter((r) => r.year === world.year).length, 2);
    // The fee is already in the funds and is not part of the round bill.
    world.raceIndex = 2;
    const bill = settleRoundFinance(world);
    expect(bill.income).toBeLessThan(SANCTION_FEE * 12 + recurringIncome(world) / 4);
  });

  it('applies a lower Team Budget Cap to agreements and the audit at once', () => {
    const world = newWorld();
    const res = setRegulation(world, 'budgetCap', 90);
    expect(res.ok).toBe(true);
    expect(budgetCapLevel(world)).toBe(90);
    for (const a of world.finance.agreements) expect(a.capLevel).toBe(90);
    const audit = auditCostCap(world);
    expect(audit.breaches).toBeGreaterThan(0);
    expect(audit.message).not.toContain('No cost cap breach');
  });

  it('aligns the cost cap case round with the round Finance shows', () => {
    const world = newWorld();
    runOneRace(world);
    setRegulation(world, 'budgetCap', 90);
    const audit = auditCostCap(world);
    expect(audit.breaches).toBeGreaterThan(0);
    const cap = world.finance.capCases[0];
    const kase = world.cases.find((c) => c.id === cap.caseId)!;
    expect(kase.round).toBe(cap.round);
    expect(cap.round).toBe(world.raceIndex + 1);
  });

  it('holds a DSQ decided before the round and applies it to the next race', () => {
    const world = newWorld();
    const driver = world.drivers[0];
    const c = openCase(world, { type: 'technical', driverIds: [driver.id], teamIds: [driver.teamId] });
    const res = decideCase(world, c.id, 'dsq');
    expect(res.ok).toBe(true);
    expect(world.results.length).toBe(0);
    expect(world.pendingDsq.some((p) => p.driverId === driver.id)).toBe(true);
    runOneRace(world);
    const entry = world.results[0].classification.find((e) => e.driverId === driver.id);
    expect(entry?.dsq).toBe(true);
    expect(entry?.points).toBe(0);
    expect(world.pendingDsq.some((p) => p.driverId === driver.id)).toBe(false);
  });

  it('keeps the audit count inside the allowance when Development falls', () => {
    const world = newWorld();
    const before = world.finance.auditsLeft;
    expect(before).toBe(3);
    setFinanceBudget(world, 'development', 4);
    expect(auditAllowance(world)).toBe(1);
    expect(world.finance.auditsLeft).toBeLessThanOrEqual(1);
  });

  it('starts with no contract over the FIA limits', () => {
    const world = newWorld();
    expect(contractBreaches(world)).toHaveLength(0);
    const values = activeContracts(world, 'driver').map((c) => c.value);
    expect(Math.max(...values)).toBeLessThanOrEqual(world.finance.limits.maxValue);
  });

  it('removes released staff contracts from the save', () => {
    const world = newWorld();
    const contract = activeContracts(world, 'staff').find((c) => {
      const dept = world.departments.find((d) => d.staff.some((s) => s.id === c.subjectId));
      return (dept?.staff.length ?? 0) > 1;
    })!;
    releaseContract(world, contract.id);
    syncContracts(world);
    expect(world.finance.contracts.some((c) => c.id === contract.id)).toBe(false);
    const loaded = importWorld(exportWorld(world));
    expect(loaded.finance.contracts.some((c) => c.id === contract.id)).toBe(false);
  });
});

describe('cost cap', () => {
  it('finds the teams that are over their agreement level', () => {
    const world = newWorld();
    world.teams.forEach((t) => (t.budget = budgetCapLevel(world) - 2));
    world.teams[0].budget = budgetCapLevel(world) + 6;
    const breaches = findCapBreaches(world);
    expect(breaches).toHaveLength(1);
    expect(breaches[0].teamId).toBe(world.teams[0].id);
    expect(breaches[0].overage).toBeCloseTo(6, 2);
  });

  it('opens a real investigation and does not repeat it', () => {
    const world = newWorld();
    world.teams.forEach((t) => (t.budget = budgetCapLevel(world) - 2));
    world.teams[0].budget = budgetCapLevel(world) + 6;
    const cases = world.cases.length;
    const audits = world.finance.auditsLeft;
    const res = auditCostCap(world);
    expect(res.breaches).toBe(1);
    expect(world.cases.length).toBe(cases + 1);
    expect(world.cases[0].title).toContain('Cost cap breach');
    expect(world.finance.capCases).toHaveLength(1);
    expect(world.finance.auditsLeft).toBe(audits - 1);
    auditCostCap(world);
    expect(world.cases.length).toBe(cases + 1);
  });

  it('spends the audit allowance', () => {
    const world = newWorld();
    world.finance.auditsLeft = 0;
    const res = auditCostCap(world);
    expect(res.ok).toBe(false);
    expect(res.breaches).toBe(0);
  });

  it('turns a fine into money for the FIA', () => {
    const world = newWorld();
    const { c } = capCaseFor(world, 3);
    const funds = world.fiaFunds;
    const res = decideCase(world, c.id, 'fine');
    expect(res.ok).toBe(true);
    expect(world.fiaFunds).toBeCloseTo(funds + fineForOverage(3), 2);
    expect(world.finance.capCases[0].decision).toBe('fine');
  });

  it('moves the championship standings with a points deduction', () => {
    const world = newWorld();
    runOneRace(world);
    const { team, c } = capCaseFor(world, 2);
    const before = new Map(computeStandings(world).map((r) => [r.driverId, r.points]));
    const res = decideCase(world, c.id, 'points');
    expect(res.ok).toBe(true);
    const after = new Map(computeStandings(world).map((r) => [r.driverId, r.points]));
    for (const id of team.driverIds) {
      expect(world.pointDeductions[id]).toBe(pointsForOverage(2));
      expect(after.get(id)).toBeCloseTo(Math.max(0, (before.get(id) ?? 0) - pointsForOverage(2)), 2);
    }
    expect(world.finance.capCases[0].decision).toBe('points');
  });

  it('disqualifies every car of the team from the round', () => {
    const world = newWorld();
    runOneRace(world);
    const { team, c } = capCaseFor(world, 4);
    const res = decideCase(world, c.id, 'dsq');
    expect(res.ok).toBe(true);
    const result = world.results[0];
    for (const entry of result.classification.filter((e) => team.driverIds.includes(e.driverId))) {
      expect(entry.dsq).toBe(true);
      expect(entry.points).toBe(0);
    }
    expect(world.finance.capCases[0].decision).toBe('dsq');
  });
});

describe('contracts', () => {
  it('registers a contract for every driver and every staff member', () => {
    const world = newWorld();
    const drivers = activeContracts(world, 'driver');
    const staff = activeContracts(world, 'staff');
    expect(drivers).toHaveLength(world.drivers.filter((d) => !d.retired).length);
    expect(staff).toHaveLength(world.departments.reduce((s, d) => s + d.staff.length, 0));
    for (const c of [...drivers, ...staff]) {
      expect(c.seasons).toBeGreaterThan(0);
      expect(c.value).toBeGreaterThan(0);
      expect(c.performance).toBeGreaterThan(0);
      expect(c.exitFee).toBeGreaterThan(0);
    }
  });

  it('renews a staff contract for 25% of its value', () => {
    const world = newWorld();
    const contract = activeContracts(world, 'staff')[0];
    contract.seasons = 1;
    const funds = world.fiaFunds;
    const res = renewContract(world, contract.id);
    expect(res.ok).toBe(true);
    expect(contract.seasons).toBe(2);
    expect(world.fiaFunds).toBeCloseTo(funds - contract.value / 1.05 * 0.25, 1);
  });

  it('does not let the FIA sign drivers', () => {
    const world = newWorld();
    const driverContract = activeContracts(world, 'driver')[0];
    expect(renewContract(world, driverContract.id).ok).toBe(false);
    expect(releaseContract(world, driverContract.id).ok).toBe(false);
  });

  it('pays the exit clause and removes the staff member', () => {
    const world = newWorld();
    const contract = activeContracts(world, 'staff').find((c) => {
      const dept = world.departments.find((d) => d.staff.some((s) => s.id === c.subjectId));
      return (dept?.staff.length ?? 0) > 1;
    })!;
    const dept = world.departments.find((d) => d.staff.some((s) => s.id === contract.subjectId))!;
    const count = dept.staff.length;
    const funds = world.fiaFunds;
    const res = releaseContract(world, contract.id);
    expect(res.ok).toBe(true);
    expect(dept.staff.length).toBe(count - 1);
    expect(contract.status).toBe('released');
    expect(world.fiaFunds).toBeCloseTo(funds - contract.exitFee, 2);
  });

  it('opens a case when a contract breaks the FIA limits', () => {
    const world = newWorld();
    world.finance.limits = { maxSeasons: 1, maxValue: 6 };
    const breaches = contractBreaches(world);
    expect(breaches.length).toBeGreaterThan(0);
    const before = world.cases.length;
    const res = auditContracts(world);
    expect(res.breaches).toBe(breaches.length);
    expect(world.cases.length).toBe(before + breaches.length);
    expect(world.cases[0].title).toContain('Contract breach');
    expect(auditContracts(world).breaches).toBe(0);
  });
});

describe('finance saves', () => {
  it('keeps the accounts in an exported file', () => {
    const world = newWorld();
    world.finance.budget.travel = 11;
    const loaded = importWorld(exportWorld(world));
    expect(loaded.finance.budget.travel).toBe(11);
    expect(loaded.finance.agreements).toHaveLength(world.teams.length);
    expect(loaded.finance.contracts.length).toBe(world.finance.contracts.length);
  });

  it('gives an older save a full set of accounts', () => {
    const world = newWorld();
    delete (world as Partial<World>).finance;
    const migrated = migrateWorld(world);
    expect(migrated.finance).toBeTruthy();
    expect(migrated.finance.budget.staff).toBeGreaterThan(0);
    expect(migrated.finance.agreements.length).toBe(world.teams.length);
    expect(migrated.finance.contracts.length).toBeGreaterThan(0);
    expect(requiredStaffCost(migrated)).toBeGreaterThan(0);
    expect(costLines(migrated)).toHaveLength(3);
  });
});
