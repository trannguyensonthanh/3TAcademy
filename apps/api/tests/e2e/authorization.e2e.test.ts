/**
 * E2E phân quyền (chống IDOR) chạy trên API thật + dữ liệu seed (`npm run db:seed`).
 * Chỉ chạy khi đặt biến môi trường `E2E_API_URL`, ví dụ:
 *   E2E_API_URL=http://localhost:4000/api/v1 npm --prefix apps/api test -- tests/e2e
 *
 * Dữ liệu seed: Khoa (instructor) phụ trách cohort 2 / session 7; Hà (instructor) KHÔNG phụ trách.
 * Linh (student) chỉ ghi danh cohort 1. Mọi yêu cầu bên dưới đều phải bị từ chối nên không làm đổi dữ liệu.
 */
import { beforeAll, describe, expect, it } from 'vitest';

const BASE = process.env.E2E_API_URL?.replace(/\/+$/, '');
const PASSWORD = process.env.E2E_SEED_PASSWORD ?? '123456';

async function call(method: string, path: string, token?: string, body?: unknown) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return res.status;
}

async function login(email: string): Promise<string> {
  const res = await fetch(`${BASE}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: PASSWORD }),
  });
  expect(res.status).toBe(200);
  return ((await res.json()) as { accessToken: string }).accessToken;
}

describe.skipIf(!BASE)('E2E authorization (IDOR) against seeded API', () => {
  const tokens: Record<string, string> = {};

  beforeAll(async () => {
    tokens.khoa = await login('khoa.instructor@3t.edu.vn');
    tokens.ha = await login('ha.instructor@3t.edu.vn');
    tokens.linh = await login('linh.student@3t.edu.vn');
  });

  const otherInstructorRoutes: Array<[string, string, unknown?]> = [
    ['GET', '/teach/cohorts/2'],
    ['GET', '/teach/cohorts/2/sessions/7'],
    ['PUT', '/teach/sessions/7/materials', { title: 'x' }],
    ['POST', '/teach/sessions/7/generate-quiz', {}],
    ['POST', '/teach/sessions/7/sync-ai-knowledge', {}],
    ['POST', '/teach/discussions/1/reply', { contentMd: 'x' }],
    ['POST', '/teach/enrollments/4/remind', {}],
    ['POST', '/teach/enrollments/4/ai-reminder', {}],
  ];

  it.each(otherInstructorRoutes)('instructor cannot %s %s of another instructor', async (m, p, b) => {
    expect(await call(m, p, tokens.ha, b)).toBe(403);
  });

  it('cohort owner still has access', async () => {
    expect(await call('GET', '/teach/cohorts/2', tokens.khoa)).toBe(200);
  });

  const nonEnrolledStudentRoutes: Array<[string, string, unknown?]> = [
    ['GET', '/cohorts/2/workspace'],
    ['GET', '/sessions/7/discussions'],
    ['POST', '/sessions/7/discussions', { contentMd: 'intruder post' }],
    ['PUT', '/sessions/7/progress', { lastPositionSec: 10 }],
    ['POST', '/assessments/14/start', {}],
    ['POST', '/assessments/14/proctoring-events', { eventType: 'TAB_SWITCH' }],
    ['POST', '/assessments/14/proctoring-snapshot', { imageBase64: 'A'.repeat(64) }],
    ['POST', '/assessments/14/proctoring-audio', { audioBase64: 'A'.repeat(80) }],
    ['POST', '/assessments/14/verify-checkin-face', { imageBase64: 'A'.repeat(80) }],
  ];

  it.each(nonEnrolledStudentRoutes)('non-enrolled student cannot %s %s', async (m, p, b) => {
    expect(await call(m, p, tokens.linh, b)).toBe(403);
  });

  it("a student cannot mark another student's notification as read", async () => {
    // Seed: notification 1 belongs to An (account 4); Linh must get 404, not a fake success.
    expect(await call('PATCH', '/me/notifications/1/read', tokens.linh)).toBe(404);
  });

  it('only students can create orders', async () => {
    expect(await call('POST', '/orders', tokens.khoa, { cohortId: 5 })).toBe(403);
  });

  it('a forged token is rejected as INVALID_TOKEN', async () => {
    const res = await fetch(`${BASE}/auth/me`, { headers: { Authorization: 'Bearer forged.token.value' } });
    expect(res.status).toBe(401);
    expect(((await res.json()) as { code: string }).code).toBe('INVALID_TOKEN');
  });
});
