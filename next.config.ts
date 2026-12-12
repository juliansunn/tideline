import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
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
