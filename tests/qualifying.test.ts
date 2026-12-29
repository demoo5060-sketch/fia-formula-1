import { describe, expect, it } from 'vitest';
import { createWorld, prepareWeekend } from '../src/engine/world';
import { autoResolveSteward } from '../src/engine/stewards';
import { startRace, stepRace, setRaceFlag } from '../src/engine/race';
import {
  activeQuali,
  qualiAction,
  runInstantQualifying,
  startQualifying,
  stepQualifying,
} from '../src/engine/qualifying';

function newWorld(seed = 4242) {
  return createWorld({ mode: 'career', preset: 'fictional', seed, races: 5, presidentName: 'Adam' });
}

describe('playable qualifying', () => {
  it('runs the full session and builds a complete grid', () => {
    const world = newWorld();
    prepareWeekend(world);
    const q = startQualifying(world);
    expect(q.cars).toHaveLength(20);
    expect(activeQuali(world)).toBe(q);
    const grid = runInstantQualifying(world);
    expect(grid).toHaveLength(20);
    expect(new Set(grid.map((g) => g.driverId)).size).toBe(20);
    expect(q.finished).toBe(true);
    expect(q.stageIndex).toBeGreaterThanOrEqual(1);
    expect(world.quali?.grid).toEqual(grid);
    expect(grid.map((g) => g.position)).toEqual(grid.map((_, i) => i + 1));
    expect(grid.every((g) => g.lapMs > 0)).toBe(true);
    // The fastest car in the session starts at the front when there are no penalties.
    const fastest = [...q.cars].sort((a, b) => (a.bestMs ?? 1e12) - (b.bestMs ?? 1e12))[0];
    expect(grid[0].driverId).toBe(fastest.driverId);
  });

  it('animates laps and stops the clock under a red flag', () => {
    const world = newWorld(777);
    prepareWeekend(world);
    const q = startQualifying(world);
    for (let i = 0; i < 50; i++) stepQualifying(world, 100);
    expect(q.cars.some((c) => c.bestMs != null)).toBe(true);
    expect(q.cars.some((c) => c.lapCount > 0)).toBe(true);
    const clockBefore = q.clock;
    expect(qualiAction(world, 'red').ok).toBe(true);
    stepQualifying(world, 2000);
    expect(q.clock).toBe(clockBefore);
    expect(q.flag).toBe('red');
    expect(qualiAction(world, 'resume').ok).toBe(true);
    stepQualifying(world, 1000);
    expect(q.clock).toBeLessThan(clockBefore);
  });

  it('lets the president send out, delete a lap and add grid penalties', () => {
    const world = newWorld(555);
    prepareWeekend(world);
    const q = startQualifying(world);
    for (let i = 0; i < 60; i++) stepQualifying(world, 100);
    const car = q.cars.find((c) => c.bestMs != null && !c.out);
    expect(car).toBeTruthy();
    if (!car) return;
    const before = q.cars.find((c) => c.driverId === car.driverId)!.position;

    expect(qualiAction(world, 'delete-lap', car.driverId).ok).toBe(true);
    expect(q.cars.find((c) => c.driverId === car.driverId)!.bestMs).toBeNull();

    expect(qualiAction(world, 'send-out', car.driverId).ok).toBe(true);
    expect(q.cars.find((c) => c.driverId === car.driverId)!.nextLapAt).toBeLessThanOrEqual(q.elapsed + 1);

    expect(qualiAction(world, 'grid3', car.driverId).ok).toBe(true);
    expect(q.pendingPenalties[car.driverId]).toBe(3);
    expect(qualiAction(world, 'sweep').ok).toBe(true);

    const grid = runInstantQualifying(world);
    expect(q.finished).toBe(true);
    const finalRank = q.cars.find((c) => c.driverId === car.driverId)!.position;
    const gridPos = grid.find((g) => g.driverId === car.driverId)!.position;
    expect(gridPos).toBeGreaterThanOrEqual(finalRank);
    expect(q.pendingPenalties).toEqual({});
    expect(before).toBeGreaterThan(0);
  });

  it('feeds the qualifying grid straight into the race', () => {
    const world = newWorld(2026);
    prepareWeekend(world);
    startQualifying(world);
    const grid = runInstantQualifying(world);
    const race = startRace(world, { grid, autoControl: true });
    expect(race.cars).toHaveLength(20);
    const pole = race.cars.find((c) => c.grid === 1)!;
    expect(pole.driverId).toBe(grid[0].driverId);
    const second = race.cars.find((c) => c.grid === 2)!;
    expect(second.driverId).toBe(grid[1].driverId);
  });

  it('bunches the field under the safety car', () => {
    const world = newWorld(808);
    prepareWeekend(world);
    const race = startRace(world, { autoControl: false });
    race.speed = 4;
    for (let i = 0; i < 120; i++) {
      if (world.steward.pending) autoResolveSteward(world);
      stepRace(world, 100);
    }
    const running = () => race.cars.filter((c) => c.status === 'running').sort((a, b) => b.distance - a.distance);
    const before = running();
    expect(before.length).toBeGreaterThan(2);
    const gapBefore = before[0].distance - before[1].distance;
    setRaceFlag(world, 'sc', 'SAFETY CAR: test deployment.');
    race.speed = 1;
    for (let i = 0; i < 25; i++) {
      if (world.steward.pending) autoResolveSteward(world);
      stepRace(world, 100);
    }
    const after = running();
    const gapAfter = after[0].distance - after[1].distance;
    expect(gapAfter).toBeLessThan(gapBefore);
    expect(race.flag).toBe('sc');
  });
});
