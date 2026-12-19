'use strict';
const cardEl = document.getElementById('card');
const backdropImgEl = document.getElementById('backdropImg');
const tabPerf = document.getElementById('tabPerf');
const tabMedia = document.getElementById('tabMedia');
const panePerf = document.getElementById('panePerf');
const paneMedia = document.getElementById('paneMedia');
const btnTaskMgr = document.getElementById('btnTaskMgr');

const mCpu = document.getElementById('mCpu');
const bCpu = document.getElementById('bCpu');
const mMem = document.getElementById('mMem');
const mMemSub = document.getElementById('mMemSub');
const bMem = document.getElementById('bMem');
const mRx = document.getElementById('mRx');
const mTx = document.getElementById('mTx');
const sortMemBtn = document.getElementById('sortMem');
const sortCpuBtn = document.getElementById('sortCpu');
const procListEl = document.getElementById('procList');

const mediaCoverEl = document.getElementById('mediaCover');
const mediaAmbientEl = document.getElementById('mediaAmbient');
const coverFallbackEl = document.getElementById('coverFallback');
const mediaSourceEl = document.getElementById('mediaSource');
const mediaStatePillEl = document.getElementById('mediaStatePill');
const mediaStateTextEl = document.getElementById('mediaStateText');
const mediaSongEl = document.getElementById('mediaSong');
const mediaArtistEl = document.getElementById('mediaArtist');
const mediaAlbumEl = document.getElementById('mediaAlbum');
const tlFillEl = document.getElementById('tlFill');
const tlSeekEl = document.getElementById('tlSeek');
const tlPosEl = document.getElementById('tlPos');
const tlDurEl = document.getElementById('tlDur');
const mPlaySvg = document.getElementById('mPlaySvg');
const mFocusApp = document.getElementById('mFocusApp');
const sparkCpuLine = document.getElementById('sparkCpuLine');
const sparkMemLine = document.getElementById('sparkMemLine');
const lyricBoxEl = document.getElementById('lyricBox');
const lyricCurEl = document.getElementById('lyricCur');
const lyricNextEl = document.getElementById('lyricNext');

const cpuHistory = [];
const memHistory = [];
const MAX_HISTORY = 30;
let seekingMedia = false;

function pushHistory(arr, val) {
  if (typeof val !== 'number' || !Number.isFinite(val)) return;
  arr.push(Math.max(0, Math.min(100, val)));
  if (arr.length > MAX_HISTORY) arr.shift();
}

function renderSparkline(polyEl, arr) {
  if (!polyEl || !arr.length) return;
  const pts = arr.length === 1 ? [arr[0], arr[0]] : arr;
  const step = 100 / Math.max(1, pts.length - 1);
  const str = pts.map((v, i) => `${(i * step).toFixed(1)},${(22 - (v / 100) * 20).toFixed(1)}`).join(' ');
  polyEl.setAttribute('points', str);
}

const PLAY_PATH = '<path d="M7 5.2l11.5 6.8L7 18.8V5.2z"/>';
const PAUSE_PATH = '<rect x="6.5" y="5" width="4" height="14" rx="1.4"/><rect x="13.5" y="5" width="4" height="14" rx="1.4"/>';

let sortBy = 'mem';
let currentTab = 'perf';
let lastData = null;

function syncHeaderAction() {
  const hasSource = Boolean(lastData && lastData.media && lastData.media.sourceLabel);
  if (currentTab === 'media') {
    btnTaskMgr.classList.add('hidden');
    mFocusApp.classList.toggle('hidden', !hasSource);
  } else {
    btnTaskMgr.classList.remove('hidden');
    mFocusApp.classList.add('hidden');
  }
}

function fmtTime(sec) {
  const n = Math.max(0, Math.floor(Number(sec) || 0));
  return `${Math.floor(n / 60)}:${String(n % 60).padStart(2, '0')}`;
}

function setTab(tab) {
  const isMedia = tab === 'media';
  currentTab = isMedia ? 'media' : 'perf';
  tabPerf.classList.toggle('active', !isMedia);
  tabPerf.setAttribute('aria-selected', String(!isMedia));
  tabMedia.classList.toggle('active', isMedia);
  tabMedia.setAttribute('aria-selected', String(isMedia));
  panePerf.classList.toggle('hidden', isMedia);
  paneMedia.classList.toggle('hidden', !isMedia);
  syncHeaderAction();
}

tabPerf.addEventListener('click', () => {
  setTab('perf');
  if (window.sysinfo) window.sysinfo.action('tab:perf');
});
tabMedia.addEventListener('click', () => {
  setTab('media');
  if (window.sysinfo) window.sysinfo.action('tab:media');
});
btnTaskMgr.addEventListener('click', () => window.sysinfo && window.sysinfo.action('openTaskManager'));

sortMemBtn.addEventListener('click', () => {
  sortBy = 'mem';
  sortMemBtn.classList.add('active');
  sortCpuBtn.classList.remove('active');
  renderProcs(lastData && lastData.details);
});
sortCpuBtn.addEventListener('click', () => {
  sortBy = 'cpu';
  sortCpuBtn.classList.add('active');
  sortMemBtn.classList.remove('active');
  renderProcs(lastData && lastData.details);
});

document.getElementById('mPrev').addEventListener('click', () => window.sysinfo && window.sysinfo.action('mediaPrev'));
document.getElementById('mPlay').addEventListener('click', () => window.sysinfo && window.sysinfo.action('mediaPlayPause'));
document.getElementById('mNext').addEventListener('click', () => window.sysinfo && window.sysinfo.action('mediaNext'));
mFocusApp.addEventListener('click', () => window.sysinfo && window.sysinfo.action('focusMediaApp'));
if (tlSeekEl) {
  tlSeekEl.addEventListener('pointerdown', () => { seekingMedia = true; });
  window.addEventListener('pointerup', () => { seekingMedia = false; });
  tlSeekEl.addEventListener('input', () => {
    const pos = Number(tlSeekEl.value) || 0;
    const dur = Number(tlSeekEl.max) || 0;
    tlPosEl.textContent = fmtTime(pos);
    tlFillEl.style.width = dur > 0 ? `${Math.min(100, Math.round((pos / dur) * 100))}%` : '0%';
  });
  tlSeekEl.addEventListener('change', () => {
    if (window.sysinfo && window.sysinfo.seekMedia) {
      window.sysinfo.seekMedia(Number(tlSeekEl.value) || 0);
    }
  });
}

function renderProcs(details) {
  if (!details) {
    procListEl.innerHTML = '<div class="proc-row"><span class="proc-name">正在采样系统进程…</span></div>';
    return;
  }
  const list = sortBy === 'cpu' ? (details.topByCpu || []) : (details.topByMem || []);
  if (!list.length) {
    procListEl.innerHTML = '<div class="proc-row"><span class="proc-name">暂无进程数据</span></div>';
    return;
  }
  procListEl.replaceChildren(
    ...list.map((p) => {
      const row = document.createElement('div');
      row.className = 'proc-row';
      const name = document.createElement('span');
      name.className = 'proc-name';
      name.textContent = p.name;
      const stat = document.createElement('span');
      stat.className = 'proc-stat';
      stat.textContent = sortBy === 'cpu' ? `${p.cpuPct.toFixed(1)}% · ${p.memMB} MB` : `${p.memMB} MB · ${p.cpuPct.toFixed(1)}%`;
      row.append(name, stat);
      if (p.pid && window.sysinfo && window.sysinfo.killProcess) {
        const killBtn = document.createElement('button');
        killBtn.type = 'button';
        killBtn.className = 'proc-kill';
        killBtn.textContent = '结束';
        killBtn.title = `结束进程 ${p.name} (PID ${p.pid})`;
        killBtn.addEventListener('click', async (e) => {
          e.stopPropagation();
          killBtn.disabled = true;
          killBtn.textContent = '…';
          const res = await window.sysinfo.killProcess(p.pid, p.name);
          if (res && res.ok) row.remove();
          else { killBtn.textContent = res && res.reason === 'protected' ? '保护' : '失败'; }
        });
        row.appendChild(killBtn);
      }
      return row;
    })
  );
}

function render(data) {
  if (!data) return;
  lastData = data;
  if (data.switchTab && data.tab) setTab(data.tab);

  const cm = data.cpuMem || {};
  if (typeof cm.cpu === 'number') {
    mCpu.textContent = `${cm.cpu}%`;
    bCpu.style.width = `${Math.min(100, Math.max(0, cm.cpu))}%`;
    pushHistory(cpuHistory, cm.cpu);
    renderSparkline(sparkCpuLine, cpuHistory);
  }
  if (typeof cm.mem === 'number') {
    mMem.textContent = `${cm.mem}%`;
    bMem.style.width = `${Math.min(100, Math.max(0, cm.mem))}%`;
    pushHistory(memHistory, cm.mem);
    renderSparkline(sparkMemLine, memHistory);
  }
  if (data.details) {
    mMemSub.textContent = `${data.details.memUsedGB} / ${data.details.memTotalGB} GB`;
    mRx.textContent = data.details.netRxText || '0 B/s';
    mTx.textContent = data.details.netTxText || '0 B/s';
  }
  renderProcs(data.details);

  const media = data.media || {};
  mediaSongEl.textContent = media.title || '暂无正在播放的媒体';
  mediaArtistEl.textContent = media.artist || (media.title ? '正在同步播放信息' : '在音乐或视频软件中开始播放后将同步显示');
  if (mediaAlbumEl) {
    if (media.albumName) {
      mediaAlbumEl.textContent = `专辑 · ${media.albumName}`;
      mediaAlbumEl.classList.remove('hidden');
    } else {
      mediaAlbumEl.classList.add('hidden');
    }
  }
  if (mediaStatePillEl && mediaStateTextEl) {
    if (media.title) {
      mediaStatePillEl.classList.remove('hidden');
      mediaStatePillEl.classList.toggle('paused', !media.playing);
      mediaStateTextEl.textContent = media.playing ? '播放中' : '已暂停';
    } else {
      mediaStatePillEl.classList.add('hidden');
    }
  }
  if (media.sourceLabel) {
    mediaSourceEl.textContent = media.sourceLabel;
    mediaSourceEl.classList.remove('hidden');
  } else {
    mediaSourceEl.classList.add('hidden');
  }
  syncHeaderAction();
  const nextCover = media.cover || '';
  if (mediaCoverEl.dataset.srcKey !== nextCover) {
    mediaCoverEl.dataset.srcKey = nextCover;
    if (nextCover) {
      mediaCoverEl.src = nextCover;
      mediaCoverEl.classList.remove('hidden');
      coverFallbackEl.classList.add('hidden');
      if (mediaAmbientEl) {
        mediaAmbientEl.src = nextCover;
        mediaAmbientEl.classList.remove('hidden');
      }
    } else {
      mediaCoverEl.classList.add('hidden');
      mediaCoverEl.removeAttribute('src');
      coverFallbackEl.classList.remove('hidden');
      if (mediaAmbientEl) {
        mediaAmbientEl.classList.add('hidden');
        mediaAmbientEl.removeAttribute('src');
      }
    }
  }
  const pos = Number(media.positionSec) || 0;
  const dur = Number(media.durationSec) || 0;
  if (!seekingMedia) {
    tlPosEl.textContent = fmtTime(pos);
    tlDurEl.textContent = fmtTime(dur);
    tlFillEl.style.width = dur > 0 ? `${Math.min(100, Math.round((pos / dur) * 100))}%` : '0%';
    if (tlSeekEl) {
      tlSeekEl.max = String(Math.max(1, Math.round(dur)));
      tlSeekEl.value = String(Math.max(0, Math.min(dur || 0, Math.round(pos))));
      tlSeekEl.disabled = dur <= 0;
    }
  }
  if (lyricBoxEl && lyricCurEl && lyricNextEl) {
    const curLyr = media.lyricCurrent || '';
    const nextLyr = media.lyricNext || '';
    if (curLyr || nextLyr) {
      lyricBoxEl.classList.remove('hidden');
      lyricCurEl.textContent = curLyr || '…';
      lyricNextEl.textContent = nextLyr;
    } else {
      lyricBoxEl.classList.add('hidden');
    }
  }
  mPlaySvg.innerHTML = media.playing ? PAUSE_PATH : PLAY_PATH;
}

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && window.sysinfo) window.sysinfo.hide();
});

if (window.sysinfo) {
  window.sysinfo.onData(render);
  if (window.sysinfo.onAppearance) {
    window.sysinfo.onAppearance((a) => {
      if (window.applyGlassTokens) window.applyGlassTokens(a);
    });
  }
  window.sysinfo.onVisible((v) => cardEl.classList.toggle('in', Boolean(v)));
  window.sysinfo.onBackdrop((light) => document.body.classList.toggle('on-light', Boolean(light)));
  window.sysinfo.onBackdropImage((url) => {
    if (url && backdropImgEl) {
      backdropImgEl.src = url;
      cardEl.classList.add('has-backdrop');
    } else {
      cardEl.classList.remove('has-backdrop');
      if (backdropImgEl) backdropImgEl.removeAttribute('src');
    }
  });
  window.sysinfo.getData().then((d) => d && render(d));
}
