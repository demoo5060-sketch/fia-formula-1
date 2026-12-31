import type { World } from './types';
import { WORLD_VERSION, reorderClassification } from './world';
import { emptyStewardState } from './stewards';
import { createFinanceState } from './finance';
import { createStewardDept } from './steward-dept';
import { normaliseCamera } from './camera';
import { cloneRegulations } from './data';
import { normaliseRoles } from './role-defs';

export interface SaveMeta {
  slot: number;
  label: string;
  president: string;
  year: number;
  round: number;
  mode: string;
  updated: number;
}

const INDEX_KEY = 'fiaf1.saves.v1';
const slotKey = (slot: number) => `fiaf1.slot.${slot}`;
export const AUTO_SLOT = 0;
export const MAX_SLOT = 3;

function storage(): Storage | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    return localStorage;
  } catch {
    return null;
  }
}

export function loadSaveIndex(): SaveMeta[] {
  const store = storage();
  if (!store) return [];
  try {
    const raw = store.getItem(INDEX_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as SaveMeta[];
    return parsed.filter((s) => typeof s.slot === 'number');
  } catch {
    return [];
  }
}

function writeIndex(index: SaveMeta[]): void {
  const store = storage();
  if (!store) return;
  try {
    store.setItem(INDEX_KEY, JSON.stringify(index));
  } catch {
    /* quota errors are surfaced by saveGame */
  }
}

export function saveGame(world: World, slot: number, label?: string): { ok: boolean; message: string } {
  const store = storage();
  if (!store) return { ok: false, message: 'This browser does not allow local saving.' };
  world.updated = Date.now();
  const meta: SaveMeta = {
    slot,
    label: label ?? (slot === AUTO_SLOT ? 'Autosave' : `Career ${slot}`),
    president: world.presidentName,
    year: world.year,
    round: Math.min(world.raceIndex + 1, world.calendar.length),
    mode: world.mode,
    updated: world.updated,
  };
  try {
    store.setItem(slotKey(slot), JSON.stringify(world));
    const index = loadSaveIndex().filter((s) => s.slot !== slot);
    index.push(meta);
    index.sort((a, b) => a.slot - b.slot);
    writeIndex(index);
    return { ok: true, message: `Saved. ${meta.year} · Round ${meta.round}.` };
  } catch (err) {
    return { ok: false, message: `Could not save: ${(err as Error).message}` };
  }
}

export interface LoadResult {
  world: World | null;
  /** Plain reason when the slot is empty or damaged. */
  error: string | null;
}

/**
 * Load a slot and say why it failed. A damaged or unreadable save never throws
 * and never returns a half-built world; the slot stays as it is so the player
 * can export it or start again.
 */
export function loadGameResult(slot: number): LoadResult {
  const store = storage();
  if (!store) return { world: null, error: 'This browser does not allow local saving.' };
  let raw: string | null = null;
  try {
    raw = store.getItem(slotKey(slot));
  } catch {
    return { world: null, error: 'The save could not be read from this browser.' };
  }
  if (!raw) return { world: null, error: 'This slot is empty.' };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { world: null, error: 'This save is damaged: the data is not valid JSON. The slot was not changed.' };
  }
  const problem = saveShapeProblem(parsed);
  if (problem) return { world: null, error: `This save is damaged: ${problem} The slot was not changed.` };
  try {
    return { world: migrateWorld(parsed as World), error: null };
  } catch (err) {
    return { world: null, error: `This save could not be loaded: ${(err as Error).message}` };
  }
}

export function loadGame(slot: number): World | null {
  return loadGameResult(slot).world;
}

/** Check the fields a world must have before any code touches it. */
function saveShapeProblem(parsed: unknown): string | null {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return 'the file has no world data.';
  const w = parsed as { [key: string]: unknown };
  if (!Array.isArray(w.teams) || !w.teams.length) return 'the team list is missing or empty.';
  if (!Array.isArray(w.drivers) || !w.drivers.length) return 'the driver list is missing or empty.';
  if (!Array.isArray(w.calendar) || !w.calendar.length) return 'the race calendar is missing or empty.';
  if (w.results != null && !Array.isArray(w.results)) return 'the results list is not a list.';
  if (w.regulations != null && !Array.isArray(w.regulations)) return 'the regulations list is not a list.';
  if (typeof w.raceIndex !== 'number' || !Number.isFinite(w.raceIndex) || w.raceIndex < 0) return 'the race index is not valid.';
  if (w.raceIndex > w.calendar.length) return 'the race index is past the end of the calendar.';
  if (typeof w.year !== 'number' || !Number.isFinite(w.year)) return 'the season year is not valid.';
  if (w.roles != null && (typeof w.roles !== 'object' || Array.isArray(w.roles))) return 'the roles record is not valid.';
  const teamOk = w.teams.every((t) => t && typeof t === 'object' && typeof (t as { id?: unknown }).id === 'string' && typeof (t as { name?: unknown }).name === 'string');
  if (!teamOk) return 'a team record is not valid.';
  const driverOk = w.drivers.every((d) => d && typeof d === 'object' && typeof (d as { id?: unknown }).id === 'string' && typeof (d as { teamId?: unknown }).teamId === 'string');
  if (!driverOk) return 'a driver record is not valid.';
  const roundOk = w.calendar.every((r) => r && typeof r === 'object' && typeof (r as { round?: unknown }).round === 'number' && !!(r as { circuit?: unknown }).circuit);
  if (!roundOk) return 'a calendar round is not valid.';
  return null;
}

export function deleteSave(slot: number): void {
  const store = storage();
  if (!store) return;
  store.removeItem(slotKey(slot));
  writeIndex(loadSaveIndex().filter((s) => s.slot !== slot));
}

export function hasSave(slot: number): boolean {
  const store = storage();
  return !!store && !!store.getItem(slotKey(slot));
}

export function exportWorld(world: World): string {
  return JSON.stringify(world, null, 1);
}

/**
 * Import a world from exported text. The text is checked first; a clear error
 * says what is wrong. A file that passes is repaired and migrated like a save.
 */
export function importWorld(text: string): World {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error('This file is not an FIA: Formula 1 save: the text is not valid JSON.');
  }
  const problem = saveShapeProblem(parsed);
  if (problem) {
    throw new Error(`This file is not an FIA: Formula 1 save: ${problem}`);
  }
  try {
    return migrateWorld(parsed as World);
  } catch (err) {
    throw new Error(`This file could not be imported: ${(err as Error).message}`);
  }
}

/** Fill in fields added after an older save was created. */
export function migrateWorld(world: World): World {
  world.version = WORLD_VERSION;
  world.timePenalties = world.timePenalties ?? {};
  world.gridPenalties = world.gridPenalties ?? {};
  world.raceIndex = Math.max(0, Math.min(world.raceIndex ?? 0, world.calendar.length));
  world.news = world.news ?? [];
  world.cases = world.cases ?? [];
  world.decisions = world.decisions ?? [];
  world.archive = world.archive ?? [];
  world.regulationHistory = world.regulationHistory ?? [];
  world.results = world.results ?? [];
  world.fiaFunds = world.fiaFunds ?? 60;
  world.reputation = world.reputation ?? 62;
  world.publicOpinion = world.publicOpinion ?? 55;
  world.scenarioId = world.scenarioId ?? null;
  world.seasonComplete = world.seasonComplete ?? false;
  world.quali = world.quali ?? null;
  world.financeLog = world.financeLog ?? [];
  world.pointDeductions = world.pointDeductions ?? {};
  // Saves made before the finance system get a full set of accounts.
  if (!world.finance) world.finance = createFinanceState(world);
  world.finance.budget = world.finance.budget ?? { staff: 20, travel: 8, development: 16 };
  // Old saves started with limits that the real driver market broke at once.
  if (!world.finance.limits || (world.finance.limits.maxSeasons === 3 && world.finance.limits.maxValue === 12)) {
    world.finance.limits = { maxSeasons: 4, maxValue: 18 };
  }
  world.finance.agreements = world.finance.agreements ?? [];
  world.finance.contracts = world.finance.contracts ?? [];
  world.finance.capCases = world.finance.capCases ?? [];
  world.finance.auditsLeft = world.finance.auditsLeft ?? 2;
  world.finance.paidRound = world.finance.paidRound ?? null;
  world.finance.auditsLeft = Math.min(world.finance.auditsLeft, 1 + Math.floor(world.finance.budget.development / 8));
  for (const contract of world.finance.contracts) contract.status = contract.status ?? 'active';
  // Released and expired contracts do not stay in the save.
  world.finance.contracts = world.finance.contracts.filter((c) => c.status === 'active');
  world.pendingDsq = world.pendingDsq ?? [];
  // Roles, permissions, department messages and approvals.
  world.roles = normaliseRoles(world.roles);
  world.camera = normaliseCamera(world.camera);
  if (!world.stewardDept || !Array.isArray(world.stewardDept.agents) || !world.stewardDept.agents.length) {
    world.stewardDept = createStewardDept();
  } else {
    world.stewardDept.incidents = world.stewardDept.incidents ?? [];
    world.stewardDept.documents = world.stewardDept.documents ?? [];
    world.stewardDept.stats = world.stewardDept.stats ?? { incidents: 0, investigated: 0, hearings: 0, published: 0, noAction: 0, byPenalty: {} };
    world.stewardDept.stats.byPenalty = world.stewardDept.stats.byPenalty ?? {};
    world.stewardDept.career = world.stewardDept.career ?? { role: 'FIA President', rank: 'FIA President', reputation: world.reputation ?? 62, reviews: [], decided: 0 };
    world.stewardDept.career.reviews = world.stewardDept.career.reviews ?? [];
  }
  for (const archive of world.archive) archive.deductions = archive.deductions ?? {};
  // The sprint format is gone. Old saves lose its rule, flags and points.
  world.regulations = (world.regulations ?? []).filter((r) => r.id !== 'sprintRaces');
  // A rule added after this save was made gets its default value.
  for (const def of cloneRegulations()) {
    if (!world.regulations.some((r) => r.id === def.id)) world.regulations.push(def);
  }
  for (const reg of world.regulations) {
    reg.value = Math.max(reg.min, Math.min(reg.max, Number.isFinite(reg.value) ? reg.value : def0(reg.id)));
  }
  const qualiFormat = world.regulations.find((r) => r.id === 'qualifyingFormat');
  if (qualiFormat) {
    qualiFormat.max = 1;
    if (qualiFormat.value > 1) qualiFormat.value = 1;
  }
  for (const round of world.calendar) delete (round as { sprint?: boolean }).sprint;
  for (const result of world.results) delete (result as { sprintWinnerId?: string | null }).sprintWinnerId;
  world.steward = { ...emptyStewardState(), ...(world.steward ?? {}) };
  world.steward.decisions = Array.isArray(world.steward.decisions) ? world.steward.decisions : [];
  world.steward.reviewedIds = Array.isArray(world.steward.reviewedIds) ? world.steward.reviewedIds : [];
  world.steward.pending = world.steward.pending ?? null;
  // A pending review from an old save has no real race incident behind it. Drop it so
  // the referee never pauses the race on an incident that did not happen.
  if (world.steward.pending && !world.steward.pending.raceIncidentId) world.steward.pending = null;
  if (world.lastRace) {
    delete (world.lastRace as { sprint?: boolean }).sprint;
    delete (world.lastRace as { sprintOrder?: string[] }).sprintOrder;
    world.lastRace.penaltiesIssued = world.lastRace.penaltiesIssued ?? [];
    world.lastRace.incidents = world.lastRace.incidents ?? [];
    world.lastRace.log = world.lastRace.log ?? [];
    world.lastRace.autoControl = world.lastRace.autoControl ?? true;
    world.lastRace.speed = world.lastRace.speed ?? 1;
    world.lastRace.finalized = world.lastRace.finalized ?? false;
    world.lastRace.pitStops = world.lastRace.pitStops ?? [];
    // Flag fields added with sector flags and the pit-lane control.
    world.lastRace.safetyCarUntilLap = world.lastRace.safetyCarUntilLap ?? 0;
    world.lastRace.flagSector = null;
    world.lastRace.flagFrac = world.lastRace.flagFrac ?? null;
    world.lastRace.flagCause = world.lastRace.flagCause ?? null;
    world.lastRace.flagSource = world.lastRace.flagSource ?? null;
    world.lastRace.flagSinceLap = world.lastRace.flagSinceLap ?? null;
    world.lastRace.flagEvaluated = [];
    world.lastRace.flagIgnorers = [];
    world.lastRace.pitClosed = world.lastRace.pitClosed ?? false;
    if (world.lastRace.status !== 'running' && world.lastRace.status !== 'suspended') {
      world.lastRace.flagSector = null;
      world.lastRace.pitClosed = false;
    }
    const weather = world.lastRace.weather;
    if (weather) {
      const wet = weather.wetness ?? 0;
      weather.airTemp = weather.airTemp ?? Math.round(17 + (1 - wet) * 9);
      weather.trackTemp = weather.trackTemp ?? Math.round(24 + (1 - wet) * 15);
      weather.humidity = weather.humidity ?? Math.round(42 + wet * 48);
      weather.windKph = weather.windKph ?? Math.round(7 + wet * 16);
      weather.windDir = weather.windDir ?? 'N';
    }
    for (const car of world.lastRace.cars ?? []) {
      car.penaltyNotes = car.penaltyNotes ?? [];
      car.tyreAge = car.tyreAge ?? 0;
      car.lastPitLap = car.lastPitLap ?? null;
      Object.assign(car, { lat: 0, yaw: 0, offTrack: false, wheelsOutside: 0, trackLimitStrikes: 0, offSinceT: null, offAheadId: null, offLat: 0, contactCooldown: 0, ...pickTrackFields(car as unknown as { [key: string]: unknown }) });
      car.ignoringFlag = false;
    }
    world.lastRace.replay = Array.isArray(world.lastRace.replay) ? world.lastRace.replay.filter((f) => f && typeof f.t === 'number' && Array.isArray(f.c)) : [];
    for (const inc of world.lastRace.incidents ?? []) {
      inc.frac = typeof inc.frac === 'number' ? inc.frac : 0;
      inc.lat = typeof inc.lat === 'number' ? inc.lat : 0;
    }
  }
  // Older saves kept DSQ cars in their finishing slot. Move them to the bottom
  // and save the matching race car as DSQ.
  // Score every result again with the world's points scale (the fastest-lap bonus depends on it).
  for (const result of world.results) reorderClassification(result, world);
  if (world.lastRace) {
    const lastResult = world.results.find((r) => r.year === world.lastRace!.year && r.round === world.lastRace!.round);
    if (lastResult) {
      for (const car of world.lastRace.cars ?? []) {
        const entry = lastResult.classification.find((e) => e.driverId === car.driverId);
        if (entry?.dsq) {
          car.status = 'dsq';
          car.finishTime = null;
        }
      }
    }
  }
  if (world.quali) {
    world.quali.pendingPenalties = world.quali.pendingPenalties ?? {};
    world.quali.grid = world.quali.grid ?? null;
    world.quali.sweeps = world.quali.sweeps ?? 0;
  }
  for (const d of world.drivers) {
    d.penaltyPoints = d.penaltyPoints ?? 0;
    d.rivalId = d.rivalId ?? null;
    d.retired = d.retired ?? false;
    if (typeof d.number !== 'number' || !Number.isFinite(d.number)) d.number = fallbackNumber(world, d.id);
  }
  return world;
}

/** Default value for a rule that an old save does not have. */
function def0(id: string): number {
  return id === 'pointsSystem' ? 0 : 0;
}

/** Keep only the new track fields that exist, so older cars get safe defaults. */
function pickTrackFields(car: { [key: string]: unknown }): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of ['lat', 'yaw', 'offTrack', 'wheelsOutside', 'trackLimitStrikes', 'offSinceT', 'offAheadId', 'offLat', 'contactCooldown']) {
    if (k in car && car[k] !== undefined) out[k] = car[k];
  }
  return out;
}

/** A stable race number for an old save that has none. */
function fallbackNumber(world: World, driverId: string): number {
  const used = new Set(world.drivers.filter((d) => typeof d.number === 'number' && d.number !== 0).map((d) => d.number));
  const fromId = Number(driverId.replace(/[^0-9]/g, '')) || 0;
  let n = fromId >= 2 && fromId <= 99 && !used.has(fromId) ? fromId : 0;
  if (!n) {
    for (let i = 2; i <= 99; i++) {
      if (!used.has(i)) {
        n = i;
        break;
      }
    }
  }
  return n || 99;
}
