/** Minimal recording canvas context for drawing tests (no browser needed). */

export interface DrawCall {
  name: string;
  args: unknown[];
}

export interface FakeCanvas extends CanvasRenderingContext2D {
  calls: DrawCall[];
  props: Record<string, unknown>;
}

const METHODS = [
  'save', 'restore', 'translate', 'rotate', 'scale', 'beginPath', 'moveTo', 'lineTo', 'arcTo', 'closePath',
  'fill', 'stroke', 'fillRect', 'strokeRect', 'rect', 'arc', 'ellipse', 'fillText', 'strokeText',
  'setTransform', 'clearRect', 'clip', 'setLineDash', 'quadraticCurveTo', 'bezierCurveTo', 'measureText',
];

export function fakeCtx(): FakeCanvas {
  const calls: DrawCall[] = [];
  const props: Record<string, unknown> = { globalAlpha: 1 };
  const target: Record<string, unknown> = {};
  for (const name of METHODS) {
    target[name] = (...args: unknown[]) => {
      calls.push({ name, args });
      if (name === 'measureText') return { width: String(args[0]).length * 5 };
      return undefined;
    };
  }
  target.calls = calls;
  target.props = props;
  return new Proxy(target, {
    get(t, prop: string) {
      if (prop in t) return t[prop];
      return props[prop];
    },
    set(t, prop: string, value) {
      props[prop] = value;
      return true;
    },
  }) as unknown as FakeCanvas;
}

export function callsOf(ctx: FakeCanvas, name: string): DrawCall[] {
  return ctx.calls.filter((c) => c.name === name);
}
