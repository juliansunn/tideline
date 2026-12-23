// The sounds of Star Trail and the unicorn's toot, made in the browser: no files to load. A star rings
// a note higher than the last, and a voice counts it (no reading needed).
// Make one in a tap or click: browsers keep a page silent until then.

const COUNT = ['One!', 'Two!', 'Three!', 'Four!', 'Five!', 'Six!', 'Seven!', 'Eight!', 'Nine!', 'Ten!'];
/** A major pentatonic scale (semitones): any two notes sound well together. */
const SCALE = [0, 2, 4, 7, 9, 12, 14, 16, 19, 21];

export class Chimes {
  private ctx: AudioContext | null = null;
  private out: GainNode | null = null;
  private quiet = false;

  constructor() {
    try {
      this.ctx = new AudioContext();
      this.out = this.ctx.createGain();
      this.out.gain.value = 0.35;
      this.out.connect(this.ctx.destination);
      void this.ctx.resume().catch(() => undefined);
    } catch {} // no sound here: the game goes on
  }

  set muted(m: boolean) {
    this.quiet = m;
    if (m) globalThis.speechSynthesis?.cancel();
  }

  private bell(semitone: number, at: number, long: number, loud = 1) {
    const { ctx, out } = this;
    if (!ctx || !out || this.quiet) return;
    const t = ctx.currentTime + at, f = 523.25 * 2 ** (semitone / 12);
    for (const [times, share] of [[1, 0.6], [2, 0.25], [3.01, 0.1]]) {
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.frequency.value = f * times;
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(share * loud, t + 0.01);
      g.gain.exponentialRampToValueAtTime(0.0005, t + long / Math.sqrt(times));
      o.connect(g).connect(out);
      o.start(t);
      o.stop(t + long);
    }
  }

  /** The n-th star of a round (1..10); the last one is a fanfare. */
  star(n: number) {
    this.bell(SCALE[n - 1], 0, 1.2);
    this.bell(SCALE[n - 1] + 12, 0.07, 0.9, 0.4);
    if (n === SCALE.length) [0, 4, 7, 12, 7, 12, 16, 24].forEach((s, i) => this.bell(s, 0.35 + i * 0.13, i === 7 ? 2 : 0.7));
    this.say(COUNT[n - 1] + (n === SCALE.length ? ' Hooray! You did it!' : ''));
  }

  /** A slide from one pitch to another (Hz). */
  private slide(type: OscillatorType, from: number, to: number, long: number, loud: number, at = 0) {
    const { ctx, out } = this;
    if (!ctx || !out || this.quiet) return;
    const t = ctx.currentTime + at, o = ctx.createOscillator(), g = ctx.createGain();
    o.type = type;
    o.frequency.setValueAtTime(from, t);
    o.frequency.exponentialRampToValueAtTime(to, t + long);
    g.gain.setValueAtTime(loud, t);
    g.gain.exponentialRampToValueAtTime(0.0005, t + long);
    o.connect(g).connect(out);
    o.start(t);
    o.stop(t + long);
  }

  /** A burst of noise: a splash (high) or a bang (low). */
  private noise(long: number, loud: number, below: number) {
    const { ctx, out } = this;
    if (!ctx || !out || this.quiet) return;
    const t = ctx.currentTime, b = ctx.createBuffer(1, Math.ceil(ctx.sampleRate * long), ctx.sampleRate), d = b.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / d.length) ** 2;
    const s = ctx.createBufferSource(), f = ctx.createBiquadFilter(), g = ctx.createGain();
    s.buffer = b;
    f.type = 'lowpass';
    f.frequency.value = below;
    g.gain.value = loud;
    s.connect(f).connect(g).connect(out);
    s.start(t);
  }

  // The games (sim/games).
  /** A ring, higher with the combo; bull: dead centre. */
  ring(combo: number, bull: boolean) {
    const n = SCALE[Math.min(combo, SCALE.length) - 1];
    this.bell(n, 0, 0.7);
    if (bull) { this.bell(n + 7, 0.06, 0.8, 0.7); this.bell(n + 12, 0.12, 1, 0.7); }
  }
  miss() { this.slide('triangle', 220, 110, 0.35, 0.5); }
  skim() { this.slide('sine', 500, 1400, 0.22, 0.35); }
  shot() { this.slide('square', 900, 260, 0.1, 0.07); }
  hit() { this.slide('triangle', 320, 700, 0.09, 0.4); }
  pop() { this.noise(0.6, 1, 900); this.slide('sine', 180, 900, 0.3, 0.7); }
  crash() { this.noise(0.9, 1.4, 500); }
  hurt() { this.noise(0.4, 0.9, 1800); this.slide('sawtooth', 240, 70, 0.4, 0.3); }
  tick() { this.slide('square', 1000, 990, 0.05, 0.12); }
  roar() { this.slide('sawtooth', 130, 42, 1.6, 0.8); this.slide('sawtooth', 97, 38, 1.8, 0.7); this.noise(1.6, 0.7, 380); }
  giggle() { for (let i = 0; i < 9; i++) this.slide('sine', 420 + (i % 3) * 90, 620 + (i % 3) * 90, 0.11, 0.5, i * 0.13); }
  /** A tune for the end: the better the medal (0..4), the longer. */
  fanfare(medal: number) { [0, 4, 7, 12, 7, 12, 16, 19, 24].slice(0, 3 + medal * 2).forEach((s, i, all) => this.bell(s, i * 0.13, i === all.length - 1 ? 2 : 0.6)); }

  /** The unicorn's toot: a buzzy slide, never quite the same twice. */
  toot() {
    const { ctx, out } = this;
    if (!ctx || !out || this.quiet) return;
    const t = ctx.currentTime, long = 0.45 + Math.random() * 0.35, f = 95 + Math.random() * 60;
    const o = ctx.createOscillator(), flutter = ctx.createOscillator(), depth = ctx.createGain(), soft = ctx.createBiquadFilter(), g = ctx.createGain();
    o.type = 'sawtooth';
    o.frequency.setValueAtTime(f, t);
    o.frequency.linearRampToValueAtTime(f * 1.35, t + long * 0.3);
    o.frequency.exponentialRampToValueAtTime(f * 0.6, t + long);
    flutter.type = 'square';
    flutter.frequency.setValueAtTime(34, t);
    flutter.frequency.linearRampToValueAtTime(16, t + long);
    depth.gain.value = 22;
    flutter.connect(depth).connect(o.frequency);
    soft.type = 'lowpass';
    soft.frequency.value = 900;
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(0.9, t + 0.02);
    g.gain.setValueAtTime(0.9, t + long * 0.7);
    g.gain.linearRampToValueAtTime(0, t + long);
    o.connect(soft).connect(g).connect(out);
    for (const n of [o, flutter]) { n.start(t); n.stop(t + long); }
    [12, 16, 19, 24].forEach((s, i) => this.bell(s, long * 0.6 + i * 0.06, 0.5, 0.35)); // it is a rainbow
  }

  say(text: string) {
    const voice = globalThis.speechSynthesis;
    if (!voice || this.quiet) return;
    voice.cancel(); // never behind the stars
    const u = new SpeechSynthesisUtterance(text);
    u.lang = 'en-US';
    u.pitch = 1.3;
    u.rate = 0.95;
    voice.speak(u);
  }

  dispose() {
    globalThis.speechSynthesis?.cancel();
    void this.ctx?.close().catch(() => undefined);
    this.ctx = null;
  }
}
