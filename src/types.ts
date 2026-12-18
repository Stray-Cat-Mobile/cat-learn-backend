export type SrsRating = 'Again' | 'Hard' | 'Good' | 'Easy';
export type SrsMultiplierKey = '0.75x' | '1.0x' | '1.25x' | '1.5x';

export interface GrammarProgressEntry {
  srsStageNum: number;
  srsStage: string;
  score: number;
  status: 'pending' | 'mastered';
  reviewsCount: number;
  correctCount: number;
  lastReviewedAt: string;
  dueAt?: string;
  nextDueLabel: string;
}

export interface StudyHistoryEntry {
  id: string;
  grammarId?: string;
  track: TrackKey;
  title: string;
  subtitle: string;
  dateLabel: string;
  xp: number;
  kind: 'srs' | 'flashcard' | 'test' | 'listening' | 'writing' | 'news';
}

export type TrackKey = 'jlpt' | 'toeic' | 'hsk' | 'topik';

export type RouteId =
  | 'review'
  | 'roadmap'
  | 'stats'
  | 'profile'
  | 'settings'
  | 'srs-session'
  | 'stage-practice'
  | 'flashcards'
  | 'tests'
  | 'daily-news'
  | 'kanji-vocab'
  | 'listening'
  | 'ai-studio'
  | 'grammar-list'
  | 'grammar-point'
  | 'saved'
  | 'notifications';

export type VoicePreset = 'keiko' | 'kenji' | 'haruka';
export type TranslationLang = 'English' | 'Vietnamese' | 'Japanese';
export type SyncStatus = 'synced' | 'syncing' | 'offline' | 'error';

export interface TrackMetaInfo {
  key: TrackKey;
  shortName: string;
  nativeLabel: string;
  levelBadge: string;
  themeName: string;
  swatchColor: string;
  langCode: string;
  reviewSubtitle: string;
  pendingHeading: string;
  pendingCount: number;
  masteredCount: number;
  deckTitle: string;
  deckLearnedSummary: string;
  deckPct: string;
  newsCardSub: string;
  kvTitle: string;
  kvSub: string;
  kvBadge: string;
  kvTabLabel: string;
  listenCardSub: string;
  statsPathLabel: string;
  statsPathTitle: string;
  statsLearned: string;
  statsPassed: string;
  statsPending: string;
  dailyTestTitle: string;
  dailyTestDesc: string;
  srsSessionTitle: string;
  srsInputLabel: string;
  aiTrackName: string;
  aiLevels: string[];
  aiDefaultLevel: string;
  aiPromptChips: string[];
}

export interface GrammarPointItem {
  id: string;
  track: TrackKey;
  title: string;
  badge: string;
  level: string;
  pos: string;
  srsStage: string;
  srsStageNum: number;
  score: number;
  status: 'pending' | 'mastered';
  nuance: string;
  formality: string;
  usage: string;
  construction: string;
  examples: string[];
  meaningShort: string;
  reviewsCount: number;
  correctCount?: number;
  dueAt?: string;
  retention: string;
}

export interface FlashcardItem {
  id: string;
  track: TrackKey;
  lang: string;
  level?: string;
  stage: string;
  pattern: string;
  pos: string;
  meaning: string;
  nuance: string;
  jp: string;
  en: string;
  isCustom?: boolean;
  srsStageNum?: number;
  reviewsCount?: number;
  correctCount?: number;
  lastReviewedAt?: string;
  dueAt?: string;
}

export interface SrsPromptItem {
  id: string;
  grammarId: string;
  level?: string;
  stage: string;
  before: string;
  blank: string;
  after: string;
  en: string;
  hint: string;
  speech: string;
}

export interface QuizQuestion {
  cat: string;
  level?: string;
  prompt: string;
  en: string;
  options: string[];
  answer: number;
}

export interface QuizSet {
  key: string;
  title: string;
  questions: QuizQuestion[];
}

export interface CustomQuizSet {
  id: string;
  track: TrackKey;
  title: string;
  questions: QuizQuestion[];
  createdAt: string;
}

export interface QuizAttempt {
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

export interface NewsSegment {
  text: string;
  ruby?: string;
  dictWord?: {
    word: string;
    reading: string;
    meaning: string;
  };
  grammarId?: string;
}

export interface NewsArticle {
  id: string;
  track: TrackKey;
  lang: string;
  level?: string;
  badge: string;
  date: string;
  readTime: string;
  titleSegments: NewsSegment[];
  paragraphs: NewsSegment[][];
  translation: string;
  speech: string;
  grammarIds: string[];
  isCustom?: boolean;
}

export interface CharPracticeItem {
  ch: string;
  level?: string;
  meaning: string;
  readings: string;
  speak: string;
}

export interface PracticedCharEntry {
  track: TrackKey;
  charKey: string;
  strokeCount: number;
  practicedAt: string;
}

export interface VocabItem {
  word: string;
  level?: string;
  sub: string;
  speak: string;
  raw: string;
  reading: string;
  meaning: string;
}

export interface ListeningExercise {
  level?: string;
  badge: string;
  topic: string;
  native: string;
  trans: string;
  speech: string;
  q: string;
  opts: Array<{ text: string; ok: boolean }>;
  shadow: string;
}

export interface ListeningProgress {
  track: TrackKey;
  episodeId: string;
  comprehensionPassed: boolean;
  selectedAnswer?: number | null;
  bestShadowScore: number;
  attemptsCount: number;
  updatedAt: string;
}

export interface DailyCheckin {
  dateIso: string;
  completedMinutes: number;
  reviewsCount: number;
}

export interface NotificationItem {
  id: string;
  section: 'today' | 'earlier';
  icon: string;
  iconBgClass: string;
  title: string;
  body: string;
  time: string;
  unread: boolean;
  sfSymbol?: string;
  iconStyle?: string;
  targetRoute?: RouteId;
  targetGrammarId?: string;
  createdAt?: string;
}

export interface ChatMessage {
  id: string;
  sender: string;
  text: string;
  isUser: boolean;
  track?: TrackKey;
  createdAt?: string;
}

export type StageExerciseKind =
  | 'meaning-choice'
  | 'fill-blank'
  | 'sentence-build'
  | 'listen-match'
  | 'type-answer';

export interface StageExercise {
  id: string;
  kind: StageExerciseKind;
  grammarId: string;
  prompt: string;
  subtitle?: string;
  sentenceBefore?: string;
  sentenceAfter?: string;
  targetSpeech?: string;
  langCode: string;
  options?: string[];
  wordBank?: string[];
  correctAnswer: string;
  acceptedAnswers?: string[];
  explanation: string;
  hint?: string;
}

export interface LessonStage {
  id: string;
  track: TrackKey;
  level: string;
  order: number;
  title: string;
  subtitle: string;
  grammarIds: string[];
  isBoss: boolean;
  baseXp: number;
  icon: string;
}

export interface LevelStageGroup {
  track: TrackKey;
  level: string;
  stages: LessonStage[];
}

export interface StageCompletionRecord {
  stageId: string;
  track: TrackKey;
  level: string;
  stars: number;
  bestAccuracy: number;
  attempts: number;
  xpEarned: number;
  completedAt: string;
}

export interface StreakSnapshot {
  streakDays: number;
  longestStreak: number;
  xpToday: number;
  dailyXpGoal: number;
  lastStreakDate: string | null;
  streakFreezes: number;
  completedToday: boolean;
  streakExtendedToday?: boolean;
  freezeUsed?: boolean;
}

export interface StageRewardResult {
  passed: boolean;
  accuracyPct: number;
  stars: 0 | 1 | 2 | 3;
  baseXp: number;
  comboBonus: number;
  accuracyBonus: number;
  firstClearBonus: number;
  totalXp: number;
}

export interface StreakUpdateResult {
  nextState: StreakSnapshot;
  streakExtendedToday: boolean;
  freezeUsed: boolean;
  dailyGoalJustReached: boolean;
}

export interface XPLevelInfo {
  level: number;
  title: string;
  xpIntoLevel: number;
  xpForNextLevel: number;
  progressPct: number;
}

export interface ProfileRecord {
  id: string;
  learnerName: string;
  activeTrack: TrackKey;
  currentLevelByTrack?: Record<TrackKey, string>;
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
  completedStages?: Record<string, StageCompletionRecord>;
  xpToday?: number;
  dailyXpGoal?: number;
  lastStreakDate?: string | null;
  longestStreak?: number;
  streakFreezes?: number;
  createdAt: string;
  updatedAt: string;
}

export interface ProgressBackupPayload {
  version: number;
  exportedAt: string;
  updatedAt?: string;
  learnerName: string;
  activeTrack: TrackKey;
  currentLevelByTrack?: Record<TrackKey, string>;
  xpEarned: number;
  reviewsCompletedToday: number;
  srsMultiplier: SrsMultiplierKey;
  dailyGoalMinutes: number;
  savedGrammarIds: string[];
  grammarProgress: Record<string, GrammarProgressEntry>;
  customFlashcards: FlashcardItem[];
  customNews: NewsArticle[];
  customQuizzes: Partial<Record<TrackKey, QuizQuestion[]>>;
  customQuizSets?: CustomQuizSet[];
  readNewsIds: string[];
  quizAttempts: QuizAttempt[];
  listeningProgress: ListeningProgress[];
  practicedChars: string[];
  practicedCharDetails?: PracticedCharEntry[];
  studyHistory: StudyHistoryEntry[];
  dailyCheckins?: DailyCheckin[];
  weeklyCheckins: boolean[];
  notifications: NotificationItem[];
  chatMessages: ChatMessage[];
  streakDays: number;
  isFreshStart: boolean;
  darkMode: boolean;
  voicePreset: VoicePreset;
  vacationMode: boolean;
  hapticsEnabled: boolean;
  translationLang: TranslationLang;
  furiganaOn: boolean;
  completedStages?: Record<string, StageCompletionRecord>;
  xpToday?: number;
  dailyXpGoal?: number;
  lastStreakDate?: string | null;
  longestStreak?: number;
  streakFreezes?: number;
  profile?: ProfileRecord;
}

export interface CurriculumBundle {
  id: string;
  version: number;
  updatedAt: string;
  source?: 'mongodb' | 'fallback';
  trackMeta: Record<TrackKey, TrackMetaInfo>;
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

export interface CloudHealthInfo {
  ok: boolean;
  status: string;
  db: 'mongodb' | 'disconnected';
  profileCount: number;
  curriculumCount: number;
  geminiConfigured?: boolean;
  error?: string;
}
