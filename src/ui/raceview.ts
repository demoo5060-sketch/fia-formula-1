import type { Flag, RaceCar, RaceState, StewardIncident, StewardPenalty, Tyre, World } from '../engine/types';
import {
  endRaceNow,
  finalizeRace,
  openCaseFromIncident,
  racePenalty,
  restartRace,
  setRaceFlag,
  stepRace,
  timingTower,
} from '../engine/race';
import { getDriver, getTeam } from '../engine/world';
import {
  decideStewardCall,
  HEAVY_PENALTIES,
  PENALTY_LABELS,
  QUICK_PENALTIES,
  ruleFor,
} from '../engine/stewards';
import { TYRE_COLORS, TYRE_LABELS } from '../engine/data';
import { formatGap, formatLapTime } from '../engine/rng';
import {
  buildIntelFeed,
  carTelemetry,
  controlInfo,
  cornerInfo,
  explain,
  flagMeanings,
  PIT_CREW_ROLES,
  pitStatus,
  recentPitStops,
  trackInfo,
  tyreInfo,
  weatherInfo,
} from '../engine/raceintel';
import { audio } from './audio';

type IntelTab = 'feed' | 'track' | 'car' | 'tyres' | 'pit' | 'control' | 'weather';

export interface RaceViewCallbacks {
  toast: (message: string, tone?: 'good' | 'bad') => void;
  autosave: () => void;
  finished: () => void;
  exit: () => void;
}

const FLAG_META: Record<Flag, { label: string; cls: string }> = {
  green: { label: 'TRACK CLEAR · GREEN', cls: 'green' },
  yellow: { label: 'YELLOW FLAG', cls: 'yellow' },
  'double-yellow': { label: 'DOUBLE YELLOW', cls: 'double' },
  vsc: { label: 'VIRTUAL SAFETY CAR', cls: 'vsc' },
  sc: { label: 'SAFETY CAR', cls: 'sc' },
  red: { label: 'RED FLAG · SESSION STOPPED', cls: 'red' },
};

export class RaceView {
  private root: HTMLElement;
  private world: World;
  private cb: RaceViewCallbacks;
  private canvas!: HTMLCanvasElement;
  private ctx!: CanvasRenderingContext2D;
  private race: RaceState;
  private raf = 0;
  private lastFrame = 0;
  private lastDom = 0;
  private paused = false;
  private destroyed = false;
  private geometry: { pts: [number, number][]; cum: number[]; total: number; width: number; height: number } | null = null;
  private geometryKey = '';
  private rain: { x: number; y: number; len: number; sp: number }[] = [];
  private lastIncidentCount = -1;
  private lastLogCount = -1;
  private padPrev: boolean[] = [];
  private padTimer = 0;
  private stewardIncident: StewardIncident | null = null;
  private stewardOpenedAt = 0;
  private stewardTimer: number | null = null;
  private stewardGeo: { pts: [number, number][]; cum: number[]; total: number } | null = null;
  private intelTab: IntelTab = 'feed';
  /** Details the player opened, kept open across live updates. */
  private intelOpen = new Set<string>();
  private intelDriver: string | null = null;
  private intelCorner = 1;
  private intelLast = 0;
  private zoom = 1;
  private followId: string | null = null;
  private onKey = (e: KeyboardEvent) => this.handleKey(e);

  constructor(root: HTMLElement, world: World, cb: RaceViewCallbacks) {
    this.root = root;
    this.world = world;
    this.cb = cb;
    if (!world.lastRace) throw new Error('No active race');
    this.race = world.lastRace;
    this.build();
    this.attachEvents();
    this.resizeCanvas();
    window.scrollTo(0, 0);
    this.lastFrame = performance.now();
    audio.startEngine();
    audio.startLights();
    this.loop();
  }

  /* ---------------------------------------------------------------- */
  /* Markup                                                           */
  /* ---------------------------------------------------------------- */

  private build(): void {
    const race = this.race;
    const round = this.world.calendar.find((r) => r.round === race.round);
    this.root.innerHTML = `
      <div class="race-shell">
        <div class="race-top">
          <button class="brand" data-r-action="exit" title="Save and return to headquarters">
            <span class="brand-mark">FIA</span>
            <span class="brand-text"><strong>FIA</strong><span>Race Control</span></span>
          </button>
          <div class="race-title">
            <div class="r1">${esc(race.circuit.name)}</div>
            <div class="r2">${esc(this.world.year)} · Round ${race.round} · ${esc(race.circuit.country)}</div>
          </div>
          <div class="race-live">LIVE</div>
          <div class="spacer"></div>
          <div class="row small">
            <span class="badge" id="race-lap">LAP 1/${race.totalLaps}</span>
            <span class="badge" id="race-clock">00:00</span>
            <span class="badge teal" id="race-weather">${esc(race.weather.condition)}</span>
          </div>
          <div class="speed" role="group" aria-label="Simulation speed">
            <button class="btn ghost small" data-r-action="speed" data-id="1">1×</button>
            <button class="btn ghost small" data-r-action="speed" data-id="2">2×</button>
            <button class="btn ghost small" data-r-action="speed" data-id="3">4×</button>
            <button class="btn ghost small" data-r-action="pause" id="pause-btn" title="Pause (Space)">PAUSE</button>
            <button class="btn ghost small" data-r-action="audio" id="race-audio" title="Sound on or off">SFX ${audio.enabled ? 'ON' : 'OFF'}</button>
          </div>
        </div>

        <div class="race-grid">
          <section class="track-panel" id="track-panel">
            <canvas id="track-canvas" aria-label="Live top-down circuit map"></canvas>
            <div class="track-overlay">
              <div class="flag-box"><span class="flag-swatch green" id="flag-swatch"></span><span id="race-flag">TRACK CLEAR</span></div>
              <div class="flag-box" style="color:var(--yellow)"><span id="sc-state">LIVE</span></div>
              <div class="flag-box" style="color:var(--muted)" id="leader-box">LEADER —</div>
              <div class="row" style="gap:4px;margin-left:auto">
                <button class="btn ghost small" data-r-action="zoom" data-id="out" title="Zoom out">−</button>
                <button class="btn ghost small" data-r-action="zoom" data-id="in" title="Zoom in">+</button>
                <button class="btn ghost small" data-r-action="zoom" data-id="follow" id="follow-btn" title="Follow the selected car">FOLLOW</button>
              </div>
            </div>
            <div class="track-bottom">
              <div class="weather-box" id="weather-box"></div>
              <div class="weather-box" id="timing-note">Live timing · sector data</div>
            </div>
            <div class="finish-banner" id="finish-banner" hidden>
              <div>
                <div class="tiny" style="letter-spacing:2px;color:var(--muted)">SESSION COMPLETE</div>
                <h2 id="finish-title">Chequered flag</h2>
                <p id="finish-sub">Provisional classification is ready for publication.</p>
                <div class="actions">
                  <button class="btn primary" data-r-action="publish">Publish official result</button>
                  <button class="btn ghost" data-r-action="exit">Save and return to HQ</button>
                </div>
              </div>
            </div>
          </section>

          <aside class="race-side">
            <div class="panel timing-panel">
              <div class="panel-head">
                <h3>Live timing</h3>
                <span class="tiny mono" id="timing-count">${race.cars.length} CARS</span>
              </div>
              <div class="sector-strip" id="sector-strip"></div>
              <div class="timing-scroll">
                <table class="timing-table">
                  <thead><tr><th>P</th><th>Driver</th><th>Gap</th><th>T</th><th>Stop</th><th>Last</th></tr></thead>
                  <tbody id="timing-body"></tbody>
                </table>
              </div>
            </div>
          </aside>
        </div>

        <div class="race-lower">
          <div class="panel">
            <div class="panel-head">
              <h3>Race Control</h3>
              <span class="badge" id="auto-badge">AUTO: ON</span>
            </div>
            <div class="panel-body">
              <div class="row between wrap" style="margin-bottom:8px">
                <div class="tiny muted">FLAGS &amp; NEUTRALISATION</div>
                <button class="btn ghost small" data-r-action="auto" id="auto-btn">Toggle auto</button>
              </div>
              <div class="flag-btns">
                <button class="btn flagbtn green" data-r-action="flag" data-id="green">Green</button>
                <button class="btn flagbtn yellow" data-r-action="flag" data-id="yellow">Yellow</button>
                <button class="btn flagbtn yellow" data-r-action="flag" data-id="double-yellow">Double yellow</button>
                <button class="btn flagbtn vsc" data-r-action="flag" data-id="vsc">VSC</button>
                <button class="btn flagbtn sc" data-r-action="flag" data-id="sc">Safety car</button>
                <button class="btn flagbtn red" data-r-action="flag" data-id="red">Red flag</button>
                <button class="btn ghost" data-r-action="restart">Restart</button>
                <button class="btn danger" data-r-action="end">End session</button>
              </div>
              <div class="penalty-bar">
                <select id="penalty-driver" aria-label="Select driver for a penalty">
                  ${this.race.cars
                    .map((c) => {
                      const d = getDriver(this.world, c.driverId);
                      return `<option value="${c.driverId}">${esc(d.code)} · ${esc(d.name)}</option>`;
                    })
                    .join('')}
                </select>
                <button class="btn small" data-r-action="penalty" data-id="warning">Warning</button>
                <button class="btn small" data-r-action="penalty" data-id="5s">+5s</button>
                <button class="btn small" data-r-action="penalty" data-id="10s">+10s</button>
                <button class="btn small danger" data-r-action="penalty" data-id="dsq">DSQ</button>
              </div>
              <div class="tiny dim mt-8">Auto Race Control deploys flags for incidents. Turn it off to make every call yourself.</div>
            </div>
          </div>

          <div class="panel">
            <div class="panel-head">
              <h3>Incident feed</h3>
              <span class="badge red" id="incident-count">0 OPEN</span>
            </div>
            <div class="panel-body" id="incident-body" style="max-height:200px;overflow-y:auto"></div>
          </div>
        </div>

        <div class="panel intel-panel">
          <div class="panel-head">
            <h3>Race intelligence</h3>
            <span class="badge teal" id="intel-badge">2D BROADCAST VIEW</span>
          </div>
          <div class="chips intel-tabs" id="intel-tabs">
            <button class="chip active" data-r-action="intel-tab" data-id="feed">Live feed</button>
            <button class="chip" data-r-action="intel-tab" data-id="track">Track</button>
            <button class="chip" data-r-action="intel-tab" data-id="car">Car</button>
            <button class="chip" data-r-action="intel-tab" data-id="tyres">Tyres</button>
            <button class="chip" data-r-action="intel-tab" data-id="pit">Pit</button>
            <button class="chip" data-r-action="intel-tab" data-id="control">Control</button>
            <button class="chip" data-r-action="intel-tab" data-id="weather">Weather</button>
          </div>
          <div class="panel-body" id="intel-body"></div>
        </div>

        <div class="race-lower" style="grid-template-columns:1fr">
          <div class="panel">
            <div class="panel-head"><h3>Race director radio</h3><span class="tiny muted">${esc(this.world.presidentName)} · FIA President</span></div>
            <div class="panel-body log-list" id="log-body"></div>
          </div>
        </div>

        <div class="steward-modal" id="steward-modal" hidden>
          <div class="steward-card" role="dialog" aria-modal="true" aria-labelledby="steward-title">
            <div class="sm-top">
              <span class="badge red" id="steward-lap">STEWARDS</span>
              <span class="tiny dim" id="steward-offence">INCIDENT</span>
            </div>
            <h2 id="steward-title">Incident</h2>
            <div class="sm-replay-wrap">
              <canvas id="steward-replay" aria-label="Replay of the incident"></canvas>
              <span class="sm-replay-tag">REPLAY</span>
            </div>
            <div class="sm-what" id="steward-what"></div>
            <div class="sm-rule" id="steward-rule"></div>
            <div class="sm-calls" id="steward-calls">
              <button class="btn ghost" data-r-action="s-let">Let it go</button>
              <button class="btn" data-r-action="s-investigate">Investigate</button>
              <button class="btn primary" data-r-action="s-penalty">Penalty</button>
            </div>
            <div class="sm-pens" id="steward-pens" hidden>
              <div class="sm-label">QUICK CALLS</div>
              <div class="sm-grid" id="steward-quick"></div>
              <div class="sm-label">SEVERE CALLS</div>
              <div class="sm-grid" id="steward-heavy"></div>
              <button class="btn ghost small mt-8" data-r-action="s-pen-back">Back</button>
            </div>
            <div class="sm-result" id="steward-result" hidden></div>
            <div class="tiny dim sm-foot">The race is paused while you decide. Your call counts for the season log.</div>
          </div>
        </div>
      </div>
    `;
    const quick = this.root.querySelector('#steward-quick');
    const heavy = this.root.querySelector('#steward-heavy');
    const penBtn = (p: StewardPenalty, tone: string) =>
      `<button class="btn small ${tone}" data-r-action="s-pen" data-id="${p}">${esc(PENALTY_LABELS[p])}</button>`;
    if (quick) quick.innerHTML = QUICK_PENALTIES.map((p) => penBtn(p, p === 'nfa' ? 'ghost' : '')).join('');
    if (heavy) heavy.innerHTML = HEAVY_PENALTIES.map((p) => penBtn(p, p === 'dsq' ? 'danger' : 'ghost')).join('');
    this.canvas = this.root.querySelector('#track-canvas') as HTMLCanvasElement;
    this.ctx = this.canvas.getContext('2d')!;
    const n = 70;
    for (let i = 0; i < n; i++) {
      this.rain.push({ x: Math.random(), y: Math.random(), len: 8 + Math.random() * 18, sp: 0.2 + Math.random() * 0.4 });
    }
    this.updateDom(true);
    if (race.flag === 'red' || race.status === 'finished') this.updateFinish();
  }

  private attachEvents(): void {
    this.root.addEventListener('click', this.onClick);
    this.root.addEventListener('change', this.onChange);
    this.root.addEventListener('toggle', this.onToggle, true);
    window.addEventListener('keydown', this.onKey);
    window.addEventListener('resize', this.resizeCanvas);
  }

  private onToggle = (e: Event): void => {
    const el = e.target as HTMLElement | null;
    if (!el || el.tagName !== 'DETAILS') return;
    const key = (el as HTMLElement).dataset.keep;
    if (!key) return;
    if ((el as HTMLDetailsElement).open) this.intelOpen.add(key);
    else this.intelOpen.delete(key);
  };

  private onChange = (e: Event): void => {
    const el = e.target as HTMLSelectElement;
    if (el?.id !== 'intel-driver') return;
    this.intelDriver = el.value;
    this.intelTab = 'car';
    this.updateIntel(true);
  };

  private onClick = (e: MouseEvent): void => {
    const el = (e.target as HTMLElement).closest<HTMLElement>('[data-r-action]');
    if (!el) return;
    const action = el.dataset.rAction;
    const id = el.dataset.id ?? '';
    audio.unlock();
    if (action === 's-let') {
      this.callSteward('let-go', null);
      return;
    }
    if (action === 's-investigate') {
      this.callSteward('investigate', null);
      return;
    }
    if (action === 's-penalty') {
      this.showStewardPens(true);
      return;
    }
    if (action === 's-pen-back') {
      this.showStewardPens(false);
      return;
    }
    if (action === 's-pen') {
      this.callSteward('penalty', id as StewardPenalty);
      return;
    }
    if (action === 'audio') {
      const on = audio.toggle();
      el.textContent = `SFX ${on ? 'ON' : 'OFF'}`;
      this.cb.toast(`Interface audio ${on ? 'on' : 'off'}.`);
      return;
    }
    if (action === 'exit') {
      this.cb.autosave();
      this.destroy();
      this.cb.exit();
      return;
    }
    if (action === 'speed') {
      this.race.speed = Number(id);
      this.paused = false;
      this.cb.toast(`Simulation speed ${id === '3' ? '4' : id}×`);
      this.updateSpeedButtons();
      return;
    }
    if (action === 'pause') {
      this.paused = !this.paused;
      (this.root.querySelector('#pause-btn') as HTMLElement).textContent = this.paused ? 'RESUME' : 'PAUSE';
      if (this.paused) audio.stopEngine();
      else audio.startEngine();
      audio.click();
      return;
    }
    if (action === 'flag') {
      const flag = id as Flag;
      const reasons: Record<Flag, string> = {
        green: 'GREEN FLAG: Race Control declares the track clear.',
        yellow: 'YELLOW FLAG: Sector neutralised. No overtaking.',
        'double-yellow': 'DOUBLE YELLOW: Extreme caution. Drivers must be prepared to stop.',
        vsc: 'VIRTUAL SAFETY CAR: Field neutralised at reduced speed.',
        sc: 'SAFETY CAR DEPLOYED: Field bunched behind the safety car.',
        red: 'RED FLAG: Session suspended. Cars return to the pit lane.',
      };
      setRaceFlag(this.world, flag, reasons[flag]);
      audio.flag(flag);
      this.cb.toast(FLAG_META[flag].label, flag === 'red' ? 'bad' : undefined);
      this.cb.autosave();
      this.updateDom(true);
      return;
    }
    if (action === 'restart') {
      if (this.race.status !== 'suspended') {
        this.cb.toast('The session is not suspended.', 'bad');
        return;
      }
      restartRace(this.world);
      audio.flag('sc');
      this.cb.toast('Race restarted behind the safety car.', 'good');
      this.cb.autosave();
      this.updateDom(true);
      return;
    }
    if (action === 'intel-tab') {
      this.intelTab = id as IntelTab;
      this.root.querySelectorAll('#intel-tabs .chip').forEach((c) => {
        c.classList.toggle('active', (c as HTMLElement).dataset.id === id);
      });
      this.updateIntel(true);
      return;
    }
    if (action === 'intel-car') {
      this.intelDriver = id;
      this.intelTab = 'car';
      this.root.querySelectorAll('#intel-tabs .chip').forEach((c) => {
        c.classList.toggle('active', (c as HTMLElement).dataset.id === 'car');
      });
      this.updateIntel(true);
      return;
    }
    if (action === 'intel-corner') {
      this.intelCorner = Number(id) || 1;
      this.updateIntel(true);
      return;
    }
    if (action === 'zoom') {
      if (id === 'follow') {
        const target = this.followId ? null : this.intelDriver ?? this.race.cars.find((c) => c.position === 1)?.driverId ?? null;
        this.followId = target;
        if (target) this.intelDriver = target;
        const btn = this.root.querySelector('#follow-btn');
        if (btn) btn.classList.toggle('primary', !!target);
        this.cb.toast(target ? `Following ${getDriver(this.world, target).name}.` : 'Camera follows the whole circuit.');
      } else {
        this.zoom = id === 'in' ? Math.min(2.4, this.zoom + 0.3) : Math.max(1, this.zoom - 0.3);
      }
      return;
    }
    if (action === 'end') {
      endRaceNow(this.world);
      this.cb.toast('Session ended. Publish the result when ready.');
      this.updateFinish();
      this.updateDom(true);
      return;
    }
    if (action === 'auto') {
      this.race.autoControl = !this.race.autoControl;
      this.cb.toast(`Auto Race Control ${this.race.autoControl ? 'on' : 'off'}.`);
      this.updateDom(true);
      return;
    }
    if (action === 'penalty') {
      const select = this.root.querySelector('#penalty-driver') as HTMLSelectElement | null;
      const driverId = select?.value;
      if (!driverId) return;
      const msg = racePenalty(this.world, driverId, id as '5s' | '10s' | 'dsq' | 'warning');
      audio.penalty();
      this.cb.toast(msg, id === 'dsq' ? 'bad' : undefined);
      this.cb.autosave();
      this.updateDom(true);
      return;
    }
    if (action === 'investigate') {
      const msg = openCaseFromIncident(this.world, id);
      audio.confirm();
      this.cb.toast(msg, 'good');
      this.cb.autosave();
      this.updateDom(true);
      return;
    }
    if (action === 'publish') {
      const result = finalizeRace(this.world);
      if (!result) {
        this.cb.toast('Nothing to publish.', 'bad');
        return;
      }
      audio.chequered();
      this.cb.autosave();
      this.destroy();
      this.cb.finished();
      return;
    }
  };

  /* ---------------------------------------------------------------- */
  /* Stewards panel                                                   */
  /* ---------------------------------------------------------------- */

  private showStewardPens(show: boolean): void {
    const pens = this.root.querySelector('#steward-pens') as HTMLElement | null;
    const calls = this.root.querySelector('#steward-calls') as HTMLElement | null;
    if (pens) pens.hidden = !show;
    if (calls) calls.hidden = show;
  }

  private openSteward(): void {
    const inc = this.world.steward?.pending;
    if (!inc) return;
    const modal = this.root.querySelector('#steward-modal') as HTMLElement | null;
    if (!modal) return;
    this.stewardIncident = inc;
    this.stewardOpenedAt = performance.now();
    this.stewardGeo = null;
    const rule = ruleFor(inc.offence);
    const culprit = getDriver(this.world, inc.culpritId);
    const culpritTeam = getTeam(this.world, culprit.teamId);
    const other = inc.otherId ? getDriver(this.world, inc.otherId) : null;
    const otherTeam = other ? getTeam(this.world, other.teamId) : null;

    const lap = this.root.querySelector('#steward-lap');
    if (lap) lap.textContent = `STEWARDS · LAP ${inc.lap}`;
    const off = this.root.querySelector('#steward-offence');
    if (off) off.textContent = rule.name.toUpperCase();
    const title = this.root.querySelector('#steward-title');
    if (title) title.textContent = rule.name;
    const what = this.root.querySelector('#steward-what');
    if (what) {
      what.innerHTML = `
        <div class="sm-driver"><span class="team-dot" style="background:${culpritTeam.color}"></span><b>${esc(culprit.name)}</b> <span class="dim">${esc(culpritTeam.name)} · P${this.carPosition(inc.culpritId)}</span></div>
        ${other && otherTeam ? `<div class="sm-driver"><span class="team-dot" style="background:${otherTeam.color}"></span><b>${esc(other.name)}</b> <span class="dim">${esc(otherTeam.name)} · P${this.carPosition(inc.otherId ?? '')}</span></div>` : ''}
        <div class="sm-desc">${esc(inc.description)}</div>`;
    }
    const ruleEl = this.root.querySelector('#steward-rule');
    if (ruleEl) {
      ruleEl.innerHTML = `<b>Rulebook:</b> ${esc(rule.rule)}<br><b>Usual call:</b> <span class="teal-text">${esc(PENALTY_LABELS[rule.usual])}</span> · ${esc(rule.hint)}`;
    }
    const result = this.root.querySelector('#steward-result') as HTMLElement | null;
    if (result) {
      result.hidden = true;
      result.textContent = '';
    }
    const calls = this.root.querySelector('#steward-calls') as HTMLElement | null;
    if (calls) calls.hidden = false;
    this.showStewardPens(false);
    modal.hidden = false;
    audio.warning();
  }

  private carPosition(driverId: string): number {
    const car = this.race.cars.find((c) => c.driverId === driverId);
    return car ? car.position : 0;
  }

  private callSteward(call: 'let-go' | 'investigate' | 'penalty', penalty: StewardPenalty | null): void {
    const res = decideStewardCall(this.world, call, penalty);
    if (!res.ok) {
      this.cb.toast(res.message, 'bad');
      return;
    }
    const verdict = res.decision?.verdict ?? 'deferred';
    if (verdict === 'wrong') audio.warning();
    else if (call === 'penalty') audio.penalty();
    else audio.confirm();
    this.cb.toast(res.message, res.tone === 'bad' ? 'bad' : 'good');
    this.cb.autosave();

    const pens = this.root.querySelector('#steward-pens') as HTMLElement | null;
    const calls = this.root.querySelector('#steward-calls') as HTMLElement | null;
    if (pens) pens.hidden = true;
    if (calls) calls.hidden = true;
    const out = this.root.querySelector('#steward-result') as HTMLElement | null;
    if (out) {
      out.hidden = false;
      out.className = `sm-result ${verdict}`;
      out.innerHTML = `
        <div class="sm-verdict">${verdict === 'correct' ? 'CORRECT CALL' : verdict === 'wrong' ? 'WRONG CALL' : 'INVESTIGATION OPENED'}</div>
        <div class="sm-outcome">${esc(res.decision?.result ?? '')}</div>
        ${res.decision?.note ? `<div class="sm-note">${esc(res.decision.note)}</div>` : ''}
        ${verdict !== 'deferred' ? `<div class="sm-note">Reputation ${(res.decision?.reputationDelta ?? 0) >= 0 ? '+' : ''}${(res.decision?.reputationDelta ?? 0).toFixed(1)} · the race continues</div>` : ''}`;
    }
    if (this.stewardTimer) window.clearTimeout(this.stewardTimer);
    this.stewardTimer = window.setTimeout(() => this.closeSteward(), 1800);
    this.updateDom(true);
  }

  private closeSteward(): void {
    if (this.stewardTimer) {
      window.clearTimeout(this.stewardTimer);
      this.stewardTimer = null;
    }
    this.stewardIncident = null;
    const modal = this.root.querySelector('#steward-modal') as HTMLElement | null;
    if (modal) modal.hidden = true;
  }

  private syncStewardPanel(): void {
    const inc = this.world.steward?.pending ?? null;
    const modal = this.root.querySelector('#steward-modal') as HTMLElement | null;
    if (!modal) return;
    if (inc && !this.stewardTimer && this.stewardIncident?.id !== inc.id) this.openSteward();
    else if (!inc && !this.stewardTimer && this.stewardIncident) this.closeSteward();
  }

  private drawStewardReplay(now: number): void {
    const canvas = this.root.querySelector('#steward-replay') as HTMLCanvasElement | null;
    const inc = this.stewardIncident;
    if (!canvas || !inc) return;
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = Math.round(rect.width);
    const h = Math.round(rect.height);
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      this.stewardGeo = null;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = '#070b12';
    ctx.fillRect(0, 0, w, h);

    if (!this.stewardGeo) {
      const layout = this.race.circuit.layout;
      let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
      for (const [x, y] of layout) {
        minX = Math.min(minX, x); maxX = Math.max(maxX, x);
        minY = Math.min(minY, y); maxY = Math.max(maxY, y);
      }
      const pad = 16;
      const scale = Math.min((w - pad * 2) / (maxX - minX || 1), (h - pad * 2) / (maxY - minY || 1));
      const ox = (w - (maxX - minX) * scale) / 2 - minX * scale;
      const oy = (h - (maxY - minY) * scale) / 2 - minY * scale;
      const pts = layout.map(([x, y]) => [x * scale + ox, y * scale + oy] as [number, number]);
      pts.push(pts[0]);
      const cum = [0];
      let total = 0;
      for (let i = 1; i < pts.length; i++) {
        total += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
        cum.push(total);
      }
      this.stewardGeo = { pts, cum, total };
    }
    const g = this.stewardGeo;
    const at = (frac: number): { x: number; y: number } => {
      let f = frac % 1;
      if (f < 0) f += 1;
      const target = f * g.total;
      let lo = 0, hi = g.cum.length - 1;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (g.cum[mid] < target) lo = mid + 1;
        else hi = mid;
      }
      const i = Math.max(1, lo);
      const segLen = g.cum[i] - g.cum[i - 1] || 1;
      const t = (target - g.cum[i - 1]) / segLen;
      const a = g.pts[i - 1];
      const b = g.pts[i];
      return { x: a[0] + (b[0] - a[0]) * t, y: a[1] + (b[1] - a[1]) * t };
    };

    const path = new Path2D();
    g.pts.forEach((p, i) => (i === 0 ? path.moveTo(p[0], p[1]) : path.lineTo(p[0], p[1])));
    path.closePath();
    ctx.lineJoin = 'round';
    ctx.strokeStyle = '#0e1522';
    ctx.lineWidth = 13;
    ctx.stroke(path);
    ctx.strokeStyle = '#3a4a63';
    ctx.lineWidth = 8;
    ctx.stroke(path);
    ctx.save();
    ctx.setLineDash([3, 10]);
    ctx.strokeStyle = 'rgba(255,255,255,0.18)';
    ctx.lineWidth = 1;
    ctx.stroke(path);
    ctx.restore();

    const phase = ((now - this.stewardOpenedAt) % 3200) / 3200;
    const move = Math.min(1, phase / 0.45);
    const back = (1 - move) * 0.055;
    const point = at(inc.frac);

    // Turn marker.
    ctx.strokeStyle = 'rgba(255,212,0,0.85)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(point.x, point.y, 11, 0, Math.PI * 2);
    ctx.stroke();

    const culprit = this.race.cars.find((c) => c.driverId === inc.culpritId);
    const other = inc.otherId ? this.race.cars.find((c) => c.driverId === inc.otherId) : null;
    const dot = (frac: number, color: string, code: string): void => {
      const p = at(frac);
      ctx.fillStyle = color;
      ctx.strokeStyle = 'rgba(0,0,0,0.65)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(p.x, p.y, 7.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#fff';
      ctx.font = '700 8px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(code, p.x, p.y - 9);
      ctx.textAlign = 'left';
    };
    if (other) dot(inc.frac + 0.016 - back * 0.85, getTeam(this.world, other.teamId).color, getDriver(this.world, other.driverId).code);
    if (culprit) dot(inc.frac - back, getTeam(this.world, culprit.teamId).color, getDriver(this.world, culprit.driverId).code);

    // Contact flash on the still picture.
    if (phase > 0.45 && phase < 0.8) {
      const pulse = (phase - 0.45) / 0.35;
      ctx.strokeStyle = `rgba(225,6,0,${0.85 * (1 - pulse)})`;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(point.x, point.y, 12 + pulse * 22, 0, Math.PI * 2);
      ctx.stroke();
    }

    ctx.fillStyle = 'rgba(255,255,255,0.55)';
    ctx.font = '700 8px sans-serif';
    ctx.fillText(inc.turn ? `TURN ${inc.turn} · LAP ${inc.lap}` : `PIT LANE · LAP ${inc.lap}`, 8, 13);
  }

  private handleKey(e: KeyboardEvent): void {
    const tag = (e.target as HTMLElement)?.tagName;
    if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
    const k = e.key.toLowerCase();
    if (k === ' ') {
      e.preventDefault();
      this.paused = !this.paused;
      const b = this.root.querySelector('#pause-btn') as HTMLElement;
      if (b) b.textContent = this.paused ? 'RESUME' : 'PAUSE';
    } else if (k === 'g') this.clickAction('flag', 'green');
    else if (k === 'y') this.clickAction('flag', 'yellow');
    else if (k === 'u') this.clickAction('flag', 'double-yellow');
    else if (k === 'v') this.clickAction('flag', 'vsc');
    else if (k === 's') this.clickAction('flag', 'sc');
    else if (k === 'r') this.clickAction('flag', 'red');
    else if (k === 'e') this.clickAction('end', '');
  }

  private clickAction(action: string, id: string): void {
    const btn = document.createElement('button');
    btn.dataset.rAction = action;
    btn.dataset.id = id;
    const fake = { target: btn } as unknown as MouseEvent;
    this.onClick(fake);
  }

  /* ---------------------------------------------------------------- */
  /* Loop                                                             */
  /* ---------------------------------------------------------------- */

  private loop = (): void => {
    if (this.destroyed) return;
    const now = performance.now();
    const dt = now - this.lastFrame;
    this.lastFrame = now;

    if (!this.paused && !this.race.finalized && (this.race.status === 'running' || this.race.status === 'suspended')) {
      if (this.race.status === 'running') stepRace(this.world, dt);
    }

    this.pollGamepad(now);

    if (now - this.lastDom > 140) {
      this.updateDom(false);
      this.lastDom = now;
    }
    if (this.race.status === 'finished' && !this.race.finalized) this.updateFinish();
    this.draw();
    if (this.stewardIncident) this.drawStewardReplay(now);
    this.raf = requestAnimationFrame(this.loop);
  };

  private updateSpeedButtons(): void {
    this.root.querySelectorAll<HTMLElement>('[data-r-action="speed"]').forEach((b) => {
      b.classList.toggle('primary', Number(b.dataset.id) === this.race.speed);
    });
  }

  private updateFinish(): void {
    const banner = this.root.querySelector('#finish-banner') as HTMLElement | null;
    if (!banner) return;
    if (this.race.finalized || this.race.status !== 'finished') {
      banner.hidden = true;
      return;
    }
    const rows = timingTower(this.world);
    const winner = rows[0];
    banner.hidden = false;
    (this.root.querySelector('#finish-title') as HTMLElement).textContent = winner ? `${winner.name} wins at ${this.race.circuit.name}` : 'Session complete';
    (this.root.querySelector('#finish-sub') as HTMLElement).textContent = winner
      ? `Provisional winner: ${winner.teamName}. ${this.race.incidents.length} incidents. ${this.race.penaltiesIssued.length} penalties. Publish to make the result official.`
      : 'Provisional classification is ready.';
  }

  private updateIntel(force = false): void {
    const now = performance.now();
    if (!force && now - this.intelLast < 450) return;
    this.intelLast = now;
    const body = this.root.querySelector('#intel-body');
    if (!body) return;
    if (this.intelTab === 'feed') {
      this.updateFeed(body);
      return;
    }
    if (this.intelTab === 'car' && body.querySelector('#intel-driver')) {
      const sel = body.querySelector<HTMLSelectElement>('#intel-driver')!;
      const car = this.intelCar();
      if (!car) {
        body.innerHTML = '<div class="empty">No car on track.</div>';
        return;
      }
      // The select element stays in place, so an open picker and the chosen car are kept.
      if (sel.value !== car.driverId) sel.value = car.driverId;
      const holder = body.querySelector('#intel-car-body');
      if (holder) holder.innerHTML = this.carBodyHtml(car);
      else body.innerHTML = this.intelHtml();
      return;
    }
    body.innerHTML = this.intelHtml();
  }

  /** Update the live feed in place. Each note keeps its own DOM node and open state. */
  private updateFeed(body: Element): void {
    const notes = buildIntelFeed(this.world, this.race);
    let list = body.querySelector<HTMLElement>('.intel-feed');
    if (!list) {
      body.innerHTML = this.feedHtml(notes);
      return;
    }
    const existing = new Map<string, HTMLElement>();
    list.querySelectorAll<HTMLElement>('.intel-note').forEach((el) => {
      const id = el.dataset.noteId;
      if (id) existing.set(id, el);
    });
    for (const n of notes) {
      const el = existing.get(n.id);
      if (!el) {
        const tpl = document.createElement('template');
        tpl.innerHTML = this.feedNoteHtml(n);
        const fresh = tpl.content.firstElementChild as HTMLElement | null;
        if (fresh) list.appendChild(fresh);
        continue;
      }
      existing.delete(n.id);
      el.className = `intel-note ${n.tone}`;
      const set = (field: string, text: string) => {
        const node = el.querySelector<HTMLElement>(`[data-f="${field}"]`);
        if (node) node.textContent = text;
      };
      set('headline', n.headline);
      set('role', n.role);
      set('simple', n.simple);
      set('advanced', n.advanced);
    }
    for (const stale of existing.values()) stale.remove();
  }

  private feedHtml(notes: ReturnType<typeof buildIntelFeed>): string {
    return `<div class="intel-feed">${notes.map((n) => this.feedNoteHtml(n)).join('')}</div>`;
  }

  private feedNoteHtml(n: ReturnType<typeof buildIntelFeed>[number]): string {
    const key = `feed:${n.id}`;
    const open = this.intelOpen.has(key) ? ' open' : '';
    return `<div class="intel-note ${n.tone}" data-note-id="${esc(n.id)}">
      <div class="row between wrap"><b class="small" data-f="headline">${esc(n.headline)}</b><span class="badge teal" data-f="role">${esc(n.role)}</span></div>
      <div class="tiny" data-f="simple">${esc(n.simple)}</div>
      <details data-keep="${esc(key)}"${open}><summary class="tiny dim">Advanced · ${esc(n.agent)}</summary><div class="tiny dim" style="margin-top:4px" data-f="advanced">${esc(n.advanced)}</div></details>
    </div>`;
  }

  private intelCar(): RaceCar | null {
    const list = [...this.race.cars].sort((a, b) => a.position - b.position);
    return list.find((c) => c.driverId === this.intelDriver) ?? list.find((c) => c.position === 1) ?? list[0] ?? null;
  }

  private gapAhead(car: RaceCar): number {
    const ahead = this.race.cars
      .filter((c) => c.status === 'running' && c.distance > car.distance)
      .sort((a, b) => a.distance - b.distance)[0];
    return ahead ? ((ahead.distance - car.distance) * car.lapMs) / 1000 : 999;
  }

  private intelHtml(): string {
    const race = this.race;
    const world = this.world;
    const money = (n: number) => `${n.toFixed(1)}`;
    if (this.intelTab === 'feed') {
      return this.feedHtml(buildIntelFeed(world, race));
    }

    if (this.intelTab === 'track') {
      const info = trackInfo(race.circuit);
      const corner = cornerInfo(race.circuit, this.intelCorner);
      return `
        <div class="row between wrap"><span class="badge">${esc(info.name)}</span><span class="badge">EST. ${info.lengthKm} km</span><span class="badge">${info.corners} CORNERS</span><span class="badge">${info.drsZones} DRS</span><span class="badge">EST. ${info.elevationM} m ELEV</span></div>
        <div class="tiny mt-8"><b>Generic guide:</b> ${esc(info.guide)}</div>
        <div class="intel-grid mt-8">
          <div><div class="tiny dim">CIRCUIT</div><div class="tiny">${esc(info.city)}, ${esc(info.country)}</div></div>
          <div><div class="tiny dim">SURFACE · GENERIC GUIDE</div><div class="tiny">${esc(info.surface)}</div></div>
          <div><div class="tiny dim">OVERTAKING · MODEL ESTIMATE</div><div class="tiny">${esc(info.overtaking)}</div></div>
          <div><div class="tiny dim">BRAKING ZONES · ESTIMATE</div><div class="tiny">${info.brakingZones}</div></div>
          <div><div class="tiny dim">PIT ENTRY · GENERIC GUIDE</div><div class="tiny">${esc(info.pitEntry)}</div></div>
          <div><div class="tiny dim">PIT EXIT · GENERIC GUIDE</div><div class="tiny">${esc(info.pitExit)}</div></div>
        </div>
        <div class="tiny dim mt-8">SECTORS · GENERIC GUIDE</div>
        ${info.sectors.map((s) => `<div class="tiny"><b>S${s.id}</b> ${esc(s.share)} · ${esc(s.note)}</div>`).join('')}
        <div class="tiny dim mt-8">SELECT A CORNER</div>
        <div class="chips mt-8">${Array.from({ length: race.circuit.corners }, (_, i) => i + 1)
          .map((n) => `<button class="chip ${n === corner.number ? 'active' : ''}" data-r-action="intel-corner" data-id="${n}">T${n}</button>`)
          .join('')}</div>
        <div class="intel-note mt-8">
          <b class="small">${esc(corner.name)} · sector ${corner.sector} · generic corner guide</b>
          <div class="tiny">Typical type (generic guide): ${esc(corner.type.toLowerCase())}, about gear ${corner.gear}. ${esc(corner.racingLine)}</div>
          <div class="tiny dim" style="margin-top:4px">Difficulty: ${esc(corner.difficulty)} Overtaking outlook (generic guide): ${esc(corner.overtaking)} Common mistake: ${esc(corner.mistake)}</div>
          <div class="tiny dim" style="margin-top:4px">${esc(corner.guide)}</div>
        </div>
        <div class="tiny dim mt-8">${info.estimated.map((e) => esc(e)).join(' ')}</div>`;
    }

    if (this.intelTab === 'car') {
      const car = this.intelCar();
      if (!car) return '<div class="empty">No car on track.</div>';
      // All cars stay in the list, retired cars included. Labels do not change during the race.
      const options = [...race.cars]
        .sort((a, b) => a.position - b.position)
        .map((c) => {
          const d = getDriver(world, c.driverId);
          return `<option value="${c.driverId}" ${c.driverId === car.driverId ? 'selected' : ''}>${esc(d.code)} · ${esc(d.name)}${c.status === 'retired' ? ' (DNF)' : ''}</option>`;
        })
        .join('');
      return `<select id="intel-driver" aria-label="Select a car">${options}</select><div id="intel-car-body">${this.carBodyHtml(car)}</div>`;
    }

    if (this.intelTab === 'tyres') {
      const list = this.race.cars.filter((c) => c.status !== 'retired').sort((a, b) => b.tyreWear - a.tyreWear);
      return `
        <div class="tiny dim">TYRE STATE · SORTED BY WEAR</div>
        ${list
          .map((c) => {
            const t = tyreInfo(c, race.weather);
            const d = getDriver(world, c.driverId);
            return `<div class="intel-row">
              <div class="row between wrap"><b class="small">P${c.position} ${esc(d.name)}</b><span class="tyre-chip" style="background:${TYRE_COLORS[c.tyre]}">${esc(TYRE_LABELS[c.tyre])}</span></div>
              <div class="tiny dim">${t.ageLaps} laps · wear ${t.wearPct}% · grip ${t.gripPct}% · ~${t.tempC}°C · ${t.remainingLaps} laps left</div>
            </div>`;
          })
          .join('')}
        <div class="tiny dim mt-8">Wear and age are simulated. Temperature, grip and remaining life are estimates.</div>
        <div class="tiny mt-8"><b>Compounds:</b> soft is fastest but wears quickest. Medium is the balanced race tyre. Hard lasts longest. Intermediate is for a damp track. Full wet is for standing water.</div>`;
    }

    if (this.intelTab === 'pit') {
      const car = this.intelCar();
      const pit = car ? pitStatus(world, race, car) : null;
      const pitting = this.race.cars.filter((c) => c.pitTimer > 0);
      const recent = recentPitStops(race, 8);
      return `
        <div class="tiny dim">CARS IN THE PIT LANE</div>
        ${pitting.length ? pitting.map((c) => {
          const p = pitStatus(world, race, c);
          const d = getDriver(world, c.driverId);
          return `<div class="intel-row"><div class="row between wrap"><b class="small">${esc(d.name)}</b><span class="badge yellow">${p.phase.toUpperCase()} · ${p.secondsLeft.toFixed(0)}s</span></div><div class="tiny dim">${esc(p.reason)}</div></div>`;
        }).join('') : '<div class="empty">No car is in the pit lane.</div>'}
        ${car && pit ? `<div class="tiny dim mt-8">SELECTED CAR · ${esc(getDriver(world, car.driverId).name)}</div>
          <div class="tiny">${esc(pit.reason)}</div>
          <div class="tiny dim">${esc(pit.planned)} ${esc(pit.undercut)} ${esc(pit.nextStop)}</div>
          <div class="tiny dim">Crew work time: ${pit.crewStopMs ? `${(pit.crewStopMs / 1000).toFixed(1)} s (recorded stop)` : 'no stop recorded'}${pit.crewWorking ? ' · working now' : ''}</div>
          <div class="crew-grid mt-8">${PIT_CREW_ROLES.map((r, i) => `<div class="crew ${pit.crewWorking ? 'working' : ''}"><span class="dot" style="animation-delay:${i * 0.12}s;animation-duration:${Math.max(0.4, (pit.crewStopMs || 900) / 1000).toFixed(2)}s"></span>${esc(r)}</div>`).join('')}</div>
        ` : ''}
        <div class="tiny dim mt-8">RECENT STOPS</div>
        ${recent.length ? recent.map((s) => {
          const d = getDriver(world, s.driverId);
          return `<div class="intel-row">
            <div class="row between wrap"><b class="small">${esc(d.name)} · lap ${s.lap}</b><span class="badge">${(s.stationaryMs / 1000).toFixed(1)}s stop</span></div>
            <div class="tiny dim">${esc(TYRE_LABELS[s.tyreFrom])} → ${esc(TYRE_LABELS[s.tyreTo])} · pit lane ${(s.totalMs / 1000).toFixed(1)}s · ${s.planned ? 'planned' : 'unplanned'}</div>
            <div class="tiny dim">${esc(s.reason)}</div>
          </div>`;
        }).join('') : '<div class="empty">No stop yet.</div>'}
        <div class="tiny dim mt-8">Pit-lane time includes the speed limit and the stop. Stationary time is the crew work on the car.</div>`;
    }

    if (this.intelTab === 'control') {
      const control = controlInfo(world, race);
      return `
        <div class="row between wrap"><b class="small">${esc(control.active)}</b><span class="badge ${race.flag === 'green' ? 'green' : 'red'}">${race.flag.toUpperCase()}</span></div>
        <div class="tiny mt-8">${esc(control.meaning)}</div>
        <div class="tiny dim mt-8">${esc(control.safetyCar)} ${esc(control.restart)}</div>
        <div class="tiny dim mt-8">AFFECTED CARS</div>
        <div class="tiny">${control.affected.length ? control.affected.map((n) => esc(n)).join(', ') : 'No car is directly affected by the current flag.'}</div>
        <div class="tiny dim mt-8">FLAG GUIDE</div>
        ${flagMeanings(race).map((f) => `<div class="intel-row"><div class="row between wrap"><b class="small">${esc(f.flag)}</b><span class="badge ${f.status === 'ACTIVE' ? 'red' : 'blue'}">${esc(f.status)}</span></div><div class="tiny dim">${esc(f.meaning)}</div></div>`).join('')}
        <div class="tiny dim mt-8">${control.incidents} incident(s) in this session. Race Control pages the marshals through the incident feed.</div>`;
    }

    const w = weatherInfo(race);
    return `
      <div class="intel-grid">
        <div><div class="tiny dim">CONDITION</div><b class="small">${esc(w.condition)}</b></div>
        <div><div class="tiny dim">TRACK WETNESS</div><b class="mono">${w.wetnessPct}%</b></div>
        <div><div class="tiny dim">AIR TEMP</div><b class="mono">${w.airTemp}°C</b></div>
        <div><div class="tiny dim">TRACK TEMP</div><b class="mono">${w.trackTemp}°C</b></div>
        <div><div class="tiny dim">HUMIDITY</div><b class="mono">${w.humidity}%</b></div>
        <div><div class="tiny dim">WIND</div><b class="mono">${esc(w.wind)}</b></div>
      </div>
      <div class="tiny mt-8"><b>Grip:</b> ${esc(w.grip)}</div>
      <div class="tiny mt-8"><b>Wet sections:</b> ${esc(w.wetSections)}</div>
      <div class="tiny dim mt-8">${esc(w.effect)}</div>
      <div class="tiny dim mt-8">Forecast: ${esc(race.weather.forecast)}. Track temperature and tyre temperature come from the race model.</div>`;
  }

  /** Car tab content below the select. Rebuilt alone so the select stays in place. */
  private carBodyHtml(car: RaceCar): string {
    const race = this.race;
    const world = this.world;
    const driver = getDriver(world, car.driverId);
    const team = getTeam(world, car.teamId);
    const tel = carTelemetry(race.circuit, car, this.gapAhead(car));
    const tyre = tyreInfo(car, race.weather);
    const pit = pitStatus(world, race, car);
    const info = explain('car', car.driverId, world, race);
    const badge = car.status === 'running' ? `P${car.position}` : car.status === 'retired' ? 'DNF' : car.status.toUpperCase();
    const open = this.intelOpen.has('car-advanced') ? ' open' : '';
    return `
      <div class="row between wrap mt-8"><b class="small">${esc(driver.name)} · ${esc(team.name)}</b><span class="badge" style="color:${team.color}">${esc(badge)}</span></div>
      <div class="tiny dim">Car ${driver.code} · ${esc(driver.country)} · ${driver.age} years · ${tyre.label} tyre</div>
      <div class="intel-grid mt-8">
        <div><div class="tiny dim">SPEED</div><b class="mono">${tel.speedKph} km/h</b></div>
        <div><div class="tiny dim">GEAR</div><b class="mono">${tel.gear}</b></div>
        <div><div class="tiny dim">RPM (MODEL)</div><b class="mono">${tel.rpm}</b></div>
        <div><div class="tiny dim">DRS</div><b class="mono">${tel.drs}</b></div>
        <div><div class="tiny dim">GAP AHEAD</div><b class="mono">${this.gapAhead(car) === 999 ? '—' : `${this.gapAhead(car).toFixed(1)} s`}</b></div>
        <div><div class="tiny dim">LAST LAP</div><b class="mono">${car.lastLapMs ? formatLapTime(car.lastLapMs) : '—'}</b></div>
        <div><div class="tiny dim">BEST LAP</div><b class="mono">${car.bestLapMs ? formatLapTime(car.bestLapMs) : '—'}</b></div>
        <div><div class="tiny dim">STOPS</div><b class="mono">${car.stops}</b></div>
      </div>
      <div class="tel-bars mt-8">
        <div class="tel-bar"><span>THROTTLE ${tel.throttle}%</span><i style="width:${tel.throttle}%"></i></div>
        <div class="tel-bar brake"><span>BRAKE ${tel.brake}%</span><i style="width:${tel.brake}%"></i></div>
      </div>
      <div class="tiny dim mt-8">SECTORS ${car.sectors ? car.sectors.map((s, i) => `S${i + 1} ${(s / 1000).toFixed(3)}`).join(' · ') : 'pending'}</div>
      <div class="tiny dim mt-8">${esc(info.simple)}</div>
      <details class="mt-8" data-keep="car-advanced"${open}><summary class="tiny dim">Advanced car report</summary><div class="tiny dim" style="margin-top:4px">${esc(info.advanced)}</div></details>
      <div class="row wrap mt-8" style="gap:6px">
        <button class="btn small ghost" data-r-action="intel-tab" data-id="tyres">Tyre report</button>
        <button class="btn small ghost" data-r-action="intel-tab" data-id="pit">Pit strategy</button>
        <button class="btn small ghost" data-r-action="zoom" data-id="follow">Follow on map</button>
      </div>
      <div class="tiny dim mt-8">Telemetry: speed is real (from lap time and track length). Gear, RPM, throttle and brake are model estimates. Fuel is not simulated.</div>`;
  }

  private updateDom(force: boolean): void {
    const race = this.race;
    const lapEl = this.root.querySelector('#race-lap');
    if (lapEl) lapEl.textContent = `LAP ${Math.min(race.lap, race.totalLaps)}/${race.totalLaps}`;
    const clockEl = this.root.querySelector('#race-clock');
    if (clockEl) {
      const secs = Math.floor(race.elapsed);
      const mm = String(Math.floor(secs / 60)).padStart(2, '0');
      const ss = String(secs % 60).padStart(2, '0');
      clockEl.textContent = `${mm}:${ss}`;
    }
    const weatherEl = this.root.querySelector('#race-weather');
    if (weatherEl) weatherEl.textContent = `${race.weather.condition} · ${Math.max(0, Math.min(100, Math.round(race.weather.wetness * 100)))}%`;
    const autoBadge = this.root.querySelector('#auto-badge');
    if (autoBadge) autoBadge.textContent = `AUTO: ${race.autoControl ? 'ON' : 'OFF'}`;
    const autoBtn = this.root.querySelector('#auto-btn');
    if (autoBtn) autoBtn.classList.toggle('primary', race.autoControl);
    this.updateIntel();

    const meta = FLAG_META[race.flag];
    const flagEl = this.root.querySelector('#race-flag');
    if (flagEl) flagEl.textContent = meta.label;
    const swatch = this.root.querySelector('#flag-swatch');
    if (swatch) swatch.className = `flag-swatch ${meta.cls}`;
    const scState = this.root.querySelector('#sc-state');
    if (scState) {
      scState.textContent =
        race.status === 'suspended'
          ? 'SUSPENDED'
          : race.flag === 'sc'
            ? `SC · LAP ${Math.max(race.lap, race.safetyCarUntilLap)}`
            : race.flag === 'vsc'
              ? 'VSC ACTIVE'
              : 'LIVE';
      (scState as HTMLElement).style.color = race.status === 'suspended' ? 'var(--red)' : race.flag === 'green' ? 'var(--green)' : 'var(--yellow)';
    }

    const weatherBox = this.root.querySelector('#weather-box');
    if (weatherBox) {
      weatherBox.innerHTML = `<b>${esc(race.weather.condition)}</b> · Track ${Math.round(48 + race.weather.wetness * 6)}°C · ${Math.max(0, Math.min(100, Math.round(race.weather.wetness * 100)))}% wet<br><span class="dim">Forecast: ${esc(race.weather.forecast)}</span>`;
    }

    const rows = timingTower(this.world);
    const leader = rows[0];
    const leaderBox = this.root.querySelector('#leader-box');
    if (leaderBox) leaderBox.innerHTML = leader ? `P1 · <b style="color:${leader.color}">${esc(leader.code)}</b> ${esc(leader.name)}` : '—';

    const sectorEl = this.root.querySelector('#sector-strip');
    if (sectorEl) {
      const leaderCar = race.cars.find((c) => c.position === 1);
      const splits = leaderCar?.sectors;
      const code = leaderCar ? getDriver(this.world, leaderCar.driverId).code : '—';
      sectorEl.innerHTML = splits
        ? `<span>${esc(code)} S1 <b>${(splits[0] / 1000).toFixed(3)}</b></span><span>S2 <b>${(splits[1] / 1000).toFixed(3)}</b></span><span>S3 <b>${(splits[2] / 1000).toFixed(3)}</b></span>`
        : `<span class="dim">SECTOR TIMES · PENDING</span>`;
    }

    const tbody = this.root.querySelector('#timing-body');
    if (tbody) {
      tbody.innerHTML = rows
        .map((r) => {
          const cls = r.status === 'retired' ? 'retired' : r.status === 'dsq' ? 'dsq' : r.position === 1 ? 'leader' : r.pitting ? 'pitting' : '';
          const tyreColor = TYRE_COLORS[r.tyre as Tyre] ?? '#ccc';
          const wearTone = r.wear > 75 ? 'color:#ff7b76' : r.wear > 45 ? 'color:#ffd400' : 'color:#8a99b3';
          return `<tr class="${cls}" data-r-action="intel-car" data-id="${r.driverId}" title="Open the car page">
            <td class="tpos">${r.status === 'retired' ? '—' : r.status === 'dsq' ? 'DSQ' : r.position}</td>
            <td><span class="team-bar" style="background:${r.color}"></span><span class="tname">${esc(r.name)}</span><span class="tcode">${esc(r.code)} · ${esc(r.teamName)}${r.notes.length ? ` · ${esc(r.notes.join(' '))}` : r.penalty ? ` · +${r.penalty}s` : ''}</span></td>
            <td>${r.status === 'retired' ? '<span style="color:#ff7b76">DNF</span>' : r.status === 'dsq' ? 'DSQ' : r.pitting ? 'PIT' : esc(r.gap)}</td>
            <td title="Wear ${r.wear}%"><span class="tyre-chip" style="background:${tyreColor}">${TYRE_LABELS[r.tyre as Tyre]}</span> <span style="${wearTone}">${r.wear}%</span></td>
            <td>${r.stops}</td>
            <td>${esc(r.lastLap)}</td>
          </tr>`;
        })
        .join('');
    }

    if (force || race.incidents.length !== this.lastIncidentCount) {
      this.lastIncidentCount = race.incidents.length;
      const box = this.root.querySelector('#incident-body');
      if (box) {
        const open = race.incidents.filter((i) => !i.handled);
        const count = this.root.querySelector('#incident-count');
        if (count) count.textContent = `${open.length} OPEN`;
        box.innerHTML = race.incidents.length
          ? race.incidents
              .slice(0, 12)
              .map((inc) => {
                const sev = inc.severity === 'high' ? 'red' : inc.severity === 'medium' ? 'yellow' : 'blue';
                return `<div class="incident-card">
                  <div class="ih"><div><span class="badge ${sev}">${inc.severity}</span> <b class="small">Lap ${inc.lap} · ${inc.type.replace('-', ' ')}</b></div>
                  <span class="tiny dim">${inc.handled ? 'HANDLED' : 'OPEN'}</span></div>
                  <div class="idesc">${esc(inc.description)}</div>
                  <div class="irec">${esc(inc.recommended)}</div>
                  <div class="iact">
                    ${inc.caseId ? `<span class="badge teal">Investigation opened</span>` : `<button class="btn small" data-r-action="investigate" data-id="${inc.id}">Open investigation</button>`}
                    <button class="btn small ghost" data-r-action="end" style="display:none"></button>
                  </div>
                </div>`;
              })
              .join('')
          : '<div class="empty">No incidents. The session is running cleanly.</div>';
      }
    }

    if (force || race.log.length !== this.lastLogCount) {
      this.lastLogCount = race.log.length;
      const log = this.root.querySelector('#log-body');
      if (log) {
        log.innerHTML = race.log
          .slice(0, 40)
          .map((l) => `<div class="log-row ${l.kind}"><span class="lt">${formatClock(l.t)}</span><span class="lm">${esc(l.text)}</span></div>`)
          .join('');
      }
    }
    this.updateSpeedButtons();
    this.syncStewardPanel();
  }

  /* ---------------------------------------------------------------- */
  /* Canvas                                                           */
  /* ---------------------------------------------------------------- */

  private resizeCanvas = (): void => {
    if (!this.canvas) return;
    const rect = this.canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    this.canvas.width = Math.round(rect.width * dpr);
    this.canvas.height = Math.round(rect.height * dpr);
    this.geometry = null;
  };

  private buildGeometry(w: number, h: number): { pts: [number, number][]; cum: number[]; total: number; width: number; height: number } {
    const layout = this.race.circuit.layout;
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const [x, y] of layout) {
      minX = Math.min(minX, x); maxX = Math.max(maxX, x);
      minY = Math.min(minY, y); maxY = Math.max(maxY, y);
    }
    const pad = Math.min(w, h) * 0.09 + 10;
    const scale = Math.min((w - pad * 2) / (maxX - minX), (h - pad * 2) / (maxY - minY));
    const ox = (w - (maxX - minX) * scale) / 2 - minX * scale;
    const oy = (h - (maxY - minY) * scale) / 2 - minY * scale;
    const pts = layout.map(([x, y]) => [x * scale + ox, y * scale + oy] as [number, number]);
    pts.push(pts[0]);
    const cum = [0];
    let total = 0;
    for (let i = 1; i < pts.length; i++) {
      total += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
      cum.push(total);
    }
    return { pts, cum, total, width: w, height: h };
  }

  private pointAt(frac: number): { x: number; y: number; angle: number } {
    const g = this.geometry;
    if (!g) return { x: 0, y: 0, angle: 0 };
    let f = frac % 1;
    if (f < 0) f += 1;
    const target = f * g.total;
    let lo = 0, hi = g.cum.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (g.cum[mid] < target) lo = mid + 1;
      else hi = mid;
    }
    const i = Math.max(1, lo);
    const segLen = g.cum[i] - g.cum[i - 1] || 1;
    const t = (target - g.cum[i - 1]) / segLen;
    const a = g.pts[i - 1];
    const b = g.pts[i];
    return {
      x: a[0] + (b[0] - a[0]) * t,
      y: a[1] + (b[1] - a[1]) * t,
      angle: Math.atan2(b[1] - a[1], b[0] - a[0]),
    };
  }

  private draw(): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = this.canvas.width / dpr;
    const h = this.canvas.height / dpr;
    if (w < 10 || h < 10) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    // Backdrop.
    const bg = ctx.createRadialGradient(w / 2, h / 2, 20, w / 2, h / 2, Math.max(w, h) * 0.7);
    bg.addColorStop(0, '#0d141f');
    bg.addColorStop(1, '#060910');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = 'rgba(255,255,255,0.028)';
    ctx.lineWidth = 1;
    for (let x = 0; x < w; x += 40) {
      ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, h); ctx.stroke();
    }
    for (let y = 0; y < h; y += 40) {
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke();
    }

    const key = `${Math.round(w)}x${Math.round(h)}`;
    if (!this.geometry || this.geometryKey !== key) {
      this.geometry = this.buildGeometry(w, h);
      this.geometryKey = key;
    }
    const g = this.geometry;
    const roadW = Math.max(12, Math.min(34, Math.min(w, h) * 0.05));

    // Camera: zoom and follow. All track and car drawing sits inside this frame.
    ctx.save();
    if (this.zoom !== 1 || this.followId) {
      const followCar = this.followId ? this.race.cars.find((c) => c.driverId === this.followId) : null;
      const focus = followCar ? this.pointAt(followCar.status === 'finished' ? 0.999 : followCar.distance) : { x: w / 2, y: h / 2 };
      ctx.translate(w / 2, h / 2);
      ctx.scale(this.zoom, this.zoom);
      ctx.translate(-focus.x, -focus.y);
    }

    const path = new Path2D();
    g.pts.forEach((p, i) => (i === 0 ? path.moveTo(p[0], p[1]) : path.lineTo(p[0], p[1])));
    path.closePath();

    // Outer glow / verge.
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.strokeStyle = '#0a0f18';
    ctx.lineWidth = roadW + 12;
    ctx.stroke(path);
    // Kerbs (alternating red/white).
    ctx.save();
    ctx.setLineDash([9, 9]);
    ctx.strokeStyle = '#e9edf5';
    ctx.lineWidth = roadW + 4;
    ctx.stroke(path);
    ctx.lineDashOffset = 9;
    ctx.strokeStyle = '#c81020';
    ctx.stroke(path);
    ctx.restore();
    // Asphalt.
    ctx.strokeStyle = '#242d3d';
    ctx.lineWidth = roadW;
    ctx.stroke(path);
    ctx.strokeStyle = 'rgba(255,255,255,0.05)';
    ctx.lineWidth = roadW * 0.62;
    ctx.stroke(path);
    // Centre line.
    ctx.save();
    ctx.setLineDash([3, 12]);
    ctx.strokeStyle = 'rgba(255,255,255,0.16)';
    ctx.lineWidth = 1;
    ctx.stroke(path);
    ctx.restore();

    // Sector markers.
    for (const frac of [1 / 3, 2 / 3]) {
      const p = this.pointAt(frac);
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(p.angle);
      ctx.fillStyle = 'rgba(255,212,0,0.7)';
      ctx.fillRect(-1, -roadW / 2, 2, roadW);
      ctx.restore();
    }

    // Start / finish line.
    const start = this.pointAt(0);
    ctx.save();
    ctx.translate(start.x, start.y);
    ctx.rotate(start.angle);
    const cells = 7;
    const cw = roadW / cells;
    for (let i = 0; i < cells; i++) {
      ctx.fillStyle = i % 2 === 0 ? '#f2f4f8' : '#11151c';
      ctx.fillRect(-2, -roadW / 2 + i * cw, 4, cw);
    }
    ctx.fillStyle = '#f2f4f8';
    ctx.fillRect(-2, -roadW / 2, 4, 2);
    ctx.restore();

    // Pit lane label near start.
    ctx.save();
    ctx.translate(start.x, start.y);
    ctx.rotate(start.angle);
    ctx.fillStyle = 'rgba(255,255,255,0.35)';
    ctx.font = `700 ${Math.max(7, Math.min(11, w * 0.011))}px ${getComputedStyle(document.body).fontFamily}`;
    ctx.fillText('PIT LANE', -6, roadW / 2 + 16);
    ctx.restore();

    // Cars.
    const ordered = [...this.race.cars].sort((a, b) => b.position - a.position);
    for (const car of ordered) {
      if (car.status === 'retired') continue;
      const frac = car.status === 'finished' ? 0.999 : car.distance;
      const pos = this.pointAt(frac);
      const team = getTeam(this.world, car.teamId);
      const driver = getDriver(this.world, car.driverId);
      const size = Math.max(7, Math.min(15, Math.min(w, h) * 0.019));
      ctx.save();
      ctx.translate(pos.x, pos.y);
      ctx.rotate(pos.angle);
      if (car.status === 'dsq') ctx.globalAlpha = 0.35;
      // shadow
      ctx.fillStyle = 'rgba(0,0,0,0.45)';
      ctx.beginPath();
      roundRect(ctx, -size * 0.62 + 1, -size * 0.32 + 1.5, size * 1.24, size * 0.64, 2.5);
      ctx.fill();
      // body
      ctx.fillStyle = team.color;
      ctx.strokeStyle = car.position === 1 ? '#ffffff' : 'rgba(0,0,0,0.55)';
      ctx.lineWidth = car.position === 1 ? 1.4 : 1;
      ctx.beginPath();
      roundRect(ctx, -size * 0.62, -size * 0.32, size * 1.24, size * 0.64, 2.5);
      ctx.fill();
      ctx.stroke();
      // cockpit + front wing
      ctx.fillStyle = 'rgba(0,0,0,0.55)';
      ctx.fillRect(-size * 0.1, -size * 0.16, size * 0.34, size * 0.32);
      ctx.fillStyle = 'rgba(255,255,255,0.75)';
      ctx.fillRect(size * 0.34, -size * 0.42, size * 0.16, size * 0.84);
      if (car.pitTimer > 0) {
        ctx.fillStyle = '#ffd400';
        ctx.fillRect(-size * 0.5, -size * 0.5, size, size * 0.14);
      }
      ctx.restore();

      // Driver code label for the top half of the field.
      if (car.position <= 10) {
        const fs = Math.max(6.5, Math.min(9, size * 0.72));
        ctx.font = `800 ${fs}px ${getComputedStyle(document.body).fontFamily}`;
        const label = driver.code;
        const tw = ctx.measureText(label).width;
        const lx = pos.x + Math.cos(pos.angle + Math.PI / 2) * (size + 5) - tw / 2;
        const ly = pos.y + Math.sin(pos.angle + Math.PI / 2) * (size + 5) + fs * 0.35;
        ctx.fillStyle = 'rgba(5,8,13,0.75)';
        ctx.beginPath();
        roundRect(ctx, lx - 2.5, ly - fs, tw + 5, fs + 3, 2);
        ctx.fill();
        ctx.fillStyle = team.color === '#ffffff' || team.color === '#e8e8e8' ? '#d8dde8' : team.color;
        ctx.fillText(label, lx, ly);
      }
    }

    // Safety car marker on the pit exit.
    if (this.race.flag === 'sc') {
      const p = this.pointAt(0.003);
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.fillStyle = '#ff8000';
      ctx.beginPath();
      roundRect(ctx, -5, -4, 10, 8, 2);
      ctx.fill();
      ctx.fillStyle = '#000';
      ctx.font = '700 6px sans-serif';
      ctx.fillText('SC', -4, 2.5);
      ctx.restore();
    }

    ctx.restore();

    // Weather overlay.
    if (this.race.weather.wetness > 0.18) {
      const t = performance.now() / 1000;
      ctx.strokeStyle = `rgba(150,190,255,${0.10 + this.race.weather.wetness * 0.16})`;
      ctx.lineWidth = 1;
      for (const drop of this.rain) {
        const y = ((drop.y + t * drop.sp) % 1) * h;
        const x = ((drop.x + t * 0.05 * drop.sp) % 1) * w;
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(x - 2, y + drop.len);
        ctx.stroke();
      }
    }

    // Flag tint.
    if (this.race.flag === 'red') {
      ctx.fillStyle = 'rgba(225,6,0,0.08)';
      ctx.fillRect(0, 0, w, h);
    } else if (this.race.flag !== 'green') {
      ctx.fillStyle = 'rgba(255,212,0,0.035)';
      ctx.fillRect(0, 0, w, h);
    }
  }

  /* ---------------------------------------------------------------- */
  /* Gamepad                                                          */
  /* ---------------------------------------------------------------- */

  private pollGamepad(now: number): void {
    if (now - this.padTimer < 200) return;
    this.padTimer = now;
    if (!navigator.getGamepads) return;
    const pads = navigator.getGamepads();
    const pad = pads && pads[0];
    if (!pad) return;
    const pressed = (i: number) => !!pad.buttons[i]?.pressed;
    const edge = (i: number) => pressed(i) && !this.padPrev[i];
    if (edge(0)) this.paused = !this.paused;
    if (edge(3)) this.clickAction('flag', 'yellow');
    if (edge(2)) this.clickAction('flag', 'vsc');
    if (edge(1)) this.clickAction('flag', 'red');
    if (edge(9)) {
      this.race.speed = Math.min(3, this.race.speed + 1);
    }
    this.padPrev = pad.buttons.map((b) => b.pressed);
  }

  destroy(): void {
    this.destroyed = true;
    if (this.stewardTimer) window.clearTimeout(this.stewardTimer);
    audio.stopEngine();
    cancelAnimationFrame(this.raf);
    this.root.removeEventListener('click', this.onClick);
    this.root.removeEventListener('toggle', this.onToggle, true);
    window.removeEventListener('keydown', this.onKey);
    window.removeEventListener('resize', this.resizeCanvas);
    this.root.innerHTML = '';
  }
}

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function formatClock(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function esc(text: string | number): string {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export { formatGap, formatLapTime };
