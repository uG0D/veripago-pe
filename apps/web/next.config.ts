import type { NextConfig } from 'next';

const apiInternalUrl = process.env.API_INTERNAL_URL?.trim();

const nextConfig: NextConfig = {
  transpilePackages: ['@conciliador/api', '@conciliador/core', '@conciliador/db'],
  serverExternalPackages: [
    'sharp',
    'pg',
    'pg-native',
    'exceljs',
    'fastify',
    '@fastify/cookie',
    '@fastify/cors',
    '@fastify/multipart',
    '@fastify/rate-limit',
    'pino',
  ],
  webpack: (config) => {
    config.resolve = config.resolve ?? {};
    config.resolve.extensionAlias = {
      ...(config.resolve.extensionAlias ?? {}),
      '.js': ['.ts', '.tsx', '.js'],
      '.mjs': ['.mts', '.mjs'],
      '.cjs': ['.cts', '.cjs'],
    };
    return config;
  },
  async rewrites() {
    // Si API_INTERNAL_URL está configurada (p. ej. API separada en Render o local :4000),
    // proxea /api/v1/* hacia ese servidor. En Vercel Full-Stack (sin API_INTERNAL_URL),
    // Next.js sirve /api/v1/* directamente vía Route Handlers nativos sobre Fluid Compute.
    if (!apiInternalUrl) return [];
    return [
      {
        source: '/api/v1/:path*',
        destination: `${apiInternalUrl.replace(/\/+$/, '')}/api/v1/:path*`,
      },
    ];
  },
};

export default nextConfig;
