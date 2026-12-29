import type { World } from '../engine/types';
import { getDriver, getTeam } from '../engine/world';
import {
  activeQuali,
  qualiAction,
  qualiClockText,
  qualiLeaderboard,
  runInstantQualifying,
  stagePlan,
  stepQualifying,
} from '../engine/qualifying';
import { formatLapTime } from '../engine/rng';
import { esc } from './raceview';
import { audio } from './audio';

export interface QualifyingViewCallbacks {
  toast: (message: string, tone?: 'good' | 'bad') => void;
  autosave: () => void;
  startRace: (grid: NonNullable<World['quali']>['grid']) => void;
  exit: () => void;
}

export class QualifyingView {
  private root: HTMLElement;
  private world: World;
  private cb: QualifyingViewCallbacks;
  private raf = 0;
  private lastFrame = 0;
  private lastDom = 0;
  private paused = false;
  private destroyed = false;
  private lastStage = -1;
  private announcedFinish = false;
  private lastBest = new Map<string, number | null>();
  private lastPos = new Map<string, number>();
  private onKey = (e: KeyboardEvent) => this.handleKey(e);

  constructor(root: HTMLElement, world: World, cb: QualifyingViewCallbacks) {
    this.root = root;
    this.world = world;
    this.cb = cb;
    if (!activeQuali(world)) {
      throw new Error('No qualifying session for this round.');
    }
    this.build();
    this.root.addEventListener('click', this.onClick);
    window.addEventListener('keydown', this.onKey);
    window.scrollTo(0, 0);
    const q = world.quali!;
    this.lastStage = q.stageIndex;
    this.updateDom(true);
    if (q.finished) this.announceFinish();
    audio.startLights();
    this.lastFrame = performance.now();
    this.loop();
  }

  private get q() {
    return this.world.quali!;
  }

  private build(): void {
    const q = this.q;
    const circuit = q.circuit;
    const plan = stagePlan(this.world);
    this.root.innerHTML = `
      <div class="race-shell quali-shell">
        <div class="race-top">
          <button class="brand" data-q-action="exit" title="Save and return to headquarters">
            <span class="brand-mark">FIA</span>
            <span class="brand-text"><strong>FIA</strong><span>Qualifying</span></span>
          </button>
          <div class="race-title">
            <div class="r1">${esc(circuit.name)}</div>
            <div class="r2">${esc(this.world.year)} · Round ${q.round} · ${esc(circuit.country)} · Qualifying</div>
          </div>
          <div class="race-live">QUALIFYING</div>
          <div class="spacer"></div>
          <div class="row small">
            <span class="badge" id="q-stage-badge">${esc(q.stageName)}</span>
            <span class="badge teal" id="q-clock-badge">${qualiClockText(q.clock)}</span>
            <span class="badge" id="q-flag-badge">GREEN</span>
          </div>
          <div class="speed" role="group" aria-label="Session speed">
            <button class="btn ghost small" data-q-action="speed" data-id="1">1×</button>
            <button class="btn ghost small" data-q-action="speed" data-id="2">2×</button>
            <button class="btn ghost small" data-q-action="speed" data-id="4">4×</button>
            <button class="btn ghost small" data-q-action="pause" id="q-pause">PAUSE</button>
            <button class="btn ghost small" data-q-action="audio" id="q-audio">SFX ${audio.enabled ? 'ON' : 'OFF'}</button>
          </div>
        </div>

        <div class="quali-wrap">
          <section class="panel quali-hero">
            <div class="panel-head"><h3>Session control</h3><span class="tiny muted">${plan.length} STAGE${plan.length > 1 ? 'S' : ''}</span></div>
            <div class="panel-body">
              <div class="q-stage" id="q-stage">${esc(q.stageName)}</div>
              <div class="q-clock" id="q-clock">${qualiClockText(q.clock)}</div>
              <div class="q-bar"><span id="q-bar"></span></div>
              <div class="q-detail" id="q-detail"></div>
              <div class="q-facts">
                <div><b id="q-running">0</b><span>ON TRACK</span></div>
                <div><b id="q-out">0</b><span>ELIMINATED</span></div>
                <div><b id="q-pole">—</b><span>POLE</span></div>
              </div>
              <div class="q-grid" id="q-grid" hidden></div>
              <button class="btn primary block mt-16" data-q-action="start" id="q-start" disabled>Start Grand Prix →</button>
              <div class="tiny dim mt-8">The grid comes from this session. Deleted laps and penalties move drivers on the grid.</div>
            </div>
          </section>

          <section class="panel timing-panel">
            <div class="panel-head">
              <h3>Live classification</h3>
              <span class="tiny mono" id="q-count">${q.cars.length} CARS</span>
            </div>
            <div class="timing-scroll">
              <table class="timing-table qualify-table">
                <thead><tr><th>P</th><th>Driver</th><th>Team</th><th>Best</th><th>Gap</th><th>Laps</th><th>Status</th></tr></thead>
                <tbody id="q-body"></tbody>
              </table>
            </div>
          </section>
        </div>

        <div class="race-lower quali-lower">
          <div class="panel">
            <div class="panel-head"><h3>FIA qualifying decisions</h3><span class="badge teal">YOU DECIDE</span></div>
            <div class="panel-body">
              <div class="row between wrap" style="margin-bottom:8px">
                <div class="tiny muted">SELECT A DRIVER, THEN ACT</div>
                <span class="tiny dim" id="q-sweeps">Sweeps left: 3</span>
              </div>
              <div class="penalty-bar">
                <select id="q-driver" aria-label="Select a driver">
                  ${q.cars
                    .map((c) => {
                      const d = getDriver(this.world, c.driverId);
                      return `<option value="${c.driverId}">${esc(d.code)} · ${esc(d.name)} · ${esc(getTeam(this.world, c.teamId).short)}</option>`;
                    })
                    .join('')}
                </select>
                <button class="btn small" data-q-action="send-out">Send out</button>
                <button class="btn small" data-q-action="delete-lap">Delete lap</button>
                <button class="btn small" data-q-action="grid3">+3 grid</button>
              </div>
              <div class="flag-btns mt-8">
                <button class="btn small" data-q-action="sweep">Track limits sweep</button>
                <button class="btn small" data-q-action="red">Red flag</button>
                <button class="btn small" data-q-action="resume">Resume</button>
                <button class="btn ghost small" data-q-action="simulate">Simulate to end</button>
              </div>
              <div class="tiny dim mt-8">Deleting a lap costs the driver the time. Grid penalties push the driver back after the session. A red flag stops the clock for everyone.</div>
            </div>
          </div>

          <div class="panel">
            <div class="panel-head"><h3>Session notes</h3><span class="tiny muted">RACE CONTROL</span></div>
            <div class="panel-body log-list" id="q-log" style="max-height:220px;overflow-y:auto"></div>
          </div>
        </div>
      </div>
    `;
  }

  private onClick = (e: MouseEvent): void => {
    const el = (e.target as HTMLElement).closest<HTMLElement>('[data-q-action]');
    if (!el) return;
    audio.unlock();
    const action = el.dataset.qAction ?? '';
    const id = el.dataset.id ?? '';
    if (action === 'exit') {
      this.cb.autosave();
      this.destroy();
      this.cb.exit();
      return;
    }
    if (action === 'speed') {
      this.q.speed = Number(id);
      this.paused = false;
      (this.root.querySelector('#q-pause') as HTMLElement).textContent = 'PAUSE';
      this.updateDom(true);
      audio.click();
      return;
    }
    if (action === 'pause') {
      this.paused = !this.paused;
      el.textContent = this.paused ? 'RESUME' : 'PAUSE';
      audio.click();
      return;
    }
    if (action === 'audio') {
      const on = audio.toggle();
      el.textContent = `SFX ${on ? 'ON' : 'OFF'}`;
      this.cb.toast(`Interface audio ${on ? 'on' : 'off'}.`);
      return;
    }
    if (action === 'start') {
      if (!this.q.finished || !this.q.grid) {
        this.cb.toast('Finish qualifying first.', 'bad');
        return;
      }
      audio.confirm();
      this.destroy();
      this.cb.startRace(this.q.grid);
      return;
    }
    if (action === 'simulate') {
      if (this.q.finished) {
        this.cb.toast('The grid is already set.');
        return;
      }
      runInstantQualifying(this.world);
      this.paused = false;
      audio.chequered();
      this.announceFinish();
      this.cb.autosave();
      this.updateDom(true);
      this.cb.toast('Qualifying simulated. The grid is set.', 'good');
      return;
    }

    const driverId = (this.root.querySelector('#q-driver') as HTMLSelectElement | null)?.value;
    const map: Record<string, 'delete-lap' | 'grid3' | 'sweep' | 'red' | 'resume' | 'send-out'> = {
      'send-out': 'send-out',
      'delete-lap': 'delete-lap',
      grid3: 'grid3',
      sweep: 'sweep',
      red: 'red',
      resume: 'resume',
    };
    const mapped = map[action];
    if (!mapped) return;
    const res = qualiAction(this.world, mapped, driverId);
    if (!res.ok) {
      audio.warning();
      this.cb.toast(res.message, 'bad');
    } else {
      if (mapped === 'red' || mapped === 'resume') audio.flag(mapped === 'red' ? 'red' : 'green');
      else if (mapped === 'send-out') audio.confirm();
      else if (mapped === 'grid3' || mapped === 'delete-lap' || mapped === 'sweep') audio.penalty();
      this.cb.toast(res.message, 'good');
      this.cb.autosave();
    }
    this.updateDom(true);
  };

  private handleKey(e: KeyboardEvent): void {
    const tag = (e.target as HTMLElement)?.tagName;
    if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
    if (e.key === ' ') {
      e.preventDefault();
      this.paused = !this.paused;
      const b = this.root.querySelector('#q-pause') as HTMLElement | null;
      if (b) b.textContent = this.paused ? 'RESUME' : 'PAUSE';
    } else if (e.key.toLowerCase() === 'r') {
      const btn = this.root.querySelector('[data-q-action="red"]') as HTMLElement | null;
      btn?.click();
    }
  }

  private loop = (): void => {
    if (this.destroyed) return;
    const now = performance.now();
    const dt = Math.min(150, now - this.lastFrame);
    this.lastFrame = now;
    if (!this.paused && !this.q.finished) {
      stepQualifying(this.world, dt);
      if (this.q.stageIndex !== this.lastStage) {
        this.lastStage = this.q.stageIndex;
        audio.stage();
        this.cb.autosave();
      }
      if (this.q.finished) {
        audio.chequered();
        this.announceFinish();
        this.cb.autosave();
      }
    }
    if (now - this.lastDom > 120) {
      this.updateDom(false);
      this.lastDom = now;
    }
    this.raf = requestAnimationFrame(this.loop);
  };

  private announceFinish(): void {
    if (this.announcedFinish) return;
    this.announcedFinish = true;
    const grid = this.q.grid ?? [];
    const pole = grid[0] ? getDriver(this.world, grid[0].driverId) : null;
    if (pole) this.cb.toast(`Grid set. ${pole.name} takes pole position.`, 'good');
  }

  private updateDom(force: boolean): void {
    const q = this.q;
    const round = q.circuit;
    const plan = stagePlan(this.world);
    const stageEl = this.root.querySelector('#q-stage');
    if (stageEl) stageEl.textContent = q.stageName;
    const clockEl = this.root.querySelector('#q-clock');
    if (clockEl) {
      clockEl.textContent = qualiClockText(q.clock);
      clockEl.classList.toggle('urgent', q.clock <= 10 && !q.finished);
    }
    const badge = this.root.querySelector('#q-clock-badge');
    if (badge) badge.textContent = q.finished ? 'CHEQUERED' : qualiClockText(q.clock);
    const stageBadge = this.root.querySelector('#q-stage-badge');
    if (stageBadge) stageBadge.textContent = q.stageName;
    const flagBadge = this.root.querySelector('#q-flag-badge');
    if (flagBadge) {
      flagBadge.textContent = q.finished ? 'FINISHED' : q.flag === 'red' ? 'RED FLAG' : 'GREEN';
      flagBadge.className = `badge ${q.flag === 'red' ? 'red' : q.finished ? 'teal' : 'green'}`;
    }
    const bar = this.root.querySelector('#q-bar') as HTMLElement | null;
    if (bar) bar.style.width = `${Math.max(0, Math.min(100, (q.clock / q.stageClock) * 100))}%`;
    const detail = this.root.querySelector('#q-detail');
    if (detail) detail.textContent = q.finished ? 'The grid is set. Start the Grand Prix when ready.' : (plan[q.stageIndex]?.detail ?? '');
    const running = this.root.querySelector('#q-running');
    if (running) running.textContent = String(q.cars.filter((c) => !c.out).length);
    const out = this.root.querySelector('#q-out');
    if (out) out.textContent = String(q.cars.filter((c) => c.out).length);
    const pole = q.cars.reduce<number | null>((min, c) => (c.bestMs != null && (min == null || c.bestMs < min) ? c.bestMs : min), null);
    const poleEl = this.root.querySelector('#q-pole');
    if (poleEl) poleEl.textContent = formatLapTime(pole);
    const sweeps = this.root.querySelector('#q-sweeps');
    if (sweeps) sweeps.textContent = `Sweeps left: ${Math.max(0, 3 - q.sweeps)}`;

    const rows = qualiLeaderboard(this.world);
    const body = this.root.querySelector('#q-body');
    if (body) {
      body.innerHTML = rows
        .map((r) => {
          const best = formatLapTime(r.bestMs);
          const fresh = force || (this.lastBest.get(r.driverId) !== (r.bestMs ?? null) && r.bestMs != null);
          const moved = this.lastPos.get(r.driverId) !== r.position;
          const cls = [r.out ? 'q-out-row' : '', fresh ? 'flash' : '', moved ? 'moved' : ''].filter(Boolean).join(' ');
          return `<tr class="${cls}">
            <td class="mono">${r.position}</td>
            <td><span class="team-pip" style="background:${r.color}"></span> <b>${esc(r.code)}</b> <span class="tiny dim">${esc(r.name)}</span></td>
            <td class="tiny muted">${esc(r.teamName)}</td>
            <td class="mono">${best}</td>
            <td class="mono tiny ${r.gap === 'POLE' ? 'teal-text' : 'muted'}">${r.gap}</td>
            <td class="mono tiny">${r.lapCount}</td>
            <td class="tiny ${r.out ? 'red-text' : 'dim'}">${esc(r.note || (r.out ? 'OUT' : q.flag === 'red' ? 'SUSPENDED' : 'RUNNING'))}</td>
          </tr>`;
        })
        .join('');
    }
    this.lastBest = new Map(rows.map((r) => [r.driverId, r.bestMs]));
    this.lastPos = new Map(rows.map((r) => [r.driverId, r.position]));

    const log = this.root.querySelector('#q-log');
    if (log) {
      log.innerHTML = q.log
        .slice(0, 14)
        .map((l) => `<div class="log-line ${l.kind}"><span class="mono tiny dim">${qualiClockText(q.clock)}</span> ${esc(l.text)}</div>`)
        .join('');
    }

    const gridEl = this.root.querySelector('#q-grid') as HTMLElement | null;
    const startBtn = this.root.querySelector('#q-start') as HTMLButtonElement | null;
    if (startBtn) startBtn.disabled = !q.finished;
    if (gridEl) {
      if (q.finished && q.grid) {
        gridEl.hidden = false;
        gridEl.innerHTML = `<div class="q-grid-head"><span class="badge teal">GRID SET</span><span class="tiny dim">${esc(round.name)}</span></div>
          ${q.grid
            .slice(0, 10)
            .map((g) => {
              const d = getDriver(this.world, g.driverId);
              const t = getTeam(this.world, d.teamId);
              return `<div class="q-grid-row"><span class="mono">${g.position}</span><span class="team-pip" style="background:${t.color}"></span><b>${esc(d.code)}</b><span class="tiny muted">${esc(t.short)}</span></div>`;
            })
            .join('')}`;
      } else {
        gridEl.hidden = true;
      }
    }

    this.root.querySelectorAll<HTMLElement>('[data-q-action="speed"]').forEach((b) => {
      b.classList.toggle('primary', Number(b.dataset.id) === q.speed);
    });
  }

  destroy(): void {
    this.destroyed = true;
    cancelAnimationFrame(this.raf);
    this.root.removeEventListener('click', this.onClick);
    window.removeEventListener('keydown', this.onKey);
  }
}
