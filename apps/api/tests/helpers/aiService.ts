import { env } from '../../src/config/env.js';

/**
 * Probe the Python AI Service once so integration tests can skip cleanly
 * when it is not running (e.g. software-only local setup or CI without GPU).
 */
export async function isAiServiceUp(timeoutMs = 1500): Promise<boolean> {
  const baseUrl = env.AI_SERVICE_URL.replace(/\/+$/, '');
  try {
    const res = await fetch(`${baseUrl}/health`, { signal: AbortSignal.timeout(timeoutMs) });
    return res.ok;
  } catch {
    return false;
  }
}

export const AI_SKIP_REASON = 'AI Service không chạy tại AI_SERVICE_URL — bỏ qua phần đối chiếu với Python';
