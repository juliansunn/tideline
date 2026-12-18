import { describe, expect, it } from 'vitest';
import { providerOf } from '../src/lib/diagnostics/providers';
import { DiagStore, LOST_MS } from '../src/lib/diagnostics/store';
import { report, type BrowserInfo } from '../src/lib/diagnostics/report';
import { diag, type Summary } from '../src/lib/diagnostics';

const O = 'https://tideline.example';

describe('providerOf', () => {
  it.each([
    ['https://gis.ngdc.noaa.gov/arcgis/rest/services/DEM_mosaics/DEM_all/ImageServer/exportImage?bbox=1', 'NOAA'],
    ['https://api.tidesandcurrents.noaa.gov/mdapi/prod/webapi/stations/9413745.json', 'Tides'],
    ['/catalog/tides.json', 'Tides'],
    ['https://www.ndbc.noaa.gov/data/realtime2/46042.txt', 'Buoys'],
    ['/api/ndbc?f=46042.txt', 'Buoys'],
    ['https://s3.amazonaws.com/elevation-tiles-prod/terrarium/12/1/2.png', 'Terrarium'],
    ['https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer/tile/1/2/3', 'Imagery'],
    ['https://imagery.nationalmap.gov/arcgis/rest/services/USGSNAIPImagery/ImageServer/exportImage', 'Imagery'],
    ['/api/canopy?x=1&y=2', 'Imagery'],
    ['https://api.open-meteo.com/v1/forecast?latitude=36', 'Weather'],
    ['https://marine-api.open-meteo.com/v1/marine', 'Weather'],
    ['https://api.weather.gov/points/36,-122', 'Weather'],
    ['https://tiles.openfreemap.org/planet', 'Map data'],
    ['/api/traffic/air?lat=1', 'Traffic'],
    ['https://nominatim.openstreetmap.org/search?q=x', 'Search'],
    ['/_next/static/chunks/app.js', 'App'],
    ['https://example.com/x', 'Other'],
    ['::not a url', 'App'],
  ])('%s → %s', (url, p) => expect(providerOf(url, O)).toBe(p));
});

describe('DiagStore', () => {
  it('tracks pending, outcomes, latency and fallbacks per provider', () => {
    const s = new DiagStore();
    s.ingest({ k: 'start', id: 'a', p: 'NOAA', t: 1000 });
    s.ingest({ k: 'start', id: 'b', p: 'NOAA', t: 2000 });
    s.ingest({ k: 'start', id: 'c', p: 'Terrarium', t: 2500 });
    s.ingest({ k: 'end', id: 'c', t: 2700, o: 'ok', s: 200 });
    s.fallback('NOAA');
    expect(s.waiting(40_000)).toEqual([{ p: 'NOAA', n: 2, oldest: 39_000 }]);
    s.ingest({ k: 'end', id: 'a', t: 41_000, o: 'timeout' });
    s.ingest({ k: 'end', id: 'b', t: 41_000, o: 'http', s: 503 });
    const [noaa] = s.providers(42_000).filter((p) => p.provider === 'NOAA');
    expect(noaa).toMatchObject({ pending: 0, total: 2, ok: 0, failed: 1, timeouts: 1, fallbacks: 1, lastFailure: 'HTTP 503', lastFailureAgoMs: 1000 });
    expect(noaa.p95).toBe(40_000);
    expect(s.providers(42_000).find((p) => p.provider === 'Terrarium')).toMatchObject({ ok: 1, p50: 200 });
  });

  it('ignores aborted requests in latency and forgets requests that never report back', () => {
    const s = new DiagStore();
    s.ingest({ k: 'start', id: 'a', p: 'Imagery', t: 0 });
    s.ingest({ k: 'end', id: 'a', t: 5, o: 'aborted' });
    s.ingest({ k: 'start', id: 'lost', p: 'Imagery', t: 0 });
    const [im] = s.providers(LOST_MS + 1);
    expect(im).toMatchObject({ aborted: 1, pending: 0, p50: null });
  });

  it('summarises recent frames only', () => {
    const s = new DiagStore();
    for (let i = 0; i < 100; i++) s.frame(i === 99 ? 50 : 16, 4, 10_000 + i * 16);
    s.frame(100, 4, 0); // old
    const f = s.frames(11_700, 5000);
    expect(f.interval?.n).toBe(100);
    expect(f.interval?.p50).toBe(16);
    expect(f.interval?.p95).toBe(16);
    expect(Math.round(f.fps!)).toBe(61); // 100 frames in 1634 ms
    expect(s.gpuStat()).toBeNull();
    s.gpu(7);
    expect(s.gpuStat()).toEqual({ n: 1, p50: 7, p95: 7 });
  });
});

describe('report', () => {
  const summary: Summary = {
    build: '0.2.0+abc1234 (production)', now: 40_000, steps: [{ name: 'Sketching the land', t: 400 }], current: 'Sketching the land', firstView: null,
    waiting: [{ p: 'NOAA', n: 2, oldest: 35_000 }], tiles: '0/9 tiles',
    providers: [{ provider: 'NOAA', pending: 2, oldestMs: 35_000, total: 0, ok: 0, failed: 0, timeouts: 0, aborted: 0, fallbacks: 0, p50: null, p95: null }],
    frames: { fps: 60, interval: { n: 10, p50: 16.6, p95: 18 }, cpu: { n: 10, p50: 3, p95: 5 } },
    gpu: { state: 'unavailable', stat: null }, render: null, work: { quad: 3 }, recent: [], nav: {},
  };
  const b: BrowserInfo = { ua: 'TestBrowser/1', screen: '800×600 CSS px @2x', runtime: 'stream' };
  it('reports terrain latency and counts only attempted survey fallbacks', () => {
    diag.terrainStart();
    diag.terrainSketch(421.2);
    diag.survey('skipped');
    diag.survey('applied');
    diag.survey('empty');
    diag.survey('failed');
    const snapshot = diag.summary();
    expect(snapshot.providers.find(p => p.provider === 'NOAA')?.fallbacks).toBe(2);
    expect(report(snapshot, b)).toContain('Terrarium sketch in 421 ms · NOAA tiles 1 applied, 1 skipped, 1 empty, 1 failed');
    diag.terrainStart();
    expect(diag.summary().terrain).toBeUndefined();
  });
  it('names the waiting provider and marks missing GPU timers', () => {
    const text = report(summary, b, new Date(0));
    expect(text).toContain('waiting on NOAA: 2 pending, oldest 35.0 s');
    expect(text).toContain('GPU time: unavailable');
    expect(text).toContain('outstanding work: quad 3');
    expect(text).not.toMatch(/https?:|-?\d+\.\d{3,},\s*-?\d+\.\d{3,}/);
  });
});
