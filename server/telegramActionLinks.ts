import crypto from 'node:crypto';

export type TelegramAdminAction =
  | 'approve_order'
  | 'reject_order'
  | 'approve_payment'
  | 'reject_payment';

interface StoredActionToken {
  orderId: string;
  action: TelegramAdminAction;
  createdAt: number;
  expiresAt: number;
  used: boolean;
  usedAt?: number;
}

const DEFAULT_TTL_MS = 15 * 60 * 1000; // 15 minutes
const MAX_STORED_TOKENS = 500;
const tokenStore = new Map<string, StoredActionToken>(); // sha256(token) -> record

function hashToken(rawToken: string): string {
  return crypto.createHash('sha256').update(String(rawToken || '')).digest('hex');
}

function pruneExpired(now = Date.now()): void {
  for (const [k, v] of tokenStore.entries()) {
    if (v.expiresAt <= now || (v.used && now - (v.usedAt || v.createdAt) > 60 * 60 * 1000)) {
      tokenStore.delete(k);
    }
  }
  while (tokenStore.size >= MAX_STORED_TOKENS) {
    const oldestKey = tokenStore.keys().next().value;
    if (!oldestKey) break;
    tokenStore.delete(oldestKey);
  }
}

export function createTelegramActionToken(params: {
  orderId: string;
  action: TelegramAdminAction;
  ttlMs?: number;
}): { token: string; expiresAt: string; orderId: string; action: TelegramAdminAction } {
  const orderId = String(params.orderId || '').trim();
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(orderId)) {
    throw new Error('invalid_order_id');
  }
  pruneExpired();
  const token = crypto.randomBytes(32).toString('base64url');
  const now = Date.now();
  const expiresMs = now + Math.max(60_000, Math.min(60 * 60 * 1000, params.ttlMs || DEFAULT_TTL_MS));
  tokenStore.set(hashToken(token), {
    orderId,
    action: params.action,
    createdAt: now,
    expiresAt: expiresMs,
    used: false,
  });
  return {
    token,
    expiresAt: new Date(expiresMs).toISOString(),
    orderId,
    action: params.action,
  };
}

export function buildAdminActionUrl(baseOrigin: string, token: string): string {
  const cleanOrigin = String(baseOrigin || '').trim().replace(/\/+$/, '');
  if (!cleanOrigin || !/^https?:\/\//i.test(cleanOrigin)) return '';
  return `${cleanOrigin}/admin?tab=orders&actionToken=${encodeURIComponent(token)}`;
}

export function inspectTelegramActionToken(rawToken: string):
  | { ok: true; orderId: string; action: TelegramAdminAction; expiresAt: string }
  | { ok: false; error: 'invalid_token' | 'expired_token' | 'already_used' } {
  const clean = String(rawToken || '').trim();
  if (!clean || clean.length < 20 || clean.length > 128) {
    return { ok: false, error: 'invalid_token' };
  }
  pruneExpired();
  const rec = tokenStore.get(hashToken(clean));
  if (!rec) {
    return { ok: false, error: 'invalid_token' };
  }
  if (rec.used) {
    return { ok: false, error: 'already_used' };
  }
  if (rec.expiresAt <= Date.now()) {
    tokenStore.delete(hashToken(clean));
    return { ok: false, error: 'expired_token' };
  }
  return {
    ok: true,
    orderId: rec.orderId,
    action: rec.action,
    expiresAt: new Date(rec.expiresAt).toISOString(),
  };
}

export function consumeTelegramActionToken(rawToken: string):
  | { ok: true; orderId: string; action: TelegramAdminAction }
  | { ok: false; error: 'invalid_token' | 'expired_token' | 'already_used' } {
  const clean = String(rawToken || '').trim();
  const check = inspectTelegramActionToken(clean);
  if (!check.ok) return check;
  const h = hashToken(clean);
  const rec = tokenStore.get(h);
  if (!rec || rec.used) return { ok: false, error: 'already_used' };
  rec.used = true;
  rec.usedAt = Date.now();
  return { ok: true, orderId: rec.orderId, action: rec.action };
}
