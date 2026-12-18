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

  const existingWithExtras = normalizeBackupPayload(
    'default',
    {
      ...existing,
      learnerName: 'Sakura',
      currentLevelByTrack: { jlpt: 'JLPT N4', toeic: 'TOEIC 450', hsk: 'HSK 1', topik: 'TOPIK I (1-2)' },
      streakDays: 5,
      xpToday: 80,
      lastStreakDate: '2026-12-16',
      streakFreezes: 1,
      savedGrammarIds: ['jlpt-n5-wa'],
      customFlashcards: [
        {
          id: 'fc-1',
          track: 'jlpt',
          lang: 'ja-JP',
          stage: 'N5',
          pattern: 'は',
          pos: 'particle',
          meaning: 'topic marker',
          nuance: '',
          jp: '私は学生です。',
          en: 'I am a student.',
          isCustom: true,
        },
      ],
      studyHistory: [
        {
          id: 'hist-1',
          track: 'jlpt',
          title: 'Stage 1',
          subtitle: 'Cleared',
          dateLabel: 'Dec 16',
          xp: 50,
          kind: 'srs',
        },
      ],
      customQuizSets: [
        {
          id: 'qset-1',
          track: 'jlpt',
          title: 'My Set',
          questions: [],
          createdAt: '2026-12-15T00:00:00.000Z',
        },
      ],
      practicedCharDetails: [
        {
          track: 'jlpt',
          charKey: 'あ',
          strokeCount: 3,
          practicedAt: '2026-12-15T00:00:00.000Z',
        },
      ],
    },
    existing,
    '2026-12-16T10:00:00.000Z'
  );

  // Fresh-device push without { replace: true } preserves existing progress, lists, settings, and iOS-only fields
  const freshPush = resolveUpsertProfileBackup(
    'default',
    {
      isFreshStart: true,
      learnerName: 'Kenji',
      currentLevelByTrack: { jlpt: 'JLPT N5', toeic: 'TOEIC 450', hsk: 'HSK 1', topik: 'TOPIK I (1-2)' },
      xpEarned: 0,
      streakDays: 0,
      xpToday: 0,
      lastStreakDate: null,
      longestStreak: 0,
      streakFreezes: 2,
      completedStages: {},
      grammarProgress: {},
      savedGrammarIds: [],
      customFlashcards: [],
      studyHistory: [],
      customQuizSets: [],
      practicedCharDetails: [],
      chatMessages: [{ id: 'welcome', sender: 'ai', text: 'Hello!' }],
    },
    existingWithExtras,
    undefined,
    '2026-12-17T01:00:00.000Z'
  );
  assert.equal(freshPush.isFreshStart, false);
  assert.equal(freshPush.profile.isFreshStart, false);
  assert.equal(freshPush.learnerName, 'Sakura');
  assert.equal(freshPush.currentLevelByTrack.jlpt, 'JLPT N4');
  assert.equal(freshPush.xpEarned, 450);
  assert.equal(freshPush.streakDays, 5);
  assert.equal(freshPush.xpToday, 80);
  assert.equal(freshPush.lastStreakDate, '2026-12-16');
  assert.equal(freshPush.streakFreezes, 1);
  assert.equal(freshPush.profile.streakDays, 5);
  assert.equal(freshPush.updatedAt, '2026-12-17T01:00:00.000Z');
  assert.ok(freshPush.completedStages.s1);
  assert.ok(freshPush.grammarProgress.g1);
  assert.deepEqual(freshPush.savedGrammarIds, ['jlpt-n5-wa']);
  assert.equal(freshPush.customFlashcards.length, 1);
  assert.equal(freshPush.studyHistory.length, 1);
  assert.equal(freshPush.customQuizSets.length, 1);
  assert.equal(freshPush.practicedCharDetails.length, 1);

  // Explicit { replace: true } clears omitted fields while preserving profile.createdAt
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
    existingWithExtras,
    { replace: true },
    '2026-12-17T02:00:00.000Z'
  );
  assert.equal(reset.isFreshStart, true);
  assert.equal(reset.xpEarned, 0);
  assert.equal(reset.streakDays, 0);
  assert.equal(reset.longestStreak, 0);
  assert.equal(reset.lastStreakDate, null);
  assert.equal(reset.profile.createdAt, existingWithExtras.profile.createdAt);
  assert.notEqual(reset.profile.createdAt, reset.profile.updatedAt);
  assert.deepEqual(reset.completedStages, {});
  assert.deepEqual(reset.grammarProgress, {});
  assert.deepEqual(reset.customQuizSets, []);
  assert.deepEqual(reset.practicedCharDetails, []);
  assert.deepEqual(reset.savedGrammarIds, []);
  assert.deepEqual(reset.customFlashcards, []);
});

test('mergeProfileBackups handles streak dates, null grammar entries, and reserved keys safely', () => {
  const base = createDefaultBackupPayload('default', '2026-12-10T00:00:00.000Z');
  const existing = normalizeBackupPayload(
    'default',
    {
      isFreshStart: false,
      streakDays: 5,
      xpToday: 80,
      lastStreakDate: '2026-12-16',
      longestStreak: 5,
      streakFreezes: 2,
      grammarProgress: {
        g1: {
          srsStageNum: 3,
          srsStage: 'SRS Stage 3',
          score: 75,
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

  // Same-day sync takes max streak/xpToday and min streakFreezes; ignores null grammar entry and reserved key
  const sameDay = resolveUpsertProfileBackup(
    'default',
    {
      isFreshStart: true,
      streakDays: 6,
      xpToday: 40,
      lastStreakDate: '2026-12-16',
      longestStreak: 2,
      streakFreezes: 1,
      completedStages: {
        constructor: {
          stageId: 'constructor',
          track: 'jlpt',
          level: 'JLPT N5',
          stars: 2,
          bestAccuracy: 80,
          attempts: 1,
          xpEarned: 30,
          completedAt: '2026-12-16T12:00:00.000Z',
        },
      },
      grammarProgress: {
        g1: null,
        prototype: { srsStageNum: 1 },
      },
    },
    existing
  );
  assert.equal(sameDay.isFreshStart, false);
  assert.equal(sameDay.streakDays, 6);
  assert.equal(sameDay.xpToday, 80);
  assert.equal(sameDay.longestStreak, 6);
  assert.equal(sameDay.streakFreezes, 1);
  assert.equal(sameDay.profile.longestStreak, 6);
  assert.equal(Object.hasOwn(sameDay.completedStages, 'constructor'), false);
  assert.equal(Object.hasOwn(sameDay.grammarProgress, 'prototype'), false);
  assert.equal(sameDay.grammarProgress.g1.srsStageNum, 3);
});

test('production allows unauthenticated API when ALLOW_UNAUTHENTICATED_API=true', async () => {
  await withServer({ ALLOW_UNAUTHENTICATED_API: 'true' }, { isProduction: true }, async (baseUrl) => {
    const health = await fetch(`${baseUrl}/api/health`);
    assert.equal(health.status, 200);
    assert.equal(((await health.json()) as { authRequired: boolean }).authRequired, false);

    const res = await fetch(`${baseUrl}/api/curriculum`);
    assert.equal(res.status, 200);
  });
});

test('TRUST_PROXY=true ignores spoofed CF-Connecting-IP and leftmost X-Forwarded-For; cloudflare trusts CF-Connecting-IP', async () => {
  await withServer(
    { TRUST_PROXY: 'true', AI_RATE_LIMIT_PER_MIN: '1' },
    { isProduction: false },
    async (baseUrl) => {
      const first = await fetch(`${baseUrl}/api/ai/chat`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'CF-Connecting-IP': '1.1.1.1',
          'X-Forwarded-For': '9.9.9.1, 203.0.113.10',
        },
        body: JSON.stringify({ message: '' }),
      });
      assert.equal(first.status, 400);

      // Rotating spoofed CF-Connecting-IP and leftmost XFF hits the same rightmost hop bucket
      const spoofed = await fetch(`${baseUrl}/api/ai/chat`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'CF-Connecting-IP': '2.2.2.2',
          'X-Forwarded-For': '8.8.8.8, 203.0.113.10',
        },
        body: JSON.stringify({ message: '' }),
      });
      assert.equal(spoofed.status, 429);

      // Different rightmost proxy-appended IP gets its own bucket
      const otherClient = await fetch(`${baseUrl}/api/ai/chat`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Forwarded-For': '203.0.113.11',
        },
        body: JSON.stringify({ message: '' }),
      });
      assert.equal(otherClient.status, 400);
    }
  );

  await withServer(
    { TRUST_PROXY: 'cloudflare', AI_RATE_LIMIT_PER_MIN: '1' },
    { isProduction: false },
    async (baseUrl) => {
      const first = await fetch(`${baseUrl}/api/ai/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.1' },
        body: JSON.stringify({ message: '' }),
      });
      assert.equal(first.status, 400);

      const second = await fetch(`${baseUrl}/api/ai/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.2' },
        body: JSON.stringify({ message: '' }),
      });
      assert.equal(second.status, 400);

      const repeat = await fetch(`${baseUrl}/api/ai/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.1' },
        body: JSON.stringify({ message: '' }),
      });
      assert.equal(repeat.status, 429);
    }
  );
});

test('zero-XP fresh-start streak merges, impossible calendar dates are rejected, and lists/levels merge', () => {
  const zeroXpStreak = normalizeBackupPayload(
    'default',
    {
      isFreshStart: true,
      xpEarned: 0,
      streakDays: 3,
      lastStreakDate: '2026-12-16',
      currentLevelByTrack: { jlpt: 'JLPT N4', toeic: 'TOEIC 450', hsk: 'HSK 1', topik: 'TOPIK I (1-2)' },
      savedGrammarIds: ['g-a'],
      dailyCheckins: [{ dateIso: '2026-12-16', completedMinutes: 10, reviewsCount: 4 }],
    },
    null,
    '2026-12-16T00:00:00.000Z'
  );

  // Fresh-device push preserves zero-XP streak
  const fresh = resolveUpsertProfileBackup(
    'default',
    { isFreshStart: true, xpEarned: 0, streakDays: 0, lastStreakDate: null, dailyCheckins: [] },
    zeroXpStreak
  );
  assert.equal(fresh.streakDays, 3);
  assert.equal(fresh.lastStreakDate, '2026-12-16');

  // Older active device merges instead of overwriting streak or higher level
  const merged = resolveUpsertProfileBackup(
    'default',
    {
      isFreshStart: false,
      xpEarned: 20,
      streakDays: 1,
      lastStreakDate: '2026-12-10',
      currentLevelByTrack: { jlpt: 'JLPT N5', toeic: 'TOEIC 600', hsk: 'HSK 1', topik: 'TOPIK I (1-2)' },
      savedGrammarIds: ['g-b'],
      dailyCheckins: [
        { dateIso: '2026-12-16', completedMinutes: 3, reviewsCount: 8 },
        { dateIso: '2026-12-10', completedMinutes: 5, reviewsCount: 1 },
      ],
    },
    zeroXpStreak
  );
  assert.equal(merged.streakDays, 3);
  assert.equal(merged.lastStreakDate, '2026-12-16');
  assert.equal(merged.xpEarned, 20);
  assert.equal(merged.currentLevelByTrack.jlpt, 'JLPT N4');
  assert.equal(merged.currentLevelByTrack.toeic, 'TOEIC 600');
  assert.deepEqual(merged.savedGrammarIds, ['g-a', 'g-b']);
  assert.deepEqual(merged.dailyCheckins, [
    { dateIso: '2026-12-16', completedMinutes: 10, reviewsCount: 8 },
    { dateIso: '2026-12-10', completedMinutes: 5, reviewsCount: 1 },
  ]);

  // Impossible calendar dates fall back instead of poisoning lastStreakDate
  assert.equal(
    normalizeBackupPayload('default', { lastStreakDate: '2026-13-01' }, zeroXpStreak).lastStreakDate,
    '2026-12-16'
  );
  assert.equal(normalizeBackupPayload('default', { lastStreakDate: '2026-02-29' }, null).lastStreakDate, null);
  assert.equal(normalizeBackupPayload('default', { lastStreakDate: '9999-99-99' }, null).lastStreakDate, null);
  assert.equal(normalizeBackupPayload('default', { lastStreakDate: '2024-02-29' }, null).lastStreakDate, '2024-02-29');
});

test('CORS, auth, and AI rate limit run before express.json parsing', async () => {
  await withServer(
    { API_AUTH_TOKEN: 'secret', CORS_ORIGIN: 'https://app.example.com', AI_RATE_LIMIT_PER_MIN: '1' },
    { isProduction: false },
    async (baseUrl) => {
      const unauth = await fetch(`${baseUrl}/api/import`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://app.example.com' },
        body: '{not-json',
      });
      assert.equal(unauth.status, 401);
      assert.equal(unauth.headers.get('access-control-allow-origin'), 'https://app.example.com');

      const badJson = await fetch(`${baseUrl}/api/ai/chat`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer secret',
          Origin: 'https://app.example.com',
        },
        body: '{not-json',
      });
      assert.equal(badJson.status, 400);
      assert.equal(badJson.headers.get('access-control-allow-origin'), 'https://app.example.com');

      const rateLimited = await fetch(`${baseUrl}/api/ai/chat`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer secret',
          Origin: 'https://app.example.com',
        },
        body: '{not-json',
      });
      assert.equal(rateLimited.status, 429);
      assert.equal(rateLimited.headers.get('access-control-allow-origin'), 'https://app.example.com');
    }
  );
});
