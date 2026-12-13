import { get, type ReviewRow } from './db';
import type { ReviewResult, ReviewView } from './shared';

/**
 * 记录哪些日记正在批改。批改要几十秒，期间用户可能切到别的页面再回来，
 * 页面要靠这里知道"还在批改"，而不是把按钮恢复成可点状态。
 */

interface RunningEntry {
  since: number;
  token: symbol;
}

interface FailedEntry {
  message: string;
  at: number;
}

const g = globalThis as unknown as {
  __reviewRunning?: Map<number, RunningEntry>;
  __reviewFailed?: Map<number, FailedEntry>;
};
const running = (g.__reviewRunning ??= new Map());
const failed = (g.__reviewFailed ??= new Map());

// 正常情况下批改结束就会清掉；这个上限只防意外残留
const STALE_MS = 15 * 60_000;
const ERROR_TTL_MS = 60_000;

export function isReviewing(entryId: number) {
  const entry = running.get(entryId);
  if (!entry) return false;
  if (Date.now() - entry.since > STALE_MS) {
    running.delete(entryId);
    return false;
  }
  return true;
}

export function beginReview(entryId: number): symbol {
  const token = Symbol(`review-${entryId}`);
  running.set(entryId, { since: Date.now(), token });
  failed.delete(entryId);
  return token;
}

export function endReview(entryId: number, token: symbol, error?: string) {
  if (running.get(entryId)?.token === token) running.delete(entryId);
  if (error) failed.set(entryId, { message: error, at: Date.now() });
  else failed.delete(entryId);
}

export function clearReviewState(entryId: number) {
  running.delete(entryId);
  failed.delete(entryId);
}

/** 读取最近一次批改失败原因（保留短暂 TTL，避免双标签或 StrictMode 误吞错误） */
export function takeReviewError(entryId: number) {
  const item = failed.get(entryId);
  if (!item) return null;
  if (Date.now() - item.at > ERROR_TTL_MS) {
    failed.delete(entryId);
    return null;
  }
  return item.message;
}

export function latestReview(entryId: number): ReviewView | null {
  const row = get<ReviewRow>('SELECT * FROM reviews WHERE entry_id = ? ORDER BY id DESC LIMIT 1', entryId);
  if (!row) return null;
  try {
    return {
      id: row.id,
      original_text: row.original_text,
      created_at: row.created_at,
      model: row.model,
      result: JSON.parse(row.result) as ReviewResult,
    };
  } catch {
    return null;
  }
}
