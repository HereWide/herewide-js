/**
 * One page of your website as plain text, for an assistant that calls tools and has no browser: headings, lists, tables, links and forms, and nothing that a person
 * looking at the page would not see. It reads the page once from its start to its end and never runs anything in it.
 */
const SKIP = new Set(['template', 'svg', 'object', 'canvas', 'audio', 'video', 'math', 'datalist']);
/** Their content is text up to their own end tag, whatever it looks like: also inside something that is not shown. */
const RAW = new Set(['script', 'style', 'textarea', 'title', 'noscript', 'iframe', 'noframes', 'noembed', 'xmp']);
const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);
const BLOCK = new Set(['address', 'article', 'aside', 'blockquote', 'body', 'dd', 'details', 'div', 'dl', 'dt', 'fieldset', 'figcaption', 'figure', 'footer', 'header', 'legend', 'main', 'nav', 'ol', 'p', 'pre', 'section', 'summary', 'table', 'tbody', 'thead', 'tfoot', 'ul']);
const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: '\'', nbsp: ' ', pound: '£', euro: '€', cent: '¢', yen: '¥', copy: '©', reg: '®', trade: '™', ndash: '–', mdash: '—', hellip: '…', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', laquo: '«', raquo: '»', bull: '•', middot: '·', times: '×', deg: '°', frac12: '½', frac14: '¼', frac34: '¾', eacute: 'é', egrave: 'è', agrave: 'à', ccedil: 'ç', uuml: 'ü', ouml: 'ö', auml: 'ä', szlig: 'ß', ntilde: 'ñ', rarr: '→', larr: '←', check: '✓', shy: '', zwnj: '', zwj: '', lrm: '', rlm: '' };
export const decode = (s: string): string => s.replace(/&(?:#(\d{1,7})|#x([\da-f]{1,6})|([a-z][a-z\d]{1,10}));/gi, (all, dec: string | undefined, hex: string | undefined, name: string | undefined) => {
  if (name !== undefined) return Object.hasOwn(NAMED, name) ? NAMED[name]! : Object.hasOwn(NAMED, name.toLowerCase()) ? NAMED[name.toLowerCase()]! : all;
  const n = dec !== undefined ? Number(dec) : parseInt(hex!, 16);
  return n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : '';
});
/** Characters that show nothing, or turn text round: a person does not see them, so an assistant is not given them. */
// eslint-disable-next-line no-control-regex, no-misleading-character-class -- control characters are taken out, and joining ones by themselves, on purpose
const UNSEEN = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180b-\u180e\u200b-\u200f\u202a-\u202e\u2060-\u206f\u3164\ufe00-\ufe0f\ufeff\uffa0]|[\u{e0000}-\u{e0fff}]/gu;
export const unseen = (s: string): string => s.replace(UNSEEN, '');
const seen = (s: string) => unseen(decode(s));

interface Tag { name: string; close: boolean; attrs: Record<string, string>; end: number }
/** The tag that begins at `i`, or null when it is only a "<". */
function tagAt(h: string, i: number): Tag | null {
  const close = h[i + 1] === '/';
  let p = i + (close ? 2 : 1);
  const from = p;
  while (p < h.length && /[A-Za-z0-9:-]/.test(h[p]!)) p += 1;
  if (p === from || !/[A-Za-z]/.test(h[from]!)) return null;
  const name = h.slice(from, p).toLowerCase(), attrs: Record<string, string> = {};
  for (let n = 0; p < h.length; n += 1) {
    while (p < h.length && /[\s/]/.test(h[p]!)) p += 1;
    if (h[p] === '>' || p >= h.length) break;
    const a = p; while (p < h.length && !/[\s=>/]/.test(h[p]!)) p += 1;
    if (p === a) { p += 1; continue; }
    const key = h.slice(a, p).toLowerCase();
    let q = p; while (q < h.length && /\s/.test(h[q]!)) q += 1;
    let v = '';
    if (h[q] === '=') {
      q += 1; while (q < h.length && /\s/.test(h[q]!)) q += 1;
      const mark = h[q];
      if (mark === '"' || mark === '\'') { const e = h.indexOf(mark, q + 1); if (e < 0) return { name, close, attrs, end: h.length }; v = h.slice(q + 1, e); p = e + 1; } else { const s = q; while (q < h.length && !/[\s>]/.test(h[q]!)) q += 1; v = h.slice(s, q); p = q; }
    }
    if (n < 60 && !Object.hasOwn(attrs, key)) attrs[key] = v;
  }
  return { name, close, attrs, end: Math.min(p + 1, h.length) };
}
/** What a style attribute says, by property: the last word on each, as in a browser. */
function styleOf(text: string): Record<string, string> {
  const says: Record<string, string> = {}, firm = new Set<string>();
  const css = decode(text).slice(0, 20_000).replace(/\/\*[^]*?(?:\*\/|$)/g, ' ').replace(/\\(?:([\da-f]{1,6})\s?|([^\da-f\n]))/gi, (_, hex: string | undefined, c: string | undefined) => { const n = hex ? parseInt(hex, 16) : 0; return c ?? (n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : ''); });
  for (const part of css.split(';')) {
    const i = part.indexOf(':'); if (i < 1) continue;
    const k = part.slice(0, i).trim().toLowerCase(), raw = part.slice(i + 1).trim().toLowerCase(), v = raw.replace(/\s*!\s*important$/, '');
    if (!/^[a-z-]{1,40}$/.test(k) || !v || (firm.has(k) && v === raw)) continue;
    says[k] = v; if (v !== raw) firm.add(k);
  }
  return says;
}
const SEE_THROUGH = /^(?:transparent|(?:rgb|hsl)a?\([^()]*[,/]\s*(?:0|0?\.0+|0%)\s*\)|#[\da-f]{3}0|#[\da-f]{6}00)$/;
const none = (v: string | undefined, most = 0) => v !== undefined && /^[+-]?[\d.]/.test(v) && parseFloat(v) <= most;
const far = (v: string | undefined) => v !== undefined && /^-\s*[\d.]/.test(v) && parseFloat(v) <= (/(?:em|rem|vw|vh|%)$/.test(v) ? -90 : -900);
/** Not shown, by what the element itself says. What only a style sheet hides cannot be known here. */
function hidden(t: Tag): boolean {
  const a = t.attrs;
  if ('hidden' in a || 'popover' in a || /^\s*true\s*$/i.test(a['aria-hidden'] ?? '') || (t.name === 'dialog' && !('open' in a))) return true;
  if (!a.style) return false;
  const s = styleOf(a.style), cut = /hidden|clip/.test(`${s.overflow ?? ''} ${s['overflow-x'] ?? ''} ${s['overflow-y'] ?? ''}`), away = /absolute|fixed/.test(s.position ?? '');
  return s.display === 'none' || /^(?:hidden|collapse)$/.test(s.visibility ?? '') || s['content-visibility'] === 'hidden' || (none(s.opacity, /%$/.test(s.opacity ?? '') ? 2 : 0.02)) || none(s['font-size'], /^\s*[+-]?[\d.]+(?:px|pt)$/.test(s['font-size'] ?? '') ? 1 : 0) || /^0(?:[a-z%]*)(?:\/|\s|$)|\s0(?:[a-z%]*)(?:\/|\s)/.test(s.font ?? '')
    || (cut && [s.height, s.width, s['max-height'], s['max-width'], s['block-size'], s['inline-size']].some((v) => none(v, 1)))
    || far(s['text-indent']) || ((away || s.position === 'relative') && [s.left, s.top, s.right, s.bottom, s.inset?.split(/\s+/)[0]].some(far)) || [s['margin-left'], s['margin-top']].some(far)
    || (away && /^rect\(\s*(?:0|1px|auto)/.test(s.clip ?? '')) || /^(?:inset\(\s*(?:[5-9]\d|100)(?:\.\d+)?%|circle\(\s*0|polygon\(\s*0[a-z%]*\s+0[a-z%]*\s*(?:,\s*0[a-z%]*\s+0[a-z%]*\s*)*\))/.test(s['clip-path'] ?? '')
    || /scale(?:3d|x|y)?\(\s*0*(?:\.0+)?\s*[,)]|translate(?:3d|x|y)?\([^()]*-\s*\d{3,}/.test(s.transform ?? '') || /^0(?:\.0+)?$/.test(s.scale ?? '')
    || SEE_THROUGH.test(s.color ?? '') || SEE_THROUGH.test(s['-webkit-text-fill-color'] ?? '') || (s.color !== undefined && s.color === (s['background-color'] ?? s.background));
}

/** Elements that a browser treats as blocks of their own: an end tag of something inline does not reach past one. The names are HTML's own list. */
const SPECIAL = new Set('address applet article aside blockquote body button caption center col colgroup dd details dir div dl dt fieldset figcaption figure footer form h1 h2 h3 h4 h5 h6 header hgroup html li listing main marquee menu nav object ol p plaintext pre search section select summary table tbody td template tfoot th thead tr ul'.split(' '));
/** Written once and left open, these go on in the next block, so one that is not shown goes on hiding until its own end tag. */
const GOES_ON = new Set('a b big code em font i nobr s small strike strong tt u'.split(' '));
const ENDS_P = new Set('address article aside blockquote center details dialog dir div dl dt dd fieldset figcaption figure footer form h1 h2 h3 h4 h5 h6 header hgroup hr li listing main menu nav ol p plaintext pre search section summary table ul'.split(' '));
/** Parts of a table: outside one, a browser passes over their tags. Inside one, each ends what is open up to the element it belongs in. */
const PARTS: Record<string, readonly string[]> = { caption: ['table'], colgroup: ['table'], tbody: ['table'], thead: ['table'], tfoot: ['table'], tr: ['tbody', 'thead', 'tfoot', 'table'], td: ['tr', 'tbody', 'thead', 'tfoot', 'table'], th: ['tr', 'tbody', 'thead', 'tfoot', 'table'] };
/** An end tag outside one of these does not reach into it. */
const WALL = new Set(['td', 'th', 'caption', 'table', 'object', 'template', 'marquee', 'applet']);
const CELLS = [...WALL].filter((x) => x !== 'table');
const HEADING = ['h1', 'h2', 'h3', 'h4', 'h5', 'h6'] as const;
/**
 * Which elements are open, as a browser would have it, and whether one of them is not shown. An end tag that a browser would pass over ends nothing here, so text
 * that is not shown cannot step out of what hides it. Where it is not certain, more is left out and never less.
 */
class Open {
  private readonly all: { name: string; hides: boolean; nr: number }[] = []; private readonly n = new Map<string, number>(); private hiding = 0; private nr = 0; private form = false;
  /** What goes on although something else than its own end tag ended it here. */
  private on: { name: string; hides: boolean; nr: number }[] = []; private onHiding = 0;
  constructor(private readonly quirks: boolean) {}
  get hidden(): boolean { return this.hiding > 0 || this.onHiding > 0; }
  private count(name: string, by: number): void { this.n.set(name, (this.n.get(name) ?? 0) + by); }
  push(name: string, hides: boolean): void { this.all.push({ name, hides, nr: this.nr += 1 }); this.count(name, 1); if (hides) this.hiding += 1; }
  /** `own`: by its own end tag. */
  private pop(to: number, own = false): void {
    while (this.all.length > to) {
      const x = this.all.pop()!;
      this.count(x.name, -1); if (x.hides) this.hiding -= 1;
      if (GOES_ON.has(x.name) && !(own && this.all.length === to) && (x.hides || this.on.length < 200) && this.on.length < 400) this.set([...this.on, x]);
      // What was left open in a table's cell ends with the cell.
      if (this.on.length && WALL.has(x.name) && x.name !== 'table') this.set(this.on.filter((o) => o.nr < x.nr));
    }
  }
  private set(on: typeof this.on): void { this.on = on; this.onHiding = on.reduce((n, o) => n + (o.hides ? 1 : 0), 0); }
  /** Ends one element and leaves what stands in it open. `keeps`: what stands in it stays in it, shown or not. */
  private lift(i: number, keeps = false): void {
    const x = this.all[i]!, inner = this.all[i + 1]; this.count(x.name, -1);
    if (x.hides) {
      if (keeps && inner && !inner.hides) inner.hides = true; else this.hiding -= 1;
      if (keeps && this.on.length) this.set(this.on.map((o, k) => (k === this.on.length - 1 ? { ...o, hides: true } : o)));
    }
    this.all.splice(i, 1);
  }
  /** The nearest of these, unless one that `stop` names comes first. Not looked for further than this: then nothing ends. */
  private near(names: readonly string[], stop: (name: string) => boolean): number {
    if (!names.some((x) => this.n.get(x))) return -1;
    for (let i = this.all.length - 1, k = 0; i >= 0 && k < 400; i -= 1, k += 1) { const { name } = this.all[i]!; if (names.includes(name)) return i; if (stop(name)) return -1; }
    return -1;
  }
  /** Before an opening tag: what it ends without an end tag. False: a browser passes over this tag altogether. */
  opens(name: string): boolean {
    const top = () => this.all.at(-1)?.name ?? '';
    if (Object.hasOwn(PARTS, name)) { const i = this.near(PARTS[name]!, () => false); if (i < 0) return false; this.pop(i + 1); return true; }
    if (name === 'form') { if (this.form) return false; this.form = true; }
    if ((name === 'html' || name === 'body') && this.n.get(name)) return false;
    // A table straight inside a table ends that one.
    if (name === 'table') { const i = this.near(['table'], (x) => CELLS.includes(x)); if (i >= 0) this.pop(i); }
    const item = name === 'li' ? ['li'] : name === 'dt' || name === 'dd' ? ['dt', 'dd'] : null;
    if (item) { const i = this.near(item, (x) => SPECIAL.has(x) && x !== 'address' && x !== 'div' && x !== 'p'); if (i >= 0) this.pop(i); }
    if (ENDS_P.has(name) && !(name === 'table' && this.quirks) && !(name === 'form' && this.near(['table'], (x) => CELLS.includes(x)) >= 0)) { const i = this.near(['p'], (x) => x === 'button' || WALL.has(x)); if (i >= 0) this.pop(i); }
    if ((HEADING as readonly string[]).includes(name) && (HEADING as readonly string[]).includes(top()) && !this.on.length) this.pop(this.all.length - 1);
    if (name === 'button') { const i = this.near(['button'], (x) => WALL.has(x)); if (i >= 0) this.pop(i); }
    if (name === 'option' && top() === 'option') this.pop(this.all.length - 1);
    if (name === 'optgroup') { if (top() === 'option') this.pop(this.all.length - 1); if (top() === 'optgroup') this.pop(this.all.length - 1); }
    if (name === 'a' || name === 'nobr') this.closes(name);
    return true;
  }
  closes(name: string): void {
    if (name === 'body' || name === 'html') return;
    if (name === 'form') { if (!this.form) return; this.form = false; }
    if (GOES_ON.has(name)) {
      const wall = this.near([...WALL], () => false), from = wall < 0 ? 0 : this.all[wall]!.nr, i = this.near([name], (x) => WALL.has(x));
      let at = -1; this.on.forEach((o, k) => { if (o.name === name && o.nr > from && (at < 0 || o.nr > this.on[at]!.nr)) at = k; });
      if (at >= 0 && (i < 0 || this.on[at]!.nr > this.all[i]!.nr)) { this.set(this.on.filter((_, k) => k !== at)); return; }
      if (i < 0) return;
      if (this.all.slice(i + 1).some((x) => SPECIAL.has(x.name))) this.lift(i); else this.pop(i, true);
      return;
    }
    const part = name === 'table' || Object.hasOwn(PARTS, name);
    const i = this.near((HEADING as readonly string[]).includes(name) ? HEADING : [name], (x) => (part ? x === 'table' : SPECIAL.has(name) ? WALL.has(x) || (name === 'p' && x === 'button') || (name === 'li' && (x === 'ul' || x === 'ol')) : SPECIAL.has(x)));
    if (i < 0) return;
    if (name === 'form') { while (!this.on.length && this.all.length > i + 1 && /^(?:dd|dt|li|optgroup|option|p)$/.test(this.all.at(-1)!.name)) this.pop(this.all.length - 1); this.lift(i, true); } else this.pop(i, true);
  }
}

export interface PageText { title: string; text: string; /** Some of it was left out, because it is long. */ cut: boolean }
/** `at`: the page's own address, so that links are said as addresses of your website. */
export function pageText(html: string, at: string, most = 40_000): PageText {
  const out: string[] = []; let size = 0, cut = false, title = '';
  const site = new URL(at);
  const where = (v: string | undefined): string | null => {
    const raw = decode(v ?? '').trim();
    if (!raw || raw.startsWith('#') || !URL.canParse(raw, at)) return null;
    const u = new URL(raw, at);
    return u.protocol !== 'http:' && u.protocol !== 'https:' ? null : u.origin === site.origin ? `${u.pathname}${u.search}` : u.href;
  };
  const put = (s: string) => { if (cut || !s) return; if (size + s.length > most) { s = s.slice(0, most - size); cut = true; } out.push(s); size += s.length; };
  const words = (s: string) => { const t = seen(s).replace(/\s+/g, ' '); if (t) put(t); };
  const open = new Open(!/<!doctype\s+html/i.test(html.slice(0, 4000)));
  let link: string | null = null, form: { to: string; fields: number } | null = null, select: { name: string; options: string[]; label: string | null; value: string | null } | null = null, preformatted = 0;
  const field = (a: Record<string, string>, kind: string, more = '') => {
    const name = seen(a.name ?? '').slice(0, 100); if (!name) return;
    const says = [kind, 'required' in a ? 'needed' : '', a.placeholder ? `such as ${seen(a.placeholder).slice(0, 80)}` : '', more].filter(Boolean).join(', ');
    put(`\n[field ${name}: ${says}]\n`); if (form) form.fields += 1;
  };
  let i = 0;
  while (i < html.length && !cut) {
    const lt = html.indexOf('<', i), end = lt < 0 ? html.length : lt;
    if (end > i && !open.hidden) {
      if (select) { const t = seen(html.slice(i, end)).replace(/\s+/g, ' ').trim(); if (t && select.options.length && !select.label) { select.label = t; const had = select.options.at(-1)!; select.options[select.options.length - 1] = had === t || !had ? t : `${had} (${t})`; } } else if (preformatted) put(seen(html.slice(i, end))); else words(html.slice(i, end));
    }
    if (lt < 0) break;
    if (html.startsWith('<!--', lt)) { const at0 = /^-?>/.exec(html.slice(lt + 4, lt + 6)); if (at0) { i = lt + 4 + at0[0].length; continue; } const re = /--!?>/g; re.lastIndex = lt + 4; const e = re.exec(html); i = e ? e.index + e[0].length : html.length; continue; }
    if (html[lt + 1] === '!' || html[lt + 1] === '?') { const e = html.indexOf('>', lt); i = e < 0 ? html.length : e + 1; continue; }
    const t = tagAt(html, lt);
    if (!t) { if (!open.hidden && !select) put('<'); i = lt + 1; continue; }
    i = t.end;
    const { name, close, attrs } = t;
    if (!close && RAW.has(name)) {
      const m = new RegExp(`</${name}[\\s/>]`, 'gi'); m.lastIndex = i; const e = m.exec(html), stop = e ? e.index : html.length;
      if (name === 'title' && !title && !open.hidden) title = seen(html.slice(i, stop)).replace(/\s+/g, ' ').trim().slice(0, 200);
      if (name === 'textarea' && !open.hidden && !hidden(t)) field(attrs, 'text', html.slice(i, stop).trim() ? `now “${seen(html.slice(i, stop)).replace(/\s+/g, ' ').trim().slice(0, 200)}”` : '');
      const gt = e ? html.indexOf('>', e.index) : -1; i = gt < 0 ? html.length : gt + 1; continue;
    }
    const was = open.hidden;
    if (close) { if (!VOID.has(name)) open.closes(name); } else { if (!open.opens(name)) continue; if (!VOID.has(name)) open.push(name, SKIP.has(name) || hidden(t)); }
    if (open.hidden || (close && was) || (!close && VOID.has(name) && hidden(t))) continue;
    if (select && !close && name !== 'option' && name !== 'optgroup') continue;
    switch (name) {
      case 'h1': case 'h2': case 'h3': case 'h4': case 'h5': case 'h6': put(close ? '\n' : `\n\n${'#'.repeat(Number(name[1]))} `); break;
      case 'li': put(close ? '' : '\n- '); break;
      case 'br': put('\n'); break;
      case 'hr': put('\n---\n'); break;
      case 'tr': put(close ? '' : '\n'); break;
      case 'td': case 'th': put(close ? ' | ' : ''); break;
      case 'pre': preformatted = Math.max(0, preformatted + (close ? -1 : 1)); put('\n'); break;
      case 'img': { const alt = seen(attrs.alt ?? '').trim(); if (alt) put(`[picture: ${alt.slice(0, 200)}]`); break; }
      case 'a': if (!close) { link = where(attrs.href); if (link) put('['); } else if (link) { put(`](${link})`); link = null; } break;
      case 'form': if (!close) { form = { to: `${/^post$/i.test(attrs.method ?? '') ? 'POST' : 'GET'} ${where(attrs.action) ?? `${site.pathname}${site.search}`}`, fields: 0 }; put(`\n\n[form, sent with ${form.to}]`); } else if (form) { put('\n[end of the form]\n'); form = null; } break;
      case 'input': {
        const kind = (attrs.type ?? 'text').toLowerCase();
        // A value the page sends by itself is needed to send the form, so a number, a code or a token is said. Words are not: no person sees them there.
        if (kind === 'hidden') { const v = seen(attrs.value ?? ''); field(attrs, 'sent by the page', /^[^\s]{0,200}$/.test(v) ? `now “${v}”` : 'its value is not shown on the page'); break; }
        if (kind === 'submit' || kind === 'button' || kind === 'image' || kind === 'reset') { const v = seen(attrs.value ?? attrs.alt ?? '').trim(); if (v) put(`\n[button ${v.slice(0, 100)}${attrs.name ? `, field ${seen(attrs.name)}` : ''}]`); break; }
        if (kind === 'password') { field(attrs, 'password'); break; }
        const choice = kind === 'radio' || kind === 'checkbox';
        field(attrs, kind, choice ? `value “${seen(attrs.value ?? 'on').slice(0, 100)}”${'checked' in attrs ? ', chosen now' : ''}` : attrs.value ? `now “${seen(attrs.value).slice(0, 200)}”` : ''); break;
      }
      case 'button': if (!close) put('\n[button '); else put(']'); break;
      case 'select': if (!close) { if (attrs.name) select = { name: attrs.name, options: [], label: null, value: null }; } else if (select) { field({ name: select.name }, 'choice', `one of ${select.options.slice(0, 60).join(' / ')}${select.options.length > 60 ? ' / …' : ''}${select.value ? `, now “${select.value}”` : ''}`); select = null; } break;
      case 'option': if (!close && select) { select.options.push(seen(attrs.value ?? '').slice(0, 100)); select.label = null; if ('selected' in attrs) select.value = seen(attrs.value ?? '').slice(0, 100); } break;
      default: if (BLOCK.has(name)) put('\n');
    }
  }
  // Line by line, each character looked at once or twice: a page must not be able to keep this server busy.
  const lines: string[] = []; let dash = false;
  for (const raw of out.join('').split('\n')) {
    let l = raw.replace(/[ \t]+/g, ' ').trim(), e = l.length;
    while (e > 0 && (l[e - 1] === '|' || l[e - 1] === ' ')) e -= 1; // the empty end of a table's row
    l = l.slice(0, e);
    if (l === '-') { dash = true; continue; }
    if (l === '') { if (!dash && lines.length && lines.at(-1) !== '') lines.push(''); continue; }
    lines.push(dash && !l.startsWith('- ') ? `- ${l}` : l); dash = false;
  }
  while (lines.at(-1) === '') lines.pop();
  return { title, text: lines.join('\n'), cut };
}
