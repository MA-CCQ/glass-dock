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
const lyricLinesEl = document.getElementById('lyricLines');
const mediaSessionsEl = document.getElementById('mediaSessions');
const mediaFeedbackEl = document.getElementById('mediaFeedback');
const seekTooltipEl = document.getElementById('seekTooltip');
let mediaBusy = false;
let sessionSignature = '';
let displayedCover = '';
let lyricSignature = '';
let lyricActiveIndex = -2;
let lyricManualUntil = 0;
let lyricAutoTimer = null;
let cachedLyricTrack = '';
let cachedLyricLines = [];
let pendingSession = null;
function mediaFeedback(text) {mediaFeedbackEl.textContent=text || '';}
function mediaFailure(result) {return ({'no-session':'播放已结束',unsupported:'暂不支持',timeout:'响应超时',unavailable:'未就绪',busy:'请稍候'})[result && result.reason] || '操作失败';}
async function runMediaAction(op) {
  if(mediaBusy || pendingSession!==null || !window.sysinfo) return;
  const id=lastData && lastData.media && lastData.media.sessionId;
  if(!id) return;mediaBusy=true;
  try {const r=await window.sysinfo.mediaCommand(op,id);mediaFeedback(r && r.ok ? '' : mediaFailure(r));} catch {mediaFeedback('操作失败');}
  finally {mediaBusy=false;}
}
mediaSessionsEl.addEventListener('change',async()=>{
  if(mediaBusy)return;mediaBusy=true;pendingSession=mediaSessionsEl.value;mediaFeedback('切换中…');
  for(const id of ['mPrev','mPlay','mNext','loadLyrics'])document.getElementById(id).disabled=true;tlSeekEl.disabled=true;
  try {const r=await window.sysinfo.mediaCommand('select',pendingSession);if(!r || !r.ok){pendingSession=null;mediaFeedback(mediaFailure(r));if(lastData) render(lastData);}}
  catch {pendingSession=null;mediaFeedback('切换失败');}
  finally {mediaBusy=false;}
});
document.getElementById('loadLyrics').addEventListener('click',async()=>{
  if(mediaBusy)return;mediaBusy=true;
  try {const r=await window.sysinfo.loadLyrics(lastData && lastData.media && lastData.media.sessionId);if(r && r.ok)mediaFeedback('歌词已载入');else if(r && r.reason!=='canceled')mediaFeedback(({changed:'歌曲已切换，请重载',size:'文件过大（≤1 MB）',empty:'无有效时间轴'})[r.reason] || '读取失败');}
  catch {mediaFeedback('读取失败');}finally{mediaBusy=false;}
});
function pauseLyricAutoScroll() {
  lyricManualUntil = Date.now() + 5000;
  clearTimeout(lyricAutoTimer);
  lyricAutoTimer = setTimeout(() => {
    if (lastData && currentTab === 'media') renderSynchronizedLyrics(lastData.media || {}, true);
  }, 5100);
}
lyricLinesEl.addEventListener('wheel',pauseLyricAutoScroll,{passive:true});
lyricLinesEl.addEventListener('pointerdown',pauseLyricAutoScroll);
mediaCoverEl.addEventListener('load',()=>{
  try {
    const canvas=document.createElement('canvas');canvas.width=12;canvas.height=12;const ctx=canvas.getContext('2d',{willReadFrequently:true});ctx.drawImage(mediaCoverEl,0,0,12,12);const pixels=ctx.getImageData(0,0,12,12).data;let r=0,g=0,b=0,n=0;
    for(let i=0;i<pixels.length;i+=4){const max=Math.max(pixels[i],pixels[i+1],pixels[i+2]),min=Math.min(pixels[i],pixels[i+1],pixels[i+2]);if(max>45 && min<230 && pixels[i+3]>128){r+=pixels[i];g+=pixels[i+1];b+=pixels[i+2];n++;}}
    if(n){const rgb=[r/n,g/n,b/n].map((v)=>Math.round(v*.7+70));paneMedia.style.setProperty('--media-accent',`rgb(${rgb.join(',')})`);paneMedia.style.setProperty('--media-glow',`rgba(${rgb.join(',')},.4)`);}
  }catch{}
});
function renderSynchronizedLyrics(media, recenter = false) {
  const lines = Array.isArray(media.lyricLines) ? media.lyricLines : [];
  if (lyricSignature !== lines) {
    lyricSignature = lines;
    lyricActiveIndex = -2;
    lyricManualUntil = 0;
    lyricLinesEl.replaceChildren(...lines.map(line => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'lyric-line';
      button.textContent = line.text;
      button.onclick = async () => {
        const current = lastData?.media;
        if (!current?.canSeek) return;
        try {
          const result = await window.sysinfo.seekMedia(line.timeSec, current.sessionId);
          if (!result?.ok) mediaFeedback(mediaFailure(result));
        } catch { mediaFeedback('跳转失败'); }
      };
      return button;
    }));
  }
  if (!lines.length) return false;
  const pos = Number(media.positionSec) || 0;
  let lo = 0, hi = lines.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (lines[mid].timeSec <= pos) lo = mid + 1; else hi = mid;
  }
  const active = lo - 1;
  if (active !== lyricActiveIndex || recenter) {
    const prev = lyricLinesEl.children[lyricActiveIndex];
    prev?.classList.remove('current');
    prev?.removeAttribute('aria-current');
    const row = lyricLinesEl.children[active];
    const first = lyricActiveIndex === -2;
    lyricActiveIndex = active;
    if (row) {
      row.classList.add('current');
      row.setAttribute('aria-current','true');
      if (Date.now() > lyricManualUntil) {
        const top = row.offsetTop - lyricLinesEl.offsetTop - (lyricLinesEl.clientHeight - row.clientHeight) / 2;
        lyricLinesEl.scrollTo({ top, behavior: first || matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
      }
    } else lyricLinesEl.scrollTop = 0;
  }
  return true;
}

const samples = [];
let historyMs = 60000;
let seekingMedia = false;
const perfEl = id => document.getElementById(id);
function drawHistory() {
  const end = samples.at(-1)?.at;
  const visible = samples.filter(p => end - p.at <= historyMs);
  for (const [line, key] of [[sparkCpuLine,'cpu'], [sparkMemLine,'mem']]) {
    const points = visible.map(p => (100 - 100 * (end - p.at) / historyMs).toFixed(1) + ',' + (22 - p[key] / 5).toFixed(1));
    if (points.length === 1) points.unshift('99,' + points[0].split(',')[1]);
    line.setAttribute('points', points.join(' '));
  }
}
for (const [id, ms] of [['minute',60000], ['fiveMinutes',300000]]) {
  perfEl(id).onclick = () => {
    historyMs = ms;
    perfEl('minute').classList.toggle('active', ms === 60000);
    perfEl('fiveMinutes').classList.toggle('active', ms === 300000);
    drawHistory();
  };
}
perfEl('sampleGpu').onchange = e => window.sysinfo.action(e.target.checked ? 'gpu:on' : 'gpu:off');
let memoryKey = 'memMB';
let groupApps = true;
const expanded = new Set();
const rows = new Map();
perfEl('memoryType').onclick = () => {
  memoryKey = memoryKey === 'memMB' ? 'privateMB' : 'memMB';
  perfEl('memoryType').textContent = memoryKey === 'memMB' ? '工作集 ⇄' : '私有字节 ⇄';
  renderProcs(lastData?.details);
};
perfEl('groupApps').onclick = () => {
  groupApps = !groupApps;
  perfEl('groupApps').classList.toggle('active', groupApps);
  perfEl('groupApps').setAttribute('aria-pressed', String(groupApps));
  renderProcs(lastData?.details);
};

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

document.getElementById('mPrev').addEventListener('click', () => runMediaAction('mediaPrev'));
document.getElementById('mPlay').addEventListener('click', () => runMediaAction('mediaPlayPause'));
document.getElementById('mNext').addEventListener('click', () => runMediaAction('mediaNext'));
mFocusApp.addEventListener('click', () => window.sysinfo && window.sysinfo.action('focusMediaApp'));
if (tlSeekEl) {
  tlSeekEl.addEventListener('pointerdown', () => { seekingMedia = true;tlSeekEl.dataset.sessionId=lastData && lastData.media && lastData.media.sessionId || ''; });
  tlSeekEl.addEventListener('pointercancel',()=>{seekingMedia=false;});
  tlSeekEl.addEventListener('pointermove',(e)=>{if(tlSeekEl.disabled)return;const rect=tlSeekEl.getBoundingClientRect();const ratio=Math.max(0,Math.min(1,(e.clientX-rect.left)/rect.width));seekTooltipEl.textContent=fmtTime(ratio*Number(tlSeekEl.max));seekTooltipEl.style.left=`${Math.max(5,Math.min(95,ratio*100))}%`;seekTooltipEl.classList.remove('hidden');});
  tlSeekEl.addEventListener('pointerleave',()=>seekTooltipEl.classList.add('hidden'));
  window.addEventListener('pointerup', () => { seekingMedia = false; });
  tlSeekEl.addEventListener('input', () => {
    const pos = Number(tlSeekEl.value) || 0;
    const dur = Number(tlSeekEl.max) || 0;
    tlPosEl.textContent = fmtTime(pos);
    tlFillEl.style.width = dur > 0 ? `${Math.min(100, Math.round((pos / dur) * 100))}%` : '0%';
  });
  tlSeekEl.addEventListener('change', async () => {
    if (!window.sysinfo || !window.sysinfo.seekMedia) return;
    const targetSec = Number(tlSeekEl.value) || 0;
    try {
      const res = await window.sysinfo.seekMedia(targetSec,tlSeekEl.dataset.sessionId || lastData && lastData.media && lastData.media.sessionId);
      if (res && res.ok === false) {
        mediaFeedback(mediaFailure(res));
        tlSeekEl.title = res.reason === 'unsupported' ? '不支持拖动' : '跳转失败';
        const curPos = Number(lastData && lastData.media && lastData.media.positionSec) || 0;
        const curDur = Number(lastData && lastData.media && lastData.media.durationSec) || 0;
        tlPosEl.textContent = fmtTime(curPos);
        tlFillEl.style.width = curDur > 0 ? `${Math.min(100, Math.round((curPos / curDur) * 100))}%` : '0%';
        tlSeekEl.value = String(Math.max(0, Math.min(curDur || 0, Math.round(curPos))));
      }
    } catch {mediaFeedback('跳转失败');}finally{delete tlSeekEl.dataset.sessionId;seekingMedia=false;}
  });
}

function createProcRow(p, group) {
  const row = document.createElement('div');
  const label = document.createElement(group ? 'button' : 'span');
  label.className = 'proc-name';
  const stat = document.createElement('span');
  stat.className = 'proc-stat';
  row.append(label, stat);
  if (group) {
    label.type = 'button';
    label.onclick = () => {
      if (expanded.has(p.key)) expanded.delete(p.key); else expanded.add(p.key);
      renderProcs(lastData?.details);
    };
  } else if (p.started && !p.ours && window.sysinfo?.killProcess) {
    const kill = document.createElement('button');
    kill.type = 'button';
    kill.className = 'proc-kill';
    kill.textContent = '结束';
    kill.title = '结束进程';
    kill.onclick = async () => {
      kill.disabled = true;
      const notice = perfEl('perfNotice');
      notice.textContent = '';
      try {
        const res = await window.sysinfo.killProcess(p.pid, p.name, p.started);
        if (!res?.ok && res?.reason !== 'cancelled') notice.textContent = res?.message || '状态已变化';
      } catch { notice.textContent = '操作失败'; }
      finally { kill.disabled = false; }
    };
    row.appendChild(kill);
  }
  return {row, label, stat};
}
function renderProcs(details) {
  const processes = details?.processes || [];
  if (!processes.length) {
    rows.clear();
    perfEl('selfStat').textContent = '';
    procListEl.textContent = details?.unavailable ? '暂无法获取' : '采样中…';
    return;
  }
  const groups = new Map();
  const byUsage = (a,b) => (sortBy === 'cpu' ? b.cpuPct - a.cpuPct : 0) || b[memoryKey] - a[memoryKey] || a.pid - b.pid;
  for (const p of processes) {
    const key = p.ours ? 'self' : 'exe:' + p.name.toLowerCase();
    if (!groups.has(key)) groups.set(key, {key, name:p.ours ? 'DewDock' : p.name, pid:p.pid, memMB:0, privateMB:0, cpuPct:0, children:[]});
    const group = groups.get(key);
    group.children.push(p);
    for (const k of ['memMB','privateMB','cpuPct']) group[k] += p[k];
  }
  for (const key of expanded) if (!groups.has(key)) expanded.delete(key);
  const app = groups.get('self');
  perfEl('selfStat').textContent = app ? 'DewDock · ' + app.memMB + ' MB' : '';
  const ranked = groupApps ? Array.from(groups.values(), g => g.children.length > 1 ? g : g.children[0]) : processes.slice();
  const live = new Set();
  let index = 0;
  if (!rows.size) procListEl.textContent = '';
  function put(p, child) {
    const group = Boolean(p.children);
    const key = group ? p.key : [p.pid,p.started,p.name,p.ours].join(':');
    live.add(key);
    if (!rows.has(key)) rows.set(key, createProcRow(p, group));
    const {row, label, stat} = rows.get(key);
    row.className = child ? 'proc-row child' : 'proc-row';
    if (group) {
      label.textContent = (expanded.has(key) ? '▾ ' : '▸ ') + p.name + ' (' + p.children.length + ')';
      label.setAttribute('aria-expanded', String(expanded.has(key)));
    } else {
      label.textContent = p.name;
      label.title = p.name;
    }
    const mem = p[memoryKey] + ' MB';
    const cpu = p.cpuPct.toFixed(1) + '%';
    stat.textContent = sortBy === 'cpu' ? cpu + ' · ' + mem : mem + ' · ' + cpu;
    const here = procListEl.children[index++];
    if (here !== row) procListEl.insertBefore(row, here || null);
  }
  for (const p of ranked.sort(byUsage).slice(0, 12)) {
    put(p,false);
    if (p.children && expanded.has(p.key)) for (const c of p.children.sort(byUsage)) put(c,true);
  }
  for (const [key,item] of rows) if (!live.has(key)) { item.row.remove(); rows.delete(key); }
}

function render(data) {
  if (!data) return;
  lastData = data;
  if (data.switchTab && data.tab) setTab(data.tab);
  if (currentTab === 'perf') {
    const d = data.details;
    const cpu = data.cpuMem?.cpu;
    const mem = d?.memPercent ?? data.cpuMem?.mem;
    if (Number.isFinite(cpu)) mCpu.textContent = bCpu.style.width = cpu + '%';
    if (Number.isFinite(mem)) mMem.textContent = bMem.style.width = mem + '%';
    if (d?.at && d.at !== samples.at(-1)?.at && Number.isFinite(cpu) && Number.isFinite(mem)) {
      if (d.at < samples.at(-1)?.at) samples.length = 0;
      samples.push({at:d.at,cpu,mem});
      while (samples.length > 160 || d.at - samples[0].at > 300000) samples.shift();
      drawHistory();
    }
    mMemSub.textContent = d?.at ? d.memUsedGB + ' / ' + d.memTotalGB + ' GB' : '—';
    mRx.textContent = d?.netRxText || '—';
    mTx.textContent = d?.netTxText || '—';
    perfEl('sampleGpu').checked = Boolean(data.gpuEnabled);
    perfEl('gpuStat').textContent = !data.gpuEnabled ? '' : d?.gpu ? d.gpu.busy + '% · ' + d.gpu.dedicatedMB + ' MB' : d ? '不可用' : '采样中…';
    renderProcs(d);
    return;
  }

  const media = data.media || {};
  const lyricTrack=`${media.sessionId || ''}|${media.title || ''}|${media.artist || ''}`;
  if(lyricTrack!==cachedLyricTrack){cachedLyricTrack=lyricTrack;cachedLyricLines=[];lyricSignature='';}
  if(Array.isArray(media.lyricLines)){cachedLyricLines=media.lyricLines;lyricSignature='';}
  media.lyricLines=cachedLyricLines;
  if(pendingSession!==null && (media.lockedSessionId || '')===pendingSession){pendingSession=null;mediaFeedback('');}
  const sessions=Array.isArray(media.sessions) ? media.sessions : [];
  const nextSignature=JSON.stringify(sessions.map((s)=>[s.id,s.title,s.sourceLabel,s.playing]));
  if(nextSignature!==sessionSignature){
    sessionSignature=nextSignature;
    const auto=document.createElement('option');auto.value='';auto.textContent='自动跟随';
    mediaSessionsEl.replaceChildren(auto,...sessions.map((s)=>{const o=document.createElement('option');o.value=s.id;o.textContent=`${s.playing ? '▶ ' : ''}${s.sourceLabel || s.sourceApp}${s.title ? ` · ${s.title}` : ''}`;return o;}));
  }
  if(media.lockedSessionId && !sessions.some((s)=>s.id===media.lockedSessionId)){
    if(![...mediaSessionsEl.options].some((o)=>o.value===media.lockedSessionId)){const missing=document.createElement('option');missing.value=media.lockedSessionId;missing.textContent='来源已结束';mediaSessionsEl.append(missing);}
  }
  if(pendingSession===null)mediaSessionsEl.value=media.lockedSessionId || '';
  document.getElementById('mPrev').disabled=!media.canPrev || pendingSession!==null;
  document.getElementById('mPlay').disabled=!media.canPlayPause || pendingSession!==null;
  document.getElementById('mNext').disabled=!media.canNext || pendingSession!==null;
  document.getElementById('loadLyrics').disabled=!media.sessionId || !media.title || pendingSession!==null;
  mediaSongEl.textContent = media.title || '未在播放';
  mediaArtistEl.textContent = media.artist || '';
  if (mediaAlbumEl) {
    if (media.albumName) {
      mediaAlbumEl.textContent = media.albumName;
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
  const nextCover = media.cover;
  if (typeof nextCover === 'string' && displayedCover !== nextCover) {
    displayedCover = nextCover;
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
      paneMedia.style.removeProperty('--media-accent');paneMedia.style.removeProperty('--media-glow');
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
      tlSeekEl.disabled = dur <= 0 || !media.canSeek || pendingSession!==null;
      tlSeekEl.setAttribute('aria-valuetext',`${fmtTime(pos)} / ${fmtTime(dur)}`);
    }
  }
  if (lyricBoxEl && lyricCurEl && lyricNextEl) {
    const synchronized = Boolean(media.lyricLines?.length);
    const curLyr = media.lyricCurrent || '';
    const nextLyr = media.lyricNext || '';
    lyricBoxEl.classList.toggle('hidden', !synchronized && !curLyr && !nextLyr);
    lyricCurEl.classList.toggle('hidden', synchronized);
    lyricNextEl.classList.toggle('hidden', synchronized);
    lyricLinesEl.classList.toggle('hidden', !synchronized);
    lyricCurEl.textContent = curLyr || '…';
    lyricNextEl.textContent = nextLyr;
    // Calculate the initial offset after revealing the synchronized pane.
    renderSynchronizedLyrics(media);
  }
  mPlaySvg.innerHTML = media.playing ? PAUSE_PATH : PLAY_PATH;
  if(media.lockedSessionId && !media.sessionId && pendingSession===null)mediaFeedback('播放已结束');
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
