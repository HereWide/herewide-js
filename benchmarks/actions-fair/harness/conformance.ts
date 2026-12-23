// Runs the MCP project's own conformance tests (npm: @modelcontextprotocol/conformance) against each implementation through a small proxy that adds the sign-in.
// Only scenarios that need no special test tools say anything about a server like these; the rest are left out for all alike.
import { spawn } from 'node:child_process';
import http from 'node:http';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { impls, ROOT, Site } from './lib.ts';

const scenarios: Array<[string, string]> = [
  ...['server-initialize', 'ping', 'tools-list', 'dns-rebinding-protection'].map((s): [string, string] => ['2025-11-25', s]),
  ...['server-stateless', 'tools-list', 'http-header-validation', 'dns-rebinding-protection'].map((s): [string, string] => ['2026-07-28', s]),
];
const out: Record<string, Record<string, string>> = {};
for (const impl of impls) {
  const site = new Site(impl, [7200 + Number(impl.id)]);
  await site.startAll();
  const proxy = http.createServer((q, a) => {
    const r = http.request({ host: '127.0.0.1', port: site.ports[0], method: q.method, path: q.url, headers: { ...q.headers, authorization: 'Bearer ann-token' } }, (x) => { a.writeHead(x.statusCode!, x.headers); x.pipe(a); });
    r.on('error', () => a.destroy());
    q.pipe(r);
  }).listen(7210 + Number(impl.id), '127.0.0.1');
  out[impl.name] = {};
  for (const [version, s] of scenarios) {
    const r = await new Promise<string>((ok) => {
      const p = spawn(process.execPath, [join(ROOT, 'harness/node_modules/@modelcontextprotocol/conformance/dist/index.js'), 'server', '--url', `http://127.0.0.1:${7210 + Number(impl.id)}${impl.mcp}`, '--spec-version', version, '--scenario', s, '--verbose'], { cwd: join(ROOT, 'run') });
      let t = ''; p.stdout.on('data', (d) => (t += d)); p.stderr.on('data', (d) => (t += d)); p.on('exit', () => ok(t));
    });
    out[impl.name]![`${version} ${s}`] = r;
    // A check that needs a diagnostic tool this server does not have says nothing about the library.
    const skipped = (r.match(/"errorMessage": "Not testable: server does not list the diagnostic tool/g) ?? []).length;
    const [, passed, , failed] = /Passed: (\d+)\/(\d+), (\d+) failed/.exec(r) ?? [];
    console.log(`${impl.name} | ${version} ${s} | ${passed} passed, ${Number(failed) - skipped} failed, ${skipped} not testable here`);
  }
  proxy.close(); proxy.closeAllConnections();
  await site.stopAll();
}
writeFileSync(join(ROOT, 'run', 'conformance.json'), JSON.stringify(out, null, 1));
process.exit(0);
