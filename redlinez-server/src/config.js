// Server configuration, read once from environment variables.

import os from 'node:os';
import path from 'node:path';

const LOOPBACK = new Set(['127.0.0.1', '::1', 'localhost']);
const num = (v, fallback) => (v === undefined || v === '' || Number.isNaN(Number(v)) ? fallback : Number(v));
const bool = (v) => ['1', 'true', 'yes', 'on'].includes(String(v ?? '').toLowerCase());

export function loadConfig(env = process.env, overrides = {}) {
  const adminToken = env.REDLINEZ_ADMIN_TOKEN || '';
  const host = env.REDLINEZ_HOST || '127.0.0.1';
  const cfg = {
    host,
    port: num(env.REDLINEZ_PORT ?? env.PORT, 4480),
    dataDir: env.REDLINEZ_DATA_DIR || path.join(os.homedir(), '.redlinez', 'server'),
    // When set, the dashboard, the read API and /mcp need this token (or a project secret).
    adminToken,
    // Without an admin token the server is "open": anyone who can reach it is an admin.
    // That is only acceptable on a loopback address.
    insecure: bool(env.REDLINEZ_INSECURE),
    // Hosted deployments accept marks only for known project keys. Local servers fall back to a default project.
    requireKey: env.REDLINEZ_REQUIRE_KEY === undefined ? Boolean(adminToken) : bool(env.REDLINEZ_REQUIRE_KEY),
    trustProxy: bool(env.REDLINEZ_TRUST_PROXY),
    // 'store' | 'hash' | 'off' — what to keep of the reporter's IP address.
    ipMode: ['store', 'hash', 'off'].includes(env.REDLINEZ_IP_MODE) ? env.REDLINEZ_IP_MODE : 'store',
    maxBodyBytes: num(env.REDLINEZ_MAX_BODY_BYTES, 25 * 1024 * 1024),
    maxImageBytes: num(env.REDLINEZ_MAX_IMAGE_BYTES, 6 * 1024 * 1024),
    ratePerMinute: num(env.REDLINEZ_RATE_PER_MINUTE, 30),
    // Default monthly mark-request limit per project (0 = unlimited). A project can override it.
    monthlyLimit: num(env.REDLINEZ_MONTHLY_LIMIT, 0),
    publicUrl: (env.REDLINEZ_PUBLIC_URL || '').replace(/\/+$/, ''),
    // 'open' lets anyone create an account on the dashboard (a hosted free tier); 'closed' = accounts only via the CLI or the admin.
    signup: env.REDLINEZ_SIGNUP === 'open' ? 'open' : 'closed',
    ...overrides,
  };
  cfg.isLoopback = LOOPBACK.has(cfg.host);
  cfg.open = !cfg.adminToken;
  cfg.baseUrl = cfg.publicUrl || `http://${cfg.host === '0.0.0.0' || cfg.host === '::' ? 'localhost' : cfg.host}:${cfg.port}`;
  return cfg;
}

export function assertSafe(cfg) {
  if (cfg.open && !cfg.isLoopback && !cfg.insecure) {
    throw new Error(
      `Refusing to listen on ${cfg.host} without REDLINEZ_ADMIN_TOKEN: the dashboard and MCP endpoint would be open to anyone.\n` +
      'Set REDLINEZ_ADMIN_TOKEN to a long random value (recommended), or REDLINEZ_INSECURE=1 if a proxy in front already protects it.',
    );
  }
}
