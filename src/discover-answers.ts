/**
 * How a handler of yours answers, read from its code: which names an address has when it did NOT do what was asked, and whether every answer it can give is
 * understood. Only then is a booking counted without your word: a refused one that looks like any other page would be counted as made.
 * Whatever is not plainly one of the forms below makes it "not understood", and the business decides.
 */
import { SAYS_DONE, TO_SIGN_IN } from './actions/address-says';
import { parenArgs, topArgs } from './discover-actions';

/** Names after the ? in an address that say something was not done. */
const SAYS_NO = /^(?:err(?:or)?s?|error[_-]?(?:code|message|description)|problems?|fail(?:ed|ure)?|invalid|denied|declined|refused|rejected|unavailable|full|taken|missing|sold[_-]?out|conflict|not[_-]?(?:found|available|allowed))$/i;
const STRING = /'((?:[^'\\\n]|\\.)*)'|"((?:[^"\\\n]|\\.)*)"|`((?:[^`\\]|\\.)*)`/g;
/** `a ? b : c`, `a && b`, `a || b`: which one it is depends on something. */
const DEPENDS = /\?(?!\.)|&&|\|\|/;
/** An answer whose words depend on what happened: { ok: !!booking }, or one that has a word for it going wrong. */
const EITHER = /\?(?!\.)|&&|\|\||!|\b(?:ok|success|error|errors|failed|problem|message)\b/;

interface Address { names: string[]; says: 'no' | 'yes' | 'sign-in' | /** Both, or its end is not written here. */ 'unknown' }
export interface Answers { /** Names that say no, from addresses that say nothing else. */ saysNo: string[]; /** Every answer is understood: one is a yes, at least one is a no, and none can be either. */ whole: boolean }

/** The addresses written in a piece of code, those inside ${…} too. */
function addresses(code: string): Address[] {
  const out: Address[] = [];
  for (const m of code.matchAll(STRING)) {
    let open = false;
    const flat = (m[1] ?? m[2] ?? m[3] ?? '').replace(/\$\{([^{}]*)\}/g, (_x, inside: string) => { if (DEPENDS.test(inside)) { open = true; out.push(...addresses(inside)); } return '~'; });
    if (!/^(?:\/|\?|\.{1,2}\/|https?:\/\/|~\/|~\?)/.test(flat)) continue;
    const at = flat.search(/[?#]/), query = at < 0 ? '' : flat.slice(at + 1).replace('#', '&'), after = code.slice(m.index + m[0].length);
    if (/[?&]$/.test(flat) || /(?:^|&)~/.test(query)) open = true;
    // '/thanks/' + ref and '?problem=' + code are plain; '/account' + (ok ? '' : '?problem=full') is not.
    if (/^\s*\+/.test(after) && !/=$/.test(flat) && !(/\/$/.test(flat) && /^\s*\+\s*(?:encodeURIComponent\(\s*)?[\w$.]+\s*\)?\s*(?:[,;)]|$)/.test(after))) open = true;
    const names = query.split('&').map((x) => x.split('=')[0]!).filter((x) => x && x !== '~'), no = names.some((n) => SAYS_NO.test(n)), done = names.some((n) => SAYS_DONE.test(n));
    out.push({ names: names.filter((n) => SAYS_NO.test(n)), says: open || (no && done) ? 'unknown' : TO_SIGN_IN.test(flat.split(/[?#]/)[0]!) ? 'sign-in' : no ? 'no' : 'yes' });
  }
  return out;
}

/** What may stand between the address and the handler of a route without an answer of its own that looks like a yes: who is signed in, and how the form is read. */
const KNOWN_BETWEEN = /^(?:\{(?![\s\S]*\b(?:preHandler|onRequest|preValidation)\b)|(?:express|bodyParser|passport|upload|multer|csrf\w*|cors|helmet|limiter|rateLimit\w*|parse\w*|urlencoded|json|protect|auth\w*|(?:require|ensure|is|must|check|needs?|only|with)_?(?:be_?)?(?:Auth|Login|Logged|Sign|User|Customer|Member|Session|Account)\w*)\b)/i;
/**
 * Every call that ends an answer: res.status(409).render(…), res.redirect(…), NextResponse.json(…, { status }), new Response(…), c.json(…, 409), redirect(…),
 * notFound(), next(error).
 */
const ANSWER = /\b(?:res|response|reply)((?:\s*\.\s*(?:set|header|type|cookie|clearCookie|status|code)\s*\([^()]*\))*)\s*\.\s*(render|send|json|end|sendStatus|redirect)\s*\(|\b(?:NextResponse|Response)\s*\.\s*(json|redirect)\s*\(|\bnew\s+(?:Next)?(Response)\s*\(|\bc\s*\.\s*(json|text|html|body|redirect|notFound)\s*\(|(?<![\w$.])(redirect|permanentRedirect|notFound|next)\s*\(/g;

export function answersIn(code: string): Answers {
  let yes = 0, no = 0, unknown = false, last: string[] = [], rest = code;
  const names = new Set<string>();
  for (const a of addresses(code)) if (a.says === 'no') for (const n of a.names) names.add(n);
  for (const m of code.matchAll(/\bsearchParams\s*\.\s*(?:set|append)\(\s*['"]([\w-]+)['"]/g)) if (SAYS_NO.test(m[1]!)) { names.add(m[1]!); unknown = true; }

  /** `said`: the status as it is written; undefined: none is. `words`: what the answer holds. */
  const answered = (said: string | undefined, words: string): void => {
    const n = said === undefined ? 200 : /^\d{3}$/.test(said.trim()) ? Number(said) : 0;
    if (n >= 400) { no++; return; }
    if (n < 200 || n >= 300) { unknown = true; return; }
    yes++;
    // 201 is "made". Any other page may say what it likes: something made elsewhere is not read here, and words that depend on what happened may be a no.
    if (n !== 201 && (!/^\s*(?:['"`{]|$)/.test(words) || EITHER.test(words.replace(STRING, (x) => (x.startsWith('`') && DEPENDS.test(x) ? '!' : ' '))))) unknown = true;
  };
  for (const m of code.matchAll(ANSWER)) {
    if (rest[m.index] === ' ') continue; // inside another answer, and read with it
    const open = m.index + m[0].length - 1, args = parenArgs(code, open), end = open + args.length + 2, list = topArgs(args), how = (m[2] ?? m[3] ?? m[4] ?? m[5] ?? m[6])!;
    if (code[end - 1] !== ')') { unknown = true; continue; } // longer than is read
    if (/redirect/i.test(how)) {
      const to = addresses(args), bare = args.replace(STRING, ' ');
      if (/\|\||&&|\?\?/.test(bare) || to.length !== (bare.match(/\?(?!\.)/g)?.length ?? 0) + 1) unknown = true;
      for (const a of to) if (a.says === 'yes') yes++; else if (a.says === 'no') { no++; last = a.names; } else if (a.says === 'unknown') unknown = true;
    } else if (how === 'notFound') no++;
    else if (how === 'next') { if (!/^(?:e|err|error|ex|new\s+\w*Error\b[\s\S]*)$/.test(args.trim())) unknown = true; }
    else if (how === 'sendStatus') answered(args, '');
    else if (m[2]) answered([...m[1]!.matchAll(/\.\s*(?:status|code)\s*\(([^()]*)\)/g)].at(-1)?.[1], how === 'render' ? `{${list.slice(1).join(',')}` : args);
    else if (m[5]) answered(list[1], list[0] ?? '');
    else answered(list[1] === undefined ? undefined : /^\{[\s\S]*\}$/.test(list[1]) && !list[1].includes('...') && !/\bstatus\s*[,}]/.test(list[1]) ? /\bstatus\s*:\s*([^,}]+)/.exec(list[1])?.[1] : 'unread', list[0] ?? '');
    rest = `${rest.slice(0, m.index)}${' '.repeat(end - m.index)}${rest.slice(end)}`;
  }

  // What is left must hold no other way to answer, nor a word kept for the next page: a function of yours that is handed the answer, one whose own answer is
  // passed on, or a framework's own words.
  const words = rest.replace(STRING, ' ');
  if (/\bctx\s*\.\s*(?:body|status|redirect)\b|\b(?:res|response|reply)\s*\.\s*(?:write|writeHead|status|statusCode|code|sendFile|download|format|jsonp|raw|locals)\b|\b(?:sendRedirect|createError|fail)\s*\(|\bflash\w*\b|\bsession\s*\??\.\s*\w*(?:message|error|problem|notice|alert)\w*/i.test(words)) unknown = true;
  if (/[(,]\s*(?:res|response|reply)\s*[,)]/.test(words.replace(/(?:function\s*[\w$]*\s*)?\([^()]*\)\s*(?::[^={;]+)?(?:=>|\{)/g, ' '))) unknown = true;
  if (!/\(\s*_?req(?:uest)?\s*(?::[^,)]+)?,\s*(?:res|response|reply)\b/.test(code) && /\breturn\s+(?!;|\}|null\b|undefined\b|\s)/.test(words)) unknown = true;
  // Something of yours in front of the handler that is not plainly a sign-in or a reader of forms may answer too.
  if (/^\s*[\w$]+\s*\.\s*(?:post|put|patch|delete|all)\s*\(/.test(code) && topArgs(parenArgs(code, code.indexOf('('))).slice(1, -1).some((x) => !KNOWN_BETWEEN.test(x))) unknown = true;
  // Where every address says no, the last one is how it says yes, and its names are no sign of anything.
  if (!yes) for (const n of last) names.delete(n);
  return { saysNo: [...names], whole: !unknown && yes === 1 && no > 0 };
}
