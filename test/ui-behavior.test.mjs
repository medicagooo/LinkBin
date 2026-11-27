import { test } from 'node:test';
import assert from 'node:assert/strict';
import { page, file, host } from './ui-harness.mjs';

test('saving a host reads credential mode independently of sign-in state', async () => {
  const p = await page();
  p.get('f-address').value = 'example.test'; p.get('f-username').value = 'test'; p.get('f-password').value = 'test fixture';
  await p.click('saveHost');
  assert.ok(p.calls.some(c => c.path === '/api/hosts' && c.method === 'POST'));
});

test('collection displays actual totals and refreshes files and capacity', async () => {
  const p = await page({ '/api/collect': { ok: true, run: true, machineId: 'demo', totals: { stored: 2, skipped: 1, failed: 0 }, collectionImplemented: true } });
  const before = p.calls.length;
  await p.click('collectNow');
  assert.doesNotMatch(p.get('collectResult').textContent, /not built yet/);
  assert.match(p.get('collectResult').textContent, /2/);
  assert.ok(p.calls.slice(before).some(c => c.path.startsWith('/api/objects')));
  assert.ok(p.calls.slice(before).some(c => c.path === '/api/usage'));
});

test('no-host collection and empty upload are disabled', async () => {
  const p = await page({ '/api/hosts': { hosts: [] } });
  assert.equal(p.get('collectNow').disabled, true);
  assert.equal(p.get('uploadFiles').disabled, true);
});

test('failed file listing displays an error and retry action', async () => {
  const p = await page({ '/api/objects': { status: 503, body: { error: 'fixture unavailable' } } });
  assert.match(p.get('objectlist').textContent, /fixture unavailable/);
  assert.ok(p.get('objectlist').querySelector('button'));
});

test('uploads reject oversize files before transmission', async () => {
  const p = await page();
  p.get('f-upload').files = [{ name: 'too-big.bin', size: 104857601 }];
  await p.get('f-upload').dispatch('change'); await p.click('uploadFiles');
  assert.match(p.get('uploadQueue').textContent, /100 MiB/);
  assert.equal(p.get('uploadFiles').disabled, true);
  assert.equal(p.calls.filter(c => c.path.startsWith('/api/files/upload')).length, 0);
});

test('upload queue continues after failure and retry sends only failed files', async () => {
  let failures = 0;
  const p = await page({ '/api/files/upload': (path) => path.includes('bad.yaml') && failures++ === 0 ? { status: 503, body: { error: 'temporary upload error' } } : { ok: true } });
  p.get('f-upload').files = [{ name: 'good.yaml', size: 10 }, { name: 'bad.yaml', size: 20 }];
  await p.get('f-upload').dispatch('change'); await p.click('uploadFiles');
  assert.match(p.get('uploadQueue').textContent, /temporary upload error/);
  assert.equal(p.get('retryUploads').disabled, false);
  await p.click('retryUploads');
  const uploads = p.calls.filter(c => c.path.startsWith('/api/files/upload'));
  assert.equal(uploads.length, 3);
  assert.equal(uploads.filter(c => c.path.includes('good.yaml')).length, 1);
  assert.equal(p.get('retryUploads').disabled, true);
});

test('upload queue retains a network failure and proceeds to the next file', async () => {
  const p = await page({ '/api/files/upload': path => path.includes('bad.yaml') ? new Error('offline fixture') : { ok: true } });
  p.get('f-upload').files = [{ name: 'bad.yaml', size: 1 }, { name: 'good.yaml', size: 1 }];
  await p.get('f-upload').dispatch('change'); await p.click('uploadFiles');
  assert.equal(p.calls.filter(c => c.path.startsWith('/api/files/upload')).length, 2);
  assert.equal(p.get('retryUploads').disabled, false);
  assert.match(p.get('uploadQueue').textContent, /Uploaded/);
});

test('available-file sharing validates password and posts the selected version id', async () => {
  const p = await page({ '/api/shares': (path, init) => init.method === 'POST' ? { ok: true, share: { url: 'http://localhost/s/fixture', expiresAt: '2026-10-09T00:00:00Z', hasPassword: true } } : { shares: [] } });
  assert.equal(p.get('makeShare').disabled, true);
  p.get('s-object').value = '1'; await p.get('s-object').dispatch('change');
  p.get('s-password').value = 'fixture password'; await p.get('s-password').dispatch('input');
  assert.equal(p.get('makeShare').disabled, false);
  await p.click('makeShare');
  const posted = p.calls.find(c => c.path === '/api/shares' && c.method === 'POST');
  assert.equal(JSON.parse(posted.body).objectId, 1);
  assert.equal(p.get('s-password').value, '');
  assert.equal(p.get('makeShare').disabled, true);
});

test('unavailable and replaced versions cannot be selected for sharing', async () => {
  const p = await page({ '/api/objects': { objects: [{ ...file, bytesPresent: false }, { ...file, id: 2, live: false }], total: 2 } });
  assert.equal(p.get('s-object').options.length, 1);
  assert.equal(p.get('makeShare').disabled, true);
});

test('file-row sharing opens links and selects a file outside the picker first page', async () => {
  const selected = { ...file, id: 201, path: '/outside-first-page.yaml' };
  const p = await page({ '/api/objects': path => path.includes('limit=50') ? { objects: [selected], total: 1 } : { objects: [file], total: 201 } });
  await p.get('objectlist').querySelector('.file-target').dispatch('click');
  const share = p.get('objectlist').querySelectorAll('button').find(b => b.textContent === 'Share');
  await share.dispatch('click'); await p.flush();
  assert.equal(p.get('app').getAttribute('data-view'), 'links');
  assert.equal(p.get('s-object').value, '201');
  assert.match(p.get('shareSelected').textContent, /outside-first-page/);
});

test('file rows keep direct links and download while removing path copy and importance controls', async () => {
  const p = await page({ '/api/file-links': { links: [{ host_id: file.hostId, path: file.path, url: 'http://localhost/d/fixture', token: 'fixture' }] } });
  const target = p.get('objectlist').querySelector('.file-target');
  const tail = p.get('objectlist').querySelector('.rule-tail');
  assert.equal(tail.hidden, true);
  assert.doesNotMatch(tail.textContent, /Copy path|Copy id|Mark important/);
  assert.equal(tail.querySelector('a').href, '/api/files/download?id=1');
  await target.dispatch('click');
  assert.equal(tail.hidden, false);
  assert.match(tail.textContent, /Copy direct link/);
  assert.match(tail.textContent, /Cancel link/);
});

test('clipboard rejection shows manual copy and never claims success', async () => {
  const p = await page({ '/api/file-links': { links: [{ host_id: 'demo', path: file.path, url: 'http://localhost/d/fixture', token: 'fixture' }] } }, { clipboard: { writeText: () => Promise.reject(new Error('denied')) }, legacyCopy: false });
  const copy = p.get('directLinks').querySelectorAll('button').find(b => b.textContent === 'Copy');
  await copy.dispatch('click'); await p.flush();
  assert.equal(copy.textContent, 'Copy');
  assert.equal(copy.disabled, false);
  assert.equal(p.get('directLinks').querySelector('.manual-copy').value, 'http://localhost/d/fixture');
});

test('clipboard confirmation waits for the actual write', async () => {
  let copied;
  const pending = new Promise(resolve => { copied = resolve; });
  const p = await page({ '/api/file-links': { links: [{ host_id: 'demo', path: file.path, url: 'http://localhost/d/fixture', token: 'fixture' }] } }, { clipboard: { writeText: () => pending } });
  const copy = p.get('directLinks').querySelectorAll('button').find(b => b.textContent === 'Copy');
  await copy.dispatch('click'); await p.flush();
  assert.equal(copy.textContent, 'Copy'); assert.equal(copy.disabled, true);
  copied(); await p.flush();
  assert.equal(copy.textContent, 'Copied');
});

test('unreachable and stopped collection receipts preserve their actual outcomes', async () => {
  for (const [body, expected] of [
    [{ connected: false, error: 'connection refused' }, /Could not connect/],
    [{ stoppedEarly: true }, /next run will resume/],
  ]) {
    const p = await page({ '/api/collect': { ok: true, run: true, machineId: 'demo', totals: { stored: 0, skipped: 0, failed: 1 }, ...body } });
    await p.click('collectNow'); assert.match(p.get('collectResult').textContent, expected);
  }
});

test('YAML selection requires a fresh clean preview and exposes the merged download', async () => {
  const another = { ...file, id: 2, hostId: 'other' };
  const p = await page({
    '/api/objects': { objects: [file, another], total: 2 },
    '/api/derived/yaml': (_path, init) => JSON.parse(init.body).preview
      ? { ok: true, sources: ['demo:/configs/a.yaml', 'other:/configs/a.yaml'], bytes: 42 }
      : { ok: true, objectId: 3, bytes: 42 },
  });
  const rows = p.get('objectlist').querySelectorAll('.file-check');
  for (const checkbox of rows) { checkbox.checked = true; await checkbox.dispatch('change'); }
  assert.equal(p.get('downloadSelected').getAttribute('href'), '/api/files/download-zip?ids=1,2');
  await p.click('mergeSelected');
  assert.equal(p.get('merges-panel').hidden, false);
  assert.equal(p.get('buildMerge').disabled, true);
  await p.click('previewMerge');
  assert.equal(p.get('buildMerge').disabled, false);
  p.get('m-name').value = 'different.yaml';
  await p.get('m-name').dispatch('input');
  assert.equal(p.get('buildMerge').disabled, true);
  await p.click('previewMerge');
  await p.click('buildMerge');
  assert.equal(p.get('mergePreview').querySelector('a').href, '/api/files/download?id=3');
  assert.deepEqual(JSON.parse(p.calls.filter(c => c.path === '/api/derived/yaml').at(-1).body),
    { outputName: 'different.yaml', ids: [1, 2], preview: false, overwriteUploads: true, replaceId: null });
});

test('the clmi.yaml template selects the current eight files and blocks submission on conflicts', async () => {
  const examples = Array.from({ length: 8 }, (_, i) => ({ ...file, id: i + 1, hostId: 'host-' + i, path: '/etc/s-box/clmi.yaml' }));
  const p = await page({
    '/api/objects': path => path.includes('path=%2Fetc%2Fs-box%2Fclmi.yaml')
      ? { objects: examples, total: 8 } : { objects: [file], total: 1 },
    '/api/derived/yaml': { status: 409, body: { conflicts: [
      { field: 'proxy-groups', sources: ['host-1:/etc/s-box/clmi.yaml', 'host-2:/etc/s-box/clmi.yaml'], problem: 'Same name' },
    ] } },
  });
  await p.click('yamlTemplate');
  assert.equal(p.get('yamlChoices').querySelectorAll('.file-check').filter(input => input.checked).length, 8);
  assert.match(p.get('mergePreview').textContent, /Selected 8/);
  await p.click('previewMerge');
  assert.match(p.get('mergePreview').textContent, /proxy-groups.*host-1.*host-2/);
  assert.equal(p.get('buildMerge').disabled, true);
  await p.click('buildMerge');
  assert.equal(p.calls.filter(c => c.path === '/api/derived/yaml').length, 1);
});

test('loading a template immediately invalidates the previous preview', async () => {
  const another = { ...file, id: 2, hostId: 'other' };
  let release;
  const waiting = new Promise(resolve => { release = resolve; });
  const p = await page({
    '/api/objects': path => path.includes('path=%2Fetc%2Fs-box%2Fclmi.yaml') ? waiting : { objects: [file, another], total: 2 },
    '/api/derived/yaml': { ok: true, sources: ['demo', 'other'], bytes: 42 },
  });
  for (const checkbox of p.get('objectlist').querySelectorAll('.file-check')) {
    checkbox.checked = true;
    await checkbox.dispatch('change');
  }
  await p.click('mergeSelected');
  await p.click('previewMerge');
  assert.equal(p.get('buildMerge').disabled, false);
  const loading = p.click('yamlTemplate');
  await p.flush();
  assert.equal(p.get('buildMerge').disabled, true);
  await p.click('buildMerge');
  assert.equal(p.calls.filter(c => c.path === '/api/derived/yaml').length, 1);
  release({ objects: [], total: 0 });
  await loading;
  assert.equal(p.get('buildMerge').disabled, true);
});

test('changing the YAML search removes its old pagination before the new results arrive', async () => {
  let release;
  const waiting = new Promise(resolve => { release = resolve; });
  const p = await page({
    '/api/objects': path => path.includes('q=new') ? waiting : { objects: [file], total: 2 },
  });
  await p.document.querySelector('[data-view-button="merges"]').dispatch('click');
  await p.flush();
  assert.ok(p.get('yamlChoices').querySelector('.yaml-more'));
  p.get('yamlSearch').value = 'new';
  await p.get('yamlSearch').dispatch('input');
  assert.equal(p.get('yamlChoices').querySelector('.yaml-more'), null);
  release({ objects: [{ ...file, id: 4, path: '/new.yaml' }], total: 1 });
  await p.flush();
  assert.match(p.get('yamlChoices').textContent, /new\.yaml/);
  assert.doesNotMatch(p.get('yamlChoices').textContent, /configs\/a\.yaml/);
});

test('manual collection recovery replaces the host row and its stale warning', async () => {
  let recovered = false;
  const p = await page({
    '/api/runs': () => ({ targetSeconds: 1500, hosts: [
      { id: 'demo', label: 'Demo host', enabled: true, attention: recovered ? null : 'late',
        run: { id: recovered ? 2 : 1, startedAt: '2026-10-08T00:00:00Z', outcome: recovered ? 'success' : 'problems',
          stored: recovered ? 1 : 0, skipped: 0, failed: recovered ? 0 : 1, issueCount: recovered ? 0 : 1 } },
    ] }),
    '/api/collect': () => { recovered = true; return { ok: true, run: true, machineId: 'demo', totals: { stored: 1 } }; },
  });
  assert.match(p.get('runlist').textContent, /past 25 min/);
  assert.equal(p.get('runlist').querySelectorAll('li').length, 1);
  await p.click('collectNow');
  assert.doesNotMatch(p.get('runlist').textContent, /past 25 min/);
  assert.equal(p.get('runlist').querySelectorAll('li').length, 1);
  assert.match(p.get('runlist').textContent, /1 stored.*0 failed/);
});

test('late search replies cannot replace the latest file results', async () => {
  let release;
  const pending = new Promise(resolve => { release = resolve; });
  const p = await page({ '/api/objects': path => path.includes('q=old') ? pending : { objects: [{ ...file, path: '/new.yaml' }], total: 1 } });
  p.get('b-search').value = 'old'; await p.get('b-search').dispatch('input'); await p.flush();
  p.get('b-search').value = 'new'; await p.get('b-search').dispatch('input'); await p.flush();
  release({ objects: [{ ...file, path: '/old.yaml' }], total: 1 }); await p.flush();
  assert.match(p.get('objectlist').textContent, /new.yaml/);
  assert.doesNotMatch(p.get('objectlist').textContent, /old.yaml/);
});

test('failed replacement search removes old pagination and retries its first page', async () => {
  let failed = false;
  const p = await page({ '/api/objects': path => {
    if (!path.includes('q=new')) return { objects: [file], total: 60 };
    if (!failed) { failed = true; return { status: 503, body: { error: 'search unavailable' } }; }
    return { objects: [{ ...file, path: '/new.yaml' }], total: 1 };
  } });
  assert.ok(p.get('browseMore'));
  p.get('b-search').value = 'new'; await p.get('b-search').dispatch('input'); await p.flush();
  assert.equal(Boolean(p.get('browseMore')), false);
  await p.get('objectlist').querySelector('button').dispatch('click'); await p.flush();
  assert.match(p.get('objectlist').textContent, /new.yaml/);
  assert.ok(p.calls.filter(c => c.path.includes('q=new')).every(c => !c.path.includes('offset=') || c.path.includes('offset=0')));
});

test('deleting a selected sharing file clears its selection and disables creation', async () => {
  let deleted = false;
  const p = await page({ '/api/files/delete': () => { deleted = true; return { ok: true }; },
    '/api/objects': () => ({ objects: deleted ? [] : [file], total: deleted ? 0 : 1 }) });
  p.get('s-object').value = '1'; await p.get('s-object').dispatch('change');
  p.get('s-password').value = 'fixture password'; await p.get('s-password').dispatch('input');
  assert.equal(p.get('makeShare').disabled, false);
  const remove = p.get('objectlist').querySelectorAll('button').find(b => b.textContent === 'Delete file');
  await remove.dispatch('click'); await p.flush();
  assert.equal(p.get('s-object').value, '');
  assert.equal(p.get('makeShare').disabled, true);
});

test('collection and upload timeout messages use their actual request budgets', async () => {
  const aborted = Object.assign(new Error('fixture aborted'), { name: 'AbortError' });
  const p = await page({ '/api/collect': aborted, '/api/files/upload': aborted });
  await p.click('collectNow');
  assert.match(p.get('collectResult').textContent, /360 seconds/);
  p.get('f-upload').files = [{ name: 'a.yaml', size: 1 }];
  await p.get('f-upload').dispatch('change'); await p.click('uploadFiles');
  assert.match(p.get('uploadQueue').textContent, /120 seconds/);
});

test('navigation and new workflow copy work in all four locales', async () => {
  for (const locale of ['en','zh-CN','zh-TW','ja']) {
    const p = await page({}, { locale });
    const nav = p.document.querySelectorAll('[data-view-button]');
    assert.equal(nav.length, 4);
    assert.ok(nav.every(b => !b.textContent.startsWith('ui.')));
    await nav.find(b => b.getAttribute('data-view-button') === 'merges').dispatch('click');
    assert.equal(p.get('merges-panel').hidden, false);
    assert.equal(p.get('files-panel').hidden, true);
  }
});

test('a failed automatic login after password setup keeps management hidden', async () => {
  const p = await page({ '/api/auth/state': { configured: false, signedIn: false }, '/api/auth/setup': { ok: true }, '/api/auth/login': { status: 503, body: { error: 'login unavailable' } } });
  p.get('gate-password').value = 'fixture password'; await p.get('gate-form').dispatch('submit'); await p.flush();
  assert.equal(p.get('workspace').hidden, true);
  assert.match(p.get('gate-hint').textContent, /login unavailable/);
  assert.equal(p.calls.filter(c => c.path === '/api/hosts').length, 0);
});

test('batch delete confirms once, uses the planned order, and keeps retryable failures selected', async () => {
  const files = [file, { ...file, id: 2, hostId: '@derived' }, { ...file, id: 3, hostId: '@uploads' }];
  const removed = new Set();
  const confirms = [];
  const p = await page({
    '/api/objects': () => ({ objects: files.filter(file => !removed.has(file.id)), total: files.length - removed.size }),
    '/api/files/delete-plan': { ok: true, ids: [2, 1] },
    '/api/files/delete': (_path, init) => {
      const { id } = JSON.parse(init.body);
      if (id === 1) return { status: 409, body: { error: 'still used by a combined file' } };
      removed.add(id);
      return { ok: true, deleted: id };
    },
  }, { confirm: message => { confirms.push(message); return confirms.length > 1; } });
  for (const checkbox of p.get('objectlist').querySelectorAll('.file-check').slice(0, 2)) {
    checkbox.checked = true;
    await checkbox.dispatch('change');
  }
  await p.click('deleteSelected');
  assert.equal(p.calls.filter(call => call.path === '/api/files/delete-plan').length, 0);
  await p.click('deleteSelected');
  assert.equal(confirms.length, 2);
  assert.match(confirms[1], /Delete 2 selected files/);
  assert.deepEqual(p.calls.filter(call => call.path === '/api/files/delete').map(call => JSON.parse(call.body).id), [2, 1]);
  assert.match(p.get('deleteSelectedResult').textContent, /Deleted 1.*Failed 1.*demo:\/configs\/a.yaml.*still used/);
  assert.match(p.get('fileSelectedCount').textContent, /^1 selected/);
  assert.equal(p.get('downloadSelected').getAttribute('href'), '/api/files/download-zip?ids=1');
});

test('YAML overwrite shows the target and sends the exact previewed version', async () => {
  const same = { ...file, id: 2, hostId: '@uploads', path: '/merged.yaml' };
  const p = await page({
    '/api/objects': { objects: [file, same], total: 2 },
    '/api/derived/yaml': (_path, init) => JSON.parse(init.body).preview
      ? { ok: true, sources: ['demo:/configs/a.yaml', '@uploads:/merged.yaml'], replacement: same, bytes: 42 }
      : { ok: true, objectId: 3, bytes: 42 },
  });
  for (const checkbox of p.get('objectlist').querySelectorAll('.file-check')) {
    checkbox.checked = true;
    await checkbox.dispatch('change');
  }
  await p.click('mergeSelected');
  await p.click('previewMerge');
  assert.equal(p.get('buildMerge').textContent, 'Overwrite file');
  assert.match(p.get('mergePreview').textContent, /replace @uploads:\/merged.yaml/);
  await p.click('buildMerge');
  const requests = p.calls.filter(call => call.path === '/api/derived/yaml').map(call => JSON.parse(call.body));
  assert.equal(requests[0].overwriteUploads, true);
  assert.equal(requests[1].replaceId, 2);
  assert.match(p.get('mergePreview').textContent, /Replaced @uploads:\/merged.yaml/);
  assert.match(p.get('fileSelectedCount').textContent, /^1 selected/);
});

test('batch deletion can retry a current row after its bytes have already disappeared', async () => {
  let missing = false;
  let deleted = false;
  const p = await page({
    '/api/objects': () => ({ objects: deleted ? [] : [{ ...file, bytesPresent: !missing }], total: deleted ? 0 : 1 }),
    '/api/files/delete-plan': { ids: [1] },
    '/api/files/delete': () => {
      if (missing) { deleted = true; return { ok: true, deleted: 1 }; }
      missing = true;
      return { status: 500, body: { error: 'metadata update interrupted' } };
    },
  });
  const checkbox = p.get('objectlist').querySelector('.file-check');
  checkbox.checked = true;
  await checkbox.dispatch('change');
  await p.click('deleteSelected');
  const retry = p.get('objectlist').querySelector('.file-check');
  assert.equal(retry.checked, true);
  assert.equal(retry.disabled, false);
  assert.equal(p.get('downloadSelected').getAttribute('href'), null);
  assert.equal(p.get('mergeSelected').disabled, true);
  assert.equal(p.get('deleteSelected').disabled, false);
  await p.click('deleteSelected');
  assert.match(p.get('deleteSelectedResult').textContent, /Deleted 1.*Failed 0/);
  assert.match(p.get('fileSelectedCount').textContent, /^0 selected/);
});
