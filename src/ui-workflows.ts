/**
 * Client workflows embedded by renderIndexPage in ui.ts. They use the existing authenticated
 * API helper and renderers; no separate bundle or network asset is loaded. See docs/ui-workflows.md
 * for request ordering, upload retries and the unchanged storage/sharing contracts.
 */
export const WORKFLOW_SCRIPT = `
  var currentView = 'files';
  var hostFormOpen = false;
  var sectionRequests = Object.create(null);
  var shareFiles = [];
  var selectedShareFile = null;
  var shareBusy = false;
  var collectBusy = false;
  var hostsLoaded = false;
  var uploadBusy = false;
  var uploadQueue = [];
  var usageCache = null;
  var verifiedMerge = null;
  var fileSelection = new Map();
  var fileDeleteBusy = false;
  var yamlSelection = new Map();
  var yamlOffset = 0;
  var mergeBusy = false;
  var mergeGenerating = false;
  var yamlTemplateBusy = false;
  var mergeRevision = 0;

  function selectView(view) {
    currentView = view;
    $('app').setAttribute('data-view', view);
    document.querySelectorAll('[data-panel]').forEach(function (panel) {
      panel.hidden = panel.getAttribute('data-panel') !== view;
    });
    $('hostform').hidden = view !== 'hosts' || !hostFormOpen;
    if (view === 'merges' && authMode === 'in' && !yamlTemplateBusy) loadYamlFiles();
    document.querySelectorAll('[data-view-button]').forEach(function (button) {
      var active = button.getAttribute('data-view-button') === view;
      button.setAttribute('aria-pressed', String(active));
      button.classList.toggle('active', active);
    });
  }

  function feedback(id, message, bad) {
    var target = $(id);
    clear(target);
    target.appendChild(node('p', bad ? 'hint error' : 'hint', message));
  }

  function mutate(button, path, payload, success, target) {
    if (button.disabled) return;
    button.disabled = true;
    return api(path, { method: 'POST', body: JSON.stringify(payload) }).then(function (result) {
      button.disabled = false;
      var old = target.querySelector('.action-error'); if (old) old.remove();
      if (!result.ok || result.body.ok === false) {
        var error = node('p', 'hint error action-error', result.body.error || t('shares.failed'));
        error.setAttribute('role', 'status'); target.appendChild(error); return;
      }
      success(result.body);
    });
  }

  // The latest request owns a section. Late search/refresh replies cannot repaint a newer result.
  function loadSection(id, path, render, retry, preserve) {
    var target = $(id);
    var request = (sectionRequests[id] || 0) + 1;
    sectionRequests[id] = request;
    target.setAttribute('aria-busy', 'true');
    if (!target.firstChild) target.appendChild(node('p', 'hint', t('ui.loading')));
    return api(path).then(function (result) {
      if (sectionRequests[id] !== request) return undefined;
      target.setAttribute('aria-busy', 'false');
      var old = target.querySelector('.load-error');
      if (old) old.remove();
      if (!result.ok || result.body.ok === false) {
        if (!preserve) clear(target);
        var error = node('div', 'load-error');
        error.setAttribute('role', 'status');
        error.appendChild(node('p', 'hint error', result.body.error || t('shares.failed')));
        var button = node('button', 'ghost small', t('ui.retry'));
        button.type = 'button';
        button.addEventListener('click', retry);
        error.appendChild(button);
        target.appendChild(error);
        return null;
      }
      if (!preserve) clear(target);
      render(result.body);
      return result.body;
    });
  }

  function updateActions() {
    $('collectNow').disabled = collectBusy || !hostsLoaded || !hostCache.some(function (h) { return !!h.enabled; });
    $('makeShare').disabled = shareBusy || !selectedShareFile || $('s-password').value.length < 8 || $('s-password').value.length > 1024;
    $('uploadFiles').disabled = uploadBusy || !uploadQueue.some(function (entry) { return entry.status === 'pending'; });
    $('retryUploads').disabled = uploadBusy || !uploadQueue.some(function (entry) { return entry.status === 'failed'; });
    $('f-upload').disabled = uploadBusy;
    $('s-search').disabled = shareBusy;
    $('s-object').disabled = shareBusy || !shareFiles.length;
    var request = mergeRequest();
    var ready = request.ids.length >= 2 && /\\.ya?ml$/i.test(request.outputName);
    var editingDisabled = mergeGenerating || yamlTemplateBusy;
    $('previewMerge').disabled = !ready || mergeBusy || editingDisabled;
    $('buildMerge').disabled = !ready || mergeBusy || editingDisabled || JSON.stringify(request) !== (verifiedMerge && verifiedMerge.snapshot);
    $('buildMerge').textContent = t(verifiedMerge && verifiedMerge.replacement ? 'yaml.replace' : 'yaml.build');
    $('yamlTemplate').disabled = editingDisabled;
    $('clearYamlSelection').disabled = editingDisabled || !request.ids.length;
    $('yamlSearch').disabled = editingDisabled;
    $('m-name').disabled = editingDisabled;
    $('yamlChoices').querySelectorAll('.file-check').forEach(function (input) {
      input.disabled = editingDisabled || input.getAttribute('data-unavailable') === 'true';
    });
    $('yamlSelectedCount').textContent = t('yaml.selectedCount', { n: request.ids.length });
    $('collectHint').textContent = !hostsLoaded ? t('ui.loading') : hostCache.some(function (h) { return !!h.enabled; }) ? '' : t('ui.needHost');
  }

  function chooseShareFile() {
    selectedShareFile = shareFiles.find(function (file) { return String(file.id) === $('s-object').value; }) || null;
    $('shareSelected').textContent = selectedShareFile ? selectedShareFile.hostId + ': ' + selectedShareFile.path + ' (' + bytes(selectedShareFile.sizeBytes) + ')' : t('ui.selectFile');
    updateActions();
  }

  function loadShareFiles(selected) {
    var chosen = selected || selectedShareFile;
    var query = $('s-search').value.trim();
    $('makeShare').disabled = true;
    return loadSection('shareChoices', '/api/objects?verify=1&limit=200&sort=path&q=' + encodeURIComponent(query), function (body) {
      shareFiles = (body.objects || []).filter(function (file) { return file.live && file.bytesPresent !== false; });
      if (selected && !shareFiles.some(function (file) { return file.id === selected.id; })) shareFiles.unshift(selected);
      var select = $('s-object');
      clear(select);
      var empty = node('option', null, t('ui.selectFile')); empty.value = ''; select.appendChild(empty);
      shareFiles.forEach(function (file) {
        var option = node('option', null, file.hostId + ': ' + file.path);
        option.value = String(file.id); select.appendChild(option);
      });
      select.value = chosen && shareFiles.some(function (file) { return file.id === chosen.id; }) ? String(chosen.id) : '';
      if (body.total > 200) $('shareChoices').appendChild(node('p', 'hint', t('ui.moreFiles')));
      chooseShareFile();
    }, function () { loadShareFiles(selected); }).then(function (body) {
      if (body === null) { selectedShareFile = null; shareFiles = []; updateActions(); }
    });
  }

  function renderUploadQueue() {
    var target = $('uploadQueue'); clear(target);
    if (!uploadQueue.length) { target.appendChild(node('p', 'hint', t('ui.emptyUploads'))); updateActions(); return; }
    var list = node('ul', 'upload-list');
    uploadQueue.forEach(function (entry) {
      var row = node('li', 'upload-row');
      var name = node('span', 'upload-name', entry.name + ' (' + bytes(entry.size) + ')');
      row.appendChild(name);
      row.appendChild(chip(t('ui.upload.' + entry.status), entry.status === 'failed' || entry.status === 'blocked' ? 'err' : entry.status === 'done' ? 'ok' : 'quiet'));
      if (entry.error) row.appendChild(node('p', 'hint error', entry.error));
      list.appendChild(row);
    });
    target.appendChild(list);
    var processed = uploadQueue.filter(function (entry) { return ['done','failed','blocked'].indexOf(entry.status) >= 0; }).length;
    target.appendChild(node('p', 'hint', t('ui.processed', { done: processed, total: uploadQueue.length })));
    if (usageCache && uploadQueue.reduce(function (sum, entry) { return sum + (entry.status === 'pending' || entry.status === 'failed' ? entry.size : 0); }, 0) > usageCache.remainingBytes) {
      target.appendChild(node('p', 'hint error', t('ui.capacityWarning')));
    }
    updateActions();
  }

  // Keep failed File objects for explicit retry; release successful ones. Server admission remains authoritative.
  function uploadSelected(retry) {
    if (uploadBusy) return;
    var entries = uploadQueue.filter(function (entry) { return entry.status === (retry ? 'failed' : 'pending'); });
    if (!entries.length) return;
    uploadBusy = true;
    clear($('uploadResult'));
    var chain = Promise.resolve();
    entries.forEach(function (entry) {
      chain = chain.then(function () {
        entry.status = 'uploading'; entry.error = ''; renderUploadQueue();
        return api('/api/files/upload?name=' + encodeURIComponent(entry.name), { method: 'POST', body: entry.file, headers: { 'content-type': 'application/octet-stream' } }).then(function (result) {
          entry.status = result.ok && result.body.ok !== false ? 'done' : 'failed';
          entry.error = entry.status === 'failed' ? result.body.error || t('shares.failed') : '';
          if (entry.status === 'done') entry.file = null;
          renderUploadQueue();
        });
      });
    });
    renderUploadQueue();
    return chain.then(function () {
      uploadBusy = false; $('f-upload').value = ''; renderUploadQueue();
      loadObjects(); loadUsage(); loadShareFiles(); loadDirectLinks(); loadShares();
    });
  }

  function showCollection(result) {
    var body = result.body;
    clear($('collectResult'));
    if (!result.ok || body.ok === false) {
      feedback('collectResult', body.error || t('runs.collectFailed'), true);
      if (result.status === 0) $('collectResult').appendChild(node('p', 'hint', t('ui.collectUnknown')));
    } else if (!body.run) {
      feedback('collectResult', body.reason === 'out-of-time' ? t('runs.outOfTime') : t('runs.nothingToDo'), false);
    } else {
      feedback('collectResult', t(body.connected === false ? 'ui.collectUnreachable' : body.stoppedEarly ? 'ui.collectStopped' : 'ui.collectDone', { host: body.machineId }), body.connected === false || !!(body.totals && body.totals.failed));
      var totals = body.totals || {};
      $('collectResult').appendChild(node('p', 'hint', t('runs.counts', { stored: totals.stored || 0, skipped: totals.skipped || 0, failed: totals.failed || 0 })));
      if (body.error) $('collectResult').appendChild(node('p', 'hint error', body.error));
    }
    (body.notes || []).forEach(function (note) { $('collectResult').appendChild(node('p', 'hint', note)); });
    if (body.unreleasedSessions) $('collectResult').appendChild(node('p', 'hint error', t('ui.cleanupFailed', { n: body.unreleasedSessions })));
    loadRuns(); loadObjects(); loadUsage(); loadShareFiles(); loadDirectLinks(); loadShares();
  }

  function isYaml(file) {
    return /\\.ya?ml$/i.test(file.path);
  }

  function selectionCheckbox(file, selection, disabled, changed) {
    var input = node('input', 'file-check');
    input.type = 'checkbox';
    input.setAttribute('data-file-id', String(file.id));
    input.setAttribute('aria-label', t('files.selectOne', { source: file.hostId + ':' + file.path }));
    input.disabled = disabled;
    input.setAttribute('data-unavailable', String(disabled));
    input.checked = selection.has(file.id);
    input.addEventListener('change', function () {
      if (input.checked && selection.size < 200) selection.set(file.id, file);
      if (!input.checked) selection.delete(file.id);
      input.checked = selection.has(file.id);
      changed();
    });
    return input;
  }

  function updateFileSelection() {
    var count = fileSelection.size;
    var link = $('downloadSelected');
    var disabled = !count || fileDeleteBusy;
    var files = Array.from(fileSelection.values());
    var downloadable = !disabled && files.every(function (file) { return file.bytesPresent !== false; });
    link.setAttribute('aria-disabled', String(!downloadable));
    if (downloadable) link.setAttribute('href', '/api/files/download-zip?ids=' + Array.from(fileSelection.keys()).join(','));
    else link.removeAttribute('href');
    $('fileSelectedCount').textContent = t('files.selectedCount', { n: count });
    $('deleteSelected').disabled = disabled;
    $('clearSelected').disabled = disabled;
    $('mergeSelected').disabled = !downloadable || count < 2 || !files.every(isYaml);
    $('objectlist').querySelectorAll('.file-check').forEach(function (input) {
      input.disabled = fileDeleteBusy || input.getAttribute('data-unavailable') === 'true';
      input.checked = fileSelection.has(Number(input.getAttribute('data-file-id')));
    });
  }

  function mergeRequest() {
    return { outputName: $('m-name').value.trim(), ids: Array.from(yamlSelection.keys()).sort(function (a, b) { return a - b; }) };
  }

  function resetMergePreview() {
    mergeRevision++;
    verifiedMerge = null;
    clear($('mergePreview'));
    updateActions();
  }

  function loadYamlFiles(append, template) {
    var section = $('yamlChoices');
    if (!append) {
      var currentPager = section.querySelector('.yaml-more');
      if (currentPager) currentPager.remove();
      yamlOffset = 0;
    }
    var offset = yamlOffset;
    var query = '/api/objects?yaml=1&verify=1&limit=50&offset=' + offset + (template ? '&path=%2Fetc%2Fs-box%2Fclmi.yaml' : '&q=' + encodeURIComponent($('yamlSearch').value));
    return loadSection('yamlChoices', query, function (body) {
      var rows = body.objects || [];
      var pager = section.querySelector('.yaml-more');
      if (pager) pager.remove();
      if (template) {
        yamlSelection.clear();
        var examples = rows.filter(function (file) {
          return file.path === '/etc/s-box/clmi.yaml' && file.live && file.bytesPresent !== false && file.hostId.charAt(0) !== '@';
        });
        examples.forEach(function (file) { yamlSelection.set(file.id, file); });
        $('m-name').value = 'merged-clmi.yaml';
        resetMergePreview();
        feedback('mergePreview', t('yaml.templateResult', { n: examples.length }), !examples.length);
      }
      var list = section.querySelector('ul.rules-list');
      if (!list) {
        list = node('ul', 'rules-list');
        section.appendChild(list);
      }
      rows.forEach(function (file) {
        var available = file.live && file.bytesPresent !== false;
        if (!available && yamlSelection.delete(file.id)) resetMergePreview();
        var row = node('li', 'rule');
        var label = node('label', 'yaml-choice');
        label.appendChild(selectionCheckbox(file, yamlSelection, !available, resetMergePreview));
        label.appendChild(node('code', 'pattern', file.path));
        label.appendChild(chip(file.hostId, 'quiet'));
        if (!available) label.appendChild(chip(t('browse.gone'), 'warn'));
        row.appendChild(label);
        list.appendChild(row);
      });
      yamlOffset = offset + rows.length;
      if (!yamlOffset) section.appendChild(node('p', 'hint', t('yaml.empty')));
      if (yamlOffset < body.total && rows.length) {
        var more = node('button', 'ghost small yaml-more', t('browse.loadMore'));
        more.type = 'button';
        more.addEventListener('click', function () { more.disabled = true; loadYamlFiles(true); });
        section.appendChild(more);
      }
      updateActions();
    }, function () { if (template) useYamlTemplate(); else loadYamlFiles(append); }, append);
  }

  function submitYaml(preview) {
    if (mergeBusy || yamlTemplateBusy) return;
    var revision = mergeRevision;
    var payload = mergeRequest();
    var snapshot = JSON.stringify(payload);
    var replacement = verifiedMerge && verifiedMerge.replacement;
    if (!preview && (!verifiedMerge || snapshot !== verifiedMerge.snapshot)) return;
    payload.preview = preview;
    payload.overwriteUploads = true;
    if (!preview) payload.replaceId = replacement ? replacement.id : null;
    mergeBusy = true;
    mergeGenerating = !preview;
    verifiedMerge = null;
    feedback('mergePreview', t('ui.loading'), false);
    updateActions();
    api('/api/derived/yaml', { method: 'POST', body: JSON.stringify(payload) }).then(function (result) {
      mergeBusy = false;
      mergeGenerating = false;
      var current = revision === mergeRevision && snapshot === JSON.stringify(mergeRequest());
      if (!preview && result.ok && result.body.ok) {
        if (replacement) {
          fileSelection.delete(replacement.id);
          yamlSelection.delete(replacement.id);
          updateFileSelection();
        }
        loadObjects(); loadUsage(); loadShareFiles();
        if (currentView === 'merges') loadYamlFiles();
      }
      if (!current) { updateActions(); return; }
      var box = $('mergePreview');
      var body = result.body;
      if (!result.ok || !body.ok) {
        feedback('mergePreview', body.conflicts && body.conflicts.length ? t('yaml.conflicts') : body.error || t('merges.failed'), true);
        if (body.conflicts && body.conflicts.length) {
          var conflicts = node('ul', 'merge-preview bad');
          body.conflicts.forEach(function (conflict) {
            conflicts.appendChild(node('li', '', conflict.field + ' · ' + conflict.sources.join(', ') + ' · ' + conflict.problem));
          });
          box.appendChild(conflicts);
        }
      } else if (preview) {
        verifiedMerge = { snapshot: snapshot, replacement: body.replacement || null };
        feedback('mergePreview', t('yaml.ready', { n: body.sources.length, bytes: bytes(body.bytes) }), false);
        if (body.replacement) box.appendChild(node('p', 'hint', t('yaml.willReplace', { source: body.replacement.hostId + ':' + body.replacement.path })));
        var sources = node('ul', 'source-check');
        body.sources.forEach(function (source) { sources.appendChild(node('li', 'pattern', source)); });
        box.appendChild(sources);
      } else {
        feedback('mergePreview', t('merges.built', { bytes: bytes(body.bytes) }), false);
        if (replacement) box.appendChild(node('p', 'hint', t('yaml.replaced', { source: replacement.hostId + ':' + replacement.path })));
        var link = node('a', 'ghost small', t('files.download'));
        link.href = '/api/files/download?id=' + body.objectId;
        box.appendChild(link);
      }
      updateActions();
    });
  }

  async function deleteSelectedFiles() {
    if (fileDeleteBusy || !fileSelection.size) return;
    var files = new Map(fileSelection);
    if (!confirm(t('files.deleteSelectedConfirm', { n: files.size }))) return;
    fileDeleteBusy = true;
    updateFileSelection();
    var status = $('deleteSelectedResult');
    status.setAttribute('aria-busy', 'true');
    feedback('deleteSelectedResult', t('files.deleting', { n: 0, total: files.size }), false);
    var plan = await api('/api/files/delete-plan', { method: 'POST', body: JSON.stringify({ ids: Array.from(files.keys()) }) });
    if (!plan.ok || !Array.isArray(plan.body.ids) || new Set(plan.body.ids).size !== files.size ||
        plan.body.ids.length !== files.size || !plan.body.ids.every(function (id) { return files.has(id); })) {
      fileDeleteBusy = false;
      status.setAttribute('aria-busy', 'false');
      updateFileSelection();
      feedback('deleteSelectedResult', plan.body.error || t('files.deleteFailed'), true);
      return;
    }
    var deleted = [];
    var failures = [];
    var selectionChanged = false;
    for (var id of plan.body.ids) {
      var response = await api('/api/files/delete', { method: 'POST', body: JSON.stringify({ id: id }) });
      var file = files.get(id);
      var label = file.hostId + ':' + file.path;
      if (response.ok && response.body.ok) {
        deleted.push(label);
        fileSelection.delete(id);
        selectionChanged = yamlSelection.delete(id) || selectionChanged;
      } else {
        failures.push(label + ' · ' + (response.body.error || t('files.deleteFailed')));
        if (response.status === 404) {
          fileSelection.delete(id);
          selectionChanged = yamlSelection.delete(id) || selectionChanged;
        }
      }
      feedback('deleteSelectedResult', t('files.deleting', { n: deleted.length + failures.length, total: files.size }), false);
    }
    fileDeleteBusy = false;
    status.setAttribute('aria-busy', 'false');
    updateFileSelection();
    if (selectionChanged) resetMergePreview();
    feedback('deleteSelectedResult', t('files.deleteSummary', { deleted: deleted.length, failed: failures.length }), failures.length > 0);
    if (failures.length) {
      var list = node('ul', 'source-check');
      failures.forEach(function (failure) { list.appendChild(node('li', 'pattern', failure)); });
      status.appendChild(list);
    }
    if (deleted.length) {
      var details = node('details');
      details.appendChild(node('summary', 'hint', t('files.deleteDetails')));
      var successes = node('ul', 'source-check');
      deleted.forEach(function (label) { successes.appendChild(node('li', 'pattern', label + ' · ' + t('files.deletedOne'))); });
      details.appendChild(successes);
      status.appendChild(details);
    }
    loadObjects(); loadUsage(); loadDirectLinks(); loadShares(); loadShareFiles();
    if (currentView === 'merges' && !yamlTemplateBusy) loadYamlFiles();
  }

  $('deleteSelected').addEventListener('click', deleteSelectedFiles);
  $('clearSelected').addEventListener('click', function () {
    if (fileDeleteBusy) return;
    fileSelection.clear();
    $('objectlist').querySelectorAll('.file-check').forEach(function (checkbox) { checkbox.checked = false; });
    updateFileSelection();
  });
  $('mergeSelected').addEventListener('click', function () {
    if ($('mergeSelected').disabled || mergeGenerating || yamlTemplateBusy) return;
    yamlSelection = new Map(fileSelection);
    $('yamlSearch').value = '';
    resetMergePreview();
    selectView('merges');
  });
  function useYamlTemplate() {
    if (mergeGenerating || yamlTemplateBusy) return;
    yamlTemplateBusy = true;
    $('yamlSearch').value = 'clmi.yaml';
    resetMergePreview();
    return loadYamlFiles(false, true).finally(function () {
      yamlTemplateBusy = false;
      updateActions();
    });
  }
  $('yamlTemplate').addEventListener('click', useYamlTemplate);
  $('clearYamlSelection').addEventListener('click', function () {
    if (mergeGenerating || yamlTemplateBusy) return;
    yamlSelection.clear();
    $('yamlChoices').querySelectorAll('.file-check').forEach(function (checkbox) { checkbox.checked = false; });
    resetMergePreview();
  });
  $('yamlSearch').addEventListener('input', function () { loadYamlFiles(); });
  $('m-name').addEventListener('input', resetMergePreview);
  $('previewMerge').addEventListener('click', function () { submitYaml(true); });
  $('buildMerge').addEventListener('click', function () { submitYaml(false); });

  document.querySelectorAll('[data-view-button]').forEach(function (button) {
    button.addEventListener('click', function () { selectView(button.getAttribute('data-view-button')); });
  });
  $('refreshData').addEventListener('click', function () { refreshAll(); });
  $('largestFiles').addEventListener('click', function () {
    selectView('files'); browseState.sort = 'largest'; browseState.search = ''; browseState.host = ''; browseState.history = false; browseState.skipped = 0;
    $('b-sort').value = 'largest'; $('b-search').value = ''; $('b-host').value = ''; $('b-history').checked = false; loadObjects();
  });
  $('s-object').addEventListener('change', chooseShareFile);
  $('s-password').addEventListener('input', updateActions);
  var shareSearchTimer = null;
  $('s-search').addEventListener('input', function () { clearTimeout(shareSearchTimer); shareSearchTimer = setTimeout(function () { loadShareFiles(); }, 200); });
  $('f-upload').addEventListener('change', function () {
    if (uploadBusy) return;
    uploadQueue = Array.prototype.slice.call($('f-upload').files || []).map(function (file) {
      var blocked = file.size > 104857600;
      return { file: file, name: file.name, size: file.size, status: blocked ? 'blocked' : 'pending', error: blocked ? t('ui.oversize') : '' };
    });
    renderUploadQueue();
  });
  $('retryUploads').addEventListener('click', function () { uploadSelected(true); });
  selectView('files'); renderUploadQueue(); updateActions(); updateFileSelection();
`;

export const WORKFLOW_STYLES = `
[hidden] { display: none !important; }
.workspace { display: grid; grid-template-columns: 170px minmax(0, 1fr); gap: 20px; align-items: start; }
.workspace-nav { position: sticky; top: 16px; padding: 12px; display: grid; gap: 8px; }
.workspace-nav button { text-align: left; width: 100%; }
.workspace-nav .active { color: var(--blue); border-color: var(--blue); background: var(--field-bg); }
.workspace-main { min-width: 0; }
.workspace-summary { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; margin: 0 0 14px; }
.workspace-summary .hint { margin: 0; }
.glass { --r-xl: 20px; }
.rail, .form, .rules, .panel, .browse, .storage, .shares, .direct, .merges, .runs { padding: 24px; min-width: 0; }
.workspace-main .glass { box-shadow: 0 8px 24px -18px rgba(16,24,40,.35), var(--inset); }
h2 { font-size: 20px; line-height: 1.3; margin-bottom: 8px; }
h3 { font-size: 16px; line-height: 1.4; margin: 20px 0 8px; }
.fields { align-items: end; }
.f.narrow { flex: 1 1 150px; }
.f.output-name { flex: 1 1 240px; }
.f.combination { flex: 2 1 340px; }
.f.toggle { display: flex; align-items: center; flex: 0 1 180px; min-height: 40px; }
.f.toggle input { width: 16px; height: 16px; flex: 0 0 16px; margin: 0; }
.browse .fields .f:first-child { flex-basis: 280px; }
.upload-area { border-top: 1px solid var(--edge-line); padding-top: 18px; margin: 18px 0; }
.upload-list, .source-check { list-style: none; margin: 10px 0; padding: 0; }
.upload-row { display: flex; flex-wrap: wrap; gap: 8px; padding: 10px 0; border-bottom: 1px solid var(--edge-line); align-items: center; }
.upload-name { flex: 1 1 220px; overflow-wrap: anywhere; }
.upload-row .hint { flex: 1 1 100%; margin: 0; }
.load-error { padding: 12px 0; }
.load-error .hint { margin: 0 0 8px; }
.manual-copy { width: 100%; flex-basis: 100%; }
.share-selection { overflow-wrap: anywhere; margin: 8px 0 16px; }
.share-picker { flex: 2 1 340px; }
.source-check .merge-pattern { flex-wrap: wrap; }
.source-check .chip { white-space: normal; line-height: 1.4; }
.storage .lede { max-width: 72ch; }
.storage details { margin-top: 16px; color: var(--muted); font-size: 13px; }
.empty-actions { margin-top: 12px; }
@media (max-width: 1100px) { .grid { grid-template-columns: minmax(0, 1fr); } }
@media (max-width: 1000px) {
  .workspace { grid-template-columns: minmax(0, 1fr); gap: 14px; }
  .workspace-nav { position: static; display: flex; flex-wrap: wrap; gap: 6px; padding: 8px; }
  .workspace-nav button { width: auto; flex: 1 1 110px; text-align: center; padding: 8px 10px; }
}
@media (max-width: 560px) {
  .rail, .form, .rules, .panel, .browse, .storage, .shares, .direct, .merges, .runs { padding: 18px 16px; }
  .f.narrow, .f.output-name, .f.combination, .share-picker { flex: 1 1 100%; }
  .f.toggle { flex: 1 1 100%; min-height: 32px; }
  .workspace-nav button { flex-basis: 95px; font-size: 12px; }
  .workspace-summary { gap: 8px; }
  h2 { font-size: 18px; }
}
`;

const copy = {
  'ui.nav.files': ['Files','文件','檔案','ファイル'],
  'ui.nav.links': ['Download links','下载链接','下載連結','ダウンロードリンク'],
  'ui.nav.merges': ["Merge YAML","合并 YAML","合併 YAML","YAML を結合"],
  'files.combined': ["Combined files","合并结果","合併結果","結合済みファイル"],
  'files.deletedOne': ["Deleted","已删除","已刪除","削除済み"],
  'files.deleteDetails': ["File results","各文件结果","各檔案結果","ファイルごとの結果"],
  'files.deleteSelected': ["Delete selected","删除所选","刪除所選","選択したファイルを削除"],
  'files.deleteSelectedConfirm': ["Delete {n} selected files from LinkBin? Their download and share links will stop working.","从 LinkBin 删除选中的 {n} 个文件？它们的下载和分享链接将失效。","從 LinkBin 刪除選取的 {n} 個檔案？這些檔案的下載及分享連結將失效。","選択した {n} 件のファイルを LinkBin から削除しますか？ダウンロードと共有のリンクが無効になります。"],
  'files.deleting': ["Processed {n} of {total} files","已处理 {n}/{total} 个文件","已處理 {n}/{total} 個檔案","{total} 件中 {n} 件を処理しました"],
  'files.deleteSummary': ["Deleted {deleted}. Failed {failed}.","已删除 {deleted} 个，失败 {failed} 个。","已刪除 {deleted} 個，失敗 {failed} 個。","削除 {deleted} 件、失敗 {failed} 件。"],
  'files.deleteFailed': ["Could not delete the selected files.","无法删除所选文件。","無法刪除所選檔案。","選択したファイルを削除できませんでした。"],
  'yaml.replace': ["Overwrite file","覆盖文件","覆蓋檔案","ファイルを上書き"],
  'yaml.willReplace': ["This merge will replace {source}. Links to the latest file will serve the merged version.","合并结果将覆盖 {source}。指向最新版的直链会下载合并后的文件。","合併結果將覆蓋 {source}。指向最新版的直連會下載合併後的檔案。","結合結果で {source} を上書きします。最新版へのリンクから結合後のファイルをダウンロードできます。"],
  'yaml.replaced': ["Replaced {source}.","已覆盖 {source}。","已覆蓋 {source}。","{source} を上書きしました。"],
  'files.zip': ["Download ZIP","下载 ZIP","下載 ZIP","ZIP をダウンロード"],
  'files.clearSelection': ["Clear selection","清除选择","清除選取","選択を解除"],
  'files.selectedCount': ["{n} selected (up to 200)","已选 {n} 个（最多 200 个）","已選 {n} 個（最多 200 個）","{n} 件選択（最大 200 件）"],
  'files.selectOne': ["Select {source}","选择 {source}","選取 {source}","{source} を選択"],
  'yaml.selected': ["Merge selected YAML","合并所选 YAML","合併選取的 YAML","選択した YAML を結合"],
  'yaml.lede': ["Select YAML files with the same structure, then preview the result.","选择结构相同的 YAML 文件，再预览结果。","選取結構相同的 YAML 檔案，再預覽結果。","同じ構造の YAML ファイルを選び、結果をプレビューします。"],
  'yaml.template': ["Use clmi.yaml template","使用 clmi.yaml 模板","使用 clmi.yaml 範本","clmi.yaml テンプレートを使う"],
  'yaml.templateResult': ["Selected {n} clmi.yaml files. Preview to check for conflicts.","已选 {n} 份 clmi.yaml。点击预览检查冲突。","已選 {n} 份 clmi.yaml。點選預覽檢查衝突。","clmi.yaml を {n} 件選択しました。プレビューで競合を確認してください。"],
  'yaml.selectedCount': ["{n} selected","已选 {n} 份","已選 {n} 份","{n} 件選択"],
  'yaml.empty': ["No matching YAML files.","没有匹配的 YAML 文件。","沒有符合的 YAML 檔案。","一致する YAML ファイルはありません。"],
  'yaml.build': ["Merge","合并","合併","結合"],
  'yaml.conflicts': ["Resolve these conflicts before merging.","解决以下冲突后再合并。","請先解決以下衝突，再合併。","結合する前に、次の競合を解消してください。"],
  'yaml.ready': ["Ready to merge {n} files into {bytes}.","可将 {n} 份文件合并为 {bytes}。","可將 {n} 份檔案合併為 {bytes}。","{n} 件を {bytes} のファイルに結合できます。"],
  'runs.noResult': ["No collection result","暂无采集结果","暫無採集結果","収集結果なし"],
  'fresh.disabled': ["Disabled","已停用","已停用","無効"],
  'fresh.hostLate': ["No successful collection in the past {minutes} min","过去 {minutes} 分钟未成功采集","過去 {minutes} 分鐘未成功採集","過去 {minutes} 分以内に収集が成功していません"],
  'ui.nav.runs': ['Collection','采集记录','採集記錄','収集履歴'],
  'ui.nav.hosts': ['Hosts and rules','主机与规则','主機與規則','ホストとルール'],
  'ui.refresh': ['Refresh','刷新','重新整理','更新'],
  'ui.loading': ['Loading…','正在加载…','正在載入…','読み込み中…'],
  'ui.retry': ['Retry','重试','重試','再試行'],
  'ui.copyManual': ['Copy this value manually','请手动复制此内容','請手動複製此內容','この値を手動でコピーしてください'],
  'ui.selectFile': ['Choose a stored file','选择已存文件','選擇已存檔案','保存済みファイルを選択'],
  'ui.findFile': ['Find a file by path','按路径查找文件','依路徑查找檔案','パスでファイルを検索'],
  'ui.moreFiles': ['Showing up to 200 files. Refine the search to find more.','最多显示 200 个文件，请缩小搜索范围。','最多顯示 200 個檔案，請縮小搜尋範圍。','最大200件を表示します。検索条件を絞ってください。'],
  'ui.emptyUploads': ['Choose files to see the upload queue.','选择文件后显示上传队列。','選擇檔案後顯示上傳佇列。','ファイルを選ぶとアップロード一覧を表示します。'],
  'ui.upload.pending': ['Pending','待上传','待上傳','待機中'],
  'ui.upload.uploading': ['Uploading','正在上传','正在上傳','アップロード中'],
  'ui.upload.done': ['Uploaded','已上传','已上傳','完了'],
  'ui.upload.failed': ['Failed','上传失败','上傳失敗','失敗'],
  'ui.upload.blocked': ['Too large','超过大小限制','超過大小限制','サイズ超過'],
  'ui.oversize': ['The file exceeds the 100 MiB limit.','文件超过 100 MiB，无法上传。','檔案超過 100 MiB，無法上傳。','100 MiBを超えるファイルはアップロードできません。'],
  'ui.retryUploads': ['Retry failed files','重试失败文件','重試失敗檔案','失敗したファイルを再試行'],
  'ui.processed': ['Processed {done} of {total} files','已处理 {done} / {total} 个文件','已處理 {done} / {total} 個檔案','{total}件中{done}件を処理'],
  'ui.capacityWarning': ['The selected files exceed the remaining capacity. Uploads may be refused.','所选文件超过剩余容量，部分上传可能被拒绝。','所選檔案超過剩餘容量，部分上傳可能遭拒。','選択したファイルが空き容量を超えています。一部は拒否される可能性があります。'],
  'ui.largestFiles': ['View largest files','查看大文件','查看大型檔案','大きいファイルを表示'],
  'ui.storagePolicy': ['Storage protection and capacity policy','文件保护与容量策略','檔案保護與容量策略','保護と容量の方針'],
  'ui.needHost': ['Add or enable a host before collecting.','请先添加或启用主机。','請先新增或啟用主機。','先にホストを追加または有効にしてください。'],
  'ui.collectWorking': ['Collecting…','正在采集…','正在採集…','収集中…'],
  'ui.collectDone': ['Collection completed on {host}.','主机 {host} 采集完成。','主機 {host} 採集完成。','{host}の収集が完了しました。'],
  'ui.collectStopped': ['Collection on {host} stopped at its time budget; the next run will resume.','主机 {host} 已到本轮时间预算，下次将续跑。','主機 {host} 已達本輪時間預算，下次將續跑。','{host}の収集は時間枠で停止しました。次回再開します。'],
  'ui.collectUnreachable': ['Could not connect to {host}.','无法连接主机 {host}。','無法連線主機 {host}。','{host}に接続できませんでした。'],
  'ui.collectUnknown': ['The request ended without a receipt. Refresh collection history before trying again.','请求结束但未收到回执，请先刷新采集记录再决定是否重试。','請求結束但未收到回執，請先重新整理採集記錄再決定是否重試。','結果を受信できませんでした。再試行の前に収集履歴を更新してください。'],
  'ui.cleanupFailed': ['{n} abandoned uploads could not be released. Check collection details.','有 {n} 个遗留上传未能释放，请查看采集详情。','有 {n} 個遺留上傳未能釋放，請查看採集詳情。','未完了アップロード{n}件を解放できませんでした。収集の詳細を確認してください。'],
  'ui.mergeSaved': ['Rule saved. Run it to build the file.','规则已保存，点击运行后生成文件。','規則已儲存，點選執行後產生檔案。','ルールを保存しました。実行してファイルを作成してください。'],
  'ui.sourcePresent': ['Source available','来源可用','來源可用','ソース利用可能'],
  'ui.ambiguous': ['Multiple sources; specify a host','多个来源，请指定主机','多個來源，請指定主機','複数のソースがあります。ホストを指定してください。'],
  'ui.previewRequired': ['Preview to validate the complete configuration before saving.','请预览完整配置，验证通过后再保存。','請預覽完整設定，驗證通過後再儲存。','保存する前にプレビューで設定全体を検証してください。'],
  'ui.linksEmpty': ['No direct links yet. Create one from a stored file.','暂无直链，请从已存文件创建。','尚無直連，請從已存檔案建立。','直接リンクはありません。保存済みファイルから作成してください。'],
} as const;

export const WORKFLOW_COPY: Record<string, Record<string, string>> = {};
for (const [index, locale] of ['en', 'zh-CN', 'zh-TW', 'ja'].entries()) {
  WORKFLOW_COPY[locale] = Object.fromEntries(Object.entries(copy).map(([key, values]) => [key, values[index]]));
}
