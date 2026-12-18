import type { NextConfig } from 'next';
import { execSync } from 'node:child_process';

/** Version and short commit for the Performance panel's report. */
function buildId() {
  let commit = process.env.VERCEL_GIT_COMMIT_SHA ?? '';
  if (!commit) try { commit = execSync('git rev-parse HEAD', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim(); } catch {}
  return `${process.env.npm_package_version ?? '0'}${commit ? '+' + commit.slice(0, 7) : ''}`;
}

const nextConfig: NextConfig = {
  env: { TL_BUILD: buildId() },
  // Baked region files are immutable per deploy; let the CDN keep them.
  async headers() {
    return [
      {
        // The area cache worker (public/sw.js): always fetch the current one.
        source: '/sw.js',
        headers: [{ key: 'Cache-Control', value: 'no-cache, no-store, must-revalidate' }],
      },
      {
        source: '/regions/:path*',
        headers: [{ key: 'Cache-Control', value: 'public, max-age=3600, s-maxage=604800' }],
      },
    ];
  },
};

export default nextConfig;
