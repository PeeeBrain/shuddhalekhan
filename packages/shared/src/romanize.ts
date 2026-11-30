/**
 * How transcripts in Devanagari reach the user. Sarvam writes `roman` and `codemix` itself; every other provider's
 * Devanagari is converted by `loadRomanizer`, which has no code-mixed form.
 */
export const TRANSCRIPT_SCRIPTS = ['native', 'roman', 'codemix'] as const;
export type TranscriptScript = (typeof TRANSCRIPT_SCRIPTS)[number];

const CONSONANTS: Record<string, string> = {
  क: 'k', ख: 'kh', ग: 'g', घ: 'gh', ङ: 'n', च: 'ch', छ: 'chh', ज: 'j', झ: 'jh', ञ: 'n',
  ट: 't', ठ: 'th', ड: 'd', ढ: 'dh', ण: 'n', त: 't', थ: 'th', द: 'd', ध: 'dh', न: 'n',
  प: 'p', फ: 'ph', ब: 'b', भ: 'bh', म: 'm', य: 'y', र: 'r', ऱ: 'r', ल: 'l', ळ: 'l', व: 'v',
  श: 'sh', ष: 'sh', स: 's', ह: 'h', ऩ: 'n', ऴ: 'l',
};
// NFC splits these into consonant + nukta, so the pair is looked up after normalizing.
const NUKTA_CONSONANTS: Record<string, string> = { क: 'q', ख: 'kh', ग: 'g', ज: 'z', फ: 'f', ड: 'd', ढ: 'dh', य: 'y' };
const VOWELS: Record<string, string> = {
  अ: 'a', आ: 'aa', इ: 'i', ई: 'i', उ: 'u', ऊ: 'u', ऋ: 'ru', ए: 'e', ऐ: 'ai', ओ: 'o', औ: 'au',
  ॲ: 'a', ऍ: 'e', ऑ: 'o', ॐ: 'om',
};
const VOWEL_SIGNS: Record<string, string> = {
  'ा': 'a', 'ि': 'i', 'ी': 'i', 'ु': 'u', 'ू': 'u', 'ृ': 'ru', 'े': 'e', 'ै': 'ai', 'ो': 'o', 'ौ': 'au', 'ॅ': 'e', 'ॉ': 'o',
};
const VIRAMA = '्';
const NUKTA = '़';
const LABIALS = new Set(['p', 'ph', 'b', 'bh', 'm', 'f']);

/** One written syllable. `vowel` is null for the inherent "a", '' after a virama. */
type Unit = { consonant: string; vowel: string | null; nasal: boolean };

/** Casual Latin spelling by rule: "a" for long ā inside words, and the silent inherent "a" dropped. */
function spell(word: string, hindi: boolean): string {
  const units: Unit[] = [];
  const chars = [...word];
  for (let index = 0; index < chars.length; index++) {
    const char = chars[index]!;
    const last = units.at(-1);
    if (char === 'क' && chars[index + 1] === VIRAMA && chars[index + 2] === 'ष') {
      units.push({ consonant: 'ksh', vowel: null, nasal: false });
      index += 2;
    } else if (char === 'ज' && chars[index + 1] === VIRAMA && chars[index + 2] === 'ञ') {
      units.push({ consonant: hindi ? 'gy' : 'dny', vowel: null, nasal: false });
      index += 2;
    } else if (CONSONANTS[char]) {
      const nukta = chars[index + 1] === NUKTA;
      units.push({ consonant: (nukta && NUKTA_CONSONANTS[char]) || CONSONANTS[char], vowel: null, nasal: false });
      if (nukta) index++;
    } else if (VOWELS[char]) {
      units.push({ consonant: '', vowel: VOWELS[char], nasal: false });
    } else if (last && char === VIRAMA) {
      last.vowel = '';
    } else if (last && VOWEL_SIGNS[char] !== undefined) {
      last.vowel = VOWEL_SIGNS[char];
    } else if (last && (char === 'ं' || char === 'ँ')) {
      last.nasal = true;
    } else if (char === 'ः') {
      units.push({ consonant: 'h', vowel: '', nasal: false });
    }
    // Anything else (avagraha, Vedic accents) is dropped, so Roman output holds no Devanagari.
  }
  // Schwa deletion: drop the final inherent "a", and a medial one between two sounded syllables (कारभार → karbhar).
  for (let index = units.length - 1; index >= 0; index--) {
    const unit = units[index]!;
    if (unit.vowel !== null || unit.nasal || !unit.consonant) continue;
    const previous = units[index - 1];
    const next = units[index + 1];
    if (index === units.length - 1 ? units.length > 1
      : previous !== undefined && previous.vowel !== '' && next !== undefined && Boolean(next.vowel)) unit.vowel = '';
  }
  return units.map((unit, index) => {
    const vowel = unit.vowel ?? 'a';
    const nasal = unit.nasal ? (LABIALS.has(units[index + 1]?.consonant ?? '') ? 'm' : 'n') : '';
    return unit.consonant + vowel + nasal;
  }).join('');
}

type Romanize = (text: string, language: string) => string;
let romanizer: Promise<Romanize> | undefined;

/**
 * Loads the word list once and returns a function that writes Devanagari in casual Latin spelling ("tu kasa aahes"),
 * leaving every other script as it is, so Latin text passes through unchanged. Common Marathi words use their most
 * frequent human spelling; others are spelled by rule. Hindi (`language` "hi" or "hi-IN") spells ज्ञ "gy" ("gyan")
 * where Marathi spells it "dny"; any other language, including auto-detect, is treated as Marathi.
 */
export function loadRomanizer(): Promise<Romanize> {
  romanizer ??= import('./romanize-words').then(({ ROMANIZED_WORDS }) => createRomanizer(ROMANIZED_WORDS));
  return romanizer;
}

/** `loadRomanizer` with the word list already in hand: iOS bundles it with this for native Dictation. */
export function createRomanizer(list: string): Romanize {
  const words = new Map(list.split('\n').map(line => {
    const [word = '', roman = ''] = line.split('\t');
    return [word, roman];
  }));
  return (text, language) => {
    // The danda alone doesn't count: Bengali and other scripts share it.
    if (!/[\u0900-\u0963\u0966-\u097F]/u.test(text)) return text;
    const hindi = /^hi(?:-|$)/iu.test(language);
    return text
      // Joiners only pick a glyph form (र्‍य); they carry no sound and would split the word.
      .replace(/(?<=[\u0900-\u097F])[\u200C\u200D](?=[\u0900-\u097F])/gu, '')
      // Only a danda after Devanagari ends a Devanagari sentence; Bengali text keeps its own.
      .replace(/(?<=[\u0900-\u0963\u0966-\u097F]\s*)[\u0964\u0965]/gu, '.')
      // Only Devanagari is normalized, so other scripts keep their exact code points.
      .replace(/[\u0900-\u0963\u0970-\u097F]+/gu, raw => {
        const word = raw.normalize('NFC');
        return (hindi && word.includes('ज्ञ') ? undefined : words.get(word)) ?? spell(word, hindi);
      })
      .replace(/[\u0966-\u096F]/gu, digit => String((digit.codePointAt(0) ?? 0x0966) - 0x0966));
  };
}

/** The rule speller alone, for building the word list from data; transcripts go through `loadRomanizer`. */
export const spellDevanagariWord = (word: string) => spell(word.normalize('NFC'), false);
