/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // Emit a minimal, self-contained server build (.next/standalone) for Docker.
  output: 'standalone',
};
module.exports = nextConfig;
