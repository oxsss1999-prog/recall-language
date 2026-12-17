/*
 * Words mode: learn a word as a triple (hanzi, pinyin, meaning).
 * Each card keeps its own level `ws`, separate from Learn mode's `s`:
 *   0 new            → look at all three, then hanzi → meaning
 *   1 knows meaning  → hanzi → pinyin (choices include wrong tones)
 *   2 knows reading  → meaning → type the pinyin
 *   3 mastered
 * A wrong answer drops the card back to 0.
 */
import { hidePinyin, pinyinOf, shuffle } from './learn';

export const DONE = 3;

const HAN_RUN = /[\u3400-\u9FFF\uF900-\uFAFF\u3000-\u303F\uFF01-\uFF1F]+/g;
const HAN = /[\u3400-\u9FFF\uF900-\uFAFF]/;
const TONED = /[āáǎàēéěèīíǐìōóǒòūúǔùǖǘǚǜ]/i;

/** { hanzi, pinyin, meaning } for a card, or null if one of the three is missing. */
export function wordOf(card) {
  const term = String(card.term || '');
  if (!HAN.test(term)) return null;
  const hanzi = (hidePinyin(term).match(HAN_RUN) || []).join(' ').trim();
  let pinyin = pinyinOf(card);
  if (!pinyin) {
    // "Wǒ xǐhuan guàngjiē. (我喜欢逛街。)" keeps the pinyin outside the characters.
    const rest = term.replace(HAN_RUN, ' ').replace(/[()（）]/g, ' ').replace(/\s+/g, ' ').trim();
    if (TONED.test(rest)) pinyin = rest;
  }
  const meaning = hidePinyin(card.def).trim();
  return hanzi && pinyin && meaning ? { hanzi, pinyin, meaning } : null;
}

const MARKS = { a: 'āáǎà', e: 'ēéěè', i: 'īíǐì', o: 'ōóǒò', u: 'ūúǔù', ü: 'ǖǘǚǜ' };
const LOOKUP = {};
Object.entries(MARKS).forEach(([base, list]) => [...list].forEach((ch, i) => { LOOKUP[ch] = [base, i + 1]; }));

/** "bǎozhèng" or "bao3 zheng4" → { letters: 'baozheng', tones: '34' }. Neutral tone (0/5) is ignored. */
export function parsePinyin(text) {
  let letters = '';
  let tones = '';
  const s = String(text || '').normalize('NFC').toLowerCase().replace(/u:|v/g, 'ü');
  for (const ch of s) {
    if (LOOKUP[ch]) { letters += LOOKUP[ch][0]; tones += LOOKUP[ch][1]; }
    else if (/[1-4]/.test(ch)) tones += ch;
    else if (/[a-zü]/.test(ch)) letters += ch;
  }
  return { letters, tones };
}

export function samePinyin(given, right, needTones) {
  const a = parsePinyin(given);
  const b = parsePinyin(right);
  return a.letters === b.letters && (!needTones || a.tones === b.tones);
}

/** Copies of `pinyin` that differ in exactly one tone mark. */
export function toneVariants(pinyin) {
  const chars = [...String(pinyin).normalize('NFC')];
  const out = [];
  chars.forEach((ch, i) => {
    const low = ch.toLowerCase();
    const hit = LOOKUP[low];
    if (!hit) return;
    [...MARKS[hit[0]]].forEach(alt => {
      if (alt === low) return;
      const next = chars.slice();
      next[i] = ch === low ? alt : alt.toUpperCase();
      out.push(next.join(''));
    });
  });
  return out;
}

const unique = (right, list, key) => {
  const seen = new Set([key(right)]);
  return list.filter(x => { const k = key(x); if (!k || seen.has(k)) return false; seen.add(k); return true; });
};

/** Four (or fewer) choices for a 'meaning' or 'pinyin' question. */
export function choicesFor(kind, card, cards) {
  const word = wordOf(card);
  const right = word[kind];
  const others = shuffle(cards.filter(k => k.id !== card.id)).map(wordOf).filter(Boolean).map(w => w[kind]);
  const same = x => String(x).toLowerCase().replace(/[\s.,!?。，！？'’]/g, '');
  // For pinyin, up to two choices differ only by tone; the rest come from other words.
  const tones = kind === 'pinyin' ? shuffle(toneVariants(right)).slice(0, 2) : [];
  let wrong = unique(right, [...tones, ...others], same);
  if (kind === 'pinyin' && wrong.length < 3) wrong = unique(right, [...wrong, ...shuffle(toneVariants(right))], same);
  return shuffle([right, ...wrong.slice(0, 3)]);
}

/** Next round: cards already in progress first, then new ones. */
export function pickRound(cards, size, random) {
  const order = random ? shuffle : x => x;
  const pool = cards.filter(k => wordOf(k) && (k.ws || 0) < DONE);
  return order(pool.filter(k => k.ws > 0)).concat(order(pool.filter(k => !k.ws))).slice(0, size).map(k => k.id);
}

export function stepFor(card, cards) {
  const level = card.ws || 0;
  if (level === 0) return { kind: 'intro', cardId: card.id };
  if (level === 1) return { kind: 'pinyin', cardId: card.id, options: choicesFor('pinyin', card, cards) };
  return { kind: 'type', cardId: card.id };
}
