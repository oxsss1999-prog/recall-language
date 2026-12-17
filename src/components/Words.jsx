import { useEffect, useRef, useState } from 'react';
import { local, saveSet } from '../lib/store';
import { DONE, LABEL, choicesFor, pickRound, planCycle, samePinyin, wordOf } from '../lib/words';
import { speak, stop } from '../lib/speech';
import * as sfx from '../lib/sfx';
import { confetti } from '../lib/confetti';
import { addXp } from '../lib/stats';
import { actionFor, keyLabel, usePrefs } from '../lib/prefs';
import Speak from './Speak.jsx';

const ROUND = 5;
const XP = 5; // per answer; a cycle has two

/** Chinese mode: see one of hanzi / pinyin / meaning, answer the other two. */
export default function Words({ set: initial, uid, go, toast }) {
  const [set, setSet] = useState(() => structuredClone(initial));
  const [o, setO] = useState(() => ({ tones: true, typing: false, shuffle: false, autoplay: true, ...local.get('recall.words', {}) }));
  const setOpt = patch => setO(prev => { const n = { ...prev, ...patch }; local.set('recall.words', n); return n; });

  // A step is one question. `i` is 0 or 1 within the cycle.
  const question = (cards, cycle, i) => {
    const card = cards.find(k => k.id === cycle.cardId);
    const kind = cycle.asks[i];
    const typed = kind === 'pinyin' && o.typing;
    return { ...cycle, i, kind, options: typed ? null : choicesFor(kind, cycle.clue, card, cards) };
  };
  const cycleFor = (cards, id) => {
    const card = cards.find(k => k.id === id);
    return card ? question(cards, { cardId: id, ...planCycle(card.wp), ok: true }, 0) : null;
  };
  const start = cards => {
    const [first, ...queue] = pickRound(cards, ROUND, o.shuffle);
    return { queue, step: cycleFor(cards, first), fb: null, asked: 0, right: 0 };
  };
  const [s, setS] = useState(() => start(initial.cards));
  const [draft, setDraft] = useState('');
  const combo = useRef(0);
  const best = useRef(0);
  const pendingXp = useRef(0);
  const prefs = usePrefs();
  const soundOn = local.get('recall.learn', {}).sound !== false; // same switch as Learn mode

  const cards = set.cards;
  const usable = cards.filter(wordOf);
  const mastered = usable.filter(k => (k.ws || 0) >= DONE).length;
  const card = s.step ? cards.find(k => k.id === s.step.cardId) : null;
  const word = card ? wordOf(card) : null;

  const persist = next => {
    setSet(next);
    saveSet(uid, next).catch(e => toast(`Couldn’t save progress: ${e.message}`));
  };

  const flush = () => {
    const xp = pendingXp.current;
    pendingXp.current = 0;
    if (xp) addXp(uid, xp, best.current).catch(() => {});
  };
  const flushRef = useRef(flush);
  flushRef.current = flush;
  useEffect(() => () => { stop(); flushRef.current(); }, []);
  useEffect(() => { if (!s.step) { flushRef.current(); if (s.asked && soundOn) sfx.fanfare(); } }, [s.step]); // eslint-disable-line react-hooks/exhaustive-deps

  // Autoplay would give the reading away, so it waits until the pinyin is on screen.
  // The speaker button and its shortcut always work.
  const step = s.step;
  const solved = step ? step.asks.slice(0, s.fb ? step.i + 1 : step.i) : [];
  const shown = step ? [step.clue, ...solved] : [];
  const audible = shown.includes('pinyin');
  useEffect(() => {
    if (word && o.autoplay && audible) speak(word.hanzi);
  }, [step?.cardId, step?.clue, audible]); // eslint-disable-line react-hooks/exhaustive-deps

  const grade = given => {
    if (s.fb) return;
    const { kind, i } = step;
    const correct = kind === 'pinyin' && !step.options ? samePinyin(given, word.pinyin, o.tones) : given === word[kind];
    const ok = step.ok && correct;
    // The card's level changes only when the cycle is over (or as soon as it is failed).
    const last = i === step.asks.length - 1;
    const level = !ok ? 0 : last ? Math.min(DONE, (card.ws || 0) + 1) : card.ws || 0;
    persist({ ...set, cards: cards.map(k => (k.id === card.id ? { ...k, ws: level, wp: step.clue } : k)) });
    if (correct) {
      combo.current += 1;
      best.current = Math.max(best.current, combo.current);
      pendingXp.current += XP;
      if (soundOn) sfx.correct(combo.current);
      if (last && level === DONE) confetti({ count: 50 });
    } else {
      combo.current = 0;
      if (soundOn) sfx.wrong();
    }
    setS({ ...s, step: { ...step, ok }, fb: { correct, given }, asked: s.asked + 1, right: s.right + (correct ? 1 : 0) });
  };

  const next = () => {
    setDraft('');
    if (step.i < step.asks.length - 1) {
      setS({ ...s, step: question(cards, step, step.i + 1), fb: null });
      return;
    }
    // Unfinished words go to the back of the queue until they are mastered.
    const queue = (card.ws || 0) < DONE ? [...s.queue, card.id] : s.queue;
    const [first, ...rest] = queue;
    setS({ ...s, queue: rest, step: cycleFor(cards, first), fb: null });
  };

  const live = useRef();
  live.current = { s, word, grade, next };
  useEffect(() => {
    const onKey = e => {
      if (e.target.matches('input, textarea, select') || e.metaKey || e.ctrlKey || e.altKey) return;
      const { s, word, grade, next } = live.current;
      // With the Korean keyboard on, S arrives as "ㄴ": fall back to the physical key.
      const hangul = /^[ㄱ-ㅎㅏ-ㅣ]$/.test(e.key) && e.code.startsWith('Key');
      const action = actionFor(hangul ? e.code.slice(3) : e.key);
      if (!action || !s.step) return;
      if (action === 'listen' && word) { e.preventDefault(); speak(word.hanzi); return; }
      if (action === 'next' && s.fb) { e.preventDefault(); next(); return; }
      if (!s.fb && s.step.options) {
        const i = ['opt1', 'opt2', 'opt3', 'opt4'].indexOf(action);
        if (i >= 0 && s.step.options[i] !== undefined) { e.preventDefault(); grade(s.step.options[i]); }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const restart = list => { setDraft(''); setS(start(list)); };
  const back = <button className="crumb" type="button" onClick={() => go('set', set.id)}>← {set.title || 'Untitled set'}</button>;

  if (!usable.length) {
    return (
      <>
        {back}
        <div className="panel stack">
          <h2>No complete words yet</h2>
          <p className="lede" style={{ margin: 0 }}>A card needs Chinese characters, pinyin and a meaning. Fill in “pinyin / hint” on the set page, or import with the “Term · Pinyin · Meaning” layout.</p>
        </div>
      </>
    );
  }

  const skipped = cards.length - usable.length;
  const view = (field, className) => (
    <span className={`${className} ${field === 'hanzi' ? 'zh' : field}`} lang={field === 'hanzi' ? 'zh-CN' : undefined}>{word[field]}</span>
  );

  return (
    <>
      {back}
      <div className="lhead">
        <span className="lmeta">중국어 · 단어 병음 뜻</span>
        <span className="lmeta">{mastered}/{usable.length} mastered</span>
      </div>
      <div className="bar"><span className="b2" style={{ width: `${(mastered / usable.length) * 100}%` }} /></div>

      {!step && (
        <div className="qcard stack">
          <h2>{mastered === usable.length ? 'Every word is mastered.' : 'Round done'}</h2>
          {s.asked > 0 && <p className="lede" style={{ margin: 0 }}>{s.right} of {s.asked} answers correct</p>}
          <div className="row">
            {mastered < usable.length
              ? <button className="btn primary big" type="button" autoFocus onClick={() => restart(cards)}>Next round</button>
              : <button className="btn primary" type="button" onClick={() => {
                  const reset = { ...set, cards: cards.map(k => ({ ...k, ws: 0 })) };
                  persist(reset);
                  restart(reset.cards);
                }}>Start over</button>}
            <button className="btn" type="button" onClick={() => go('set', set.id)}>Back to set</button>
          </div>
        </div>
      )}

      {step && word && (
        <div className={`qcard ${s.fb ? (s.fb.correct ? 'hit' : 'miss') : ''}`} key={`${step.cardId}-${step.i}-${s.asked - (s.fb ? 1 : 0)}`}>
          <div className="qlabel">
            <span>{LABEL[step.clue]} → {step.asks.map(a => LABEL[a]).join(' → ')}</span>
            <span className="qtag">{step.i + 1} / 2 · {LABEL[step.kind]} 맞히기</span>
          </div>
          <div className="prompt-row">
            <div className="prompt">
              {view(step.clue, 'clue')}
              {step.i === 1 && <div className="solved"><small>{LABEL[step.asks[0]]}</small>{view(step.asks[0], 'answered')}</div>}
            </div>
            <Speak text={word.hanzi} size="lg" />
          </div>

          {step.options && (
            <div className="opts">
              {step.options.map((x, i) => (
                <button key={i} type="button" disabled={!!s.fb} onClick={() => grade(x)}
                  className={`opt ${step.kind === 'hanzi' ? 'zh' : ''} ${!s.fb ? '' : x === word[step.kind] ? 'right' : x === s.fb.given ? 'wrong' : 'dim'}`}>
                  <span className="k">{keyLabel(prefs.keys[`opt${i + 1}`])}</span><span lang={step.kind === 'hanzi' ? 'zh-CN' : undefined}>{x}</span>
                </button>
              ))}
            </div>
          )}

          {!step.options && !s.fb && (
            <form className="wform" autoComplete="off" onSubmit={e => { e.preventDefault(); if (draft.trim()) grade(draft.trim()); }}>
              <input className="field" autoFocus value={draft} onChange={e => setDraft(e.target.value)}
                autoCapitalize="none" autoCorrect="off" spellCheck="false" lang="en"
                placeholder={o.tones ? 'e.g. ni3 hao3 (ü = v)' : 'e.g. ni hao (ü = v)'} aria-label="Pinyin" />
              <div className="row between">
                <button className="btn ghost" type="button" onClick={() => grade('')}>Don’t know</button>
                <button className="btn primary" type="submit">Answer</button>
              </div>
            </form>
          )}

          {s.fb && (
            <>
              <div className={`fb ${s.fb.correct ? 'good' : 'bad'}`}>
                <span className="h">{s.fb.correct ? 'Correct!' : 'Not quite.'}</span>
                {/* After the first question only its own answer is shown, so the second isn't spoiled. */}
                <span className="ans">
                  {step.i === 0 ? word[step.kind] : `${word.hanzi} · ${word.pinyin} · ${word.meaning}`}
                </span>
              </div>
              <div className="row between" style={{ marginTop: 14 }}>
                <span />
                <button className="btn primary" type="button" autoFocus onClick={next}>Continue</button>
              </div>
            </>
          )}
        </div>
      )}

      <div className="lfoot">
        <div className="opts-panel">
          <label className="switch"><input type="checkbox" checked={o.typing} onChange={e => setOpt({ typing: e.target.checked })} /> 병음 직접 입력</label>
          <label className="switch"><input type="checkbox" checked={o.tones} onChange={e => setOpt({ tones: e.target.checked })} /> 입력 시 성조 검사</label>
          <label className="switch"><input type="checkbox" checked={o.shuffle} onChange={e => setOpt({ shuffle: e.target.checked })} /> Shuffle new words</label>
          <label className="switch"><input type="checkbox" checked={o.autoplay} onChange={e => setOpt({ autoplay: e.target.checked })} /> Auto-play audio</label>
        </div>
        <span className="hint">
          {step?.options && !s.fb && <><kbd>{keyLabel(prefs.keys.opt1)}</kbd><kbd>{keyLabel(prefs.keys.opt2)}</kbd><kbd>{keyLabel(prefs.keys.opt3)}</kbd><kbd>{keyLabel(prefs.keys.opt4)}</kbd> answer · </>}
          <kbd>{keyLabel(prefs.keys.listen)}</kbd> listen{s.fb && <> · <kbd>{keyLabel(prefs.keys.next)}</kbd> continue</>}
        </span>
        {skipped > 0 && <span className="hint">{skipped} card{skipped > 1 ? 's' : ''} skipped (no pinyin or characters)</span>}
      </div>
    </>
  );
}
