const cardEl = document.getElementById('card');
const gridEl = document.getElementById('grid');
const countTextEl = document.getElementById('countText');
const backdropImgEl = document.getElementById('backdropImg');

function render(items = []) {
  countTextEl.textContent = items.length ? `${items.length} 个运行中` : '';
  if (!items.length) {
    gridEl.innerHTML = '<div class="empty">暂无后台托盘程序</div>';
    return;
  }
  const nodes = items.map((it) => {
    const btn = document.createElement('button');
    btn.className = 'item';
    btn.title = it.tip && it.tip !== it.name ? `${it.name}\n${it.tip}` : it.name;
    btn.setAttribute('aria-label', it.name);

    const iconWrap = document.createElement('div');
    iconWrap.className = 'item-icon';
    if (it.icon) {
      const img = document.createElement('img');
      img.src = it.icon;
      img.alt = '';
      img.draggable = false;
      iconWrap.appendChild(img);
    } else {
      const fb = document.createElement('span');
      fb.className = 'fb';
      fb.textContent = '🧩';
      iconWrap.appendChild(fb);
    }

    btn.append(iconWrap);
    btn.addEventListener('click', () => window.trayPopup.activate(it));
    btn.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      e.stopPropagation();
      window.trayPopup.context({ item: it, x: Math.round(e.clientX), y: Math.round(e.clientY) });
    });
    return btn;
  });
  gridEl.replaceChildren(...nodes);
}

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') window.trayPopup.hide();
});

if (window.trayPopup) {
  window.trayPopup.onItems(render);
  window.trayPopup.onVisible((v) => cardEl.classList.toggle('in', Boolean(v)));
  window.trayPopup.onBackdrop((light) => document.body.classList.toggle('on-light', Boolean(light)));
  window.trayPopup.onBackdropImage((url) => {
    if (url && backdropImgEl) {
      backdropImgEl.src = url;
      cardEl.classList.add('has-backdrop');
    } else {
      cardEl.classList.remove('has-backdrop');
      if (backdropImgEl) backdropImgEl.removeAttribute('src');
    }
  });
  window.trayPopup.getItems().then(render);
}
