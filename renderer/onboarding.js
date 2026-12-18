'use strict';
const steps = Array.from(document.querySelectorAll('.step'));
const dots = Array.from(document.querySelectorAll('.dot'));
const btnPrev = document.getElementById('btnPrev');
const btnNext = document.getElementById('btnNext');
const btnDone = document.getElementById('btnDone');
const hideNativeEl = document.getElementById('hideNativeTaskbar');
const autoStartEl = document.getElementById('autoStart');

let cur = 0;

function showStep(idx) {
  cur = Math.max(0, Math.min(steps.length - 1, idx));
  steps.forEach((s, i) => { s.hidden = i !== cur; });
  dots.forEach((d, i) => d.classList.toggle('active', i === cur));
  btnPrev.hidden = cur === 0;
  btnNext.hidden = cur === steps.length - 1;
  btnDone.hidden = cur !== steps.length - 1;
}

btnPrev.addEventListener('click', () => showStep(cur - 1));
btnNext.addEventListener('click', () => showStep(cur + 1));
btnDone.addEventListener('click', async () => {
  if (window.onboarding) {
    await window.onboarding.apply({
      hideNativeTaskbar: hideNativeEl.checked,
      autoStart: autoStartEl.checked,
    });
    window.onboarding.finish();
  }
});

hideNativeEl.addEventListener('change', () => {
  if (window.onboarding) window.onboarding.apply({ hideNativeTaskbar: hideNativeEl.checked });
});
autoStartEl.addEventListener('change', () => {
  if (window.onboarding) window.onboarding.apply({ autoStart: autoStartEl.checked });
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && window.onboarding) window.onboarding.finish();
});

showStep(0);
if (window.onboarding) {
  window.onboarding.getState().then((st) => {
    if (!st) return;
    hideNativeEl.checked = Boolean(st.hideNativeTaskbar);
    autoStartEl.checked = Boolean(st.autoStart);
    if (st.shortcuts) {
      if (st.shortcuts.searchShortcut) document.getElementById('kSearch').textContent = st.shortcuts.searchShortcut;
      if (st.shortcuts.shortcut) document.getElementById('kDock').textContent = st.shortcuts.shortcut;
      if (st.shortcuts.topbarShortcut) document.getElementById('kTop').textContent = st.shortcuts.topbarShortcut;
      if (st.shortcuts.bothBarsShortcut) document.getElementById('kFocus').textContent = st.shortcuts.bothBarsShortcut;
    }
  });
}
