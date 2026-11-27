import http from 'node:http';
import { renderIndexPage } from '../src/ui.ts';
import { fixture, file, host } from '../test/ui-harness.mjs';

// Local visual fixture only: this server has no D1/R2 binding, account or outbound service client.
const hosts = Array.from({ length: 8 }, (_, i) => ({ ...host, id: 'host-' + (i + 1), label: 'Host ' + (i + 1) }));
const files = hosts.map((host, i) => ({ ...file, id: i + 1, hostId: host.id, path: '/etc/s-box/clmi.yaml', sizeBytes: 4096 + i }));
files.push({ ...file, id: 20, path: '/etc/linkbin/configurations/' + 'long-path-'.repeat(12) + 'settings.yaml', sizeBytes: 8192, important: true });
files[0].mtime = Math.floor(Date.now() / 1000) - 3300;
files.push({ ...file, id: 21, path: '/merged-all.yaml', hostId: '@uploads', sizeBytes: 31539 });
files.push({ ...file, id: 22, path: '/merged-sample.yaml', hostId: '@derived', important: true, sizeBytes: 19456 });
const port = Number(process.env.LINKBIN_UI_PORT || 8799);
const server = http.createServer(async (request, response) => {
  const url = new URL(request.url, `http://127.0.0.1:${port}`);
  if (url.pathname === '/') {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end(renderIndexPage(url.searchParams.get('lang') || 'en')); return;
  }
  let body = fixture(request.url);
  let status = 200;
  if (url.pathname === '/api/hosts') body = { hosts };
  if (url.pathname === '/api/objects') {
    const q = url.searchParams.get('q') || ''; const source = url.searchParams.get('host');
    const exact = url.searchParams.get('path');
    const selected = files.filter(f => exact ? f.path === exact : f.path.includes(q) && (!source || f.hostId === source));
    body = { objects: selected, total: selected.length, limit: 200 };
  }
  if (url.pathname === '/api/derived/yaml') {
    status = 409;
    body = { ok: false, conflicts: [{ field: 'proxy-groups[name="Select"]', sources: hosts.map(host => host.id + ':/etc/s-box/clmi.yaml'), problem: 'Same name, different contents' }] };
  }
  if (url.pathname === '/api/runs') {
    const startedAt = new Date().toISOString();
    body = { targetSeconds: 1500, hosts: hosts.map((host, i) => ({
      ...host, attention: i === 0 ? 'late' : null, run: {
        id: i + 1, startedAt, stored: i, skipped: 0, failed: 0, outcome: 'success', issueCount: 0,
      },
    })) };
  }
  if (url.pathname === '/api/usage') body = { usage: { totalBytes: 245760000, budgetBytes: 10737418240, remainingBytes: 10491658240, usedFraction: 245760000 / 10737418240, maxFileBytes: 104857600, importantBytes: 8192, retainedBytes: 4096 } };
  request.resume();
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8' }); response.end(JSON.stringify(body));
});
server.listen(port, '127.0.0.1', () => console.log(`Offline UI fixture: http://127.0.0.1:${port}`));
