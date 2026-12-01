const { version } = require('./package.json')

// Next.js inlines its bootstrap scripts (and layout.tsx inlines the theme script), so scripts need
// 'unsafe-inline'; the policy still blocks scripts from other origins, sending data anywhere but the
// vault itself, framing, plugins and <base> tricks. Development also needs eval for fast refresh.
const csp = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${process.env.NODE_ENV === 'production' ? '' : " 'unsafe-eval'"}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self'",
  "connect-src 'self'",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "object-src 'none'",
].join('; ')
/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  serverExternalPackages: ['pg'],
  // Read at runtime: Drizzle migrations (instrumentation.ts) and the client library (/api/client, from packages/vault-kit).
  outputFileTracingIncludes: { '/*': ['./drizzle/**/*', './packages/vault-kit/src/client.ts'] },
  env: { NEXT_PUBLIC_VAULT_VERSION: version },
  async headers() {
    return [{ source: '/:path*', headers: [
      { key: 'X-Content-Type-Options', value: 'nosniff' },
      { key: 'X-Frame-Options', value: 'DENY' },
      { key: 'Referrer-Policy', value: 'no-referrer' },
      { key: 'Strict-Transport-Security', value: 'max-age=31536000' },
      { key: 'Content-Security-Policy', value: csp },
    ] }]
  },
}
module.exports = nextConfig
