import { MongoClient, type Collection, type Db } from 'mongodb';
import {
  DEFAULT_SAVED_IDS,
  FLASHCARDS_BY_TRACK,
  GRAMMAR_POINTS,
  HERO_NEWS_IMAGE,
  INITIAL_NOTIFICATIONS,
  KANJI_VOCAB_BY_TRACK,
  KENJI_AVATAR_IMAGE,
  LISTENING_BY_TRACK,
  NEWS_BY_TRACK,
  QUIZZES_BY_TRACK,
  SRS_ITEMS_BY_TRACK,
  TRACK_META,
  type TrackMeta,
} from './tracksData.js';
import {
  DEFAULT_LEVEL_BY_TRACK,
  getLevelIndex,
  normalizeTrackLevel,
} from './levelRoadmap.js';
import type {
  CharPracticeItem,
  ChatMessage,
  FlashcardItem,
  GrammarPointItem,
  ListeningExercise,
  NewsArticle,
  NotificationItem,
  QuizQuestion,
  SrsPromptItem,
  StageCompletionRecord,
  TrackKey,
  VocabItem,
  VoicePreset,
} from './types.js';
import type {
  GrammarProgressEntry,
  SrsMultiplierKey,
  StudyHistoryEntry,
} from './types.js';

export const CURRICULUM_VERSION = 2;

export type TranslationLang = 'English' | 'Vietnamese' | 'Japanese';

export interface CustomQuizSetRecord {
  id: string;
  track: TrackKey;
  title: string;
  questions: QuizQuestion[];
  createdAt: string;
}

export interface QuizAttemptRecord {
  id: string;
  track: TrackKey;
  quizKey: string;
  title: string;
  score: number;
  total: number;
  pct: number;
  durationSec: number;
  completedAt: string;
}

export interface ListeningProgressRecord {
  track: TrackKey;
  episodeId: string;
  comprehensionPassed: boolean;
  selectedAnswer?: number | null;
  bestShadowScore: number;
  attemptsCount: number;
  updatedAt: string;
}

export interface PracticedCharDetailRecord {
  track: TrackKey;
  charKey: string;
  strokeCount: number;
  practicedAt: string;
}

export interface DailyCheckinRecord {
  dateIso: string;
  completedMinutes: number;
  reviewsCount: number;
}

export interface ProfileRecord {
  id: string;
  learnerName: string;
  activeTrack: TrackKey;
  currentLevelByTrack: Record<TrackKey, string>;
  darkMode: boolean;
  voicePreset: VoicePreset;
  srsMultiplier: SrsMultiplierKey;
  vacationMode: boolean;
  hapticsEnabled: boolean;
  translationLang: TranslationLang;
  furiganaOn: boolean;
  dailyGoalMinutes: number;
  xpEarned: number;
  streakDays: number;
  reviewsCompletedToday: number;
  lastActiveDate: string;
  isFreshStart: boolean;
  completedStages: Record<string, StageCompletionRecord>;
  xpToday: number;
  dailyXpGoal: number;
  lastStreakDate: string | null;
  longestStreak: number;
  streakFreezes: number;
  createdAt: string;
  updatedAt: string;
}

export interface ProgressBackupPayload {
  version: number;
  exportedAt: string;
  updatedAt: string;
  learnerName: string;
  activeTrack: TrackKey;
  currentLevelByTrack: Record<TrackKey, string>;
  xpEarned: number;
  reviewsCompletedToday: number;
  srsMultiplier: SrsMultiplierKey;
  dailyGoalMinutes: number;
  savedGrammarIds: string[];
  grammarProgress: Record<string, GrammarProgressEntry>;
  customFlashcards: FlashcardItem[];
  customNews: NewsArticle[];
  customQuizzes: Partial<Record<TrackKey, QuizQuestion[]>>;
  customQuizSets: CustomQuizSetRecord[];
  readNewsIds: string[];
  quizAttempts: QuizAttemptRecord[];
  listeningProgress: ListeningProgressRecord[];
  practicedChars: string[];
  practicedCharDetails: PracticedCharDetailRecord[];
  studyHistory: StudyHistoryEntry[];
  dailyCheckins: DailyCheckinRecord[];
  weeklyCheckins: boolean[];
  notifications: Array<NotificationItem & Record<string, unknown>>;
  chatMessages: Array<ChatMessage & Record<string, unknown>>;
  streakDays: number;
  isFreshStart: boolean;
  darkMode: boolean;
  voicePreset: VoicePreset;
  vacationMode: boolean;
  hapticsEnabled: boolean;
  translationLang: TranslationLang;
  furiganaOn: boolean;
  completedStages: Record<string, StageCompletionRecord>;
  xpToday: number;
  dailyXpGoal: number;
  lastStreakDate: string | null;
  longestStreak: number;
  streakFreezes: number;
  profile: ProfileRecord;
}

export interface CurriculumBundle {
  id: string;
  version: number;
  updatedAt: string;
  source?: 'mongodb' | 'fallback';
  trackMeta: Record<TrackKey, TrackMeta>;
  grammarPoints: GrammarPointItem[];
  flashcardsByTrack: Record<TrackKey, FlashcardItem[]>;
  srsItemsByTrack: Record<TrackKey, SrsPromptItem[]>;
  quizzesByTrack: Record<TrackKey, { daily: QuizQuestion[]; mini: QuizQuestion[] }>;
  newsByTrack: Record<TrackKey, NewsArticle[]>;
  kanjiVocabByTrack: Record<TrackKey, { chars: CharPracticeItem[]; vocab: VocabItem[] }>;
  listeningByTrack: Record<TrackKey, ListeningExercise>;
  defaultSavedIds: string[];
  initialNotifications: NotificationItem[];
  assets: {
    heroNewsImage: string;
    kenjiAvatarImage: string;
  };
}

interface ProfileDoc extends ProgressBackupPayload {
  _id: string;
  profileId: string;
}

interface CurriculumDoc extends Omit<CurriculumBundle, 'source'> {
  _id: string;
}

export interface MongoHealthSnapshot {
  ok: true;
  status: 'ok';
  db: 'mongodb' | 'disconnected';
  profileCount: number;
  curriculumCount: number;
  error?: string;
}

export class MongoDisconnectedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MongoDisconnectedError';
  }
}

export class ProfileConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ProfileConflictError';
  }
}

const RESERVED_OBJECT_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

const VALID_TRACKS: readonly TrackKey[] = ['jlpt', 'toeic', 'hsk', 'topik'];
const VALID_MULTIPLIERS: readonly SrsMultiplierKey[] = ['0.75x', '1.0x', '1.25x', '1.5x'];
const VALID_VOICES: readonly VoicePreset[] = ['keiko', 'kenji', 'haruka'];
const VALID_LANGS: readonly TranslationLang[] = ['English', 'Vietnamese', 'Japanese'];

let client: MongoClient | null = null;
let db: Db | null = null;
let connectPromise: Promise<boolean> | null = null;
let lastConnectAttemptMs = 0;
let lastMongoError: string | null = null;

function getMongoConfig() {
  const uri = (process.env.MONGODB_URI || '').trim();
  const dbName = (process.env.MONGODB_DB || 'cat_learn').trim() || 'cat_learn';
  return { uri, dbName };
}

export function normalizeProfileId(raw?: string | null): string {
  const cleaned = (raw || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, '')
    .slice(0, 64);
  return cleaned || 'default';
}

function asTrackKey(value: unknown, fallback: TrackKey = 'jlpt'): TrackKey {
  return typeof value === 'string' && (VALID_TRACKS as readonly string[]).includes(value)
    ? (value as TrackKey)
    : fallback;
}

function asSrsMultiplier(value: unknown, fallback: SrsMultiplierKey = '1.0x'): SrsMultiplierKey {
  return typeof value === 'string' && (VALID_MULTIPLIERS as readonly string[]).includes(value)
    ? (value as SrsMultiplierKey)
    : fallback;
}

function asVoicePreset(value: unknown, fallback: VoicePreset = 'keiko'): VoicePreset {
  return typeof value === 'string' && (VALID_VOICES as readonly string[]).includes(value)
    ? (value as VoicePreset)
    : fallback;
}

function asTranslationLang(value: unknown, fallback: TranslationLang = 'English'): TranslationLang {
  return typeof value === 'string' && (VALID_LANGS as readonly string[]).includes(value)
    ? (value as TranslationLang)
    : fallback;
}

function asNonNegativeInt(value: unknown, fallback: number): number {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return Math.max(0, Math.round(value));
  }
  return fallback;
}

function asStringArray(value: unknown, fallback: string[] = []): string[] {
  if (!Array.isArray(value)) return fallback;
  return value.filter((item): item is string => typeof item === 'string');
}

function asWeeklyCheckins(value: unknown, fallback?: boolean[]): boolean[] {
  if (Array.isArray(value) && value.length === 7) {
    return value.map((v) => Boolean(v));
  }
  if (fallback && fallback.length === 7) {
    return [...fallback];
  }
  return [false, false, false, false, false, false, false];
}

function asCurrentLevelByTrack(
  value: unknown,
  fallback?: Record<TrackKey, string>
): Record<TrackKey, string> {
  const base = fallback ?? DEFAULT_LEVEL_BY_TRACK;
  const obj =
    value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  return {
    jlpt: normalizeTrackLevel('jlpt', typeof obj.jlpt === 'string' ? obj.jlpt : base.jlpt),
    toeic: normalizeTrackLevel('toeic', typeof obj.toeic === 'string' ? obj.toeic : base.toeic),
    hsk: normalizeTrackLevel('hsk', typeof obj.hsk === 'string' ? obj.hsk : base.hsk),
    topik: normalizeTrackLevel('topik', typeof obj.topik === 'string' ? obj.topik : base.topik),
  };
}

function asNullableDateIso(value: unknown, fallback: string | null): string | null {
  if (value === null) return null;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return null;
    if (/^\d{4}-\d{2}-\d{2}(?:$|T)/.test(trimmed)) {
      const candidate = trimmed.slice(0, 10);
      const ms = Date.parse(`${candidate}T00:00:00Z`);
      if (Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === candidate) {
        return candidate;
      }
    }
  }
  return fallback;
}

function asCompletedStages(
  value: unknown,
  fallback: Record<string, StageCompletionRecord> = {},
  nowIso: string = new Date().toISOString()
): Record<string, StageCompletionRecord> {
  if (!isPlainObject(value)) {
    return { ...fallback };
  }
  const result: Record<string, StageCompletionRecord> = {};
  for (const [key, raw] of Object.entries(value)) {
    const cleanKey = key.trim();
    if (!cleanKey || RESERVED_OBJECT_KEYS.has(cleanKey) || !isPlainObject(raw)) continue;
    const track = asTrackKey(raw.track, 'jlpt');
    const stageId =
      typeof raw.stageId === 'string' && raw.stageId.trim()
        ? raw.stageId.trim()
        : cleanKey;
    if (RESERVED_OBJECT_KEYS.has(stageId)) continue;
    const level = normalizeTrackLevel(
      track,
      typeof raw.level === 'string' ? raw.level : undefined
    );
    const stars = Math.min(3, Math.max(0, asNonNegativeInt(raw.stars, 0)));
    const bestAccuracy = Math.min(100, Math.max(0, asNonNegativeInt(raw.bestAccuracy, 0)));
    const attempts = Math.max(1, asNonNegativeInt(raw.attempts, 1));
    const xpEarned = asNonNegativeInt(raw.xpEarned, 0);
    const completedAt =
      typeof raw.completedAt === 'string' && raw.completedAt.trim()
        ? raw.completedAt.trim()
        : nowIso;
    result[stageId] = {
      stageId,
      track,
      level,
      stars,
      bestAccuracy,
      attempts,
      xpEarned,
      completedAt,
    };
  }
  return result;
}

function asGrammarProgress(
  value: unknown,
  fallback: Record<string, GrammarProgressEntry> = {}
): Record<string, GrammarProgressEntry> {
  if (!isPlainObject(value)) {
    return { ...fallback };
  }
  const result: Record<string, GrammarProgressEntry> = {};
  for (const [key, raw] of Object.entries(value)) {
    if (!key || RESERVED_OBJECT_KEYS.has(key) || !isPlainObject(raw)) continue;
    result[key] = raw as unknown as GrammarProgressEntry;
  }
  return result;
}

interface GamificationDefaults {
  completedStages: Record<string, StageCompletionRecord>;
  xpToday: number;
  dailyXpGoal: number;
  lastStreakDate: string | null;
  longestStreak: number;
  streakFreezes: number;
}

function normalizeGamificationFields(
  primary: Record<string, unknown>,
  nested: Record<string, unknown> | undefined,
  defaults: GamificationDefaults,
  streakDays: number,
  nowIso: string = new Date().toISOString()
): GamificationDefaults {
  const completedStages = asCompletedStages(
    primary.completedStages ?? nested?.completedStages,
    defaults.completedStages,
    nowIso
  );
  const xpToday = asNonNegativeInt(primary.xpToday ?? nested?.xpToday, defaults.xpToday);
  const dailyXpGoal = Math.min(
    500,
    Math.max(10, asNonNegativeInt(primary.dailyXpGoal ?? nested?.dailyXpGoal, defaults.dailyXpGoal || 50))
  );
  const rawLastStreakDate =
    primary.lastStreakDate !== undefined ? primary.lastStreakDate : nested?.lastStreakDate;
  const lastStreakDate = asNullableDateIso(rawLastStreakDate, defaults.lastStreakDate);
  const longestStreak = Math.max(
    streakDays,
    asNonNegativeInt(primary.longestStreak ?? nested?.longestStreak, defaults.longestStreak)
  );
  const streakFreezes = Math.min(
    10,
    asNonNegativeInt(primary.streakFreezes ?? nested?.streakFreezes, defaults.streakFreezes)
  );
  return {
    completedStages,
    xpToday,
    dailyXpGoal,
    lastStreakDate,
    longestStreak,
    streakFreezes,
  };
}

export function buildSeedCurriculum(nowIso: string = new Date().toISOString()): CurriculumBundle {
  return {
    id: 'default',
    version: CURRICULUM_VERSION,
    updatedAt: nowIso,
    trackMeta: structuredClone(TRACK_META),
    grammarPoints: structuredClone(GRAMMAR_POINTS),
    flashcardsByTrack: structuredClone(FLASHCARDS_BY_TRACK),
    srsItemsByTrack: structuredClone(SRS_ITEMS_BY_TRACK),
    quizzesByTrack: structuredClone(QUIZZES_BY_TRACK),
    newsByTrack: structuredClone(NEWS_BY_TRACK),
    kanjiVocabByTrack: structuredClone(KANJI_VOCAB_BY_TRACK),
    listeningByTrack: structuredClone(LISTENING_BY_TRACK),
    defaultSavedIds: [...DEFAULT_SAVED_IDS],
    initialNotifications: structuredClone(INITIAL_NOTIFICATIONS),
    assets: {
      heroNewsImage: HERO_NEWS_IMAGE,
      kenjiAvatarImage: KENJI_AVATAR_IMAGE,
    },
  };
}

export function createDefaultBackupPayload(
  profileId: string = 'default',
  nowIso: string = new Date().toISOString()
): ProgressBackupPayload {
  const todayIso = nowIso.slice(0, 10);
  const currentLevelByTrack: Record<TrackKey, string> = { ...DEFAULT_LEVEL_BY_TRACK };
  const profile: ProfileRecord = {
    id: profileId,
    learnerName: 'Kenji',
    activeTrack: 'jlpt',
    currentLevelByTrack,
    darkMode: false,
    voicePreset: 'keiko',
    srsMultiplier: '1.0x',
    vacationMode: false,
    hapticsEnabled: true,
    translationLang: 'English',
    furiganaOn: true,
    dailyGoalMinutes: 20,
    xpEarned: 0,
    streakDays: 0,
    reviewsCompletedToday: 0,
    lastActiveDate: todayIso,
    isFreshStart: true,
    completedStages: {},
    xpToday: 0,
    dailyXpGoal: 50,
    lastStreakDate: null,
    longestStreak: 0,
    streakFreezes: 2,
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  return {
    version: 2,
    exportedAt: nowIso,
    updatedAt: nowIso,
    learnerName: profile.learnerName,
    activeTrack: profile.activeTrack,
    currentLevelByTrack,
    xpEarned: profile.xpEarned,
    reviewsCompletedToday: profile.reviewsCompletedToday,
    srsMultiplier: profile.srsMultiplier,
    dailyGoalMinutes: profile.dailyGoalMinutes,
    savedGrammarIds: [],
    grammarProgress: {},
    customFlashcards: [],
    customNews: [],
    customQuizzes: {},
    customQuizSets: [],
    readNewsIds: [],
    quizAttempts: [],
    listeningProgress: [],
    practicedChars: [],
    practicedCharDetails: [],
    studyHistory: [],
    dailyCheckins: [],
    weeklyCheckins: [false, false, false, false, false, false, false],
    notifications: [],
    chatMessages: [],
    streakDays: profile.streakDays,
    isFreshStart: profile.isFreshStart,
    darkMode: profile.darkMode,
    voicePreset: profile.voicePreset,
    vacationMode: profile.vacationMode,
    hapticsEnabled: profile.hapticsEnabled,
    translationLang: profile.translationLang,
    furiganaOn: profile.furiganaOn,
    completedStages: {},
    xpToday: profile.xpToday,
    dailyXpGoal: profile.dailyXpGoal,
    lastStreakDate: profile.lastStreakDate,
    longestStreak: profile.longestStreak,
    streakFreezes: profile.streakFreezes,
    profile,
  };
}

export function normalizeBackupPayload(
  profileId: string,
  input: Record<string, unknown>,
  existing?: ProgressBackupPayload | null,
  nowIso: string = new Date().toISOString()
): ProgressBackupPayload {
  const base = existing ?? createDefaultBackupPayload(profileId, nowIso);
  const nested =
    input.profile && typeof input.profile === 'object' && !Array.isArray(input.profile)
      ? (input.profile as Record<string, unknown>)
      : undefined;

  const rawName =
    typeof input.learnerName === 'string'
      ? input.learnerName
      : typeof nested?.learnerName === 'string'
        ? nested.learnerName
        : base.learnerName;
  const learnerName = rawName.trim() || base.learnerName || 'Kenji';

  const activeTrack = asTrackKey(input.activeTrack ?? nested?.activeTrack, base.activeTrack);
  const currentLevelByTrack = asCurrentLevelByTrack(
    input.currentLevelByTrack ?? nested?.currentLevelByTrack,
    base.currentLevelByTrack
  );
  const xpEarned = asNonNegativeInt(input.xpEarned ?? nested?.xpEarned, base.xpEarned);
  const reviewsCompletedToday = asNonNegativeInt(
    input.reviewsCompletedToday ?? nested?.reviewsCompletedToday,
    base.reviewsCompletedToday
  );
  const srsMultiplier = asSrsMultiplier(
    input.srsMultiplier ?? nested?.srsMultiplier,
    base.srsMultiplier
  );
  const rawGoal = asNonNegativeInt(
    input.dailyGoalMinutes ?? nested?.dailyGoalMinutes,
    base.dailyGoalMinutes
  );
  const dailyGoalMinutes = Math.min(240, Math.max(5, rawGoal));
  const streakDays = asNonNegativeInt(input.streakDays ?? nested?.streakDays, base.streakDays);

  const {
    completedStages,
    xpToday,
    dailyXpGoal,
    lastStreakDate,
    longestStreak,
    streakFreezes,
  } = normalizeGamificationFields(input, nested, base, streakDays, nowIso);

  const isFreshStart =
    typeof input.isFreshStart === 'boolean'
      ? input.isFreshStart
      : typeof nested?.isFreshStart === 'boolean'
        ? nested.isFreshStart
        : false;

  const darkMode =
    typeof input.darkMode === 'boolean'
      ? input.darkMode
      : typeof nested?.darkMode === 'boolean'
        ? nested.darkMode
        : base.darkMode;

  const voicePreset = asVoicePreset(input.voicePreset ?? nested?.voicePreset, base.voicePreset);
  const vacationMode =
    typeof input.vacationMode === 'boolean'
      ? input.vacationMode
      : typeof nested?.vacationMode === 'boolean'
        ? nested.vacationMode
        : base.vacationMode;
  const hapticsEnabled =
    typeof input.hapticsEnabled === 'boolean'
      ? input.hapticsEnabled
      : typeof nested?.hapticsEnabled === 'boolean'
        ? nested.hapticsEnabled
        : base.hapticsEnabled;
  const translationLang = asTranslationLang(
    input.translationLang ?? nested?.translationLang,
    base.translationLang
  );
  const furiganaOn =
    typeof input.furiganaOn === 'boolean'
      ? input.furiganaOn
      : typeof nested?.furiganaOn === 'boolean'
        ? nested.furiganaOn
        : base.furiganaOn;

  const grammarProgress = asGrammarProgress(input.grammarProgress, base.grammarProgress);

  const customQuizzes =
    input.customQuizzes && typeof input.customQuizzes === 'object' && !Array.isArray(input.customQuizzes)
      ? (input.customQuizzes as Partial<Record<TrackKey, QuizQuestion[]>>)
      : base.customQuizzes;

  const exportedAt =
    typeof input.exportedAt === 'string' && input.exportedAt.trim()
      ? input.exportedAt.trim()
      : nowIso;
  const createdAt = base.profile?.createdAt || nowIso;
  const lastActiveDate =
    asNullableDateIso(nested?.lastActiveDate, null) ??
    lastStreakDate ??
    asNullableDateIso(base.profile?.lastActiveDate, null) ??
    nowIso.slice(0, 10);

  const profile: ProfileRecord = {
    id: profileId,
    learnerName,
    activeTrack,
    currentLevelByTrack,
    darkMode,
    voicePreset,
    srsMultiplier,
    vacationMode,
    hapticsEnabled,
    translationLang,
    furiganaOn,
    dailyGoalMinutes,
    xpEarned,
    streakDays,
    reviewsCompletedToday,
    lastActiveDate,
    isFreshStart,
    completedStages,
    xpToday,
    dailyXpGoal,
    lastStreakDate,
    longestStreak,
    streakFreezes,
    createdAt,
    updatedAt: nowIso,
  };

  return {
    version: typeof input.version === 'number' && Number.isFinite(input.version) ? input.version : 2,
    exportedAt,
    updatedAt: nowIso,
    learnerName,
    activeTrack,
    currentLevelByTrack,
    xpEarned,
    reviewsCompletedToday,
    srsMultiplier,
    dailyGoalMinutes,
    savedGrammarIds: asStringArray(input.savedGrammarIds, base.savedGrammarIds),
    grammarProgress,
    customFlashcards: Array.isArray(input.customFlashcards)
      ? (input.customFlashcards as FlashcardItem[])
      : base.customFlashcards,
    customNews: Array.isArray(input.customNews)
      ? (input.customNews as NewsArticle[])
      : base.customNews,
    customQuizzes,
    customQuizSets: Array.isArray(input.customQuizSets)
      ? (input.customQuizSets as CustomQuizSetRecord[])
      : base.customQuizSets,
    readNewsIds: asStringArray(input.readNewsIds, base.readNewsIds),
    quizAttempts: Array.isArray(input.quizAttempts)
      ? (input.quizAttempts as QuizAttemptRecord[])
      : base.quizAttempts,
    listeningProgress: Array.isArray(input.listeningProgress)
      ? (input.listeningProgress as ListeningProgressRecord[])
      : base.listeningProgress,
    practicedChars: asStringArray(input.practicedChars, base.practicedChars),
    practicedCharDetails: Array.isArray(input.practicedCharDetails)
      ? (input.practicedCharDetails as PracticedCharDetailRecord[])
      : base.practicedCharDetails,
    studyHistory: Array.isArray(input.studyHistory)
      ? (input.studyHistory as StudyHistoryEntry[])
      : base.studyHistory,
    dailyCheckins: Array.isArray(input.dailyCheckins)
      ? (input.dailyCheckins as DailyCheckinRecord[])
      : base.dailyCheckins,
    weeklyCheckins: asWeeklyCheckins(input.weeklyCheckins, base.weeklyCheckins),
    notifications: Array.isArray(input.notifications)
      ? (input.notifications as Array<NotificationItem & Record<string, unknown>>)
      : base.notifications,
    chatMessages: Array.isArray(input.chatMessages)
      ? (input.chatMessages as Array<ChatMessage & Record<string, unknown>>)
      : base.chatMessages,
    streakDays,
    isFreshStart,
    darkMode,
    voicePreset,
    vacationMode,
    hapticsEnabled,
    translationLang,
    furiganaOn,
    completedStages,
    xpToday,
    dailyXpGoal,
    lastStreakDate,
    longestStreak,
    streakFreezes,
    profile,
  };
}

function profilesCollection(): Collection<ProfileDoc> | null {
  return db ? db.collection<ProfileDoc>('profiles') : null;
}

function curriculumCollection(): Collection<CurriculumDoc> | null {
  return db ? db.collection<CurriculumDoc>('curriculum') : null;
}

function stripProfileDoc(doc: ProfileDoc): ProgressBackupPayload {
  const { _id: _omitId, profileId: _omitProfileId, ...rest } = doc;
  const currentLevelByTrack = asCurrentLevelByTrack(
    rest.currentLevelByTrack ?? rest.profile?.currentLevelByTrack
  );
  const streakDays = asNonNegativeInt(rest.streakDays ?? rest.profile?.streakDays, 0);
  const gamification = normalizeGamificationFields(
    rest as unknown as Record<string, unknown>,
    rest.profile as unknown as Record<string, unknown> | undefined,
    {
      completedStages: {},
      xpToday: 0,
      dailyXpGoal: 50,
      lastStreakDate: null,
      longestStreak: streakDays,
      streakFreezes: 2,
    },
    streakDays,
    typeof rest.updatedAt === 'string' ? rest.updatedAt : undefined
  );
  return {
    ...rest,
    currentLevelByTrack,
    ...gamification,
    ...(rest.profile
      ? {
          profile: {
            ...rest.profile,
            currentLevelByTrack,
            ...gamification,
          },
        }
      : {}),
  };
}

function stripCurriculumDoc(doc: CurriculumDoc): CurriculumBundle {
  const { _id: _omitId, ...rest } = doc;
  return { ...rest, source: 'mongodb' };
}

function upgradeCurriculumPreservingCustom(
  existing: CurriculumDoc,
  seed: CurriculumBundle
): Omit<CurriculumBundle, 'source'> {
  const seedGrammarIds = new Set(seed.grammarPoints.map((g) => g.id));
  const customGrammar = Array.isArray(existing.grammarPoints)
    ? existing.grammarPoints.filter((g) => g && typeof g.id === 'string' && !seedGrammarIds.has(g.id))
    : [];

  const flashcardsByTrack = { ...seed.flashcardsByTrack };
  const srsItemsByTrack = { ...seed.srsItemsByTrack };
  const quizzesByTrack = { ...seed.quizzesByTrack };
  const newsByTrack = { ...seed.newsByTrack };
  const kanjiVocabByTrack = { ...seed.kanjiVocabByTrack };

  for (const track of VALID_TRACKS) {
    const seedFcIds = new Set(seed.flashcardsByTrack[track].map((f) => f.id));
    const customFc = (existing.flashcardsByTrack?.[track] ?? []).filter(
      (f) => f && typeof f.id === 'string' && !seedFcIds.has(f.id)
    );
    flashcardsByTrack[track] = [...seed.flashcardsByTrack[track], ...customFc];

    const seedSrsIds = new Set(seed.srsItemsByTrack[track].map((s) => s.id));
    const customSrs = (existing.srsItemsByTrack?.[track] ?? []).filter(
      (s) => s && typeof s.id === 'string' && !seedSrsIds.has(s.id)
    );
    srsItemsByTrack[track] = [...seed.srsItemsByTrack[track], ...customSrs];

    const seedDailyPrompts = new Set(seed.quizzesByTrack[track].daily.map((q) => q.prompt));
    const customDaily = (existing.quizzesByTrack?.[track]?.daily ?? []).filter(
      (q) => q && typeof q.prompt === 'string' && !seedDailyPrompts.has(q.prompt)
    );
    const seedMiniPrompts = new Set(seed.quizzesByTrack[track].mini.map((q) => q.prompt));
    const customMini = (existing.quizzesByTrack?.[track]?.mini ?? []).filter(
      (q) => q && typeof q.prompt === 'string' && !seedMiniPrompts.has(q.prompt)
    );
    quizzesByTrack[track] = {
      daily: [...seed.quizzesByTrack[track].daily, ...customDaily],
      mini: [...seed.quizzesByTrack[track].mini, ...customMini],
    };

    const seedNewsIds = new Set(seed.newsByTrack[track].map((n) => n.id));
    const customNews = (existing.newsByTrack?.[track] ?? []).filter(
      (n) => n && typeof n.id === 'string' && !seedNewsIds.has(n.id)
    );
    newsByTrack[track] = [...seed.newsByTrack[track], ...customNews];

    const seedCharKeys = new Set(seed.kanjiVocabByTrack[track].chars.map((c) => c.ch));
    const customChars = (existing.kanjiVocabByTrack?.[track]?.chars ?? []).filter(
      (c) => c && typeof c.ch === 'string' && !seedCharKeys.has(c.ch)
    );
    const seedVocabWords = new Set(seed.kanjiVocabByTrack[track].vocab.map((v) => v.word));
    const customVocab = (existing.kanjiVocabByTrack?.[track]?.vocab ?? []).filter(
      (v) => v && typeof v.word === 'string' && !seedVocabWords.has(v.word)
    );
    kanjiVocabByTrack[track] = {
      chars: [...seed.kanjiVocabByTrack[track].chars, ...customChars],
      vocab: [...seed.kanjiVocabByTrack[track].vocab, ...customVocab],
    };
  }

  const defaultSavedIds = Array.from(
    new Set([...seed.defaultSavedIds, ...(Array.isArray(existing.defaultSavedIds) ? existing.defaultSavedIds : [])])
  );
  const seedNotifIds = new Set(seed.initialNotifications.map((n) => n.id));
  const customNotifs = Array.isArray(existing.initialNotifications)
    ? existing.initialNotifications.filter((n) => n && typeof n.id === 'string' && !seedNotifIds.has(n.id))
    : [];

  return {
    id: 'default',
    version: CURRICULUM_VERSION,
    updatedAt: seed.updatedAt,
    trackMeta: seed.trackMeta,
    grammarPoints: [...seed.grammarPoints, ...customGrammar],
    flashcardsByTrack,
    srsItemsByTrack,
    quizzesByTrack,
    newsByTrack,
    kanjiVocabByTrack,
    listeningByTrack: seed.listeningByTrack,
    defaultSavedIds,
    initialNotifications: [...seed.initialNotifications, ...customNotifs],
    assets: {
      heroNewsImage: existing.assets?.heroNewsImage || seed.assets.heroNewsImage,
      kenjiAvatarImage: existing.assets?.kenjiAvatarImage || seed.assets.kenjiAvatarImage,
    },
  };
}

export async function ensureCurriculumSeeded(targetDb?: Db): Promise<void> {
  const resolvedDb = targetDb ?? db;
  const col = resolvedDb ? resolvedDb.collection<CurriculumDoc>('curriculum') : null;
  if (!col) return;
  const seed = buildSeedCurriculum();
  const existing = await col.findOne({ _id: 'default' });
  if (!existing) {
    await col.updateOne(
      { _id: 'default' },
      { $setOnInsert: { _id: 'default', ...seed } },
      { upsert: true }
    );
    return;
  }
  if (typeof existing.version !== 'number' || existing.version < CURRICULUM_VERSION) {
    const upgraded = upgradeCurriculumPreservingCustom(existing, seed);
    await col.updateOne(
      { _id: 'default' },
      { $set: { _id: 'default', ...upgraded } },
      { upsert: true }
    );
  }
}

export async function connectMongo(force: boolean = false): Promise<boolean> {
  if (db) return true;
  if (connectPromise) return connectPromise;

  const now = Date.now();
  if (!force && lastConnectAttemptMs > 0 && now - lastConnectAttemptMs < 5000) {
    return false;
  }

  const { uri, dbName } = getMongoConfig();
  if (!uri) {
    lastMongoError = 'MONGODB_URI is not configured.';
    return false;
  }

  lastConnectAttemptMs = now;
  connectPromise = (async () => {
    let nextClient: MongoClient | null = null;
    try {
      nextClient = new MongoClient(uri, {
        serverSelectionTimeoutMS: 5000,
        connectTimeoutMS: 5000,
      });
      await nextClient.connect();
      const nextDb = nextClient.db(dbName);
      await nextDb.command({ ping: 1 });
      await nextDb.collection<ProfileDoc>('profiles').createIndex({ profileId: 1 }, { unique: true });
      await ensureCurriculumSeeded(nextDb);

      client = nextClient;
      db = nextDb;
      lastMongoError = null;
      return true;
    } catch (err) {
      lastMongoError = err instanceof Error ? err.message : 'Failed to connect to MongoDB.';
      try {
        await nextClient?.close();
      } catch {
        // ignore close error
      }
      client = null;
      db = null;
      return false;
    } finally {
      connectPromise = null;
    }
  })();

  return connectPromise;
}

export async function closeMongo(): Promise<void> {
  if (client) {
    try {
      await client.close();
    } catch {
      // ignore close error
    }
  }
  client = null;
  db = null;
}

export async function getMongoHealth(): Promise<MongoHealthSnapshot> {
  const connected = await connectMongo();
  if (!connected || !db) {
    return {
      ok: true,
      status: 'ok',
      db: 'disconnected',
      profileCount: 0,
      curriculumCount: 0,
      ...(lastMongoError ? { error: lastMongoError } : {}),
    };
  }

  try {
    await db.command({ ping: 1 });
    const pCol = profilesCollection();
    const cCol = curriculumCollection();
    const profileCount = pCol ? await pCol.countDocuments() : 0;
    const curriculumDoc = cCol ? await cCol.findOne({ _id: 'default' }) : null;
    const curriculumCount = curriculumDoc?.grammarPoints?.length ?? 0;

    return {
      ok: true,
      status: 'ok',
      db: 'mongodb',
      profileCount,
      curriculumCount,
    };
  } catch (err) {
    lastMongoError = err instanceof Error ? err.message : 'MongoDB health check failed.';
    await closeMongo();
    return {
      ok: true,
      status: 'ok',
      db: 'disconnected',
      profileCount: 0,
      curriculumCount: 0,
      error: lastMongoError,
    };
  }
}

export async function getOrCreateProfileBootstrap(
  rawProfileId?: string | null
): Promise<ProgressBackupPayload> {
  const connected = await connectMongo();
  const col = profilesCollection();
  if (!connected || !col) {
    throw new MongoDisconnectedError(lastMongoError || 'MongoDB is disconnected.');
  }

  const profileId = normalizeProfileId(rawProfileId);
  const existing = await col.findOne({ _id: profileId });
  if (existing) {
    return stripProfileDoc(existing);
  }

  const initialPayload = createDefaultBackupPayload(profileId);
  await col.updateOne(
    { _id: profileId },
    { $setOnInsert: { _id: profileId, profileId, ...initialPayload } },
    { upsert: true }
  );

  const created = await col.findOne({ _id: profileId });
  return created ? stripProfileDoc(created) : initialPayload;
}

function pickNewerIso(a: string, b: string): string {
  const aMs = Date.parse(a);
  const bMs = Date.parse(b);
  if (Number.isFinite(aMs) && Number.isFinite(bMs)) {
    return bMs >= aMs ? b : a;
  }
  if (Number.isFinite(bMs)) return b;
  if (Number.isFinite(aMs)) return a;
  return b >= a ? b : a;
}

function getWeekMondayIso(dateIso: string): string {
  if (!dateIso) return '';
  const ms = Date.parse(`${dateIso}T00:00:00Z`);
  if (!Number.isFinite(ms)) return '';
  const d = new Date(ms);
  const offset = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - offset);
  return d.toISOString().slice(0, 10);
}

function isIncomingNewerReview(
  prev: { lastReviewedAt?: unknown; reviewsCount?: unknown },
  inc: { lastReviewedAt?: unknown; reviewsCount?: unknown }
): boolean {
  const prevMs = Date.parse(typeof prev.lastReviewedAt === 'string' ? prev.lastReviewedAt : '');
  const incMs = Date.parse(typeof inc.lastReviewedAt === 'string' ? inc.lastReviewedAt : '');
  const prevValid = Number.isFinite(prevMs);
  const incValid = Number.isFinite(incMs);
  if (prevValid && incValid && prevMs !== incMs) {
    return incMs > prevMs;
  }
  if (prevValid !== incValid) {
    return incValid;
  }
  return asNonNegativeInt(inc.reviewsCount, 0) >= asNonNegativeInt(prev.reviewsCount, 0);
}

export function mergeProfileBackups(
  existing: ProgressBackupPayload,
  incoming: ProgressBackupPayload,
  keepExistingPrefs: boolean = false
): ProgressBackupPayload {
  const completedStages: Record<string, StageCompletionRecord> = {};
  for (const [stageId, entry] of Object.entries(existing.completedStages || {})) {
    if (!stageId || RESERVED_OBJECT_KEYS.has(stageId) || !isPlainObject(entry)) continue;
    completedStages[stageId] = entry as StageCompletionRecord;
  }
  for (const [stageId, inc] of Object.entries(incoming.completedStages || {})) {
    if (!stageId || RESERVED_OBJECT_KEYS.has(stageId) || !isPlainObject(inc)) continue;
    const prev = Object.hasOwn(completedStages, stageId) ? completedStages[stageId] : undefined;
    completedStages[stageId] = prev
      ? {
          ...prev,
          ...inc,
          stars: Math.max(prev.stars, inc.stars),
          bestAccuracy: Math.max(prev.bestAccuracy, inc.bestAccuracy),
          attempts: Math.max(prev.attempts, inc.attempts),
          xpEarned: Math.max(prev.xpEarned, inc.xpEarned),
          completedAt: pickNewerIso(prev.completedAt, inc.completedAt),
        }
      : (inc as StageCompletionRecord);
  }

  const grammarProgress: Record<string, GrammarProgressEntry> = {};
  for (const [grammarId, entry] of Object.entries(existing.grammarProgress || {})) {
    if (!grammarId || RESERVED_OBJECT_KEYS.has(grammarId) || !isPlainObject(entry)) continue;
    grammarProgress[grammarId] = entry as GrammarProgressEntry;
  }
  for (const [grammarId, inc] of Object.entries(incoming.grammarProgress || {})) {
    if (!grammarId || RESERVED_OBJECT_KEYS.has(grammarId) || !isPlainObject(inc)) continue;
    const prev = Object.hasOwn(grammarProgress, grammarId) ? grammarProgress[grammarId] : undefined;
    if (!prev) {
      grammarProgress[grammarId] = inc as GrammarProgressEntry;
      continue;
    }
    grammarProgress[grammarId] = isIncomingNewerReview(prev, inc)
      ? (inc as GrammarProgressEntry)
      : prev;
  }

  const isFreshStart = Boolean(existing.isFreshStart && incoming.isFreshStart);
  const existingDate = existing.lastStreakDate || '';
  const incomingDate = incoming.lastStreakDate || '';
  let lastStreakDate: string | null;
  let lastActiveDate: string;
  let streakDays: number;
  let xpToday: number;
  let reviewsCompletedToday: number;
  let streakFreezes: number;
  if (existingDate > incomingDate) {
    lastStreakDate = existing.lastStreakDate;
    lastActiveDate = existingDate;
    streakDays = existing.streakDays;
    xpToday = existing.xpToday;
    reviewsCompletedToday = existing.reviewsCompletedToday;
    streakFreezes = existing.streakFreezes;
  } else if (incomingDate > existingDate) {
    lastStreakDate = incoming.lastStreakDate;
    lastActiveDate = incomingDate;
    streakDays = incoming.streakDays;
    xpToday = incoming.xpToday;
    reviewsCompletedToday = incoming.reviewsCompletedToday;
    streakFreezes = incoming.streakFreezes;
  } else {
    lastStreakDate = incoming.lastStreakDate ?? existing.lastStreakDate;
    streakDays = Math.max(existing.streakDays, incoming.streakDays);
    xpToday = Math.max(existing.xpToday, incoming.xpToday);
    streakFreezes = Math.min(existing.streakFreezes, incoming.streakFreezes);
    if (existingDate) {
      lastActiveDate = existingDate;
      reviewsCompletedToday = Math.max(
        existing.reviewsCompletedToday,
        incoming.reviewsCompletedToday
      );
    } else {
      const existingActive = asNullableDateIso(existing.profile?.lastActiveDate, null) || '';
      const incomingActive = asNullableDateIso(incoming.profile?.lastActiveDate, null) || '';
      if (existingActive > incomingActive) {
        lastActiveDate = existingActive;
        reviewsCompletedToday = existing.reviewsCompletedToday;
      } else if (incomingActive > existingActive) {
        lastActiveDate = incomingActive;
        reviewsCompletedToday = incoming.reviewsCompletedToday;
      } else {
        lastActiveDate = existingActive || incoming.updatedAt.slice(0, 10);
        reviewsCompletedToday = Math.max(
          existing.reviewsCompletedToday,
          incoming.reviewsCompletedToday
        );
      }
    }
  }

  const currentLevelByTrack: Record<TrackKey, string> = {
    jlpt: DEFAULT_LEVEL_BY_TRACK.jlpt,
    toeic: DEFAULT_LEVEL_BY_TRACK.toeic,
    hsk: DEFAULT_LEVEL_BY_TRACK.hsk,
    topik: DEFAULT_LEVEL_BY_TRACK.topik,
  };
  for (const track of VALID_TRACKS) {
    const existingLevel = normalizeTrackLevel(track, existing.currentLevelByTrack?.[track]);
    const incomingLevel = normalizeTrackLevel(track, incoming.currentLevelByTrack?.[track]);
    currentLevelByTrack[track] =
      getLevelIndex(track, incomingLevel) >= getLevelIndex(track, existingLevel)
        ? incomingLevel
        : existingLevel;
  }

  const unionStrings = (a: string[] | undefined, b: string[] | undefined): string[] =>
    Array.from(new Set([...(a || []), ...(b || [])]));

  const savedGrammarIds = unionStrings(existing.savedGrammarIds, incoming.savedGrammarIds);
  const readNewsIds = unionStrings(existing.readNewsIds, incoming.readNewsIds);
  const practicedChars = unionStrings(existing.practicedChars, incoming.practicedChars);
  const existingCards = new Map<string, FlashcardItem>();
  for (const item of existing.customFlashcards || []) {
    if (!isPlainObject(item) || typeof item.id !== 'string' || !item.id.trim()) continue;
    existingCards.set(item.id, item as FlashcardItem);
  }
  const customFlashcards: FlashcardItem[] = [];
  const seenCardIds = new Set<string>();
  for (const item of incoming.customFlashcards || []) {
    if (!isPlainObject(item) || typeof item.id !== 'string' || !item.id.trim()) continue;
    if (seenCardIds.has(item.id)) continue;
    seenCardIds.add(item.id);
    const prev = existingCards.get(item.id);
    customFlashcards.push(
      prev && !isIncomingNewerReview(prev, item as FlashcardItem) ? prev : (item as FlashcardItem)
    );
  }
  for (const item of existingCards.values()) {
    if (!seenCardIds.has(item.id)) {
      customFlashcards.push(item);
    }
  }
  const customNews = mergeById(existing.customNews, incoming.customNews);
  const customQuizSets = mergeById(existing.customQuizSets, incoming.customQuizSets);
  const quizAttempts = mergeById(existing.quizAttempts, incoming.quizAttempts);
  const studyHistory = mergeById(existing.studyHistory, incoming.studyHistory).slice(0, 100);

  const customQuizzes: Partial<Record<TrackKey, QuizQuestion[]>> = {};
  for (const track of VALID_TRACKS) {
    const incList = Array.isArray(incoming.customQuizzes?.[track])
      ? incoming.customQuizzes[track]!
      : [];
    const exList = Array.isArray(existing.customQuizzes?.[track])
      ? existing.customQuizzes[track]!
      : [];
    const seen = new Set<string>();
    const combined: QuizQuestion[] = [];
    for (const q of [...incList, ...exList]) {
      if (!isPlainObject(q) || typeof q.prompt !== 'string' || !q.prompt.trim()) continue;
      if (seen.has(q.prompt)) continue;
      seen.add(q.prompt);
      combined.push(q as QuizQuestion);
    }
    if (combined.length > 0) {
      customQuizzes[track] = combined;
    }
  }

  const listeningByKey = new Map<string, ListeningProgressRecord>();
  for (const item of [...(existing.listeningProgress || []), ...(incoming.listeningProgress || [])]) {
    if (
      !isPlainObject(item) ||
      typeof item.track !== 'string' ||
      typeof item.episodeId !== 'string' ||
      !item.episodeId.trim()
    ) {
      continue;
    }
    const key = `${item.track}:${item.episodeId}`;
    const prev = listeningByKey.get(key);
    if (!prev) {
      listeningByKey.set(key, item as ListeningProgressRecord);
      continue;
    }
    const prevIso = typeof prev.updatedAt === 'string' ? prev.updatedAt : '';
    const incIso = typeof item.updatedAt === 'string' ? item.updatedAt : '';
    const newerIso = pickNewerIso(prevIso, incIso);
    const incIsNewer = newerIso === incIso;
    listeningByKey.set(key, {
      ...(incIsNewer ? (item as ListeningProgressRecord) : prev),
      comprehensionPassed: Boolean(prev.comprehensionPassed || item.comprehensionPassed),
      bestShadowScore: Math.max(
        asNonNegativeInt(prev.bestShadowScore, 0),
        asNonNegativeInt(item.bestShadowScore, 0)
      ),
      attemptsCount: Math.max(
        asNonNegativeInt(prev.attemptsCount, 0),
        asNonNegativeInt(item.attemptsCount, 0)
      ),
      updatedAt: newerIso,
    });
  }
  const listeningProgress = Array.from(listeningByKey.values());

  const charDetailsByKey = new Map<string, PracticedCharDetailRecord>();
  for (const item of [
    ...(existing.practicedCharDetails || []),
    ...(incoming.practicedCharDetails || []),
  ]) {
    if (
      !isPlainObject(item) ||
      typeof item.track !== 'string' ||
      typeof item.charKey !== 'string' ||
      !item.charKey.trim()
    ) {
      continue;
    }
    const key = `${item.track}:${item.charKey}`;
    const prev = charDetailsByKey.get(key);
    if (!prev) {
      charDetailsByKey.set(key, item as PracticedCharDetailRecord);
      continue;
    }
    charDetailsByKey.set(key, {
      ...(item as PracticedCharDetailRecord),
      strokeCount: Math.max(
        asNonNegativeInt(prev.strokeCount, 0),
        asNonNegativeInt(item.strokeCount, 0)
      ),
      practicedAt: pickNewerIso(
        typeof prev.practicedAt === 'string' ? prev.practicedAt : '',
        typeof item.practicedAt === 'string' ? item.practicedAt : ''
      ),
    });
  }
  const practicedCharDetails = Array.from(charDetailsByKey.values());

  const checkinsByDate = new Map<string, DailyCheckinRecord>();
  for (const item of [...(existing.dailyCheckins || []), ...(incoming.dailyCheckins || [])]) {
    if (!isPlainObject(item) || typeof item.dateIso !== 'string' || !item.dateIso.trim()) continue;
    const prev = checkinsByDate.get(item.dateIso);
    const minutes = asNonNegativeInt(item.completedMinutes, 0);
    const reviews = asNonNegativeInt(item.reviewsCount, 0);
    checkinsByDate.set(item.dateIso, {
      dateIso: item.dateIso,
      completedMinutes: prev ? Math.max(prev.completedMinutes, minutes) : minutes,
      reviewsCount: prev ? Math.max(prev.reviewsCount, reviews) : reviews,
    });
  }
  const dailyCheckins = Array.from(checkinsByDate.values()).sort((a, b) =>
    b.dateIso.localeCompare(a.dateIso)
  );

  const existingWeek = getWeekMondayIso(existingDate);
  const incomingWeek = getWeekMondayIso(incomingDate);
  const existingWeekly = asWeeklyCheckins(existing.weeklyCheckins);
  const incomingWeekly = asWeeklyCheckins(incoming.weeklyCheckins);
  const validDailyCheckins: Array<{ dateIso: string; week: string }> = [];
  let latestDailyWeek = '';
  for (const c of dailyCheckins) {
    const valid = asNullableDateIso(c.dateIso, null);
    if (!valid) continue;
    const week = getWeekMondayIso(valid);
    validDailyCheckins.push({ dateIso: valid, week });
    if (week > latestDailyWeek) latestDailyWeek = week;
  }
  const maxStreakWeek = existingWeek >= incomingWeek ? existingWeek : incomingWeek;
  const targetWeek = latestDailyWeek > maxStreakWeek ? latestDailyWeek : maxStreakWeek;
  const weeklyCheckins =
    targetWeek > maxStreakWeek
      ? [false, false, false, false, false, false, false]
      : existingWeek > incomingWeek
        ? existingWeekly
        : incomingWeek > existingWeek
          ? incomingWeekly
          : existingWeekly.map((v, i) => Boolean(v || incomingWeekly[i]));
  if (targetWeek) {
    for (const c of validDailyCheckins) {
      if (c.week === targetWeek) {
        weeklyCheckins[(new Date(`${c.dateIso}T00:00:00Z`).getUTCDay() + 6) % 7] = true;
      }
    }
  }

  const xpEarned = Math.max(existing.xpEarned, incoming.xpEarned);
  const longestStreak = Math.max(existing.longestStreak, incoming.longestStreak, streakDays);

  // When a fresh-start device without core progress merges minor offline items (e.g. a bookmark) into
  // an established profile, keep the established settings/notifications and ignore the default welcome chat.
  const isIncomingWithoutCore =
    keepExistingPrefs || (!hasCoreProgress(incoming) && hasCoreProgress(existing));
  const useExistingPrefs = isIncomingWithoutCore || (incoming.isFreshStart && !existing.isFreshStart);
  const prefs = useExistingPrefs ? existing : incoming;
  const readNotifIds = new Set(
    (existing.notifications || [])
      .filter((n) => isPlainObject(n) && typeof n.id === 'string' && n.unread === false)
      .map((n) => n.id)
  );
  const notifications = isIncomingWithoutCore
    ? existing.notifications
    : mergeById(existing.notifications, incoming.notifications).map((n) =>
        readNotifIds.has(n.id) ? { ...n, unread: false } : n
      );
  const incomingChat =
    useExistingPrefs || (existing.chatMessages?.length ?? 0) > 0
      ? (incoming.chatMessages || []).filter((m) => isPlainObject(m) && m.id !== 'welcome')
      : incoming.chatMessages;
  const chatMessages = mergeById(incomingChat, existing.chatMessages);
  const createdAt = existing.profile?.createdAt || incoming.profile?.createdAt || incoming.updatedAt;

  return {
    ...prefs,
    exportedAt: incoming.exportedAt,
    updatedAt: incoming.updatedAt,
    isFreshStart,
    currentLevelByTrack,
    savedGrammarIds,
    readNewsIds,
    practicedChars,
    customFlashcards,
    customNews,
    customQuizzes,
    customQuizSets,
    quizAttempts,
    listeningProgress,
    practicedCharDetails,
    studyHistory,
    dailyCheckins,
    weeklyCheckins,
    notifications,
    chatMessages,
    completedStages,
    grammarProgress,
    xpEarned,
    reviewsCompletedToday,
    streakDays,
    xpToday,
    lastStreakDate,
    longestStreak,
    streakFreezes,
    profile: {
      ...prefs.profile,
      createdAt,
      updatedAt: incoming.updatedAt,
      isFreshStart,
      currentLevelByTrack,
      completedStages,
      xpEarned,
      reviewsCompletedToday,
      lastActiveDate,
      streakDays,
      xpToday,
      lastStreakDate,
      longestStreak,
      streakFreezes,
    },
  };
}

function mergeById<T extends { id?: unknown }>(
  existingList: T[] | undefined,
  incomingList: T[] | undefined
): T[] {
  const seen = new Set<string>();
  const merged: T[] = [];
  for (const item of [...(incomingList || []), ...(existingList || [])]) {
    if (!isPlainObject(item) || typeof item.id !== 'string' || !item.id.trim()) continue;
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    merged.push(item as T);
  }
  return merged;
}

function hasNonEmptyCustomQuizzes(
  raw: Partial<Record<TrackKey, QuizQuestion[]>> | undefined
): boolean {
  if (!isPlainObject(raw)) return false;
  return Object.values(raw).some((list) => Array.isArray(list) && list.length > 0);
}

function hasCoreProgress(p: ProgressBackupPayload): boolean {
  return (
    !p.isFreshStart ||
    p.xpEarned > 0 ||
    p.streakDays > 0 ||
    p.longestStreak > 0 ||
    p.xpToday > 0 ||
    p.lastStreakDate !== null ||
    p.reviewsCompletedToday > 0 ||
    Object.keys(p.completedStages || {}).length > 0 ||
    Object.keys(p.grammarProgress || {}).length > 0 ||
    (p.studyHistory?.length ?? 0) > 0 ||
    (p.quizAttempts?.length ?? 0) > 0 ||
    (p.listeningProgress?.length ?? 0) > 0
  );
}

function hasProfileData(p: ProgressBackupPayload): boolean {
  return (
    hasCoreProgress(p) ||
    (p.dailyCheckins?.length ?? 0) > 0 ||
    (p.savedGrammarIds?.length ?? 0) > 0 ||
    (p.customFlashcards?.length ?? 0) > 0 ||
    (p.customNews?.length ?? 0) > 0 ||
    hasNonEmptyCustomQuizzes(p.customQuizzes) ||
    (p.customQuizSets?.length ?? 0) > 0 ||
    (p.readNewsIds?.length ?? 0) > 0 ||
    (p.practicedChars?.length ?? 0) > 0 ||
    (p.practicedCharDetails?.length ?? 0) > 0 ||
    (p.chatMessages || []).some(
      (m) => isPlainObject(m) && typeof m.id === 'string' && Boolean(m.id.trim()) && m.id !== 'welcome'
    )
  );
}

export interface UpsertProfileOptions {
  replace?: boolean;
  baseUpdatedAt?: string;
}

export function resolveUpsertProfileBackup(
  profileId: string,
  body: Record<string, unknown>,
  existing: ProgressBackupPayload | null,
  options?: UpsertProfileOptions,
  nowIso?: string
): ProgressBackupPayload {
  const replace = options?.replace === true;
  const saved = normalizeBackupPayload(profileId, body, replace ? null : existing, nowIso);
  if (replace) {
    if (existing?.profile?.createdAt) {
      return {
        ...saved,
        profile: {
          ...saved.profile,
          createdAt: existing.profile.createdAt,
        },
      };
    }
    return saved;
  }
  if (!existing) {
    return saved;
  }
  if (hasProfileData(existing)) {
    const incomingOnly = normalizeBackupPayload(profileId, body, null, saved.updatedAt);
    const existingHasCore = hasCoreProgress(existing);
    const matchesBase = Boolean(
      options?.baseUpdatedAt && existing.updatedAt && options.baseUpdatedAt === existing.updatedAt
    );
    if (!hasProfileData(incomingOnly)) {
      // Allow a synced client to delete its last bookmark/custom item when the profile has no core progress;
      // otherwise block an empty fresh-start push from wiping existing progress without replace: true.
      if (matchesBase && !existingHasCore) {
        return saved;
      }
      return existing;
    }
    // Client is pushing directly on top of the latest server snapshot (no concurrent edit):
    // let intentional unsaves, flashcard deletes, level downgrades, and check-in unchecks stick.
    if (matchesBase) {
      return saved;
    }
    return mergeProfileBackups(existing, saved, !hasCoreProgress(incomingOnly) && existingHasCore);
  }
  return saved;
}

function isDuplicateKeyError(err: unknown): boolean {
  return Boolean(
    err && typeof err === 'object' && 'code' in err && (err as { code?: unknown }).code === 11000
  );
}

const MAX_UPSERT_ATTEMPTS = 4; // initial attempt + up to 3 retries

export async function upsertProfileBackup(
  rawProfileId: string | null | undefined,
  body: Record<string, unknown>,
  options?: UpsertProfileOptions
): Promise<ProgressBackupPayload> {
  const connected = await connectMongo();
  const col = profilesCollection();
  if (!connected || !col) {
    throw new MongoDisconnectedError(lastMongoError || 'MongoDB is disconnected.');
  }

  const profileId = normalizeProfileId(rawProfileId);
  for (let attempt = 0; attempt < MAX_UPSERT_ATTEMPTS; attempt += 1) {
    const existingDoc = await col.findOne({ _id: profileId });
    const existing = existingDoc ? stripProfileDoc(existingDoc) : null;
    let nowMs = Date.now();
    if (existingDoc) {
      const updatedMs = Date.parse(existingDoc.updatedAt);
      const createdMs = Date.parse(existingDoc.profile?.createdAt || '');
      const prevMs = Math.max(
        Number.isFinite(updatedMs) ? updatedMs : -Infinity,
        Number.isFinite(createdMs) ? createdMs : -Infinity
      );
      if (Number.isFinite(prevMs) && nowMs <= prevMs) {
        nowMs = prevMs + 1;
      }
    }
    const nowIso = new Date(nowMs).toISOString();
    const saved = resolveUpsertProfileBackup(profileId, body, existing, options, nowIso);

    if (existingDoc) {
      if (saved === existing) {
        return saved;
      }
      const result = await col.updateOne(
        { _id: profileId, updatedAt: existingDoc.updatedAt },
        {
          $set: {
            profileId,
            ...saved,
          },
        },
        { upsert: false }
      );
      if (result.matchedCount === 1) {
        return saved;
      }
    } else {
      try {
        await col.insertOne({ _id: profileId, profileId, ...saved });
        return saved;
      } catch (err) {
        if (!isDuplicateKeyError(err)) {
          throw err;
        }
      }
    }
  }

  throw new ProfileConflictError('Profile was updated concurrently. Please retry syncing.');
}

export async function getCurriculumBundle(): Promise<CurriculumBundle> {
  const connected = await connectMongo();
  const col = curriculumCollection();
  if (!connected || !col) {
    return { ...buildSeedCurriculum(), source: 'fallback' };
  }

  await ensureCurriculumSeeded();
  const doc = await col.findOne({ _id: 'default' });
  if (!doc) {
    return { ...buildSeedCurriculum(), source: 'fallback' };
  }
  return stripCurriculumDoc(doc);
}

export async function upsertGrammarPointInCurriculum(
  grammarId: string,
  patch: Record<string, unknown>
): Promise<{ grammarPoint: GrammarPointItem; updatedAt: string }> {
  const connected = await connectMongo();
  const col = curriculumCollection();
  if (!connected || !col) {
    throw new MongoDisconnectedError(lastMongoError || 'MongoDB is disconnected.');
  }

  await ensureCurriculumSeeded();
  const doc = await col.findOne({ _id: 'default' });
  if (!doc) {
    throw new Error('Curriculum document not initialized.');
  }

  const nowIso = new Date().toISOString();
  const list = [...doc.grammarPoints];
  const idx = list.findIndex((g) => g.id === grammarId);

  let nextItem: GrammarPointItem;
  if (idx >= 0) {
    const prev = list[idx];
    nextItem = {
      ...prev,
      ...(typeof patch.title === 'string' ? { title: patch.title } : {}),
      ...(typeof patch.badge === 'string' ? { badge: patch.badge } : {}),
      ...(typeof patch.level === 'string' ? { level: patch.level } : {}),
      ...(typeof patch.pos === 'string' ? { pos: patch.pos } : {}),
      ...(typeof patch.srsStage === 'string' ? { srsStage: patch.srsStage } : {}),
      ...(typeof patch.srsStageNum === 'number' ? { srsStageNum: patch.srsStageNum } : {}),
      ...(typeof patch.score === 'number' ? { score: patch.score } : {}),
      ...(patch.status === 'pending' || patch.status === 'mastered' ? { status: patch.status } : {}),
      ...(typeof patch.nuance === 'string' ? { nuance: patch.nuance } : {}),
      ...(typeof patch.formality === 'string' ? { formality: patch.formality } : {}),
      ...(typeof patch.usage === 'string' ? { usage: patch.usage } : {}),
      ...(typeof patch.construction === 'string' ? { construction: patch.construction } : {}),
      ...(Array.isArray(patch.examples)
        ? { examples: patch.examples.filter((e): e is string => typeof e === 'string') }
        : {}),
      ...(typeof patch.meaningShort === 'string' ? { meaningShort: patch.meaningShort } : {}),
      ...(typeof patch.reviewsCount === 'number' ? { reviewsCount: patch.reviewsCount } : {}),
      ...(typeof patch.retention === 'string' ? { retention: patch.retention } : {}),
      track: asTrackKey(patch.track, prev.track),
      id: prev.id,
    };
    list[idx] = nextItem;
  } else {
    if (typeof patch.title !== 'string' || !patch.title.trim()) {
      throw new Error(`Grammar point "${grammarId}" not found, and "title" is required to create it.`);
    }
    nextItem = {
      id: grammarId,
      track: asTrackKey(patch.track, 'jlpt'),
      title: patch.title.trim(),
      badge: typeof patch.badge === 'string' ? patch.badge : 'Custom',
      level: typeof patch.level === 'string' ? patch.level : 'Custom',
      pos: typeof patch.pos === 'string' ? patch.pos : '',
      srsStage: typeof patch.srsStage === 'string' ? patch.srsStage : 'SRS Stage 1',
      srsStageNum: typeof patch.srsStageNum === 'number' ? patch.srsStageNum : 1,
      score: typeof patch.score === 'number' ? patch.score : 0,
      status: patch.status === 'mastered' ? 'mastered' : 'pending',
      nuance: typeof patch.nuance === 'string' ? patch.nuance : '',
      formality: typeof patch.formality === 'string' ? patch.formality : 'Standard',
      usage: typeof patch.usage === 'string' ? patch.usage : '',
      construction: typeof patch.construction === 'string' ? patch.construction : '',
      examples: Array.isArray(patch.examples)
        ? patch.examples.filter((e): e is string => typeof e === 'string')
        : [],
      meaningShort: typeof patch.meaningShort === 'string' ? patch.meaningShort : '',
      reviewsCount: typeof patch.reviewsCount === 'number' ? patch.reviewsCount : 0,
      retention: typeof patch.retention === 'string' ? patch.retention : '0.0%',
    };
    list.push(nextItem);
  }

  await col.updateOne(
    { _id: 'default' },
    {
      $set: {
        grammarPoints: list,
        updatedAt: nowIso,
      },
    }
  );

  return { grammarPoint: nextItem, updatedAt: nowIso };
}

export async function syncCurriculumBundle(
  patch: Record<string, unknown>
): Promise<CurriculumBundle> {
  const connected = await connectMongo();
  const col = curriculumCollection();
  if (!connected || !col) {
    throw new MongoDisconnectedError(lastMongoError || 'MongoDB is disconnected.');
  }

  await ensureCurriculumSeeded();
  const existing = await col.findOne({ _id: 'default' });
  const base = existing ? stripCurriculumDoc(existing) : buildSeedCurriculum();
  const nowIso = new Date().toISOString();

  const updated: Omit<CurriculumBundle, 'source'> = {
    id: 'default',
    version: typeof patch.version === 'number' ? patch.version : base.version,
    updatedAt: nowIso,
    trackMeta:
      patch.trackMeta && typeof patch.trackMeta === 'object' && !Array.isArray(patch.trackMeta)
        ? (patch.trackMeta as Record<TrackKey, TrackMeta>)
        : base.trackMeta,
    grammarPoints: Array.isArray(patch.grammarPoints)
      ? (patch.grammarPoints as GrammarPointItem[])
      : base.grammarPoints,
    flashcardsByTrack:
      patch.flashcardsByTrack &&
      typeof patch.flashcardsByTrack === 'object' &&
      !Array.isArray(patch.flashcardsByTrack)
        ? (patch.flashcardsByTrack as Record<TrackKey, FlashcardItem[]>)
        : base.flashcardsByTrack,
    srsItemsByTrack:
      patch.srsItemsByTrack &&
      typeof patch.srsItemsByTrack === 'object' &&
      !Array.isArray(patch.srsItemsByTrack)
        ? (patch.srsItemsByTrack as Record<TrackKey, SrsPromptItem[]>)
        : base.srsItemsByTrack,
    quizzesByTrack:
      patch.quizzesByTrack &&
      typeof patch.quizzesByTrack === 'object' &&
      !Array.isArray(patch.quizzesByTrack)
        ? (patch.quizzesByTrack as Record<TrackKey, { daily: QuizQuestion[]; mini: QuizQuestion[] }>)
        : base.quizzesByTrack,
    newsByTrack:
      patch.newsByTrack && typeof patch.newsByTrack === 'object' && !Array.isArray(patch.newsByTrack)
        ? (patch.newsByTrack as Record<TrackKey, NewsArticle[]>)
        : base.newsByTrack,
    kanjiVocabByTrack:
      patch.kanjiVocabByTrack &&
      typeof patch.kanjiVocabByTrack === 'object' &&
      !Array.isArray(patch.kanjiVocabByTrack)
        ? (patch.kanjiVocabByTrack as Record<
            TrackKey,
            { chars: CharPracticeItem[]; vocab: VocabItem[] }
          >)
        : base.kanjiVocabByTrack,
    listeningByTrack:
      patch.listeningByTrack &&
      typeof patch.listeningByTrack === 'object' &&
      !Array.isArray(patch.listeningByTrack)
        ? (patch.listeningByTrack as Record<TrackKey, ListeningExercise>)
        : base.listeningByTrack,
    defaultSavedIds: Array.isArray(patch.defaultSavedIds)
      ? asStringArray(patch.defaultSavedIds, base.defaultSavedIds)
      : base.defaultSavedIds,
    initialNotifications: Array.isArray(patch.initialNotifications)
      ? (patch.initialNotifications as NotificationItem[])
      : base.initialNotifications,
    assets:
      patch.assets && typeof patch.assets === 'object' && !Array.isArray(patch.assets)
        ? {
            heroNewsImage:
              typeof (patch.assets as Record<string, unknown>).heroNewsImage === 'string'
                ? ((patch.assets as Record<string, unknown>).heroNewsImage as string)
                : base.assets.heroNewsImage,
            kenjiAvatarImage:
              typeof (patch.assets as Record<string, unknown>).kenjiAvatarImage === 'string'
                ? ((patch.assets as Record<string, unknown>).kenjiAvatarImage as string)
                : base.assets.kenjiAvatarImage,
          }
        : base.assets,
  };

  await col.updateOne(
    { _id: 'default' },
    { $set: { _id: 'default', ...updated } },
    { upsert: true }
  );

  return { ...updated, source: 'mongodb' };
}
