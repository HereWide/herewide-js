/**
 * Where this package only tells you something (onEvent, onError, onSignIn, onWebhook, onReject, waitUntil, a log, a store's `say`), what your
 * function gives back is never waited for. Where it is async and fails later, nothing comes of it. Left alone, such a failure ends the whole server
 * process, after the booking was made: independent readers found that in one place after another on 24 and 25 December 2026, each with a copy of
 * this line of its own. Hence one function.
 *
 * What it gives back may also hold such promises one level in: a list of them (sinks.map(async …)), or { saved: promise }. They are held as well (found
 * by the sixteenth reader on 25 December 2026). True: there was a promise, itself or inside.
 */
export function quiet(v: unknown, depth = 0): boolean {
  try {
    if (v === null || (typeof v !== 'object' && typeof v !== 'function')) return false;
    const then: unknown = (v as { then?: unknown }).then;
    if (typeof then !== 'function') return inside(v);
    // What then() itself gives back may fail as well (a then that is async): held too, a few levels down and no further.
    const more: unknown = (then as (this: unknown, a: undefined, b: () => undefined) => unknown).call(v, undefined, () => undefined);
    if (depth < 3) quiet(more, depth + 1);
  } catch { /* a then that throws when it is read or called */ }
  return true;
}

/** A real promise. An object that only has a then() (a query that begins when it is awaited) fails nobody who does not call it: inside a value it is left alone. */
export function isPromise(v: unknown): boolean {
  try { return typeof v === 'object' && v !== null && (v instanceof Promise || Object.prototype.toString.call(v) === '[object Promise]'); } catch { return false; }
}

/** Holds every promise inside a value: its own fields and list items, four levels down and 2,000 objects at most. Only what is there already is looked at:
 *  a getter is not called, so nothing of yours is run by this and nothing is read twice. Never throws. */
function inside(v: object): boolean {
  const all = new Map<unknown, number>([[v, 0]]); let found = false;
  for (const [x, depth] of all) { // what is added meanwhile is met too
    const add = (y: unknown): void => { if (y !== null && typeof y === 'object' && all.size < 2000 && !all.has(y)) all.set(y, depth + 1); };
    try {
      if (depth > 0 && isPromise(x)) { found = true; quiet(x); continue; }
      if (depth === 4 || ArrayBuffer.isView(x)) continue;
      if (Array.isArray(x)) for (let i = 0; i < Math.min(x.length, 100_000) && all.size < 2000; i += 1) add(x[i]);
      else if (x instanceof Map || x instanceof Set) for (const y of x.values()) { if (all.size >= 2000) break; add(y); }
      else for (const k of Object.keys(x as object)) add(Object.getOwnPropertyDescriptor(x, k)?.value);
    } catch { /* something that cannot be looked at (a proxy that was shut) */ }
  }
  return found;
}

/** A promise, or anything else that is awaited: where a plain value belongs, an await was forgotten. Reading `then` may itself throw: then it is none. */
export function isThenable(v: unknown): boolean {
  try { return v !== null && (typeof v === 'object' || typeof v === 'function') && typeof (v as { then?: unknown }).then === 'function'; } catch { return false; }
}
