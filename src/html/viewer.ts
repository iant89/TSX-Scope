/** Browser-side viewer code, embedded verbatim in every self-contained report. */
export const viewerScript = String.raw`
(() => {
  'use strict';
  const data = JSON.parse(document.getElementById('tsx-scope-log-data').textContent);
  const report = document.getElementById('report');
  const search = document.getElementById('search');
  const statusFilter = document.getElementById('status-filter');
  const levelFilter = document.getElementById('level-filter');
  const categoryFilter = document.getElementById('category-filter');
  const matchCount = document.getElementById('match-count');
  const stateKey = 'tsx-scope-report-state:' + data.run.id;
  const pageSize = 50;
  const sections = new Map();
  const allRows = [];
  const pages = new Map();
  let matchIndex = -1;
  let previousExpansion = null;
  let restoring = false;
  let expandMode = false;
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem(stateKey) || '{}') || {}; } catch (_) { saved = {}; }
  const expanded = saved.expanded && typeof saved.expanded === 'object' ? saved.expanded : {};
  function save() {
    if (restoring || search.value) return;
    try { localStorage.setItem(stateKey, JSON.stringify({ expanded, status:statusFilter.value, level:levelFilter.value, category:categoryFilter.value })); } catch (_) {}
  }
  function clean(value) { return String(value == null ? '' : value).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g, '?'); }
  function text(element, value) { element.textContent = clean(value); return element; }
  function node(tag, className) { const item = document.createElement(tag); if (className) item.className = className; return item; }
  function slug(value) { return clean(value).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'item'; }
  function highlighted(element, value) {
    const content = clean(value), query = search.value.trim().toLowerCase(), index = query ? content.toLowerCase().indexOf(query) : -1;
    if (index < 0) { element.textContent = content; return; }
    element.append(document.createTextNode(content.slice(0,index)));
    element.append(text(node('mark'), content.slice(index,index+query.length)));
    element.append(document.createTextNode(content.slice(index+query.length)));
  }
  function details(key, title, initial) {
    const d = node('details'); d.dataset.key = key; d.open = Object.prototype.hasOwnProperty.call(expanded,key) ? !!expanded[key] : initial;
    const summary = text(node('summary'), title); d.append(summary);
    const sync = () => {
      summary.setAttribute('aria-expanded', String(d.open));
      const controlled = [...d.children].filter(child => child !== summary);
      for (const [index, child] of controlled.entries()) {
        if (!child.id) child.id = key.replace(/[^A-Za-z0-9_-]+/g, '-') + '-region-' + (index + 1);
      }
      if (controlled.length) summary.setAttribute('aria-controls', controlled.map(child => child.id).join(' '));
      else summary.removeAttribute('aria-controls');
    };
    sync();
    d.addEventListener('toggle', () => { sync(); if (!restoring && !search.value) { expanded[key] = d.open; save(); } });
    new MutationObserver(sync).observe(d, { childList: true });
    return d;
  }
  function safeLink(href) {
    // Links come from an on-disk index; keep them relative so a report cannot
    // hand the reader a scripted or absolute navigation target.
    if (typeof href !== 'string' || !href) return undefined;
    if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(href) || href[0] === '/' || href[0] === '\\' || href.includes('\\')) return undefined;
    const url = new URL(href, location.href);
    if (!['file:','http:','https:'].includes(url.protocol)) return undefined;
    if (url.protocol === 'file:' && !/\.html?$/i.test(url.pathname)) return undefined;
    // Keep the authored relative target so a copied report stays portable.
    return href;
  }
  function visibleRows() { return allRows.filter(row => filtered(row) && !sections.get(row.section).element.hidden && document.getElementById(row.id)); }
  function focusRow(row, delta) {
    const rows = visibleRows();
    if (!rows.length) return;
    let index = row ? rows.indexOf(row) : -1;
    index = index < 0 ? (delta > 0 ? 0 : rows.length - 1) : (index + delta + rows.length) % rows.length;
    const target = rows[index];
    show(target);
    const element = document.getElementById(target.id);
    const summary = element?.querySelector('summary');
    if (summary) { summary.focus(); summary.scrollIntoView?.({ block: 'nearest' }); }
  }
  function add(section, title, payload, status, level, category, id, suite, href) {
    const row = {section,title:clean(title),payload,status:status || 'INFO',level:level || 'INFO',category:category || 'System',id,suite,href};
    row.searchable = (row.title + ' ' + JSON.stringify(payload)).toLowerCase();
    sections.get(section).rows.push(row); allRows.push(row);
  }
  const history = (Array.isArray(data.history) ? data.history : []).filter(item => item && typeof item === 'object');
  const definitions = [
    ['summary','SUMMARY',true], ['changes','CHANGES',false], ['analysis','ANALYSIS',false], ['confidence','CONFIDENCE',true],
    ['selection','SELECTION',true], ['suites','SUITES',true], ['warnings','WARNINGS',false], ['errors','ERRORS',true], ['events','EVENT STREAM',false],
    ...(history.length ? [['history','RUN HISTORY',false]] : []), ['result','RESULT',true]
  ];
  for (const [id,title,initial] of definitions) {
    const element = details('section:' + id, title, initial); element.id = id;
    const body = node('div','section-body'); body.id = id + '-region'; body.setAttribute('role', 'region'); element.append(body); report.append(element);
    element.querySelector('summary').setAttribute('aria-controls', body.id);
    const section = {id,element,body,rows:[]}; sections.set(id,section);
    element.addEventListener('toggle', () => { if (element.open) renderSection(section); });
  }
  add('summary','Run summary',data.summary,'INFO','INFO','System','summary-record');
  if (history.length) {
    const format = ms => typeof ms === 'number' ? (ms < 1000 ? ms + ' ms' : (ms / 1000).toFixed(2) + ' s') : '?';
    for (const [i,h] of history.entries()) {
      const status = h.result === 'PASS' ? 'PASS' : h.result === 'FAIL' ? 'FAIL' : 'WARN';
      add('history','[' + status + '] ' + h.command + ' · ' + h.timestamp + ' · ' + h.suites + ' suites · ' + h.tests + ' tests (' + h.passed + ' passed, ' + h.failed + ' failed, ' + h.skipped + ' skipped) · ' + format(h.durationMs) + (h.runId === data.run.id ? ' · this run' : ''),h,status,h.result === 'PASS' ? 'SUCCESS' : h.result === 'FAIL' ? 'ERROR' : 'WARNING','System','history-' + i,undefined,h.href);
    }
    if (data.historyTruncated) add('history','[INFO] ' + data.historyTruncated + ' older saved run' + (data.historyTruncated === 1 ? '' : 's') + ' not listed (the ' + history.length + ' most recent are shown)',{ truncated:data.historyTruncated, listed:history.length },'INFO','INFO','System','history-truncated');
  }
  for (const [i,c] of (data.changes || []).entries()) add('changes',c.status + ' ' + (c.oldPath ? c.oldPath + ' → ' : '') + c.path,c,'INFO','INFO','Git','change-' + i);
  if (data.analysis) {
    add('analysis','Analysis summary', {filesAnalyzed:data.analysis.filesAnalyzed,completeness:data.analysis.completeness,fallback:data.analysis.fallback,cache:data.analysis.cache},'INFO','INFO','Analysis','analysis-summary');
    if (data.analysis.narrowingAudit) {
      add('analysis','Narrowing gate: audit only — disabled',data.analysis.narrowingAudit,'WARN','WARNING','Analysis','narrowing-gate');
      if (data.analysis.narrowingAudit.runtimeObservations) add('analysis','Runtime catalog observations: ' + data.analysis.narrowingAudit.runtimeObservations.status,data.analysis.narrowingAudit.runtimeObservations,'INFO','INFO','Analysis','runtime-catalog-observations');
      if (data.analysis.narrowingAudit.comparison) add('analysis','Shadow comparison: ' + data.analysis.narrowingAudit.comparison.observation,data.analysis.narrowingAudit.comparison,'INFO','INFO','Analysis','shadow-comparison');
      for (const [i,c] of data.analysis.narrowingAudit.criteria.entries()) add('analysis',c.status.toUpperCase() + ' ' + c.id + ': ' + c.description,c,'INFO','INFO','Analysis','criterion-' + i);
    }
    for (const [i,e] of (data.analysis.edges || []).entries()) add('analysis',e.from + ' → ' + e.specifier + ': ' + e.decision,e,'INFO','INFO','Analysis','edge-' + i);
    for (const [i,u] of (data.analysis.uncertainties || []).entries()) add('analysis',u.code + ' ' + (u.path || '') + ' ' + u.message,u,'WARN','WARNING','Analysis','uncertainty-' + i);
  }
  add('confidence','Analysis completeness: ' + (data.confidence.analysisCompleteness || 0) + '%',data.confidence,'INFO','INFO','Analysis','confidence-record');
  for (const [i,s] of (data.selection || []).entries()) add('selection',(s.selected ? '[SELECT] ' : '[SKIP] ') + s.suite + ' ' + s.confidenceLevel + ' ' + s.impactConfidence + '%',s,s.selected ? 'SELECT' : 'SKIP','INFO','Selection','selection-' + i);
  const failureTypes = new Set(['test-fail','hook-fail','timeout','process-crash','error','analysis-error']);
  for (const e of (data.events || [])) {
    const isFailure = failureTypes.has(e.type), isSkip = e.type === 'test-skip' || e.type === 'suite-skipped', isPass = e.type === 'test-pass';
    const status = isFailure ? 'FAIL' : isSkip ? 'SKIP' : isPass ? 'PASS' : e.level === 'WARNING' ? 'WARN' : 'INFO';
    const category = e.type.startsWith('test-') ? 'Tests' : e.type.startsWith('analysis-') ? 'Analysis' : e.type.startsWith('suite-') ? 'Selection' : e.type.startsWith('change-') ? 'Git' : e.type === 'hook-fail' ? 'Lifecycle' : isFailure ? 'Errors' : 'System';
    const title = '[' + status + '] ' + (e.test || e.message || e.type) + (e.suite ? ' · ' + e.suite : '');
    add('events',title,e,status,e.level || 'INFO',category,'event-' + e.id);
    if (isPass || isSkip || isFailure && e.suite) add('suites',title,e,status,e.level || 'INFO',category,'test-' + slug(e.suite || 'suite') + '-' + e.id,e.suite || 'Unassigned');
    if (isFailure) add('errors',title,e,'FAIL','ERROR','Errors','failure-' + e.id);
  }
  for (const [i,w] of (data.warnings || []).entries()) add('warnings','[WARN] ' + w,w,'WARN','WARNING','System','warning-' + i);
  for (const [i,d] of (data.catalog?.diagnostics || []).entries()) if (d.code !== 'MISSING_FULL_SUITE') add('errors','[FAIL] ' + d.code + ' ' + (d.path || '') + ' ' + d.message,d,'FAIL','ERROR','Errors','catalog-error-' + i);
  add('result',data.result.success ? '[PASS] Result' : data.result.incomplete && !(data.summary.failed || data.summary.executionErrors || data.summary.catalogErrors) ? '[WARN] Incomplete' : '[FAIL] Result',data.result,data.result.success ? 'PASS' : 'FAIL',data.result.success ? 'SUCCESS' : 'ERROR','System','result-record');

  function filtered(row) {
    const query = search.value.trim().toLowerCase();
    return (!query || row.searchable.includes(query)) && (!statusFilter.value || row.status === statusFilter.value) && (!levelFilter.value || row.level === levelFilter.value) && (!categoryFilter.value || row.category === categoryFilter.value);
  }
  function renderRow(row) {
    const d = details('row:' + row.id, '', row.status === 'FAIL'); if (expandMode || search.value.trim()) d.open = true; d.id = row.id; d.className = 'record';
    const summary = d.querySelector('summary'); highlighted(summary, row.title);
    const href = safeLink(row.href);
    if (href) { const line = node('p','record-link'); const link = node('a'); link.textContent = 'Open this saved report'; link.setAttribute('href', href); link.setAttribute('rel','noopener'); line.append(link); d.append(line); }
    let loaded = false;
    function load() { if (loaded) return; loaded = true; const pre = node('pre'); highlighted(pre, JSON.stringify(row.payload, null, 2)); d.append(pre); }
    if (d.open) load(); d.addEventListener('toggle', () => { if (d.open) load(); });
    return d;
  }
  function paginate(container, key, rows, renderer) {
    const last = Math.max(0,Math.ceil(rows.length / pageSize) - 1), page = Math.min(pages.get(key) || 0,last); pages.set(key,page);
    for (const row of rows.slice(page * pageSize,(page + 1) * pageSize)) container.append(renderer(row));
    if (rows.length > pageSize) {
      const bar = node('div','pagination'); const prev = text(node('button'),'Previous page'), next = text(node('button'),'Next page'); prev.type = next.type = 'button';
      prev.disabled = page === 0; next.disabled = page === last;
      prev.addEventListener('click', () => { pages.set(key,page - 1); refreshOpen(); }); next.addEventListener('click', () => { pages.set(key,page + 1); refreshOpen(); });
      bar.append(prev,text(node('span'), 'Page ' + (page + 1) + ' of ' + (last + 1)),next); container.append(bar);
    }
  }
  const suiteIds = new Map();
  function suiteId(name) { if (!suiteIds.has(name)) suiteIds.set(name,'suite-' + slug(name) + '-' + (suiteIds.size + 1)); return suiteIds.get(name); }
  for (const row of sections.get('suites').rows) suiteId(row.suite);
  function renderSection(section) {
    section.body.replaceChildren(); if (!section.element.open) return;
    const rows = section.rows.filter(filtered);
    if (!rows.length) { section.body.append(text(node('p','muted'),'No matching records.')); return; }
    if (section.id !== 'suites') { paginate(section.body,section.id,rows,renderRow); return; }
    const groups = new Map(); for (const row of rows) { const list = groups.get(row.suite) || []; list.push(row); groups.set(row.suite,list); }
    const names = [...groups.keys()];
    paginate(section.body,'suite-groups',names,name => {
      const key = suiteId(name), records = groups.get(name);
      const group = details(key, name + ' (' + records.length + ')', records.some(r => r.status === 'FAIL')); if (expandMode || search.value.trim()) group.open = true; group.id = key;
      const body = node('div','group-body'); group.append(body);
      const render = () => { body.replaceChildren(); if (group.open) paginate(body,key,records,renderRow); };
      group.addEventListener('toggle',render); if (group.open) render(); return group;
    });
  }
  function refreshOpen() { for (const section of sections.values()) if (section.element.open) renderSection(section); }
  function snapshot() { const result = {}; for (const d of report.querySelectorAll('details[data-key]')) result[d.dataset.key] = d.open; return result; }
  function applyFilters() {
    const query = search.value.trim();
    if (query && previousExpansion === null) previousExpansion = snapshot();
    restoring = true; const matching = allRows.filter(filtered);
    matchCount.textContent = matching.length + (matching.length === 1 ? ' matching record' : ' matching records');
    for (const section of sections.values()) {
      const hasMatch = section.rows.some(filtered);
      section.element.hidden = !!(query || statusFilter.value || levelFilter.value || categoryFilter.value) && !hasMatch;
      if (query && hasMatch) section.element.open = true;
      if (!query && previousExpansion && Object.prototype.hasOwnProperty.call(previousExpansion,'section:' + section.id)) section.element.open = previousExpansion['section:' + section.id];
    }
    refreshOpen();
    if (!query && previousExpansion) {
      for (const d of report.querySelectorAll('details[data-key]')) if (Object.prototype.hasOwnProperty.call(previousExpansion,d.dataset.key)) d.open = previousExpansion[d.dataset.key];
      previousExpansion = null;
    }
    restoring = false; save(); return matching;
  }
  function show(row) {
    if (!row) return;
    const section = sections.get(row.section); section.element.hidden = false; section.element.open = true;
    const rows = section.rows.filter(filtered);
    if (row.section === 'suites') {
      const groups = [...new Set(rows.map(r => r.suite))], groupIndex = groups.indexOf(row.suite), groupRows = rows.filter(r => r.suite === row.suite);
      pages.set('suite-groups',Math.floor(Math.max(0,groupIndex) / pageSize)); pages.set(suiteId(row.suite),Math.floor(Math.max(0,groupRows.indexOf(row)) / pageSize));
      renderSection(section); const group = document.getElementById(suiteId(row.suite)); if (group) { group.open = true; group.dispatchEvent(new Event('toggle')); }
    } else { pages.set(row.section,Math.floor(Math.max(0,rows.indexOf(row)) / pageSize)); renderSection(section); }
    const target = document.getElementById(row.id); if (target) { target.open = true; target.dispatchEvent(new Event('toggle')); if (target.scrollIntoView) target.scrollIntoView({block:'center'}); target.classList.add('target'); setTimeout(() => target.classList.remove('target'),2000); }
  }
  function navigate(delta) { const matches = allRows.filter(filtered); if (!matches.length) return; matchIndex = (matchIndex + delta + matches.length) % matches.length; show(matches[matchIndex]); matchCount.textContent = (matchIndex + 1) + ' of ' + matches.length + ' matching records'; }
  for (const control of [search,statusFilter,levelFilter,categoryFilter]) control.addEventListener(control === search ? 'input' : 'change', () => { pages.clear(); matchIndex = -1; applyFilters(); });
  document.getElementById('next-match').addEventListener('click', () => navigate(1));
  document.getElementById('previous-match').addEventListener('click', () => navigate(-1));
  document.getElementById('expand').addEventListener('click', () => { expandMode = true; restoring = true; for (const section of sections.values()) if (!section.element.hidden) section.element.open = true; refreshOpen(); for (const d of report.querySelectorAll('details')) d.open = true; restoring = false; });
  document.getElementById('collapse').addEventListener('click', () => { expandMode = false; for (const d of report.querySelectorAll('details')) d.open = false; });
  document.getElementById('failures').addEventListener('click', () => { search.value = ''; levelFilter.value = ''; categoryFilter.value = ''; statusFilter.value = 'FAIL'; pages.clear(); applyFilters(); for (const section of sections.values()) section.element.open = section.rows.some(row => filtered(row)); refreshOpen(); const first = allRows.find(row => row.status === 'FAIL'); if (first) show(first); });
  function fragment() {
    let id; try { id = decodeURIComponent(location.hash.slice(1)); } catch (_) { return; } if (!id) return;
    const row = allRows.find(item => item.id === id);
    if (row) { search.value = ''; statusFilter.value = levelFilter.value = categoryFilter.value = ''; applyFilters(); show(row); return; }
    const suiteName = [...suiteIds].find(entry => entry[1] === id)?.[0];
    if (suiteName) { search.value = ''; statusFilter.value = levelFilter.value = categoryFilter.value = ''; applyFilters(); show(sections.get('suites').rows.find(item => item.suite === suiteName)); return; }
    const section = sections.get(id); if (section) { section.element.hidden = false; section.element.open = true; if (section.element.scrollIntoView) section.element.scrollIntoView({block:'start'}); }
    else { const group = document.getElementById(id); if (group) { for (let parent = group.parentElement; parent; parent = parent.parentElement) if (parent.tagName === 'DETAILS') parent.open = true; group.open = true; if (group.scrollIntoView) group.scrollIntoView({block:'start'}); } }
  }
  function toggleShortcuts() {
    let panel = document.getElementById('keyboard-shortcuts');
    if (panel) { panel.hidden = !panel.hidden; return; }
    panel = node('section'); panel.id = 'keyboard-shortcuts'; panel.setAttribute('aria-label', 'Keyboard shortcuts');
    const entries = [['/', 'Focus search'], ['Escape', 'Clear search'], ['E', 'Expand all'], ['C', 'Collapse all'], ['F', 'Failures only'], ['?', 'Show keyboard shortcuts'], ['Arrow Up', 'Previous record'], ['Arrow Down', 'Next record'], ['Arrow Right', 'Expand record'], ['Arrow Left', 'Collapse record'], ['Enter', 'Expand/collapse record']];
    const heading = text(node('h2'), 'Keyboard shortcuts'); panel.append(heading);
    const list = node('dl'); for (const [key, action] of entries) { const term = text(node('dt'), key), description = text(node('dd'), action); list.append(term, description); }
    panel.append(list);
    const close = text(node('button'), 'Close shortcuts'); close.type = 'button'; close.addEventListener('click', () => { panel.hidden = true; }); panel.append(close);
    report.before(panel);
  }
  window.addEventListener('hashchange',fragment);
  document.addEventListener('keydown', event => {
    const active = document.activeElement;
    const typing = /^(INPUT|SELECT|TEXTAREA)$/.test(active?.tagName || '');
    const rowDetails = active?.closest?.('details.record');
    const selectedRow = rowDetails ? allRows.find(row => row.id === rowDetails.id) : undefined;
    if (event.key === '/' && !typing) { event.preventDefault(); search.focus(); }
    else if (event.key === 'Escape' && search.value) { search.value = ''; applyFilters(); }
    else if (!typing && event.key.toLowerCase() === 'e') document.getElementById('expand').click();
    else if (!typing && event.key.toLowerCase() === 'c') document.getElementById('collapse').click();
    else if (!typing && event.key.toLowerCase() === 'f') document.getElementById('failures').click();
    else if (!typing && event.key === '?') { event.preventDefault(); toggleShortcuts(); }
    else if (!typing && event.key === 'ArrowDown') { event.preventDefault(); focusRow(selectedRow, 1); }
    else if (!typing && event.key === 'ArrowUp') { event.preventDefault(); focusRow(selectedRow, -1); }
    else if (!typing && event.key === 'ArrowRight' && rowDetails) { event.preventDefault(); rowDetails.open = true; rowDetails.dispatchEvent(new Event('toggle')); }
    else if (!typing && event.key === 'ArrowLeft' && rowDetails) { event.preventDefault(); rowDetails.open = false; rowDetails.dispatchEvent(new Event('toggle')); }
    else if (!typing && event.key === 'Enter' && rowDetails) { event.preventDefault(); rowDetails.open = !rowDetails.open; rowDetails.dispatchEvent(new Event('toggle')); }
  });
  if (saved.status && [...statusFilter.options].some(o => o.value === saved.status)) statusFilter.value = saved.status;
  if (saved.level && [...levelFilter.options].some(o => o.value === saved.level)) levelFilter.value = saved.level;
  if (saved.category && [...categoryFilter.options].some(o => o.value === saved.category)) categoryFilter.value = saved.category;
  applyFilters(); fragment();
})();
`;
