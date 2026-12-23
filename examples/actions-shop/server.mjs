// A plain Node.js server: the actions under /api/actions, UCP at /.well-known/ucp and /ucp. In Next.js: two route files with the same handlers.
import { createServer } from 'node:http';
import { actions, ucpFor } from './actions.mjs';

const api = actions.http('/api/actions');
export function listen(port = Number(process.env.PORT ?? 3000)) {
  return new Promise((ready) => {
    let ucp = null;
    const server = createServer(async (q, a) => {
      const chunks = [];
      for await (const c of q) chunks.push(c);
      const request = new Request(`http://${q.headers.host}${q.url}`, { method: q.method, headers: q.headers, ...(chunks.length ? { body: Buffer.concat(chunks) } : {}) });
      ucp ??= ucpFor(new URL(request.url).origin);
      const r = await (q.url.startsWith('/api/actions') ? api.handler(request) : ucp.handler(request));
      a.writeHead(r.status, Object.fromEntries(r.headers));
      a.end(Buffer.from(await r.arrayBuffer()));
    }).listen(port, '127.0.0.1', () => ready(server));
  });
}
if (import.meta.url === `file://${process.argv[1]?.replace(/\\/g, '/').replace(/^(?=[A-Za-z]:)/, '/')}`) listen().then(() => console.log('http://localhost:3000/.well-known/ucp and http://localhost:3000/api/actions'));
