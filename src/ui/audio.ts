/**
 * Synthesized interface and race audio. No asset files, no network.
 * The context starts only after a user gesture; the mute flag is remembered.
 */
type ToneOpts = {
  freq: number;
  to?: number;
  dur?: number;
  type?: OscillatorType;
  gain?: number;
  when?: number;
};

const PREF_KEY = 'fiaf1.audio.v1';

class GameAudio {
  enabled = true;
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private engineNodes: { osc: OscillatorNode[]; gain: GainNode } | null = null;

  constructor() {
    try {
      this.enabled = localStorage.getItem(PREF_KEY) !== 'off';
    } catch {
      this.enabled = true;
    }
  }

  /** Call from a click/keydown handler before playing sounds. */
  unlock(): void {
    if (!this.enabled) return;
    try {
      if (!this.ctx) {
        const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (!AC) return;
        this.ctx = new AC();
        this.master = this.ctx.createGain();
        this.master.gain.value = 0.55;
        this.master.connect(this.ctx.destination);
      }
      if (this.ctx.state === 'suspended') void this.ctx.resume();
    } catch {
      /* audio is optional */
    }
  }

  toggle(): boolean {
    this.enabled = !this.enabled;
    try {
      localStorage.setItem(PREF_KEY, this.enabled ? 'on' : 'off');
    } catch {
      /* ignore */
    }
    if (this.enabled) {
      this.unlock();
      this.click();
    } else {
      this.stopEngine();
    }
    return this.enabled;
  }

  private tone(opts: ToneOpts): void {
    if (!this.enabled || !this.ctx || !this.master) return;
    try {
      const t0 = this.ctx.currentTime + (opts.when ?? 0);
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      const dur = opts.dur ?? 0.09;
      osc.type = opts.type ?? 'sine';
      osc.frequency.setValueAtTime(opts.freq, t0);
      if (opts.to) osc.frequency.exponentialRampToValueAtTime(Math.max(20, opts.to), t0 + dur);
      const peak = opts.gain ?? 0.08;
      gain.gain.setValueAtTime(0.0001, t0);
      gain.gain.exponentialRampToValueAtTime(peak, t0 + 0.008);
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
      osc.connect(gain).connect(this.master);
      osc.start(t0);
      osc.stop(t0 + dur + 0.02);
    } catch {
      /* ignore */
    }
  }

  click(): void {
    this.tone({ freq: 540, to: 480, dur: 0.035, type: 'triangle', gain: 0.045 });
  }

  confirm(): void {
    this.tone({ freq: 520, dur: 0.07, type: 'sine', gain: 0.06 });
    this.tone({ freq: 780, dur: 0.1, type: 'sine', gain: 0.06, when: 0.07 });
  }

  warning(): void {
    this.tone({ freq: 320, to: 260, dur: 0.12, type: 'square', gain: 0.035 });
    this.tone({ freq: 320, to: 260, dur: 0.12, type: 'square', gain: 0.035, when: 0.16 });
  }

  penalty(): void {
    this.tone({ freq: 300, to: 150, dur: 0.22, type: 'sawtooth', gain: 0.04 });
  }

  stage(): void {
    this.tone({ freq: 440, dur: 0.08, type: 'sine', gain: 0.06 });
    this.tone({ freq: 660, dur: 0.12, type: 'sine', gain: 0.06, when: 0.09 });
  }

  pole(): void {
    [523, 659, 784, 1047].forEach((f, i) => this.tone({ freq: f, dur: 0.16, type: 'triangle', gain: 0.055, when: i * 0.09 }));
  }

  chequered(): void {
    [392, 523, 659, 784].forEach((f, i) => this.tone({ freq: f, dur: 0.22, type: 'sine', gain: 0.06, when: i * 0.11 }));
  }

  flag(flag: string): void {
    if (flag === 'red') {
      this.warning();
      this.warning();
      return;
    }
    if (flag === 'sc' || flag === 'vsc') {
      this.tone({ freq: 700, to: 520, dur: 0.25, type: 'triangle', gain: 0.05 });
      this.tone({ freq: 700, to: 520, dur: 0.25, type: 'triangle', gain: 0.05, when: 0.3 });
      return;
    }
    if (flag === 'yellow' || flag === 'double-yellow') {
      this.warning();
      return;
    }
    this.confirm();
  }

  startLights(): void {
    [0, 0.35, 0.7].forEach((when) => this.tone({ freq: 480, dur: 0.09, type: 'square', gain: 0.03, when }));
    this.tone({ freq: 880, dur: 0.2, type: 'sine', gain: 0.05, when: 1.05 });
  }

  startEngine(): void {
    if (!this.enabled) this.unlock();
    if (!this.enabled || !this.ctx || !this.master || this.engineNodes) return;
    try {
      const gain = this.ctx.createGain();
      gain.gain.value = 0.0001;
      gain.gain.exponentialRampToValueAtTime(0.022, this.ctx.currentTime + 0.6);
      const filter = this.ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.value = 240;
      const oscs: OscillatorNode[] = [];
      for (const [freq, type] of [
        [55, 'sawtooth'],
        [82.5, 'triangle'],
        [110, 'sine'],
      ] as [number, OscillatorType][]) {
        const osc = this.ctx.createOscillator();
        osc.type = type;
        osc.frequency.value = freq;
        osc.connect(filter);
        osc.start();
        oscs.push(osc);
      }
      filter.connect(gain).connect(this.master);
      this.engineNodes = { osc: oscs, gain };
    } catch {
      /* ignore */
    }
  }

  stopEngine(): void {
    if (!this.engineNodes || !this.ctx) return;
    try {
      const { osc, gain } = this.engineNodes;
      gain.gain.cancelScheduledValues(this.ctx.currentTime);
      gain.gain.setTargetAtTime(0.0001, this.ctx.currentTime, 0.12);
      for (const o of osc) o.stop(this.ctx.currentTime + 0.4);
    } catch {
      /* ignore */
    }
    this.engineNodes = null;
  }
}

export const audio = new GameAudio();
