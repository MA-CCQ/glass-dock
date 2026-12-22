'use strict';

// 轻量无侵入消息提醒检测（仅读取窗口标题、托盘提示与系统事件，不 Hook 内存、不读聊天数据库）
const WECHAT_KEY_RE = /^(weixin|wechat|微信)$/i;
const WECHAT_TEXT_RE = /(weixin|wechat|微信)/i;

const NOTIFY_APP_PRESETS = [
  {
    id: 'wechat',
    name: '微信',
    color: '#07c160',
    exes: ['Weixin.exe', 'WeChat.exe'],
    titleTerms: ['微信', 'WeChat', 'Weixin'],
    aumidTerms: ['Weixin', 'WeChat', 'Tencent.Weixin', 'Tencent.WeChat'],
  },
  {
    id: 'qq',
    name: 'QQ',
    color: '#12b7f5',
    exes: ['QQ.exe', 'QQNT.exe'],
    titleTerms: ['QQ', '腾讯QQ'],
    aumidTerms: ['Tencent.QQ', 'QQNT', 'QQ'],
  },
  {
    id: 'wecom',
    name: '企业微信',
    color: '#2b7bfb',
    exes: ['WXWork.exe'],
    titleTerms: ['企业微信', 'WXWork', 'WeCom'],
    aumidTerms: ['WXWork', 'WeCom', 'Tencent.WXWork'],
  },
  {
    id: 'feishu',
    name: '飞书',
    color: '#3370ff',
    exes: ['Feishu.exe', 'Lark.exe'],
    titleTerms: ['飞书', 'Feishu', 'Lark'],
    aumidTerms: ['Feishu', 'Lark', 'ByteDance.Feishu'],
  },
  {
    id: 'dingtalk',
    name: '钉钉',
    color: '#0089ff',
    exes: ['DingTalk.exe'],
    titleTerms: ['钉钉', 'DingTalk'],
    aumidTerms: ['DingTalk', 'Alibaba.DingTalk'],
  },
  {
    id: 'tim',
    name: 'TIM',
    color: '#1c8eff',
    exes: ['TIM.exe'],
    titleTerms: ['TIM'],
    aumidTerms: ['Tencent.TIM', 'TIM'],
  },
  {
    id: 'telegram',
    name: 'Telegram',
    color: '#26a5e4',
    exes: ['Telegram.exe'],
    titleTerms: ['Telegram'],
    aumidTerms: ['Telegram', 'TelegramDesktop'],
  },
  {
    id: 'discord',
    name: 'Discord',
    color: '#5865f2',
    exes: ['Discord.exe'],
    titleTerms: ['Discord'],
    aumidTerms: ['Discord', 'com.squirrel.Discord'],
  },
  {
    id: 'slack',
    name: 'Slack',
    color: '#e01e5a',
    exes: ['Slack.exe'],
    titleTerms: ['Slack'],
    aumidTerms: ['Slack', 'com.tinyspeck.slackdesktop'],
  },
];

const DEFAULT_NOTIFY_APPS = ['wechat'];
const DEFAULT_CUSTOM_COLOR = '#3b82f6';
const PRESET_ID_SET = new Set(NOTIFY_APP_PRESETS.map((p) => p.id));

function normalizeExeName(raw) {
  let s = String(raw || '').trim();
  if (!s) return '';
  s = s.replace(/^.*[/\\]/, '').trim();
  if (!s) return '';
  if (!/\.exe$/i.test(s)) s += '.exe';
  if (!/^[a-zA-Z0-9._ -]+\.exe$/i.test(s)) return '';
  if (s.length > 80) return '';
  return s;
}

function exeBase(exe) {
  return String(exe || '').trim().replace(/\.exe$/i, '').toLowerCase();
}

function sanitizeNotifyApps(raw) {
  if (!Array.isArray(raw)) return [...DEFAULT_NOTIFY_APPS];
  const out = [];
  const seen = new Set();
  for (const item of raw) {
    const id = String(item || '').trim().toLowerCase();
    if (!PRESET_ID_SET.has(id) || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

function sanitizeNotifyCustomApps(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  const seen = new Set();
  for (const item of raw) {
    const exe = normalizeExeName(item && typeof item === 'object' ? item.exe : item);
    if (!exe) continue;
    const key = exeBase(exe);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const rawName = item && typeof item === 'object' ? String(item.name || '').trim() : '';
    const name = (rawName || exe.replace(/\.exe$/i, '')).slice(0, 32);
    out.push({ exe, name });
    if (out.length >= 20) break;
  }
  return out;
}

function getActiveNotifyTargets(config = {}) {
  const enabledIds = new Set(sanitizeNotifyApps(config.notifyApps));
  const customApps = sanitizeNotifyCustomApps(config.notifyCustomApps);
  const targets = [];
  for (const preset of NOTIFY_APP_PRESETS) {
    if (!enabledIds.has(preset.id)) continue;
    targets.push({
      id: preset.id,
      name: preset.name,
      color: preset.color,
      exes: [...preset.exes],
      titleTerms: [...preset.titleTerms],
      aumidTerms: [...preset.aumidTerms],
      isCustom: false,
    });
  }
  for (const custom of customApps) {
    const base = exeBase(custom.exe);
    targets.push({
      id: `custom:${base}`,
      name: custom.name,
      color: DEFAULT_CUSTOM_COLOR,
      exes: [custom.exe],
      titleTerms: custom.name && custom.name.length >= 2 ? [custom.name] : [],
      aumidTerms: base.length >= 2 ? [base] : [],
      isCustom: true,
    });
  }
  return targets;
}

function isWechatIdentifier(value) {
  const raw = String(value || '').trim().replace(/\.exe$/i, '');
  if (!raw) return false;
  return WECHAT_KEY_RE.test(raw) || WECHAT_TEXT_RE.test(raw);
}

function matchesTargetExactExe(target, value) {
  const base = exeBase(value);
  if (!base) return false;
  return target.exes.some((e) => exeBase(e) === base);
}

function matchesTargetText(target, value) {
  const raw = String(value || '').trim();
  if (!raw) return false;
  const low = raw.toLowerCase();
  // 防止企业微信（WXWork / WeCom）被误识别为个人微信
  if (target.id === 'wechat' && /(wxwork|wecom|企业微信)/i.test(raw)) return false;
  if (target.exes.some((e) => {
    const b = exeBase(e);
    return b && low === b;
  })) return true;
  if (target.titleTerms.some((t) => {
    const tl = String(t || '').trim().toLowerCase();
    if (!tl) return false;
    // 短英文缩写（如 QQ / TIM）按词边界匹配，避免误伤其他应用标题
    if (/^[a-z0-9]{1,3}$/i.test(tl)) {
      return new RegExp(`(?:^|[^a-z0-9])${tl}(?:$|[^a-z0-9])`, 'i').test(raw);
    }
    return low.includes(tl);
  })) return true;
  return false;
}

function matchesTarget(target, candidate) {
  if (!target || !candidate) return false;
  if (typeof candidate === 'string') {
    return matchesTargetExactExe(target, candidate) || matchesTargetText(target, candidate);
  }
  if (candidate.exeKey && matchesTargetExactExe(target, candidate.exeKey)) return true;
  if (candidate.base && matchesTargetExactExe(target, candidate.base)) return true;
  if (candidate.exeName && matchesTargetExactExe(target, candidate.exeName)) return true;
  if (candidate.name && matchesTargetText(target, candidate.name)) return true;
  if (candidate.title && matchesTargetText(target, candidate.title)) return true;
  if (candidate.tooltip && matchesTargetText(target, candidate.tooltip)) return true;
  return false;
}

function matchNotifyTarget(targets, candidate) {
  const list = Array.isArray(targets) ? targets : [];
  // 先精确匹配进程名，再回退标题匹配，避免同名/包含关系串号
  for (const t of list) {
    if (candidate && typeof candidate === 'object') {
      if ((candidate.exeKey && matchesTargetExactExe(t, candidate.exeKey))
        || (candidate.base && matchesTargetExactExe(t, candidate.base))
        || (candidate.exeName && matchesTargetExactExe(t, candidate.exeName))) {
        return t;
      }
    }
  }
  for (const t of list) {
    if (matchesTarget(t, candidate)) return t;
  }
  return null;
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

function detectWechatNotification({
  windows = [],
  trayItems = [],
  prevCount = 0,
  prevUnread = false,
  prevTrayHint = '',
  toastCount = 0,
  toastLatestId = 0,
  prevToastLatestId = 0,
  readToastLatestId = 0,
  pulseCount = 0,
  hasNewPulse = false,
  target = null,
} = {}) {
  const matchFn = target
    ? (it) => matchesTarget(target, it)
    : (it) => isWechatIdentifier(it.exeKey) || isWechatIdentifier(it.base) || isWechatIdentifier(it.name) || isWechatIdentifier(it.title);

  const appWins = (Array.isArray(windows) ? windows : []).filter((w) => w && matchFn(w));
  const appActive = appWins.some((w) => w.active && !w.minimized);
  const safeToastCount = Math.max(0, Number(toastCount) || 0);
  const safeToastLatestId = Math.max(0, Number(toastLatestId) || 0);
  const safePrevToastLatestId = Math.max(0, Number(prevToastLatestId) || 0);
  const safeReadToastLatestId = Math.max(0, Number(readToastLatestId) || 0);
  const safePulseCount = Math.max(0, Number(pulseCount) || 0);

  if (appActive) {
    return {
      unread: false,
      count: 0,
      shouldBounce: false,
      changed: Boolean(prevUnread || prevCount > 0),
      trayHint: '',
      readToastLatestId: Math.max(safeReadToastLatestId, safeToastLatestId),
    };
  }

  let count = 0;
  for (const w of appWins) {
    count = Math.max(count, parseWechatUnreadFromText(w.title));
  }

  let trayHint = '';
  const appTray = (Array.isArray(trayItems) ? trayItems : []).find((it) => it && matchFn(it));
  if (appTray) {
    const rawHint = String(appTray.tooltip || appTray.title || appTray.name || '').trim();
    const trayCount = parseWechatUnreadFromText(rawHint);
    if (trayCount > 0) {
      count = Math.max(count, trayCount);
      trayHint = rawHint;
    }
  }

  const hasUnreadToast = safeToastCount > 0 && safeToastLatestId > safeReadToastLatestId;
  if (hasUnreadToast) {
    count = Math.max(count, safeToastCount);
  }
  if (safePulseCount > 0) {
    count = Math.max(count, safePulseCount);
  }

  const unread = count > 0;
  const newToast = hasUnreadToast && safeToastLatestId > safePrevToastLatestId;
  const shouldBounce = Boolean(
    unread && (!prevUnread || count > prevCount || newToast || hasNewPulse || (trayHint && trayHint !== prevTrayHint))
  );
  const changed = unread !== prevUnread || count !== prevCount;
  return {
    unread,
    count,
    shouldBounce,
    changed,
    trayHint,
    readToastLatestId: safeReadToastLatestId,
  };
}

module.exports = {
  NOTIFY_APP_PRESETS,
  DEFAULT_NOTIFY_APPS,
  DEFAULT_CUSTOM_COLOR,
  normalizeExeName,
  sanitizeNotifyApps,
  sanitizeNotifyCustomApps,
  getActiveNotifyTargets,
  matchesTarget,
  matchNotifyTarget,
  isWechatIdentifier,
  parseWechatUnreadFromText,
  detectWechatNotification,
};
