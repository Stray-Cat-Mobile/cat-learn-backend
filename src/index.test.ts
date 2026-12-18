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
  'ELEVENLABS_API_KEY',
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
  assert.equal(freshPush, existingWithExtras);
  assert.equal(freshPush.updatedAt, existingWithExtras.updatedAt);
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
      assert.match(rateLimited.headers.get('access-control-allow-headers') || '', /X-Base-Updated-At/);

      // Unauthenticated POST / and GET /api/health with malformed JSON skip express.json
      const postRoot = await fetch(`${baseUrl}/`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{not-json',
      });
      assert.equal(postRoot.status, 404);

      const getHealthStatus = await new Promise<number>((resolve, reject) => {
        const payload = '{not-json';
        const req = http.request(
          `${baseUrl}/api/health`,
          {
            method: 'GET',
            headers: {
              'Content-Type': 'application/json',
              'Content-Length': Buffer.byteLength(payload),
            },
          },
          (res) => {
            res.resume();
            resolve(res.statusCode ?? 0);
          }
        );
        req.on('error', reject);
        req.end(payload);
      });
      assert.equal(getHealthStatus, 200);
    }
  );
});

test('matching baseUpdatedAt persists deletes/downgrades, still blocks empty fresh push, and studyHistory deduplicates and caps at 100', () => {
  const existing = normalizeBackupPayload(
    'default',
    {
      isFreshStart: false,
      xpEarned: 100,
      currentLevelByTrack: { jlpt: 'JLPT N4', toeic: 'TOEIC 450', hsk: 'HSK 1', topik: 'TOPIK I (1-2)' },
      savedGrammarIds: ['jlpt-n5-wa'],
      customFlashcards: [
        { id: 'fc-1', track: 'jlpt', lang: 'ja-JP', stage: 'N5', pattern: 'A', pos: 'n', meaning: 'a', nuance: '', jp: '', en: '', isCustom: true },
      ],
      dailyCheckins: [{ dateIso: '2026-12-17', completedMinutes: 10, reviewsCount: 5 }],
      customQuizSets: [{ id: 'ios-1', track: 'jlpt', title: 'iOS Set', questions: [], createdAt: '2026-12-16T00:00:00.000Z' }],
      studyHistory: Array.from({ length: 80 }, (_, i) => ({
        id: `old-${i}`,
        track: 'jlpt' as const,
        title: `Old ${i}`,
        subtitle: '',
        dateLabel: 'Dec 16',
        xp: 10,
        kind: 'srs' as const,
      })),
    },
    null,
    '2026-12-17T00:00:00.000Z'
  );

  // Matching baseUpdatedAt keeps intentional unsave, flashcard delete, level downgrade, and check-in uncheck (while preserving omitted iOS-only fields)
  const deleted = resolveUpsertProfileBackup(
    'default',
    {
      isFreshStart: false,
      xpEarned: 100,
      currentLevelByTrack: { jlpt: 'JLPT N5', toeic: 'TOEIC 450', hsk: 'HSK 1', topik: 'TOPIK I (1-2)' },
      savedGrammarIds: [],
      customFlashcards: [],
      dailyCheckins: [],
    },
    existing,
    { baseUpdatedAt: '2026-12-17T00:00:00.000Z' },
    '2026-12-17T00:01:00.000Z'
  );
  assert.equal(deleted.currentLevelByTrack.jlpt, 'JLPT N5');
  assert.deepEqual(deleted.savedGrammarIds, []);
  assert.deepEqual(deleted.customFlashcards, []);
  assert.deepEqual(deleted.dailyCheckins, []);
  assert.equal(deleted.customQuizSets.length, 1);

  // Even with matching baseUpdatedAt, an empty fresh-start push is still blocked
  const emptyFresh = resolveUpsertProfileBackup(
    'default',
    { isFreshStart: true, xpEarned: 0, savedGrammarIds: [], customFlashcards: [], studyHistory: [] },
    existing,
    { baseUpdatedAt: '2026-12-17T00:00:00.000Z' },
    '2026-12-17T00:02:00.000Z'
  );
  assert.equal(emptyFresh.xpEarned, 100);
  assert.deepEqual(emptyFresh.savedGrammarIds, ['jlpt-n5-wa']);

  // Stale baseUpdatedAt triggers merge, deduplicates studyHistory by id (incoming wins), and caps at 100
  const incomingHistory = [
    { id: 'old-0', track: 'jlpt' as const, title: 'Updated 0', subtitle: '', dateLabel: 'Dec 17', xp: 20, kind: 'srs' as const },
    ...Array.from({ length: 49 }, (_, i) => ({
      id: `new-${i}`,
      track: 'jlpt' as const,
      title: `New ${i}`,
      subtitle: '',
      dateLabel: 'Dec 17',
      xp: 10,
      kind: 'srs' as const,
    })),
  ];
  const merged = resolveUpsertProfileBackup(
    'default',
    { isFreshStart: false, xpEarned: 120, studyHistory: incomingHistory },
    existing,
    { baseUpdatedAt: '2026-12-16T00:00:00.000Z' },
    '2026-12-17T00:03:00.000Z'
  );
  assert.equal(merged.studyHistory.length, 100);
  assert.equal(merged.studyHistory[0].id, 'old-0');
  assert.equal(merged.studyHistory[0].title, 'Updated 0');
  assert.equal(merged.studyHistory.filter((h) => h.id === 'old-0').length, 1);
  assert.equal(merged.studyHistory[50].id, 'old-1');

  // Fresh device adding a bookmark/flashcard merges into established profile without resetting learnerName
  const established = normalizeBackupPayload(
    'default',
    {
      isFreshStart: false,
      learnerName: 'Sakura',
      xpEarned: 300,
      reviewsCompletedToday: 12,
      lastStreakDate: '2026-12-18',
      streakDays: 4,
      savedGrammarIds: ['g-old'],
      readNewsIds: ['news-1'],
      practicedChars: ['あ'],
      practicedCharDetails: [{ track: 'jlpt', charKey: 'あ', strokeCount: 3, practicedAt: '2026-12-18T00:00:00.000Z' }],
      customNews: [{ id: 'cn-1', track: 'jlpt', title: 'T1', body: 'B1', level: 'N5', date: 'Dec 18', summary: '', image: '', readTime: '1m' }],
      customQuizzes: { jlpt: [{ cat: 'N5', prompt: 'Q1', en: 'e1', options: ['a', 'b', 'c', 'd'], answer: 0 }] },
      customQuizSets: [{ id: 'qs-1', track: 'jlpt', title: 'QS1', questions: [], createdAt: '2026-12-18T00:00:00.000Z' }],
      quizAttempts: [{ id: 'qa-1', track: 'jlpt', quizKey: 'daily', title: 'D1', score: 3, total: 3, pct: 100, durationSec: 30, completedAt: '2026-12-18T00:00:00.000Z' }],
      listeningProgress: [{ track: 'jlpt', episodeId: 'ep-1', comprehensionPassed: true, selectedAnswer: 1, bestShadowScore: 80, attemptsCount: 2, updatedAt: '2026-12-18T00:00:00.000Z' }],
    },
    null,
    '2026-12-18T00:00:00.000Z'
  );
  const freshBookmark = resolveUpsertProfileBackup(
    'default',
    {
      isFreshStart: true,
      learnerName: 'Kenji',
      xpEarned: 0,
      savedGrammarIds: ['g-new'],
      customFlashcards: [{ id: 'fc-new', track: 'jlpt', lang: 'ja-JP', stage: 'N5', pattern: 'B', pos: 'n', meaning: 'b', nuance: '', jp: '', en: '', isCustom: true }],
      customNews: [],
      customQuizzes: {},
      customQuizSets: [],
      quizAttempts: [],
      listeningProgress: [],
      readNewsIds: [],
      practicedChars: [],
      practicedCharDetails: [],
      reviewsCompletedToday: 0,
    },
    established,
    undefined,
    '2026-12-18T01:00:00.000Z'
  );
  assert.equal(freshBookmark.learnerName, 'Sakura');
  assert.equal(freshBookmark.xpEarned, 300);
  assert.equal(freshBookmark.reviewsCompletedToday, 12);
  assert.equal(freshBookmark.profile.reviewsCompletedToday, 12);
  assert.deepEqual(freshBookmark.savedGrammarIds, ['g-old', 'g-new']);
  assert.deepEqual(freshBookmark.customFlashcards.map((c) => c.id), ['fc-new']);
  assert.deepEqual(freshBookmark.readNewsIds, ['news-1']);
  assert.deepEqual(freshBookmark.practicedChars, ['あ']);
  assert.equal(freshBookmark.practicedCharDetails.length, 1);
  assert.equal(freshBookmark.customNews.length, 1);
  assert.equal(freshBookmark.customQuizzes.jlpt?.length, 1);
  assert.equal(freshBookmark.customQuizSets.length, 1);
  assert.equal(freshBookmark.quizAttempts.length, 1);
  assert.equal(freshBookmark.listeningProgress.length, 1);

  // Deleting the only bookmark on a 0-XP fresh-start profile succeeds when baseUpdatedAt matches
  const bookmarkOnly = normalizeBackupPayload(
    'default',
    { isFreshStart: true, xpEarned: 0, savedGrammarIds: ['g-only'] },
    null,
    '2026-12-18T00:00:00.000Z'
  );
  const removedOnly = resolveUpsertProfileBackup(
    'default',
    { isFreshStart: true, xpEarned: 0, savedGrammarIds: [] },
    bookmarkOnly,
    { baseUpdatedAt: '2026-12-18T00:00:00.000Z' },
    '2026-12-18T00:05:00.000Z'
  );
  assert.deepEqual(removedOnly.savedGrammarIds, []);
});

test('merge preserves prefs on isFreshStart:true profiles, newer custom flashcard SRS, and duplicate-key quiz/listening/char entries', () => {
  const newLearner = normalizeBackupPayload(
    'default',
    {
      isFreshStart: true,
      xpEarned: 300,
      learnerName: 'Sakura',
      darkMode: true,
      dailyXpGoal: 120,
      lastStreakDate: '2026-12-18',
      streakDays: 2,
      chatMessages: [{ id: 'm1', sender: 'user', text: 'Keep me' }],
      customFlashcards: [
        {
          id: 'fc-1',
          track: 'jlpt',
          lang: 'ja-JP',
          stage: 'N5',
          pattern: 'は',
          pos: 'p',
          meaning: 'topic',
          nuance: '',
          jp: '',
          en: '',
          isCustom: true,
          srsStageNum: 4,
          reviewsCount: 3,
          correctCount: 3,
          lastReviewedAt: '2026-12-18T12:00:00.000Z',
          dueAt: '2026-12-20T12:00:00.000Z',
        },
        {
          id: 'fc-tie',
          track: 'jlpt',
          lang: 'ja-JP',
          stage: 'N5',
          pattern: 'が',
          pos: 'p',
          meaning: 'old meaning',
          nuance: '',
          jp: '',
          en: '',
          isCustom: true,
        },
      ],
      customQuizzes: {
        jlpt: [
          { cat: 'N5', prompt: 'Q1', en: 'old', options: ['a', 'b', 'c', 'd'], answer: 0 },
          { cat: 'N5', prompt: 'Q2', en: 'keep', options: ['a', 'b', 'c', 'd'], answer: 1 },
        ],
      },
      listeningProgress: [
        {
          track: 'jlpt',
          episodeId: 'ep-1',
          comprehensionPassed: false,
          selectedAnswer: 2,
          bestShadowScore: 70,
          attemptsCount: 2,
          updatedAt: '2026-12-18T12:00:00.000Z',
        },
      ],
      practicedCharDetails: [
        {
          track: 'jlpt',
          charKey: 'あ',
          strokeCount: 3,
          practicedAt: '2026-12-18T12:00:00.000Z',
        },
      ],
    },
    null,
    '2026-12-18T12:00:00.000Z'
  );

  // Fresh device (isFreshStart: true, 0 XP, 1 bookmark) preserves settings/chat even when established profile has isFreshStart: true
  const bookmarkPush = resolveUpsertProfileBackup(
    'default',
    {
      isFreshStart: true,
      xpEarned: 0,
      learnerName: 'Kenji',
      darkMode: false,
      dailyXpGoal: 50,
      savedGrammarIds: ['g-new'],
      chatMessages: [{ id: 'welcome', sender: 'ai', text: 'Hi' }],
    },
    newLearner,
    undefined,
    '2026-12-18T12:05:00.000Z'
  );
  assert.equal(bookmarkPush.learnerName, 'Sakura');
  assert.equal(bookmarkPush.darkMode, true);
  assert.equal(bookmarkPush.dailyXpGoal, 120);
  assert.deepEqual(bookmarkPush.chatMessages, [{ id: 'm1', sender: 'user', text: 'Keep me' }]);
  assert.deepEqual(bookmarkPush.savedGrammarIds, ['g-new']);

  // Stale device conflict preserves newer flashcard SRS, lets tie keep incoming edit, and merges duplicate quiz/listening/char entries
  const staleConflict = resolveUpsertProfileBackup(
    'default',
    {
      isFreshStart: true,
      xpEarned: 150,
      customFlashcards: [
        {
          id: 'fc-1',
          track: 'jlpt',
          lang: 'ja-JP',
          stage: 'N5',
          pattern: 'は',
          pos: 'p',
          meaning: 'topic',
          nuance: '',
          jp: '',
          en: '',
          isCustom: true,
          srsStageNum: 1,
          reviewsCount: 0,
        },
        {
          id: 'fc-tie',
          track: 'jlpt',
          lang: 'ja-JP',
          stage: 'N5',
          pattern: 'が',
          pos: 'p',
          meaning: 'edited meaning',
          nuance: '',
          jp: '',
          en: '',
          isCustom: true,
        },
      ],
      customQuizzes: {
        jlpt: [
          { cat: 'N5', prompt: 'Q1', en: 'updated', options: ['a', 'b', 'c', 'd'], answer: 0 },
          { cat: 'N5', prompt: 'Q3', en: 'new', options: ['a', 'b', 'c', 'd'], answer: 2 },
        ],
      },
      listeningProgress: [
        {
          track: 'jlpt',
          episodeId: 'ep-1',
          comprehensionPassed: true,
          selectedAnswer: 0,
          bestShadowScore: 95,
          attemptsCount: 1,
          updatedAt: '2026-12-18T10:00:00.000Z',
        },
      ],
      practicedCharDetails: [
        {
          track: 'jlpt',
          charKey: 'あ',
          strokeCount: 5,
          practicedAt: '2026-12-18T09:00:00.000Z',
        },
      ],
    },
    newLearner,
    { baseUpdatedAt: '2026-12-18T10:00:00.000Z' },
    '2026-12-18T12:10:00.000Z'
  );
  const fc1 = staleConflict.customFlashcards.find((c) => c.id === 'fc-1');
  assert.equal(fc1?.srsStageNum, 4);
  assert.equal(fc1?.reviewsCount, 3);
  assert.equal(fc1?.lastReviewedAt, '2026-12-18T12:00:00.000Z');
  assert.equal(fc1?.dueAt, '2026-12-20T12:00:00.000Z');
  assert.equal(
    staleConflict.customFlashcards.find((c) => c.id === 'fc-tie')?.meaning,
    'edited meaning'
  );
  assert.deepEqual(
    staleConflict.customQuizzes.jlpt?.map((q) => q.prompt),
    ['Q1', 'Q3', 'Q2']
  );
  assert.equal(staleConflict.customQuizzes.jlpt?.[0].en, 'updated');
  assert.equal(staleConflict.listeningProgress.length, 1);
  assert.equal(staleConflict.listeningProgress[0].selectedAnswer, 2);
  assert.equal(staleConflict.listeningProgress[0].comprehensionPassed, true);
  assert.equal(staleConflict.listeningProgress[0].bestShadowScore, 95);
  assert.equal(staleConflict.listeningProgress[0].attemptsCount, 2);
  assert.equal(staleConflict.listeningProgress[0].updatedAt, '2026-12-18T12:00:00.000Z');
  assert.equal(staleConflict.practicedCharDetails.length, 1);
  assert.equal(staleConflict.practicedCharDetails[0].strokeCount, 5);
  assert.equal(staleConflict.practicedCharDetails[0].practicedAt, '2026-12-18T12:00:00.000Z');
});

test('mergeProfileBackups merges weeklyCheckins by ISO week plus chatMessages and notifications', () => {
  const wed = normalizeBackupPayload(
    'default',
    {
      isFreshStart: true,
      xpEarned: 150,
      streakDays: 3,
      lastStreakDate: '2026-12-16', // Wed (week of Mon 2026-12-14)
      weeklyCheckins: [false, true, true, false, false, false, false],
      notifications: [{ id: 'n-1', title: 'A', body: '', time: '1m', unread: false, icon: 'star' }],
      chatMessages: [
        { id: 'welcome', sender: 'ai', text: 'Hi' },
        { id: 'u-1', sender: 'user', text: 'First' },
      ],
    },
    null,
    '2026-12-16T10:00:00.000Z'
  );
  const mon = normalizeBackupPayload(
    'default',
    {
      isFreshStart: true,
      xpEarned: 50,
      streakDays: 1,
      lastStreakDate: '2026-12-14', // Mon (same week)
      weeklyCheckins: [true, false, false, false, false, false, false],
      notifications: [
        { id: 'n-1', title: 'A', body: '', time: '1m', unread: true, icon: 'star' },
        { id: 'n-2', title: 'B', body: '', time: '2m', unread: true, icon: 'bell' },
      ],
      chatMessages: [
        { id: 'welcome', sender: 'ai', text: 'Hi' },
        { id: 'u-2', sender: 'user', text: 'Second' },
      ],
    },
    null,
    '2026-12-14T10:00:00.000Z'
  );

  // Same-week conflict (Wed server, Mon incoming) and reverse (Mon server, Wed incoming) both OR all 7 slots
  const wedPlusMon = resolveUpsertProfileBackup('default', mon as unknown as Record<string, unknown>, wed, { baseUpdatedAt: '2026-12-14T00:00:00.000Z' });
  assert.deepEqual(wedPlusMon.weeklyCheckins, [true, true, true, false, false, false, false]);
  assert.deepEqual(wedPlusMon.chatMessages.map((m) => m.id), ['welcome', 'u-1', 'u-2']);
  assert.deepEqual(wedPlusMon.notifications.map((n) => n.id), ['n-1', 'n-2']);
  // Already-read notification stays read even when stale incoming sends unread: true
  assert.equal(wedPlusMon.notifications.find((n) => n.id === 'n-1')?.unread, false);
  assert.equal(wedPlusMon.notifications.find((n) => n.id === 'n-2')?.unread, true);

  const monPlusWed = resolveUpsertProfileBackup('default', wed as unknown as Record<string, unknown>, mon, { baseUpdatedAt: '2026-12-14T00:00:00.000Z' });
  assert.deepEqual(monPlusWed.weeklyCheckins, [true, true, true, false, false, false, false]);
  assert.equal(monPlusWed.notifications.find((n) => n.id === 'n-1')?.unread, false);

  // Prior-week conflict keeps the newer week's strip and lastActiveDate stays on the winning date
  const priorWeek = normalizeBackupPayload(
    'default',
    {
      isFreshStart: true,
      xpEarned: 50,
      streakDays: 2,
      reviewsCompletedToday: 0,
      lastStreakDate: '2026-12-07', // Mon of prior week
      profile: { lastActiveDate: '2026-12-07' },
      weeklyCheckins: [true, false, false, false, true, false, true],
    },
    null,
    '2026-12-07T10:00:00.000Z'
  );
  const wedWithReviews = { ...wed, reviewsCompletedToday: 12, profile: { ...wed.profile, reviewsCompletedToday: 12, lastActiveDate: '2026-12-16' } };
  const wedVsPrior = resolveUpsertProfileBackup('default', priorWeek as unknown as Record<string, unknown>, wedWithReviews, { baseUpdatedAt: '2026-12-07T00:00:00.000Z' });
  assert.deepEqual(wedVsPrior.weeklyCheckins, [false, true, true, false, false, false, false]);
  assert.equal(wedVsPrior.reviewsCompletedToday, 12);
  assert.equal(wedVsPrior.profile.lastActiveDate, '2026-12-16');

  // Active fresh device merging into legacy isFreshStart:false keeps prefs, keeps new alerts/chat, skips welcome, and advances lastActiveDate
  const legacy = normalizeBackupPayload(
    'default',
    {
      isFreshStart: false,
      learnerName: 'Legacy',
      xpEarned: 100,
      lastStreakDate: '2026-12-10',
      profile: { lastActiveDate: '2026-12-10' },
      notifications: [],
      chatMessages: [],
      dailyCheckins: [{ dateIso: '2026-12-14', completedMinutes: 10, reviewsCount: 1 }], // iOS back-filled Mon without updating lastStreakDate
      weeklyCheckins: [true, false, false, false, false, false, false],
    },
    null,
    '2026-12-10T10:00:00.000Z'
  );
  const activeFresh = resolveUpsertProfileBackup(
    'default',
    {
      isFreshStart: true,
      learnerName: 'New',
      xpEarned: 50,
      reviewsCompletedToday: 4,
      lastStreakDate: '2026-12-16',
      profile: { lastActiveDate: '2026-12-16' },
      notifications: [{ id: 'n-fresh', title: 'Streak', body: '', time: 'now', unread: true, icon: 'flame' }],
      chatMessages: [
        { id: 'welcome', sender: 'ai', text: 'Hi' },
        { id: 'u-fresh', sender: 'user', text: 'Hello' },
      ],
      dailyCheckins: [{ dateIso: '2026-12-16', completedMinutes: 5, reviewsCount: 4 }],
      weeklyCheckins: [false, false, true, false, false, false, false],
    },
    legacy,
    { baseUpdatedAt: '2026-12-09T00:00:00.000Z' },
    '2026-12-16T12:00:00.000Z'
  );
  assert.equal(activeFresh.learnerName, 'Legacy');
  assert.equal(activeFresh.profile.lastActiveDate, '2026-12-16');
  assert.equal(activeFresh.reviewsCompletedToday, 4);
  assert.deepEqual(activeFresh.notifications.map((n) => n.id), ['n-fresh']);
  assert.deepEqual(activeFresh.chatMessages.map((m) => m.id), ['u-fresh']);
  // Back-filled Monday from legacy dailyCheckins is preserved alongside Wednesday
  assert.deepEqual(activeFresh.weeklyCheckins, [true, false, true, false, false, false, false]);

  // Back-filled dailyCheckins in a strictly newer week than both lastStreakDates starts a clean week strip
  const newerBackfill = resolveUpsertProfileBackup(
    'default',
    {
      isFreshStart: false,
      xpEarned: 120,
      lastStreakDate: '2026-12-09',
      weeklyCheckins: [false, false, true, false, false, false, false],
      dailyCheckins: [],
    },
    legacy,
    { baseUpdatedAt: '2026-12-08T00:00:00.000Z' },
    '2026-12-14T12:00:00.000Z'
  );
  assert.deepEqual(newerBackfill.weeklyCheckins, [true, false, false, false, false, false, false]);

  // iOS-synced chat (no welcome) merged with Web chat does not insert welcome mid-thread,
  // and a 0-XP fresh device preserves real messages while dropping welcome and default welcome notifications
  const iosExisting = normalizeBackupPayload(
    'default',
    {
      isFreshStart: true,
      xpEarned: 200,
      lastStreakDate: '2026-12-16',
      notifications: [{ id: 'n-keep', title: 'Keep', body: '', time: '1m', unread: true, icon: 'star' }],
      chatMessages: [
        { id: 'u-1', sender: 'user', text: 'One' },
        { id: 'a-1', sender: 'ai', text: 'Reply' },
      ],
    },
    null,
    '2026-12-16T10:00:00.000Z'
  );
  const webConflict = resolveUpsertProfileBackup(
    'default',
    {
      isFreshStart: true,
      xpEarned: 100,
      lastStreakDate: '2026-12-15',
      chatMessages: [
        { id: 'welcome', sender: 'ai', text: 'Hi' },
        { id: 'u-1', sender: 'user', text: 'One' },
        { id: 'u-2', sender: 'user', text: 'Two' },
      ],
    },
    iosExisting,
    { baseUpdatedAt: '2026-12-14T00:00:00.000Z' }
  );
  assert.deepEqual(webConflict.chatMessages.map((m) => m.id), ['u-1', 'a-1', 'u-2']);

  const freshMinorWithChat = resolveUpsertProfileBackup(
    'default',
    {
      isFreshStart: true,
      xpEarned: 0,
      savedGrammarIds: ['g-1'],
      notifications: [{ id: 'n-welcome', title: 'Welcome', body: '', time: 'now', unread: true, icon: 'bell' }],
      chatMessages: [
        { id: 'welcome', sender: 'ai', text: 'Hi' },
        { id: 'u-9', sender: 'user', text: 'Question' },
      ],
    },
    iosExisting,
    undefined
  );
  assert.deepEqual(freshMinorWithChat.notifications.map((n) => n.id), ['n-keep']);
  assert.deepEqual(freshMinorWithChat.chatMessages.map((m) => m.id), ['u-1', 'a-1', 'u-9']);

  // Web omits profile: lastActiveDate follows lastStreakDate rather than drifting to server UTC date
  const staleWebSameDate = resolveUpsertProfileBackup(
    'default',
    {
      isFreshStart: true,
      xpEarned: 150,
      lastStreakDate: '2026-12-16',
      reviewsCompletedToday: 0,
      savedGrammarIds: ['g-bookmark'],
    },
    wedWithReviews,
    { baseUpdatedAt: '2026-12-15T00:00:00.000Z' },
    '2026-12-18T10:00:00.000Z'
  );
  assert.equal(staleWebSameDate.profile.lastActiveDate, '2026-12-16');
  assert.equal(staleWebSameDate.reviewsCompletedToday, 12);

  // UTC-8 evening Web push (2026-12-17 local at 2026-12-18T04:00Z) keeps 2026-12-17
  const utcMinus8Push = resolveUpsertProfileBackup(
    'default',
    {
      isFreshStart: true,
      xpEarned: 200,
      lastStreakDate: '2026-12-17',
      reviewsCompletedToday: 13,
    },
    wedWithReviews,
    { baseUpdatedAt: '2026-12-15T00:00:00.000Z' },
    '2026-12-18T04:00:00.000Z'
  );
  assert.equal(utcMinus8Push.profile.lastActiveDate, '2026-12-17');
  assert.equal(utcMinus8Push.reviewsCompletedToday, 13);

  // UTC+7 early-morning matching-base Web push (2026-12-18 local at 2026-12-17T18:00Z) keeps 2026-12-18
  const utcPlus7Push = resolveUpsertProfileBackup(
    'default',
    {
      isFreshStart: true,
      xpEarned: 220,
      lastStreakDate: '2026-12-18',
      reviewsCompletedToday: 5,
    },
    wedWithReviews,
    { baseUpdatedAt: wedWithReviews.updatedAt },
    '2026-12-17T18:00:00.000Z'
  );
  assert.equal(utcPlus7Push.profile.lastActiveDate, '2026-12-18');

  // When both lastStreakDates are null, reviewsCompletedToday stays paired with the newer lastActiveDate
  const legacyNoStreak = normalizeBackupPayload(
    'default',
    {
      isFreshStart: false,
      lastStreakDate: null,
      reviewsCompletedToday: 12,
      profile: { lastActiveDate: '2026-12-10' },
    },
    null,
    '2026-12-10T10:00:00.000Z'
  );
  const newerNullStreak = resolveUpsertProfileBackup(
    'default',
    {
      isFreshStart: true,
      lastStreakDate: null,
      reviewsCompletedToday: 0,
      savedGrammarIds: ['g-1'],
      profile: { lastActiveDate: '2026-12-18' },
    },
    legacyNoStreak,
    undefined,
    '2026-12-18T10:00:00.000Z'
  );
  assert.equal(newerNullStreak.profile.lastActiveDate, '2026-12-18');
  assert.equal(newerNullStreak.reviewsCompletedToday, 0);

  // Sole backfilled iOS past-day check-in (0 XP, null lastStreakDate) can be unchecked with matching base,
  // stays protected without matching base, and does not overwrite established prefs/notifications on a fresh device
  const soleBackfill = normalizeBackupPayload(
    'default',
    {
      isFreshStart: true,
      xpEarned: 0,
      streakDays: 0,
      lastStreakDate: null,
      dailyCheckins: [{ dateIso: '2026-12-14', completedMinutes: 10, reviewsCount: 0 }],
    },
    null,
    '2026-12-16T09:00:00.000Z'
  );
  const blockedBackfillWipe = resolveUpsertProfileBackup(
    'default',
    { isFreshStart: true, xpEarned: 0, streakDays: 0, lastStreakDate: null, dailyCheckins: [] },
    soleBackfill,
    undefined,
    '2026-12-16T09:05:00.000Z'
  );
  assert.equal(blockedBackfillWipe, soleBackfill);

  const uncheckedBackfill = resolveUpsertProfileBackup(
    'default',
    { isFreshStart: true, xpEarned: 0, streakDays: 0, lastStreakDate: null, dailyCheckins: [] },
    soleBackfill,
    { baseUpdatedAt: soleBackfill.updatedAt },
    '2026-12-16T09:10:00.000Z'
  );
  assert.deepEqual(uncheckedBackfill.dailyCheckins, []);

  const established = normalizeBackupPayload(
    'default',
    {
      isFreshStart: true,
      xpEarned: 300,
      learnerName: 'Sakura',
      darkMode: true,
      lastStreakDate: '2026-12-16',
      notifications: [{ id: 'n-keep', title: 'Keep', body: '', time: '1m', unread: true, icon: 'star' }],
    },
    null,
    '2026-12-16T10:00:00.000Z'
  );
  const freshBackfillMerge = resolveUpsertProfileBackup(
    'default',
    {
      isFreshStart: true,
      xpEarned: 0,
      learnerName: 'Kenji',
      darkMode: false,
      lastStreakDate: null,
      dailyCheckins: [{ dateIso: '2026-12-14', completedMinutes: 10, reviewsCount: 0 }],
      notifications: [{ id: 'n-welcome', title: 'Welcome', body: '', time: 'now', unread: true, icon: 'bell' }],
    },
    established,
    undefined,
    '2026-12-16T10:05:00.000Z'
  );
  assert.equal(freshBackfillMerge.learnerName, 'Sakura');
  assert.equal(freshBackfillMerge.darkMode, true);
  assert.deepEqual(freshBackfillMerge.notifications.map((n) => n.id), ['n-keep']);
  assert.deepEqual(freshBackfillMerge.dailyCheckins.map((c) => c.dateIso), ['2026-12-14']);
});

test('non-welcome chatMessages count as profile data without overriding established prefs', () => {
  const chatOnly = normalizeBackupPayload(
    'default',
    {
      isFreshStart: true,
      xpEarned: 0,
      chatMessages: [
        { id: 'welcome', sender: 'AI', text: 'Hi', isUser: false },
        { id: 'u-1', sender: 'You', text: 'Explain は vs が', isUser: true },
      ],
    },
    null,
    '2026-12-17T08:00:00.000Z'
  );

  // Stale empty fresh push does not wipe saved chat messages
  const staleWipe = resolveUpsertProfileBackup(
    'default',
    { isFreshStart: true, xpEarned: 0, chatMessages: [{ id: 'welcome', sender: 'AI', text: 'Hi', isUser: false }] },
    chatOnly,
    undefined,
    '2026-12-17T08:05:00.000Z'
  );
  assert.equal(staleWipe, chatOnly);

  // Matching-base clear succeeds when there is no core progress
  const cleared = resolveUpsertProfileBackup(
    'default',
    { isFreshStart: true, xpEarned: 0, chatMessages: [{ id: 'welcome', sender: 'AI', text: 'Hi', isUser: false }] },
    chatOnly,
    { baseUpdatedAt: chatOnly.updatedAt },
    '2026-12-17T08:10:00.000Z'
  );
  assert.deepEqual(cleared.chatMessages.map((m) => m.id), ['welcome']);

  // Fresh-device chat-only push merges into 300-XP profile while preserving learnerName and notifications
  const established = normalizeBackupPayload(
    'default',
    {
      isFreshStart: false,
      xpEarned: 300,
      learnerName: 'Sakura',
      darkMode: true,
      notifications: [{ id: 'n-keep', title: 'Keep', body: '', time: '1m', unread: true, icon: 'star' }],
    },
    null,
    '2026-12-17T09:00:00.000Z'
  );
  const merged = resolveUpsertProfileBackup(
    'default',
    {
      isFreshStart: true,
      xpEarned: 0,
      learnerName: 'Kenji',
      darkMode: false,
      chatMessages: [
        { id: 'welcome', sender: 'AI', text: 'Hi', isUser: false },
        { id: 'u-2', sender: 'You', text: 'What is てしまう?', isUser: true },
      ],
      notifications: [{ id: 'n-fresh', title: 'Fresh', body: '', time: 'now', unread: true, icon: 'bell' }],
    },
    established,
    undefined,
    '2026-12-17T09:05:00.000Z'
  );
  assert.equal(merged.xpEarned, 300);
  assert.equal(merged.learnerName, 'Sakura');
  assert.equal(merged.darkMode, true);
  assert.deepEqual(merged.notifications.map((n) => n.id), ['n-keep']);
  assert.ok(merged.chatMessages.some((m) => m.id === 'u-2'));
});

test('lastActiveDate preserves base.profile.lastActiveDate when lastStreakDate is null', () => {
  // UTC+7 matching-base push omitting profile.lastActiveDate does not regress to earlier UTC date
  const utcPlus7Existing = normalizeBackupPayload(
    'default',
    { isFreshStart: false, lastStreakDate: null, reviewsCompletedToday: 3, profile: { lastActiveDate: '2026-12-18' } },
    null,
    '2026-12-17T17:30:00.000Z'
  );
  const utcPlus7Push = resolveUpsertProfileBackup(
    'default',
    { isFreshStart: false, lastStreakDate: null, reviewsCompletedToday: 5 },
    utcPlus7Existing,
    { baseUpdatedAt: utcPlus7Existing.updatedAt },
    '2026-12-17T18:00:00.000Z'
  );
  assert.equal(utcPlus7Push.profile.lastActiveDate, '2026-12-18');
  assert.equal(utcPlus7Push.reviewsCompletedToday, 5);

  // UTC-8 conflict push omitting profile.lastActiveDate preserves 2026-12-17 and reviewsCompletedToday: 12
  const utcMinus8Existing = normalizeBackupPayload(
    'default',
    { isFreshStart: false, lastStreakDate: null, reviewsCompletedToday: 12, profile: { lastActiveDate: '2026-12-17' } },
    null,
    '2026-12-18T01:00:00.000Z'
  );
  const utcMinus8Conflict = resolveUpsertProfileBackup(
    'default',
    { isFreshStart: true, lastStreakDate: null, reviewsCompletedToday: 0, savedGrammarIds: ['g-1'] },
    utcMinus8Existing,
    undefined,
    '2026-12-18T02:00:00.000Z'
  );
  assert.equal(utcMinus8Conflict.profile.lastActiveDate, '2026-12-17');
  assert.equal(utcMinus8Conflict.reviewsCompletedToday, 12);
});

test('/api/ai/* and /api/tts/elevenlabs validate inputs, cap lengths, and share rate limiting', async () => {
  await withServer({ AI_RATE_LIMIT_PER_MIN: '50' }, { isProduction: false }, async (baseUrl) => {
    const post = (p: string, body: unknown) =>
      fetch(`${baseUrl}${p}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });

    // /api/ai/chat validation
    assert.equal((await post('/api/ai/chat', [])).status, 400);
    assert.equal((await post('/api/ai/chat', { message: 123 })).status, 400);
    assert.equal((await post('/api/ai/chat', { message: 'a'.repeat(8001) })).status, 400);
    assert.equal((await post('/api/ai/chat', { message: 'hi', history: 'bad' })).status, 400);
    assert.equal((await post('/api/ai/chat', { message: 'hi', apiKey: 42 })).status, 400);
    assert.equal((await post('/api/ai/chat', { message: 'hi', model: 42 })).status, 400);
    assert.equal((await post('/api/ai/chat', { message: 'hi', translationLang: 'x'.repeat(101) })).status, 400);
    // Malformed history entries (null/non-string text) and prototype track names do not crash; reaches 503 missing key
    const safeHistory = await post('/api/ai/chat', {
      message: 'hi',
      track: 'constructor',
      history: [null, { sender: 'user', text: 99 }, { sender: 'user', text: 'ok' }],
    });
    assert.equal(safeHistory.status, 503);

    // /api/ai/generate validation
    assert.equal((await post('/api/ai/generate', [])).status, 400);
    assert.equal((await post('/api/ai/generate', { type: 'invalid' })).status, 400);
    assert.equal((await post('/api/ai/generate', { level: 5 })).status, 400);
    assert.equal((await post('/api/ai/generate', { level: 'N'.repeat(101) })).status, 400);
    assert.equal((await post('/api/ai/generate', { topic: 'T'.repeat(501) })).status, 400);
    assert.equal((await post('/api/ai/generate', { apiKey: {} })).status, 400);
    assert.equal((await post('/api/ai/generate', { type: 'quiz' })).status, 503);

    // /api/tts/elevenlabs validation
    assert.equal((await post('/api/tts/elevenlabs', [])).status, 400);
    assert.equal((await post('/api/tts/elevenlabs', { text: 123 })).status, 400);
    assert.equal((await post('/api/tts/elevenlabs', { text: 'a'.repeat(5001) })).status, 400);
    assert.equal((await post('/api/tts/elevenlabs', { text: 'hi', voiceId: '../foo' })).status, 400);
    assert.equal((await post('/api/tts/elevenlabs', { text: 'hi', voiceId: 'v'.repeat(129) })).status, 400);
    assert.equal((await post('/api/tts/elevenlabs', { text: 'hi', model: 'm'.repeat(101) })).status, 400);
    assert.equal((await post('/api/tts/elevenlabs', { text: 'hi', apiKey: 99 })).status, 400);
    assert.equal((await post('/api/tts/elevenlabs', { text: 'hi' })).status, 400);
  });

  // /api/tts shares the same per-IP bucket as /api/ai
  await withServer({ AI_RATE_LIMIT_PER_MIN: '1' }, { isProduction: false }, async (baseUrl) => {
    const first = await fetch(`${baseUrl}/api/ai/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: '' }),
    });
    assert.equal(first.status, 400);
    const second = await fetch(`${baseUrl}/api/tts/elevenlabs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: '' }),
    });
    assert.equal(second.status, 429);
  });
});

test('/api/tts/elevenlabs and /api/ai/* handle size caps, timeouts, and malformed AI JSON', async () => {
  const originalFetch = globalThis.fetch;
  let upstreamHandler: (url: string, init?: RequestInit) => Promise<Response> | Response = () => {
    throw new Error('Unexpected upstream fetch');
  };
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (url.startsWith('http://127.0.0.1:')) {
      return originalFetch(input, init);
    }
    return upstreamHandler(url, init);
  }) as typeof fetch;

  try {
    await withServer(
      { AI_RATE_LIMIT_PER_MIN: '50', GEMINI_API_KEY: 'test-gemini-key' },
      { isProduction: false },
      async (baseUrl) => {
        const post = (p: string, body: unknown) =>
          fetch(`${baseUrl}${p}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
          });

        // TTS 200 within 10 MB returns audio/mpeg
        upstreamHandler = (_url, init) => {
          assert.ok(init?.signal, 'Expected AbortSignal on TTS fetch');
          return new Response(Uint8Array.from([1, 2, 3, 4]), {
            status: 200,
            headers: { 'Content-Type': 'audio/mpeg' },
          });
        };
        const ttsOk = await post('/api/tts/elevenlabs', { text: 'hello', apiKey: 'tts-key' });
        assert.equal(ttsOk.status, 200);
        assert.equal(ttsOk.headers.get('content-type'), 'audio/mpeg');
        assert.deepEqual(Buffer.from(await ttsOk.arrayBuffer()), Buffer.from([1, 2, 3, 4]));

        // TTS 502 on oversized Content-Length cancels stream without draining it
        let declaredCancelled = false;
        upstreamHandler = () => {
          const stream = new ReadableStream<Uint8Array>({
            cancel() {
              declaredCancelled = true;
            },
          });
          return new Response(stream, {
            status: 200,
            headers: { 'Content-Length': String(10 * 1024 * 1024 + 1) },
          });
        };
        const ttsTooBigHeader = await post('/api/tts/elevenlabs', { text: 'hello', apiKey: 'tts-key' });
        assert.equal(ttsTooBigHeader.status, 502);
        assert.equal(declaredCancelled, true);

        // TTS 502 on streamed overflow without Content-Length cancels stream early
        let chunkCancelled = false;
        let chunksEmitted = 0;
        upstreamHandler = () => {
          const chunk = new Uint8Array(2 * 1024 * 1024);
          const stream = new ReadableStream<Uint8Array>({
            pull(controller) {
              chunksEmitted += 1;
              controller.enqueue(chunk);
            },
            cancel() {
              chunkCancelled = true;
            },
          }, { highWaterMark: 0 });
          return new Response(stream, { status: 200 });
        };
        const ttsTooBigStream = await post('/api/tts/elevenlabs', { text: 'hello', apiKey: 'tts-key' });
        assert.equal(ttsTooBigStream.status, 502);
        assert.equal(chunkCancelled, true);
        assert.equal(chunksEmitted, 6);

        // TTS non-2xx with oversized error body cancels stream and falls back cleanly
        let errCancelled = false;
        upstreamHandler = () => {
          const stream = new ReadableStream<Uint8Array>({
            cancel() {
              errCancelled = true;
            },
          });
          return new Response(stream, {
            status: 502,
            headers: { 'Content-Length': String(128 * 1024) },
          });
        };
        const ttsHugeErr = await post('/api/tts/elevenlabs', { text: 'hello', apiKey: 'tts-key' });
        assert.equal(ttsHugeErr.status, 502);
        assert.equal(errCancelled, true);
        assert.deepEqual(await ttsHugeErr.json(), { error: 'ElevenLabs TTS error' });

        // TTS 504 on TimeoutError
        upstreamHandler = () => {
          throw new DOMException('timed out', 'TimeoutError');
        };
        const ttsTimeout = await post('/api/tts/elevenlabs', { text: 'hello', apiKey: 'tts-key' });
        assert.equal(ttsTimeout.status, 504);

        // /api/ai/chat 504 on AbortError (and receives abort signal)
        upstreamHandler = (_url, init) => {
          assert.ok(init?.signal, 'Expected AbortSignal on Gemini fetch');
          throw new DOMException('aborted', 'AbortError');
        };
        const chatTimeout = await post('/api/ai/chat', { message: 'hello' });
        assert.equal(chatTimeout.status, 504);

        // /api/ai/generate 502 when Gemini returns invalid JSON text
        upstreamHandler = () =>
          new Response(
            JSON.stringify({
              candidates: [{ content: { parts: [{ text: '{bad' }] } }],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        const genBadJson = await post('/api/ai/generate', { type: 'flashcards' });
        assert.equal(genBadJson.status, 502);
      }
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});
