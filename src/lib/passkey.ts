import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type RegistrationResponseJSON,
} from '@simplewebauthn/server';
import { cookies } from 'next/headers';
import { isHttps, signPayload, verifySignedPayload } from './auth';
import { all, get, localDate, nowIso, run } from './db';

/**
 * 通行密钥（WebAuthn）登录。
 * 通行密钥和注册时的网址绑定：每把钥匙记下注册时的来源和域名，登录时按记录校验，
 * 所以换了域名之后旧的通行密钥不能用，需要用密码登录后重新添加。
 */

interface Row {
  id: string;
  public_key: string;
  counter: number;
  transports: string;
  name: string;
  rp_id: string;
  origin: string;
  created_at: string;
  last_used_at: string | null;
}

export interface PasskeyView {
  id: string;
  name: string;
  host: string;
  created_at: string;
  last_used_at: string | null;
}

export class PasskeyError extends Error {}

const RP_NAME = '英语日记';
const USER_ID = new TextEncoder().encode('english-diary-owner');
const TTL = 5 * 60 * 1000;

export const LOGIN_CHALLENGE_COOKIE = 'diary_pk_login';

interface ChallengeEntry {
  rpID: string;
  origin: string;
  exp: number;
}

// 注册挑战（仅已登录用户可创建，与未登录的登录挑战彻底隔离）与已消费登录挑战防重放记录
const g = globalThis as unknown as {
  __diaryRegChallenges?: Map<string, ChallengeEntry>;
  __diaryUsedLoginChallenges?: Map<string, number>;
};
const regChallenges = (g.__diaryRegChallenges ??= new Map<string, ChallengeEntry>());
const usedLoginChallenges = (g.__diaryUsedLoginChallenges ??= new Map<string, number>());

function rememberRegister(challenge: string, rpID: string, origin: string) {
  const now = Date.now();
  for (const [c, entry] of regChallenges) if (entry.exp < now) regChallenges.delete(c);
  while (regChallenges.size >= 50) regChallenges.delete(regChallenges.keys().next().value as string);
  regChallenges.set(challenge, { rpID, origin, exp: now + TTL });
}

function consumeRegister(challenge: string, rpID: string, origin: string) {
  const entry = regChallenges.get(challenge);
  regChallenges.delete(challenge);
  return !!entry && entry.exp >= Date.now() && entry.rpID === rpID && entry.origin === origin;
}

export function loginChallengeCookie(req: Request, value: string) {
  return {
    name: LOGIN_CHALLENGE_COOKIE,
    value,
    httpOnly: true,
    sameSite: 'lax' as const,
    secure: isHttps(req),
    path: '/api/passkey',
    maxAge: value ? Math.floor(TTL / 1000) : 0,
  };
}

function packLoginChallenge(challenge: string, rpID: string, origin: string) {
  const payload = Buffer.from(JSON.stringify({ c: challenge, r: rpID, o: origin, e: Date.now() + TTL }), 'utf8').toString('base64url');
  return `${payload}.${signPayload(`pk:${payload}`)}`;
}

async function consumeLoginChallenge(challenge: string, rpID: string, origin: string) {
  const jar = await cookies();
  const token = jar.get(LOGIN_CHALLENGE_COOKIE)?.value;
  if (!token) return false;
  const parts = token.split('.');
  if (parts.length !== 2) return false;
  const [payload, sig] = parts;
  if (!payload || !sig || !verifySignedPayload(`pk:${payload}`, sig)) return false;
  let data: { c?: string; r?: string; o?: string; e?: number };
  try {
    data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  } catch {
    return false;
  }
  const now = Date.now();
  if (!data.c || !data.e || data.e < now) return false;
  if (data.c !== challenge || data.r !== rpID || data.o !== origin) return false;
  for (const [k, exp] of usedLoginChallenges) if (exp < now) usedLoginChallenges.delete(k);
  if (usedLoginChallenges.has(challenge)) return false;
  usedLoginChallenges.set(challenge, data.e);
  return true;
}

/** 浏览器所在的网址。浏览器发 POST 时会带 Origin，页面脚本改不了它 */
function site(req: Request) {
  const origin = req.headers.get('origin');
  let url: URL;
  try {
    url = new URL(origin ?? '');
  } catch {
    throw new PasskeyError('无法确定当前网址，请直接在浏览器里打开本站操作');
  }
  const isLocal = url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '[::1]';
  const validProto = url.protocol === 'https:' || (url.protocol === 'http:' && isLocal);
  if (url.origin === 'null' || !url.hostname || !validProto) {
    throw new PasskeyError('通行密钥只在 HTTPS 网址或本机 localhost 下可用');
  }
  const host = (req.headers.get('x-forwarded-host') ?? req.headers.get('host') ?? '').split(',')[0].trim().toLowerCase();
  const isInternalHost = /^(localhost|127\.0\.0\.1|\[::1\]|diary)(:\d+)?$/.test(host);
  if (host && url.host.toLowerCase() !== host && !(isInternalHost && !isLocal)) {
    throw new PasskeyError('请求来源与当前站点网址不匹配');
  }
  return { origin: url.origin, rpID: url.hostname };
}

export function passkeyCount() {
  return get<{ n: number }>('SELECT COUNT(*) AS n FROM passkeys')?.n ?? 0;
}

export function listPasskeys(): PasskeyView[] {
  return all<Row>('SELECT * FROM passkeys ORDER BY created_at').map((r) => {
    let host = r.rp_id;
    try {
      host = new URL(r.origin).host;
    } catch {
      // 保留 rp_id 作为降级显示
    }
    return {
      id: r.id,
      name: r.name,
      host,
      created_at: r.created_at,
      last_used_at: r.last_used_at,
    };
  });
}

export function deletePasskey(id: string) {
  return run('DELETE FROM passkeys WHERE id = ?', id).changes > 0;
}

export async function registerOptions(req: Request) {
  const { origin, rpID } = site(req);
  const existing = all<Row>('SELECT * FROM passkeys WHERE rp_id = ?', rpID);
  const options = await generateRegistrationOptions({
    rpName: RP_NAME,
    rpID,
    userID: USER_ID,
    userName: 'diary',
    userDisplayName: RP_NAME,
    attestationType: 'none',
    // 同一个设备不重复添加
    excludeCredentials: existing.map((r) => ({ id: r.id, transports: JSON.parse(r.transports) })),
    authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
  });
  rememberRegister(options.challenge, rpID, origin);
  return options;
}

export async function register(req: Request, response: RegistrationResponseJSON, name: string) {
  const { origin, rpID } = site(req);
  let out;
  try {
    out = await verifyRegistrationResponse({
      response,
      expectedChallenge: (c) => consumeRegister(c, rpID, origin),
      expectedOrigin: origin,
      expectedRPID: rpID,
      requireUserVerification: true,
    });
  } catch (e) {
    throw new PasskeyError(`添加失败：${(e as Error).message}`);
  }
  if (!out.verified) throw new PasskeyError('添加失败：验证没有通过');
  const c = out.registrationInfo.credential;
  if (get('SELECT id FROM passkeys WHERE id = ?', c.id)) throw new PasskeyError('这个通行密钥已经添加过了');
  run(
    'INSERT INTO passkeys(id, public_key, counter, transports, name, rp_id, origin, created_at) VALUES(?,?,?,?,?,?,?,?)',
    c.id,
    Buffer.from(c.publicKey).toString('base64url'),
    c.counter,
    JSON.stringify(c.transports ?? []),
    name.trim().slice(0, 40) || `通行密钥 ${localDate()}`,
    rpID,
    origin,
    nowIso(),
  );
}

export async function loginOptions(req: Request) {
  const { origin, rpID } = site(req);
  if (!get('SELECT id FROM passkeys WHERE rp_id = ?', rpID)) {
    throw new PasskeyError('这个网址下还没有添加通行密钥，请用密码登录后在设置里添加');
  }
  // 不列出具体的钥匙，由浏览器让用户从已保存的通行密钥里选
  const options = await generateAuthenticationOptions({ rpID, userVerification: 'required' });
  const challengeToken = packLoginChallenge(options.challenge, rpID, origin);
  return { options, challengeToken };
}

export async function login(req: Request, response: AuthenticationResponseJSON) {
  const { origin, rpID } = site(req);
  const row = get<Row>('SELECT * FROM passkeys WHERE id = ?', String(response?.id ?? ''));
  if (!row) throw new PasskeyError('这个通行密钥没有在本站登记，或者已经被删除');
  if (row.origin !== origin || row.rp_id !== rpID) {
    throw new PasskeyError('这个通行密钥不是在当前网址下添加的');
  }
  let out;
  try {
    out = await verifyAuthenticationResponse({
      response,
      expectedChallenge: (c) => consumeLoginChallenge(c, rpID, origin),
      expectedOrigin: row.origin,
      expectedRPID: row.rp_id,
      requireUserVerification: true,
      credential: {
        id: row.id,
        publicKey: new Uint8Array(Buffer.from(row.public_key, 'base64url')),
        counter: row.counter,
        transports: JSON.parse(row.transports),
      },
    });
  } catch (e) {
    throw new PasskeyError(`登录失败：${(e as Error).message}`);
  }
  if (!out.verified) throw new PasskeyError('登录失败：验证没有通过');
  run('UPDATE passkeys SET counter = ?, last_used_at = ? WHERE id = ?', out.authenticationInfo.newCounter, nowIso(), row.id);
}
