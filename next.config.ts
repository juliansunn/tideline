import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  // Baked region files are immutable per deploy; let the CDN keep them.
  async headers() {
    return [
      {
        source: '/regions/:path*',
        headers: [{ key: 'Cache-Control', value: 'public, max-age=3600, s-maxage=604800' }],
      },
    ];
  },
};

export default nextConfig;
