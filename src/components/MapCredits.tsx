/** The credit line the map data's licences require on screen: always there,
 *  with the controls hidden and in games too. Not links in a game (`plain`),
 *  where a stray tap would leave it. Everything else is on /credits. */
export function MapCredits({ plain = false }: { plain?: boolean }) {
  const link = (href: string, text: string) => (plain ? text : <a href={href} target="_blank" rel="noopener">{text}</a>);
  return (
    <div className="map-credits">
      {link('https://www.openstreetmap.org/copyright', '© OpenStreetMap')}
      {' · '}{link('https://www.openmaptiles.org/', '© OpenMapTiles')}
      {' · '}{link('https://open-meteo.com/', 'Weather: Open-Meteo')}
      {!plain && <>{' · '}{link('/credits', 'All credits')}</>}
    </div>
  );
}
