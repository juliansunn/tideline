// Broad regional defaults only for missing tags/photos. Precompute linear RGB once.
type RGB = [number, number, number];
function palette(colors: string) {
  return colors.split(' ').map(hex => [0, 2, 4].map(i => {
    const v = parseInt(hex.slice(i, i + 2), 16) / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  }) as RGB);
}
const neutral = palette('dad4c9 bfb5a8 c3c7ca e7dfc9 b8beb4 cba993');
const brick = palette('9f5846 874e40 a96b53 76493e b18361');
const mineral = palette('bab9af c5c3ba 939798 d4ccbb');
const metal = palette('abb7bc a2a7aa 84929a c8cdcc');
const plaster = palette('f0e9db e4c289 d6987e eed4ae f1e5c5');
const north = palette('924937 814336 b57256 d7c6af 674337');
const coastal = palette('eec66f 92babe d87c66 eadac7 a4c9ad');
const tile = palette('b96848 c37853 b35a3f 995640 98634e');
const slate = palette('656264 71655c 595859 797572 615d57');
const pick = (colors: RGB[], seed: number) => {
  const n = Math.sin(seed * 12.9898) * 43758.5453;
  return colors[Math.floor((n - Math.floor(n)) * colors.length)];
};

export function buildingPalette(lon: number, lat: number, seed: number, type: number, material: number) {
  const europe = lon > -11 && lon < 35;
  const mediterranean = europe && lat > 30 && lat < 46;
  const northern = europe && lat >= 49 && lat < 65;
  const pacific = lon > -81 && lon < -68 && lat > -45 && lat < -20;
  const tropical = Math.abs(lat) < 23.5;
  const regional = pacific || tropical ? coastal : mediterranean ? plaster : northern ? north : neutral;
  const walls = material === 1 ? brick : material === 2 || material === 6 ? mineral
    : material === 3 || material === 4 ? metal : regional;
  const roofs = type === 4 || pacific || tropical ? metal : type === 2 ? mineral
    : mediterranean ? tile : slate;
  return { wall: pick(walls, seed), roof: pick(roofs, seed + 71.23) };
}
