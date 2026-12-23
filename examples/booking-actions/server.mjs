// A plain Node.js server. In Next.js the same thing is one file: app/api/actions/[[...path]]/route.ts with
//   export const { GET, POST } = actions.http('/api/actions');
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { actions } from './actions.mjs';

const TOKEN = randomUUID(); // proves that a form came from this page; a real site ties it to the visitor's session
const { handler } = actions.http('/api/actions', { website: (r) => r.headers.get('x-form-token') === TOKEN });

const page = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Example Cabins (example)</title>
<style>body{font:1rem/1.5 system-ui;max-width:34rem;margin:3rem auto;padding:0 1rem}label{display:block;margin:.75rem 0}input,select,button{font:inherit;padding:.4rem .6rem}output{display:block;margin-top:1rem;font-weight:600}</style>
<h1>Example Cabins</h1><p>An invented business. Nothing is charged.</p>
<form><label>Cabin <select name="cabin"><option value="loch">Loch, £120</option><option value="glen">Glen, £95</option></select></label>
<label>Night <input type="date" name="night" required value="2027-06-04"></label><label>Your name <input name="guest" required minlength="2"></label><button>Book</button><output></output></form>
<script>let id = crypto.randomUUID(); document.querySelector('form').addEventListener('input', () => { id = crypto.randomUUID(); }); // one id for one filled-in form: pressing twice books once
document.querySelector('form').addEventListener('submit', async (e) => { e.preventDefault(); const f = e.target; f.querySelector('button').disabled = true;
  const r = await (await fetch('/api/actions/book_cabin', { method: 'POST', headers: { 'content-type': 'application/json', 'x-form-token': '${TOKEN}', 'idempotency-key': id }, body: JSON.stringify(Object.fromEntries(new FormData(f))) })).json();
  f.querySelector('output').textContent = r.status === 'done' ? 'Booked: ' + r.reference : r.message; f.querySelector('button').disabled = false; });</script>
<script type="module" src="/api/actions/webmcp.js"></script>`;

const port = Number(process.env.PORT ?? 3000);
createServer(async (q, a) => {
  if (!q.url.startsWith('/api/actions')) { a.writeHead(q.url === '/' ? 200 : 404, { 'content-type': 'text/html; charset=utf-8' }); a.end(q.url === '/' ? page : 'Not found'); return; }
  const chunks = [];
  for await (const c of q) chunks.push(c);
  const r = await handler(new Request(`http://${q.headers.host}${q.url}`, { method: q.method, headers: q.headers, ...(chunks.length ? { body: Buffer.concat(chunks) } : {}) }));
  a.writeHead(r.status, Object.fromEntries(r.headers));
  a.end(Buffer.from(await r.arrayBuffer()));
}).listen(port, () => console.log(`http://localhost:${port}`));
