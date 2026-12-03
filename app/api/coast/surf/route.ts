import { coastSurf } from '@/data/coastSurf';

// One packed forecast for the whole coast. Wave models update every 6 h; keep
// it 3 h at the CDN and serve stale while a fresh copy builds.
export async function GET() {
  const buf = await coastSurf();
  const failed = JSON.parse(new TextDecoder().decode(buf.subarray(4, 4 + new DataView(buf.buffer).getUint32(0, true)))).failedNodes as number;
  return new Response(buf as unknown as BodyInit, {
    headers: {
      'Content-Type': 'application/octet-stream',
      'Cache-Control': failed > 20 ? 'public, s-maxage=300' : 'public, s-maxage=10800, stale-while-revalidate=21600',
    },
  });
}
