'use strict';

// 轻量无侵入微信新消息提醒检测（仅读取窗口标题与托盘提示，不 Hook 内存、不读聊天数据库）
const WECHAT_KEY_RE = /^(weixin|wechat|微信)$/i;
const WECHAT_TEXT_RE = /(weixin|wechat|微信)/i;

function isWechatIdentifier(value) {
  const raw = String(value || '').trim().replace(/\.exe$/i, '');
  if (!raw) return false;
  return WECHAT_KEY_RE.test(raw) || WECHAT_TEXT_RE.test(raw);
}

function parseWechatUnreadFromText(text) {
  const s = String(text || '').trim();
  if (!s) return 0;
  // 匹配 "微信 (3)" / "WeChat [12]" / "微信（5）"
  const paren = /[(\[（]\s*(\d{1,3})\+?\s*[)\]）]/.exec(s);
  if (paren) {
    const n = Number(paren[1]);
    if (Number.isFinite(n) && n > 0) return n;
  }
  // 匹配 "3 条新消息" / "2 unread" / "1条未读"
  const msg = /(\d{1,3})\s*(?:条\s*(?:新\s*消息|未读)|unread|new\s+messages?)/i.exec(s);
  if (msg) {
    const n = Number(msg[1]);
    if (Number.isFinite(n) && n > 0) return n;
  }
  // 匹配仅包含“新消息”字样但无数字的情况
  if (/(新消息|有消息|未读消息)/.test(s)) return 1;
  return 0;
}

function detectWechatNotification({ windows = [], trayItems = [], prevCount = 0, prevUnread = false, prevTrayHint = '' } = {}) {
  const wxWins = (Array.isArray(windows) ? windows : []).filter(
    (w) => w && (isWechatIdentifier(w.exeKey) || isWechatIdentifier(w.name) || isWechatIdentifier(w.title))
  );
  const wxActive = wxWins.some((w) => w.active && !w.minimized);
  if (wxActive) {
    return {
      unread: false,
      count: 0,
      shouldBounce: false,
      changed: Boolean(prevUnread || prevCount > 0),
      trayHint: '',
    };
  }

  let count = 0;
  for (const w of wxWins) {
    count = Math.max(count, parseWechatUnreadFromText(w.title));
  }

  let trayHint = '';
  const wxTray = (Array.isArray(trayItems) ? trayItems : []).find(
    (it) => it && (isWechatIdentifier(it.base) || isWechatIdentifier(it.name) || isWechatIdentifier(it.title))
  );
  if (wxTray) {
    const rawHint = String(wxTray.tooltip || wxTray.title || wxTray.name || '').trim();
    const trayCount = parseWechatUnreadFromText(rawHint);
    if (trayCount > 0) {
      count = Math.max(count, trayCount);
      trayHint = rawHint;
    }
  }

  const unread = count > 0;
  const shouldBounce = Boolean(unread && (!prevUnread || count > prevCount || (trayHint && trayHint !== prevTrayHint)));
  const changed = unread !== prevUnread || count !== prevCount;
  return { unread, count, shouldBounce, changed, trayHint };
}

module.exports = {
  isWechatIdentifier,
  parseWechatUnreadFromText,
  detectWechatNotification,
};
