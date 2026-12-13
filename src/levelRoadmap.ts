import type { TrackKey } from './types.js';

export const TRACK_LEVELS: Record<TrackKey, string[]> = {
  jlpt: ['JLPT N5', 'JLPT N4', 'JLPT N3', 'JLPT N2', 'JLPT N1'],
  toeic: ['TOEIC 450', 'TOEIC 600', 'TOEIC 750', 'TOEIC 900'],
  hsk: ['HSK 1', 'HSK 2', 'HSK 3', 'HSK 4', 'HSK 5', 'HSK 6'],
  topik: ['TOPIK I (1-2)', 'TOPIK II (3-4)', 'TOPIK II (5-6)'],
};

export const DEFAULT_LEVEL_BY_TRACK: Record<TrackKey, string> = {
  jlpt: 'JLPT N5',
  toeic: 'TOEIC 450',
  hsk: 'HSK 1',
  topik: 'TOPIK I (1-2)',
};

export const LEVEL_DESCRIPTIONS: Record<TrackKey, Record<string, string>> = {
  jlpt: {
    'JLPT N5': 'Core particles, basic verb & adjective conjugation, and everyday expressions.',
    'JLPT N4': 'Conversational forms, potential, volitional, and giving/receiving verbs.',
    'JLPT N3': 'Intermediate nuance, moral obligation, cause/effect, and natural dialogue.',
    'JLPT N2': 'Formal written structures, news grammar, and business Japanese expressions.',
    'JLPT N1': 'Advanced literary, academic, and nuanced native-level grammar patterns.',
  },
  toeic: {
    'TOEIC 450': 'Essential workplace tenses, subject-verb agreement, and core office vocabulary.',
    'TOEIC 600': 'Conditionals, relative clauses, passive voice, and everyday business emails.',
    'TOEIC 750': 'Contrast connectors, modal obligations, Part 5 traps, and project reports.',
    'TOEIC 900': 'Executive idioms, inversion, subjunctive mood, and complex contract language.',
  },
  hsk: {
    'HSK 1': 'Basic SVO word order, 是/有, question particles, and foundational words.',
    'HSK 2': 'Aspect markers 了/着/过, comparisons with 比, and daily routines.',
    'HSK 3': 'Directional complements, basic 把 structures, and multi-clause narratives.',
    'HSK 4': 'Correlative conjunctions, full 把 disposal sentences, and intermediate fluency.',
    'HSK 5': 'Formal connectors, rhetorical patterns, and newspaper/essay comprehension.',
    'HSK 6': 'Classical literary markers, compressed idioms, and near-native expression.',
  },
  topik: {
    'TOPIK I (1-2)': 'Essential particles, polite -아/어요 endings, and basic daily connectors.',
    'TOPIK II (3-4)': 'Intermediate cause/effect, addition connectors, and essay structures.',
    'TOPIK II (5-6)': 'Advanced formal endings, academic discourse, and nuanced literary patterns.',
  },
};

const LEVEL_ALIASES: Record<TrackKey, Record<string, string>> = {
  jlpt: {
    n5: 'JLPT N5',
    'jlpt n5': 'JLPT N5',
    n4: 'JLPT N4',
    'jlpt n4': 'JLPT N4',
    n3: 'JLPT N3',
    'jlpt n3': 'JLPT N3',
    n2: 'JLPT N2',
    'jlpt n2': 'JLPT N2',
    n1: 'JLPT N1',
    'jlpt n1': 'JLPT N1',
  },
  toeic: {
    '450': 'TOEIC 450',
    'toeic 450': 'TOEIC 450',
    '600': 'TOEIC 600',
    'toeic 600': 'TOEIC 600',
    '750': 'TOEIC 750',
    'toeic 750': 'TOEIC 750',
    '900': 'TOEIC 900',
    'toeic 900': 'TOEIC 900',
  },
  hsk: {
    '1': 'HSK 1',
    hsk1: 'HSK 1',
    'hsk 1': 'HSK 1',
    '2': 'HSK 2',
    hsk2: 'HSK 2',
    'hsk 2': 'HSK 2',
    '3': 'HSK 3',
    hsk3: 'HSK 3',
    'hsk 3': 'HSK 3',
    '4': 'HSK 4',
    hsk4: 'HSK 4',
    'hsk 4': 'HSK 4',
    '5': 'HSK 5',
    hsk5: 'HSK 5',
    'hsk 5': 'HSK 5',
    '6': 'HSK 6',
    hsk6: 'HSK 6',
    'hsk 6': 'HSK 6',
  },
  topik: {
    'topik i': 'TOPIK I (1-2)',
    'topik 1': 'TOPIK I (1-2)',
    'topik 2': 'TOPIK I (1-2)',
    'topik i (1-2)': 'TOPIK I (1-2)',
    'topik ii': 'TOPIK II (3-4)',
    'topik 3': 'TOPIK II (3-4)',
    'topik 4': 'TOPIK II (3-4)',
    'topik ii (3-4)': 'TOPIK II (3-4)',
    'topik 5': 'TOPIK II (5-6)',
    'topik 6': 'TOPIK II (5-6)',
    'topik ii (5-6)': 'TOPIK II (5-6)',
  },
};

function resolveKnownLevel(track: TrackKey, level?: string | null): string | null {
  if (typeof level !== 'string') return null;
  const trimmed = level.trim();
  if (!trimmed) return null;
  const levels = TRACK_LEVELS[track] ?? TRACK_LEVELS.jlpt;
  if (levels.includes(trimmed)) return trimmed;
  const key = trimmed.toLowerCase().replace(/\s+/g, ' ');
  const alias = LEVEL_ALIASES[track]?.[key];
  if (alias && levels.includes(alias)) return alias;
  const caseMatch = levels.find((lvl) => lvl.toLowerCase() === key);
  return caseMatch ?? null;
}

export function getTrackLevels(track: TrackKey): string[] {
  return [...(TRACK_LEVELS[track] ?? TRACK_LEVELS.jlpt)];
}

export function normalizeTrackLevel(track: TrackKey, level?: string | null): string {
  return resolveKnownLevel(track, level) ?? DEFAULT_LEVEL_BY_TRACK[track];
}

export function getLevelIndex(track: TrackKey, level?: string | null): number {
  const resolved = resolveKnownLevel(track, level);
  if (!resolved) return -1;
  return (TRACK_LEVELS[track] ?? TRACK_LEVELS.jlpt).indexOf(resolved);
}

export function isLevelUnlocked(
  track: TrackKey,
  itemLevel?: string | null,
  currentLevel?: string | null
): boolean {
  if (typeof itemLevel !== 'string') return true;
  const trimmed = itemLevel.trim();
  if (!trimmed || trimmed.toLowerCase() === 'custom') return true;
  const itemIdx = getLevelIndex(track, trimmed);
  if (itemIdx < 0) return true;
  const currentIdx = getLevelIndex(track, normalizeTrackLevel(track, currentLevel));
  return itemIdx <= currentIdx;
}

export function getNextLevel(track: TrackKey, currentLevel?: string | null): string | null {
  const levels = TRACK_LEVELS[track] ?? TRACK_LEVELS.jlpt;
  const normalized = normalizeTrackLevel(track, currentLevel);
  const idx = levels.indexOf(normalized);
  if (idx < 0) return levels[0] ?? null;
  if (idx + 1 >= levels.length) return null;
  return levels[idx + 1];
}

export function normalizeLevelMap(
  raw?: Partial<Record<TrackKey, string>> | null
): Record<TrackKey, string> {
  return {
    jlpt: normalizeTrackLevel('jlpt', raw?.jlpt),
    toeic: normalizeTrackLevel('toeic', raw?.toeic),
    hsk: normalizeTrackLevel('hsk', raw?.hsk),
    topik: normalizeTrackLevel('topik', raw?.topik),
  };
}
