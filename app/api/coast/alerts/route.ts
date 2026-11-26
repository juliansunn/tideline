import { coastAlerts } from '@/data/coastAlerts';

export async function GET() {
  try {
    const alerts = await coastAlerts();
    return Response.json({ generated: Math.round(Date.now() / 1000), alerts }, { headers: { 'Cache-Control': 'public, s-maxage=900, stale-while-revalidate=1800' } });
  } catch {
    return Response.json({ generated: Math.round(Date.now() / 1000), alerts: [], error: 'nws_unavailable' }, { headers: { 'Cache-Control': 'public, s-maxage=120' } });
  }
}
