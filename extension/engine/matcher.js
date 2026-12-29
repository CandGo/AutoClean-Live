// Frames are 10 ms apart. Matching is separate from display masking.
function phrases(text) {
  return [...new Set(text.split(/\r?\n/).map(s => s.trim().toLowerCase())
    .filter(s => s.length && s.length <= 80))].sort((a, b) => b.length - a.length);
}
class Matcher {
  constructor(settings) {
    this.words = phrases(settings.words);
    this.allowed = phrases(settings.allowed);
    this.delay = Number(settings.delay);
    this.tokens = [];
  }
  setWords(words) {
    this.words = phrases(words);
    // Keep caption history and in-flight masks, but don't retroactively beep old speech.
    for (const token of this.tokens) token.beforeEdit = true;
  }
  push(batch, now) {
    this.tokens.push(...batch.map(({text, frame}) => ({text, frame, masked: false})));
    if (this.tokens.length > 200) this.tokens.splice(0, this.tokens.length - 200);
    const hits = [], offsets = [];
    let text = '';
    for (const token of this.tokens) {
      const lower = token.text.toLowerCase();
      for (let i = 0; i < lower.length; i++) offsets.push(token);
      text += lower;
    }
    for (const word of this.words) {
      for (let i = text.indexOf(word); i >= 0; i = text.indexOf(word, i + 1)) {
        const end = i + word.length;
        const span = offsets.slice(i, end);
        if (span.at(-1).beforeEdit || span.every(t => t.masked)) continue;
        const first = span[0].frame, last = span.at(-1).frame;
        // If a longer exception is still possible, allow limited lookahead.
        const exempt = this.allowed.some(phrase => {
          for (let j = phrase.indexOf(word); j >= 0; j = phrase.indexOf(word, j + 1)) {
            const start = i - j;
            if (start < 0) continue;
            if (text.startsWith(phrase, start)) return true;
            if (now - last < 35 && phrase.startsWith(text.slice(start))) return true;
          }
          return false;
        });
        if (exempt) continue;
        for (const token of span) token.masked = true;
        hits.push({type: 'mute', start: Math.max(0, first * 160 - (this.delay <= 1 ? 1600 : 2400)),
          end: last * 160 + (this.delay <= 1 ? 1300 : 1600)});
      }
    }
    return hits;
  }
  caption(playhead, mask) {
    const recent = this.tokens.filter(t => t.frame <= playhead && t.frame > playhead - 500);
    if (!recent.length || playhead - recent.at(-1).frame > 180) return '';
    const text = recent.map(t => mask && t.masked ? '·'.repeat([...t.text].length) : t.text).join('');
    return [...text].slice(-60).join('');
  }
}
