import { describe, expect, it } from 'vitest';
import { guessRung, type DeviceSignals } from '../src/sim/device';

const mac: DeviceSignals = { dpr: 2, w: 1512, h: 945, mobile: false, gpu: 'angle (apple, angle metal renderer: apple m2, unspecified version)', memory: 8, cores: 8 };

describe('guessRung', () => {
  it('starts a Retina MacBook at the top', () => expect(guessRung(mac, 10)).toBe(0));
  it('starts lower on a 4K external display', () => expect(guessRung({ ...mac, w: 3840, h: 2160, dpr: 1.5 }, 10)).toBe(2));
  it('starts integrated Intel graphics lower', () => {
    expect(guessRung({ ...mac, dpr: 1, w: 1920, h: 1080, gpu: 'angle (intel, intel(r) uhd graphics 620 direct3d11)', cores: 4 }, 10)).toBe(5);
    expect(guessRung({ ...mac, dpr: 1, w: 1920, h: 1080, gpu: 'angle (intel, intel(r) iris(r) xe graphics direct3d11)' }, 10)).toBe(2);
  });
  it('places phones by GPU', () => {
    const phone = { dpr: 2, w: 412, h: 915, mobile: true, memory: 8, cores: 8 };
    expect(guessRung({ ...phone, gpu: 'adreno (tm) 740' }, 10)).toBe(3);
    expect(guessRung({ ...phone, gpu: 'adreno (tm) 618' }, 10)).toBe(6);
    expect(guessRung({ ...phone, gpu: 'mali-g78 mc20', memory: 4 }, 10)).toBe(5);
    expect(guessRung({ ...phone, gpu: 'apple gpu' }, 10)).toBe(3);
  });
  it('sends software rendering to the bottom', () => expect(guessRung({ ...mac, gpu: 'angle (google, vulkan 1.3.0 (swiftshader device (subzero)))' }, 10)).toBe(9));
  it('guesses a capable desktop when the renderer is hidden', () => expect(guessRung({ ...mac, gpu: '' }, 10)).toBe(1));
});
