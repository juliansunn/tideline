import { describe, expect, it } from 'vitest';
import { Cancelled, LoadQueue } from '../src/sim/loadQueue';

const tick = () => new Promise((r) => setTimeout(r, 0));

describe('LoadQueue', () => {
  it('starts the highest priority first, within the limits', async () => {
    const q = new LoadQueue(2, 2);
    const order: string[] = [];
    const gates: Array<() => void> = [];
    const job = (k: string, p: number) => q.add(k, 'h', () => p, () => { order.push(k); return new Promise<void>((r) => gates.push(r)); });
    const all = [job('low', 1), job('high', 9), job('mid', 5)];
    await tick();
    expect(order).toEqual(['high', 'mid']);
    gates[0]();
    await tick(); await tick();
    expect(order).toEqual(['high', 'mid', 'low']);
    gates.forEach((g) => g());
    await Promise.all(all);
  });

  it('drops requests nobody wants any more', async () => {
    const q = new LoadQueue(1, 1);
    let release!: () => void;
    const first = q.add('a', 'h', () => 1, () => new Promise<void>((r) => (release = r)));
    let wanted = true;
    const second = q.add('b', 'h', () => (wanted ? 1 : null), async () => 'ran');
    await tick();
    wanted = false;
    release();
    await first;
    await expect(second).rejects.toBeInstanceOf(Cancelled);
    expect(q.dropped).toBe(1);
  });

  it('limits per host but lets other hosts through', async () => {
    const q = new LoadQueue(4, 1);
    const started: string[] = [];
    const hang = () => new Promise<void>(() => {});
    q.add('a1', 'a', () => 2, () => { started.push('a1'); return hang(); });
    q.add('a2', 'a', () => 2, () => { started.push('a2'); return hang(); });
    q.add('b1', 'b', () => 1, () => { started.push('b1'); return hang(); });
    await tick();
    expect(started.sort()).toEqual(['a1', 'b1']);
  });
});

it('coalesces active work, frees the slot after a synchronous failure', async () => {
  const q = new LoadQueue(1,1);
  const gate = Promise.withResolvers<number>();
  const a = q.add('same','host',()=>3,()=>gate.promise);
  await tick();
  expect(q.add('same','host',()=>3,async()=>9)).toBe(a);
  gate.resolve(4);
  await expect(a).resolves.toBe(4);
  await expect(q.add('fail','host',()=>3,()=>{throw Error('failed')})).rejects.toThrow('failed');
  expect(q.inFlight).toBe(0);
});

it('cancels an obsolete active request and permits an immediate reversal', async () => {
  const q = new LoadQueue(1,1);
  let wanted=true;
  const a=q.add('focus','host',()=>wanted?3:null,signal=>new Promise((_,reject)=>{
    signal.addEventListener('abort',()=>reject(signal.reason));
  }),true);
  await tick();
  wanted=false;
  q.pump();
  const b=q.add('focus','host',()=>5,async()=>42,true);
  await expect(a).rejects.toBeInstanceOf(Cancelled);
  await expect(b).resolves.toBe(42);
  expect(q.dropped).toBe(1);
});
