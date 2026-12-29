import type { Metadata } from 'next';
import Link from 'next/link';
import { EOX_ATTRIBUTION } from '@/data/imagery';

export const metadata: Metadata = { title: 'Credits · Tideline', description: 'Where Tideline’s map, weather and sea data come from.' };

const ODBL = { name: 'ODbL', href: 'https://opendatacommons.org/licenses/odbl/1-0/' };
const CC_BY = { name: 'CC BY 4.0', href: 'https://creativecommons.org/licenses/by/4.0/' };

/** Keep in step with DATA_LICENSES.md. */
const SOURCES: { what: string; who: string; href: string; licence?: { name: string; href: string } }[] = [
  { what: 'Roads, buildings, water, place names, docks, bridges and traffic signs', who: '© OpenStreetMap contributors', href: 'https://www.openstreetmap.org/copyright', licence: ODBL },
  { what: 'Map tiles', who: 'OpenFreeMap', href: 'https://openfreemap.org/' },
  { what: 'Map tile design', who: '© OpenMapTiles', href: 'https://www.openmaptiles.org/' },
  { what: 'More buildings and street furniture', who: '© OpenStreetMap contributors, Overture Maps Foundation', href: 'https://docs.overturemaps.org/attribution/', licence: ODBL },
  { what: 'Weather and wave forecasts', who: 'Weather data by Open-Meteo.com', href: 'https://open-meteo.com/', licence: CC_BY },
  { what: 'Aerial imagery, US', who: 'USDA NAIP and USGS The National Map', href: 'https://www.usgs.gov/programs/national-geospatial-program/national-map' },
  { what: 'Satellite imagery, distant land and outside the US', who: EOX_ATTRIBUTION, href: 'https://cloudless.eox.at/', licence: { name: 'CC BY-NC-SA 4.0', href: 'https://creativecommons.org/licenses/by-nc-sa/4.0/' } },
  { what: 'Coastal elevation and seafloor', who: 'NOAA NCEI', href: 'https://www.ncei.noaa.gov/' },
  { what: 'Elevation inland and far away', who: 'Terrain Tiles on AWS (Mapzen and its sources)', href: 'https://github.com/tilezen/joerd/blob/master/docs/attribution.md' },
  { what: 'Tides', who: 'NOAA CO-OPS', href: 'https://tidesandcurrents.noaa.gov/' },
  { what: 'Wave buoys', who: 'NOAA NDBC and Scripps CDIP', href: 'https://www.ndbc.noaa.gov/' },
  { what: 'Weather alerts', who: 'US National Weather Service', href: 'https://www.weather.gov/' },
  { what: 'Rain radar', who: 'Iowa Environmental Mesonet, from NWS data', href: 'https://mesonet.agron.iastate.edu/' },
  { what: 'Live clouds', who: 'NASA GIBS, from NOAA GOES', href: 'https://www.earthdata.nasa.gov/engage/open-data-services-software/earthdata-developer-portal/gibs-api' },
  { what: 'Tree cover', who: 'USFS and MRLC, NLCD tree canopy', href: 'https://www.mrlc.gov/' },
  { what: 'Live aircraft', who: 'adsb.lol', href: 'https://www.adsb.lol/', licence: ODBL },
  { what: 'Aircraft details', who: 'adsbdb', href: 'https://www.adsbdb.com/' },
  { what: 'Place search', who: 'Photon by komoot, and Nominatim (© OpenStreetMap contributors)', href: 'https://photon.komoot.io/', licence: ODBL },
  { what: 'Ferry timetables', who: 'SF Bay Ferry, Golden Gate Ferry, Washington State Ferries, King County Water Taxi, Kitsap Transit, San Diego MTS and Catalina Express', href: 'https://github.com/juliansunn/tideline/blob/main/DATA_LICENSES.md' },
  { what: 'Bridge facts', who: 'Wikidata', href: 'https://www.wikidata.org/', licence: { name: 'CC0', href: 'https://creativecommons.org/publicdomain/zero/1.0/' } },
  { what: 'Coastline', who: 'Natural Earth', href: 'https://www.naturalearthdata.com/' },
  { what: 'Moon', who: 'NASA/GSFC/Arizona State University', href: 'https://lunar.gsfc.nasa.gov/' },
];

export default function Credits() {
  return (
    <main className="credits-page">
      <article>
        <h1>Credits</h1>
        <p>Tideline draws its world from data these people and agencies share. It isn’t endorsed by any of them, and it isn’t for navigation or safety decisions.</p>
        <dl>
          {SOURCES.map((s) => (
            <div key={s.what}>
              <dt>{s.what}</dt>
              <dd><a href={s.href}>{s.who}</a>{s.licence && <> (<a href={s.licence.href}>{s.licence.name}</a>)</>}</dd>
            </div>
          ))}
        </dl>
        <p>Tideline’s own code is open source under the MIT licence: <a href="https://github.com/juliansunn/tideline">source on GitHub</a>.</p>
        <p><Link href="/">Back to the world</Link></p>
      </article>
    </main>
  );
}
