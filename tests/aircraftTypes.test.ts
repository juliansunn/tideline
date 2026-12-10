import { describe, expect, it } from 'vitest';
import { aircraftKind, airlineOf } from '../src/data/aircraftTypes';

describe('aircraftKind', () => {
  it('maps known types to a family, length and name', () => {
    expect(aircraftKind('B738', 'A3')).toMatchObject({ family: 'narrow', len: 39.5, name: 'Boeing 737-800', known: true });
    expect(aircraftKind('E75L', 'A3').family).toBe('regional');
    expect(aircraftKind('CRJ9', 'A3').family).toBe('rearjet');
    expect(aircraftKind('R44', 'A7').family).toBe('heli');
  });
  it('guesses unknown types from their prefix, then the category', () => {
    expect(aircraftKind('B77X', '').family).toBe('wide');
    expect(aircraftKind('ZZZZ', 'A7').family).toBe('heli');
    expect(aircraftKind('', 'A5').family).toBe('wide');
  });
});

describe('airlineOf', () => {
  it('reads the ICAO prefix of airline callsigns only', () => {
    expect(airlineOf('UAL1234')?.name).toBe('United Airlines');
    expect(airlineOf('N12345')).toBeNull();
    expect(airlineOf('XYZ12')?.name).toBe('');
  });
});
