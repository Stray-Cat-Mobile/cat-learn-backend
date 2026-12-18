import 'dotenv/config';
import express from 'express';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { GoogleGenAI, Type } from '@google/genai';
import {
  MongoDisconnectedError,
  ProfileConflictError,
  closeMongo,
  connectMongo,
  getCurriculumBundle,
  getMongoHealth,
  getOrCreateProfileBootstrap,
  isPlainObject,
  syncCurriculumBundle,
  upsertGrammarPointInCurriculum,
  upsertProfileBackup,
} from './mongo.js';

const __filename = fileURLToPath(import.meta.url);

const BASE_GEMINI_MODELS = [
  'gemini-2.5-flash',
  'gemini-2.5-pro',
  'gemini-2.0-flash',
  'gemini-2.5-flash-lite',
] as const;

function resolveAllowedOrigin(requestOrigin: string | undefined): string | null {
  const configured = (process.env.CORS_ORIGIN || '*').trim();
  if (!configured || configured === '*') {
    return '*';
  }
  const allowList = configured
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);
  return requestOrigin && allowList.includes(requestOrigin) ? requestOrigin : null;
}

const AI_TIMEOUT_MS = 30_000;
const TTS_TIMEOUT_MS = 20_000;
const MAX_TTS_AUDIO_BYTES = 10 * 1024 * 1024;
const MAX_TTS_ERROR_BYTES = 64 * 1024;
const VOICE_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;

function isTimeoutError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const name = (err as { name?: unknown }).name;
  return name === 'TimeoutError' || name === 'AbortError';
}

function isOptionalString(value: unknown): value is string | undefined {
  return value === undefined || typeof value === 'string';
}

async function readBoundedBuffer(res: globalThis.Response, maxBytes: number): Promise<Buffer | null> {
  const rawLength = res.headers.get('content-length');
  if (rawLength !== null) {
    const declared = Number(rawLength);
    if (Number.isFinite(declared) && declared > maxBytes) {
      await res.body?.cancel().catch(() => {});
      return null;
    }
  }
  if (!res.body) {
    const buf = Buffer.from(await res.arrayBuffer());
    return buf.byteLength > maxBytes ? null : buf;
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, total);
}

function resolveGeminiModel(requestedModel?: unknown): string | null {
  if (requestedModel !== undefined && typeof requestedModel !== 'string') {
    return null;
  }
  const envModel = (process.env.GEMINI_MODEL || '').trim();
  const trimmed = typeof requestedModel === 'string' ? requestedModel.trim() : '';
  if (!trimmed) {
    return envModel || 'gemini-2.5-flash';
  }
  const allowed = new Set<string>(BASE_GEMINI_MODELS);
  if (envModel) {
    allowed.add(envModel);
  }
  return allowed.has(trimmed) ? trimmed : null;
}

function isAuthRequired(isProduction: boolean): boolean {
  const token = (process.env.API_AUTH_TOKEN || '').trim();
  const allowUnauth = (process.env.ALLOW_UNAUTHENTICATED_API || '').trim().toLowerCase() === 'true';
  return Boolean(token || (isProduction && !allowUnauth));
}

function getGeminiClient(overrideKey?: unknown): GoogleGenAI {
  const apiKey =
    (typeof overrideKey === 'string' ? overrideKey.trim() : '') ||
    (process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey) {
    throw new Error(
      'GEMINI_API_KEY is not configured on the backend server. Set GEMINI_API_KEY in .env or add a key in app Settings.'
    );
  }
  return new GoogleGenAI({ apiKey });
}

const TRACK_LABELS: Record<string, string> = {
  jlpt: 'Japanese (JLPT)',
  toeic: 'English (TOEIC Business)',
  hsk: 'Mandarin Chinese (HSK)',
  topik: 'Korean (TOPIK)',
};

export interface CreateAppOptions {
  isProduction?: boolean;
}

function parseTrustProxyConfig(raw: string | undefined): {
  hops: number | false;
  trustCloudflare: boolean;
} {
  const cleaned = (raw || '').trim().toLowerCase();
  if (!cleaned || cleaned === 'false' || cleaned === '0') {
    return { hops: false, trustCloudflare: false };
  }
  if (cleaned === 'cloudflare') {
    return { hops: 1, trustCloudflare: true };
  }
  if (cleaned === 'true') {
    return { hops: 1, trustCloudflare: false };
  }
  const parsed = Number(cleaned);
  if (Number.isInteger(parsed) && parsed > 0) {
    return { hops: parsed, trustCloudflare: false };
  }
  return { hops: false, trustCloudflare: false };
}

export function createApp(options: CreateAppOptions = {}) {
  const isProduction = options.isProduction ?? process.env.NODE_ENV === 'production';
  const proxyConfig = parseTrustProxyConfig(process.env.TRUST_PROXY);
  const app = express();
  if (proxyConfig.hops !== false) {
    app.set('trust proxy', proxyConfig.hops);
  }
  const aiRateBuckets = new Map<string, { count: number; resetAt: number }>();

  app.use((req, res, next) => {
    const allowedOrigin = resolveAllowedOrigin(req.header('Origin'));
    if (allowedOrigin !== null) {
      res.setHeader('Access-Control-Allow-Origin', allowedOrigin);
    }
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Profile-Id, X-Sync-Replace, X-Base-Updated-At, Authorization');
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  app.use('/api', (req, res, next) => {
    if (req.method === 'GET' && (req.path === '/health' || req.path === '/health/')) {
      next();
      return;
    }
    const token = (process.env.API_AUTH_TOKEN || '').trim();
    const allowUnauth = (process.env.ALLOW_UNAUTHENTICATED_API || '').trim().toLowerCase() === 'true';
    if (token) {
      const authHeader = (req.header('Authorization') || '').trim();
      const match = /^Bearer\s+(.+)$/i.exec(authHeader);
      const provided = match ? match[1].trim() : '';
      const expectedBuf = Buffer.from(token, 'utf8');
      const providedBuf = Buffer.from(provided, 'utf8');
      if (expectedBuf.length !== providedBuf.length || !crypto.timingSafeEqual(expectedBuf, providedBuf)) {
        res.status(401).json({ error: 'Unauthorized' });
        return;
      }
    } else if (isProduction && !allowUnauth) {
      res.status(503).json({ error: 'API_AUTH_TOKEN is not configured on the server.' });
      return;
    }
    next();
  });

  app.use(['/api/ai', '/api/tts'], (req, res, next) => {
    const limit = Math.max(1, Math.floor(Number(process.env.AI_RATE_LIMIT_PER_MIN) || 30));
    const cfIp = proxyConfig.trustCloudflare ? (req.header('cf-connecting-ip') || '').trim() : '';
    const key = cfIp || req.ip || req.socket.remoteAddress || 'unknown';
    const now = Date.now();
    if (aiRateBuckets.size > 500) {
      for (const [k, entry] of aiRateBuckets) {
        if (entry.resetAt <= now) {
          aiRateBuckets.delete(k);
        }
      }
      while (aiRateBuckets.size >= 1000) {
        const oldestKey = aiRateBuckets.keys().next().value;
        if (oldestKey === undefined) break;
        aiRateBuckets.delete(oldestKey);
      }
    }
    let bucket = aiRateBuckets.get(key);
    if (!bucket || bucket.resetAt <= now) {
      aiRateBuckets.delete(key);
      bucket = { count: 0, resetAt: now + 60_000 };
      aiRateBuckets.set(key, bucket);
    }
    if (bucket.count >= limit) {
      const retryAfter = Math.max(1, Math.ceil((bucket.resetAt - now) / 1000));
      res.setHeader('Retry-After', String(retryAfter));
      res.status(429).json({ error: 'Too many AI requests. Please wait a minute.' });
      return;
    }
    bucket.count += 1;
    next();
  });

  app.get('/', (_req, res) => {
    res.json({
      service: 'cat-learn-backend',
      status: 'ok',
      geminiConfigured: Boolean(process.env.GEMINI_API_KEY?.trim()),
      geminiModel: (process.env.GEMINI_MODEL || '').trim() || 'gemini-2.5-flash',
      endpoints: [
        'GET /api/health',
        'GET /api/curriculum',
        'PUT /api/curriculum/grammar/:id',
        'POST /api/curriculum/sync',
        'GET /api/bootstrap',
        'POST /api/import',
        'POST /api/ai/chat',
        'POST /api/ai/generate',
        'POST /api/tts/elevenlabs',
      ],
    });
  });

  app.get('/api/health', async (_req, res) => {
    const health = await getMongoHealth();
    res.json({
      ...health,
      geminiConfigured: Boolean(process.env.GEMINI_API_KEY?.trim()),
      elevenLabsConfigured: Boolean(process.env.ELEVENLABS_API_KEY?.trim()),
      authRequired: isAuthRequired(isProduction),
    });
  });

  app.use('/api', express.json({ limit: '5mb' }));

  app.get('/api/bootstrap', async (req, res) => {
    try {
      const profileId = req.header('X-Profile-Id');
      const payload = await getOrCreateProfileBootstrap(profileId);
      res.json(payload);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to load profile bootstrap.';
      const status = err instanceof MongoDisconnectedError ? 503 : 500;
      res.status(status).json({ error: msg });
    }
  });

  app.post('/api/import', async (req, res) => {
    try {
      if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
        res.status(400).json({ error: 'Invalid ProgressBackupPayload JSON body.' });
        return;
      }
      const profileId = req.header('X-Profile-Id');
      const replace = req.header('X-Sync-Replace')?.trim().toLowerCase() === 'true';
      const baseUpdatedAt = req.header('X-Base-Updated-At')?.trim() || undefined;
      const saved = await upsertProfileBackup(profileId, req.body as Record<string, unknown>, {
        replace,
        baseUpdatedAt,
      });
      res.json({ imported: true, bootstrap: saved });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to import profile backup.';
      const status =
        err instanceof MongoDisconnectedError
          ? 503
          : err instanceof ProfileConflictError
            ? 409
            : 500;
      res.status(status).json({ error: msg });
    }
  });

  app.get('/api/curriculum', async (_req, res) => {
    try {
      const bundle = await getCurriculumBundle();
      res.json(bundle);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to load curriculum.';
      res.status(500).json({ error: msg });
    }
  });

  app.put('/api/curriculum/grammar/:id', async (req, res) => {
    try {
      const grammarId = (req.params.id || '').trim();
      if (!grammarId) {
        res.status(400).json({ error: 'Grammar id is required.' });
        return;
      }
      if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
        res.status(400).json({ error: 'Invalid grammar update payload.' });
        return;
      }
      const result = await upsertGrammarPointInCurriculum(
        grammarId,
        req.body as Record<string, unknown>
      );
      res.json({ ok: true, ...result });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to update grammar point.';
      const status = err instanceof MongoDisconnectedError
        ? 503
        : msg.toLowerCase().includes('required')
          ? 400
          : 500;
      res.status(status).json({ error: msg });
    }
  });

  app.post('/api/curriculum/sync', async (req, res) => {
    try {
      if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
        res.status(400).json({ error: 'Invalid curriculum sync payload.' });
        return;
      }
      const curriculum = await syncCurriculumBundle(req.body as Record<string, unknown>);
      res.json({ ok: true, curriculum });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to sync curriculum.';
      const status = err instanceof MongoDisconnectedError ? 503 : 500;
      res.status(status).json({ error: msg });
    }
  });

  app.post('/api/ai/chat', async (req, res) => {
    try {
      if (!isPlainObject(req.body)) {
        res.status(400).json({ error: 'Invalid JSON request body.' });
        return;
      }
      const body = req.body;
      const modelName = resolveGeminiModel(body.model);
      if (!modelName) {
        res.status(400).json({ error: 'Unsupported Gemini model.' });
        return;
      }
      if (!isOptionalString(body.apiKey)) {
        res.status(400).json({ error: 'apiKey must be a string.' });
        return;
      }
      if (!isOptionalString(body.track) || !isOptionalString(body.translationLang)) {
        res.status(400).json({ error: 'track and translationLang must be strings.' });
        return;
      }
      if (typeof body.message !== 'string') {
        res.status(400).json({ error: 'Please enter a question for the AI tutor.' });
        return;
      }
      const message = body.message.trim();
      if (!message) {
        res.status(400).json({ error: 'Please enter a question for the AI tutor.' });
        return;
      }
      if (message.length > 8000) {
        res.status(400).json({ error: 'Message exceeds maximum length of 8000 characters.' });
        return;
      }
      if (body.history !== undefined && !Array.isArray(body.history)) {
        res.status(400).json({ error: 'History must be an array.' });
        return;
      }

      const track = body.track && Object.hasOwn(TRACK_LABELS, body.track) ? body.track : 'jlpt';
      const trackName = TRACK_LABELS[track];
      const transLang = body.translationLang?.trim() || 'English';
      if (transLang.length > 100) {
        res.status(400).json({ error: 'translationLang exceeds maximum length.' });
        return;
      }

      const recentHistory = (Array.isArray(body.history) ? body.history : [])
        .filter((m): m is Record<string, unknown> => isPlainObject(m) && typeof m.text === 'string')
        .slice(-6)
        .map((m) => `${m.sender === 'user' ? 'Learner' : 'Tutor'}: ${(m.text as string).slice(0, 4000)}`)
        .join('\n');

      const ai = getGeminiClient(body.apiKey);

      const prompt = recentHistory
        ? `Recent conversation:\n${recentHistory}\n\nLearner's new question: ${message}`
        : message;

      const response = await ai.models.generateContent({
        model: modelName,
        contents: prompt,
        config: {
          abortSignal: AbortSignal.timeout(AI_TIMEOUT_MS),
          systemInstruction: `You are Cat-learn AI, a warm, concise, expert ${trackName} grammar and vocabulary tutor. Explain nuances clearly, provide 2-3 natural example sentences with ${transLang} translations and readings where helpful, and keep formatting clean and easy to scan on mobile and desktop.`,
        },
      });

      res.json({
        reply:
          response.text ||
          'I could not generate an explanation. Please try rephrasing your question.',
      });
    } catch (err) {
      if (isTimeoutError(err)) {
        res.status(504).json({ error: 'AI service request timed out.' });
        return;
      }
      const msg = err instanceof Error ? err.message : 'Unexpected server error';
      const status = msg.includes('not configured') ? 503 : 500;
      res.status(status).json({ error: msg });
    }
  });

  app.post('/api/ai/generate', async (req, res) => {
    try {
      if (!isPlainObject(req.body)) {
        res.status(400).json({ error: 'Invalid JSON request body.' });
        return;
      }
      const body = req.body;

      const modelName = resolveGeminiModel(body.model);
      if (!modelName) {
        res.status(400).json({ error: 'Unsupported Gemini model.' });
        return;
      }
      if (
        !isOptionalString(body.apiKey) ||
        !isOptionalString(body.track) ||
        !isOptionalString(body.level) ||
        !isOptionalString(body.topic) ||
        !isOptionalString(body.translationLang)
      ) {
        res.status(400).json({ error: 'Invalid parameter type.' });
        return;
      }
      if (
        body.type !== undefined &&
        body.type !== 'flashcards' &&
        body.type !== 'quiz' &&
        body.type !== 'news'
      ) {
        res.status(400).json({ error: 'Invalid generation type.' });
        return;
      }

      const track = body.track && Object.hasOwn(TRACK_LABELS, body.track) ? body.track : 'jlpt';
      const trackName = TRACK_LABELS[track];
      const type = body.type || 'flashcards';
      const level = body.level?.trim() || 'JLPT N5';
      const topic = body.topic?.trim() || 'Daily Life & Work';
      const transLang = body.translationLang?.trim() || 'English';
      if (level.length > 100 || topic.length > 500 || transLang.length > 100) {
        res.status(400).json({ error: 'Input exceeds maximum length.' });
        return;
      }

      const ai = getGeminiClient(body.apiKey);

      if (type === 'flashcards') {
        const response = await ai.models.generateContent({
          model: modelName,
          contents: `Generate 3 high-yield ${trackName} study flashcards at level "${level}" about topic "${topic}". Provide meanings and translations in ${transLang}.`,
          config: {
            abortSignal: AbortSignal.timeout(AI_TIMEOUT_MS),
            systemInstruction: `You create concise, accurate ${trackName} grammar/vocabulary flashcards. Return valid JSON matching the schema.`,
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                cards: {
                  type: Type.ARRAY,
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      pattern: { type: Type.STRING, description: 'Target grammar pattern or word' },
                      pos: { type: Type.STRING, description: 'Part of speech or formation rule' },
                      meaning: { type: Type.STRING, description: `Concise meaning in ${transLang}` },
                      nuance: { type: Type.STRING, description: `Usage nuance in ${transLang}` },
                      example: {
                        type: Type.STRING,
                        description: 'Natural example sentence in the target language',
                      },
                      exampleTranslation: {
                        type: Type.STRING,
                        description: `Translation of the example in ${transLang}`,
                      },
                    },
                    required: [
                      'pattern',
                      'pos',
                      'meaning',
                      'nuance',
                      'example',
                      'exampleTranslation',
                    ],
                  },
                },
              },
              required: ['cards'],
            },
          },
        });
        const parsed = JSON.parse((response.text ?? '{"cards":[]}').trim());
        res.json({ type, level, topic, data: parsed });
        return;
      }

      if (type === 'quiz') {
        const response = await ai.models.generateContent({
          model: modelName,
          contents: `Generate 3 multiple-choice ${trackName} mini-test questions at level "${level}" on topic "${topic}". Include a fill-in-the-blank prompt, ${transLang} hint, and 4 options with 1 correct answer index (0-3).`,
          config: {
            abortSignal: AbortSignal.timeout(AI_TIMEOUT_MS),
            systemInstruction: `You create accurate ${trackName} exam-style multiple choice questions. Return valid JSON matching the schema.`,
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                questions: {
                  type: Type.ARRAY,
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      cat: { type: Type.STRING, description: 'Short category label' },
                      prompt: {
                        type: Type.STRING,
                        description: 'Sentence with blank （　　） or _______',
                      },
                      en: { type: Type.STRING, description: `Translation or hint in ${transLang}` },
                      options: {
                        type: Type.ARRAY,
                        items: { type: Type.STRING },
                        description: 'Exactly 4 answer choices',
                      },
                      answer: {
                        type: Type.INTEGER,
                        description: '0-based index of the correct option',
                      },
                    },
                    required: ['cat', 'prompt', 'en', 'options', 'answer'],
                  },
                },
              },
              required: ['questions'],
            },
          },
        });
        const parsed = JSON.parse((response.text ?? '{"questions":[]}').trim());
        res.json({ type, level, topic, data: parsed });
        return;
      }

      // Daily News article
      const response = await ai.models.generateContent({
        model: modelName,
        contents: `Write a short graded news article in ${trackName} at level "${level}" about "${topic}". Include 2 short paragraphs, a ${transLang} translation, and 2 key highlighted words/grammar points with readings and meanings.`,
        config: {
          abortSignal: AbortSignal.timeout(AI_TIMEOUT_MS),
          systemInstruction: `You are a graded news editor for ${trackName} learners. Return valid JSON matching the schema.`,
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              title: { type: Type.STRING, description: 'Article headline in target language' },
              paragraphs: {
                type: Type.ARRAY,
                items: { type: Type.STRING },
                description: '2 short, natural graded paragraphs',
              },
              translation: { type: Type.STRING, description: `Full ${transLang} translation` },
              highlights: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    word: { type: Type.STRING },
                    reading: { type: Type.STRING },
                    meaning: { type: Type.STRING },
                  },
                  required: ['word', 'reading', 'meaning'],
                },
              },
            },
            required: ['title', 'paragraphs', 'translation', 'highlights'],
          },
        },
      });
      const parsed = JSON.parse((response.text ?? '{}').trim());
      res.json({ type, level, topic, data: parsed });
    } catch (err) {
      if (isTimeoutError(err)) {
        res.status(504).json({ error: 'AI service request timed out.' });
        return;
      }
      if (err instanceof SyntaxError) {
        res.status(502).json({ error: 'Invalid JSON returned by AI service.' });
        return;
      }
      const msg = err instanceof Error ? err.message : 'Unexpected server error';
      const status = msg.includes('not configured') ? 503 : 500;
      res.status(status).json({ error: msg });
    }
  });

  app.post('/api/tts/elevenlabs', async (req, res) => {
    try {
      if (!isPlainObject(req.body)) {
        res.status(400).json({ error: 'Invalid JSON request body.' });
        return;
      }
      const body = req.body;
      if (
        !isOptionalString(body.text) ||
        !isOptionalString(body.apiKey) ||
        !isOptionalString(body.voiceId) ||
        !isOptionalString(body.model)
      ) {
        res.status(400).json({ error: 'Invalid parameter type.' });
        return;
      }
      const text = (body.text ?? '').trim();
      const apiKey = (body.apiKey ?? '').trim() || (process.env.ELEVENLABS_API_KEY || '').trim();
      const voiceId = (body.voiceId ?? '').trim() || 'EXAVITQu4vr4xnSDxMaL';
      const model = (body.model ?? '').trim() || 'eleven_multilingual_v2';

      if (!text) {
        res.status(400).json({ error: 'Text is required.' });
        return;
      }
      if (text.length > 5000) {
        res.status(400).json({ error: 'Text exceeds maximum length of 5000 characters.' });
        return;
      }
      if (!VOICE_ID_RE.test(voiceId)) {
        res.status(400).json({ error: 'Invalid voiceId.' });
        return;
      }
      if (model.length > 100) {
        res.status(400).json({ error: 'Model exceeds maximum length.' });
        return;
      }
      if (!apiKey) {
        res.status(400).json({ error: 'ElevenLabs API key is required.' });
        return;
      }

      const upstream = await fetch(
        `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voiceId)}`,
        {
          method: 'POST',
          signal: AbortSignal.timeout(TTS_TIMEOUT_MS),
          headers: {
            'xi-api-key': apiKey,
            'Content-Type': 'application/json',
            Accept: 'audio/mpeg',
          },
          body: JSON.stringify({
            text,
            model_id: model,
            voice_settings: {
              stability: 0.5,
              similarity_boost: 0.75,
            },
          }),
        }
      );

      if (!upstream.ok) {
        const errBuf = await readBoundedBuffer(upstream, MAX_TTS_ERROR_BYTES).catch(() => null);
        const errText =
          (errBuf ? errBuf.toString('utf8').slice(0, 1000) : '') || 'ElevenLabs TTS error';
        res.status(upstream.status).json({ error: errText });
        return;
      }

      const audioBuf = await readBoundedBuffer(upstream, MAX_TTS_AUDIO_BYTES);
      if (!audioBuf) {
        res.status(502).json({ error: 'TTS audio response exceeds size limit.' });
        return;
      }
      res.setHeader('Content-Type', 'audio/mpeg');
      res.send(audioBuf);
    } catch (err) {
      if (isTimeoutError(err)) {
        res.status(504).json({ error: 'TTS service request timed out.' });
        return;
      }
      const msg = err instanceof Error ? err.message : 'Unexpected TTS proxy error';
      res.status(500).json({ error: msg });
    }
  });

  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'Not found.' });
  });

  return app;
}

async function startServer() {
  const PORT = Number(process.env.PORT) || 3000;
  const app = createApp();

  const mongoOk = await connectMongo(true);
  if (mongoOk) {
    console.log('[mongo] Connected and curriculum seeded.');
  } else {
    console.warn('[mongo] Starting in offline/disconnected mode; will retry on requests.');
  }

  const server = app.listen(PORT, '0.0.0.0', () => {
    console.log(
      `[cat-learn-backend] listening on http://0.0.0.0:${PORT} (gemini=${Boolean(process.env.GEMINI_API_KEY?.trim())})`
    );
  });

  const shutdown = async () => {
    server.close(async () => {
      await closeMongo();
      process.exit(0);
    });
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

if (
  process.argv[1] &&
  fs.existsSync(process.argv[1]) &&
  fs.realpathSync(process.argv[1]) === fs.realpathSync(__filename)
) {
  startServer();
}
