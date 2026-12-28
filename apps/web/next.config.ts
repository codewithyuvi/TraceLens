import path from 'node:path';
import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  transpilePackages: ['@llm-obs/db'],
  // For the Docker image: the build copies only the files the server uses into .next/standalone.
  // Tracing starts at the repository root, so the shared packages and Prisma's engine come along.
  output: 'standalone',
  outputFileTracingRoot: path.join(__dirname, '../..'),
};

export default nextConfig;

