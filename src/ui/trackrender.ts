import {
  BARRIER_M,
  KERB_WIDTH_M,
  RUNOFF_WIDTH_M,
  TRACK_HALF_WIDTH_M,
  trackPoint,
  type TrackGeo,
} from '../engine/track';

/**
 * Top-down circuit drawing. Track widths, kerb length, run-off, gravel bed,
 * pit lane and DRS zone positions come from the model geometry in
 * `engine/track.ts`. They are a labelled model, not surveyed track data.
 */

export interface ScreenTrack {
  geo: TrackGeo;
  w: number;
  h: number;
  /** Canvas pixels per metre. */
  pxPerM: number;
  /** Canvas pixels per layout unit. */
  pxPerUnit: number;
  ox: number;
  oy: number;
  total: number;
  cum: number[];
  /** Stroke width of the racing surface in pixels. */
  roadPx: number;
}

/** Fit the circuit, its run-off and its barrier into the canvas. */
export function buildScreenTrack(geo: TrackGeo, w: number, h: number): ScreenTrack {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const [x, y] of geo.pts) {
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minY = Math.min(minY, y);
    maxY = Math.max(maxY, y);
  }
  // Widths are drawn larger than true scale so they stay visible on a phone.
  // Positions along the centre line are fitted to the circuit shape.
  const roadPx = clampNumber(Math.min(w, h) * 0.05, 9, 24);
  const pxPerM = roadPx / (TRACK_HALF_WIDTH_M * 2);
  const pad = (BARRIER_M + 3) * pxPerM + 10;
  const pxPerUnit = Math.min((w - pad * 2) / Math.max(1e-6, maxX - minX), (h - pad * 2) / Math.max(1e-6, maxY - minY));
  const ox = (w - (maxX - minX) * pxPerUnit) / 2 - minX * pxPerUnit;
  const oy = (h - (maxY - minY) * pxPerUnit) / 2 - minY * pxPerUnit;
  return {
    geo,
    w,
    h,
    pxPerM,
    pxPerUnit,
    ox,
    oy,
    total: geo.totalUnits,
    cum: geo.cum,
    roadPx,
  };
}

function clampNumber(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

export interface ScreenPoint {
  x: number;
  y: number;
  angle: number;
}

/** Screen position for a lap fraction and a lateral offset in metres (positive = driver's right). */
export function screenPointAt(st: ScreenTrack, frac: number, latM = 0): ScreenPoint {
  const p = trackPoint(st.geo, frac);
  const x = st.ox + p.x * st.pxPerUnit - Math.sin(p.angle) * latM * st.pxPerM;
  const y = st.oy + p.y * st.pxPerUnit + Math.cos(p.angle) * latM * st.pxPerM;
  return { x, y, angle: p.angle };
}

function centrePath(ctx: CanvasRenderingContext2D, st: ScreenTrack): void {
  ctx.beginPath();
  const pts = st.geo.pts;
  for (let i = 0; i < pts.length; i++) {
    const x = st.ox + pts[i][0] * st.pxPerUnit;
    const y = st.oy + pts[i][1] * st.pxPerUnit;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.closePath();
}

function offsetPolyline(st: ScreenTrack, latM: number, from: number, to: number, steps: number, ox = 0, oy = 0): [number, number][] {
  const out: [number, number][] = [];
  for (let i = 0; i <= steps; i++) {
    const f = from + ((to - from) * i) / steps;
    const p = screenPointAt(st, f, latM);
    out.push([p.x + ox, p.y + oy]);
  }
  return out;
}

function strokePolyline(ctx: CanvasRenderingContext2D, pts: [number, number][]): void {
  ctx.beginPath();
  pts.forEach((p, i) => (i === 0 ? ctx.moveTo(p[0], p[1]) : ctx.lineTo(p[0], p[1])));
  ctx.stroke();
}

/** A short segment across the track at a lap fraction. */
function crossLine(ctx: CanvasRenderingContext2D, st: ScreenTrack, frac: number, fromM: number, toM: number): void {
  const a = screenPointAt(st, frac, fromM);
  const b = screenPointAt(st, frac, toM);
  ctx.beginPath();
  ctx.moveTo(a.x, a.y);
  ctx.lineTo(b.x, b.y);
  ctx.stroke();
}

export interface TrackDrawOptions {
  /** Show corner numbers and sector labels. */
  showInfo?: boolean;
  /** Extra low-contrast dim for the incident replay background. */
  dim?: boolean;
}

/**
 * Draw the circuit: grass, gravel bed, run-off, track surface, white track-limit
 * lines, kerbs at corners, sector lines, start/finish line, DRS zones and the pit lane.
 */
export function drawTrack(ctx: CanvasRenderingContext2D, st: ScreenTrack, opts: TrackDrawOptions = {}): void {
  const geo = st.geo;
  const road = st.roadPx;
  const pxM = st.pxPerM;
  ctx.save();
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';

  // Ground: grass infield.
  ctx.fillStyle = opts.dim ? '#08120d' : '#0d2117';
  ctx.fillRect(0, 0, st.w, st.h);

  // Gravel bed from the run-off edge to the barrier line.
  ctx.strokeStyle = '#5d4c33';
  ctx.lineWidth = BARRIER_M * 2 * pxM;
  centrePath(ctx, st);
  ctx.stroke();

  // Run-off area beyond the kerb.
  ctx.strokeStyle = '#232a36';
  ctx.lineWidth = (TRACK_HALF_WIDTH_M + KERB_WIDTH_M + RUNOFF_WIDTH_M) * 2 * pxM;
  ctx.stroke();

  // Kerb zone base (kerbs are painted at corners below).
  ctx.strokeStyle = '#161c26';
  ctx.lineWidth = (TRACK_HALF_WIDTH_M + KERB_WIDTH_M) * 2 * pxM;
  ctx.stroke();

  // Racing surface.
  ctx.strokeStyle = '#343c4b';
  ctx.lineWidth = road;
  ctx.stroke();
  ctx.strokeStyle = 'rgba(255,255,255,0.035)';
  ctx.lineWidth = road * 0.55;
  ctx.stroke();

  // Kerbs: alternating red and white blocks on both edges at every corner.
  const kerbHalf = 0.45;
  if (road > 5) {
    for (const corner of geo.corners) {
      const span = 0.012;
      const blocks = 6;
      for (let b = 0; b < blocks; b++) {
        const f0 = corner.frac - span + (b / blocks) * span * 2;
        const f1 = corner.frac - span + ((b + 1) / blocks) * span * 2;
        for (const side of [1, -1]) {
          const latA = side * (TRACK_HALF_WIDTH_M + kerbHalf);
          const latB = side * (TRACK_HALF_WIDTH_M + kerbHalf - 0.85);
          const p0 = screenPointAt(st, f0, latA);
          const p1 = screenPointAt(st, f1, latA);
          const p2 = screenPointAt(st, f1, latB);
          const p3 = screenPointAt(st, f0, latB);
          ctx.fillStyle = b % 2 === 0 ? '#e9edf5' : '#c81020';
          ctx.beginPath();
          ctx.moveTo(p0.x, p0.y);
          ctx.lineTo(p1.x, p1.y);
          ctx.lineTo(p2.x, p2.y);
          ctx.lineTo(p3.x, p3.y);
          ctx.closePath();
          ctx.fill();
        }
      }
    }
  }

  // White track-limit lines on both sides.
  ctx.strokeStyle = 'rgba(240,244,250,0.92)';
  ctx.lineWidth = Math.max(1, 0.16 * pxM);
  for (const side of [1, -1]) {
    strokePolyline(ctx, offsetPolyline(st, side * TRACK_HALF_WIDTH_M, 0, 1, 170));
  }

  // Subtle centre dashes.
  ctx.save();
  ctx.setLineDash([3, 11]);
  ctx.strokeStyle = 'rgba(255,255,255,0.12)';
  ctx.lineWidth = 1;
  strokePolyline(ctx, offsetPolyline(st, 0, 0, 1, 170));
  ctx.restore();

  // DRS zones: green line along the inside and a DRS label at the start.
  ctx.strokeStyle = 'rgba(20, 220, 120, 0.8)';
  ctx.lineWidth = Math.max(1.4, 0.3 * pxM);
  for (const zone of geo.drs) {
    strokePolyline(ctx, offsetPolyline(st, -TRACK_HALF_WIDTH_M + 0.7, zone.from, zone.to, 14));
  }

  // Sector boundaries.
  ctx.strokeStyle = 'rgba(255, 212, 0, 0.85)';
  ctx.lineWidth = Math.max(1.2, 0.3 * pxM);
  crossLine(ctx, st, geo.sectors[0], -TRACK_HALF_WIDTH_M, TRACK_HALF_WIDTH_M);
  crossLine(ctx, st, geo.sectors[1], -TRACK_HALF_WIDTH_M, TRACK_HALF_WIDTH_M);

  // Pit lane on the inside beside the start and finish line.
  const pitSide = geo.pit.side;
  const pitLat = pitSide * geo.pit.offsetM;
  const pitPts = offsetPolyline(st, pitLat, geo.pit.entry, geo.pit.exit + 1, 44);
  ctx.strokeStyle = '#1b212c';
  ctx.lineWidth = Math.max(3, 4.6 * pxM);
  strokePolyline(ctx, pitPts);
  ctx.strokeStyle = '#4a5466';
  ctx.lineWidth = Math.max(1.5, 2.6 * pxM);
  strokePolyline(ctx, pitPts);
  // Pit lane white edges.
  ctx.strokeStyle = 'rgba(240,244,250,0.65)';
  ctx.lineWidth = Math.max(0.8, 0.14 * pxM);
  for (const d of [-1.9, 1.9]) {
    strokePolyline(ctx, offsetPolyline(st, pitLat + d, geo.pit.entry, geo.pit.exit + 1, 44));
  }
  // Pit boxes between entry and the start line.
  ctx.fillStyle = 'rgba(225, 6, 0, 0.55)';
  for (let k = 0; k < 10; k++) {
    const f = geo.pit.entry + 0.012 + k * 0.0045;
    const a = screenPointAt(st, f, pitLat + pitSide * 1.9);
    const b = screenPointAt(st, f + 0.002, pitLat + pitSide * 1.9);
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.strokeStyle = 'rgba(255,255,255,0.35)';
    ctx.lineWidth = 1;
    ctx.stroke();
  }

  // Start and finish line: chequered band across the track.
  const cells = 8;
  for (let row = 0; row < 2; row++) {
    for (let c = 0; c < cells; c++) {
      const lat0 = -TRACK_HALF_WIDTH_M + (c / cells) * TRACK_HALF_WIDTH_M * 2;
      const lat1 = -TRACK_HALF_WIDTH_M + ((c + 1) / cells) * TRACK_HALF_WIDTH_M * 2;
      const f0 = (row - 1) * 0.0016;
      const f1 = row * 0.0016;
      const p0 = screenPointAt(st, f0, lat0);
      const p1 = screenPointAt(st, f0, lat1);
      const p2 = screenPointAt(st, f1, lat1);
      const p3 = screenPointAt(st, f1, lat0);
      ctx.fillStyle = (row + c) % 2 === 0 ? '#f4f6fa' : '#10141b';
      ctx.beginPath();
      ctx.moveTo(p0.x, p0.y);
      ctx.lineTo(p1.x, p1.y);
      ctx.lineTo(p2.x, p2.y);
      ctx.lineTo(p3.x, p3.y);
      ctx.closePath();
      ctx.fill();
    }
  }

  // Labels: sectors, DRS, pit lane and corner numbers.
  const font = `700 ${Math.max(8, Math.min(11, 9 + pxM * 0.35))}px system-ui, sans-serif`;
  ctx.fillStyle = 'rgba(255,255,255,0.55)';
  ctx.font = font;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const pitLabel = screenPointAt(st, geo.pit.entry + 0.02, pitLat - pitSide * 3.4);
  ctx.fillText('PIT LANE', pitLabel.x, pitLabel.y);
  if (opts.showInfo) {
    ctx.fillStyle = 'rgba(255,212,0,0.8)';
    for (let s = 0; s < 3; s++) {
      const p = screenPointAt(st, (s + 0.5) / 3, 0);
      ctx.fillText(`S${s + 1}`, p.x, p.y);
    }
    ctx.fillStyle = 'rgba(30, 230, 130, 0.9)';
    for (const zone of geo.drs) {
      const p = screenPointAt(st, zone.from, TRACK_HALF_WIDTH_M + 2.2);
      ctx.fillText('DRS', p.x, p.y);
    }
    if (road > 9) {
      ctx.fillStyle = 'rgba(255,255,255,0.6)';
      ctx.font = `700 ${Math.max(7, Math.min(10, 8 + pxM * 0.3))}px system-ui, sans-serif`;
      for (const corner of geo.corners) {
        const p = screenPointAt(st, corner.frac, -corner.direction * (TRACK_HALF_WIDTH_M + KERB_WIDTH_M + 2.6));
        ctx.fillText(`T${corner.number}`, p.x, p.y);
      }
    }
  }
  ctx.restore();
}
