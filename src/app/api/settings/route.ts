import { NextResponse } from 'next/server';
import { createToken, guard, hashPassword, rotateSessionSecret, sessionCookie, verifyPassword } from '@/lib/auth';
import { AiError, type Protocol } from '@/lib/ai';
import { KEEP_DAYS_MAX, davConfig } from '@/lib/backup';
import { testAi } from '@/lib/review';
import { getSetting, publicSettings, setSetting } from '@/lib/settings';
import { testDav } from '@/lib/webdav';

const PLAIN_KEYS = [
  'ai_mode', 'ai_preset', 'ai_protocol', 'ai_base_url', 'ai_model', 'level', 'level_mode',
  'backup_enabled', 'webdav_url', 'webdav_user',
  'tts_base_url', 'tts_model', 'tts_voice',
];
// API 密钥类：留空或纯空格表示不修改
const API_KEY_KEYS = ['ai_api_key', 'tts_api_key'];
// 密码类：保留首尾空格不做 trim，拒绝纯空格误操作
const PASSWORD_SECRET_KEYS = ['webdav_pass', 'backup_password'];

const fail = (error: string, status = 400) => NextResponse.json({ error }, { status });

export async function POST(req: Request) {
  const denied = await guard(req);
  if (denied) return denied;
  const raw = await req.json().catch(() => null);
  const body = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const v: Record<string, unknown> = body.values && typeof body.values === 'object' ? (body.values as Record<string, unknown>) : {};

  switch (body.action) {
    case 'save': {
      if (v.ai_mode !== undefined && v.ai_mode !== 'api' && v.ai_mode !== 'manual') {
        return fail('AI 使用方式只能选自动调用 API 或手动复制提示词');
      }
      if (v.backup_keep_days !== undefined) {
        const n = Number(v.backup_keep_days);
        if (!Number.isInteger(n) || n < 1 || n > KEEP_DAYS_MAX) return fail(`备份保留天数要填 1 到 ${KEEP_DAYS_MAX} 之间的整数`);
        setSetting('backup_keep_days', String(n));
      }
      if (v.backup_hour !== undefined) {
        const rawHour = typeof v.backup_hour === 'string' ? v.backup_hour.trim() : String(v.backup_hour);
        const h = Number(rawHour);
        if (!rawHour || !Number.isInteger(h) || h < 0 || h > 23) return fail('每日自动备份时间要填 0 到 23 之间的整数');
        setSetting('backup_hour', String(h));
      }
      if (typeof v.webdav_url === 'string' && v.webdav_url.trim()) {
        try {
          const u = new URL(v.webdav_url.trim());
          if (u.protocol !== 'http:' && u.protocol !== 'https:') return fail('WebDAV 地址必须以 http:// 或 https:// 开头');
        } catch {
          return fail('WebDAV 地址格式不对，请填写完整的 http:// 或 https:// 地址');
        }
      }
      for (const k of PASSWORD_SECRET_KEYS) {
        if (typeof v[k] === 'string' && v[k].length > 0 && !v[k].trim()) {
          return fail(k === 'backup_password' ? '备份加密密码不能全是空格' : 'WebDAV 密码不能全是空格');
        }
      }
      for (const k of PLAIN_KEYS) if (typeof v[k] === 'string') setSetting(k, (v[k] as string).trim());
      for (const k of API_KEY_KEYS) {
        if (typeof v[k] === 'string') {
          const trimmed = (v[k] as string).trim();
          if (trimmed) setSetting(k, trimmed);
        }
      }
      for (const k of PASSWORD_SECRET_KEYS) {
        if (typeof v[k] === 'string' && v[k].length > 0) setSetting(k, v[k] as string);
      }
      if (v.clear_backup_password === true) setSetting('backup_password', '');
      return NextResponse.json({ settings: publicSettings() });
    }
    case 'testAi': {
      try {
        const out = await testAi({
          protocol: v.ai_protocol as Protocol,
          baseUrl: typeof v.ai_base_url === 'string' ? v.ai_base_url : undefined,
          apiKey: typeof v.ai_api_key === 'string' ? v.ai_api_key : undefined,
          model: typeof v.ai_model === 'string' ? v.ai_model : undefined,
        });
        return NextResponse.json({ message: `连接成功，模型 ${out.model} 有回复。` });
      } catch (e) {
        return fail(e instanceof AiError ? e.message : `测试失败：${(e as Error).message}`, 502);
      }
    }
    case 'testDav': {
      const saved = davConfig();
      const url = (typeof v.webdav_url === 'string' ? v.webdav_url : saved?.url ?? '').trim();
      if (!url) return fail('请先填写 WebDAV 地址');
      try {
        await testDav({
          url,
          user: typeof v.webdav_user === 'string' ? v.webdav_user.trim() : saved?.user ?? '',
          pass: (typeof v.webdav_pass === 'string' && v.webdav_pass) || saved?.pass || '',
        });
        return NextResponse.json({ message: '连接成功，可以写入和删除文件。' });
      } catch (e) {
        return fail((e as Error).message, 502);
      }
    }
    case 'password': {
      const current = String(v.current ?? '');
      const next = String(v.next ?? '');
      if (!verifyPassword(current, getSetting('password_hash'))) return fail('当前密码不对');
      if (next.length < 6) return fail('新密码至少 6 位');
      setSetting('password_hash', hashPassword(next));
      rotateSessionSecret();
      const res = NextResponse.json({ message: '密码已修改，其他设备需要重新登录。' });
      res.cookies.set(sessionCookie(req, createToken()));
      return res;
    }
    default:
      return fail('未知操作');
  }
}
