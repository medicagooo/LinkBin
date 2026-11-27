import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import worker from '../src/index';
import { TEST_BASE_URL, TEST_MASTER_KEY } from './fixtures';
import { PROFILE_SOURCES } from '../src/proxy-profile';
import { parse, stringify } from 'yaml';

let cookie = '';
const call = (path: string, init: RequestInit = {}) => worker.fetch(new Request(TEST_BASE_URL + path, init),
  { ...(env as object), SSH_MASTER_KEY: TEST_MASTER_KEY } as never, {} as never);
const post = (path: string, body: unknown, signed = true) => call(path, { method: 'POST',
  headers: { 'content-type': 'application/json', ...(signed ? { cookie } : {}) }, body: JSON.stringify(body) });
const upload = (name: string, text = 'file contents') => call('/api/files/upload?name=' + encodeURIComponent(name), {
  method: 'POST', headers: { cookie, 'content-type': 'application/octet-stream' }, body: text,
});
async function uploaded(name = 'test.yaml', text = 'file contents') {
  const response = await upload(name, text);
  expect(response.status, await response.clone().text()).toBe(200);
  return (await response.json() as any).objectId as number;
}
async function link(id: number) {
  const response = await post('/api/file-links', { objectId: id });
  expect(response.status).toBe(200);
  return (await response.json() as any).link;
}
beforeEach(async () => {
  await call('/api/admin/apply-schema', { method: 'POST' });
  for (const table of ['file_links', 'derived_objects', 'derived_rules', 'object_sources', 'object_flags', 'object_reclaims', 'multipart_sessions', 'shares', 'objects', 'auth_attempts', 'auth_secret']) {
    await env.DB.prepare(`DELETE FROM ${table}`).run();
  }
  await env.DB.prepare("DELETE FROM hosts WHERE id != '@derived'").run();
  const inventory = await env.BUCKET.list();
  for (const object of inventory.objects) await env.BUCKET.delete(object.key);
  await post('/api/auth/setup', { password: 'test operator password' }, false);
  const login = await post('/api/auth/login', { password: 'test operator password' }, false);
  cookie = /linkbin_session=[^;]+/.exec(login.headers.get('set-cookie')!)![0];
});

describe('R2 file management and direct links', () => {
  it('requires an operator session for uploads, downloads, deletes and link management', async () => {
    for (const [path, method] of [['/api/files/upload?name=x', 'POST'], ['/api/files/download?id=1', 'GET'], ['/api/files/delete', 'POST'], ['/api/file-links', 'GET'], ['/api/file-links', 'POST'], ['/api/file-links/revoke', 'POST']]) {
      expect((await call(path, { method, ...(method === 'POST' ? { body: '{}' } : {}) })).status).toBe(401);
    }
  });
  it('streams uploaded files for an operator and supports HEAD and Unicode filenames', async () => {
    const id = await uploaded('中文配置.yaml', '中文正文');
    const response = await call(`/api/files/download?id=${id}`, { headers: { cookie } });
    expect(await response.text()).toBe('中文正文');
    expect(response.headers.get('content-disposition')).toContain('filename*=UTF-8');
    const head = await call(`/api/files/download?id=${id}`, { method: 'HEAD', headers: { cookie } });
    expect(await head.text()).toBe('');
    expect(head.headers.get('content-length')).toBe('12');
    const hosts = await (await call('/api/hosts', { headers: { cookie } })).json() as any;
    expect(hosts.hosts).toHaveLength(0);
    expect((await (await call('/api/status')).json() as any).hosts.count).toBe(0);
  });
  it('keeps a direct URL stable across replacement, reuses it, and immediately revokes the old token', async () => {
    const id = await uploaded('subscription.yaml', 'version one');
    const first = await link(id);
    expect((await link(id)).url).toBe(first.url);
    expect(await (await worker.fetch(new Request(first.url), env as never, {} as never)).text()).toBe('version one');
    const updated = await uploaded('subscription.yaml', 'version two');
    expect((await link(updated)).url).toBe(first.url);
    const path = new URL(first.url).pathname;
    expect(await (await call(path)).text()).toBe('version two');
    expect((await call(path, { method: 'HEAD' })).headers.get('content-length')).toBe('11');
    expect((await call(path, { method: 'POST' })).status).toBe(405);
    expect((await post('/api/file-links/revoke', { token: first.token })).status).toBe(200);
    expect((await call(path)).status).toBe(410);
    const next = await link(updated);
    expect(next.url).not.toBe(first.url);
    expect((await (await call('/api/file-links', { headers: { cookie } })).json() as any).links).toHaveLength(2);
  });
  it('deletes bytes and accounts reclaimed capacity; links and snapshots stop downloading', async () => {
    const id = await uploaded();
    const direct = await link(id);
    const share = await (await post('/api/shares', { objectId: id, password: 'password123' })).json() as any;
    expect((await post('/api/files/delete', { id })).status).toBe(200);
    expect((await call(new URL(direct.url).pathname)).status).toBe(410);
    expect((await call(new URL(share.share.url).pathname, { headers: { 'x-share-password': 'password123' } })).status).toBe(410);
    expect((await (await call('/api/usage', { headers: { cookie } })).json() as any).usage.totalBytes).toBe(0);
    const replacement = await uploaded('test.yaml', 'new private contents');
    expect((await call(new URL(direct.url).pathname)).status).toBe(410);
    expect((await link(replacement)).url).not.toBe(direct.url);
  });
  it('permanently revokes a current file link when capacity reclaims it', async () => {
    const id = await uploaded();
    const direct = await link(id);
    // Simulate a budget-filling managed object without allocating ten GiB in an offline test.
    await env.DB.prepare('UPDATE objects SET size_bytes = ? WHERE id = ?').bind(10 * 1024 * 1024 * 1024, id).run();
    const response = await post('/api/usage/reclaim', { sizeBytes: 1 });
    expect(response.status, await response.clone().text()).toBe(200);
    await uploaded('test.yaml', 'new private contents');
    expect((await call(new URL(direct.url).pathname)).status).toBe(410);
  });
  it('stops an upload at its server deadline and releases the shared writer lease', async () => {
    let clock = Date.now();
    const now = vi.spyOn(Date, 'now').mockImplementation(() => clock);
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    let canceled = false;
    const source = new ReadableStream<Uint8Array>({ start(value) { controller = value; }, cancel() { canceled = true; } });
    const request = new Request(TEST_BASE_URL + '/api/files/upload?name=stalled.bin', { method: 'POST', headers: { cookie }, body: source });
    try {
      const pending = worker.fetch(request, { ...(env as object), SSH_MASTER_KEY: TEST_MASTER_KEY } as never, {} as never);
      for (let attempt = 0; attempt < 200 && !request.body!.locked; attempt++) await new Promise(resolve => setTimeout(resolve, 2));
      expect(request.body!.locked).toBe(true);
      clock += 120_001;
      controller.enqueue(new Uint8Array([1]));
      const response = await pending;
      expect(response.status).toBe(413);
      expect(await response.text()).toMatch(/time budget/);
      expect(canceled).toBe(true);
      expect(await env.DB.prepare("SELECT id FROM multipart_sessions WHERE id = '@storage-writer'").first()).toBeNull();
    } finally { now.mockRestore(); }
    expect((await upload('after-timeout.txt')).status).toBe(200);
  });
  it.each(['../bad.yaml', 'folder/file.yaml', 'x\\bad.yaml', 'x\nyaml', ''])('refuses unsafe upload names: %j', async name => {
    expect((await upload(name)).status).toBe(400);
  });
  it('refuses excessive declared sizes before reading and keeps the prior version', async () => {
    const id = await uploaded();
    const direct = await link(id);
    const response = await call('/api/files/upload?name=test.yaml', { method: 'POST', headers: { cookie,
      'content-length': String(100 * 1024 * 1024 + 1) }, body: 'too large declaration' });
    expect(response.status).toBe(413);
    expect(await (await call(new URL(direct.url).pathname)).text()).toBe('file contents');
  });
  it('keeps derived outputs stable until an explicit rebuild after source upload', async () => {
    for (const [name, label] of PROFILE_SOURCES) await uploaded(name, stringify({ proxies: [{ name: label + '-vless', type: 'vless', server: 'node.invalid' }] }));
    const definition = { outputName: 'merged-all.yaml', combination: 'proxy-profile', sources: PROFILE_SOURCES.map(([name]) => ({ pattern: '/' + name })) };
    const saved = await (await post('/api/derived', definition)).json() as any;
    expect(saved.id).toBeTruthy();
    const run = await post('/api/derived/run', { id: saved.id });
    expect(run.status, await run.clone().text()).toBe(200);
    const body = await run.json() as any;
    const objects = await (await call('/api/objects', { headers: { cookie } })).json() as any;
    const output = objects.objects.find((object: any) => object.path === '/merged-all.yaml');
    const direct = await link(output.id);
    const first = await (await call(new URL(direct.url).pathname)).text();
    expect(first).toContain('ByteVirt-vless');
    const invalid = await upload('bytevirt.yaml', 'proxies: []');
    expect(invalid.status).toBe(200);
    expect((await invalid.json() as any).mergeIssues).toBeUndefined();
    expect(await (await call(new URL(direct.url).pathname)).text()).toBe(first);
    const update = await upload('bytevirt.yaml', stringify({ proxies: [{ name: 'ByteVirt-updated', type: 'vless', server: 'node.invalid' }] }));
    expect((await update.json() as any).mergeIssues).toBeUndefined();
    expect(await (await call(new URL(direct.url).pathname)).text()).toBe(first);
    expect((await post('/api/derived/run', { id: saved.id })).status).toBe(200);
    expect(await (await call(new URL(direct.url).pathname)).text()).toContain('ByteVirt-updated');
    const source = (await (await call('/api/objects', { headers: { cookie } })).json() as any).objects.find((object: any) => object.path === '/bytevirt.yaml');
    expect((await post('/api/files/delete', { id: source.id })).status).toBe(409);
  });
});

describe('password-confirmed recipient downloads', () => {
  it('shows a browser form, escapes the filename, refuses wrong passwords, and downloads only after POST verification', async () => {
    const id = await uploaded('<script>.yaml', 'private payload');
    const share = (await (await post('/api/shares', { objectId: id, password: 'password123' })).json() as any).share;
    const path = new URL(share.url).pathname;
    const page = await call(path, { headers: { accept: 'text/html' } });
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain('method="post"');
    expect(html).toContain('&lt;script&gt;.yaml');
    expect(html).not.toContain('private payload');
    expect(html).not.toContain('password123');
    expect((await call(path)).status).toBe(401); // Existing JSON clients remain compatible.
    const wrong = await call(path, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'password=incorrect' });
    expect(wrong.status).toBe(401);
    expect(await wrong.text()).toContain('密码错误');
    const download = await call(path, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'password=password123' });
    expect(download.status).toBe(200);
    expect(await download.text()).toBe('private payload');
    expect(download.headers.get('cache-control')).toBe('no-store');
  });
  it('preserves snapshot behavior after replacement and refuses oversized or unsupported submissions', async () => {
    const id = await uploaded();
    const share = (await (await post('/api/shares', { objectId: id, password: 'password123' })).json() as any).share;
    const path = new URL(share.url).pathname;
    expect((await call(path, { method: 'DELETE' })).status).toBe(405);
    for (const [type, body] of [['application/json', '{"password":"password123"}'], ['application/x-www-form-urlencoded', 'password=password123&padding=' + 'x'.repeat(70000)]]) {
      expect((await call(path, { method: 'POST', headers: { 'content-type': type }, body })).headers.get('content-type')).toContain('text/html');
    }
    await uploaded('test.yaml', 'replacement');
    expect((await call(path, { headers: { 'x-share-password': 'password123' } })).status).toBe(410);
  });
  it.each(['x'.repeat(1025), '密'.repeat(1024)])('accepts long legacy or form-encoded Unicode passwords', async password => {
    const id = await uploaded();
    const created = await post('/api/shares', { objectId: id, password });
    expect(created.status).toBe(200);
    const share = (await created.json() as any).share;
    const response = await call(new URL(share.url).pathname, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ password }).toString() });
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('file contents');
  });
});

describe('selected file downloads and YAML', () => {
  it('returns a streamed ZIP with same-name files in different host directories', async () => {
    const first = await uploaded('clmi.yaml', 'first');
    const second = await uploaded('other.yaml', 'second');
    const at = new Date().toISOString();
    for (const id of ['con', '_con']) {
      await env.DB.prepare('INSERT INTO hosts (id,label,address,port,username,enabled,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)')
        .bind(id, id, 'test.invalid', 22, 'test', 1, at, at).run();
    }
    await env.DB.prepare("UPDATE objects SET host_id = '_con' WHERE id = ?").bind(first).run();
    await env.DB.prepare("UPDATE objects SET host_id = 'con', path = '/clmi.yaml' WHERE id = ?").bind(second).run();
    const url = '/api/files/download-zip?ids=' + first + ',' + second;
    expect((await call(url)).status).toBe(401);
    const response = await call(url, { headers: { cookie } });
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('application/zip');
    const zip = await response.arrayBuffer();
    const view = new DataView(zip);
    const decoder = new TextDecoder();
    const end = zip.byteLength - 22;
    expect(view.getUint32(end, true)).toBe(0x06054b50);
    expect(view.getUint16(end + 10, true)).toBe(2);
    let position = view.getUint32(end + 16, true);
    const contents: Record<string, string> = {};
    for (let entry = 0; entry < 2; entry++) {
      expect(view.getUint32(position, true)).toBe(0x02014b50);
      const nameLength = view.getUint16(position + 28, true);
      const local = view.getUint32(position + 42, true);
      const start = local + 30 + view.getUint16(local + 26, true);
      const size = view.getUint32(position + 24, true);
      contents[decoder.decode(zip.slice(position + 46, position + 46 + nameLength))] = decoder.decode(zip.slice(start, start + size));
      position += 46 + nameLength;
    }
    expect(contents).toEqual({ '_con/clmi.yaml': 'first', '_con~2/clmi.yaml': 'second' });
    expect((await call(url + ',999999', { headers: { cookie } })).status).toBe(409);
  });

  it('previews and publishes an exact YAML selection with provenance and no saved rule', async () => {
    const first = await uploaded('a.yaml', 'dns: {enable: true, filter: [local]}\nproxies: [{name: a, type: vless}]\nrules: [same]\n');
    const second = await uploaded('b.YML', 'dns: {enable: true, filter: [local, another]}\nproxies: [{name: b, type: vless}]\nrules: [same]\n');
    await uploaded('unused.txt');
    const listed = await (await call('/api/objects?yaml=1', { headers: { cookie } })).json() as any;
    expect(listed.total).toBe(2);
    const exact = await (await call('/api/objects?yaml=1&path=%2Fa.yaml', { headers: { cookie } })).json() as any;
    expect(exact.objects.map((object: any) => object.id)).toEqual([first]);
    const payload = { ids: [second, first], outputName: 'joined.yaml' };
    expect((await post('/api/derived/yaml', { ...payload, preview: true }, false)).status).toBe(401);
    const preview = await post('/api/derived/yaml', { ...payload, preview: true });
    expect(preview.status, await preview.clone().text()).toBe(200);
    expect((await preview.json() as any).sources).toEqual(['@uploads:/a.yaml', '@uploads:/b.YML']);
    expect(await env.DB.prepare("SELECT id FROM objects WHERE path = '/joined.yaml'").first()).toBeNull();
    const merged = await post('/api/derived/yaml', { ...payload, preview: false });
    expect(merged.status, await merged.clone().text()).toBe(200);
    const { objectId } = await merged.json() as any;
    const download = await call('/api/files/download?id=' + objectId, { headers: { cookie } });
    expect(parse(new TextDecoder().decode(await download.arrayBuffer()))).toEqual({
      dns: { enable: true, filter: ['local', 'another'] }, proxies: [{ name: 'a', type: 'vless' }, { name: 'b', type: 'vless' }], rules: ['same'],
    });
    expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM object_sources WHERE object_id = ?').bind(objectId).first('n')).toBe(2);
    expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM derived_rules').first('n')).toBe(0);
  });

  it('reports named and nested field conflicts before writing anything', async () => {
    const first = await uploaded('one.yaml', 'dns: {enable: true}\nproxy-groups: [{name: shared, proxies: [a]}]\n');
    const second = await uploaded('two.yaml', 'dns: {enable: false}\nproxy-groups: [{name: shared, proxies: [b]}]\n');
    const payload = { ids: [first, second], outputName: 'conflict.yaml' };
    for (const preview of [true, false]) {
      const response = await post('/api/derived/yaml', { ...payload, preview });
      expect(response.status).toBe(409);
      const body = await response.json() as any;
      expect(body.conflicts.map((conflict: any) => conflict.field)).toEqual(['["dns"]["enable"]', '["proxy-groups"][name="shared"]']);
      expect(body.conflicts[1].sources).toEqual(['@uploads:/one.yaml', '@uploads:/two.yaml']);
    }
    expect(await env.DB.prepare("SELECT id FROM objects WHERE path = '/conflict.yaml'").first()).toBeNull();
    expect((await env.BUCKET.list({ prefix: 'derived/' })).objects).toHaveLength(0);
  });
});

describe('Files maintenance', () => {
  it('orders selected dependents before the current source version and keeps deletion authenticated', async () => {
    const source = await uploaded('source.yaml', 'values: [one]\n');
    const other = await uploaded('other.yaml', 'values: [two]\n');
    const output = await post('/api/derived/yaml', { ids: [source, other], outputName: 'dependent.yaml', preview: false });
    expect(output.status, await output.clone().text()).toBe(200);
    const { objectId } = await output.json() as any;
    const newer = await uploaded('source.yaml', 'values: [newer]\n');
    expect(newer).toBeGreaterThan(objectId);
    expect((await post('/api/files/delete-plan', { ids: [newer, objectId] }, false)).status).toBe(401);
    expect((await post('/api/files/delete', { id: newer })).status).toBe(409);
    const plan = await post('/api/files/delete-plan', { ids: [newer, objectId] });
    expect(plan.status, await plan.clone().text()).toBe(200);
    expect((await plan.json() as any).ids).toEqual([objectId, newer]);
    expect((await post('/api/files/delete', { id: objectId })).status).toBe(200);
    expect((await post('/api/files/delete', { id: newer })).status).toBe(200);
    expect((await call('/api/files/download?id=' + other, { headers: { cookie } })).status).toBe(200);
  });

  it('overwrites the previewed upload in place and keeps its latest direct link', async () => {
    const name = 'shared.yaml';
    const prior = await uploaded(name, 'values: [old]\n');
    const direct = await link(prior);
    const other = await uploaded('other.yaml', 'values: [new]\n');
    const third = await uploaded('third.yaml', 'values: [third]\n');
    const legacy = await post('/api/derived/yaml', { ids: [other, third], outputName: name, preview: false });
    expect(legacy.status, await legacy.clone().text()).toBe(200);
    const oldDerived = (await legacy.json() as any).objectId;
    const payload = { ids: [prior, other], outputName: name, overwriteUploads: true };
    const preview = await post('/api/derived/yaml', { ...payload, preview: true });
    expect(preview.status, await preview.clone().text()).toBe(200);
    expect((await preview.json() as any).replacement).toEqual({ id: prior, hostId: '@uploads', path: '/' + name });
    expect((await post('/api/derived/yaml', { ...payload, preview: false, replaceId: oldDerived })).status).toBe(409);
    expect(await (await call(new URL(direct.url).pathname)).text()).toBe('values: [old]\n');
    const merged = await post('/api/derived/yaml', { ...payload, preview: false, replaceId: prior });
    expect(merged.status, await merged.clone().text()).toBe(200);
    const { objectId } = await merged.json() as any;
    const active = await env.DB.prepare('SELECT id, host_id FROM objects WHERE path = ? AND deleted_at IS NULL ORDER BY host_id')
      .bind('/' + name).all();
    expect(active.results).toEqual([{ id: oldDerived, host_id: '@derived' }, { id: objectId, host_id: '@uploads' }]);
    expect(parse(await (await call(new URL(direct.url).pathname)).text())).toEqual({ values: ['new', 'old'] });
    expect((await post('/api/files/delete', { id: objectId })).status).toBe(200);
  });

  it('refuses an overwrite that would create a dependency loop', async () => {
    const source = await uploaded('source.yaml', 'values: [one]\n');
    const other = await uploaded('other.yaml', 'values: [two]\n');
    const made = await post('/api/derived/yaml', { ids: [source, other], outputName: 'dependent.yaml', preview: false });
    expect(made.status).toBe(200);
    const { objectId } = await made.json() as any;
    const preview = await post('/api/derived/yaml', {
      ids: [objectId, other], outputName: 'source.yaml', overwriteUploads: true, preview: true,
    });
    expect(preview.status).toBe(409);
    expect((await preview.json() as any).error).toMatch(/depends on the output file/);
  });
  it('also rejects a combined-file replacement that closes a loop through an overwritten upload', async () => {
    const first = await uploaded('a.yaml', 'values: [one]\n');
    const other = await uploaded('other.yaml', 'values: [two]\n');
    const third = await uploaded('third.yaml', 'values: [three]\n');
    const made = await post('/api/derived/yaml', { ids: [other, third], outputName: 'b.yaml', preview: false });
    expect(made.status).toBe(200);
    const combined = (await made.json() as any).objectId;
    const overwritten = await post('/api/derived/yaml', {
      ids: [combined, other], outputName: 'a.yaml', overwriteUploads: true, replaceId: first, preview: false,
    });
    expect(overwritten.status, await overwritten.clone().text()).toBe(200);
    const source = (await overwritten.json() as any).objectId;
    const preview = await post('/api/derived/yaml', {
      ids: [source, other], outputName: 'b.yaml', overwriteUploads: true, preview: true,
    });
    expect(preview.status).toBe(409);
    expect((await preview.json() as any).error).toMatch(/depends on the output file/);
    const legacy = await post('/api/derived/run', {
      outputName: 'b.yaml', combination: 'yaml-list-union',
      sources: [{ hostId: '@uploads', pattern: '/a.yaml' }, { hostId: '@uploads', pattern: '/other.yaml' }],
    });
    expect(legacy.status).toBe(409);
    expect((await legacy.json() as any).error).toMatch(/depends on the output file/);
  });

});
