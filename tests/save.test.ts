import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createWorld } from '../src/engine/world';
import {
  AUTO_SLOT,
  deleteSave,
  exportWorld,
  hasSave,
  importWorld,
  loadGame,
  loadSaveIndex,
  saveGame,
} from '../src/engine/save';

/** Minimal browser-like storage for the node test environment. */
class MemoryStorage implements Storage {
  private data = new Map<string, string>();
  get length(): number {
    return this.data.size;
  }
  clear(): void {
    this.data.clear();
  }
  getItem(key: string): string | null {
    return this.data.get(key) ?? null;
  }
  key(index: number): string | null {
    return [...this.data.keys()][index] ?? null;
  }
  removeItem(key: string): void {
    this.data.delete(key);
  }
  setItem(key: string, value: string): void {
    this.data.set(key, String(value));
  }
}

function newWorld(seed = 1717) {
  return createWorld({ mode: 'career', preset: 'fictional', seed, races: 6, presidentName: 'Adam' });
}

beforeAll(() => {
  (globalThis as unknown as { localStorage: Storage }).localStorage = new MemoryStorage();
});

afterAll(() => {
  delete (globalThis as unknown as { localStorage?: Storage }).localStorage;
});

describe('save paths', () => {
  it('saves to and loads from a manual slot', () => {
    const world = newWorld();
    world.fiaFunds = 42.5;
    const saved = saveGame(world, 2, 'Manual test');
    expect(saved.ok).toBe(true);
    expect(hasSave(2)).toBe(true);

    const index = loadSaveIndex();
    const meta = index.find((s) => s.slot === 2);
    expect(meta).toBeTruthy();
    expect(meta!.label).toBe('Manual test');
    expect(meta!.president).toBe('Adam');

    const loaded = loadGame(2);
    expect(loaded).not.toBeNull();
    expect(loaded!.presidentName).toBe('Adam');
    expect(loaded!.fiaFunds).toBeCloseTo(42.5, 5);
    expect(loaded!.calendar).toHaveLength(world.calendar.length);
    expect(loaded!.drivers).toHaveLength(world.drivers.length);
    expect(loaded!.quali).toBeNull();
    expect(Array.isArray(loaded!.financeLog)).toBe(true);

    // The loaded copy is independent of the in-memory world.
    loaded!.fiaFunds = 1;
    expect(world.fiaFunds).toBeCloseTo(42.5, 5);
  });

  it('writes the autosave slot and replaces the same slot on the next save', () => {
    const world = newWorld(88);
    expect(saveGame(world, AUTO_SLOT, 'Autosave').ok).toBe(true);
    world.year += 1;
    expect(saveGame(world, AUTO_SLOT, 'Autosave').ok).toBe(true);
    expect(loadSaveIndex().filter((s) => s.slot === AUTO_SLOT)).toHaveLength(1);
    expect(loadGame(AUTO_SLOT)!.year).toBe(world.year);
  });

  it('imports an exported file and rejects malformed files', () => {
    const world = newWorld(303);
    world.fiaFunds = 77;
    const json = exportWorld(world);
    const imported = importWorld(json);
    expect(imported.fiaFunds).toBeCloseTo(77, 5);
    expect(imported.presidentName).toBe('Adam');
    expect(imported.calendar).toHaveLength(world.calendar.length);
    expect(imported.financeLog).toEqual([]);
    expect(imported.quali).toBeNull();

    expect(() => importWorld('not json at all')).toThrow();
    expect(() => importWorld('{}')).toThrow(/not an FIA/);
    expect(() => importWorld('[]')).toThrow(/not an FIA/);
  });

  it('deletes a manual slot', () => {
    const world = newWorld(404);
    saveGame(world, 3, 'To delete');
    expect(hasSave(3)).toBe(true);
    deleteSave(3);
    expect(hasSave(3)).toBe(false);
    expect(loadGame(3)).toBeNull();
    expect(loadSaveIndex().some((s) => s.slot === 3)).toBe(false);
  });
});
