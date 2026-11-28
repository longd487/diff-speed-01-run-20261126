// Faster drop-in for makefun-diff 1.0.0.
//
// Same script, byte for byte: common prefix, then common suffix, then Myers's
// greedy search from the first lines (deletion wins a tie, no edge-diagonal
// pruning, every equal run followed as far as it goes), then the same patch
// format (3 context lines, runs at most 6 kept lines apart share a hunk).
//
// Speed comes from removing the reference's per-cell object allocations:
//  - lines are interned into integer ids (a null-prototype object, created fresh
//    for each case and shared only between that case's two texts), so every line
//    comparison is int ===
//  - the Myers V arrays live in one flat Int32Array (V[d] at offset d*d),
//    storing consumed old-line counts (x); NEG means "no path on this
//    diagonal". The buffer is module-level scratch, allocated once and fully
//    overwritten by every search before any value is read (it carries no
//    information from one case to the next)
//  - the middle regions are copied into fresh Int32Arrays with a sentinel
//    terminator that equals no real line id, so the snake is a bare
//    `while (a[x] === b[y])` with no bounds checks (the terminators differ,
//    so it stops exactly at the end of either region)
//  - validity is a single post-check on the winning candidate: (x >>> 0) > N
//    catches both "no path" (NEG) and "deletion past the end of the old
//    text", and y > M catches "insertion past the end of the new text"; the
//    slow path recomputes those rare cells with the full validity logic
//  - no copies: prefix/suffix trim and the search work on index ranges, and
//    the patch is built from the split parts without ever materialising a
//    line string (op, content and newline are separate join elements)

// A text's lines as integer ids, plus the split parts for output.
// ids[i] is the interned id of parts[i]; the last line, when it has no
// trailing newline, carries ~id so it never equals a newline-terminated line.
// The intern table is a null-prototype object (faster than a Map here, and
// every string key is safe on it, including "__proto__"); it is created fresh
// for each case and shared only between that case's two texts, so nothing is
// carried from one case to the next.
function lineIds(text, intern) {
  const parts = text.split('\n');
  const last = parts.length - 1;
  const endsNL = parts[last] === '';
  const count = endsNL ? last : last + 1;
  const ids = new Int32Array(count);
  let nextId = intern.next;
  for (let i = 0; i < last; i++) {
    const s = parts[i];
    let id = intern.map[s];
    if (id === undefined) { id = nextId++; intern.map[s] = id; }
    ids[i] = id;
  }
  if (!endsNL) {
    const s = parts[last];
    let id = intern.map[s];
    if (id === undefined) { id = nextId++; intern.map[s] = id; }
    ids[last] = ~id;
  }
  intern.next = nextId;
  return { parts, ids, count, endsNL };
}

const KEEP = 0;
const DEL = -1;
const INS = 1;
const CONTEXT = 3;
const NEG = -1000000000;   // "no path on this diagonal" (never a real x)
const SENT_A = -2000000000; // terminator of the old middle region
const SENT_B = -2000000001; // terminator of the new middle region (differs)

// Reused flat V buffer: V[d] at offset d*d, Vcap is the largest d it holds.
let V = null;
let Vcap = 0;
function ensureV(capD) {
  if (V !== null && Vcap >= capD) return;
  let nc = Math.max(8192, capD);
  V = new Int32Array((nc + 1) * (nc + 1));
  Vcap = nc;
}

// Myers forward search on the middle regions a[0..N), b[0..M) (integer ids,
// each with a sentinel terminator at index N / M). Returns { D, kEnd } or
// null when the search outgrew the V buffer (the caller grows it and retries).
// The V buffer is left holding the search, for the backtrack.
function myersSearch(a, b, N, M) {
  const vv = V;
  const kEnd = N - M;
  let D = -1, kFound = 0;
  {
    let x = 0, y = 0;
    while (a[x] === b[y]) { x++; y++; }
    vv[0] = x;
    if (x === N && y === M) { D = 0; kFound = 0; }
  }
  outer:
  for (let d = 1; D < 0 && d <= N + M; d++) {
    if (d > Vcap) return null;
    const base = d * d, prev = (d - 1) * (d - 1);
    // k = -d: insertion only, from vv[prev] (diagonal -(d-1) at d-1).
    {
      let x = vv[prev];
      let y = x + d;
      if ((x >>> 0) > N || y > M) vv[base] = NEG;
      else {
        while (a[x] === b[y]) { x++; y++; }
        vv[base] = x;
        if (x === N && kEnd === -d) { D = d; kFound = -d; break; }
      }
    }
    // Inner diagonals: V[d-1][k-1] at prev + k + d - 2, V[d-1][k+1] at
    // prev + k + d, V[d][k] at base + k + d.
    let iRm = prev, iAd = prev + 2, iSt = base + 2;
    for (let k = -d + 2; k <= d - 2; k += 2, iRm += 2, iAd += 2, iSt += 2) {
      const rm = vv[iRm], ad = vv[iAd];
      let x = rm + 1 >= ad ? rm + 1 : ad;
      let y = x - k;
      if ((x >>> 0) > N || y > M) {
        // Rare: the winning candidate was invalid (no path, or the edit
        // ran past the end of a text). Recompute with the full validity
        // logic, exactly as the reference does.
        const canR = rm >= 0 && rm < N;
        const canA = ad >= 0 && ad - k <= M;
        if (!canR && !canA) { vv[iSt] = NEG; continue; }
        const byD = canR ? rm + 1 : NEG;
        const byI = canA ? ad : NEG;
        x = byD >= byI ? byD : byI;
        if (x < 0) { vv[iSt] = NEG; continue; }
        y = x - k;
      }
      while (a[x] === b[y]) { x++; y++; }
      vv[iSt] = x;
      if (x === N && k === kEnd) { D = d; kFound = k; break outer; }
    }
    // k = d: deletion only, from vv[prev + 2d - 2] (diagonal d-1 at d-1).
    {
      let x = vv[prev + 2 * d - 2] + 1;
      let y = x - d;
      if ((x >>> 0) > N || y > M) vv[base + 2 * d] = NEG;
      else {
        while (a[x] === b[y]) { x++; y++; }
        vv[base + 2 * d] = x;
        if (x === N && kEnd === d) { D = d; kFound = d; break; }
      }
    }
  }
  if (D < 0) throw new Error('makefun-diff: the search ended without reaching both ends');
  return { D, kEnd: kFound };
}

export function run(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('makefun-diff: the input is { old, new }, two strings');
  }
  const intern = { map: Object.create(null), next: 0 };
  const A = lineIds(input.old, intern);
  const B = lineIds(input.new, intern);
  const a = A.ids, b = B.ids;
  const n = A.count, m = B.count;

  // Common prefix, then common suffix of what is left.
  let prefix = 0;
  while (prefix < n && prefix < m && a[prefix] === b[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && a[n - 1 - suffix] === b[m - 1 - suffix]) suffix++;

  const a0 = prefix, a1 = n - suffix, b0 = prefix, b1 = m - suffix;
  const N = a1 - a0, M = b1 - b0;

  // Middle regions with sentinel terminators (a copy is O(N) and lets the
  // snake run without bounds checks).
  const aMid = new Int32Array(N + 1);
  aMid.set(a.subarray(a0, a1));
  aMid[N] = SENT_A;
  const bMid = new Int32Array(M + 1);
  bMid.set(b.subarray(b0, b1));
  bMid[M] = SENT_B;

  ensureV(8192);
  let found = myersSearch(aMid, bMid, N, M);
  while (found === null) {
    ensureV(Vcap * 2);
    found = myersSearch(aMid, bMid, N, M);
  }
  const { D, kEnd } = found;
  const v = V;

  // ---- Backtrack the exact forward path from the stored V arrays.
  const runs = [];
  let x = v[D * D + (kEnd + D)], y = x - kEnd, k = kEnd;
  for (let d = D; d >= 1; d--) {
    const prev = (d - 1) * (d - 1);
    const rm = k === -d ? NEG : v[prev + (k - 1) + (d - 1)];
    const ad = k === d ? NEG : v[prev + (k + 1) + (d - 1)];
    const canR = rm >= 0 && rm < N;
    const canA = ad >= 0 && ad - k <= M;
    const byD = canR ? rm + 1 : NEG;
    const byI = canA ? ad : NEG;
    let xStep, kind, pk;
    if (byD >= byI) { xStep = rm + 1; kind = DEL; pk = k - 1; }
    else { xStep = ad; kind = INS; pk = k + 1; }
    const keep = x - xStep;
    if (keep > 0) runs.push({ kind: KEEP, count: keep });
    runs.push({ kind, count: 1 });
    x = kind === DEL ? rm : ad;
    y = x - pk;
    k = pk;
  }
  if (x > 0) runs.push({ kind: KEEP, count: x });
  runs.reverse();
  const merged = [];
  for (const r of runs) {
    const last = merged[merged.length - 1];
    if (last !== undefined && last.kind === r.kind) last.count += r.count;
    else merged.push({ kind: r.kind, count: r.count });
  }

  // ---- Patch, same format as the reference.
  const all = [];
  if (prefix > 0) all.push({ kind: KEEP, count: prefix });
  for (const r of merged) all.push(r);
  if (suffix > 0) all.push({ kind: KEEP, count: suffix });

  const changes = [];
  let o = 0, p = 0, deleted = 0, inserted = 0;
  for (const r of all) {
    if (r.kind === KEEP) { o += r.count; p += r.count; continue; }
    let c = changes[changes.length - 1];
    if (c === undefined || c.o + c.dels !== o || c.p + c.ins !== p) {
      c = { o, p, dels: 0, ins: 0 };
      changes.push(c);
    }
    if (r.kind === DEL) { c.dels += r.count; o += r.count; deleted += r.count; }
    else { c.ins += r.count; p += r.count; inserted += r.count; }
  }
  const hunks = [];
  for (const c of changes) {
    const h = hunks[hunks.length - 1];
    const prevC = h !== undefined ? h[h.length - 1] : undefined;
    if (prevC !== undefined && c.o - (prevC.o + prevC.dels) <= 2 * CONTEXT) h.push(c);
    else hunks.push([c]);
  }

  const out = [`makefun-diff/1 old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
  for (const h of hunks) {
    const first = h[0], last = h[h.length - 1];
    const oldStart = Math.max(0, first.o - CONTEXT);
    const newStart = first.p - (first.o - oldStart);
    const after = Math.min(CONTEXT, n - (last.o + last.dels));
    const oldEnd = last.o + last.dels + after;
    const newEnd = last.p + last.ins + after;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let at = oldStart;
    for (const c of h) {
      for (; at < c.o; at++) out.push('=', A.parts[at], at < A.count - 1 || A.endsNL ? '\n' : '\n%\n');
      for (let i = 0; i < c.dels; i++) out.push('-', A.parts[c.o + i], c.o + i < A.count - 1 || A.endsNL ? '\n' : '\n%\n');
      for (let i = 0; i < c.ins; i++) out.push('+', B.parts[c.p + i], c.p + i < B.count - 1 || B.endsNL ? '\n' : '\n%\n');
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) out.push('=', A.parts[at], at < A.count - 1 || A.endsNL ? '\n' : '\n%\n');
  }
  return out.join('');
}
