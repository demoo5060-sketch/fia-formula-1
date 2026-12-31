import type {
  CareerRole,
  CaseType,
  Department,
  DeptId,
  DeptIncident,
  DeptPenalty,
  Mode,
  Staff,
  World,
  WorldPreset, FiaRoleId, RolePermission } from '../engine/types';
import {
  advanceSeason,
  auditContracts,
  auditCostCap,
  candidatesFor,
  CASE_OUTCOMES,
  computeStandings,
  computeTeamStandings,
  countOpenCases,
  createWorld,
  decideCase,
  describeRegValue,
  dismissStaff,
  getDriver,
  getTeam,
  hireStaff,
  openCase,
  prepareWeekend,
  promoteStaff,
  releaseContract,
  renewContract,
  seasonResults,
  setDeptBudget,
  setFinanceBudget,
  setRegulation,
  worldHealth,
} from '../engine/world';
import type { CaseOutcome } from '../engine/world';
import { simulateActiveRaceHeadless, startRace } from '../engine/race';
import { activeQuali, runInstantQualifying, startQualifying } from '../engine/qualifying';
import { createCustomWorld, createScenario, SCENARIOS } from '../engine/scenarios';
import {
  AUTO_SLOT,
  deleteSave,
  exportWorld,
  hasSave,
  importWorld,
  loadGame,
  loadSaveIndex,
  MAX_SLOT,
  saveGame,
} from '../engine/save';
import { CATEGORY_COLORS, departmentPerformance } from '../engine/data';
import {
  BUDGET_LIMITS,
  activeContracts,
  auditAllowance,
  balance,
  budgetCapLevel,
  budgetWarnings,
  contractBreaches,
  costLines,
  fineForOverage,
  incomeLines,
  pointsForOverage,
  prizePot,
  seasonCost,
  seasonIncome,
} from '../engine/finance';
import { formatLapTime } from '../engine/rng';
import { inaccurateCalls, PENALTY_LABELS, repeatOffenders, RULEBOOK, RULEBOOK_MODEL_NOTE } from '../engine/stewards';
import { decideIncident, pendingForPlayer, setCareerRole } from '../engine/stewarding';
import { doRoleAction, markMessagesRead, roleDashboard, runRoleAgents, setActiveRole, setRoleMode, unreadCount, type RoleFlagChoice, type RoleTaskItem } from '../engine/roles';
import { MESSAGE_KIND_LABEL, ROLE_DEFS, roleTitle as roleTitleOf } from '../engine/role-defs';
import { agentReview, CAREER_ROLES, OFFENCE_LABEL, PENALTY_TEXT, roleDecides } from '../engine/steward-dept';
import { RaceView, esc } from './raceview';
import { QualifyingView } from './qualifyingview';
import { audio } from './audio';

type Screen =
  | 'menu'
  | 'newgame'
  | 'scenarios'
  | 'hq'
  | 'dept'
  | 'regs'
  | 'cases'
  | 'champ'
  | 'history'
  | 'saves'
  | 'stewards'
  | 'roles'
  | 'rulebook'
  | 'help'
  | 'race'
  | 'qualifying'
  | 'results'
  | 'season';

const CASE_TYPE_LABELS: Record<string, string> = {
  collision: 'Collision',
  'dangerous-driving': 'Dangerous driving',
  'track-limits': 'Track limits',
  technical: 'Technical irregularity',
  'illegal-component': 'Illegal component',
  procedural: 'Procedural violation',
  misconduct: 'Sporting misconduct',
  protest: 'Team protest',
  appeal: 'Appeal',
};

type StewardTab = 'calls' | 'incidents' | 'evidence' | 'hearings' | 'decisions' | 'agents' | 'career';

const MODE_LABEL: Record<Mode, string> = {
  career: 'Career',
  sandbox: 'Sandbox',
  scenario: 'Scenario',
  custom: 'Custom Championship',
};

export class App {
  private root: HTMLElement;
  private world: World | null = null;
  private screen: Screen = 'menu';
  private stewardTab: StewardTab = 'calls';
  private deptIncident: string | null = null;
  private raceView: RaceView | null = null;
  private qualiView: QualifyingView | null = null;
  private deptId: DeptId = 'presidency';
  private caseId: string | null = null;
  private candidates: Staff[] = [];
  private candDept: DeptId | null = null;
  private setup = {
    mode: 'career' as Mode,
    preset: 'fictional' as WorldPreset,
    difficulty: 1,
    races: 12,
    teams: 10,
    name: 'Adam',
    championship: '',
  };
  private toastTimer: number | null = null;

  constructor(root: HTMLElement) {
    this.root = root;
  }

  boot(): void {
    this.root.addEventListener('click', this.handleClick);
    this.root.addEventListener('input', this.handleInput);
    this.root.addEventListener('change', this.handleChange);
    window.setInterval(() => {
      if (this.world) this.autosave();
    }, 60000);
    this.render();
  }

  /* ---------------------------------------------------------------- */
  /* Event handling                                                   */
  /* ---------------------------------------------------------------- */

  private handleClick = (e: MouseEvent): void => {
    const el = (e.target as HTMLElement).closest<HTMLElement>('[data-action]');
    if (!el) return;
    const action = el.dataset.action ?? '';
    const id = el.dataset.id ?? '';
    audio.unlock();
    audio.click();
    switch (action) {
      case 'nav':
        this.navigate(id as Screen);
        break;
      case 'new-game':
        this.setup.mode = (id as Mode) || 'career';
        this.screen = 'newgame';
        this.render();
        break;
      case 'scenarios':
        this.screen = 'scenarios';
        this.render();
        break;
      case 'setup-preset':
        this.readSetup();
        this.setup.preset = id === 'real-inspired' ? 'real-inspired' : 'fictional';
        this.render();
        break;
      case 'setup-difficulty':
        this.readSetup();
        this.setup.difficulty = Number(id);
        this.render();
        break;
      case 'setup-races':
        this.setup.races = Number(id);
        this.render();
        break;
      case 'start-world':
        this.createNewWorld();
        break;
      case 'start-scenario':
        this.startScenario(id);
        break;
      case 'continue':
        this.continueGame();
        break;
      case 'dept':
        this.deptId = id as DeptId;
        this.candidates = [];
        this.candDept = null;
        this.screen = 'dept';
        this.render();
        break;
      case 'find-candidates': {
        if (!this.world) break;
        this.candidates = candidatesFor(this.world, this.deptId);
        this.candDept = this.deptId;
        this.render();
        break;
      }
      case 'hire': {
        if (!this.world) break;
        const candidate = this.candidates.find((c) => c.id === id);
        if (!candidate) break;
        const res = hireStaff(this.world, this.deptId, candidate);
        this.toast(res.message, res.ok ? 'good' : 'bad');
        this.candidates = [];
        this.autosave();
        this.render();
        break;
      }
      case 'dismiss': {
        if (!this.world) break;
        const res = dismissStaff(this.world, this.deptId, id);
        this.toast(res.message, res.ok ? 'good' : 'bad');
        this.autosave();
        this.render();
        break;
      }
      case 'promote': {
        if (!this.world) break;
        const res = promoteStaff(this.world, this.deptId, id);
        this.toast(res.message, res.ok ? 'good' : 'bad');
        this.autosave();
        this.render();
        break;
      }
      case 'budget': {
        if (!this.world) break;
        const input = this.root.querySelector('#budget-input') as HTMLInputElement | null;
        if (!input) break;
        const res = setDeptBudget(this.world, this.deptId, Number(input.value));
        this.toast(res.message, res.ok ? 'good' : 'bad');
        this.autosave();
        this.render();
        break;
      }
      case 'reg-apply': {
        if (!this.world) break;
        const input = this.root.querySelector(`#reg-${id}`) as HTMLInputElement | null;
        if (!input) break;
        const res = setRegulation(this.world, id, Number(input.value));
        this.toast(res.message, res.ok ? 'good' : 'bad');
        if (res.ok) this.autosave();
        this.render();
        break;
      }
      case 'next-race':
        this.openRace(false);
        break;
      case 'quick-race':
        this.quickRace();
        break;
      case 'audio-toggle': {
        const on = audio.toggle();
        this.toast(`Interface audio ${on ? 'on' : 'off'}.`);
        this.render();
        break;
      }
      case 'case':
        this.caseId = id;
        this.render();
        break;
      case 'steward-tab':
        this.stewardTab = id as StewardTab;
        this.render();
        break;
      case 'steward-incident':
        this.deptIncident = id;
        this.stewardTab = 'incidents';
        this.render();
        break;
      case 'dept-decide': {
        if (!this.world) break;
        const penalty = el.dataset.penalty as DeptPenalty | undefined;
        if (!penalty) break;
        const res = decideIncident(this.world, id, penalty);
        this.toast(res.message, res.ok ? 'good' : 'bad');
        if (res.ok) this.autosave();
        this.render();
        break;
      }
      case 'role-mode': {
        if (!this.world) break;
        const res = setRoleMode(this.world, id === 'individual' ? 'individual' : 'management');
        this.toast(res.message, res.ok ? 'good' : 'info');
        this.autosave();
        this.render();
        break;
      }
      case 'role-switch': {
        if (!this.world) break;
        const res = setActiveRole(this.world, id as FiaRoleId);
        markMessagesRead(this.world, id as FiaRoleId);
        this.toast(res.message, res.ok ? 'good' : 'bad');
        this.autosave();
        this.render();
        break;
      }
      case 'role-run-agents': {
        if (!this.world) break;
        const r = runRoleAgents(this.world);
        this.toast(r.ran ? `Role agents finished round work: ${r.acted} action(s) from the recorded data.` : 'The role agents already ran for this round.', r.ran && r.refused ? 'bad' : 'good');
        this.autosave();
        this.render();
        break;
      }
      case 'role-task': {
        if (!this.world) break;
        const action = id as RolePermission;
        const res = doRoleAction(this.world, { action, incidentId: el.dataset.inc || undefined, raceIncidentId: el.dataset.raceInc || undefined });
        this.toast(res.message, res.ok ? 'good' : 'bad');
        this.autosave();
        this.render();
        break;
      }
      case 'role-decide': {
        if (!this.world) break;
        const penalty = (el.dataset.penalty ?? 'nfa') as DeptPenalty;
        const res = doRoleAction(this.world, { action: 'steward.decide', incidentId: id, penalty });
        this.toast(res.message, res.ok ? 'good' : 'bad');
        this.autosave();
        this.render();
        break;
      }
      case 'role-approve':
      case 'role-reject': {
        if (!this.world) break;
        const res = doRoleAction(this.world, { action: action === 'role-approve' ? 'president.approve' : 'president.reject', approvalId: id });
        this.toast(res.message, res.ok ? 'good' : 'bad');
        this.autosave();
        this.render();
        break;
      }
      case 'role-flag': {
        if (!this.world) break;
        const sel = this.root.querySelector<HTMLSelectElement>('#role-sector');
        const sector = sel && sel.value ? (Number(sel.value) as 1 | 2 | 3) : null;
        const res = doRoleAction(this.world, { action: 'race.flag', flag: id as RoleFlagChoice, sector });
        this.toast(res.message, res.ok ? 'good' : 'bad');
        this.autosave();
        this.render();
        break;
      }
      case 'role-pit': {
        if (!this.world) break;
        const res = doRoleAction(this.world, { action: 'race.pit-lane', pitClosed: id === 'closed' });
        this.toast(res.message, res.ok ? 'good' : 'bad');
        this.autosave();
        this.render();
        break;
      }
      case 'role-pen': {
        if (!this.world) break;
        const sel = this.root.querySelector<HTMLSelectElement>('#role-driver');
        const res = doRoleAction(this.world, { action: 'race.penalty', driverId: sel?.value, quickPenalty: id as '5s' | '10s' | 'drive-through' | 'stop-go' | 'dsq' | 'warning' });
        this.toast(res.message, res.ok ? 'good' : 'bad');
        this.autosave();
        this.render();
        break;
      }
      case 'career-role': {
        if (!this.world) break;
        const res = setCareerRole(this.world, id as CareerRole);
        this.toast(res.message, res.ok ? 'good' : 'bad');
        this.autosave();
        this.render();
        break;
      }
      case 'decide': {
        if (!this.world) break;
        const caseId = el.dataset.case ?? '';
        const res = decideCase(this.world, caseId, id as CaseOutcome);
        this.toast(res.message, res.ok ? 'good' : 'bad');
        if (res.ok) this.autosave();
        this.render();
        break;
      }
      case 'open-case': {
        if (!this.world) break;
        const type = (this.root.querySelector('#case-type') as HTMLSelectElement | null)?.value as CaseType | undefined;
        const driverId = (this.root.querySelector('#case-driver') as HTMLSelectElement | null)?.value;
        if (!type || !driverId) break;
        const c = openCase(this.world, {
          type,
          driverIds: [driverId],
          description: 'Case opened manually by the FIA President. The stewards must collect the evidence and issue a decision.',
          createdBy: 'player',
        });
        this.caseId = c.id;
        this.toast('Investigation opened.', 'good');
        this.autosave();
        this.render();
        break;
      }
      case 'finance-budget': {
        if (!this.world) break;
        const lines = ['staff', 'travel', 'development'] as const;
        let failure = '';
        for (const line of lines) {
          const input = this.root.querySelector(`#fin-${line}`) as HTMLInputElement | null;
          if (!input) continue;
          const res = setFinanceBudget(this.world, line, Number(input.value));
          if (!res.ok) failure = res.message;
        }
        this.toast(failure || 'Season budget plan applied.', failure ? 'bad' : 'good');
        this.autosave();
        this.render();
        break;
      }
      case 'cap-audit': {
        if (!this.world) break;
        const res = auditCostCap(this.world);
        this.toast(res.message, res.ok ? 'good' : 'bad');
        this.autosave();
        this.render();
        break;
      }
      case 'contract-audit': {
        if (!this.world) break;
        const res = auditContracts(this.world);
        this.toast(res.message, res.breaches ? 'bad' : 'good');
        this.autosave();
        this.render();
        break;
      }
      case 'renew-contract': {
        if (!this.world) break;
        const res = renewContract(this.world, id);
        this.toast(res.message, res.ok ? 'good' : 'bad');
        if (res.ok) this.autosave();
        this.render();
        break;
      }
      case 'release-contract': {
        if (!this.world) break;
        const res = releaseContract(this.world, id);
        this.toast(res.message, res.ok ? 'good' : 'bad');
        if (res.ok) this.autosave();
        this.render();
        break;
      }
      case 'advance-season': {
        if (!this.world) break;
        const res = advanceSeason(this.world);
        this.toast(res.message, res.ok ? 'good' : 'bad');
        if (res.ok) {
          this.screen = 'hq';
          this.autosave();
          this.render();
        }
        break;
      }
      case 'save-slot': {
        if (!this.world) break;
        const slot = Number(id);
        const res = saveGame(this.world, slot, slot === AUTO_SLOT ? 'Autosave' : `Career ${slot}`);
        this.toast(res.message, res.ok ? 'good' : 'bad');
        this.render();
        break;
      }
      case 'load-slot': {
        const w = loadGame(Number(id));
        if (!w) {
          this.toast('That slot is empty.', 'bad');
          break;
        }
        this.setWorld(w);
        this.screen = 'hq';
        this.render();
        this.toast('Save loaded.', 'good');
        break;
      }
      case 'delete-slot':
        deleteSave(Number(id));
        this.toast('Save deleted.');
        this.render();
        break;
      case 'export':
        this.exportSave();
        break;
      case 'import':
        this.toast('Choose a save file to import.');
        break;
      case 'main-menu':
        this.screen = 'menu';
        this.render();
        break;
      case 'help':
        this.screen = 'help';
        this.render();
        break;
      case 'season-review':
        this.screen = 'season';
        this.render();
        break;
      case 'results-back':
        this.screen = 'hq';
        this.render();
        break;
      case 'results-next':
        this.openRace(false);
        break;
      default:
        break;
    }
  };

  private handleInput = (e: Event): void => {
    const target = e.target as HTMLInputElement;
    if (target.dataset.reg) {
      const label = this.root.querySelector(`#regval-${target.dataset.reg}`);
      if (label && this.world) {
        const reg = this.world.regulations.find((r) => r.id === target.dataset.reg);
        if (reg) label.textContent = describeRegValue(reg, Number(target.value));
      }
    }
    if (target.id === 'budget-input') {
      const label = this.root.querySelector('#budget-value');
      if (label) label.textContent = `$${Number(target.value).toFixed(1)}M`;
    }
    if (target.id.startsWith('fin-')) {
      const label = this.root.querySelector(`#${target.id}-value`);
      if (label) label.textContent = `$${Number(target.value).toFixed(1)}M`;
    }
    if (target.id === 'new-races') {
      const label = this.root.querySelector('#new-races-value');
      if (label) label.textContent = target.value;
    }
    if (target.id === 'new-teams') {
      const label = this.root.querySelector('#new-teams-value');
      if (label) label.textContent = target.value;
    }
  };

  private handleChange = (e: Event): void => {
    const target = e.target as HTMLInputElement;
    if (target.id === 'import-file' && target.files && target.files[0]) {
      const file = target.files[0];
      const reader = new FileReader();
      reader.onload = () => {
        try {
          const world = importWorld(String(reader.result));
          this.setWorld(world);
          this.screen = 'hq';
          this.render();
          this.toast('World imported.', 'good');
        } catch (err) {
          this.toast(`Import failed: ${(err as Error).message}`, 'bad');
        }
      };
      reader.readAsText(file);
    }
  };

  /* ---------------------------------------------------------------- */
  /* World setup                                                      */
  /* ---------------------------------------------------------------- */

  private setWorld(world: World): void {
    this.world = world;
    this.caseId = null;
    this.deptId = 'presidency';
    this.candidates = [];
    this.autosave();
  }

  private readSetup(): void {
    const name = (this.root.querySelector('#new-name') as HTMLInputElement | null)?.value;
    if (name != null) this.setup.name = name;
    const champ = (this.root.querySelector('#new-champ') as HTMLInputElement | null)?.value;
    if (champ != null) this.setup.championship = champ;
    const races = this.root.querySelector('#new-races') as HTMLInputElement | null;
    if (races) this.setup.races = Number(races.value);
    const teams = this.root.querySelector('#new-teams') as HTMLInputElement | null;
    if (teams) this.setup.teams = Number(teams.value);
  }

  private createNewWorld(): void {
    this.readSetup();
    const mode = this.setup.mode;
    const world =
      mode === 'custom'
        ? createCustomWorld({
            presidentName: this.setup.name || 'Adam',
            teamCount: this.setup.teams,
            races: this.setup.races,
            difficulty: this.setup.difficulty,
            preset: this.setup.preset,
            championshipName: this.setup.championship || 'Custom Formula 1 Championship',
          })
        : createWorld({
            mode,
            preset: this.setup.preset,
            races: this.setup.races,
            teamCount: this.setup.teams,
            difficulty: this.setup.difficulty,
            presidentName: this.setup.name || 'Adam',
            championshipName: this.setup.championship || undefined,
          });
    this.setWorld(world);
    this.screen = 'hq';
    this.render();
    this.toast(`${MODE_LABEL[mode]} started. Welcome, President ${world.presidentName}.`, 'good');
  }

  private startScenario(id: string): void {
    const scenario = SCENARIOS.find((s) => s.id === id);
    const world = createScenario(id, 'Adam');
    this.setWorld(world);
    this.screen = 'hq';
    this.render();
    this.toast(`Scenario ready: ${scenario?.title ?? id}`, 'good');
  }

  private continueGame(): void {
    const world = loadGame(AUTO_SLOT);
    if (!world) {
      this.toast('No autosave found. Start a new career.', 'bad');
      return;
    }
    this.setWorld(world);
    this.screen = 'hq';
    this.render();
    this.toast('Welcome back.', 'good');
  }

  private autosave(): void {
    if (!this.world) return;
    const res = saveGame(this.world, AUTO_SLOT, 'Autosave');
    if (!res.ok) this.toast(res.message, 'bad');
  }

  private exportSave(): void {
    if (!this.world) return;
    const blob = new Blob([exportWorld(this.world)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `fia-f1-${this.world.year}-${this.world.presidentName.replace(/\s+/g, '-').toLowerCase()}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    this.toast('Save exported.');
  }

  /* ---------------------------------------------------------------- */
  /* Race flow                                                        */
  /* ---------------------------------------------------------------- */

  private openRace(quick: boolean): void {
    if (!this.world) return;
    const w = this.world;
    if (w.seasonComplete) {
      this.screen = 'season';
      this.render();
      return;
    }
    const active = w.lastRace && !w.lastRace.finalized && w.lastRace.year === w.year && w.lastRace.round === w.calendar[w.raceIndex]?.round;
    if (quick) {
      this.quickRace();
      return;
    }
    if (active) {
      this.screen = 'race';
      this.render();
      this.autosave();
      return;
    }
    if (activeQuali(w)) {
      this.screen = 'qualifying';
      this.render();
      this.autosave();
      return;
    }
    prepareWeekend(w);
    startQualifying(w);
    this.screen = 'qualifying';
    this.render();
    this.autosave();
  }

  private quickRace(): void {
    if (!this.world) return;
    const w = this.world;
    if (w.seasonComplete) {
      this.screen = 'season';
      this.render();
      return;
    }
    const active = w.lastRace && !w.lastRace.finalized && w.lastRace.round === w.calendar[w.raceIndex]?.round;
    if (active) {
      simulateActiveRaceHeadless(w);
    } else {
      const existing = activeQuali(w);
      let grid = existing?.grid ?? null;
      if (!existing) prepareWeekend(w);
      if (!grid || !grid.length) grid = runInstantQualifying(w);
      w.quali = null;
      startRace(w, { grid: grid && grid.length ? grid : undefined, autoControl: true });
      simulateActiveRaceHeadless(w);
    }
    this.screen = 'results';
    this.autosave();
    this.render();
    this.toast('Race simulated by Race Control.', 'good');
  }

  private startFromQualifying(grid: { driverId: string; lapMs: number; position: number }[] | null): void {
    if (!this.world) return;
    if (!grid || !grid.length) {
      this.toast('The grid is not ready yet.', 'bad');
      return;
    }
    const w = this.world;
    startRace(w, { grid, autoControl: true });
    w.quali = null;
    this.screen = 'race';
    this.autosave();
    this.render();
    this.toast('Lights out. Manage the Grand Prix.', 'good');
  }

  private showResults(): void {
    this.raceView = null;
    this.screen = 'results';
    this.autosave();
    this.render();
  }

  /* ---------------------------------------------------------------- */
  /* Render root                                                      */
  /* ---------------------------------------------------------------- */

  private navigate(screen: Screen): void {
    if (!this.world && screen !== 'menu' && screen !== 'newgame' && screen !== 'scenarios' && screen !== 'help' && screen !== 'saves') {
      this.screen = 'menu';
      this.render();
      return;
    }
    if (screen === 'race' && this.world) {
      this.openRace(false);
      return;
    }
    this.screen = screen;
    this.candidates = [];
    this.render();
  }

  private render(): void {
    if (this.raceView) {
      this.raceView.destroy();
      this.raceView = null;
    }
    if (this.qualiView) {
      this.qualiView.destroy();
      this.qualiView = null;
    }
    if (this.screen === 'qualifying' && this.world) {
      if (!activeQuali(this.world)) {
        this.screen = 'hq';
      } else {
        this.root.innerHTML = '<div id="quali-root"></div>';
        const qContainer = this.root.querySelector('#quali-root') as HTMLElement;
        this.qualiView = new QualifyingView(qContainer, this.world, {
          toast: (m, t) => this.toast(m, t === 'bad' ? 'bad' : 'good'),
          autosave: () => this.autosave(),
          startRace: (grid) => this.startFromQualifying(grid),
          exit: () => {
            this.screen = 'hq';
            this.render();
          },
        });
        return;
      }
    }
    if (this.screen === 'race' && this.world) {
      this.root.innerHTML = '<div id="race-root"></div>';
      const container = this.root.querySelector('#race-root') as HTMLElement;
      this.raceView = new RaceView(container, this.world, {
        toast: (m, t) => this.toast(m, t === 'bad' ? 'bad' : 'good'),
        autosave: () => this.autosave(),
        finished: () => this.showResults(),
        exit: () => {
          this.screen = 'hq';
          this.render();
        },
      });
      return;
    }
    const worldFree: Screen[] = ['menu', 'newgame', 'scenarios', 'help', 'saves'];
    if (!this.world && !worldFree.includes(this.screen)) {
      this.screen = 'menu';
    }
    if (this.screen === 'menu' || !this.world) {
      this.root.innerHTML = this.screen === 'menu' || !worldFree.includes(this.screen) ? this.renderMenu() : this.renderScreen();
      return;
    }
    const content = this.renderScreen();
    this.root.innerHTML = `
      <div class="app-shell">
        <div class="bg-grid"></div>
        ${this.renderTopbar()}
        <main class="screen">${content}</main>
      </div>
    `;
  }

  private renderTopbar(): string {
    const w = this.world!;
    const cases = countOpenCases(w);
    const active = w.lastRace && !w.lastRace.finalized;
    const navItems: { id: Screen; label: string }[] = [
      { id: 'hq', label: 'HQ' },
      { id: 'regs', label: 'Rules' },
      { id: 'cases', label: 'Cases' },
      { id: 'stewards', label: 'Stewards' },
      { id: 'roles', label: 'Roles' },
      { id: 'champ', label: 'Standings' },
      { id: 'history', label: 'History' },
      { id: 'saves', label: 'Saves' },
      { id: 'help', label: 'Help' },
    ];
    return `
      <header class="topbar">
        <button class="brand" data-action="nav" data-id="hq" title="FIA Headquarters">
          <span class="brand-mark">FIA</span>
          <span class="brand-text"><strong>FIA: FORMULA 1</strong><span>${esc(w.presidentName)} · ${w.year}</span></span>
        </button>
        <nav class="nav">
          ${navItems
            .map(
              (n) =>
                `<button data-action="nav" data-id="${n.id}" class="${this.screen === n.id ? 'active' : ''}">${n.label}${
                  n.id === 'cases' && cases > 0 ? ` <span class="badge red">${cases}</span>` : ''
                }${n.id === 'hq' && active ? ' <span class="badge teal">LIVE</span>' : ''}</button>`,
            )
            .join('')}
        </nav>
        <button class="btn ghost small sound-btn" data-action="audio-toggle" title="Sound on or off">SFX ${audio.enabled ? 'ON' : 'OFF'}</button>
      </header>
    `;
  }

  private renderScreen(): string {
    switch (this.screen) {
      case 'newgame':
        return this.renderNewGame();
      case 'scenarios':
        return this.renderScenarios();
      case 'hq':
        return this.renderHQ();
      case 'dept':
        return this.renderDept();
      case 'regs':
        return this.renderRegs();
      case 'cases':
        return this.renderCases();
      case 'champ':
        return this.renderChamp();
      case 'history':
        return this.renderHistory();
      case 'saves':
        return this.renderSaves();
      case 'stewards':
        return this.renderStewards();
      case 'roles':
        return this.renderRoles();
      case 'rulebook':
        return this.renderRulebook();
      case 'help':
        return this.renderHelp();
      case 'results':
        return this.renderResults();
      case 'season':
        return this.renderSeason();
      default:
        return this.renderHQ();
    }
  }

  /* ---------------------------------------------------------------- */
  /* Menu                                                             */
  /* ---------------------------------------------------------------- */

  private renderMenu(): string {
    const index = loadSaveIndex();
    const auto = index.find((s) => s.slot === AUTO_SLOT);
    const canContinue = !!auto || hasSave(AUTO_SLOT);
    const details = auto ? `${auto.year} · Round ${auto.round} · ${esc(auto.president)}` : '';
    return `
      <div class="menu">
        <div class="menu-inner">
          <div class="menu-hero">
            <div class="overline">Fédération Internationale de l'Automobile</div>
            <h1 class="menu-title">FIA<br><span class="f1">FORMULA 1</span></h1>
            <p class="menu-sub">You are the FIA President. Govern the world's fastest championship: direct races, sanction teams, write the rules and keep the sport credible across seasons.</p>
            <div class="menu-meta">
              <div>Seasons<b>Multi-year</b></div>
              <div>Departments<b>10</b></div>
              <div>Simulation<b>Live 2D</b></div>
            </div>
          </div>
          <div class="menu-panel">
            <h2>Start</h2>
            <div class="menu-actions">
              ${
                canContinue
                  ? `<button class="btn primary" data-action="continue">Continue <span class="arrow">${details}</span></button>`
                  : ''
              }
              <button class="btn" data-action="new-game" data-id="career">Career mode <span class="arrow">Govern a presidency</span></button>
              <button class="btn" data-action="new-game" data-id="sandbox">Sandbox <span class="arrow">Customise the world</span></button>
              <button class="btn" data-action="scenarios">Scenarios <span class="arrow">Handle a crisis</span></button>
              <button class="btn" data-action="new-game" data-id="custom">Custom championship <span class="arrow">Build your own</span></button>
              <button class="btn ghost" data-action="nav" data-id="saves">Saved worlds</button>
              <button class="btn ghost" data-action="help">How to play</button>
            </div>
            <div class="menu-note">Fictional teams, drivers and circuits inspired by Formula 1. No official licence is implied. FIA: Formula 1 is an independent fan project.</div>
            <div class="menu-foot"><span>2D GOVERNANCE SIMULATOR</span><span>v1.0</span></div>
          </div>
        </div>
      </div>
    `;
  }

  private renderNewGame(): string {
    const s = this.setup;
    const mode = s.mode;
    const title = mode === 'custom' ? 'Custom championship' : mode === 'sandbox' ? 'Sandbox world' : 'New career';
    const desc =
      mode === 'custom'
        ? 'Build a championship to your specification. Choose the field size, calendar length and rule book, then govern it.'
        : mode === 'sandbox'
          ? 'A fully unlocked world. Set the difficulty and field size, then experiment with governance without a career arc.'
          : 'Start as the newly elected FIA President. Ten departments, a full grid and multiple seasons ahead of you.';
    return `
      <div class="page-head">
        <div>
          <div class="eyebrow">New world</div>
          <h1>${title}</h1>
          <p class="sub">${desc}</p>
        </div>
        <button class="btn ghost" data-action="main-menu">Back to menu</button>
      </div>
      <div class="grid cols-2" style="align-items:start">
        <div class="panel">
          <div class="panel-head"><h3>Setup</h3><span class="badge">${MODE_LABEL[mode]}</span></div>
          <div class="panel-body stack">
            <label class="field"><span>President name</span><input id="new-name" type="text" value="${esc(s.name)}" maxlength="24" autocomplete="off"></label>
            ${
              mode === 'custom'
                ? `<label class="field"><span>Championship name</span><input id="new-champ" type="text" value="${esc(s.championship)}" placeholder="Custom Formula 1 Championship" maxlength="48"></label>`
                : ''
            }
            <div>
              <div class="tiny muted" style="margin-bottom:6px">CHAMPIONSHIP PRESET</div>
              <div class="chips">
                <button class="chip ${s.preset === 'fictional' ? 'active' : ''}" data-action="setup-preset" data-id="fictional">Fictional world</button>
                <button class="chip ${s.preset === 'real-inspired' ? 'active' : ''}" data-action="setup-preset" data-id="real-inspired">Real-inspired names</button>
              </div>
              <div class="tiny dim" style="margin-top:5px">All teams and drivers stay fictional placeholders until licensing exists. Circuit names differ by preset.</div>
            </div>
            <div>
              <div class="tiny muted" style="margin-bottom:6px">DIFFICULTY</div>
              <div class="chips">
                ${['Easy', 'Normal', 'Hard']
                  .map((d, i) => `<button class="chip ${s.difficulty === i ? 'active' : ''}" data-action="setup-difficulty" data-id="${i}">${d}</button>`)
                  .join('')}
              </div>
            </div>
            <label class="field">
              <span>Calendar length · <b id="new-races-value">${s.races}</b> rounds</span>
              <input id="new-races" type="range" min="3" max="12" step="1" value="${s.races}">
            </label>
            ${
              mode === 'sandbox' || mode === 'custom'
                ? `<label class="field">
                    <span>Teams · <b id="new-teams-value">${s.teams}</b></span>
                    <input id="new-teams" type="range" min="6" max="10" step="1" value="${s.teams}">
                  </label>`
                : ''
            }
            <button class="btn primary block" data-action="start-world">Start ${MODE_LABEL[mode]}</button>
            <div class="tiny dim">The current regulation set is applied at world creation. You can change every rule later from the Rules screen.</div>
          </div>
        </div>
        <div class="stack">
          <div class="panel">
            <div class="panel-head"><h3>Your authority</h3><span class="badge red">FIA President</span></div>
            <div class="panel-body help-body">
              <p>You do not run a team. You run the governing body.</p>
              <ul>
                <li>Hire, promote and dismiss staff across ten departments.</li>
                <li>Allocate departmental budgets and protect the FIA's reputation.</li>
                <li>Run Race Control: flags, safety car, red flags, restarts, penalties.</li>
                <li>Write technical, sporting, financial, safety and penalty rules.</li>
                <li>Work in any of the 15 FIA roles on the Roles screen. Each role has its own dashboard, tasks, messages and permissions. An action outside your role is refused and logged.</li>
                <li>Investigate incidents and publish decisions that teams may appeal.</li>
                <li>Oversee multiple championships and a persistent history.</li>
              </ul>
              <p class="muted">Teams, drivers, engineers and media run their own AI. The world moves even when you do not act.</p>
            </div>
          </div>
          <div class="panel accent">
            <div class="panel-head"><h3>Practical note</h3><span class="badge yellow">iPhone friendly</span></div>
            <div class="panel-body small muted">This build runs in a browser and installs on a phone home screen. Use portrait for management and landscape for the live circuit map. A save is written automatically after each important action.</div>
          </div>
        </div>
      </div>
    `;
  }

  private renderScenarios(): string {
    return `
      <div class="page-head">
        <div><div class="eyebrow">Scenario mode</div><h1>Handle a crisis</h1><p class="sub">Each scenario drops you into a live governance problem with real consequences. Race scenarios put you directly into Race Control.</p></div>
        <button class="btn ghost" data-action="main-menu">Back to menu</button>
      </div>
      <div class="grid cols-2">
        ${SCENARIOS.map(
          (s) => `
          <button class="mode-card" data-action="start-scenario" data-id="${s.id}">
            <div class="tag">${esc(s.tag)} · ${esc(s.difficulty)}</div>
            <h3>${esc(s.title)}</h3>
            <p>${esc(s.detail)}</p>
            <div class="foot"><span>${esc(s.summary.slice(0, 48))}${s.summary.length > 48 ? '…' : ''}</span><span>PLAY →</span></div>
          </button>`,
        ).join('')}
      </div>
      <div class="panel mt-16"><div class="panel-body small muted">Scenarios create a seeded world and simulate the rounds before the crisis so that standings, finances and morale are realistic from the first action.</div></div>
    `;
  }

  /* ---------------------------------------------------------------- */
  /* HQ                                                               */
  /* ---------------------------------------------------------------- */

  private renderHQ(): string {
    const w = this.world!;
    const standings = computeStandings(w);
    const teamStandings = computeTeamStandings(w);
    const next = w.calendar[w.raceIndex];
    const active = w.lastRace && !w.lastRace.finalized;
    const qualiActive = activeQuali(w);
    const openCases = w.cases.filter((c) => c.status === 'open');
    const lastResult = w.results.filter((r) => r.year === w.year).slice(-1)[0];
    return `
      <div class="page-head">
        <div>
          <div class="eyebrow">FIA Headquarters · ${w.year}</div>
          <h1>President's dashboard</h1>
          <p class="sub">${esc(worldHealth(w))} ${w.calendar.length - w.raceIndex} rounds remain in the ${esc(w.championshipName)}.</p>
        </div>
        <div class="row wrap">
          <span class="badge teal">${MODE_LABEL[w.mode]} mode</span>
          <span class="badge">${w.preset === 'real-inspired' ? 'Real-inspired' : 'Fictional'} world</span>
          ${w.seasonComplete ? '<span class="badge yellow">Season complete</span>' : ''}
        </div>
      </div>

      <div class="stat-strip">
        <div class="stat"><div class="label">Reputation</div><div class="value">${Math.round(w.reputation)}<small>/100</small></div><div class="trend">Political capital</div></div>
        <div class="stat teal"><div class="label">Public opinion</div><div class="value">${Math.round(w.publicOpinion)}<small>/100</small></div><div class="trend">Fans and media</div></div>
        <div class="stat yellow"><div class="label">FIA funds</div><div class="value">$${w.fiaFunds.toFixed(1)}<small>M</small></div><div class="trend">Season budget</div></div>
        <div class="stat blue"><div class="label">Open cases</div><div class="value">${openCases.length}</div><div class="trend">${w.decisions.length} decisions logged</div></div>
        <div class="stat green"><div class="label">Next round</div><div class="value">${next ? next.round : '—'}<small>/${w.calendar.length}</small></div><div class="trend">${next ? esc(next.circuit.country) : 'Season complete'}</div></div>
      </div>

      ${
        w.seasonComplete
          ? `<div class="panel accent" style="margin-bottom:14px"><div class="panel-body row between wrap">
              <div><h2>The ${w.year} season is complete</h2><p class="small muted">The championship is decided. Review the final standings and open the next season.</p></div>
              <button class="btn primary" data-action="season-review">Season review →</button>
            </div></div>`
          : ''
      }

      <div class="hq-layout">
        <div class="stack">
          <div class="panel">
            <div class="panel-head"><h3>Expanded departments</h3><span class="tiny muted">PERFORMANCE · BUDGET · STAFF</span></div>
            <div class="panel-body">
              <div class="dept-grid">
                ${w.departments.map((d) => this.deptCard(d)).join('')}
              </div>
            </div>
          </div>

          <div class="panel">
            <div class="panel-head"><h3>Championship snapshot</h3><button class="btn ghost small" data-action="nav" data-id="champ">Full standings</button></div>
            <div class="panel-body">
              <div class="grid cols-2">
                <div>
                  <div class="tiny muted" style="margin-bottom:6px">DRIVERS</div>
                  <table class="table">
                    <tbody>
                      ${standings
                        .slice(0, 5)
                        .map(
                          (r) => `<tr>
                            <td class="pos">${r.position}</td>
                            <td><span class="team-dot" style="background:${r.color}"></span>${esc(r.name)}</td>
                            <td class="pts">${r.points}</td>
                          </tr>`,
                        )
                        .join('')}
                    </tbody>
                  </table>
                </div>
                <div>
                  <div class="tiny muted" style="margin-bottom:6px">CONSTRUCTORS</div>
                  <table class="table">
                    <tbody>
                      ${teamStandings
                        .slice(0, 5)
                        .map(
                          (t) => `<tr>
                            <td class="pos">${t.position}</td>
                            <td><span class="team-dot" style="background:${t.color}"></span>${esc(t.name)}</td>
                            <td class="pts">${t.points}</td>
                          </tr>`,
                        )
                        .join('')}
                    </tbody>
                  </table>
                </div>
              </div>
              ${
                lastResult
                  ? `<div class="tiny dim mt-16">LAST RACE · ${esc(lastResult.circuitName)} — winner ${esc(getDriver(w, lastResult.classification[0].driverId).name)}</div>`
                  : ''
              }
            </div>
          </div>
        </div>

        <div class="stack">
          <div class="panel accent">
            <div class="panel-head"><h3>Next event</h3><span class="badge ${active || qualiActive ? 'green' : 'red'}">${active ? 'Race live' : qualiActive ? 'Qualifying' : 'Race Control'}</span></div>
            <div class="panel-body">
              ${
                next
                  ? `<div class="tiny muted">ROUND ${next.round} · ${esc(next.circuit.country).toUpperCase()}</div>
                    <h2 style="margin:4px 0 2px">${esc(next.circuit.name)}</h2>
                    <div class="small muted">${next.circuit.laps} laps · ${next.circuit.corners} corners · ${next.circuit.drsZones} DRS</div>
                    <div class="row mt-16 wrap">
                      <button class="btn primary" data-action="next-race">${active ? 'Resume Race Control →' : qualiActive ? 'Resume Qualifying →' : 'Enter Race Control →'}</button>
                      <button class="btn ghost small" data-action="quick-race">Simulate instantly</button>
                    </div>`
                  : `<h2>Season complete</h2><div class="small muted">No rounds remain.</div><button class="btn primary mt-16" data-action="season-review">Season review</button>`
              }
            </div>
          </div>

          <div class="panel">
            <div class="panel-head"><h3>Open investigations</h3><button class="btn ghost small" data-action="nav" data-id="cases">All cases</button></div>
            <div class="panel-body">
              ${
                openCases.length
                  ? openCases
                      .slice(0, 4)
                      .map(
                        (c) => `<button class="news-item" style="background:none;border:0;text-align:left;width:100%;padding:8px 0;color:inherit;cursor:pointer" data-action="case" data-id="${c.id}">
                          <div class="meta">${esc(CASE_TYPE_LABELS[c.type] ?? c.type)} · ROUND ${c.round}</div>
                          <div class="t">${esc(c.title)}</div>
                          <div class="b">Assigned to ${esc(c.assignedTo)}</div>
                        </button>`,
                      )
                      .join('')
                  : '<div class="empty">No open cases. The paddock is quiet.</div>'
              }
            </div>
          </div>

          <div class="panel">
            <div class="panel-head"><h3>FIA newswire</h3><span class="tiny dim">LIVE FEED</span></div>
            <div class="panel-body" style="max-height:420px;overflow-y:auto">
              ${w.news
                .slice(0, 9)
                .map(
                  (n) => `<div class="news-item ${n.tone}">
                    <div class="meta">${n.year} · R${n.round}</div>
                    <div class="t">${esc(n.title)}</div>
                    <div class="b">${esc(n.body)}</div>
                  </div>`,
                )
                .join('')}
            </div>
          </div>
        </div>
      </div>
    `;
  }

  private deptCard(d: Department): string {
    const cls = d.performance < 55 ? 'low' : d.performance < 75 ? 'mid' : '';
    return `<button class="dept-card ${cls}" data-action="dept" data-id="${d.id}">
      <div class="dept-top">
        <div><h4>${esc(d.name)}</h4><div class="head">${esc(d.head)}</div></div>
        <span class="dept-code">${esc(d.short)}</span>
      </div>
      <div class="meter-row"><div class="meter ${d.performance < 55 ? 'red' : d.performance < 75 ? 'yellow' : 'green'}"><span style="width:${d.performance}%"></span></div><b>${d.performance}</b></div>
      <div class="dept-foot">
        <span class="tiny dim">$${d.budget.toFixed(1)}M · ${d.staff.length} staff</span>
        <span class="badge ${d.performance < 55 ? 'red' : d.performance < 75 ? 'yellow' : 'green'}">${d.performance < 55 ? 'At risk' : d.performance < 75 ? 'Stable' : 'Strong'}</span>
      </div>
    </button>`;
  }

  /* ---------------------------------------------------------------- */
  /* Department                                                       */
  /* ---------------------------------------------------------------- */

  private renderDept(): string {
    const w = this.world!;
    const d = w.departments.find((x) => x.id === this.deptId) ?? w.departments[0];
    const perf = departmentPerformance(d);
    return `
      <div class="page-head">
        <div>
          <div class="eyebrow">FIA Department</div>
          <h1>${esc(d.name)}</h1>
          <p class="sub">${esc(d.report)}</p>
        </div>
        <button class="btn ghost" data-action="nav" data-id="hq">← Headquarters</button>
      </div>

      <div class="stat-strip four">
        <div class="stat"><div class="label">Performance</div><div class="value">${perf}<small>/100</small></div><div class="meter-row mt-8"><div class="meter ${perf < 55 ? 'red' : perf < 75 ? 'yellow' : 'green'}"><span style="width:${perf}%"></span></div></div></div>
        <div class="stat teal"><div class="label">Budget</div><div class="value">$${d.budget.toFixed(1)}<small>M</small></div><div class="trend">Baseline $${d.baseBudget.toFixed(1)}M</div></div>
        <div class="stat yellow"><div class="label">Staff</div><div class="value">${d.staff.length}</div><div class="trend">Head: ${esc(d.head)}</div></div>
        <div class="stat green"><div class="label">Avg. skill</div><div class="value">${d.staff.length ? Math.round(d.staff.reduce((s, x) => s + x.skill, 0) / d.staff.length) : 0}</div><div class="trend">Salaries $${d.staff.reduce((s, x) => s + x.salary, 0).toFixed(1)}M</div></div>
      </div>

      ${d.id === 'finance' ? this.renderFinanceSection() : ''}

      <div class="grid dept-layout">
        <div class="stack">
          <div class="panel">
            <div class="panel-head"><h3>Personnel</h3><span class="tiny muted">SKILL · SALARY · MORALE</span></div>
            <div class="panel-body" style="padding:0">
              <div class="table-wrap">
                <table class="table">
                  <thead><tr><th>Name</th><th>Role</th><th>Skill</th><th>Salary</th><th>Morale</th><th></th></tr></thead>
                  <tbody>
                    ${d.staff
                      .map(
                        (s, i) => `<tr>
                          <td><b>${esc(s.name)}</b>${i === 0 && d.id !== 'presidency' ? ' <span class="badge teal">Head</span>' : ''}</td>
                          <td class="muted">${esc(s.role)}</td>
                          <td><span class="mono">${s.skill}</span></td>
                          <td class="mono">$${s.salary.toFixed(1)}M</td>
                          <td>${s.morale}</td>
                          <td class="right nowrap">
                            ${i > 0 || d.id === 'presidency' ? `<button class="btn small ghost" data-action="promote" data-id="${s.id}">Promote</button>` : ''}
                            <button class="btn small danger" data-action="dismiss" data-id="${s.id}">Dismiss</button>
                          </td>
                        </tr>`,
                      )
                      .join('')}
                  </tbody>
                </table>
              </div>
            </div>
          </div>

          ${
            this.candDept === d.id && this.candidates.length
              ? `<div class="panel accent">
                  <div class="panel-head"><h3>Recruitment shortlist</h3><button class="btn ghost small" data-action="dept" data-id="${d.id}">Close</button></div>
                  <div class="panel-body stack">
                    ${this.candidates
                      .map(
                        (c) => `<div class="row between wrap" style="border-bottom:1px solid var(--line);padding-bottom:8px">
                          <div><b>${esc(c.name)}</b><div class="tiny muted">${esc(c.role)} · skill ${c.skill} · morale ${c.morale}</div></div>
                          <div class="row"><span class="mono small">$${c.salary.toFixed(1)}M</span><button class="btn small primary" data-action="hire" data-id="${c.id}">Hire</button></div>
                        </div>`,
                      )
                      .join('')}
                    <div class="tiny dim">Signing fee is 60% of the annual salary and is paid from FIA funds.</div>
                  </div>
                </div>`
              : ''
          }

          <div class="panel">
            <div class="panel-head"><h3>Responsibilities</h3></div>
            <div class="panel-body help-body" style="padding-top:6px">
              <ul>${d.responsibilities.map((r) => `<li>${esc(r)}</li>`).join('')}</ul>
            </div>
          </div>
        </div>

        <div class="stack">
          <div class="panel">
            <div class="panel-head"><h3>Budget allocation</h3></div>
            <div class="panel-body">
              <div class="row between"><span class="tiny muted">DEPARTMENT BUDGET</span><b class="mono" id="budget-value">$${d.budget.toFixed(1)}M</b></div>
              <input id="budget-input" type="range" min="2" max="${Math.round(d.baseBudget * 2.5)}" step="0.5" value="${d.budget}" style="margin:10px 0">
              <div class="row between tiny dim"><span>Minimum</span><span>Baseline $${d.baseBudget.toFixed(1)}M</span></div>
              <button class="btn primary block mt-16" data-action="budget">Apply budget</button>
              <div class="tiny dim mt-8">Increasing a budget transfers money from FIA funds. Cutting it saves money and lowers staff morale.</div>
            </div>
          </div>

          <div class="panel">
            <div class="panel-head"><h3>Recruitment</h3></div>
            <div class="panel-body">
              <p class="small muted">The head of department can shortlist candidates. Hiring is a Presidential decision.</p>
              <button class="btn block mt-8" data-action="find-candidates">Find candidates</button>
              <div class="tiny dim mt-8">Available FIA funds: $${w.fiaFunds.toFixed(1)}M</div>
            </div>
          </div>

          <div class="panel">
            <div class="panel-head"><h3>Department status</h3></div>
            <div class="panel-body">
              <div class="meter-row"><div class="meter ${perf < 55 ? 'red' : perf < 75 ? 'yellow' : 'green'}"><span style="width:${perf}%"></span></div><b>${perf}</b></div>
              <p class="small muted mt-8">${esc(d.report)}</p>
              <div class="tiny dim mt-8">Staff happiness drives performance as much as skill and funding.</div>
            </div>
          </div>
        </div>
      </div>
    `;
  }

  /* ---------------------------------------------------------------- */
  /* Finance department                                               */
  /* ---------------------------------------------------------------- */

  private renderFinanceSection(): string {
    const w = this.world!;
    const f = w.finance;
    const income = seasonIncome(w);
    const bal = balance(w);
    const pot = prizePot(w);
    const cap = budgetCapLevel(w);
    const warnings = budgetWarnings(w);
    const capCases = f.capCases.filter((c) => c.year === w.year);
    const breaches = contractBreaches(w);
    const drivers = activeContracts(w, 'driver').sort((a, b) => b.value - a.value).slice(0, 12);
    const staff = activeContracts(w, 'staff');
    const money = (n: number) => `$${n.toFixed(1)}M`;
    return `
      <div class="panel mt-16">
        <div class="panel-head"><h3>Season accounts</h3><span class="badge ${bal.net >= 0 ? 'green' : 'red'}">${bal.net >= 0 ? 'SURPLUS' : 'DEFICIT'} ${money(Math.abs(bal.net))}</span></div>
        <div class="panel-body">
          <div class="grid cols-2">
            <div>
              <div class="tiny dim">FIA INCOME THIS SEASON</div>
              ${incomeLines(w).map((l) => `<div class="fin-line"><span>${esc(l.label)}</span><span class="val">${money(l.amount)}</span></div>`).join('')}
              <div class="fin-line total"><span>Total income</span><span class="val">${money(income)}</span></div>
            </div>
            <div>
              <div class="tiny dim">FIA COSTS THIS SEASON</div>
              ${costLines(w).map((l) => `<div class="fin-line"><span>${esc(l.label)}</span><span class="val">${money(l.amount)}</span></div>`).join('')}
              <div class="fin-line"><span>Prize money at season end</span><span class="val">${money(pot)}</span></div>
              <div class="fin-line total"><span>Total costs</span><span class="val">${money(bal.cost + bal.prize)}</span></div>
            </div>
          </div>
          <div class="row between wrap mt-16"><span class="small muted">FIA funds now</span><b class="mono">${money(w.fiaFunds)}</b></div>
          <div class="tiny dim mt-8">The badge is income minus total costs, prize money included. One round of commercial income and running costs is billed when a weekend starts. Sanctioning fees and fines are banked when they happen, so they are never billed again. Prize money leaves the FIA when the season closes.</div>
        </div>
      </div>

      <div class="grid cols-2 mt-16" style="align-items:start">
        <div class="panel">
          <div class="panel-head"><h3>Season budget plan</h3><span class="badge">${w.year}</span></div>
          <div class="panel-body stack">
            ${(['staff', 'travel', 'development'] as const)
              .map((line) => {
                const limit = BUDGET_LIMITS[line];
                return `<div>
                  <div class="row between"><span class="small">${limit.label}</span><b class="mono" id="fin-${line}-value">${money(f.budget[line])}</b></div>
                  <input id="fin-${line}" type="range" min="${limit.min}" max="${limit.max}" step="${limit.step}" value="${f.budget[line]}">
                  <div class="tiny dim">${esc(limit.note)}</div>
                </div>`;
              })
              .join('')}
            ${warnings.length ? `<div class="tiny" style="color:var(--yellow)">${warnings.map((x) => esc(x)).join('<br>')}</div>` : '<div class="tiny dim">The plan covers the salary bill and funds the audit team.</div>'}
            <button class="btn primary block" data-action="finance-budget">Apply budget plan</button>
            <div class="tiny dim">Audits left this season: ${Math.min(f.auditsLeft, auditAllowance(w))} of ${auditAllowance(w)}.</div>
          </div>
        </div>

        <div class="panel">
          <div class="panel-head"><h3>Cost cap</h3><span class="badge ${capCases.some((c) => c.decision === 'pending') ? 'red' : 'green'}">${capCases.filter((c) => c.decision === 'pending').length} OPEN</span></div>
          <div class="panel-body">
            <div class="row between"><span class="small muted">Cap level this season</span><b class="mono">${money(cap)}</b></div>
            <p class="small muted mt-8">An audit compares each team's declared spend with its agreement level. A breach becomes a real case with a fine, a points deduction or a disqualification from a round.</p>
            <button class="btn block mt-8" data-action="cap-audit" ${f.auditsLeft <= 0 ? 'disabled' : ''}>Run a cost cap audit</button>
            ${
              capCases.length
                ? capCases
                    .map((c) => {
                      const team = getTeam(w, c.teamId);
                      return `<div class="fin-row">
                        <div class="row between wrap"><b class="small">${esc(team.name)}</b><span class="badge ${c.decision === 'pending' ? 'red' : 'yellow'}">${c.decision === 'pending' ? 'AWAITING DECISION' : c.decision.toUpperCase()}</span></div>
                        <div class="tiny dim">$${c.overage.toFixed(1)}M over · fine ${money(fineForOverage(c.overage))} · ${pointsForOverage(c.overage)} points</div>
                      </div>`;
                    })
                    .join('') + '<button class="btn ghost small block mt-8" data-action="nav" data-id="cases">Open the cases screen</button>'
                : '<div class="empty">No audit has run this season.</div>'
            }
          </div>
        </div>
      </div>

      <div class="panel mt-16">
        <div class="panel-head"><h3>Commercial agreements with teams</h3><span class="tiny dim">ENTRY FEE · PRIZE SHARE · CAP LEVEL</span></div>
        <div class="panel-body fin-scroll">
          ${f.agreements
            .map((a) => {
              const team = getTeam(w, a.teamId);
              const over = team.budget - a.capLevel;
              return `<div class="fin-row">
                <div class="row between wrap"><b class="small">${esc(team.name)}</b><span class="badge ${over > 0.5 ? 'red' : 'green'}">${over > 0.5 ? `${money(over)} over cap` : 'Inside cap'}</span></div>
                <div class="tiny dim">Entry fee ${money(a.entryFee)} · Prize share ${a.prizeShare.toFixed(1)}% · Cap ${money(a.capLevel)} · Declared spend ${money(team.budget)}</div>
              </div>`;
            })
            .join('')}
        </div>
        <div class="panel-body" style="border-top:1px solid var(--line)">
          <div class="tiny dim">The cap level follows the Team Budget Cap regulation. Change it on the Rules screen. Prize money is half of the broadcast income.</div>
        </div>
      </div>

      <div class="grid cols-2 mt-16" style="align-items:start">
        <div class="panel">
          <div class="panel-head"><h3>Driver contracts</h3><span class="badge ${breaches.some((c) => c.kind === 'driver') ? 'red' : 'green'}">${breaches.filter((c) => c.kind === 'driver').length} OVER LIMIT</span></div>
          <div class="panel-body fin-scroll">
            ${drivers
              .map((c) => {
                const team = c.teamId ? getTeam(w, c.teamId) : null;
                const bad = c.seasons > f.limits.maxSeasons || c.value > f.limits.maxValue + 0.001;
                return `<div class="fin-row">
                  <div class="row between wrap"><b class="small">${esc(c.kind === 'driver' ? getDriver(w, c.subjectId).name : 'Staff')}</b><span class="badge ${bad ? 'red' : ''}">${c.seasons} ${c.seasons === 1 ? 'season' : 'seasons'}</span></div>
                  <div class="tiny dim">${esc(team?.name ?? 'No team')} · Value ${money(c.value)} · Target ${c.performance} pts · Exit ${money(c.exitFee)}</div>
                </div>`;
              })
              .join('')}
            <div class="tiny dim mt-8">Limits: ${f.limits.maxSeasons} seasons and ${money(f.limits.maxValue)} a season. Teams sign drivers; the FIA enforces the limits.</div>
            <button class="btn block small mt-8" data-action="contract-audit">Check every contract</button>
          </div>
        </div>

        <div class="panel">
          <div class="panel-head"><h3>FIA staff contracts</h3><span class="tiny dim">${staff.length} ACTIVE</span></div>
          <div class="panel-body fin-scroll">
            ${staff
              .slice(0, 14)
              .map((c) => {
                const dept = w.departments.find((x) => x.staff.some((s) => s.id === c.subjectId));
                return `<div class="fin-row">
                  <div class="row between wrap"><b class="small">${esc(dept?.staff.find((s) => s.id === c.subjectId)?.name ?? 'Staff')}</b><span class="badge">${c.seasons} ${c.seasons === 1 ? 'season' : 'seasons'}</span></div>
                  <div class="tiny dim">${esc(dept?.short ?? 'FIA')} · Value ${money(c.value)} · Skill target ${c.performance} · Exit ${money(c.exitFee)}</div>
                  <div class="row wrap" style="gap:6px;margin-top:5px">
                    <button class="btn small ghost" data-action="renew-contract" data-id="${c.id}">Renew</button>
                    <button class="btn small danger" data-action="release-contract" data-id="${c.id}">Release</button>
                  </div>
                </div>`;
              })
              .join('')}
            <div class="tiny dim mt-8">Renew costs 25% of the value. Release pays the exit clause. The FIA does not employ drivers.</div>
          </div>
        </div>
      </div>
    `;
  }

  /* ---------------------------------------------------------------- */
  /* Regulations                                                      */
  /* ---------------------------------------------------------------- */

  private renderRegs(): string {
    const w = this.world!;
    const categories = ['Technical', 'Sporting', 'Qualifying', 'Financial', 'Safety', 'Penalty'] as const;
    return `
      <div class="page-head">
        <div>
          <div class="eyebrow">Governance</div>
          <h1>Regulations</h1>
          <p class="sub">Every change is a Presidential decree. It costs political capital and changes how the championship behaves. Teams react, and technical changes reshuffle the competitive order.</p>
        </div>
        <div class="row"><span class="badge teal">Reputation ${Math.round(w.reputation)}</span><span class="badge yellow">Funds $${w.fiaFunds.toFixed(1)}M</span></div>
      </div>

      <div class="grid cols-2" style="align-items:start">
        ${categories
          .map((cat) => {
            const regs = w.regulations.filter((r) => r.category === cat);
            if (!regs.length) return '';
            return `<div class="panel">
              <div class="panel-head"><h3>${cat} regulations</h3><span class="badge" style="color:${CATEGORY_COLORS[cat]};border-color:${CATEGORY_COLORS[cat]}55">${regs.length} ${regs.length === 1 ? 'article' : 'articles'}</span></div>
              <div class="panel-body stack">
                ${regs
                  .map(
                    (r) => `
                  <div style="border-bottom:1px solid var(--line);padding-bottom:12px">
                    <div class="row between wrap"><b class="small">${esc(r.name)}</b><span class="badge">${esc(describeRegValue(r, r.value))}</span></div>
                    <div class="tiny muted mt-8">${esc(r.description)}</div>
                    <div class="tiny dim" style="margin-top:3px">${esc(r.effect)}</div>
                    ${
                      r.labels
                        ? `<select id="reg-${r.id}" data-reg="${r.id}" style="margin-top:8px">${r.labels
                            .map((l, i) => `<option value="${i}" ${i === r.value ? 'selected' : ''}>${esc(l)}</option>`)
                            .join('')}</select>`
                        : `<input id="reg-${r.id}" data-reg="${r.id}" type="range" min="${r.min}" max="${r.max}" step="${r.step}" value="${r.value}" style="margin-top:8px">`
                    }
                    <div class="row between mt-8">
                      <span class="tiny dim">Current: <b id="regval-${r.id}" style="color:var(--text)">${esc(describeRegValue(r, r.value))}</b></span>
                      <button class="btn small" data-action="reg-apply" data-id="${r.id}">Apply change</button>
                    </div>
                  </div>`,
                  )
                  .join('')}
              </div>
            </div>`;
          })
          .join('')}
      </div>

      <div class="panel mt-16">
        <div class="panel-head"><h3>Regulation history</h3><span class="tiny dim">${w.regulationHistory.length} CHANGES</span></div>
        <div class="panel-body">
          ${
            w.regulationHistory.length
              ? w.regulationHistory
                  .slice(0, 8)
                  .map(
                    (h) => `<div class="legend-line"><span>${h.year} · R${h.round} · ${esc(h.name)}</span><span class="val">${h.from} → ${h.to}</span></div>`,
                  )
                  .join('')
              : '<div class="empty">No regulation changes yet. The rule book is unchanged.</div>'
          }
        </div>
      </div>
    `;
  }

  /* ---------------------------------------------------------------- */
  /* Cases                                                            */
  /* ---------------------------------------------------------------- */

  private renderCases(): string {
    const w = this.world!;
    const list = w.cases;
    const selected = list.find((c) => c.id === this.caseId) ?? list.find((c) => c.status === 'open') ?? list[0] ?? null;
    this.caseId = selected?.id ?? null;
    return `
      <div class="page-head">
        <div>
          <div class="eyebrow">Stewards &amp; Legal</div>
          <h1>Investigations</h1>
          <p class="sub">Every case has evidence, reports, involved parties and an assigned official. Decisions enter the official FIA database. Severe outcomes can be appealed by teams.</p>
        </div>
        <div class="row"><span class="badge red">${w.cases.filter((c) => c.status === 'open').length} open</span><span class="badge">${w.cases.length} total</span></div>
      </div>

      <div class="grid cases-layout">
        <div class="panel">
          <div class="panel-head"><h3>Case file</h3></div>
          <div class="panel-body" style="padding:6px 8px;max-height:560px;overflow-y:auto">
            ${
              list.length
                ? list
                    .map(
                      (c) => `<button class="news-item" style="display:block;width:100%;text-align:left;background:${c.id === this.caseId ? 'rgba(255,255,255,0.045)' : 'transparent'};border:0;border-radius:6px;padding:9px 10px;color:inherit;cursor:pointer" data-action="case" data-id="${c.id}">
                      <div class="meta">${esc(CASE_TYPE_LABELS[c.type] ?? c.type)} · ${c.year} R${c.round} · ${c.status === 'open' ? 'OPEN' : 'CLOSED'}</div>
                      <div class="t">${esc(c.title)}</div>
                    </button>`,
                    )
                    .join('')
                : '<div class="empty">No cases yet.</div>'
            }
          </div>
          <div class="panel-body" style="border-top:1px solid var(--line)">
            <div class="tiny muted" style="margin-bottom:6px">OPEN A NEW CASE</div>
            <select id="case-type" style="margin-bottom:6px">
              ${Object.entries(CASE_TYPE_LABELS).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join('')}
            </select>
            <select id="case-driver" style="margin-bottom:6px">
              ${w.drivers.filter((d) => !d.retired).map((d) => `<option value="${d.id}">${esc(d.name)} · ${esc(getTeam(w, d.teamId).short)}</option>`).join('')}
            </select>
            <button class="btn block small" data-action="open-case">Open investigation</button>
          </div>
        </div>

        ${
          selected
            ? `<div class="stack">
                <div class="panel">
                  <div class="panel-head">
                    <h3>${selected.status === 'open' ? 'Open investigation' : 'Closed case'}</h3>
                    <div class="row"><span class="badge ${selected.status === 'open' ? 'red' : 'green'}">${selected.status.toUpperCase()}</span><span class="badge">${esc(CASE_TYPE_LABELS[selected.type] ?? selected.type)}</span>${selected.appeal ? '<span class="badge yellow">APPEAL</span>' : ''}</div>
                  </div>
                  <div class="panel-body">
                    <h2 style="font-size:19px">${esc(selected.title)}</h2>
                    <div class="small muted mt-8">${esc(selected.description)}</div>
                    <div class="grid cols-3 mt-16" style="gap:8px">
                      <div><div class="tiny dim">EVENT</div><div class="small">${esc(selected.circuit)}</div><div class="tiny muted">${selected.year} · Round ${selected.round}</div></div>
                      <div><div class="tiny dim">ASSIGNED OFFICIAL</div><div class="small">${esc(selected.assignedTo)}</div><div class="tiny muted">Stewards panel</div></div>
                      <div><div class="tiny dim">INVOLVED</div><div class="small">${selected.driverIds.map((id) => esc(getDriver(w, id).name)).join(', ') || selected.teamIds.map((id) => esc(getTeam(w, id).name)).join(', ') || 'Championship'}</div><div class="tiny muted">${selected.createdBy === 'ai' ? 'Referred by a team' : selected.createdBy === 'race' ? 'Referred by Race Control' : 'Opened by the President'}</div></div>
                    </div>
                  </div>
                </div>

                <div class="grid cols-2">
                  <div class="panel">
                    <div class="panel-head"><h3>Evidence</h3><span class="badge">${selected.evidence.length} items</span></div>
                    <div class="panel-body">
                      <ul class="help-body" style="font-size:12px;padding-left:16px">${selected.evidence.map((e) => `<li>${esc(e)}</li>`).join('')}</ul>
                    </div>
                  </div>
                  <div class="panel">
                    <div class="panel-head"><h3>Officials' reports</h3></div>
                    <div class="panel-body">
                      <ul class="help-body" style="font-size:12px;padding-left:16px">${selected.reports.map((e) => `<li>${esc(e)}</li>`).join('')}</ul>
                    </div>
                  </div>
                </div>

                ${
                  selected.status === 'open'
                    ? `<div class="panel accent">
                        <div class="panel-head"><h3>Make a decision</h3><span class="badge red">REQUIRED</span></div>
                        <div class="panel-body">
                          <div class="grid cols-2" style="gap:8px">
                            ${CASE_OUTCOMES.map(
                              (o) => `<button class="btn" style="justify-content:flex-start;text-align:left;height:auto;padding:10px" data-action="decide" data-id="${o.id}" data-case="${selected.id}">
                                <span><b>${esc(o.label)}</b><div class="tiny dim" style="text-transform:none;letter-spacing:0;font-weight:400;margin-top:2px">${esc(o.description)}</div></span>
                              </button>`,
                            ).join('')}
                          </div>
                          <div class="tiny dim mt-8">Penalty points accumulate. Reaching the threshold triggers an automatic grid penalty. Teams may appeal a severe decision.</div>
                        </div>
                      </div>`
                    : `<div class="panel">
                        <div class="panel-head"><h3>Official decision</h3><span class="badge green">RECORDED</span></div>
                        <div class="panel-body">
                          <h2 style="font-size:20px;color:var(--yellow)">${esc(selected.decision ?? 'Decision')}</h2>
                          <p class="small muted mt-8">${esc(selected.outcome ?? '')}</p>
                          <div class="tiny dim mt-8">Logged in the FIA decisions database. Decisions are permanent records.</div>
                        </div>
                      </div>`
                }
              </div>`
            : `<div class="panel"><div class="panel-body empty">Select a case to review the evidence and decide the outcome.</div></div>`
        }
      </div>
    `;
  }

  /* ---------------------------------------------------------------- */
  /* Championship                                                     */
  /* ---------------------------------------------------------------- */

  private renderChamp(): string {
    const w = this.world!;
    const standings = computeStandings(w);
    const teamStandings = computeTeamStandings(w);
    return `
      <div class="page-head">
        <div><div class="eyebrow">Championship</div><h1>${esc(w.championshipName)}</h1><p class="sub">${w.year} season · ${w.calendar.length} rounds · ${w.drivers.filter((d) => !d.retired).length} drivers · ${w.teams.length} teams</p></div>
        <span class="badge teal">${MODE_LABEL[w.mode]}</span>
      </div>

      <div class="grid cols-2" style="align-items:start">
        <div class="panel">
          <div class="panel-head"><h3>Drivers' championship</h3><span class="tiny dim">${w.drivers.filter((d) => !d.retired).length} CLASSIFIED</span></div>
          <div class="panel-body" style="padding:0">
            <div class="table-wrap"><table class="table">
              <thead><tr><th>P</th><th>Driver</th><th>Team</th><th>Wins</th><th class="right">Points</th></tr></thead>
              <tbody>
                ${standings
                  .map(
                    (r) => `<tr class="${r.position <= 3 ? 'podium' : ''}">
                      <td class="pos">${r.position}</td>
                      <td><span class="team-dot" style="background:${r.color}"></span><b>${esc(r.name)}</b> <span class="code">${esc(r.code)}</span></td>
                      <td class="muted">${esc(r.teamName)}</td>
                      <td class="mono">${r.wins}</td>
                      <td class="pts">${r.points}${(w.pointDeductions?.[r.driverId] ?? 0) > 0 ? ` <span class="badge red">−${w.pointDeductions[r.driverId]}</span>` : ''}</td>
                    </tr>`,
                  )
                  .join('')}
              </tbody>
            </table></div>
          </div>
        </div>

        <div class="stack">
          <div class="panel">
            <div class="panel-head"><h3>Constructors' championship</h3></div>
            <div class="panel-body" style="padding:0">
              <table class="table">
                <thead><tr><th>P</th><th>Team</th><th>Wins</th><th class="right">Points</th></tr></thead>
                <tbody>
                  ${teamStandings
                    .map(
                      (t) => `<tr>
                        <td class="pos">${t.position}</td>
                        <td><span class="team-dot" style="background:${t.color}"></span><b>${esc(t.name)}</b></td>
                        <td class="mono">${t.wins}</td>
                        <td class="pts">${t.points}</td>
                      </tr>`,
                    )
                    .join('')}
                </tbody>
              </table>
            </div>
          </div>

          <div class="panel">
            <div class="panel-head"><h3>Calendar</h3><span class="tiny dim">${seasonResults(w).length}/${w.calendar.length} COMPLETE</span></div>
            <div class="panel-body" style="max-height:380px;overflow-y:auto;padding:6px 14px">
              ${w.calendar
                .map((round) => {
                  const res = w.results.find((r) => r.year === w.year && r.round === round.round);
                  const winner = res ? getDriver(w, res.classification[0].driverId) : null;
                  const isNext = round.round === w.raceIndex + 1 && !res;
                  return `<div class="legend-line">
                    <span>R${round.round} · <b>${esc(round.circuit.name)}</b> <span class="dim tiny">${esc(round.circuit.country)}</span></span>
                    <span class="val">${winner ? esc(winner.code) : isNext ? '<span class="badge green">NEXT</span>' : '<span class="dim">—</span>'}</span>
                  </div>`;
                })
                .join('')}
            </div>
          </div>
        </div>
      </div>
    `;
  }

  /* ---------------------------------------------------------------- */
  /* History                                                          */
  /* ---------------------------------------------------------------- */

  private renderHistory(): string {
    const w = this.world!;
    return `
      <div class="page-head">
        <div><div class="eyebrow">Archive</div><h1>History &amp; records</h1><p class="sub">Season archives, FIA decisions and regulation history are permanent. Everything is stored in the save file.</p></div>
        <div class="row"><span class="badge">${w.archive.length} seasons archived</span><span class="badge teal">${w.results.length} races run</span></div>
      </div>

      <div class="grid cols-2" style="align-items:start">
        <div class="panel">
          <div class="panel-head"><h3>Season archive</h3></div>
          <div class="panel-body" style="padding:0">
            ${
              w.archive.length
                ? `<div class="table-wrap"><table class="table">
                    <thead><tr><th>Year</th><th>Champion</th><th>Team</th><th>Races</th><th>Decisions</th></tr></thead>
                    <tbody>${w.archive
                      .map(
                        (a) => `<tr>
                          <td class="mono"><b>${a.year}</b></td>
                          <td>${esc(getDriver(w, a.championDriverId)?.name ?? a.championDriverId)}</td>
                          <td class="muted">${esc(getTeam(w, a.championTeamId)?.name ?? a.championTeamId)}</td>
                          <td class="mono">${a.races}</td>
                          <td class="mono">${a.fiaDecisions}</td>
                        </tr>`,
                      )
                      .join('')}</tbody>
                  </table></div>`
                : '<div class="empty">No completed seasons yet. Finish the current championship to create an archive.</div>'
            }
          </div>
        </div>

        <div class="stack">
          <div class="panel">
            <div class="panel-head"><h3>FIA decisions database</h3><span class="badge red">${w.decisions.length}</span></div>
            <div class="panel-body" style="max-height:340px;overflow-y:auto">
              ${
                w.decisions.length
                  ? w.decisions
                      .slice(0, 30)
                      .map(
                        (d) => `<div class="legend-line" style="display:block">
                          <div class="row between"><b class="small">${esc(d.title)}</b><span class="badge">${esc(d.outcome)}</span></div>
                          <div class="tiny muted mt-8">${d.year} · Round ${d.round} — ${esc(d.detail)}</div>
                        </div>`,
                      )
                      .join('')
                  : '<div class="empty">No decisions recorded.</div>'
              }
            </div>
          </div>
        </div>
      </div>

      <div class="grid cols-2 mt-16" style="align-items:start">
        <div class="panel">
          <div class="panel-head"><h3>Regulation history</h3></div>
          <div class="panel-body">
            ${
              w.regulationHistory.length
                ? w.regulationHistory
                    .map((h) => `<div class="legend-line"><span>${h.year} · R${h.round} · ${esc(h.name)}</span><span class="val">${h.from} → ${h.to}</span></div>`)
                    .join('')
                : '<div class="empty">No regulation changes yet.</div>'
            }
          </div>
        </div>
        <div class="panel">
          <div class="panel-head"><h3>Career records — active drivers</h3></div>
          <div class="panel-body" style="padding:0">
            <table class="table">
              <thead><tr><th>Driver</th><th>Starts</th><th>Wins</th><th>Podiums</th><th>Titles</th></tr></thead>
              <tbody>
                ${w.drivers
                  .filter((d) => !d.retired)
                  .sort((a, b) => b.careerWins - a.careerWins || b.careerStarts - a.careerStarts)
                  .slice(0, 10)
                  .map(
                    (d) => `<tr><td><b>${esc(d.name)}</b></td><td class="mono">${d.careerStarts}</td><td class="mono">${d.careerWins}</td><td class="mono">${d.careerPodiums}</td><td class="mono">${d.championships}</td></tr>`,
                  )
                  .join('')}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    `;
  }

  /* ---------------------------------------------------------------- */
  /* Saves                                                            */
  /* ---------------------------------------------------------------- */

  private renderSaves(): string {
    const index = loadSaveIndex();
    const slots = Array.from({ length: MAX_SLOT + 1 }, (_, i) => i);
    return `
      <div class="page-head">
        <div><div class="eyebrow">Persistence</div><h1>Saved worlds</h1><p class="sub">Saves live in this browser. Export a save to keep a permanent copy or move it to another device.</p></div>
        <button class="btn ghost" data-action="main-menu">Main menu</button>
      </div>
      <div class="grid cols-2" style="align-items:start">
        ${slots
          .map((slot) => {
            const meta = index.find((m) => m.slot === slot);
            return `<div class="panel">
              <div class="panel-head"><h3>${slot === AUTO_SLOT ? 'Autosave' : `Slot ${slot}`}</h3><span class="badge ${meta ? 'green' : ''}">${meta ? 'OCCUPIED' : 'EMPTY'}</span></div>
              <div class="panel-body">
                ${
                  meta
                    ? `<div class="row between wrap"><div><h2 style="font-size:18px">${esc(meta.president)}</h2><div class="small muted">${meta.year} · Round ${meta.round} · ${meta.mode}</div><div class="tiny dim">Saved ${new Date(meta.updated).toLocaleString()}</div></div>
                        <div class="row"><button class="btn small primary" data-action="load-slot" data-id="${slot}">Load</button>${slot !== AUTO_SLOT ? `<button class="btn small danger" data-action="delete-slot" data-id="${slot}">Delete</button>` : ''}</div></div>`
                    : '<div class="empty">Empty slot.</div>'
                }
                <div class="row mt-16">
                  <button class="btn small ${this.world ? '' : 'ghost'}" data-action="save-slot" data-id="${slot}" ${this.world ? '' : 'disabled'}>${meta ? 'Overwrite' : 'Save current world'}</button>
                </div>
              </div>
            </div>`;
          })
          .join('')}
      </div>
      <div class="panel mt-16">
        <div class="panel-head"><h3>Transfer</h3></div>
        <div class="panel-body row wrap">
          <button class="btn" data-action="export" ${this.world ? '' : 'disabled'}>Export current save (.json)</button>
          <label class="btn ghost" style="position:relative;overflow:hidden">Import save file
            <input id="import-file" type="file" accept="application/json,.json" style="position:absolute;inset:0;opacity:0;cursor:pointer">
          </label>
          <span class="tiny dim">Import replaces the current world. The autosave keeps a copy of the world you leave.</span>
        </div>
      </div>
    `;
  }

  /* ---------------------------------------------------------------- */
  /* Results + Season                                                  */
  /* ---------------------------------------------------------------- */

  private renderResults(): string {
    const w = this.world!;
    const result = w.results.filter((r) => r.year === w.year).slice(-1)[0] ?? w.results.slice(-1)[0];
    if (!result) return '<div class="panel"><div class="panel-body empty">No results yet.</div></div>';
    const winner = result.classification[0];
    const winnerDriver = winner ? getDriver(w, winner.driverId) : null;
    return `
      <div class="page-head">
        <div><div class="eyebrow">Official result · ${result.dateLabel}</div><h1>${esc(result.circuitName)}</h1><p class="sub">${esc(result.weather)} conditions · ${result.incidents} ${result.incidents === 1 ? 'incident' : 'incidents'} · ${result.penalties.length} ${result.penalties.length === 1 ? 'penalty' : 'penalties'} · ${esc(result.country)}</p></div>
        <button class="btn ghost" data-action="results-back">← Headquarters</button>
      </div>

      ${
        winnerDriver
          ? `<div class="result-hero">
              <div class="pos">P1</div>
              <div class="who"><div class="tiny muted">WINNER</div><h2>${esc(winnerDriver.name)}</h2><div class="small muted">${esc(getTeam(w, winner.teamId).name)} · ${winner.time != null ? formatLapTime(winner.time * 1000) : ''}</div></div>
              <div class="spacer"></div>
              <div class="row">
                <span class="badge teal">+${winner.points} PTS</span>
                ${result.fastestLapDriverId ? `<span class="badge">Fastest lap · ${esc(getDriver(w, result.fastestLapDriverId).name)}</span>` : ''}
                <span class="badge">Pole · ${result.poleDriverId ? esc(getDriver(w, result.poleDriverId).name) : '—'}</span>
              </div>
            </div>`
          : ''
      }

      <div class="grid cols-2 mt-16" style="align-items:start">
        <div class="panel">
          <div class="panel-head"><h3>Classification</h3><span class="tiny dim">${result.classification.length} CARS</span></div>
          <div class="panel-body" style="padding:0">
            <div class="table-wrap"><table class="table">
              <thead><tr><th>P</th><th>Driver</th><th>Team</th><th>Gap</th><th>Stops</th><th class="right">Pts</th></tr></thead>
              <tbody>
                ${result.classification
                  .map(
                    (c) => `<tr class="${c.status === 'DSQ' ? 'dsq' : c.position <= 3 ? 'podium' : ''}">
                      <td class="pos">${c.position}</td>
                      <td><b>${esc(getDriver(w, c.driverId).name)}</b> ${c.fastestLap ? '<span class="badge pink">FL</span>' : ''}${c.penaltySeconds ? ` <span class="badge red">+${c.penaltySeconds}s</span>` : ''}</td>
                      <td class="muted">${esc(getTeam(w, c.teamId).short)}</td>
                      <td class="mono">${esc(c.status === 'Finished' ? c.gap : c.status)}</td>
                      <td class="mono">${c.stops}</td>
                      <td class="pts">${c.points}</td>
                    </tr>`,
                  )
                  .join('')}
              </tbody>
            </table></div>
          </div>
        </div>

        <div class="stack">
          <div class="panel">
            <div class="panel-head"><h3>Race Control summary</h3></div>
            <div class="panel-body small muted">
              ${result.penalties.length ? `<ul class="help-body" style="font-size:12px;padding-left:16px">${result.penalties.map((p) => `<li>${esc(p)}</li>`).join('')}</ul>` : '<p>No penalties were issued during this session.</p>'}
              <div class="tiny dim mt-8">Penalties issued during a session are applied to the classification. Investigations opened from Race Control can be completed in the Cases screen.</div>
            </div>
          </div>
          <div class="panel">
            <div class="panel-head"><h3>Championship after the race</h3><button class="btn ghost small" data-action="nav" data-id="champ">Standings</button></div>
            <div class="panel-body" style="padding:0">
              <table class="table">
                <tbody>
                  ${computeStandings(w)
                    .slice(0, 6)
                    .map(
                      (r) => `<tr><td class="pos">${r.position}</td><td><span class="team-dot" style="background:${r.color}"></span>${esc(r.name)}</td><td class="pts">${r.points}</td></tr>`,
                    )
                    .join('')}
                </tbody>
              </table>
            </div>
          </div>
          <div class="row">
            <button class="btn primary" data-action="${w.seasonComplete ? 'season-review' : 'results-next'}">${w.seasonComplete ? 'Season review →' : 'Next race →'}</button>
            <button class="btn ghost" data-action="results-back">Back to HQ</button>
          </div>
        </div>
      </div>
    `;
  }

  private renderSeason(): string {
    const w = this.world!;
    const standings = computeStandings(w);
    const teamStandings = computeTeamStandings(w);
    // Only this season's archive counts. Without one, the live standings are the season.
    const archive = w.archive.find((a) => a.year === w.year) ?? null;
    if (!w.seasonComplete) {
      return `<div class="page-head"><div><div class="eyebrow">Season</div><h1>Season still running</h1><p class="sub">Complete all rounds to open the season review.</p></div><button class="btn ghost" data-action="nav" data-id="hq">← HQ</button></div>`;
    }
    const driverRows = archive
      ? archive.driverStandings
      : standings.map((s) => ({ driverId: s.driverId, name: s.name, teamId: s.teamId, points: s.points, wins: s.wins }));
    const teamRows = archive
      ? archive.teamStandings
      : teamStandings.map((t) => ({ teamId: t.teamId, name: t.name, points: t.points, wins: t.wins }));
    const champion = driverRows[0] ? getDriver(w, driverRows[0].driverId) : null;
    const championTeam = teamRows[0] ? getTeam(w, teamRows[0].teamId) : null;
    const deductions = archive?.deductions ?? w.pointDeductions ?? {};
    const decisions = archive ? archive.fiaDecisions : w.decisions.filter((d) => d.year === w.year).length;
    const regChanges = archive ? archive.regulationChanges : w.regulationHistory.filter((r) => r.year === w.year).length;
    const summary = archive
      ? archive.summary
      : champion && championTeam
        ? `${worldChampionLine(champion.name, championTeam.name, w.year)}`
        : 'The championship is complete. Open the next season to continue your presidency.';
    return `
      <div class="page-head">
        <div><div class="eyebrow">Season review · ${archive?.year ?? w.year}</div><h1>${champion ? `${esc(champion.name)} is World Champion` : 'Season complete'}</h1><p class="sub">${esc(summary)}</p></div>
        <button class="btn ghost" data-action="nav" data-id="hq">← HQ</button>
      </div>

      <div class="grid cols-2" style="align-items:start">
        <div class="panel">
          <div class="panel-head"><h3>Final drivers' standings</h3></div>
          <div class="panel-body" style="padding:0">
            <table class="table">
              <thead><tr><th>P</th><th>Driver</th><th>Team</th><th>Wins</th><th class="right">Points</th></tr></thead>
              <tbody>
                ${driverRows
                  .map(
                    (s, i) => `<tr class="${i < 3 ? 'podium' : ''}">
                      <td class="pos">${i + 1}</td>
                      <td><span class="team-dot" style="background:${getTeam(w, s.teamId)?.color ?? '#555'}"></span><b>${esc(s.name)}</b></td>
                      <td class="muted">${esc(getTeam(w, s.teamId)?.name ?? '')}</td>
                      <td class="mono">${s.wins}</td>
                      <td class="pts">${s.points}${(deductions[s.driverId] ?? 0) > 0 ? ` <span class="badge red">−${deductions[s.driverId]}</span>` : ''}</td>
                    </tr>`,
                  )
                  .join('')}
              </tbody>
            </table>
          </div>
        </div>
        <div class="stack">
          <div class="panel accent">
            <div class="panel-head"><h3>Your presidency</h3><span class="badge red">${w.year}</span></div>
            <div class="panel-body">
              <div class="grid cols-2" style="gap:10px">
                <div><div class="tiny dim">REPUTATION</div><div class="legend-line" style="border:0;padding:0"><b>${Math.round(w.reputation)}/100</b></div></div>
                <div><div class="tiny dim">PUBLIC OPINION</div><div class="legend-line" style="border:0;padding:0"><b>${Math.round(w.publicOpinion)}/100</b></div></div>
                <div><div class="tiny dim">DECISIONS</div><div class="legend-line" style="border:0;padding:0"><b>${decisions}</b></div></div>
                <div><div class="tiny dim">RULE CHANGES</div><div class="legend-line" style="border:0;padding:0"><b>${regChanges}</b></div></div>
              </div>
              <p class="small muted mt-16">${esc(worldHealth(w))}</p>
              <button class="btn primary block mt-16" data-action="advance-season">Start ${w.year + 1} season →</button>
              <div class="tiny dim mt-8">The next season applies driver market moves, retirements, rookies, team development and regulation effects. Nothing is reset.</div>
            </div>
          </div>
          <div class="panel">
            <div class="panel-head"><h3>Constructors</h3></div>
            <div class="panel-body" style="padding:0">
              <table class="table">
                <tbody>
                  ${teamRows
                    .map(
                      (s, i) => `<tr><td class="pos">${i + 1}</td><td><span class="team-dot" style="background:${getTeam(w, s.teamId)?.color ?? '#555'}"></span>${esc(s.name)}</td><td class="pts">${s.points}</td></tr>`,
                    )
                    .join('')}
                </tbody>
              </table>
            </div>
          </div>
          <div class="panel">
            <div class="panel-head"><h3>Season runners-up</h3></div>
            <div class="panel-body">
              ${driverRows
                .slice(1, 4)
                .map((s) => {
                  const team = getTeam(w, s.teamId);
                  return `<div class="legend-line"><span>${esc(s.name)} <span class="dim tiny">${esc(team?.name ?? '')}</span></span><span class="val">${s.points}</span></div>`;
                })
                .join('')}
            </div>
          </div>
        </div>
      </div>
    `;
  }

  /* ---------------------------------------------------------------- */
  /* Stewards                                                         */
  /* ---------------------------------------------------------------- */

  private renderStewards(): string {
    const w = this.world!;
    const tabs: { id: StewardTab; label: string }[] = [
      { id: 'calls', label: 'My calls' },
      { id: 'incidents', label: `Incidents${pendingForPlayer(w).length ? ` ${pendingForPlayer(w).length}` : ''}` },
      { id: 'evidence', label: 'Evidence' },
      { id: 'hearings', label: 'Hearings' },
      { id: 'decisions', label: `Decisions ${w.stewardDept.documents.length}` },
      { id: 'agents', label: 'Agents' },
      { id: 'career', label: 'Career' },
    ];
    const bar = `<div class="chips" style="margin-bottom:14px">${tabs
      .map((t) => `<button class="chip ${this.stewardTab === t.id ? 'active' : ''}" data-action="steward-tab" data-id="${t.id}">${esc(t.label)}</button>`)
      .join('')}</div>`;
    let body = '';
    if (this.stewardTab === 'calls') body = this.renderStewardCalls();
    else if (this.stewardTab === 'incidents') body = this.renderStewardIncidents();
    else if (this.stewardTab === 'evidence') body = this.renderStewardEvidence();
    else if (this.stewardTab === 'hearings') body = this.renderStewardHearings();
    else if (this.stewardTab === 'decisions') body = this.renderStewardDecisions();
    else if (this.stewardTab === 'agents') body = this.renderStewardAgents();
    else body = this.renderStewardCareer();
    return `${bar}${body}`;
  }

  private selectedDeptIncident(): DeptIncident | null {
    const w = this.world!;
    const list = w.stewardDept.incidents;
    return list.find((i) => i.id === this.deptIncident) ?? list.find((i) => i.status === 'awaiting-player') ?? list[0] ?? null;
  }

  private renderStewardIncidents(): string {
    const w = this.world!;
    const dept = w.stewardDept;
    const list = dept.incidents.slice(0, 40);
    const selected = this.selectedDeptIncident();
    const penaltyBtn = (inc: DeptIncident, p: DeptPenalty, label: string, tone: string) =>
      `<button class="btn small ${tone}" data-action="dept-decide" data-id="${inc.id}" data-penalty="${p}">${esc(label)}</button>`;
    return `
      <div class="page-head">
        <div>
          <div class="eyebrow">Stewarding department</div>
          <h1>Investigations</h1>
          <p class="sub">Every race incident enters the department pipeline. Agents collect the evidence and prepare the case. ${roleDecides(dept.career.role) ? 'You hold a steward role, so you make the call.' : 'The department decides on its own.'}</p>
        </div>
        <div class="row wrap"><span class="badge teal">${dept.stats.incidents} incidents</span><span class="badge yellow">${pendingForPlayer(w).length} waiting</span><span class="badge green">${dept.stats.published} published</span></div>
      </div>
      <div class="grid cols-2" style="align-items:start">
        <div class="panel">
          <div class="panel-head"><h3>Case queue</h3><span class="tiny dim">THIS SEASON</span></div>
          <div class="panel-body">
            ${list.length ? list.map((i) => {
              const d = getDriver(w, i.driverId);
              const tone = i.status === 'awaiting-player' ? 'yellow' : i.status === 'decided' ? 'green' : 'blue';
              return `<button class="fin-row" style="width:100%;text-align:left;background:none;border:0;color:inherit" data-action="steward-incident" data-id="${i.id}">
                <div class="row between wrap"><b class="small">${esc(d.name)}</b><span class="badge ${tone}">${esc(i.status === 'awaiting-player' ? 'YOUR CALL' : i.status.toUpperCase())}</span></div>
                <div class="tiny dim">R${i.round} · LAP ${i.lap} · ${esc(OFFENCE_LABEL[i.offence])} · ${esc(i.severity)}</div>
              </button>`;
            }).join('') : '<div class="empty">No incident yet. Run a race and the department goes to work.</div>'}
          </div>
        </div>
        <div class="panel">
          <div class="panel-head"><h3>${selected ? 'Case detail' : 'Case detail'}</h3>${selected ? `<span class="badge ${selected.status === 'decided' ? 'green' : 'yellow'}">${esc(selected.status.toUpperCase())}</span>` : ''}</div>
          <div class="panel-body">
            ${selected ? `
              <div class="small"><b>${esc(OFFENCE_LABEL[selected.offence])}</b> · ${esc(selected.grandPrix)} · Round ${selected.round} · lap ${selected.lap}</div>
              <p class="small muted mt-8">${esc(selected.description)}</p>
              <div class="fin-line"><span>Driver</span><span class="val">${esc(getDriver(w, selected.driverId).name)}</span></div>
              <div class="fin-line"><span>Assigned</span><span class="val">${esc(selected.assignedTo)}</span></div>
              <div class="fin-line"><span>Race Control</span><span class="val">${selected.reportedToRaceControl ? 'Notified' : 'Not notified'}</span></div>
              <div class="fin-line"><span>Recommended call</span><span class="val">${esc(PENALTY_TEXT[selected.recommended])}</span></div>
              <div class="tiny dim mt-8">${selected.regulations.map((x) => esc(x)).join('<br>')}</div>
              <div class="tiny mt-8">${selected.findings.map((x) => esc(x)).join('<br>')}</div>
              ${selected.penalty ? `<div class="panel-body mt-8" style="padding:8px 0"><b class="small">Decision: ${esc(PENALTY_TEXT[selected.penalty])}</b><div class="tiny dim">${esc(selected.decisionText)}</div></div>` : ''}
              ${selected.status === 'awaiting-player' ? `<div class="tiny dim mt-8">The department has prepared the evidence. Make the call:</div>
                <div class="row wrap" style="gap:6px;margin-top:6px">
                  ${penaltyBtn(selected, 'nfa', 'No further action', 'ghost')}
                  ${penaltyBtn(selected, 'warning', 'Warning', 'ghost')}
                  ${penaltyBtn(selected, 'reprimand', 'Reprimand', 'ghost')}
                  ${penaltyBtn(selected, '5s', '5 seconds', 'ghost')}
                  ${penaltyBtn(selected, '10s', '10 seconds', 'ghost')}
                  ${penaltyBtn(selected, 'drive-through', 'Drive-through', 'ghost')}
                  ${penaltyBtn(selected, 'grid-drop', 'Grid drop', 'ghost')}
                  ${penaltyBtn(selected, 'points', 'Points deduction', 'danger')}
                  ${penaltyBtn(selected, 'dsq', 'Disqualify', 'danger')}
                </div>` : ''}
            ` : '<div class="empty">Select a case.</div>'}
          </div>
        </div>
      </div>`;
  }

  private renderStewardEvidence(): string {
    const w = this.world!;
    const inc = this.selectedDeptIncident();
    if (!inc) return '<div class="panel mt-16"><div class="panel-body"><div class="empty">No evidence yet. Run a race first.</div></div></div>';
    const available = inc.evidence.filter((e) => e.available).length;
    return `
      <div class="page-head">
        <div><div class="eyebrow">Evidence room</div><h1>${esc(OFFENCE_LABEL[inc.offence])}</h1><p class="sub">${esc(getDriver(w, inc.driverId).name)} · ${esc(inc.grandPrix)} · lap ${inc.lap}</p></div>
        <div class="row wrap"><span class="badge green">${available} AVAILABLE</span><span class="badge red">${inc.evidence.length - available} MISSING</span></div>
      </div>
      <div class="panel"><div class="panel-body">
        ${inc.evidence.map((e) => `<div class="fin-row">
          <div class="row between wrap"><b class="small">${esc(e.label)}</b><span class="badge ${e.available ? 'green' : 'red'}">${e.available ? 'AVAILABLE' : 'NOT AVAILABLE'}</span></div>
          <div class="tiny dim">${esc(e.detail)}</div>
        </div>`).join('')}
        <div class="tiny dim mt-8">Evidence is read from the race data. A source that is not available is recorded as a limitation, never invented.</div>
      </div></div>`;
  }

  private renderStewardHearings(): string {
    const w = this.world!;
    const hearings = w.stewardDept.incidents.filter((i) => i.hearing).slice(0, 20);
    return `
      <div class="page-head"><div><div class="eyebrow">Hearing room</div><h1>Driver hearings</h1><p class="sub">Drivers receive a summons. The team principal attends. The panel asks questions and records the answers.</p></div><span class="badge teal">${w.stewardDept.stats.hearings} HELD</span></div>
      ${hearings.length ? hearings.map((i) => {
        const h = i.hearing!;
        const d = getDriver(w, i.driverId);
        return `<div class="panel mt-16"><div class="panel-head"><h3>${esc(d.name)} · ${esc(OFFENCE_LABEL[i.offence])}</h3><span class="badge ${i.status === 'decided' ? 'green' : 'yellow'}">${esc(i.status.toUpperCase())}</span></div>
          <div class="panel-body">
            <div class="tiny dim">${esc(h.attendees.join(' · '))}</div>
            <div class="tiny dim mt-8">DRIVER STATEMENT</div>
            <div class="tiny">${esc(h.driverStatement)}</div>
            <div class="tiny dim mt-8">TEAM STATEMENT</div>
            <div class="tiny">${esc(h.teamStatement)}</div>
            <div class="tiny mt-8">${h.questions.map((q) => esc(q)).join('<br>')}</div>
            ${i.penalty ? `<div class="tiny dim mt-8">Decision: ${esc(PENALTY_TEXT[i.penalty])}</div>` : ''}
          </div></div>`;
      }).join('') : '<div class="panel mt-16"><div class="panel-body"><div class="empty">No hearing has been held yet.</div></div></div>'}`;
  }

  private renderStewardDecisions(): string {
    const w = this.world!;
    const docs = w.stewardDept.documents.slice(0, 30);
    return `
      <div class="page-head"><div><div class="eyebrow">Official documents</div><h1>Decisions</h1><p class="sub">Every decision is published as an FIA document with the evidence, the regulations and the findings.</p></div><span class="badge teal">${w.stewardDept.documents.length} DOCUMENTS</span></div>
      ${docs.length ? docs.map((doc) => `<details class="panel mt-16"><summary style="padding:12px 14px;cursor:pointer">
        <div class="row between wrap"><b class="small">${esc(doc.number)}</b><span class="badge ${doc.penalty.toLowerCase().includes('no further') ? 'blue' : 'red'}">${esc(doc.penalty)}</span></div>
        <div class="tiny dim">${esc(doc.grandPrix)} · ${esc(doc.driver)} (${esc(doc.team)}) · R${doc.round}</div>
      </summary>
      <div class="panel-body" style="border-top:1px solid var(--line)">
        <div class="fin-line"><span>Session</span><span class="val">${esc(doc.session)}</span></div>
        <div class="tiny dim mt-8">INCIDENT</div>
        <div class="tiny">${esc(doc.incident)}</div>
        <div class="tiny dim mt-8">EVIDENCE REVIEWED</div>
        ${doc.evidenceReviewed.map((x) => `<div class="tiny">${esc(x)}</div>`).join('')}
        ${doc.evidenceLimits.length ? `<div class="tiny dim mt-8">LIMITATIONS</div>${doc.evidenceLimits.map((x) => `<div class="tiny" style="color:var(--yellow)">${esc(x)}</div>`).join('')}` : ''}
        <div class="tiny dim mt-8">REGULATIONS</div>
        ${doc.regulations.map((x) => `<div class="tiny">${esc(x)}</div>`).join('')}
        <div class="tiny dim mt-8">FINDINGS</div>
        ${doc.findings.map((x) => `<div class="tiny">${esc(x)}</div>`).join('')}
        <div class="tiny dim mt-8">DECISION</div>
        <div class="small">${esc(doc.decision)}</div>
        <div class="tiny dim mt-8">Decided by ${esc(doc.decidedBy)} · ${new Date(doc.at).toLocaleString()}</div>
      </div></details>`).join('') : '<div class="panel mt-16"><div class="panel-body"><div class="empty">No decision document yet.</div></div></div>'}`;
  }

  private renderStewardAgents(): string {
    const w = this.world!;
    return `
      <div class="page-head"><div><div class="eyebrow">Department roster</div><h1>Agents</h1><p class="sub">Each agent has one job, a rank, an authority and a record. Tap a card to read the activity history. Every fifth case records a review and updates the agent's merit.</p></div><span class="badge teal">${w.stewardDept.agents.length} AGENTS</span></div>
      ${w.stewardDept.agents.map((a) => `<details class="panel mt-16"><summary style="padding:12px 14px;cursor:pointer">
        <div class="row between wrap"><b class="small">${esc(a.name)}</b><span class="badge ${a.cases ? 'green' : ''}">${a.cases} CASES</span></div>
        <div class="tiny dim">${esc(a.role)} · ${esc(a.rank)} · skill ${a.skill} · review ${agentReview(a)}</div>
      </summary>
      <div class="panel-body" style="border-top:1px solid var(--line)">
        <div class="tiny muted">${esc(a.authority)}</div>
        ${a.focus.length ? `<div class="tiny dim mt-8">Focus: ${a.focus.map((f) => esc(OFFENCE_LABEL[f])).join(', ')}</div>` : ''}
        <div class="row wrap mt-8" style="gap:6px"><span class="badge">${a.signed} signed</span><span class="badge">${a.reviews} reviews</span><span class="badge">merit ${a.merit}</span></div>
        ${a.history.length ? `<div class="tiny dim mt-8">ACTIVITY</div>${a.history.slice(0, 5).map((h) => `<div class="tiny">${esc(h.text)} <span class="dim">(${h.year} R${h.round})</span></div>`).join('')}` : '<div class="tiny dim mt-8">No activity yet.</div>'}
      </div></details>`).join('')}`;
  }

  private renderStewardCareer(): string {
    const w = this.world!;
    const c = w.stewardDept.career;
    return `
      <div class="page-head"><div><div class="eyebrow">Career</div><h1>${esc(c.role)}</h1><p class="sub">Rank: ${esc(c.rank)}. ${roleDecides(c.role) ? 'You are the referee. The agents prepare every case, and you make the call.' : 'The department runs the races on its own, and you oversee the sport.'}</p></div><span class="badge teal">REP ${Math.round(c.reputation)}</span></div>
      <div class="stat-strip">
        <div class="stat"><div class="label">Decisions</div><div class="value">${c.decided}</div><div class="trend">In this career</div></div>
        <div class="stat green"><div class="label">Documents</div><div class="value">${w.stewardDept.stats.published}</div><div class="trend">Published by the department</div></div>
        <div class="stat yellow"><div class="label">Hearings</div><div class="value">${w.stewardDept.stats.hearings}</div><div class="trend">Driver and team hearings</div></div>
      </div>
      <div class="panel mt-16"><div class="panel-head"><h3>Take a role</h3><span class="tiny dim">THE PLAYER CHOOSES</span></div><div class="panel-body">
        <div class="row wrap" style="gap:6px">${CAREER_ROLES.map((r) => `<button class="btn small ${r === c.role ? 'primary' : 'ghost'}" data-action="career-role" data-id="${esc(r)}">${esc(r)}</button>`).join('')}</div>
        <div class="tiny dim mt-8">In the Steward, Chief Steward and Race Director roles the player makes the call. In the other roles the AI department decides.</div>
      </div></div>
      <div class="panel mt-16"><div class="panel-head"><h3>Performance reviews</h3><span class="tiny dim">EVERY 5 DECISIONS</span></div><div class="panel-body">
        ${c.reviews.length ? c.reviews.map((r) => `<div class="fin-row"><div class="row between wrap"><b class="small">${r.year} · Round ${r.round}</b><span class="badge ${r.score >= 75 ? 'green' : r.score >= 55 ? 'yellow' : 'red'}">${r.score}/100</span></div><div class="tiny dim">${esc(r.note)}</div></div>`).join('') : '<div class="empty">No review yet. Publish 5 decisions.</div>'}
      </div></div>`;
  }

  private renderStewardCalls(): string {
    const w = this.world!;
    const st = w.steward;
    const total = st.correct + st.wrong;
    const accuracy = total ? Math.max(0, Math.min(100, Math.round((st.correct / total) * 100))) : 0;
    const seasonLog = st.decisions.filter((d) => d.year === w.year);
    const repeat = repeatOffenders(w);
    const inconsistent = inaccurateCalls(w);
    const accuracyTone = accuracy >= 80 ? 'green' : accuracy >= 60 ? 'yellow' : 'red';
    const logRow = (d: (typeof st.decisions)[number]) => {
      const d1 = getDriver(w, d.culpritId);
      const team = getTeam(w, d1.teamId);
      const tone = d.verdict === 'correct' ? 'green' : d.verdict === 'wrong' ? 'red' : 'blue';
      const callLabel = d.call === 'penalty' ? d.penalty ? PENALTY_LABELS[d.penalty] : 'Penalty' : d.call === 'investigate' ? 'Investigated' : 'Let it go';
      return `<div class="stew-log-row">
        <div class="row between wrap" style="gap:6px">
          <div class="row" style="gap:6px;min-width:0"><span class="badge ${tone}">${d.verdict.toUpperCase()}</span><span class="team-dot" style="background:${team.color}"></span><b class="small">${esc(d1.name)}</b></div>
          <span class="tiny dim">${d.year} · R${d.round} · LAP ${d.lap}</span>
        </div>
        <div class="tiny" style="margin-top:3px">${esc(RULEBOOK.find((r) => r.id === d.offence)?.name ?? d.offence)} → <b>${esc(callLabel)}</b></div>
        <div class="tiny dim" style="margin-top:2px">${esc(d.result)}</div>
        <div class="row wrap" style="gap:5px;margin-top:4px">
          ${d.inconsistent ? '<span class="badge yellow">INCONSISTENT</span>' : ''}
          ${d.repeat >= 3 ? `<span class="badge red">REPEAT OFFENDER ×${d.repeat}</span>` : ''}
          ${d.appeal !== 'none' ? `<span class="badge ${d.appeal === 'upheld' ? 'red' : 'blue'}">APPEAL ${d.appeal.toUpperCase()}</span>` : ''}
          ${d.verdict === 'wrong' ? `<span class="tiny dim">Reputation ${d.reputationDelta.toFixed(1)}</span>` : ''}
        </div>
      </div>`;
    };
    return `
      <div class="page-head">
        <div>
          <div class="eyebrow">Stewards' office</div>
          <h1>Your season of calls</h1>
          <p class="sub">You are the referee. Every call is scored against the rulebook. Wrong calls cost reputation and the teams complain.</p>
        </div>
        <div class="row wrap">
          <button class="btn ghost" data-action="nav" data-id="rulebook">Read the rulebook</button>
          <button class="btn ghost small" data-action="nav" data-id="hq">HQ</button>
        </div>
      </div>

      <div class="stat-strip">
        <div class="stat"><div class="label">Calls made</div><div class="value">${total}</div><div class="trend">${st.decisions.filter((d) => d.verdict === 'deferred' && d.year === w.year).length} under investigation</div></div>
        <div class="stat green"><div class="label">Correct</div><div class="value">${st.correct}</div><div class="trend">Match the rulebook</div></div>
        <div class="stat" style="--accent:var(--red)"><div class="label">Wrong</div><div class="value">${st.wrong}</div><div class="trend">${st.streak} in a row</div></div>
        <div class="stat ${accuracyTone}"><div class="label">Accuracy</div><div class="value">${accuracy}<small>%</small></div><div class="trend">${accuracy >= 80 ? 'Respected' : accuracy >= 60 ? 'Mixed' : 'Under fire'}</div></div>
        <div class="stat yellow"><div class="label">Pressure</div><div class="value">${Math.round(st.pressure)}<small>/100</small></div><div class="trend">${st.complaints} team complaints</div></div>
      </div>

      ${
        st.pressure >= 60 || st.streak >= 3
          ? `<div class="panel accent" style="margin-bottom:14px"><div class="panel-body">
              <h2 style="font-size:16px">The paddock is unhappy</h2>
              <p class="small muted">Teams and the press question your calls. ${st.streak >= 3 ? 'Three wrong calls in a row.' : ''} Read the rulebook and keep the same penalty for the same offence.</p>
            </div></div>`
          : ''
      }

      <div class="grid cols-2" style="align-items:start">
        <div class="stack">
          <div class="panel">
            <div class="panel-head"><h3>Repeat offenders</h3><span class="tiny dim">THIS SEASON</span></div>
            <div class="panel-body">
              ${
                repeat.length
                  ? repeat
                      .map(
                        (r) => `<div class="row between stew-line"><span><b>${esc(r.name)}</b> <span class="tiny dim">${esc(r.teamName)}</span></span><span class="badge ${r.count >= 3 ? 'red' : 'yellow'}">${r.count} penalties</span></div>`,
                      )
                      .join('')
                  : '<div class="empty">No repeat offenders yet.</div>'
              }
            </div>
          </div>
          <div class="panel">
            <div class="panel-head"><h3>Consistency check</h3><span class="badge ${inconsistent.length ? 'yellow' : 'green'}">${inconsistent.length} flagged</span></div>
            <div class="panel-body">
              ${
                inconsistent.length
                  ? inconsistent
                      .slice(0, 8)
                      .map(
                        (d) => `<div class="stew-line"><b class="small">${esc(RULEBOOK.find((r) => r.id === d.offence)?.name ?? d.offence)}</b> <span class="tiny dim">${esc(getDriver(w, d.culpritId).name)} · ${esc(d.penalty ? PENALTY_LABELS[d.penalty] : 'No penalty')} · R${d.round}</span></div>`,
                      )
                      .join('') + '<div class="tiny dim mt-8">The same offence received a different penalty. Teams call this inconsistent.</div>'
                  : '<div class="empty">The same offence has received the same penalty. The teams are satisfied.</div>'
              }
            </div>
          </div>
          <div class="panel">
            <div class="panel-head"><h3>Usual penalty</h3><span class="tiny dim">QUICK REFERENCE</span></div>
            <div class="panel-body">
              ${RULEBOOK.map(
                (r) => `<div class="row between stew-line"><span class="small">${esc(r.name)}</span><span class="badge teal">${esc(PENALTY_LABELS[r.usual])}</span></div>`,
              ).join('')}
            </div>
          </div>
        </div>

        <div class="panel">
          <div class="panel-head"><h3>Season log</h3><span class="tiny dim">${seasonLog.length} THIS YEAR · ${st.decisions.length} TOTAL</span></div>
          <div class="panel-body" style="max-height:640px;overflow-y:auto">
            ${seasonLog.length ? seasonLog.slice(0, 60).map(logRow).join('') : '<div class="empty">No incidents yet. Enter Race Control to referee a race.</div>'}
          </div>
        </div>
      </div>
    `;
  }

  private renderRulebook(): string {
    return `
      <div class="page-head">
        <div>
          <div class="eyebrow">Stewards' rulebook</div>
          <h1>Offences and usual penalties</h1>
          <p class="sub">Read this before you referee. A call that matches the usual penalty is scored correct. Keep the same penalty for the same offence.</p>
          <p class="sub">${esc(RULEBOOK_MODEL_NOTE)} Every referee review starts from a real race incident.</p>
        </div>
        <div class="row wrap">
          <button class="btn ghost" data-action="nav" data-id="stewards">Your season log</button>
          <button class="btn ghost small" data-action="nav" data-id="hq">HQ</button>
        </div>
      </div>
      <div class="grid cols-2" style="align-items:start">
        ${RULEBOOK.map(
          (r) => `<div class="panel">
            <div class="panel-head"><h3>${esc(r.name)}</h3><span class="badge teal">${esc(PENALTY_LABELS[r.usual])}</span></div>
            <div class="panel-body">
              <p class="small" style="margin:0 0 8px">${esc(r.rule)}</p>
              <div class="tiny dim">${esc(r.hint)}</div>
              <div class="tiny ${r.live ? 'teal-text' : 'dim'}" style="margin-top:4px">${esc(r.liveNote)}</div>
              <div class="row wrap mt-8" style="gap:5px">
                <span class="tiny dim">Also fair:</span>
                ${r.reasonable.map((p) => `<span class="badge">${esc(PENALTY_LABELS[p])}</span>`).join('')}
                ${r.letGoOk ? '<span class="badge green">Letting it go is fair</span>' : '<span class="badge red">Must be penalised</span>'}
                ${r.harsh.length ? `<span class="badge red wrap-badge">Severe cases only: ${r.harsh.map((p) => esc(PENALTY_LABELS[p])).join(', ')}</span>` : ''}
              </div>
            </div>
          </div>`,
        ).join('')}
      </div>
      <div class="panel mt-16">
        <div class="panel-head"><h3>Money and contracts</h3><span class="badge teal">FINANCE</span></div>
        <div class="panel-body help-body">
          <p>The Finance department keeps the FIA solvent. Open it from the Headquarters screen.</p>
          <ul>
            <li><b>Income:</b> team entry fees, the broadcast share, sponsorship and fines. Broadcast money rises with reputation. Sponsorship rises with public opinion.</li>
            <li><b>Costs:</b> FIA salaries, travel and development. One round is billed when a weekend starts.</li>
            <li><b>Budget plan:</b> you set the staff, travel and development lines each season. The staff line must cover the salary bill. A travel line under $6M costs reputation. The development line buys cost cap audits, one per $8M.</li>
            <li><b>Prize money:</b> half of the broadcast income. It leaves the FIA at the season end and goes to the teams by position and prize share.</li>
            <li><b>Commercial agreements:</b> each team has an entry fee, a prize share and a cost cap level. The cap level follows the Team Budget Cap regulation.</li>
            <li><b>Cost cap audit:</b> a team over its cap level becomes a real investigation. The panel may fine the team (twice the overage), deduct points (${pointsForOverage(1)} points for each $1.0M over) or disqualify its cars from the round.</li>
            <li><b>Contracts:</b> every driver and every FIA staff member has a contract with a length, a value, a performance target and an exit clause. The FIA enforces the limits (${this.world?.finance.limits.maxSeasons ?? 3} seasons and $${(this.world?.finance.limits.maxValue ?? 12).toFixed(1)}M). A contract over a limit becomes an investigation under Procedural.</li>
            <li><b>Staff contracts:</b> you may renew one for 25% of its value, or release it and pay the exit clause. The FIA does not sign drivers.</li>
          </ul>
        </div>
      </div>
      <div class="panel mt-16"><div class="panel-body row between wrap">
        <span class="small muted">During a race, an incident panel pauses the race. Let it go, investigate, or give a penalty. Your call shows on the timing tower at once.</span>
        <button class="btn ghost small" data-action="nav" data-id="stewards">Season log</button>
      </div></div>
    `;
  }

  /* ---------------------------------------------------------------- */
  /* FIA roles and departments (Part 23)                              */
  /* ---------------------------------------------------------------- */

  private renderRoleItem(t: RoleTaskItem, role: FiaRoleId): string {
    const btns: string[] = [];
    const inc = t.incidentId ? esc(t.incidentId) : '';
    if (t.action === 'president.approve') {
      btns.push(`<button class="btn small primary" data-action="role-approve" data-id="${esc(t.approvalId ?? '')}">Approve</button>`);
      btns.push(`<button class="btn small ghost" data-action="role-reject" data-id="${esc(t.approvalId ?? '')}">Reject</button>`);
    } else if (t.action === 'steward.decide') {
      const rec = t.penalty ?? 'nfa';
      if (role === 'steward') {
        btns.push(`<button class="btn small" data-action="role-task" data-id="steward.investigate" data-inc="${inc}">Investigate</button>`);
        btns.push(`<button class="btn small" data-action="role-task" data-id="steward.review-replay" data-inc="${inc}">Review replay</button>`);
        btns.push(`<button class="btn small" data-action="role-task" data-id="steward.recommend" data-inc="${inc}">Recommend</button>`);
      } else {
        btns.push(`<button class="btn small" data-action="role-task" data-id="steward.assign" data-inc="${inc}">Assign</button>`);
        btns.push(`<button class="btn small" data-action="role-task" data-id="steward.review" data-inc="${inc}">Consistency review</button>`);
      }
      btns.push(`<button class="btn small primary" data-action="role-decide" data-id="${inc}" data-penalty="${rec}">Rule: ${esc(PENALTY_TEXT[rec])}</button>`);
      btns.push(`<button class="btn small ghost" data-action="role-decide" data-id="${inc}" data-penalty="nfa">No further action</button>`);
    } else if (t.action === 'race.flag') {
      btns.push(`<button class="btn small primary" data-action="role-flag" data-id="restart">Restart behind the Safety Car</button>`);
    } else if (t.action) {
      const label = t.action === 'marshal.flag' ? 'Show local yellow' : t.action === 'comms.publish' ? 'Publish' : t.action === 'race.brief' ? 'Send brief' : t.action === 'marshal.report' || t.action === 'pit.report' ? 'Report' : 'Run';
      btns.push(`<button class="btn small primary" data-action="role-task" data-id="${t.action}"${t.incidentId ? ` data-inc="${esc(t.incidentId)}"` : ''}${t.raceIncidentId ? ` data-race-inc="${esc(t.raceIncidentId)}"` : ''}>${label}</button>`);
    }
    return `<div class="incident-card" style="margin-bottom:8px">
      <div class="row" style="justify-content:space-between;align-items:flex-start">
        <b class="small">${esc(t.title)}</b>
        <span class="badge ${t.kind === 'decision' ? 'yellow' : 'blue'}">${t.kind === 'decision' ? 'Pending decision' : 'Task'}</span>
      </div>
      <div class="tiny muted" style="margin:4px 0 6px">${esc(t.detail)}</div>
      ${btns.length ? `<div class="row wrap" style="gap:5px">${btns.join('')}</div>` : ''}
    </div>`;
  }

  private renderRoles(): string {
    const w = this.world!;
    const role = w.roles.activeRole;
    const db = roleDashboard(w, role);
    const mode = w.roles.mode;
    const race = w.lastRace;
    const roleChips = ROLE_DEFS.map((def) => {
      const unread = unreadCount(w, def.id);
      const pending = db.oversight.find((o) => o.role === def.id)?.pending ?? 0;
      return `<button class="chip ${def.id === role ? 'active' : ''}" data-action="role-switch" data-id="${def.id}">${esc(def.title)}${unread ? ` <span class="badge red">${unread}</span>` : ''}${pending ? ` <span class="badge yellow">${pending}</span>` : ''}</button>`;
    }).join('');

    let controls = '';
    if (role === 'race-director' && race) {
      const sectorSel = `<select id="role-sector"><option value="">Whole track</option><option value="1">Sector 1</option><option value="2">Sector 2</option><option value="3">Sector 3</option></select>`;
      const driverSel = `<select id="role-driver">${race.cars.map((c) => `<option value="${esc(c.driverId)}">${esc(getDriver(w, c.driverId).name)}</option>`).join('')}</select>`;
      controls = `<div class="panel mt-16">
        <div class="panel-head"><h3>Race Director controls</h3><span class="badge ${race.finalized ? '' : 'teal'}">${esc(race.finalized ? 'Session finished' : race.status)}</span></div>
        <div class="panel-body stack">
          <div class="form-row">
            <label class="field"><span>Flag sector (yellow flags only)</span>${sectorSel}</label>
            <div class="row wrap" style="gap:5px">
              <button class="btn small" data-action="role-flag" data-id="yellow">Yellow</button>
              <button class="btn small" data-action="role-flag" data-id="double-yellow">Double yellow</button>
              <button class="btn small" data-action="role-flag" data-id="sc">Safety Car</button>
              <button class="btn small" data-action="role-flag" data-id="vsc">VSC</button>
              <button class="btn small" data-action="role-flag" data-id="red">Red flag</button>
              <button class="btn small" data-action="role-flag" data-id="green">Green</button>
              <button class="btn small" data-action="role-flag" data-id="restart">Restart</button>
            </div>
          </div>
          <div class="row wrap" style="gap:6px">
            <button class="btn small" data-action="role-pit" data-id="${race.pitClosed ? 'open' : 'closed'}">${race.pitClosed ? 'Open pit lane' : 'Close pit lane'}</button>
            <span class="tiny muted">Pit lane: ${race.pitClosed ? 'CLOSED' : 'OPEN'}</span>
          </div>
          <div class="form-row">
            <label class="field"><span>Race-control penalty (live session)</span>${driverSel}</label>
            <div class="row wrap" style="gap:5px">
              ${[['warning', 'Warning'], ['5s', '5s'], ['10s', '10s'], ['drive-through', 'Drive-through'], ['stop-go', 'Stop-go'], ['dsq', 'DSQ']].map(([id, label]) => `<button class="btn small" data-action="role-pen" data-id="${id}">${label}</button>`).join('')}
            </div>
          </div>
        </div>
      </div>`;
    }

    // Shared action buttons: every permission of the role that needs no parameter here.
    const quick = db.permissions.filter((p) => !['steward.decide', 'president.approve', 'president.reject', 'race.flag', 'race.pit-lane', 'race.penalty'].includes(p.id));
    const quickButtons = quick
      .map((p) => `<button class="btn small ghost" data-action="role-task" data-id="${p.id}" title="${esc(p.label)}">${esc(p.id === 'steward.review-replay' ? 'Replay review is done per case' : p.label.length > 46 ? `${p.label.slice(0, 44)}…` : p.label)}</button>`)
      .join('');

    return `
      <div class="page-head">
        <div>
          <div class="eyebrow">Part 23 · Roles and departments</div>
          <h1>FIA roles</h1>
          <p class="sub">Fifteen roles, each with its own job, dashboard and permissions. A role can do only what its permissions allow. Every action and every refusal goes into the action log.</p>
        </div>
        <div class="chips">
          <button class="chip ${mode === 'individual' ? 'active' : ''}" data-action="role-mode" data-id="individual">Individual Role Mode</button>
          <button class="chip ${mode === 'management' ? 'active' : ''}" data-action="role-mode" data-id="management">FIA Management Mode</button>
        </div>
      </div>
      <div class="panel">
        <div class="panel-head"><h3>${mode === 'individual' ? 'Individual Role Mode: pick one role and do its job' : 'FIA Management Mode: run the whole FIA and supervise every department'}</h3><span class="badge teal">15 ROLES</span></div>
        <div class="panel-body stack">
          <div class="chips">${roleChips}</div>
          <p class="tiny muted" style="margin:0">${mode === 'individual'
            ? 'You work in the selected role. Other departments are run by their AI agents. You may switch role at any time: the new role has its own permissions, and earlier decisions, messages and the log are kept.'
            : 'You supervise the whole organisation. Switch into any role to act in it. A role switch never bypasses a permission: each action is checked against the role that holds it.'}</p>
          <div class="row wrap" style="gap:6px">
            <span class="small">Acting as <b>${esc(db.title)}</b> · AI agent <b>${esc(db.agent.name)}</b></span>
            <button class="btn small ghost" data-action="role-run-agents">Run role agents for this round</button>
          </div>
        </div>
      </div>

      ${mode === 'management' ? `<div class="panel mt-16">
        <div class="panel-head"><h3>Organisation overview</h3><span class="badge">${db.oversight.reduce((a, o) => a + o.unread, 0)} unread · ${db.oversight.reduce((a, o) => a + o.pending, 0)} open item(s)</span></div>
        <div class="panel-body stack">
          ${db.oversight.map((o) => `<div class="row wrap" style="justify-content:space-between;gap:6px">
            <span class="small"><b>${esc(o.title)}</b>${o.unread ? ` <span class="badge red">${o.unread} new</span>` : ''}${o.pending ? ` <span class="badge yellow">${o.pending} open</span>` : ''}</span>
            <span class="tiny muted" style="flex:1 1 160px;text-align:right">${esc(o.lastAction.length > 90 ? `${o.lastAction.slice(0, 88)}…` : o.lastAction)}</span>
            <button class="btn small ghost" data-action="role-switch" data-id="${o.role}">Open</button>
          </div>`).join('')}
        </div>
      </div>` : ''}

      <div class="grid cols-2 mt-16" style="align-items:start">
        <div class="stack">
          <div class="panel">
            <div class="panel-head"><h3>${esc(db.title)} — dashboard</h3><span class="badge teal">${esc(db.deptName)}</span></div>
            <div class="panel-body stack">
              <div>
                <div class="tiny dim" style="margin-bottom:4px">RESPONSIBILITIES</div>
                <ul class="small" style="margin:0;padding-left:18px">${db.responsibilities.map((r) => `<li>${esc(r)}</li>`).join('')}</ul>
              </div>
              <div>
                <div class="tiny dim" style="margin-bottom:4px">PERMISSIONS (${db.permissions.length})</div>
                <div class="row wrap" style="gap:4px">${db.permissions.map((p) => `<span class="badge blue wrap-badge">${esc(p.label)}</span>`).join('')}</div>
              </div>
              <div class="tiny muted">AI agent: <b>${esc(db.agent.name)}</b> — ${esc(db.agent.authority)}</div>
            </div>
          </div>

          <div class="panel">
            <div class="panel-head"><h3>Pending decisions</h3><span class="badge ${db.decisions.length ? 'yellow' : ''}">${db.decisions.length}</span></div>
            <div class="panel-body">
              ${db.decisions.length ? db.decisions.map((t) => this.renderRoleItem(t, role)).join('') : '<div class="empty">No decision is waiting for this role.</div>'}
            </div>
          </div>

          <div class="panel">
            <div class="panel-head"><h3>Active tasks</h3><span class="badge ${db.tasks.length ? 'blue' : ''}">${db.tasks.length}</span></div>
            <div class="panel-body">
              ${db.tasks.length ? db.tasks.map((t) => this.renderRoleItem(t, role)).join('') : '<div class="empty">No open task for this role this round.</div>'}
            </div>
          </div>

          ${controls}

          <div class="panel">
            <div class="panel-head"><h3>Role actions</h3><span class="badge">${esc(roleTitleOf(role))}</span></div>
            <div class="panel-body stack">
              <div class="row wrap" style="gap:5px">${quickButtons || '<span class="tiny muted">This role acts through the decisions above.</span>'}</div>
              <div class="tiny muted">Only the permissions of ${esc(db.title)} are shown. An action outside this role is refused and logged.</div>
            </div>
          </div>
        </div>

        <div class="stack">
          <div class="panel">
            <div class="panel-head"><h3>Race information for this role</h3><span class="badge ${race && !race.finalized ? 'teal' : ''}">${race ? `R${race.round}` : 'NO SESSION'}</span></div>
            <div class="panel-body stack">
              ${db.raceInfo.map((line) => `<div class="small">${esc(line)}</div>`).join('')}
            </div>
          </div>

          <div class="panel">
            <div class="panel-head"><h3>Notifications</h3><span class="badge ${db.unread ? 'red' : ''}">${db.unread} unread</span></div>
            <div class="panel-body stack">
              ${db.notifications.length ? db.notifications.map((m) => `<div class="news-item">
                <div class="row" style="justify-content:space-between;gap:6px"><b class="small">${esc(m.subject)}</b><span class="badge ${m.read ? '' : 'red'}">${esc(MESSAGE_KIND_LABEL[m.kind])}</span></div>
                <div class="tiny muted" style="margin:2px 0 4px">From ${esc(roleTitleOf(m.from))} · round ${m.round} · ${esc(w.year)}${m.read ? '' : ' · NEW'}</div>
                <div class="tiny">${esc(m.body)}</div>
              </div>`).join('') : '<div class="empty">No message for this role.</div>'}
            </div>
          </div>

          <div class="panel">
            <div class="panel-head"><h3>Department status</h3><span class="badge">${esc(db.deptName)}</span></div>
            <div class="panel-body stack">
              <div class="small">Head: <b>${esc(db.deptHead)}</b> · staff ${db.deptStaff} · morale ${db.deptMorale}</div>
              <div class="small">Performance: <b>${db.deptPerformance}</b>/100 · budget $${db.deptBudget.toFixed(1)}M</div>
              <div class="meter-row"><div class="meter ${db.deptPerformance < 55 ? 'red' : db.deptPerformance < 75 ? 'yellow' : 'green'}"><span style="width:${db.deptPerformance}%"></span></div><b>${db.deptPerformance}</b></div>
              <div class="tiny dim">Department data comes from the FIA headquarters. Staff and budgets are managed on the HQ screen.</div>
            </div>
          </div>

          <div class="panel">
            <div class="panel-head"><h3>AI agent</h3><span class="badge teal">${esc(db.agent.name)}</span></div>
            <div class="panel-body stack">
              <div class="tiny muted">${esc(db.agent.authority)}</div>
              <div class="small">Actions recorded: ${db.agent.decisions} · refused actions: ${db.agent.refused}</div>
              ${db.agent.history.length ? db.agent.history.map((h) => `<div class="tiny"><span class="dim">R${h.round}</span> ${esc(h.text)}</div>`).join('') : '<div class="tiny dim">No activity yet. The agent works at the end of each race round from the recorded data.</div>'}
            </div>
          </div>

          <div class="panel">
            <div class="panel-head"><h3>Recent actions</h3><span class="badge">${db.recent.length}</span></div>
            <div class="panel-body stack">
              ${db.recent.length ? db.recent.map((l) => `<div class="tiny"><span class="badge ${l.ok ? 'green' : 'red'}">${l.actor === 'ai' ? 'AI' : 'YOU'}</span> <span class="dim">R${l.round}${l.year}</span> ${esc(l.summary)}</div>`).join('') : '<div class="empty">No action recorded for this role yet.</div>'}
            </div>
          </div>
        </div>
      </div>
      <div class="panel mt-16"><div class="panel-body row between wrap">
        <span class="small muted">All ${w.roles.log.length} logged action(s) are kept across role switches. Rules of our own are marked as model rules. Messages quote recorded race, steward, technical and timing data only.</span>
        <button class="btn ghost small" data-action="role-run-agents">Run role agents for this round</button>
      </div></div>
    `;
  }

  /* ---------------------------------------------------------------- */
  /* Help                                                             */
  /* ---------------------------------------------------------------- */

  private renderHelp(): string {
    return `
      <div class="page-head">
        <div><div class="eyebrow">Manual</div><h1>How to govern</h1><p class="sub">You are the FIA President. The teams, drivers, engineers, media and your own departments run themselves. You set the direction and make the calls that only the FIA can make.</p></div>
        <button class="btn ghost" data-action="main-menu">Main menu</button>
      </div>
      <div class="grid cols-2" style="align-items:start">
        <div class="panel">
          <div class="panel-head"><h3>Core loop</h3></div>
          <div class="panel-body help-body">
            <ol style="padding-left:18px;margin:0">
              <li>Open the dashboard and review news, cases and your next race.</li>
              <li>Check the ten departments. Fix weak performance with staff or budget.</li>
              <li>Enter Race Control. Direct flags, investigate incidents and issue penalties.</li>
              <li>Publish the official result. Points, reputation and money update.</li>
              <li>Write regulations when the sport needs change.</li>
              <li>Finish the calendar, review the season and start the next one.</li>
            </ol>
          </div>
        </div>
        <div class="panel">
          <div class="panel-head"><h3>Race Control controls</h3></div>
          <div class="panel-body help-body">
            <p>This is a live 2D race simulation. Cars move around the circuit map. The timing tower shows gaps, tyres, wear, stops and lap times.</p>
            <ul>
              <li><b>Flags:</b> green, yellow, double yellow, VSC, safety car, red.</li>
              <li><b>Restart:</b> resumes a suspended (red) session behind the safety car.</li>
              <li><b>Penalties:</b> pick a driver, then warning, +5s, +10s or disqualification.</li>
              <li><b>Steward incidents:</b> the race pauses. Let it go, investigate, or give a penalty.</li>
              <li><b>Incident feed:</b> open an investigation directly from an incident.</li>
              <li><b>Speed:</b> 1×, 2× or 4×. Pause at any time.</li>
            </ul>
            <div class="tiny dim mt-8">Keyboard: <span class="kbd">G</span> green · <span class="kbd">Y</span> yellow · <span class="kbd">U</span> double yellow · <span class="kbd">V</span> VSC · <span class="kbd">S</span> safety car · <span class="kbd">R</span> red · <span class="kbd">Space</span> pause · <span class="kbd">E</span> end session. A connected gamepad can pause, set flags and change speed.</div>
          </div>
        </div>
        <div class="panel">
          <div class="panel-head"><h3>Departments</h3></div>
          <div class="panel-body help-body">
            <p>Ten departments run the FIA. Each has a head, staff, budget, morale and performance. Performance drives how well the FIA operates: Race Control affects incident handling, Stewards affect appeals, Legal affects decisions, Communications affects public opinion and Finance affects income.</p>
            <ul>
              <li>Hire from a shortlist. Signing fee comes from FIA funds.</li>
              <li>Promote your best people, dismiss weak ones.</li>
              <li>Raise a budget to lift morale and performance, or cut it to save money.</li>
            </ul>
          </div>
        </div>
        <div class="panel">
          <div class="panel-head"><h3>Rules, cases and money</h3></div>
          <div class="panel-body help-body">
            <p>Regulation changes cost reputation. Technical changes reshuffle team performance. Financial changes affect team budgets and public opinion. Safety and penalty rules change race behaviour.</p>
            <p>Investigations contain evidence, official reports, involved cars and an assigned steward. Outcomes include no action, warnings, time penalties, grid penalties, disqualification and fines. Severe decisions can be appealed. All decisions stay in the database.</p>
            <p>FIA funds rise with races and seasons. Staff, severance and department budgets spend them. Reputation is your political capital.</p>
          </div>
        </div>
      </div>
      <div class="panel mt-16"><div class="panel-body row between wrap"><span class="small muted">This build is an independent, unlicensed fan project. Teams, drivers and many circuits are fictional placeholders.</span><button class="btn ghost small" data-action="main-menu">Main menu</button></div></div>
    `;
  }

  /* ---------------------------------------------------------------- */
  /* Toast                                                            */
  /* ---------------------------------------------------------------- */

  private toast(message: string, tone: 'good' | 'bad' | 'info' = 'info'): void {
    let wrap = document.getElementById('toast-wrap');
    if (!wrap) {
      wrap = document.createElement('div');
      wrap.id = 'toast-wrap';
      wrap.className = 'toast-wrap';
      document.body.appendChild(wrap);
    }
    const el = document.createElement('div');
    el.className = `toast ${tone === 'info' ? '' : tone}`;
    el.textContent = message;
    wrap.appendChild(el);
    if (this.toastTimer) window.clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => {
      el.remove();
    }, 3200);
  }
}

function worldChampionLine(driverName: string, teamName: string, year: number): string {
  return `${driverName} (${teamName}) is the ${year} World Champion. Review the final standings and open the next season.`;
}

/* keep imports used by templates from being tree-shaken in confusing ways */

