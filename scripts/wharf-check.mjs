// Local camera regression check. Use --production against next start on :3005.
import { chromium } from 'playwright-core';
const base = process.argv.includes('--production') ? 'http://127.0.0.1:3005' : 'http://127.0.0.1:3000';
const browser = await chromium.launch({channel:'chrome',args:['--use-angle=metal']});
try {
  const p = await browser.newPage({viewport:{width:960,height:600}});
  p.on('pageerror', e=>console.warn(e.message));
  p.on('console', m=>{if (/Shader Error|GL_INVALID|WebGL: INVALID|worker failed/.test(m.text())) console.warn(m.text().slice(0,500))});
  await p.goto(base+'/explore/36.9593,-122.0190?debug',{timeout:120000});
  await p.waitForFunction(()=>window.__tideline?.scene?.farField,null,{timeout:90000});
  await p.addStyleTag({content:'.world-labels,.place-chip,.chart-wrap,.hud,header,nav,.overlay {visibility:hidden!important}'});
  const pose=async (yaw,distance,pitch,lat=36.9593,lon=-122.0190)=>{
    await p.evaluate(({yaw,distance,pitch,lat,lon})=>{
      const s=window.__tideline.scene;
      const [x,z]=s.farField.toLocal(lon,lat);
      Object.assign(s.camera,{yaw,distance,pitch,target:[x,0,z]});
    },{yaw,distance,pitch,lat,lon});
    await p.waitForTimeout(1400);
  };
  await pose(0,1050,0.95);
  // Wait for the actual building mesh in the z14 tile containing the wharf.
  await p.waitForFunction(() => {
    const s = window.__tideline.scene;
    const [x, z] = s.farField.toLocal(2638 / 16384 * 360 - 180,
      Math.atan(Math.sinh(Math.PI * (1 - 2 * 6379 / 16384))) * 180 / Math.PI);
    return s.tileProg[4] > .99 && s.layers.children.some(g => g.visible &&
      Math.hypot(g.position.x - x, g.position.z - z) < 1 &&
      g.children.some(m => m.geometry?.attributes?.facade));
  }, null, {timeout: 120000});
  const result = await p.evaluate(() => {
    const w = window.__world;
    const [west, south, east, north] = w.bbox();
    let samples = 0, peak = -Infinity;
    for (let i = 0; i <= 40; i++) for (let j = 0; j <= 60; j++) {
      const lat = 36.961 - i * .0001, lon = -122.022 + j * .0001;
      const k = Math.floor((north - lat) / (north - south) * w.H) * w.W +
        Math.floor((lon - west) / (east - west) * w.W);
      if (w.land[k] !== 2) continue;
      samples++;
      peak = Math.max(peak, w.elev[k] - w.opts.navd88);
    }
    return { sources: Array.from(w.sources), samples, peak };
  });
  console.log(result);
  if (!result.samples || result.peak > 0) throw new Error('Missing or exposed ocean floor near Santa Cruz Wharf');
  await p.waitForTimeout(4000);
  const snap=async name=>{
    await p.screenshot({path:'/tmp/wharf-'+name+'.jpg',type:'jpeg',quality:92,timeout:60000});
    console.log(name,await p.evaluate(()=>{const s=window.__tideline.scene;return {exag:s.exag,level:s.level,tiles:s.tileProg.map(v=>Math.round(v*10)),eye:s.eye(),refl:s.reflLast};}));
  };
  await snap('overhead');
  await pose(1.25,460,.27);
  await snap('side');
  await pose(.56,520,.17,36.9578,-122.0178);
  await snap('end');
  await pose(-1.3,370,.25);
  await snap('west');
} finally { await browser.close(); }
