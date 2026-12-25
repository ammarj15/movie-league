import type { NextConfig } from 'next'

const nextConfig: NextConfig = {
  // Workspace packages ship TypeScript source rather than a build step.
  transpilePackages: ['@movie-league/core', '@movie-league/db'],
}

export default nextConfig
