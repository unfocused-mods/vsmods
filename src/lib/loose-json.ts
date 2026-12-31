// JSON as mod authors write it and the game accepts it: comments, trailing commas, single quotes, names without quotes.
export function parseLooseJson(text: string): unknown {
  let i = text.charCodeAt(0) === 0xfeff ? 1 : 0, depth = 0;
  const fail = (): never => { throw new SyntaxError(`Not valid JSON at line ${text.slice(0, i).split('\n').length}.`); };
  const skip = () => {
    for (;;) {
      while (/\s/.test(text[i] ?? '')) i++;
      if (text.startsWith('//', i)) { while (i < text.length && text[i] !== '\n') i++; } else if (text.startsWith('/*', i)) { const e = text.indexOf('*/', i + 2); if (e < 0) fail(); i = e + 2; } else return;
    }
  };
  const string = (): string => {
    const quote = text[i++]!; let out = '';
    for (;;) {
      const c = text[i++]; if (c === undefined) return fail(); if (c === quote) return out;
      if (c !== '\\') { out += c; continue; }
      const e = text[i++]; if (e === undefined) return fail();
      if (e === 'u') { const h = text.slice(i, i + 4); if (!/^[\da-f]{4}$/i.test(h)) fail(); out += String.fromCharCode(parseInt(h, 16)); i += 4; } else out += { n: '\n', t: '\t', r: '\r', b: '\b', f: '\f' }[e] ?? e;
    }
  };
  const bare = (): string => { const m = /^[\p{L}\p{N}_$.+-]+/u.exec(text.slice(i, i + 200)); if (!m) return fail(); i += m[0].length; return m[0]; };
  const value = (): unknown => {
    if (++depth > 50) fail(); skip(); const c = text[i]; let out: unknown;
    if (c === '{') {
      const o: Record<string, unknown> = Object.create(null); i++; skip();
      while (text[i] !== '}') { const k = text[i] === '"' || text[i] === "'" ? string() : bare(); skip(); if (text[i++] !== ':') fail(); o[k] = value(); skip(); if (text[i] === ',') { i++; skip(); } else if (text[i] !== '}') fail(); }
      i++; out = o;
    } else if (c === '[') {
      const a: unknown[] = []; i++; skip(); while (text[i] !== ']') { a.push(value()); skip(); if (text[i] === ',') { i++; skip(); } else if (text[i] !== ']') fail(); } i++; out = a;
    } else if (c === '"' || c === "'") out = string();
    else { const w = bare(); out = w === 'true' ? true : w === 'false' ? false : w === 'null' ? null : Number.isNaN(Number(w)) ? fail() : Number(w); }
    depth--; return out;
  };
  const out = value(); skip(); if (i < text.length) fail(); return out;
}
