import { CAR_LENGTH_M, CAR_WIDTH_M } from '../engine/track';

/**
 * One top-down Formula 1 car renderer. Live racing, the race replay and the
 * incident replay all call this function, so a car always has the same shape.
 *
 * All parts are drawn in metres and scaled by the requested car length, so the
 * proportions never change. The car faces +x before rotation. A circle is never
 * used for the body: the body is made of the floor, nose, monocoque, sidepods,
 * engine cover, front wing and rear wing, with four exposed tyres.
 */

export interface CarDrawOptions {
  /** Car length in pixels. */
  size: number;
  /** Team colour. */
  color: string;
  /** Secondary colour for wings and stripes. Derived from the team colour when omitted. */
  accent?: string;
  /** Driver race number. */
  number?: number;
  /** Three-letter driver code shown above the car. */
  label?: string;
  showLabel?: boolean;
  showNumber?: boolean;
  /** Extra rotation from a spin, radians. */
  yaw?: number;
  /** 0..1 opacity. */
  alpha?: number;
  highlight?: boolean;
  pitting?: boolean;
  offTrack?: boolean;
  /** Tyre compound, shown as a coloured band on each tyre. */
  tyreColor?: string;
  /** Draw fewer parts (no shadow, no stripes, no number) for small or distant cars. */
  simple?: boolean;
  /** Text colour for the label. */
  labelColor?: string;
}

const BODY_LEN = CAR_LENGTH_M;
const WHEEL_DIA = 0.72;
const WHEEL_W_FRONT = 0.38;
const WHEEL_W_REAR = 0.48;
const FRONT_AXLE_X = 1.55;
const REAR_AXLE_X = -1.65;
const WHEEL_Y = 0.82;

function hexToRgb(hex: string): [number, number, number] {
  let h = (hex || '#888888').replace('#', '');
  if (h.length === 3) h = h.split('').map((c) => c + c).join('');
  const n = parseInt(h, 16);
  if (!Number.isFinite(n)) return [136, 136, 136];
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function mix(hex: string, target: [number, number, number], amount: number): string {
  const [r, g, b] = hexToRgb(hex);
  const rr = Math.round(r + (target[0] - r) * amount);
  const gg = Math.round(g + (target[1] - g) * amount);
  const bb = Math.round(b + (target[2] - b) * amount);
  return `rgb(${rr},${gg},${bb})`;
}

/** Secondary team colour: lighter for dark liveries, darker for light liveries. */
export function teamAccent(color: string): string {
  const [r, g, b] = hexToRgb(color);
  const lum = (r * 0.299 + g * 0.587 + b * 0.114) / 255;
  return lum < 0.5 ? mix(color, [255, 255, 255], 0.42) : mix(color, [0, 0, 0], 0.42);
}

/** Ink colour (number and text) that stays readable on a livery. */
export function inkOn(color: string): string {
  const [r, g, b] = hexToRgb(color);
  const lum = (r * 0.299 + g * 0.587 + b * 0.114) / 255;
  return lum > 0.6 ? '#0a0d13' : '#ffffff';
}

function poly(ctx: CanvasRenderingContext2D, u: number, pts: [number, number][]): void {
  ctx.beginPath();
  pts.forEach(([x, y], i) => {
    if (i === 0) ctx.moveTo(x * u, y * u);
    else ctx.lineTo(x * u, y * u);
  });
  ctx.closePath();
}

function rrect(ctx: CanvasRenderingContext2D, u: number, x: number, y: number, w: number, h: number, r: number): void {
  const rad = Math.min(r, w / 2, h / 2) * u;
  const X = x * u;
  const Y = y * u;
  const W = w * u;
  const H = h * u;
  ctx.beginPath();
  ctx.moveTo(X + rad, Y);
  ctx.arcTo(X + W, Y, X + W, Y + H, rad);
  ctx.arcTo(X + W, Y + H, X, Y + H, rad);
  ctx.arcTo(X, Y + H, X, Y, rad);
  ctx.arcTo(X, Y, X + W, Y, rad);
  ctx.closePath();
}

function wheel(ctx: CanvasRenderingContext2D, u: number, cx: number, cy: number, w: number, h: number, tyreColor: string | undefined, band: boolean): void {
  rrect(ctx, u, cx - w / 2, cy - h / 2, w, h, 0.12);
  ctx.fillStyle = '#0b0c10';
  ctx.fill();
  ctx.lineWidth = Math.max(0.6, 0.045 * u);
  ctx.strokeStyle = '#3a3f4b';
  ctx.stroke();
  if (band && tyreColor) {
    // Compound band across the tread.
    ctx.fillStyle = tyreColor;
    ctx.fillRect((cx - 0.045) * u, (cy - h / 2 + 0.05) * u, 0.09 * u, (h - 0.1) * u);
  }
  // Hub.
  ctx.fillStyle = '#6b7280';
  ctx.beginPath();
  ctx.ellipse(cx * u, cy * u, 0.13 * u, 0.09 * u, 0, 0, Math.PI * 2);
  ctx.fill();
}

/**
 * Draw one car with its centre at (x, y), rotated to `heading` plus the spin angle `yaw`.
 */
export function drawF1Car(ctx: CanvasRenderingContext2D, x: number, y: number, heading: number, opts: CarDrawOptions): void {
  const size = Math.max(4, opts.size);
  const u = size / BODY_LEN;
  const color = opts.color || '#888888';
  const accent = opts.accent || teamAccent(color);
  const ink = inkOn(color);
  const full = !opts.simple && size >= 11;
  const halfW = CAR_WIDTH_M / 2;

  ctx.save();
  ctx.translate(x, y);
  ctx.globalAlpha *= opts.alpha ?? 1;

  // Off-track marker and leader highlight sit in screen space.
  if (opts.offTrack) {
    ctx.save();
    ctx.strokeStyle = 'rgba(255, 80, 72, 0.95)';
    ctx.lineWidth = Math.max(1.4, size * 0.07);
    ctx.beginPath();
    ctx.arc(0, 0, size * 0.52 + 3, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }
  if (opts.highlight) {
    ctx.save();
    ctx.strokeStyle = 'rgba(255,255,255,0.85)';
    ctx.lineWidth = Math.max(1, size * 0.05);
    ctx.beginPath();
    ctx.ellipse(0, 0, size * 0.56, size * 0.34, 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  ctx.rotate(heading + (opts.yaw ?? 0));

  if (full) {
    // Shadow.
    ctx.fillStyle = 'rgba(0,0,0,0.45)';
    rrect(ctx, u, -2.05, -halfW + 0.1, 4.25, CAR_WIDTH_M, 0.5);
    ctx.fill();
  }

  // Floor and diffuser (dark base under the body).
  ctx.fillStyle = '#0c1017';
  rrect(ctx, u, -2.15, -0.72, 3.4, 1.44, 0.14);
  ctx.fill();

  // Rear wing: endplates and two planes.
  ctx.fillStyle = accent;
  rrect(ctx, u, -2.82, -0.56, 0.72, 0.1, 0.03);
  ctx.fill();
  rrect(ctx, u, -2.82, 0.46, 0.72, 0.1, 0.03);
  ctx.fill();
  ctx.fillStyle = color;
  rrect(ctx, u, -2.72, -0.52, 0.3, 1.04, 0.04);
  ctx.fill();
  if (full) {
    ctx.fillStyle = accent;
    rrect(ctx, u, -2.58, -0.5, 0.11, 1.0, 0.03);
    ctx.fill();
    // DRS flap slot.
    ctx.fillStyle = 'rgba(0,0,0,0.45)';
    ctx.fillRect(-2.45 * u, -0.48 * u, Math.max(0.6, 0.045 * u), 0.96 * u);
  }

  // Rear tyres.
  wheel(ctx, u, REAR_AXLE_X, -WHEEL_Y, WHEEL_DIA, WHEEL_W_REAR, opts.tyreColor, full);
  wheel(ctx, u, REAR_AXLE_X, WHEEL_Y, WHEEL_DIA, WHEEL_W_REAR, opts.tyreColor, full);

  // Front tyres.
  wheel(ctx, u, FRONT_AXLE_X, -WHEEL_Y, WHEEL_DIA, WHEEL_W_FRONT, opts.tyreColor, full);
  wheel(ctx, u, FRONT_AXLE_X, WHEEL_Y, WHEEL_DIA, WHEEL_W_FRONT, opts.tyreColor, full);

  // Front wing: main plane, upper flap and endplates.
  ctx.fillStyle = accent;
  rrect(ctx, u, 2.3, -0.99, 0.3, 1.98, 0.05);
  ctx.fill();
  if (full) {
    ctx.fillStyle = color;
    rrect(ctx, u, 2.46, -0.9, 0.2, 1.8, 0.04);
    ctx.fill();
  }
  ctx.fillStyle = accent;
  rrect(ctx, u, 2.14, -1.01, 0.48, 0.09, 0.03);
  ctx.fill();
  rrect(ctx, u, 2.14, 0.92, 0.48, 0.09, 0.03);
  ctx.fill();

  // Nose cone.
  ctx.fillStyle = color;
  poly(ctx, u, [[2.55, -0.07], [2.45, -0.13], [1.05, -0.23], [1.05, 0.23], [2.45, 0.13], [2.55, 0.07]]);
  ctx.fill();
  if (full) {
    ctx.fillStyle = accent;
    poly(ctx, u, [[2.5, -0.07], [2.42, -0.11], [1.9, -0.15], [1.9, 0.15], [2.42, 0.11], [2.5, 0.07]]);
    ctx.fill();
  }

  // Monocoque and sidepods.
  ctx.fillStyle = color;
  poly(ctx, u, [[1.1, -0.22], [0.62, -0.42], [-0.55, -0.36], [-1.15, -0.2], [-1.6, -0.16], [-1.6, 0.16], [-1.15, 0.2], [-0.55, 0.36], [0.62, 0.42], [1.1, 0.22]]);
  ctx.fill();
  // Sidepod inlets and top stripes.
  ctx.fillStyle = '#0a0d13';
  rrect(ctx, u, 0.52, -0.4, 0.12, 0.17, 0.04);
  ctx.fill();
  rrect(ctx, u, 0.52, 0.23, 0.12, 0.17, 0.04);
  ctx.fill();
  if (full) {
    ctx.fillStyle = accent;
    poly(ctx, u, [[0.5, -0.385], [-0.5, -0.33], [-1.1, -0.19], [-1.1, -0.13], [-0.5, -0.26], [0.5, -0.3]]);
    ctx.fill();
    poly(ctx, u, [[0.5, 0.385], [-0.5, 0.33], [-1.1, 0.19], [-1.1, 0.13], [-0.5, 0.26], [0.5, 0.3]]);
    ctx.fill();
  }

  // Engine cover and shark fin.
  ctx.fillStyle = accent;
  poly(ctx, u, [[-0.6, -0.16], [-1.5, -0.14], [-2.2, -0.08], [-2.2, 0.08], [-1.5, 0.14], [-0.6, 0.16]]);
  ctx.fill();
  if (full) {
    ctx.fillStyle = mix(color, [0, 0, 0], 0.3);
    poly(ctx, u, [[-1.0, -0.05], [-2.0, -0.03], [-2.0, 0.03], [-1.0, 0.05]]);
    ctx.fill();
  }

  // Airbox and halo.
  ctx.fillStyle = '#0b0e14';
  ctx.beginPath();
  ctx.ellipse(-0.42 * u, 0, 0.22 * u, 0.15 * u, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = '#dfe5ee';
  ctx.lineWidth = Math.max(0.7, 0.06 * u);
  ctx.beginPath();
  ctx.ellipse(0.36 * u, 0, 0.34 * u, 0.25 * u, 0, -0.2, Math.PI + 0.2);
  ctx.stroke();

  // Cockpit and driver helmet.
  ctx.fillStyle = '#070a0f';
  ctx.beginPath();
  ctx.ellipse(0.4 * u, 0, 0.27 * u, 0.19 * u, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = ink;
  ctx.beginPath();
  ctx.ellipse(0.36 * u, 0, 0.12 * u, 0.11 * u, 0, 0, Math.PI * 2);
  ctx.fill();

  // Car number on the engine cover.
  if (opts.showNumber && opts.number != null && size >= 14) {
    ctx.save();
    ctx.translate(-1.55 * u, 0);
    ctx.rotate(-Math.PI / 2);
    ctx.fillStyle = ink;
    ctx.font = `800 ${Math.max(6, Math.round(size * 0.32))}px system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(opts.number), 0, 0);
    ctx.restore();
  }

  // Pit lane marker: yellow bar across the rear wing.
  if (opts.pitting) {
    ctx.fillStyle = '#ffd400';
    ctx.fillRect(-2.9 * u, -0.62 * u, Math.max(1.5, 0.16 * u), 1.24 * u);
  }

  ctx.restore();

  // Driver code label, upright in screen space so it stays readable at any heading.
  if (opts.showLabel && opts.label) {
    const fs = Math.max(6.5, Math.min(10, size * 0.5));
    ctx.save();
    ctx.font = `800 ${fs}px system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const tw = ctx.measureText(opts.label).width;
    const lx = x;
    const ly = y - size * 0.55 - fs * 0.7;
    ctx.fillStyle = 'rgba(5,8,13,0.78)';
    ctx.beginPath();
    ctx.rect(lx - tw / 2 - 2.5, ly - fs / 2 - 1.5, tw + 5, fs + 3);
    ctx.fill();
    ctx.fillStyle = opts.labelColor || '#ffffff';
    ctx.fillText(opts.label, lx, ly);
    ctx.restore();
  }
}
