import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { createApp, type CreateAppOptions } from './index.js';
import {
  createDefaultBackupPayload,
  mergeProfileBackups,
  normalizeBackupPayload,
  resolveUpsertProfileBackup,
} from './mongo.js';

const ENV_KEYS = [
  'API_AUTH_TOKEN',
  'ALLOW_UNAUTHENTICATED_API',
  'CORS_ORIGIN',
  'AI_RATE_LIMIT_PER_MIN',
  'TRUST_PROXY',
  'GEMINI_API_KEY',
  'GEMINI_MODEL',
  'MONGODB_URI',
  'NODE_ENV',
] as const;

async function withServer(
  env: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>>,
  options: CreateAppOptions,
  fn: (baseUrl: string) => Promise<void>
): Promise<void> {
  const previous = new Map<string, string | undefined>();
  for (const key of ENV_KEYS) {
    previous.set(key, process.env[key]);
    if (key in env) {
      const value = env[key];
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    } else {
      delete process.env[key];
    }
  }

  const app = createApp(options);
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const { port } = server.address() as AddressInfo;

  try {
    await fn(`http://127.0.0.1:${port}`);
  } finally {
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    for (const [key, value] of previous) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  }
}

test('API_AUTH_TOKEN enforces Bearer auth and exempts GET /api/health and OPTIONS', async () => {
  await withServer({ API_AUTH_TOKEN: 'backend-secret' }, { isProduction: false }, async (baseUrl) => {
    const missing = await fetch(`${baseUrl}/api/bootstrap`);
    assert.equal(missing.status, 401);
    assert.deepEqual(await missing.json(), { error: 'Unauthorized' });

    const wrong = await fetch(`${baseUrl}/api/bootstrap`, {
      headers: { Authorization: 'Bearer wrong' },
    });
    assert.equal(wrong.status, 401);

    const health = await fetch(`${baseUrl}/api/health`);
    assert.equal(health.status, 200);
    assert.equal(((await health.json()) as { authRequired: boolean }).authRequired, true);

    const preflight = await fetch(`${baseUrl}/api/bootstrap`, { method: 'OPTIONS' });
    assert.equal(preflight.status, 204);

    const ok = await fetch(`${baseUrl}/api/curriculum`, {
      headers: { Authorization: 'BEARER backend-secret' },
    });
    assert.equal(ok.status, 200);
  });
});

test('production fails closed with 503 when API_AUTH_TOKEN is unset', async () => {
  await withServer({}, { isProduction: true }, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/bootstrap`);
    assert.equal(res.status, 503);
    assert.deepEqual(await res.json(), { error: 'API_AUTH_TOKEN is not configured on the server.' });

    const health = await fetch(`${baseUrl}/api/health`);
    assert.equal(health.status, 200);
    assert.equal(((await health.json()) as { authRequired: boolean }).authRequired, true);
  });
});

test('CORS echoes allowlisted origin and omits Access-Control-Allow-Origin for disallowed origin', async () => {
  await withServer({ CORS_ORIGIN: 'https://app.example.com' }, { isProduction: false }, async (baseUrl) => {
    const allowed = await fetch(`${baseUrl}/api/health`, {
      headers: { Origin: 'https://app.example.com' },
    });
    assert.equal(allowed.headers.get('access-control-allow-origin'), 'https://app.example.com');
    assert.equal(allowed.headers.get('vary'), 'Origin');
    assert.match(allowed.headers.get('access-control-allow-headers') || '', /X-Sync-Replace/);

    const blocked = await fetch(`${baseUrl}/api/health`, {
      headers: { Origin: 'https://evil.com' },
    });
    assert.equal(blocked.headers.get('access-control-allow-origin'), null);
    assert.equal(blocked.headers.get('vary'), 'Origin');
  });
});

test('Gemini model allowlist rejects unsupported models with 400 and honors GEMINI_MODEL', async () => {
  await withServer({ GEMINI_MODEL: 'gemini-custom-preview' }, { isProduction: false }, async (baseUrl) => {
    const badChat = await fetch(`${baseUrl}/api/ai/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: 'hi', model: 'gemini-fake-99' }),
    });
    assert.equal(badChat.status, 400);
    assert.deepEqual(await badChat.json(), { error: 'Unsupported Gemini model.' });

    const badGen = await fetch(`${baseUrl}/api/ai/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'gemini-fake-99' }),
    });
    assert.equal(badGen.status, 400);
    assert.deepEqual(await badGen.json(), { error: 'Unsupported Gemini model.' });

    // Configured GEMINI_MODEL passes allowlist and reaches API key check (503) instead of 400
    const customAllowed = await fetch(`${baseUrl}/api/ai/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: 'hi', model: 'gemini-custom-preview' }),
    });
    assert.equal(customAllowed.status, 503);
  });
});

test('/api/ai/* enforces rate limit with 429 and Retry-After', async () => {
  await withServer({ AI_RATE_LIMIT_PER_MIN: '2' }, { isProduction: false }, async (baseUrl) => {
    const send = () =>
      fetch(`${baseUrl}/api/ai/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: '' }),
      });

    assert.equal((await send()).status, 400);
    assert.equal((await send()).status, 400);

    const third = await send();
    assert.equal(third.status, 429);
    const retryAfter = Number(third.headers.get('retry-after'));
    assert.ok(Number.isFinite(retryAfter) && retryAfter >= 1);
    assert.deepEqual(await third.json(), { error: 'Too many AI requests. Please wait a minute.' });
  });
});

test('unknown /api/* returns 404 JSON', async () => {
  await withServer({}, { isProduction: false }, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/does-not-exist`);
    assert.equal(res.status, 404);
    assert.deepEqual(await res.json(), { error: 'Not found.' });
  });
});

test('mergeProfileBackups keeps best stats/newer grammarProgress and explicit reset replaces', () => {
  const base = createDefaultBackupPayload('default', '2026-12-10T00:00:00.000Z');
  const existing = normalizeBackupPayload(
    'default',
    {
      isFreshStart: false,
      xpEarned: 450,
      longestStreak: 12,
      completedStages: {
        s1: {
          stageId: 's1',
          track: 'jlpt',
          level: 'JLPT N5',
          stars: 3,
          bestAccuracy: 90,
          attempts: 2,
          xpEarned: 55,
          completedAt: '2026-12-15T00:00:00.000Z',
        },
        s2: {
          stageId: 's2',
          track: 'jlpt',
          level: 'JLPT N5',
          stars: 1,
          bestAccuracy: 60,
          attempts: 1,
          xpEarned: 25,
          completedAt: '2026-12-15T00:00:00.000Z',
        },
      },
      grammarProgress: {
        g1: {
          srsStageNum: 5,
          srsStage: 'SRS Stage 5',
          score: 90,
          status: 'pending',
          reviewsCount: 5,
          correctCount: 5,
          lastReviewedAt: '2026-12-16T10:00:00.000Z',
          nextDueLabel: '2d',
        },
        g2: {
          srsStageNum: 3,
          srsStage: 'SRS Stage 3',
          score: 70,
          status: 'pending',
          reviewsCount: 3,
          correctCount: 2,
          lastReviewedAt: '2026-12-16T10:00:00.000Z',
          nextDueLabel: '1d',
        },
      },
    },
    base,
    '2026-12-16T10:00:00.000Z'
  );

  const incoming = normalizeBackupPayload(
    'default',
    {
      isFreshStart: false,
      xpEarned: 200,
      longestStreak: 4,
      completedStages: {
        s1: {
          stageId: 's1',
          track: 'jlpt',
          level: 'JLPT N5',
          stars: 2,
          bestAccuracy: 100,
          attempts: 5,
          xpEarned: 40,
          completedAt: '2026-12-17T00:00:00.000Z',
        },
      },
      grammarProgress: {
        g1: {
          srsStageNum: 1,
          srsStage: 'SRS Stage 1',
          score: 20,
          status: 'pending',
          reviewsCount: 99,
          correctCount: 1,
          lastReviewedAt: '2026-12-11T10:00:00.000Z',
          nextDueLabel: '10m',
        },
        g2: {
          srsStageNum: 4,
          srsStage: 'SRS Stage 4',
          score: 85,
          status: 'pending',
          reviewsCount: 7,
          correctCount: 6,
          lastReviewedAt: '2026-12-16T10:00:00.000Z',
          nextDueLabel: '2d',
        },
      },
    },
    base,
    '2026-12-17T00:00:00.000Z'
  );

  const merged = mergeProfileBackups(existing, incoming);
  assert.equal(merged.xpEarned, 450);
  assert.equal(merged.profile.xpEarned, 450);
  assert.equal(merged.longestStreak, 12);
  assert.equal(merged.profile.longestStreak, 12);
  assert.equal(merged.completedStages.s1.stars, 3);
  assert.equal(merged.completedStages.s1.bestAccuracy, 100);
  assert.equal(merged.completedStages.s1.attempts, 5);
  assert.equal(merged.completedStages.s1.xpEarned, 55);
  assert.equal(merged.completedStages.s1.completedAt, '2026-12-17T00:00:00.000Z');
  assert.ok(merged.completedStages.s2);
  assert.equal(merged.profile.completedStages.s1.stars, 3);
  assert.equal(merged.grammarProgress.g1.srsStageNum, 5);
  assert.equal(merged.grammarProgress.g2.reviewsCount, 7);

  const reset = resolveUpsertProfileBackup(
    'default',
    {
      isFreshStart: true,
      xpEarned: 0,
      longestStreak: 0,
      completedStages: {},
      grammarProgress: {},
      studyHistory: [],
    },
    existing
  );
  assert.equal(reset.xpEarned, 0);
  assert.deepEqual(reset.completedStages, {});
  assert.deepEqual(reset.grammarProgress, {});
});
