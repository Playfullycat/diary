import crypto from 'node:crypto';
import { cookies, headers } from 'next/headers';
import { NextResponse } from 'next/server';
import { getSetting, setSetting } from './settings';

export const COOKIE = 'diary_session';
const MAX_AGE = 60 * 60 * 24 * 30;

export function hashPassword(pw: string) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(pw, salt, 32);
  return `${salt.toString('hex')}:${hash.toString('hex')}`;
}

export function verifyPassword(pw: string, stored: string) {
  const [saltHex, hashHex] = stored.split(':');
  if (!saltHex || !hashHex) return false;
  const hash = crypto.scryptSync(pw, Buffer.from(saltHex, 'hex'), 32);
  const expected = Buffer.from(hashHex, 'hex');
  return hash.length === expected.length && crypto.timingSafeEqual(hash, expected);
}

export function hasPassword() {
  return !!getSetting('password_hash');
}

function secret() {
  let s = getSetting('session_secret');
  if (!s) {
    s = crypto.randomBytes(32).toString('hex');
    setSetting('session_secret', s);
  }
  return s;
}

export function rotateSessionSecret() {
  const s = crypto.randomBytes(32).toString('hex');
  setSetting('session_secret', s);
  return s;
}

export function signPayload(payload: string) {
  return crypto.createHmac('sha256', secret()).update(payload).digest('hex');
}

export function verifySignedPayload(payload: string, sig: string) {
  const expected = signPayload(payload);
  const a = Buffer.from(sig, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export function createToken() {
  const exp = String(Date.now() + MAX_AGE * 1000);
  return `${exp}.${signPayload(exp)}`;
}

function validToken(token: string | undefined) {
  if (!token) return false;
  const parts = token.split('.');
  if (parts.length !== 2) return false;
  const [exp, sig] = parts;
  const expNum = Number(exp);
  if (!exp || !sig || !Number.isFinite(expNum) || expNum < Date.now()) return false;
  return verifySignedPayload(exp, sig);
}

export async function isAuthed() {
  if (!hasPassword()) return false;
  const jar = await cookies();
  return validToken(jar.get(COOKIE)?.value);
}

/** 防止跨站或同主域跨子域的 CSRF 简单请求 */
export async function sameOriginGuard(req?: Request) {
  const h = req ? req.headers : await headers();
  const sfs = h.get('sec-fetch-site')?.toLowerCase();
  if (sfs && sfs !== 'same-origin' && sfs !== 'none') {
    return NextResponse.json({ error: '禁止跨站请求' }, { status: 403 });
  }
  const ct = (h.get('content-type') ?? '').toLowerCase().split(';')[0].trim();
  if (ct === 'text/plain' || ct === 'application/x-www-form-urlencoded') {
    return NextResponse.json({ error: '不支持的请求格式' }, { status: 403 });
  }
  const origin = h.get('origin');
  if (origin) {
    let originHost = '';
    try {
      const u = new URL(origin);
      if (u.origin === 'null' || !u.host) return NextResponse.json({ error: '禁止跨站请求' }, { status: 403 });
      originHost = u.host.toLowerCase();
    } catch {
      return NextResponse.json({ error: '禁止跨站请求' }, { status: 403 });
    }
    const host = (h.get('x-forwarded-host') ?? h.get('host') ?? '').split(',')[0].trim().toLowerCase();
    const isInternalHost = /^(localhost|127\.0\.0\.1|\[::1\]|diary)(:\d+)?$/.test(host);
    const isLocalOrigin = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(originHost);
    if (host && originHost !== host && !(isInternalHost && !isLocalOrigin)) {
      return NextResponse.json({ error: '禁止跨站请求' }, { status: 403 });
    }
  }
  return null;
}

/** API 路由用：未登录时返回 401，跨站请求返回 403，通过返回 null */
export async function guard(req?: Request) {
  const csrf = await sameOriginGuard(req);
  if (csrf) return csrf;
  if (await isAuthed()) return null;
  return NextResponse.json({ error: '未登录' }, { status: 401 });
}

export function isHttps(req: Request) {
  const proto = req.headers.get('x-forwarded-proto')?.split(',')[0]?.trim().toLowerCase();
  return proto === 'https' || new URL(req.url).protocol === 'https:';
}

export function sessionCookie(req: Request, token: string) {
  return {
    name: COOKIE,
    value: token,
    httpOnly: true,
    sameSite: 'lax' as const,
    secure: isHttps(req),
    path: '/',
    maxAge: token ? MAX_AGE : 0,
  };
}

// 简单的防暴力破解：连续输错 5 次锁 5 分钟
const g = globalThis as unknown as { __diaryLoginFails?: { count: number; lockedUntil: number } };
const fails = (g.__diaryLoginFails ??= { count: 0, lockedUntil: 0 });

export function loginLocked() {
  return Date.now() < fails.lockedUntil;
}

export function recordLogin(ok: boolean) {
  if (ok) {
    fails.count = 0;
    return;
  }
  fails.count += 1;
  if (fails.count >= 5) {
    fails.count = 0;
    fails.lockedUntil = Date.now() + 5 * 60 * 1000;
  }
}
