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
};

export default nextConfig;
