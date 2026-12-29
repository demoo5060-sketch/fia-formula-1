import type { QualiCar, QualiResult, QualiState, World } from './types';
import { getDriver, getTeam, rngOf, saveRng } from './world';
import { clamp, round2 } from './rng';
import { applyGridPenalties } from './race';

/** Qualifying advances at the same sim-to-real ratio as the race. */
export const QUALI_RATE = 30;

export interface StagePlan {
  name: string;
  /** Cars that advance to the next stage. Null on the final stage. */
  keep: number | null;
  clock: number;
  detail: string;
}

export function stagePlan(world: World): StagePlan[] {
  const format = world.regulations.find((r) => r.id === 'qualifyingFormat')?.value ?? 1;
  const field = world.drivers.filter((d) => !d.retired).length;
  if (format === 0) {
    return [{ name: 'One-shot qualifying', keep: null, clock: 420, detail: 'Every driver gets one clean run. Mistakes are costly.' }];
  }
  return [
    { name: 'Q1', keep: Math.min(15, field), clock: 360, detail: 'All cars. The slowest cars are eliminated.' },
    { name: 'Q2', keep: Math.min(10, field), clock: 300, detail: 'Fifteen cars. Five more drivers are eliminated.' },
    { name: 'Q3', keep: null, clock: 240, detail: 'The top ten fight for pole position.' },
  ];
}

export function startQualifying(world: World): QualiState {
  const round = world.calendar[world.raceIndex];
  if (!round) throw new Error('No race left in the calendar.');
  const rng = rngOf(world);
  const plan = stagePlan(world);
  const cars: QualiCar[] = world.drivers
    .filter((d) => !d.retired)
    .map((d) => ({
      driverId: d.id,
      teamId: d.teamId,
      bestMs: null,
      lastMs: null,
      lapCount: 0,
      nextLapAt: rng.range(1, 12),
      out: false,
      note: null,
      position: 0,
    }));
  const first = plan[0];
  const state: QualiState = {
    round: round.round,
    year: world.year,
    circuit: round.circuit,
    stageIndex: 0,
    stageName: first.name,
    clock: first.clock,
    stageClock: first.clock,
    elapsed: 0,
    cars,
    log: [{ t: 0, text: `${first.name} is under way at the ${round.circuit.name}. ${cars.length} cars are on track.`, kind: 'info' }],
    flag: 'green',
    speed: 1,
    finished: false,
    pendingPenalties: {},
    sweeps: 0,
    grid: null,
  };
  rankQualiCars(state);
  world.quali = state;
  saveRng(world, rng);
  world.updated = Date.now();
  return state;
}

export function activeQuali(world: World): QualiState | null {
  const q = world.quali;
  const round = world.calendar[world.raceIndex];
  if (!q || !round) return null;
  if (q.year !== world.year || q.round !== round.round) return null;
  return q;
}

function rankQualiCars(q: QualiState): QualiCar[] {
  const ranked = [...q.cars].sort((a, b) => {
    if (a.out !== b.out) return a.out ? 1 : -1;
    if (a.bestMs == null && b.bestMs == null) return a.driverId.localeCompare(b.driverId);
    if (a.bestMs == null) return 1;
    if (b.bestMs == null) return -1;
    return a.bestMs - b.bestMs || a.driverId.localeCompare(b.driverId);
  });
  ranked.forEach((c, i) => (c.position = i + 1));
  return ranked;
}

function qualiLapMs(world: World, q: QualiState, car: QualiCar, rng: { range: (a: number, b: number) => number; next: () => number }): number {
  const team = getTeam(world, car.teamId);
  const driver = getDriver(world, car.driverId);
  const format = world.regulations.find((r) => r.id === 'qualifyingFormat')?.value ?? 1;
  const perf = team.aero * 0.45 + team.chassis * 0.3 + team.power * 0.25;
  let ms = q.circuit.baseLap * 1000;
  ms *= 1 + ((85 - perf) / 100) * 0.12;
  ms *= 1 + ((90 - driver.pace) / 100) * 0.09;
  ms *= 1 + ((100 - driver.consistency) / 100) * 0.008;
  ms *= 0.984; // low fuel and soft tyres
  const spread = (180 + (100 - driver.consistency) * 5) * (format === 0 ? 1.7 : 1);
  ms += rng.range(-spread, spread);
  return Math.max(52000, Math.round(ms));
}

/** Advance the session by real time. Headless callers pass small fixed steps. */
export function stepQualifying(world: World, dtRealMs: number): void {
  const q = world.quali;
  if (!q || q.finished || q.flag === 'red') return;
  const rng = rngOf(world);
  const simMs = Math.min(dtRealMs, 120) * QUALI_RATE * q.speed;
  const dtS = simMs / 1000;
  q.elapsed += dtS;
  q.clock -= dtS;

  if (q.clock <= 0) {
    advanceStage(world, q, rng);
    saveRng(world, rng);
    world.updated = Date.now();
    return;
  }

  for (const car of q.cars) {
    if (car.out) continue;
    let guard = 0;
    while (q.elapsed >= car.nextLapAt && guard++ < 5) {
      const lapMs = qualiLapMs(world, q, car, rng);
      car.lastMs = lapMs;
      car.lapCount += 1;
      const improved = car.bestMs == null || lapMs < car.bestMs;
      if (improved) {
        const wasPole = rankQualiCars(q)[0]?.driverId === car.driverId;
        car.bestMs = lapMs;
        car.note = null;
        const ranked = rankQualiCars(q);
        const pos = ranked.findIndex((c) => c.driverId === car.driverId) + 1;
        if (pos === 1 && (!wasPole || car.lapCount === 1 || q.log[0]?.kind !== 'lap' || !q.log[0].text.startsWith(getDriver(world, car.driverId).name))) {
          q.log.unshift({ t: q.elapsed, text: `PROVISIONAL POLE: ${getDriver(world, car.driverId).name} sets ${formatLapMsShort(lapMs)}.`, kind: 'lap' });
        } else if (pos <= 3 && car.lapCount <= 2) {
          q.log.unshift({ t: q.elapsed, text: `${getDriver(world, car.driverId).name} moves up to P${pos} with ${formatLapMsShort(lapMs)}.`, kind: 'lap' });
        }
      } else {
        car.note = null;
      }
      car.nextLapAt = q.elapsed + lapMs / 1000 + rng.range(3, 13);
    }
  }
  rankQualiCars(q);
  if (q.log.length > 50) q.log.length = 50;
  saveRng(world, rng);
  world.updated = Date.now();
}

function formatLapMsShort(ms: number): string {
  const s = ms / 1000;
  const m = Math.floor(s / 60);
  return m > 0 ? `${m}:${(s - m * 60).toFixed(3).padStart(6, '0')}` : s.toFixed(3);
}

function advanceStage(world: World, q: QualiState, rng: ReturnType<typeof rngOf>): void {
  const plan = stagePlan(world);
  const finishedStage = plan[q.stageIndex];
  const ranked = rankQualiCars(q);
  if (finishedStage && finishedStage.keep != null) {
    const eliminated = ranked.slice(finishedStage.keep);
    for (const car of eliminated) {
      if (!car.out) {
        car.out = true;
        car.note = 'Eliminated';
        q.log.unshift({ t: q.elapsed, text: `${finishedStage.name} over: ${getDriver(world, car.driverId).name} is eliminated.`, kind: 'info' });
      }
    }
  }
  const next = q.stageIndex + 1;
  if (next >= plan.length) {
    finishQualifying(world, q);
    return;
  }
  q.stageIndex = next;
  q.stageName = plan[next].name;
  q.clock = plan[next].clock;
  q.stageClock = plan[next].clock;
  q.flag = 'green';
  for (const car of q.cars) {
    if (!car.out) car.nextLapAt = q.elapsed + rng.range(1, 10);
  }
  q.log.unshift({ t: q.elapsed, text: `${plan[next].name} begins. ${q.cars.filter((c) => !c.out).length} cars remain.`, kind: 'flag' });
  if (q.log.length > 60) q.log.length = 60;
}

function finishQualifying(world: World, q: QualiState): void {
  const ranked = rankQualiCars(q);
  const order = ranked.map((c) => c.driverId);
  const penalties: Record<string, number> = { ...q.pendingPenalties };
  for (const [id, places] of Object.entries(world.gridPenalties)) {
    penalties[id] = (penalties[id] ?? 0) + places;
  }
  const gridOrder = applyGridPenalties(order, penalties);
  q.grid = gridOrder.map((driverId, i) => ({
    driverId,
    lapMs: q.cars.find((c) => c.driverId === driverId)?.bestMs ?? 0,
    position: i + 1,
  }));
  world.gridPenalties = {};
  q.pendingPenalties = {};
  q.finished = true;
  const poleCar = q.grid[0];
  const pole = poleCar ? getDriver(world, poleCar.driverId) : null;
  const fast = ranked[0];
  q.log.unshift({
    t: q.elapsed,
    text: `CHEQUERED FLAG: ${pole ? `${pole.name} takes pole position` : 'Qualifying is complete'}${fast?.bestMs ? ` with ${formatLapMsShort(fast.bestMs)}` : ''}.`,
    kind: 'flag',
  });
  if (q.log.length > 60) q.log.length = 60;
  world.updated = Date.now();
}

export type QualiAction = 'delete-lap' | 'grid3' | 'sweep' | 'red' | 'resume' | 'send-out';

/** Player decisions that shape the grid. Every action is logged in the session notes. */
export function qualiAction(world: World, action: QualiAction, driverId?: string): { ok: boolean; message: string } {
  const q = world.quali;
  if (!q) return { ok: false, message: 'No qualifying session is active.' };
  if (q.finished && action !== 'red' && action !== 'resume') return { ok: false, message: 'The grid is already set.' };
  const rng = rngOf(world);
  if (action === 'red') {
    if (q.finished) return { ok: false, message: 'The session is over.' };
    q.flag = 'red';
    q.log.unshift({ t: q.elapsed, text: 'RED FLAG: Qualifying is suspended. The clock is stopped.', kind: 'flag' });
    return { ok: true, message: 'Qualifying suspended (red flag).' };
  }
  if (action === 'resume') {
    if (q.flag !== 'red') return { ok: false, message: 'The session is not suspended.' };
    q.flag = 'green';
    q.log.unshift({ t: q.elapsed, text: 'Session resumes. Cars return to the track.', kind: 'flag' });
    return { ok: true, message: 'Qualifying resumed.' };
  }
  if (q.finished) return { ok: false, message: 'The grid is already set.' };
  if (action === 'send-out') {
    const car = q.cars.find((c) => c.driverId === driverId);
    if (!car) return { ok: false, message: 'Select a driver.' };
    if (car.out) return { ok: false, message: 'That driver is already eliminated.' };
    const d = getDriver(world, car.driverId);
    car.nextLapAt = q.elapsed + 0.5;
    car.note = 'Out lap';
    q.log.unshift({ t: q.elapsed, text: `GREEN LIGHT: ${d.name} is sent out for a flying lap.`, kind: 'info' });
    saveRng(world, rng);
    return { ok: true, message: `${d.name} is sent out.` };
  }
  if (action === 'delete-lap') {
    const car = q.cars.find((c) => c.driverId === driverId);
    if (!car) return { ok: false, message: 'Select a driver.' };
    if (car.out) return { ok: false, message: 'That driver is already eliminated.' };
    if (car.bestMs == null) return { ok: false, message: `${getDriver(world, car.driverId).name} has no valid lap to delete.` };
    const old = car.bestMs;
    car.bestMs = null;
    car.note = 'Lap deleted';
    rankQualiCars(q);
    q.log.unshift({
      t: q.elapsed,
      text: `LAP DELETED: ${getDriver(world, car.driverId).name} loses ${formatLapMsShort(old)} for exceeding track limits.`,
      kind: 'penalty',
    });
    saveRng(world, rng);
    return { ok: true, message: `${getDriver(world, car.driverId).name}: best lap deleted.` };
  }
  if (action === 'grid3') {
    const car = q.cars.find((c) => c.driverId === driverId);
    if (!car) return { ok: false, message: 'Select a driver.' };
    q.pendingPenalties[car.driverId] = (q.pendingPenalties[car.driverId] ?? 0) + 3;
    car.note = `+${q.pendingPenalties[car.driverId]} grid`;
    q.log.unshift({
      t: q.elapsed,
      text: `GRID PENALTY: ${getDriver(world, car.driverId).name} will drop ${q.pendingPenalties[car.driverId]} places for a procedural infringement.`,
      kind: 'penalty',
    });
    return { ok: true, message: `${getDriver(world, car.driverId).name}: 3-place grid penalty.` };
  }
  if (action === 'sweep') {
    if (q.sweeps >= 3) return { ok: false, message: 'No further track-limit sweeps are allowed this session.' };
    const targets = q.cars.filter((c) => !c.out && c.bestMs != null);
    if (!targets.length) return { ok: false, message: 'No valid laps to review yet.' };
    q.sweeps += 1;
    const picks = rng.shuffle(targets).slice(0, Math.min(2, targets.length));
    for (const car of picks) {
      car.bestMs = null;
      car.note = 'Lap deleted';
      q.log.unshift({ t: q.elapsed, text: `TRACK LIMITS SWEEP: lap time of ${getDriver(world, car.driverId).name} is deleted.`, kind: 'penalty' });
    }
    rankQualiCars(q);
    saveRng(world, rng);
    return { ok: true, message: `Track limits sweep: ${picks.length} lap time(s) deleted.` };
  }
  return { ok: false, message: 'Unknown action.' };
}

/** Run the rest of qualifying without the animated screen (instant simulation). */
export function runInstantQualifying(world: World): QualiResult[] {
  let q = activeQuali(world);
  if (!q) q = startQualifying(world);
  if (!q.finished) {
    const prevSpeed = q.speed;
    q.speed = 20;
    let guard = 0;
    while (!q.finished && guard++ < 5000) {
      if (q.flag === 'red' && q.stageIndex === 0 && q.clock <= 0) q.flag = 'green';
      if (q.flag === 'red') q.flag = 'green';
      stepQualifying(world, 100);
    }
    q.speed = prevSpeed;
  }
  return q.grid ?? [];
}

export function qualiPoleTime(world: World): number | null {
  const q = world.quali;
  if (!q) return null;
  const best = q.cars.reduce<number | null>((min, c) => (c.bestMs != null && (min == null || c.bestMs < min) ? c.bestMs : min), null);
  return best;
}

export function qualiGapMs(bestMs: number | null, poleMs: number | null): string {
  if (bestMs == null || poleMs == null) return '—';
  const gap = (bestMs - poleMs) / 1000;
  return gap <= 0.0005 ? 'POLE' : `+${gap.toFixed(3)}`;
}

export function qualiLeaderboard(world: World) {
  const q = world.quali;
  if (!q) return [];
  const pole = qualiPoleTime(world);
  return rankQualiCars(q).map((c, i) => {
    const d = getDriver(world, c.driverId);
    const t = getTeam(world, c.teamId);
    return {
      position: i + 1,
      driverId: c.driverId,
      code: d.code,
      name: d.name,
      teamName: t.short,
      color: t.color,
      bestMs: c.bestMs,
      lastMs: c.lastMs,
      gap: qualiGapMs(c.bestMs, pole),
      lapCount: c.lapCount,
      out: c.out,
      note: c.note ?? (q.pendingPenalties[c.driverId] ? `+${q.pendingPenalties[c.driverId]} grid` : ''),
    };
  });
}

/** Useful for tests and the UI. */
export function qualiClockText(seconds: number): string {
  const s = Math.max(0, Math.ceil(seconds));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

export { round2, clamp };
