// A plain Node.js server for the actions. In Next.js the same is one route file: export const { GET, POST } = actions.http('/api/actions');
import { createServer } from 'node:http';
import { actions } from './actions.mjs';

const { handler } = actions.http('/api/actions');
export function listen(port = Number(process.env.PORT ?? 3000)) {
  return new Promise((ready) => {
    const server = createServer(async (q, a) => {
      const chunks = [];
      for await (const c of q) chunks.push(c);
      const r = await handler(new Request(`http://${q.headers.host}${q.url}`, { method: q.method, headers: q.headers, ...(chunks.length ? { body: Buffer.concat(chunks) } : {}) }));
      a.writeHead(r.status, Object.fromEntries(r.headers));
      a.end(Buffer.from(await r.arrayBuffer()));
    }).listen(port, '127.0.0.1', () => ready(server));
  });
}
if (import.meta.url === `file://${process.argv[1]?.replace(/\\/g, '/').replace(/^(?=[A-Za-z]:)/, '/')}`) listen().then(() => console.log('http://localhost:3000/api/actions'));
