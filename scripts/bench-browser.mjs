// CDP attaches to a running Chrome on a real device. Retain its native viewport
// and pixel ratio, and leave existing tabs alone.
import { chromium } from 'playwright-core';

export async function openBenchPage(viewport, deviceScaleFactor = 2) {
  const remote = process.env.CDP;
  const browser = remote
    ? await chromium.connectOverCDP(remote)
    : await chromium.launch({ channel: 'chrome', args: ['--use-angle=metal'] });
  let page;
  try {
    page = remote ? await browser.contexts()[0].newPage() : await browser.newPage({ viewport, deviceScaleFactor });
    const device = await page.evaluate(() => ({
      userAgent: navigator.userAgent, dpr: devicePixelRatio,
    }));
    return {
      page, device, version: browser.version(),
      close: async () => { try { await page.close(); } finally { await browser.close(); } },
    };
  } catch (error) {
    await browser.close();
    throw error;
  }
}
