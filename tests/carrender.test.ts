import { describe, expect, it } from 'vitest';
import { drawF1Car, inkOn, teamAccent } from '../src/ui/carrender';
import { buildScreenTrack, drawTrack, screenPointAt } from '../src/ui/trackrender';
import { buildTrack, TRACK_HALF_WIDTH_M } from '../src/engine/track';
import { createWorld } from '../src/engine/world';
import { callsOf, fakeCtx } from './helpers/fakecanvas';

function circuit() {
  const world = createWorld({ mode: 'career', preset: 'fictional', seed: 11, races: 5, presidentName: 'Adam' });
  return world.calendar[0].circuit;
}

describe('F1 car renderer', () => {
  it('draws an F1 car with four tyres, wings, body and a number', () => {
    const ctx = fakeCtx();
    drawF1Car(ctx, 100, 80, 0.6, { size: 24, color: '#e10600', number: 44, label: 'HAM', showLabel: true, showNumber: true });
    // Four wheel hubs (one ellipse per wheel), plus cockpit, airbox and helmet ellipses.
    expect(callsOf(ctx, 'ellipse').length).toBeGreaterThanOrEqual(4);
    // Many filled parts: floor, wings, body, sidepods, wheels, cockpit.
    expect(callsOf(ctx, 'fill').length).toBeGreaterThanOrEqual(16);
    expect(callsOf(ctx, 'stroke').length).toBeGreaterThanOrEqual(4);
    const texts = callsOf(ctx, 'fillText').map((c) => String(c.args[0]));
    expect(texts).toContain('44');
    expect(texts).toContain('HAM');
    // Position and rotation are applied.
    expect(callsOf(ctx, 'translate')[0].args).toEqual([100, 80]);
    expect(callsOf(ctx, 'rotate')[0].args[0]).toBeCloseTo(0.6, 6);
    // Balanced save/restore.
    expect(callsOf(ctx, 'save').length).toBe(callsOf(ctx, 'restore').length);
  });

  it('never draws the car body as a circle', () => {
    const ctx = fakeCtx();
    drawF1Car(ctx, 50, 50, 1.2, { size: 30, color: '#00d2be', number: 12, showNumber: true });
    // A plain car has no arc calls at all: wings and body are polygons and rounded rectangles.
    expect(callsOf(ctx, 'arc').length).toBe(0);
    // The body is built from polygon/rounded-rectangle paths (moveTo/arcTo), not arcs.
    expect(callsOf(ctx, 'moveTo').length).toBeGreaterThan(10);
    expect(callsOf(ctx, 'arcTo').length).toBeGreaterThan(8);
  });

  it('keeps the same shape and proportions at every size', () => {
    const small = fakeCtx();
    const large = fakeCtx();
    drawF1Car(small, 0, 0, 0, { size: 20, color: '#2a6df4' });
    drawF1Car(large, 0, 0, 0, { size: 40, color: '#2a6df4' });
    // Compare every path coordinate: the large car is exactly twice the small car.
    const coords = (ctx: ReturnType<typeof fakeCtx>) =>
      ctx.calls.filter((c) => c.name === 'moveTo' || c.name === 'lineTo').flatMap((c) => c.args.map((a) => Number(a)));
    const a = coords(small);
    const b = coords(large);
    expect(a.length).toBe(b.length);
    expect(a.length).toBeGreaterThan(40);
    for (let i = 0; i < a.length; i++) {
      if (Math.abs(a[i]) < 1e-9) expect(Math.abs(b[i])).toBeLessThan(1e-6);
      else expect(b[i] / a[i]).toBeCloseTo(2, 5);
    }
  });

  it('rotates smoothly with the direction of travel and adds the spin angle', () => {
    const ctx = fakeCtx();
    drawF1Car(ctx, 10, 10, -1.9, { size: 20, color: '#ff8000', yaw: 0.4 });
    expect(callsOf(ctx, 'rotate')[0].args[0]).toBeCloseTo(-1.5, 6);
  });

  it('shows the driver number only when the car is large enough', () => {
    const tiny = fakeCtx();
    drawF1Car(tiny, 0, 0, 0, { size: 10, color: '#ffd400', number: 9, showNumber: true });
    expect(callsOf(tiny, 'fillText').map((c) => String(c.args[0]))).not.toContain('9');
    const big = fakeCtx();
    drawF1Car(big, 0, 0, 0, { size: 22, color: '#ffd400', number: 9, showNumber: true });
    expect(callsOf(big, 'fillText').map((c) => String(c.args[0]))).toContain('9');
  });

  it('draws the label upright in screen space only when asked', () => {
    const withLabel = fakeCtx();
    drawF1Car(withLabel, 30, 30, 2.2, { size: 20, color: '#e10600', label: 'VOS', showLabel: true });
    const labelCall = callsOf(withLabel, 'fillText').find((c) => c.args[0] === 'VOS');
    expect(labelCall).toBeTruthy();
    // Label position is not rotated: x is the car x, y is above the car.
    expect(labelCall!.args[1]).toBe(30);
    expect(Number(labelCall!.args[2])).toBeLessThan(30);
    const noLabel = fakeCtx();
    drawF1Car(noLabel, 30, 30, 2.2, { size: 20, color: '#e10600', label: 'VOS', showLabel: false });
    expect(callsOf(noLabel, 'fillText').map((c) => c.args[0])).not.toContain('VOS');
  });

  it('marks off-track cars with a red ring and dims disqualified cars', () => {
    const plain = fakeCtx();
    drawF1Car(plain, 0, 0, 0, { size: 20, color: '#ff8700' });
    const off = fakeCtx();
    drawF1Car(off, 0, 0, 0, { size: 20, color: '#ff8700', offTrack: true });
    expect(callsOf(off, 'arc').length).toBe(callsOf(plain, 'arc').length + 1);
    const dim = fakeCtx();
    drawF1Car(dim, 0, 0, 0, { size: 20, color: '#ff8700', alpha: 0.3 });
    // globalAlpha is scaled by the option and restored afterwards.
    expect(Math.abs(Number(dim.props.globalAlpha) - 0.3)).toBeLessThan(1e-6);
  });

  it('uses a secondary colour that stays visible on light and dark liveries', () => {
    expect(teamAccent('#e10600')).not.toBe(teamAccent('#e8e8e8'));
    expect(teamAccent('#e8e8e8')).not.toBe('rgb(232,232,232)');
    expect(inkOn('#ffd400')).toBe('#0a0d13');
    expect(inkOn('#1e3fa8')).toBe('#ffffff');
    // Every team gets a valid accent and ink colour.
    const world = createWorld({ mode: 'career', preset: 'real-inspired', seed: 3, races: 3 });
    for (const team of world.teams) {
      expect(teamAccent(team.color)).toMatch(/^rgb\(/);
      expect(inkOn(team.color)).toMatch(/^#/);
    }
  });
});

describe('track renderer', () => {
  it('draws surface, white track-limit lines, kerbs, run-off, gravel and the pit lane', () => {
    const geo = buildTrack(circuit());
    const st = buildScreenTrack(geo, 370, 460);
    const ctx = fakeCtx();
    expect(() => drawTrack(ctx, st, { showInfo: true })).not.toThrow();
    // Several thick strokes: gravel bed, run-off, kerb base, surface, centre glow.
    expect(callsOf(ctx, 'stroke').length).toBeGreaterThanOrEqual(8);
    // Kerb blocks are filled polygons.
    expect(callsOf(ctx, 'fill').length).toBeGreaterThan(30);
    // The circuit stays inside the canvas after fitting.
    for (const [x, y] of geo.pts) {
      const px = st.ox + x * st.pxPerUnit;
      const py = st.oy + y * st.pxPerUnit;
      expect(px).toBeGreaterThan(0);
      expect(px).toBeLessThan(370);
      expect(py).toBeGreaterThan(0);
      expect(py).toBeLessThan(460);
    }
    // Labels include sector, DRS and pit lane text.
    const texts = callsOf(ctx, 'fillText').map((c) => String(c.args[0]));
    expect(texts).toContain('S1');
    expect(texts).toContain('S2');
    expect(texts).toContain('S3');
    expect(texts).toContain('PIT LANE');
    expect(texts.some((t) => t.startsWith('T'))).toBe(true);
  });

  it('places lateral offsets outside the white line at half the road width', () => {
    const geo = buildTrack(circuit());
    const st = buildScreenTrack(geo, 370, 460);
    for (const frac of [0.1, 0.37, 0.72]) {
      const centre = screenPointAt(st, frac, 0);
      const right = screenPointAt(st, frac, TRACK_HALF_WIDTH_M);
      const left = screenPointAt(st, frac, -TRACK_HALF_WIDTH_M);
      expect(Math.hypot(right.x - centre.x, right.y - centre.y)).toBeCloseTo(st.roadPx / 2, 4);
      expect(Math.hypot(left.x - centre.x, left.y - centre.y)).toBeCloseTo(st.roadPx / 2, 4);
    }
    // A car 9 m from the centre line is drawn in the run-off, beyond the white line.
    const off = screenPointAt(st, 0.37, 9);
    const centre = screenPointAt(st, 0.37, 0);
    expect(Math.hypot(off.x - centre.x, off.y - centre.y)).toBeGreaterThan(st.roadPx / 2);
  });
});
