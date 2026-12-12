import { describe, expect, it } from 'vitest';
import { builtUp } from '../src/sim/detailBuild';

describe('builtUp', () => {
  it('reads open country low and town full', () => {
    expect(builtUp(40, 4.6)).toBeLessThan(0.2); // a few farms and a village
    expect(builtUp(4000, 4.6)).toBe(1); // suburbs
  });
});
