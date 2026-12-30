import type {
  CameraMode,
  CameraPrefs,
  Flag,
  RaceCar,
  RaceState,
  StewardIncident,
  StewardPenalty,
  Tyre,
  World,
} from '../engine/types';
import {
  endRaceNow,
  finalizeRace,
  lapFractionOf,
  openCaseFromIncident,
  racePenalty,
  restartRace,
  setRaceFlag,
  setPitLaneClosed,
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
  RULEBOOK_MODEL_NOTE,
} from '../engine/stewards';
import { TYRE_COLORS, TYRE_LABELS } from '../engine/data';
import { clamp, formatGap, formatLapTime } from '../engine/rng';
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
import { buildTrack, trackLimitState, wheelNames, type TrackGeo } from '../engine/track';
import {
  CAMERA_MODES,
  CAMERA_DISTANCE_MAX,
  CAMERA_DISTANCE_MIN,
  CAMERA_SMOOTH_MAX,
  CAMERA_SMOOTH_MIN,
  CAMERA_SPEED_MAX,
  CAMERA_SPEED_MIN,
  CAMERA_ZOOM_MAX,
  CAMERA_ZOOM_MIN,
  defaultCamera,
  modeInfo,
  normaliseCamera,
  resolveCamera,
  shouldAutoSwitch,
  smoothFocus,
  type CamCar,
  type CameraView,
} from '../engine/camera';
import {
  REPLAY_SPEEDS,
  replayMarkers,
  replayRange,
  replayStatesAt,
  replayWindow,
} from '../engine/replay';
import { drawF1Car, inkOn, teamAccent } from './carrender';
import { buildScreenTrack, drawTrack, screenPointAt, type ScreenTrack } from './trackrender';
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

/** One car in the current view: live racing or a recorded replay frame. */
interface FrameCar {
  id: string;
  distance: number;
  lat: number;
  yaw: number;
  status: string;
  /** Lap fraction 0-1 used for drawing. */
  frac: number;
  /** True for recorded frames. */
  replay: boolean;
}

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
  private trackGeo: TrackGeo;
  private screenTrack: ScreenTrack | null = null;
  private screenKey = '';
  private rain: { x: number; y: number; len: number; sp: number }[] = [];
  private lastIncidentCount = -1;
  private lastLogCount = -1;
  private padPrev: boolean[] = [];
  private padTimer = 0;
  private stewardIncident: StewardIncident | null = null;
  private stewardTimer: number | null = null;
  private stewardScreen: ScreenTrack | null = null;
  private stewardScreenKey = '';
  private stewardReplayT = 0;
  private stewardPlaying = true;
  private stewardLastT = 0;
  private intelTab: IntelTab = 'feed';
  /** Details the player opened, kept open across live updates. */
  private intelOpen = new Set<string>();
  private intelDriver: string | null = null;
  private intelCorner = 1;
  private intelLast = 0;

  /* Camera */
  private cam: CameraPrefs;
  /** Sector chosen for a player yellow flag. null = whole track. */
  private flagSector: 1 | 2 | 3 | null = null;
  private camView: CameraView;
  private camFrac = 0;
  private camLat = 0;
  private camZoomS = 1;
  private camInit = false;
  private camSnap = true;
  private camPanelOpen = false;
  private panX = 0;
  private panY = 0;
  private pointers = new Map<number, { x: number; y: number }>();
  private dragging = false;
  private pinchDist = 0;
  private incidentSeen: string | null = null;
  private wheelSaveTimer: number | null = null;

  /* Replay */
  private replayOn = false;
  private replayT = 0;
  private replayPlaying = false;
  private replaySpeed = 1;

  private onKey = (e: KeyboardEvent) => this.handleKey(e);

  constructor(root: HTMLElement, world: World, cb: RaceViewCallbacks) {
    this.root = root;
    this.world = world;
    this.cb = cb;
    if (!world.lastRace) throw new Error('No active race');
    this.race = world.lastRace;
    this.trackGeo = buildTrack(this.race.circuit);
    this.cam = normaliseCamera(world.camera);
    this.world.camera = this.cam;
    this.incidentSeen = this.race.incidents[0]?.id ?? null;
    this.camView = resolveCamera(this.cam, this.race);
    this.build();
    this.attachEvents();
    this.resizeCanvas();
    this.syncCamUi();
    this.updateReplayBar();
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
    const targets = this.race.cars
      .map((c) => ({ c, d: getDriver(this.world, c.driverId) }))
      .sort((a, b) => a.c.grid - b.c.grid)
      .map(({ c, d }) => `<option value="${c.driverId}">#${d.number} ${esc(d.code)} · ${esc(d.name)}</option>`)
      .join('');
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
          <div class="race-live" id="race-live">LIVE</div>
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
                <button class="btn ghost small" data-r-action="cam-panel" id="cam-btn" title="Camera modes and settings">CAMERA</button>
                <button class="btn ghost small" data-r-action="replay-toggle" id="replay-btn" title="Watch the recorded race">REPLAY</button>
                <button class="btn ghost small" data-r-action="zoom" data-id="out" title="Zoom out">−</button>
                <button class="btn ghost small" data-r-action="zoom" data-id="in" title="Zoom in">+</button>
                <button class="btn ghost small" data-r-action="zoom" data-id="follow" id="follow-btn" title="Follow the selected car">FOLLOW</button>
              </div>
            </div>

            <div class="cam-panel" id="cam-panel" hidden>
              <div class="row between wrap">
                <b class="small">Camera</b>
                <button class="btn ghost small" data-r-action="cam-panel">Close</button>
              </div>
              <div class="tiny dim mt-8">MODE</div>
              <div class="chips" id="cam-modes">
                ${CAMERA_MODES.map((m) => `<button class="chip" data-r-action="cam-mode" data-id="${m.id}">${esc(m.label)}</button>`).join('')}
              </div>
              <div class="tiny dim" id="cam-help">${esc(modeInfo(this.cam.mode).help)}</div>
              <div class="cam-grid mt-8">
                <label class="cam-field"><span>Follow target</span>
                  <select id="cam-target" aria-label="Camera follow target"><option value="">Race leader</option>${targets}</select>
                </label>
                <div class="cam-field"><span>Sector</span>
                  <div class="chips">
                    <button class="chip" data-r-action="cam-sector" data-id="1">S1</button>
                    <button class="chip" data-r-action="cam-sector" data-id="2">S2</button>
                    <button class="chip" data-r-action="cam-sector" data-id="3">S3</button>
                  </div>
                </div>
              </div>
              <div class="cam-row"><span>Zoom</span>
                <button class="btn ghost small" data-r-action="zoom" data-id="out" aria-label="Zoom out">−</button>
                <input type="range" data-cam="zoom" min="${CAMERA_ZOOM_MIN}" max="${CAMERA_ZOOM_MAX}" step="0.1" aria-label="Zoom">
                <button class="btn ghost small" data-r-action="zoom" data-id="in" aria-label="Zoom in">+</button>
              </div>
              <div class="cam-row"><span>Follow distance</span>
                <input type="range" data-cam="followDistance" min="${CAMERA_DISTANCE_MIN}" max="${CAMERA_DISTANCE_MAX}" step="0.05" aria-label="Follow distance">
                <em data-val="followDistance"></em>
              </div>
              <div class="cam-row"><span>Smoothing</span>
                <input type="range" data-cam="smoothing" min="${CAMERA_SMOOTH_MIN}" max="${CAMERA_SMOOTH_MAX}" step="0.02" aria-label="Camera smoothing">
                <em data-val="smoothing"></em>
              </div>
              <div class="cam-row"><span>Camera speed</span>
                <input type="range" data-cam="moveSpeed" min="${CAMERA_SPEED_MIN}" max="${CAMERA_SPEED_MAX}" step="0.1" aria-label="Camera movement speed">
                <em data-val="moveSpeed"></em>
              </div>
              <div class="chips mt-8">
                <button class="chip" data-r-action="cam-flag" data-id="autoSwitch">Auto switch</button>
                <button class="chip" data-r-action="cam-flag" data-id="showLabels">Driver labels</button>
                <button class="chip" data-r-action="cam-flag" data-id="showInfo">Race info</button>
                <button class="chip" data-r-action="cam-flag" data-id="paused">Pause camera</button>
                <button class="chip" data-r-action="cam-reset">Reset camera</button>
              </div>
              <div class="tiny dim mt-8">In Manual mode, drag the map with one finger and pinch with two. Arrow keys also move the camera on desktop. Settings are saved with the game.</div>
            </div>

            <div class="track-bottom">
              <div class="weather-box" id="weather-box"></div>
              <div class="weather-box" id="timing-note">Positions and gaps from the live simulation</div>
            </div>

            <div class="replay-bar" id="replay-bar" hidden>
              <div class="row between wrap" style="gap:6px">
                <div class="row" style="gap:4px">
                  <button class="btn ghost small" data-r-action="rep-start" title="Jump to the start of the recording">⏮</button>
                  <button class="btn ghost small" data-r-action="rep-back" title="Back 5 seconds">−5s</button>
                  <button class="btn primary small" data-r-action="rep-play" id="rep-play">PAUSE</button>
                  <button class="btn ghost small" data-r-action="rep-fwd" title="Forward 5 seconds">+5s</button>
                  <button class="btn ghost small" data-r-action="rep-speed" id="rep-speed" title="Replay speed">1×</button>
                </div>
                <div class="row" style="gap:4px">
                  <button class="btn ghost small" data-r-action="rep-inc" data-id="prev" title="Jump to the previous incident">◀ Inc</button>
                  <button class="btn ghost small" data-r-action="rep-inc" data-id="next" title="Jump to the next incident">Inc ▶</button>
                </div>
              </div>
              <input type="range" id="rep-slider" min="0" max="1" step="0.1" aria-label="Replay timeline">
              <div class="row between wrap tiny"><span id="rep-time" class="mono">0:00 / 0:00</span><span id="rep-note" class="dim">Recorded race replay</span></div>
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
                  <thead><tr><th>P</th><th>Driver</th><th>Gap</th><th>Int</th><th>Tyre</th><th>Stop</th><th>Last</th><th>Best</th></tr></thead>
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
              <div class="row wrap" style="gap:5px;margin-bottom:6px" id="flag-sector-row">
                <span class="tiny muted">Yellow sector:</span>
                <button class="chip active" data-r-action="flag-sector" data-id="0">All</button>
                <button class="chip" data-r-action="flag-sector" data-id="1">S1</button>
                <button class="chip" data-r-action="flag-sector" data-id="2">S2</button>
                <button class="chip" data-r-action="flag-sector" data-id="3">S3</button>
              </div>
              <div class="flag-btns">
                <button class="btn flagbtn green" data-r-action="flag" data-id="green">Green</button>
                <button class="btn flagbtn yellow" data-r-action="flag" data-id="yellow">Yellow</button>
                <button class="btn flagbtn yellow" data-r-action="flag" data-id="double-yellow">Double yellow</button>
                <button class="btn flagbtn vsc" data-r-action="flag" data-id="vsc">VSC</button>
                <button class="btn flagbtn sc" data-r-action="flag" data-id="sc">Safety car</button>
                <button class="btn flagbtn red" data-r-action="flag" data-id="red">Red flag</button>
                <button class="btn ghost" data-r-action="restart">Restart</button>
                <button class="btn ghost" data-r-action="pit-lane" id="pit-lane-btn">Pit lane: OPEN</button>
                <button class="btn danger" data-r-action="end">End session</button>
              </div>
              <div class="tiny dim mt-8" id="flag-cause"></div>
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
                <button class="btn small" data-r-action="penalty" data-id="drive-through">DT</button>
                <button class="btn small" data-r-action="penalty" data-id="stop-go">SG</button>
                <button class="btn small danger" data-r-action="penalty" data-id="dsq">DSQ</button>
              </div>
              <div class="tiny dim mt-8">Auto Race Control sets a flag only from a real incident: a car stopped on the racing line gets the Safety Car (at 50 % or more) or a double yellow, a car off the surface gets a local yellow. With AUTO off, you set the flag. Yellow and double yellow cover only the sector you select.</div>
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
              <span class="sm-replay-tag" id="steward-replay-tag">REPLAY</span>
            </div>
            <div class="row wrap sm-replay-ctl" id="steward-replay-ctl">
              <button class="btn ghost small" data-r-action="s-rew">Before</button>
              <button class="btn ghost small" data-r-action="s-contact">Contact</button>
              <button class="btn ghost small" data-r-action="s-fwd">After</button>
              <button class="btn ghost small" data-r-action="s-play" id="s-play">PAUSE</button>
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
            <div class="tiny dim sm-foot">The race is paused while you decide. This review comes from a recorded race incident. The replay uses the recorded race positions. Your call counts for the season log.</div>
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
    this.root.addEventListener('input', this.onInput);
    this.root.addEventListener('toggle', this.onToggle, true);
    window.addEventListener('keydown', this.onKey);
    window.addEventListener('resize', this.resizeCanvas);
    this.canvas.addEventListener('pointerdown', this.onPointerDown);
    this.canvas.addEventListener('pointermove', this.onPointerMove);
    this.canvas.addEventListener('pointerup', this.onPointerUp);
    this.canvas.addEventListener('pointercancel', this.onPointerUp);
    this.canvas.addEventListener('wheel', this.onWheel, { passive: false });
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
    const el = e.target as HTMLSelectElement | HTMLInputElement;
    if (!el) return;
    if (el.id === 'intel-driver') {
      this.intelDriver = el.value;
      this.intelTab = 'car';
      this.updateIntel(true);
      return;
    }
    if (el.id === 'cam-target') {
      this.cam.targetId = el.value || null;
      if (this.cam.targetId) this.setCameraMode('follow');
      else this.saveCam();
      this.syncCamUi();
      return;
    }
    if (el.dataset?.cam) this.saveCam();
  };

  private onInput = (e: Event): void => {
    const el = e.target as HTMLInputElement;
    if (!el) return;
    if (el.id === 'rep-slider') {
      this.replayT = Number(el.value);
      this.replayPlaying = false;
      this.updateReplayBar();
      return;
    }
    const key = el.dataset?.cam as keyof CameraPrefs | undefined;
    if (key === 'zoom' || key === 'followDistance' || key === 'smoothing' || key === 'moveSpeed') {
      (this.cam[key] as number) = Number(el.value);
      this.cam = normaliseCamera(this.cam);
      this.syncCamUi();
    }
  };

  /* ---------------------------------------------------------------- */
  /* Pointer control of the map                                       */
  /* ---------------------------------------------------------------- */

  private onPointerDown = (e: PointerEvent): void => {
    this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (this.pointers.size === 1) this.dragging = true;
    if (this.pointers.size === 2) {
      const [a, b] = [...this.pointers.values()];
      this.pinchDist = Math.hypot(a.x - b.x, a.y - b.y);
    }
    try {
      (e.target as Element).setPointerCapture?.(e.pointerId);
    } catch {
      /* pointer capture is optional */
    }
  };

  private onPointerMove = (e: PointerEvent): void => {
    const prev = this.pointers.get(e.pointerId);
    if (!prev) return;
    const cur = { x: e.clientX, y: e.clientY };
    this.pointers.set(e.pointerId, cur);
    if (this.pointers.size === 2) {
      const [a, b] = [...this.pointers.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      if (this.pinchDist > 0 && d > 0) {
        this.cam.zoom = clamp(this.cam.zoom * (d / this.pinchDist), CAMERA_ZOOM_MIN, CAMERA_ZOOM_MAX);
        this.syncCamUi();
      }
      this.pinchDist = d;
      return;
    }
    if (!this.dragging || this.cam.mode !== 'manual') return;
    const rect = this.canvas.getBoundingClientRect();
    const z = Math.max(1, this.camZoomS);
    const dx = cur.x - prev.x;
    const dy = cur.y - prev.y;
    if (Math.abs(dx) + Math.abs(dy) < 0.5) return;
    this.panX = clamp(this.panX - dx / z, -rect.width / 2, rect.width / 2);
    this.panY = clamp(this.panY - dy / z, -rect.height / 2, rect.height / 2);
  };

  private onPointerUp = (e: PointerEvent): void => {
    this.pointers.delete(e.pointerId);
    if (this.pointers.size < 2) this.pinchDist = 0;
    if (this.pointers.size === 0) {
      this.dragging = false;
      this.saveCam();
    }
  };

  private onWheel = (e: WheelEvent): void => {
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.12 : 0.89;
    this.cam.zoom = clamp(this.cam.zoom * factor, CAMERA_ZOOM_MIN, CAMERA_ZOOM_MAX);
    this.syncCamUi();
    if (this.wheelSaveTimer) window.clearTimeout(this.wheelSaveTimer);
    this.wheelSaveTimer = window.setTimeout(() => this.saveCam(), 500);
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
    if (action === 's-rew' || action === 's-contact' || action === 's-fwd') {
      const inc = this.stewardIncident;
      if (inc) {
        const range = replayRange(this.race);
        const target = inc.t + (action === 's-rew' ? -2.5 : action === 's-fwd' ? 2.5 : 0);
        this.stewardReplayT = clamp(target, range.from, range.to);
        this.stewardPlaying = false;
        this.updateStewardPlayBtn();
      }
      return;
    }
    if (action === 's-play') {
      this.stewardPlaying = !this.stewardPlaying;
      this.stewardLastT = performance.now();
      this.updateStewardPlayBtn();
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
      this.replayOn = false;
      this.replayPlaying = false;
      this.cb.toast(`Simulation speed ${id === '3' ? '4' : id}×`);
      this.updateSpeedButtons();
      this.updateReplayBar();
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
    if (action === 'flag-sector') {
      this.flagSector = id === '0' ? null : (Number(id) as 1 | 2 | 3);
      this.root.querySelectorAll<HTMLElement>('[data-r-action="flag-sector"]').forEach((c) => c.classList.toggle('active', c.dataset.id === id));
      return;
    }
    if (action === 'pit-lane') {
      setPitLaneClosed(this.world, !this.race.pitClosed);
      audio.click();
      this.cb.toast(this.race.pitClosed ? 'Pit lane closed.' : 'Pit lane open.', this.race.pitClosed ? 'bad' : 'good');
      this.cb.autosave();
      this.updateDom(true);
      return;
    }
    if (action === 'flag') {
      const flag = id as Flag;
      const sector = this.flagSector;
      const local = flag === 'yellow' || flag === 'double-yellow';
      const where = local ? (sector ? `sector ${sector}` : 'the whole track') : '';
      const reasons: Record<Flag, string> = {
        green: 'GREEN FLAG: Race Control declares the track clear.',
        yellow: `YELLOW FLAG (${where}): Set by the Race Director. Cars in ${where} slow down and must not overtake.`,
        'double-yellow': `DOUBLE YELLOW (${where}): Set by the Race Director. Cars in ${where} slow a lot and must be ready to stop.`,
        vsc: 'VIRTUAL SAFETY CAR: Field neutralised at reduced speed. Set by the Race Director.',
        sc: 'SAFETY CAR DEPLOYED: Field bunched behind the safety car. Set by the Race Director.',
        red: 'RED FLAG: Session suspended. Cars return to the pit lane. Set by the Race Director.',
      };
      setRaceFlag(this.world, flag, reasons[flag], { sector: local ? sector : null, source: 'player' });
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
    if (action === 'cam-panel') {
      this.camPanelOpen = !this.camPanelOpen;
      const panel = this.root.querySelector('#cam-panel') as HTMLElement | null;
      if (panel) panel.hidden = !this.camPanelOpen;
      if (this.camPanelOpen) this.syncCamUi();
      return;
    }
    if (action === 'cam-mode') {
      this.setCameraMode(id as CameraMode);
      return;
    }
    if (action === 'cam-sector') {
      this.cam.sector = id === '2' ? 2 : id === '3' ? 3 : 1;
      this.saveCam();
      this.syncCamUi();
      return;
    }
    if (action === 'cam-flag') {
      if (id === 'autoSwitch') this.cam.autoSwitch = !this.cam.autoSwitch;
      else if (id === 'showLabels') this.cam.showLabels = !this.cam.showLabels;
      else if (id === 'showInfo') this.cam.showInfo = !this.cam.showInfo;
      else if (id === 'paused') {
        this.cam.paused = !this.cam.paused;
        this.cb.toast(this.cam.paused ? 'Camera movement paused.' : 'Camera movement on.');
      }
      this.saveCam();
      this.syncCamUi();
      return;
    }
    if (action === 'cam-reset') {
      const keep = { showLabels: this.cam.showLabels, showInfo: this.cam.showInfo };
      this.cam = { ...defaultCamera(), showLabels: keep.showLabels, showInfo: keep.showInfo };
      this.panX = 0;
      this.panY = 0;
      this.camSnap = true;
      this.saveCam();
      this.syncCamUi();
      this.cb.toast('Camera reset to the race overview.');
      return;
    }
    if (action === 'zoom') {
      if (id === 'follow') {
        if (this.cam.mode === 'follow') {
          this.setCameraMode('overview');
        } else {
          const target = this.intelDriver ?? this.race.cars.find((c) => c.position === 1)?.driverId ?? null;
          if (target) this.cam.targetId = target;
          this.setCameraMode('follow');
        }
        const btn = this.root.querySelector('#follow-btn');
        if (btn) btn.classList.toggle('primary', this.cam.mode === 'follow');
      } else {
        this.cam.zoom = clamp(this.cam.zoom + (id === 'in' ? 0.3 : -0.3), CAMERA_ZOOM_MIN, CAMERA_ZOOM_MAX);
        this.saveCam();
        this.syncCamUi();
      }
      return;
    }
    if (action === 'replay-toggle') {
      this.toggleReplay();
      return;
    }
    if (action === 'rep-play') {
      const range = replayRange(this.race);
      if (this.replayT >= range.to - 0.05) this.replayT = range.from;
      this.replayPlaying = !this.replayPlaying;
      this.updateReplayBar();
      return;
    }
    if (action === 'rep-start') {
      const range = replayRange(this.race);
      this.replayT = range.from;
      this.replayPlaying = false;
      this.updateReplayBar();
      return;
    }
    if (action === 'rep-back' || action === 'rep-fwd') {
      const range = replayRange(this.race);
      this.replayT = clamp(this.replayT + (id === 'fwd' ? 5 : -5), range.from, range.to);
      this.replayPlaying = false;
      this.updateReplayBar();
      return;
    }
    if (action === 'rep-speed') {
      const i = REPLAY_SPEEDS.indexOf(this.replaySpeed);
      this.replaySpeed = REPLAY_SPEEDS[(i + 1) % REPLAY_SPEEDS.length];
      this.updateReplayBar();
      return;
    }
    if (action === 'rep-inc') {
      this.jumpReplayIncident(id === 'next' ? 1 : -1);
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
  /* Camera                                                           */
  /* ---------------------------------------------------------------- */

  private saveCam(): void {
    this.world.camera = normaliseCamera(this.cam);
    this.cam = this.world.camera;
    this.cb.autosave();
  }

  private setCameraMode(mode: CameraMode): void {
    const prev = this.cam.mode;
    this.cam.mode = mode;
    if (mode === 'overview') {
      this.panX = 0;
      this.panY = 0;
    }
    if (mode === 'manual' && prev !== 'manual' && this.screenTrack) {
      // Start the manual view where the camera is now.
      const rect = this.canvas.getBoundingClientRect();
      const view = this.camView;
      if (view.focusFrac != null && rect.width > 0) {
        const f = screenPointAt(this.screenTrack, this.camFrac, this.camLat);
        this.panX = clamp(f.x - rect.width / 2, -rect.width / 2, rect.width / 2);
        this.panY = clamp(f.y - rect.height / 2, -rect.height / 2, rect.height / 2);
      }
    }
    // Snap focus when entering from a mode that has no track focus, so the view does not sweep the whole lap.
    if (mode === 'overview' || prev === 'overview' || prev === 'manual' || mode === 'manual') this.camSnap = true;
    if (mode === 'follow') {
      const running = this.race.cars.find((c) => c.status !== 'retired' && c.status !== 'dsq');
      if (!this.cam.targetId && running) this.cam.targetId = running.driverId;
    }
    this.saveCam();
    this.syncCamUi();
    const btn = this.root.querySelector('#follow-btn');
    if (btn) btn.classList.toggle('primary', mode === 'follow');
  }

  /** Cars for the camera view: live cars or the cars from the replay frame. */
  private camCars(): CamCar[] {
    const byId = new Map(this.race.cars.map((c) => [c.driverId, c]));
    return this.carsForFrame().map((c) => {
      const live = byId.get(c.id);
      return { driverId: c.id, distance: c.distance, lat: c.lat, status: c.status, lapMs: live?.lapMs, position: live?.position };
    });
  }

  private updateCamera(dtMs: number): void {
    // Switch to the incident camera when a new incident happens during live racing.
    const latestId = this.race.incidents[0]?.id ?? null;
    if (latestId !== this.incidentSeen) {
      this.incidentSeen = latestId;
      if (!this.replayOn && shouldAutoSwitch(this.cam, this.race, null)) {
        this.cam.mode = 'incident';
        this.saveCam();
        this.syncCamUi();
      }
    }
    const view = resolveCamera(this.cam, this.race, this.camCars());
    this.camView = view;
    const snap = this.camSnap || !this.camInit;
    if (snap) {
      this.camSnap = false;
      this.camInit = true;
      if (view.focusFrac != null) {
        this.camFrac = view.focusFrac;
        this.camLat = view.focusLat;
        this.camZoomS = view.zoom;
      } else {
        this.camZoomS = this.cam.mode === 'overview' ? 1 : view.zoom;
      }
      return;
    }
    if (this.cam.paused) return;
    const s = this.cam.smoothing;
    if (view.focusFrac != null) {
      let d = (view.focusFrac - this.camFrac) % 1;
      if (d > 0.5) d -= 1;
      if (d < -0.5) d += 1;
      // Smooth along the lap direction so the view never sweeps the long way round.
      this.camFrac = ((smoothFocus(this.camFrac, this.camFrac + d, s, dtMs) % 1) + 1) % 1;
      this.camLat = smoothFocus(this.camLat, view.focusLat, s, dtMs);
      this.camZoomS = smoothFocus(this.camZoomS, view.zoom, s, dtMs);
    } else {
      this.camZoomS = this.cam.mode === 'overview' ? 1 : smoothFocus(this.camZoomS, view.zoom, s, dtMs);
    }
  }

  private syncCamUi(): void {
    const panel = this.root.querySelector('#cam-panel');
    if (!panel) return;
    panel.querySelectorAll<HTMLElement>('#cam-modes .chip').forEach((c) => c.classList.toggle('active', c.dataset.id === this.cam.mode));
    panel.querySelectorAll<HTMLElement>('[data-r-action="cam-sector"]').forEach((c) => c.classList.toggle('active', Number(c.dataset.id) === this.cam.sector));
    const flagBtn = (id: string, on: boolean) => {
      const b = panel.querySelector<HTMLElement>(`[data-r-action="cam-flag"][data-id="${id}"]`);
      if (b) {
        b.classList.toggle('active', on);
        b.setAttribute('aria-pressed', on ? 'true' : 'false');
      }
    };
    flagBtn('autoSwitch', this.cam.autoSwitch);
    flagBtn('showLabels', this.cam.showLabels);
    flagBtn('showInfo', this.cam.showInfo);
    flagBtn('paused', this.cam.paused);
    const help = panel.querySelector('#cam-help');
    if (help) help.textContent = modeInfo(this.cam.mode).help;
    const sel = panel.querySelector<HTMLSelectElement>('#cam-target');
    if (sel) sel.value = this.cam.mode === 'follow' ? this.cam.targetId ?? '' : '';
    panel.querySelectorAll<HTMLInputElement>('input[data-cam]').forEach((inp) => {
      const key = inp.dataset.cam as keyof CameraPrefs;
      const val = this.cam[key];
      if (typeof val === 'number' && document.activeElement !== inp) inp.value = String(val);
      const em = panel.querySelector<HTMLElement>(`[data-val="${key}"]`);
      if (em && typeof val === 'number') {
        em.textContent = key === 'smoothing' ? val.toFixed(2) : key === 'followDistance' ? `${val.toFixed(2)}×` : key === 'zoom' ? `${val.toFixed(1)}×` : `${val.toFixed(1)}×`;
      }
    });
    const followBtn = this.root.querySelector('#follow-btn');
    if (followBtn) followBtn.classList.toggle('primary', this.cam.mode === 'follow');
    const weatherBox = this.root.querySelector<HTMLElement>('#weather-box');
    if (weatherBox) weatherBox.style.display = this.cam.showInfo ? '' : 'none';
    const leaderBox = this.root.querySelector<HTMLElement>('#leader-box');
    if (leaderBox) leaderBox.style.display = this.cam.showInfo ? '' : 'none';
  }

  /* ---------------------------------------------------------------- */
  /* Replay                                                           */
  /* ---------------------------------------------------------------- */

  private toggleReplay(): void {
    if (this.replayOn) {
      this.replayOn = false;
      this.replayPlaying = false;
      this.panX = 0;
      this.panY = 0;
      this.cb.toast('Back to the live race.');
      this.updateReplayBar();
      this.updateDom(true);
      return;
    }
    const range = replayRange(this.race);
    if (this.race.replay.length < 2 || range.to <= range.from) {
      this.cb.toast('The replay needs a few seconds of racing first.', 'bad');
      return;
    }
    this.replayOn = true;
    this.replayPlaying = true;
    this.replaySpeed = 1;
    this.replayT = range.from;
    this.panX = 0;
    this.panY = 0;
    this.camSnap = true;
    this.cb.toast('Replay started. The race is paused while you watch.');
    this.updateReplayBar();
    this.updateDom(true);
  }

  private jumpReplayIncident(dir: 1 | -1): void {
    const markers = replayMarkers(this.race);
    if (!markers.length) {
      this.cb.toast('No incident has been recorded yet.', 'bad');
      return;
    }
    const range = replayRange(this.race);
    let idx = -1;
    if (dir > 0) idx = markers.findIndex((m) => m.t > this.replayT + 0.05);
    else {
      for (let i = markers.length - 1; i >= 0; i--) {
        if (markers[i].t < this.replayT - 0.05) {
          idx = i;
          break;
        }
      }
    }
    if (idx < 0) idx = dir > 0 ? 0 : markers.length - 1;
    const marker = markers[idx];
    this.replayOn = true;
    this.replayT = clamp(marker.t - 1.5, range.from, range.to);
    this.replayPlaying = true;
    this.replaySpeed = 1;
    if (this.cam.mode !== 'manual') {
      this.cam.mode = 'incident';
      this.camSnap = true;
      this.saveCam();
      this.syncCamUi();
    }
    this.cb.toast(`Replay: ${marker.label}.`);
    this.updateReplayBar();
    this.updateDom(true);
  }

  private updateReplayBar(): void {
    const bar = this.root.querySelector<HTMLElement>('#replay-bar');
    const note = this.root.querySelector<HTMLElement>('#timing-note');
    if (bar) bar.hidden = !this.replayOn;
    const btn = this.root.querySelector<HTMLElement>('#replay-btn');
    if (btn) {
      btn.textContent = this.replayOn ? 'LIVE' : 'REPLAY';
      btn.classList.toggle('primary', this.replayOn);
    }
    const live = this.root.querySelector<HTMLElement>('#race-live');
    if (live) live.textContent = this.replayOn ? 'REPLAY' : 'LIVE';
    if (note) note.textContent = this.replayOn ? 'Replay · recorded positions' : 'Positions and gaps from the live simulation';
    const bottom = this.root.querySelector<HTMLElement>('.track-bottom');
    if (bottom) bottom.style.display = this.replayOn ? 'none' : '';
    if (!this.replayOn) return;
    const range = replayRange(this.race);
    const slider = this.root.querySelector<HTMLInputElement>('#rep-slider');
    if (slider) {
      slider.min = String(range.from);
      slider.max = String(Math.max(range.to, range.from + 0.1));
      slider.step = '0.1';
      if (document.activeElement !== slider) slider.value = String(this.replayT);
    }
    const t = this.root.querySelector<HTMLElement>('#rep-time');
    if (t) t.textContent = `${formatReplayClock(this.replayT)} / ${formatReplayClock(range.to)}`;
    const play = this.root.querySelector<HTMLElement>('#rep-play');
    if (play) play.textContent = this.replayPlaying ? 'PAUSE' : 'PLAY';
    const speed = this.root.querySelector<HTMLElement>('#rep-speed');
    if (speed) speed.textContent = `${this.replaySpeed}×`;
  }

  private carsForFrame(): FrameCar[] {
    if (this.replayOn) {
      const states = replayStatesAt(this.race, this.replayT) ?? [];
      return states.map((s) => ({ id: s.driverId, distance: s.distance, lat: s.lat, yaw: s.yaw, status: s.status, frac: s.frac, replay: true }));
    }
    return this.race.cars.map((c) => ({
      id: c.driverId,
      distance: c.distance,
      lat: c.lat ?? 0,
      yaw: c.yaw ?? 0,
      status: c.status,
      frac: c.status === 'finished' ? 0.999 : lapFractionOf(c.distance),
      replay: false,
    }));
  }

  /* ---------------------------------------------------------------- */
  /* Stewards panel                                                   */
  /* ---------------------------------------------------------------- */

  private showStewardPens(show: boolean): void {
    const pens = this.root.querySelector('#steward-pens') as HTMLElement | null;
    const calls = this.root.querySelector('#steward-calls') as HTMLElement | null;
    if (pens) pens.hidden = !show;
    if (calls) calls.hidden = show;
  }

  private updateStewardPlayBtn(): void {
    const btn = this.root.querySelector<HTMLElement>('#s-play');
    if (btn) btn.textContent = this.stewardPlaying ? 'PAUSE' : 'PLAY';
  }

  private openSteward(): void {
    const inc = this.world.steward?.pending;
    if (!inc) return;
    const modal = this.root.querySelector('#steward-modal') as HTMLElement | null;
    if (!modal) return;
    this.stewardIncident = inc;
    const range = replayRange(this.race);
    this.stewardReplayT = clamp(inc.t - 3, range.from, range.to);
    this.stewardPlaying = true;
    this.stewardLastT = performance.now();
    this.updateStewardPlayBtn();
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
    const tag = this.root.querySelector('#steward-replay-tag');
    if (tag) tag.textContent = this.race.replay.length >= 2 ? 'RECORDED REPLAY' : 'REPLAY';
    const what = this.root.querySelector('#steward-what');
    if (what) {
      what.innerHTML = `
        <div class="sm-driver"><span class="team-dot" style="background:${culpritTeam.color}"></span><b>${esc(culprit.name)}</b> <span class="dim">#${culprit.number} · ${esc(culpritTeam.name)} · P${this.carPosition(inc.culpritId)}</span></div>
        ${other && otherTeam ? `<div class="sm-driver"><span class="team-dot" style="background:${otherTeam.color}"></span><b>${esc(other.name)}</b> <span class="dim">#${other.number} · ${esc(otherTeam.name)} · P${this.carPosition(inc.otherId ?? '')}</span></div>` : ''}
        <div class="sm-desc">${esc(inc.description)}</div>
        <div class="tiny dim sm-foot">Recorded incident: lap fraction ${inc.frac.toFixed(3)}, lateral offset ${(inc.lat ?? 0).toFixed(1)} m from the centre line, sector ${Math.min(3, Math.floor(inc.frac * 3) + 1)}${inc.turn ? `, turn ${inc.turn}` : ''}, t = ${inc.t.toFixed(1)} s.</div>`;
    }
    const ruleEl = this.root.querySelector('#steward-rule');
    if (ruleEl) {
      ruleEl.innerHTML = `<b>Rulebook (our model):</b> ${esc(rule.rule)}<br><b>Usual call:</b> <span class="teal-text">${esc(PENALTY_LABELS[rule.usual])}</span> · ${esc(rule.hint)}<br><span class="tiny dim">${esc(RULEBOOK_MODEL_NOTE)}</span>`;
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

  /**
   * Incident replay from the recorded race frames. It draws the real cars at
   * the recorded moment, with the same car renderer as the live race.
   */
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
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = '#070b12';
    ctx.fillRect(0, 0, w, h);

    const key = `${w}x${h}`;
    if (!this.stewardScreen || this.stewardScreenKey !== key) {
      this.stewardScreen = buildScreenTrack(this.trackGeo, w, h);
      this.stewardScreenKey = key;
    }
    const st = this.stewardScreen;
    const win = replayWindow(this.race, inc.t, 4, 4);
    const states = this.race.replay.length >= 2 && win.to > win.from ? replayStatesAt(this.race, clamp(this.stewardReplayT, win.from, win.to)) : null;

    ctx.fillStyle = 'rgba(255,255,255,0.75)';
    ctx.font = '700 9px system-ui, sans-serif';
    ctx.textAlign = 'left';
    if (!states) {
      ctx.fillText('NO RECORDED REPLAY YET', 8, 15);
      ctx.fillStyle = 'rgba(255,255,255,0.55)';
      ctx.font = '600 8px system-ui, sans-serif';
      ctx.fillText('The replay starts after the first seconds of racing.', 8, 27);
      return;
    }
    if (this.stewardPlaying) {
      const dt = Math.min(60, Math.max(0, now - this.stewardLastT));
      this.stewardLastT = now;
      this.stewardReplayT += (dt / 1000) * 6;
      if (this.stewardReplayT > win.to) this.stewardReplayT = win.from;
    } else {
      this.stewardLastT = now;
    }
    const t = clamp(this.stewardReplayT, win.from, win.to);
    const frame = replayStatesAt(this.race, t) ?? [];
    const focus = screenPointAt(st, clamp(inc.frac, 0, 0.999), inc.lat ?? 0);
    const z = 2.1;
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, w, h);
    ctx.clip();
    ctx.translate(w / 2, h / 2);
    ctx.scale(z, z);
    ctx.translate(-focus.x, -focus.y);
    drawTrack(ctx, st, { showInfo: false, dim: true });
    // Incident location ring.
    ctx.strokeStyle = 'rgba(255,212,0,0.9)';
    ctx.lineWidth = 2 / z;
    ctx.beginPath();
    ctx.arc(focus.x, focus.y, 13, 0, Math.PI * 2);
    ctx.stroke();
    const size = clamp(st.roadPx * 0.85, 15, 34);
    for (const s of frame) {
      if (s.status === 'retired' || s.status === 'dsq') continue;
      const driver = getDriver(this.world, s.driverId);
      const team = getTeam(this.world, driver.teamId);
      const p = screenPointAt(st, s.frac, s.lat);
      const off = trackLimitState(this.trackGeo, s.frac, s.lat).offTrack;
      drawF1Car(ctx, p.x, p.y, p.angle, {
        size,
        color: team.color,
        accent: teamAccent(team.color),
        number: driver.number,
        label: driver.code,
        showLabel: true,
        showNumber: true,
        labelColor: teamAccent(team.color),
        yaw: s.yaw,
        highlight: s.driverId === inc.culpritId || s.driverId === inc.otherId,
        offTrack: off,
      });
    }
    ctx.restore();

    const rel = t - inc.t;
    ctx.fillStyle = 'rgba(255,255,255,0.78)';
    ctx.font = '700 9px system-ui, sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText(`${rel < -0.15 ? 'BEFORE CONTACT' : rel > 0.15 ? 'AFTER CONTACT' : 'AT CONTACT'} · ${rel >= 0 ? '+' : ''}${rel.toFixed(1)} s · LAP ${Math.min(inc.lap, this.race.totalLaps)}`, 8, 14);
    ctx.fillStyle = 'rgba(255,255,255,0.55)';
    ctx.font = '600 8px system-ui, sans-serif';
    const c = getDriver(this.world, inc.culpritId).code;
    const o = inc.otherId ? getDriver(this.world, inc.otherId).code : '';
    ctx.fillText(o ? `#${getDriver(this.world, inc.culpritId).number} ${c} vs #${getDriver(this.world, inc.otherId!).number} ${o}` : `#${getDriver(this.world, inc.culpritId).number} ${c}`, 8, 26);
    // Progress bar.
    const prog = (t - win.from) / Math.max(0.001, win.to - win.from);
    ctx.fillStyle = 'rgba(255,255,255,0.15)';
    ctx.fillRect(8, h - 8, w - 16, 3);
    ctx.fillStyle = '#ffd400';
    ctx.fillRect(8, h - 8, (w - 16) * prog, 3);
  }

  private handleKey(e: KeyboardEvent): void {
    const tag = (e.target as HTMLElement)?.tagName;
    if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
    const k = e.key.toLowerCase();
    if (k === ' ') {
      e.preventDefault();
      if (this.replayOn) {
        this.clickAction('rep-play', '');
      } else {
        this.paused = !this.paused;
        const b = this.root.querySelector('#pause-btn') as HTMLElement;
        if (b) b.textContent = this.paused ? 'RESUME' : 'PAUSE';
      }
    } else if (k === 'g') this.clickAction('flag', 'green');
    else if (k === 'y') this.clickAction('flag', 'yellow');
    else if (k === 'u') this.clickAction('flag', 'double-yellow');
    else if (k === 'v') this.clickAction('flag', 'vsc');
    else if (k === 's') this.clickAction('flag', 'sc');
    else if (k === 'r') this.clickAction('flag', 'red');
    else if (k === 'e') this.clickAction('end', '');
    else if (k === 'c') {
      const order: CameraMode[] = ['overview', 'follow', 'battle', 'leader', 'incident', 'sector', 'manual'];
      const idx = order.indexOf(this.cam.mode);
      this.clickAction('cam-mode', order[(idx + 1) % order.length]);
    } else if (k === 'l') this.clickAction('replay-toggle', '');
    else if (k.startsWith('arrow')) {
      if (this.cam.mode === 'manual') {
        const step = 24 * this.cam.moveSpeed;
        const rect = this.canvas.getBoundingClientRect();
        if (k === 'arrowleft') this.panX = clamp(this.panX + step, -rect.width / 2, rect.width / 2);
        if (k === 'arrowright') this.panX = clamp(this.panX - step, -rect.width / 2, rect.width / 2);
        if (k === 'arrowup') this.panY = clamp(this.panY + step, -rect.height / 2, rect.height / 2);
        if (k === 'arrowdown') this.panY = clamp(this.panY - step, -rect.height / 2, rect.height / 2);
      }
    }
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

    if (!this.paused && !this.replayOn && !this.race.finalized && (this.race.status === 'running' || this.race.status === 'suspended')) {
      if (this.race.status === 'running') stepRace(this.world, dt);
    }
    if (this.replayOn && this.replayPlaying) {
      const range = replayRange(this.race);
      this.replayT += (dt / 1000) * 30 * this.replaySpeed;
      if (this.replayT >= range.to) {
        this.replayT = range.to;
        this.replayPlaying = false;
        this.updateReplayBar();
      }
    }

    this.pollGamepad(now);
    this.updateCamera(dt);

    if (now - this.lastDom > 140) {
      this.updateDom(false);
      this.lastDom = now;
    }
    if (this.replayOn) this.updateReplayBar();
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
    const list = body.querySelector<HTMLElement>('.intel-feed');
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
    if (this.intelTab === 'feed') {
      return this.feedHtml(buildIntelFeed(world, race));
    }

    if (this.intelTab === 'track') {
      const info = trackInfo(race.circuit);
      const corner = cornerInfo(race.circuit, this.intelCorner);
      const geo = this.trackGeo;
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
        <div class="tiny dim mt-8">TRACK MODEL ON THE MAP</div>
        <div class="tiny">Racing surface 12 m wide (model). Kerbs 1 m. Run-off 10 m. Gravel 8 m. Barrier 25 m from the centre line. White lines mark the track limit. Kerbs are drawn at ${geo.corners.length} detected corners. DRS zone positions are a model estimate.</div>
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
          return `<option value="${c.driverId}" ${c.driverId === car.driverId ? 'selected' : ''}>#${d.number} ${esc(d.code)} · ${esc(d.name)}${c.status === 'retired' ? ' (DNF)' : ''}</option>`;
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
            <div class="row between wrap"><b class="small">${esc(d.name)} · lap ${Math.min(s.lap, race.totalLaps)}</b><span class="badge">${(s.stationaryMs / 1000).toFixed(1)}s stop</span></div>
            <div class="tiny dim">${esc(TYRE_LABELS[s.tyreFrom])} → ${esc(TYRE_LABELS[s.tyreTo])} · pit lane ${(s.totalMs / 1000).toFixed(1)}s · ${s.planned ? 'planned' : 'unplanned'}</div>
            <div class="tiny dim">${esc(s.reason)}</div>
          </div>`;
        }).join('') : '<div class="empty">No stop yet.</div>'}
        <div class="tiny dim mt-8">Pit-lane time includes the speed limit and the stop. Stationary time is the crew work on the car. A car in the pit lane is drawn on the pit lane beside the start and finish line.</div>`;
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
      <div class="tiny dim mt-8">Forecast: ${esc(race.weather.forecast)}. Air and track temperature, humidity, wind and wetness are race model values.</div>`;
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
    const frac = lapFractionOf(car.distance);
    const limits = car.pitTimer > 0 ? null : trackLimitState(this.trackGeo, frac, car.lat ?? 0);
    const limitText = !limits
      ? 'In the pit lane.'
      : limits.offTrack
        ? `OFF TRACK: ${wheelNames(limits)} beyond the white line, ${limits.zone === 'runoff' ? 'in the run-off' : limits.zone === 'gravel' ? 'in the gravel' : 'at the barrier'}. ${car.trackLimitStrikes} time(s) this race.`
        : limits.wheelsOutside > 0
          ? `${limits.wheelsOutside} wheel(s) beyond the white line (${wheelNames(limits)}), ${limits.zone === 'runoff' ? 'in the run-off' : 'on the line'}. Not off track.`
          : limits.onKerb
            ? 'On the white line or kerb. Legal.'
            : 'All four wheels inside the white line.';
    const recent = race.incidents.filter((i) => i.cars.includes(car.driverId)).slice(0, 3);
    const penaltyText = car.penaltyNotes?.length ? car.penaltyNotes.join(' ') : car.penaltySeconds > 0 ? `+${car.penaltySeconds}s` : 'none';
    return `
      <div class="row between wrap mt-8"><b class="small">#${driver.number} ${esc(driver.name)} · ${esc(team.name)}</b><span class="badge ${car.offTrack ? 'red' : ''}" style="color:${team.color}">${esc(badge)}${car.offTrack ? ' · OFF TRACK' : ''}</span></div>
      <div class="tiny dim">Car ${driver.code} · ${esc(driver.country)} · ${driver.age} years · ${tyre.label} tyre</div>
      <div class="intel-grid mt-8">
        <div><div class="tiny dim">SPEED</div><b class="mono">${tel.speedKph} km/h</b></div>
        <div><div class="tiny dim">GEAR (MODEL)</div><b class="mono">${tel.gear}</b></div>
        <div><div class="tiny dim">RPM (MODEL)</div><b class="mono">${tel.rpm}</b></div>
        <div><div class="tiny dim">DRS (MODEL)</div><b class="mono">${tel.drs}</b></div>
        <div><div class="tiny dim">GAP AHEAD</div><b class="mono">${this.gapAhead(car) === 999 ? '—' : `${this.gapAhead(car).toFixed(1)} s`}</b></div>
        <div><div class="tiny dim">LAP</div><b class="mono">${Math.min(car.lap, race.totalLaps)}/${race.totalLaps}</b></div>
        <div><div class="tiny dim">LAST LAP</div><b class="mono">${car.lastLapMs ? formatLapTime(car.lastLapMs) : '—'}</b></div>
        <div><div class="tiny dim">BEST LAP</div><b class="mono">${car.bestLapMs ? formatLapTime(car.bestLapMs) : '—'}</b></div>
        <div><div class="tiny dim">STOPS</div><b class="mono">${car.stops}</b></div>
        <div><div class="tiny dim">DAMAGE (MODEL)</div><b class="mono">${Math.round(car.damage)}%</b></div>
        <div><div class="tiny dim">PENALTIES</div><b class="mono">${esc(penaltyText)}</b></div>
        <div><div class="tiny dim">SIDE</div><b class="mono">${(car.lat ?? 0) >= 0 ? 'R' : 'L'} ${Math.abs(car.lat ?? 0).toFixed(1)} m</b></div>
      </div>
      <div class="tel-bars mt-8">
        <div class="tel-bar"><span>THROTTLE ${tel.throttle}% (MODEL)</span><i style="width:${tel.throttle}%"></i></div>
        <div class="tel-bar brake"><span>BRAKE ${tel.brake}% (MODEL)</span><i style="width:${tel.brake}%"></i></div>
      </div>
      <div class="tiny dim mt-8">SECTORS ${car.sectors ? car.sectors.map((s, i) => `S${i + 1} ${(s / 1000).toFixed(3)}`).join(' · ') : 'pending'}</div>
      <div class="tiny dim mt-8">TRACK LIMITS (SIMULATED POSITION)</div>
      <div class="tiny ${limits?.offTrack ? 'off-text' : ''}">${esc(limitText)}</div>
      <div class="tiny dim mt-8">${esc(info.simple)}</div>
      <details class="mt-8" data-keep="car-advanced"${open}><summary class="tiny dim">Advanced car report</summary><div class="tiny dim" style="margin-top:4px">${esc(info.advanced)}</div></details>
      <div class="row wrap mt-8" style="gap:6px">
        <button class="btn small ghost" data-r-action="intel-tab" data-id="tyres">Tyre report</button>
        <button class="btn small ghost" data-r-action="intel-tab" data-id="pit">Pit strategy</button>
        <button class="btn small ghost" data-r-action="zoom" data-id="follow">Follow on map</button>
      </div>
      <div class="tiny dim mt-8">RECENT INCIDENTS</div>
      ${recent.length ? recent.map((i) => `<div class="tiny dim">Lap ${Math.min(i.lap, race.totalLaps)} · ${esc(i.type.replace('-', ' '))} · ${esc(i.description)}</div>`).join('') : '<div class="tiny dim">None in this session.</div>'}
      <div class="tiny dim mt-8">Telemetry: speed is real (from lap time and track length). Gear, RPM, throttle, brake and damage are model estimates. Fuel is not simulated. The side and track-limit line come from the simulated car position on the track model.</div>`;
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
    const causeEl = this.root.querySelector('#flag-cause');
    if (causeEl) causeEl.textContent = race.flagCause ? (race.flagSector && !/sector/i.test(race.flagCause) ? `${race.flagCause} (sector ${race.flagSector})` : race.flagCause) : race.flag === 'green' ? 'Track clear. No active flag.' : '';
    const pitBtn = this.root.querySelector('#pit-lane-btn');
    if (pitBtn) {
      pitBtn.textContent = race.pitClosed ? 'Pit lane: CLOSED' : 'Pit lane: OPEN';
      pitBtn.classList.toggle('danger', race.pitClosed);
    }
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

    // Real weather values from the race model.
    const weatherBox = this.root.querySelector('#weather-box');
    if (weatherBox) {
      const w = race.weather;
      const wetPct = Math.max(0, Math.min(100, Math.round(w.wetness * 100)));
      weatherBox.innerHTML = `<b>${esc(w.condition)}</b> · Air ${Math.round(w.airTemp)}°C · Track ${Math.round(w.trackTemp)}°C · ${wetPct}% wet<br><span class="dim">Humidity ${Math.max(0, Math.min(100, Math.round(w.humidity)))}% · Wind ${Math.round(w.windKph)} km/h ${esc(w.windDir)} · Forecast: ${esc(w.forecast)}</span>`;
    }

    const rows = timingTower(this.world);
    const leader = rows[0];
    const leaderBox = this.root.querySelector('#leader-box');
    if (leaderBox) leaderBox.innerHTML = leader ? `P1 · <b style="color:${leader.color}">#${leader.number} ${esc(leader.code)}</b> ${esc(leader.name)}` : '—';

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
          const gapCell = r.status === 'retired' ? '<span style="color:#ff7b76">DNF</span>' : r.status === 'dsq' ? 'DSQ' : r.pitting ? 'PIT' : esc(r.gap);
          return `<tr class="${cls}" data-r-action="intel-car" data-id="${r.driverId}" title="Open the car page">
            <td class="tpos">${r.status === 'retired' ? '—' : r.status === 'dsq' ? 'DSQ' : r.position}</td>
            <td><span class="team-bar" style="background:${r.color}"></span><span class="tname">${esc(r.name)}</span><span class="tcode">#${r.number} · ${esc(r.code)} · ${esc(r.teamName)}${r.notes.length ? ` · ${esc(r.notes.join(' '))}` : r.penalty ? ` · +${r.penalty}s` : ''}</span></td>
            <td>${gapCell}</td>
            <td>${r.status === 'retired' || r.status === 'dsq' ? '—' : esc(r.interval)}</td>
            <td title="Wear ${r.wear}%"><span class="tyre-chip" style="background:${tyreColor}">${TYRE_LABELS[r.tyre as Tyre]}</span> <span style="${wearTone}">${r.wear}%</span></td>
            <td>${r.stops}</td>
            <td>${esc(r.lastLap)}</td>
            <td>${esc(r.bestLap)}</td>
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
                const turnTxt = inc.frac != null ? ` · ${(inc.frac * 100).toFixed(0)}% of lap` : '';
                return `<div class="incident-card">
                  <div class="ih"><div><span class="badge ${sev}">${inc.severity}</span> <b class="small">Lap ${Math.min(inc.lap, race.totalLaps)} · ${inc.type.replace('-', ' ')}</b></div>
                  <span class="tiny dim">${inc.handled ? 'HANDLED' : 'OPEN'}</span></div>
                  <div class="idesc">${esc(inc.description)}</div>
                  <div class="tiny dim">${formatClock(inc.t)}${turnTxt} · recorded position on the map</div>
                  <div class="irec">${esc(inc.recommended)}</div>
                  <div class="iact">
                    ${inc.caseId ? `<span class="badge teal">Investigation opened</span>` : `<button class="btn small" data-r-action="investigate" data-id="${inc.id}">Open investigation</button>`}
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
    this.screenTrack = null;
    this.screenKey = '';
  };

  private ensureScreenTrack(w: number, h: number): ScreenTrack {
    const key = `${Math.round(w)}x${Math.round(h)}`;
    if (!this.screenTrack || this.screenKey !== key) {
      this.screenTrack = buildScreenTrack(this.trackGeo, w, h);
      this.screenKey = key;
    }
    return this.screenTrack;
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

    ctx.fillStyle = '#070b11';
    ctx.fillRect(0, 0, w, h);
    const st = this.ensureScreenTrack(w, h);
    const view = this.camView;
    const manual = this.cam.mode === 'manual';

    // Camera focus: track fraction in a car mode, or the centre plus pan.
    let focus: { x: number; y: number };
    if (view.focusFrac == null) {
      focus = {
        x: clamp(w / 2 + (manual ? this.panX : 0), w * 0.12, w * 0.88),
        y: clamp(h / 2 + (manual ? this.panY : 0), h * 0.12, h * 0.88),
      };
    } else {
      focus = screenPointAt(st, this.camFrac, this.camLat);
    }
    const z = this.cam.mode === 'overview' ? 1 : clamp(this.camZoomS, 1, CAMERA_ZOOM_MAX);

    ctx.save();
    ctx.translate(w / 2, h / 2);
    ctx.scale(z, z);
    ctx.translate(-focus.x, -focus.y);

    drawTrack(ctx, st, { showInfo: this.cam.showInfo && z < 2.8, dim: this.replayOn });

    // Incident markers at their recorded positions.
    const now = performance.now();
    const pulse = 0.55 + 0.45 * Math.sin(now / 260);
    const replayCut = this.replayOn ? this.replayT + 0.05 : Infinity;
    const marks = this.race.incidents.filter((i) => i.t <= replayCut).slice(0, 6);
    for (const inc of marks) {
      const p = screenPointAt(st, clamp(inc.frac ?? 0, 0, 0.999), inc.lat ?? 0);
      const colour = inc.type === 'collision' || inc.type === 'barrier' ? '#ff5a52' : inc.type === 'mechanical' || inc.type === 'weather' ? '#ffb020' : '#ffd400';
      ctx.strokeStyle = colour;
      ctx.globalAlpha = inc.severity === 'high' ? pulse : 0.8;
      ctx.lineWidth = 1.6 / z;
      ctx.beginPath();
      ctx.arc(p.x, p.y, 7, 0, Math.PI * 2);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(p.x - 3, p.y);
      ctx.lineTo(p.x + 3, p.y);
      ctx.moveTo(p.x, p.y - 3);
      ctx.lineTo(p.x, p.y + 3);
      ctx.stroke();
      ctx.globalAlpha = 1;
    }

    const cars = this.carsForFrame();
    const liveById = new Map(this.race.cars.map((c) => [c.driverId, c]));
    // Draw the back of the field first so the leaders stay on top.
    const drawOrder = [...cars].sort((a, b) => rankOf(a.status) - rankOf(b.status));
    const visibleCount = drawOrder.filter((c) => c.status !== 'retired' && c.status !== 'dsq').length;
    const baseCar = clamp(st.roadPx * 0.74 * Math.pow(z, 0.42), 9, 30);
    const leaderId = cars.find((c) => c.status === 'running' || c.status === 'finished')?.id ?? null;
    for (const c of drawOrder) {
      if (c.status === 'retired') continue;
      const driver = getDriver(this.world, c.id);
      const team = getTeam(this.world, driver.teamId);
      const live = liveById.get(c.id);
      const pos = screenPointAt(st, c.frac, c.lat);
      const limits = trackLimitState(this.trackGeo, c.frac, c.lat);
      drawF1Car(ctx, pos.x, pos.y, pos.angle, {
        size: baseCar,
        color: team.color,
        accent: teamAccent(team.color),
        number: driver.number,
        label: driver.code,
        showLabel: this.cam.showLabels,
        showNumber: true,
        labelColor: teamAccent(team.color),
        yaw: c.yaw,
        alpha: c.status === 'dsq' ? 0.3 : 1,
        highlight: c.id === leaderId && c.status !== 'dsq',
        pitting: !c.replay && !!live && live.pitTimer > 0,
        offTrack: limits.offTrack,
        tyreColor: c.replay ? undefined : live ? TYRE_COLORS[live.tyre] : undefined,
        simple: baseCar < 12 || visibleCount > 16,
      });
    }

    // Safety car marker at the front of the field.
    if (!this.replayOn && this.race.flag === 'sc' && leaderId) {
      const lc = cars.find((c) => c.id === leaderId);
      if (lc) {
        const p = screenPointAt(st, (lc.frac + 0.004) % 1, 0);
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(p.angle);
        ctx.fillStyle = '#ff8000';
        ctx.beginPath();
        ctx.rect(-3, -2.5, 7, 5);
        ctx.fill();
        ctx.fillStyle = '#1a0d00';
        ctx.font = '800 4.5px system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('SC', 0.5, 0.3);
        ctx.restore();
      }
    }

    ctx.restore();

    // Weather overlay (screen space).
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
    if (this.replayOn) {
      ctx.fillStyle = 'rgba(0, 210, 190, 0.035)';
      ctx.fillRect(0, 0, w, h);
    }
    void inkOn;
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
    if (this.wheelSaveTimer) window.clearTimeout(this.wheelSaveTimer);
    audio.stopEngine();
    cancelAnimationFrame(this.raf);
    this.root.removeEventListener('click', this.onClick);
    this.root.removeEventListener('change', this.onChange);
    this.root.removeEventListener('input', this.onInput);
    this.root.removeEventListener('toggle', this.onToggle, true);
    window.removeEventListener('keydown', this.onKey);
    window.removeEventListener('resize', this.resizeCanvas);
    this.canvas.removeEventListener('pointerdown', this.onPointerDown);
    this.canvas.removeEventListener('pointermove', this.onPointerMove);
    this.canvas.removeEventListener('pointerup', this.onPointerUp);
    this.canvas.removeEventListener('pointercancel', this.onPointerUp);
    this.canvas.removeEventListener('wheel', this.onWheel);
    this.root.innerHTML = '';
  }
}

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

/** Draw order: later entries are drawn on top. */
function rankOf(status: string): number {
  return status === 'finished' ? 2 : status === 'running' ? 1 : 0;
}

function formatReplayClock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${String(r).padStart(2, '0')}`;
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
