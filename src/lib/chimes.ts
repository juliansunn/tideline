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
