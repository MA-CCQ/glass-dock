'use strict';

const byId = (id) => document.getElementById(id);

const CAT_META = [
  { key: 'feat', label: '新功能' },
  { key: 'fix', label: '修复' },
  { key: 'perf', label: '性能' },
  { key: 'breaking', label: '破坏性变更' },
  { key: 'notice', label: '升级提示' },
];

const CAT_COLOR_VAR = {
  feat: 'var(--cat-feat)',
  fix: 'var(--cat-fix)',
  perf: 'var(--cat-perf)',
  breaking: 'var(--cat-breaking)',
  notice: 'var(--cat-notice)',
};

let state = null;
let activeFilter = '';
let openTags = new Set();
let initializedOpen = false;

function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n <= 0) return '';
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

function el(tag, text, cls) {
  const node = document.createElement(tag);
  if (text !== undefined && text !== null) node.textContent = text;
  if (cls) node.className = cls;
  return node;
}

function aggregateCounts(releases) {
  const counts = { feat: 0, fix: 0, perf: 0, breaking: 0, notice: 0 };
  for (const rel of releases) {
    const c = rel && rel.counts ? rel.counts : {};
    for (const { key } of CAT_META) {
      counts[key] += Number(c[key]) || 0;
    }
  }
  return counts;
}

function renderNotes(releases) {
  const filterBar = byId('filterBar');
  const chipsEl = byId('filterChips');
  const toggleBtn = byId('btnToggleAll');
  const loadingEl = byId('notesLoading');
  const listEl = byId('notesList');

  if (!Array.isArray(releases) || releases.length === 0) {
    filterBar.hidden = true;
    loadingEl.hidden = false;
    loadingEl.textContent = state && state.loadingNotes ? '正在读取版本更新日志…' : '暂无可展示的更新日志，点击左下角前往 GitHub 查看详情。';
    listEl.replaceChildren();
    return;
  }

  if (!initializedOpen) {
    initializedOpen = true;
    openTags.add(releases[0].tag);
  }

  const counts = aggregateCounts(releases);
  const totalAll = Object.values(counts).reduce((a, b) => a + b, 0);
  if (totalAll === 0) {
    filterBar.hidden = true;
    loadingEl.hidden = false;
    loadingEl.textContent = '此版本未附带结构化更新说明，可点击左下角在 GitHub 上查看。';
    listEl.replaceChildren();
    return;
  }

  loadingEl.hidden = true;
  filterBar.hidden = false;
  chipsEl.replaceChildren(
    ...CAT_META.filter(({ key }) => counts[key] > 0).map(({ key, label }) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `chip${activeFilter === key ? ' active' : (activeFilter ? ' dim' : '')}`;
      btn.dataset.cat = key;
      btn.append(el('span', '', 'dot'), document.createTextNode(label), el('span', String(counts[key]), 'num'));
      btn.onclick = () => {
        activeFilter = activeFilter === key ? '' : key;
        if (activeFilter) {
          for (const r of releases) openTags.add(r.tag);
        }
        renderNotes(releases);
      };
      return btn;
    })
  );

  const allOpen = releases.every((r) => openTags.has(r.tag));
  toggleBtn.textContent = allOpen ? '收起所有' : '展开所有';
  toggleBtn.onclick = () => {
    if (allOpen) openTags.clear();
    else releases.forEach((r) => openTags.add(r.tag));
    renderNotes(releases);
  };

  const latestTag = releases[0].tag;
  listEl.replaceChildren(
    ...releases.map((rel) => {
      const groups = (Array.isArray(rel.groups) ? rel.groups : []).filter(
        (g) => !activeFilter || g.key === activeFilter
      );
      if (activeFilter && groups.length === 0) return null;

      const card = el('div', '', `rel-card${openTags.has(rel.tag) ? ' open' : ''}`);
      const head = document.createElement('button');
      head.type = 'button';
      head.className = 'rel-head';
      head.append(
        el('span', '▸', 'rel-chev'),
        el('span', rel.tag, 'rel-ver')
      );
      if (rel.tag === latestTag) head.append(el('span', '新版本', 'rel-new'));
      if (rel.publishedAt) head.append(el('span', rel.publishedAt, 'rel-date'));
      const itemCount = activeFilter
        ? groups.reduce((s, g) => s + g.items.length, 0)
        : (rel.totalItems || 0);
      head.append(el('span', `${itemCount} 项更改`, 'rel-count'));
      head.onclick = () => {
        if (openTags.has(rel.tag)) openTags.delete(rel.tag);
        else openTags.add(rel.tag);
        card.classList.toggle('open', openTags.has(rel.tag));
        const nowAllOpen = releases.every((r) => openTags.has(r.tag));
        toggleBtn.textContent = nowAllOpen ? '收起所有' : '展开所有';
      };

      const body = el('div', '', 'rel-body');
      for (const grp of groups) {
        const gEl = el('div', '', 'cat-group');
        const pill = el('div', '', 'cat-pill');
        pill.dataset.cat = grp.key;
        pill.append(el('span', '', 'dot'), document.createTextNode(`${grp.label}  ${grp.items.length}`));
        gEl.append(pill);

        const ul = el('ul', '', 'entry-list');
        ul.style.setProperty('--dot-color', CAT_COLOR_VAR[grp.key] || 'var(--muted)');
        for (const item of grp.items) {
          const li = el('li', '', 'entry');
          if (item.title) li.append(el('strong', item.title));
          if (item.body) li.append(document.createTextNode(item.body));
          ul.append(li);
        }
        gEl.append(ul);
        body.append(gEl);
      }

      card.append(head, body);
      return card;
    }).filter(Boolean)
  );
}

function render(next) {
  if (!next) return;
  state = next;
  const tag = String(next.tag || '');
  const nextVersion = tag.replace(/^v/i, '') || '—';
  const curVersion = String(next.currentVersion || '—');
  const releases = Array.isArray(next.releases) ? next.releases : [];
  const latestRel = releases[0] || {};
  const phase = next.phase || 'available'; // available | downloading | ready | error | portable

  const titleEl = byId('dlgTitle');
  if (phase === 'ready') titleEl.textContent = `DewDock ${nextVersion} 已准备就绪`;
  else if (phase === 'downloading') titleEl.textContent = `正在下载 DewDock ${nextVersion}`;
  else titleEl.textContent = `发现 DewDock ${nextVersion}`;

  const pub = latestRel.publishedAt ? ` · ${latestRel.publishedAt} 发布` : '';
  byId('dlgSubtitle').textContent = `稳定版${pub}`;
  byId('curVer').textContent = curVersion;
  byId('nextVer').textContent = nextVersion;

  const sizeBytes = Number(next.assetSize || latestRel.assetSize) || 0;
  const sizeWrap = byId('metaSize');
  if (sizeBytes > 0) {
    sizeWrap.hidden = false;
    byId('metaSizeText').textContent = formatBytes(sizeBytes);
  } else {
    sizeWrap.hidden = true;
  }

  const verifyWrap = byId('metaVerify');
  const verifyText = byId('metaVerifyText');
  if (phase === 'ready') {
    verifyWrap.className = 'meta-item verify-ok';
    verifyText.textContent = 'SHA256 校验通过';
  } else if (phase === 'error' && /sha256|校验/i.test(String(next.error || ''))) {
    verifyWrap.className = 'meta-item verify-err';
    verifyText.textContent = 'SHA256 校验未通过';
  } else if (phase === 'downloading') {
    verifyWrap.className = 'meta-item verify-pending';
    verifyText.textContent = '下载后将自动校验 SHA256';
  } else if (phase === 'portable') {
    verifyWrap.className = 'meta-item verify-pending';
    verifyText.textContent = '便携版请手动替换 exe';
  } else {
    verifyWrap.className = 'meta-item verify-pending';
    verifyText.textContent = '自动 SHA256 校验';
  }

  renderNotes(releases);

  const progWrap = byId('progressWrap');
  if (phase === 'downloading' && next.progress) {
    progWrap.hidden = false;
    byId('progressText').textContent = next.progress.text || '正在下载…';
    byId('progressFill').style.width = `${Math.min(100, Math.max(0, Number(next.progress.percent) || 0))}%`;
  } else {
    progWrap.hidden = true;
  }

  const errBar = byId('errorBar');
  if (phase === 'error' && next.error) {
    errBar.hidden = false;
    errBar.textContent = next.error;
  } else {
    errBar.hidden = true;
  }

  const primaryBtn = byId('btnPrimary');
  const skipBtn = byId('btnSkip');
  if (phase === 'ready') {
    primaryBtn.textContent = '重启并更新';
    primaryBtn.disabled = false;
    skipBtn.hidden = true;
  } else if (phase === 'downloading') {
    primaryBtn.textContent = '正在下载…';
    primaryBtn.disabled = true;
    skipBtn.hidden = true;
  } else if (phase === 'portable') {
    primaryBtn.textContent = '前往下载页';
    primaryBtn.disabled = false;
    skipBtn.hidden = false;
  } else if (phase === 'error') {
    primaryBtn.textContent = '重试下载';
    primaryBtn.disabled = false;
    skipBtn.hidden = false;
  } else {
    primaryBtn.textContent = '下载并更新';
    primaryBtn.disabled = false;
    skipBtn.hidden = false;
  }
}

if (window.updateDialog) {
  byId('btnClose').onclick = () => window.updateDialog.action('later');
  byId('btnLater').onclick = () => window.updateDialog.action('later');
  byId('btnGithub').onclick = () => window.updateDialog.action('openGithub');
  byId('btnSkip').onclick = () => window.updateDialog.action('skip');
  byId('btnCancelDl').onclick = () => window.updateDialog.action('cancelDownload');
  byId('btnPrimary').onclick = () => {
    const phase = state && state.phase;
    if (phase === 'ready') window.updateDialog.action('install');
    else if (phase === 'portable') window.updateDialog.action('openGithub');
    else window.updateDialog.action('download');
  };
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') window.updateDialog.action('later');
  });
  window.updateDialog.onState(render);
  window.updateDialog.getState().then(render).catch(() => {});
}
