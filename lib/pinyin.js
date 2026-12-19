'use strict';

// 零依赖轻量中文拼音与首字母映射（覆盖桌面应用、系统工具、常见词汇）
const CHAR_MAP = {
  微: 'wei', 信: 'xin', 网: 'wang', 易: 'yi', 云: 'yun', 音: 'yin', 乐: 'yue',
  哔: 'bi', 哩: 'li', 抖: 'dou', 腾: 'teng', 讯: 'xun', 会: 'hui', 议: 'yi',
  钉: 'ding', 飞: 'fei', 书: 'shu', 剪: 'jian', 映: 'ying', 雷: 'lei', 神: 'shen',
  加: 'jia', 速: 'su', 器: 'qi', 暴: 'bao', 雪: 'xue', 战: 'zhan', 蒸: 'zheng', 汽: 'qi',
  酷: 'ku', 狗: 'gou', 我: 'wo', 气: 'qi', 水: 'shui', 播: 'bo', 放: 'fang',
  设: 'she', 置: 'zhi', 专: 'zhuan', 注: 'zhu', 模: 'mo', 式: 'shi', 日: 'ri', 历: 'li',
  程: 'cheng', 提: 'ti', 醒: 'xing', 系: 'xi', 统: 'tong', 性: 'xing', 能: 'neng',
  内: 'nei', 存: 'cun', 进: 'jin', 任: 'ren', 务: 'wu', 管: 'guan', 理: 'li', 栏: 'lan',
  托: 'tuo', 盘: 'pan', 后: 'hou', 台: 'tai', 新: 'xin', 建: 'jian', 文: 'wen', 件: 'jian',
  夹: 'jia', 桌: 'zhuo', 面: 'mian', 回: 'hui', 收: 'shou', 站: 'zhan', 控: 'kong', 制: 'zhi',
  中: 'zhong', 心: 'xin', 蓝: 'lan', 牙: 'ya', 声: 'sheng', 亮: 'liang', 度: 'du',
  锁: 'suo', 屏: 'ping', 截: 'jie', 图: 'tu', 贴: 'tie', 记: 'ji', 事: 'shi', 本: 'ben',
  计: 'ji', 算: 'suan', 终: 'zhong', 端: 'duan', 命: 'ming', 令: 'ling', 行: 'xing',
  浏: 'liu', 览: 'lan', 搜: 'sou', 索: 'suo', 翻: 'fan', 译: 'yi', 词: 'ci', 典: 'dian',
  更: 'geng', 版: 'ban', 引: 'yin', 导: 'dao', 帮: 'bang', 助: 'zhu', 关: 'guan', 机: 'ji',
  重: 'chong', 启: 'qi', 休: 'xiu', 眠: 'mian', 隐: 'yin', 藏: 'cang', 恢: 'hui', 复: 'fu',
  开: 'kai', 发: 'fa', 周: 'zhou', 报: 'bao', 差: 'cha', 异: 'yi', 密: 'mi', 档: 'dang',
  图: 'tu', 片: 'pian', 视: 'shi', 频: 'pin', 下: 'xia', 载: 'zai', 此: 'ci', 电: 'dian',
  脑: 'nao', 资: 'zi', 源: 'yuan', 磁: 'ci', 左: 'zuo', 右: 'you', 半: 'ban', 上: 'shang',
  四: 'si', 宫: 'gong', 格: 'ge', 最: 'zui', 大: 'da', 化: 'hua', 居: 'ju', 窗: 'chuang',
  口: 'kou', 布: 'bu', 局: 'ju', 切: 'qie', 换: 'huan', 显: 'xian', 示: 'shi',
  清: 'qing', 空: 'kong', 复: 'fu', 历: 'li', 史: 'shi', 板: 'ban',
  百: 'bai', 爱: 'ai', 奇: 'qi', 艺: 'yi', 优: 'you', 芒: 'mang', 果: 'guo', 虎: 'hu',
  斗: 'dou', 鱼: 'yu', 小: 'xiao', 米: 'mi', 华: 'hua', 为: 'wei', 商: 'shang', 店: 'dian',
  美: 'mei', 高: 'gao', 德: 'de', 邮: 'you', 箱: 'xiang', 办: 'ban', 公: 'gong', 表: 'biao',
  演: 'yan', 笔: 'bi', 思: 'si', 维: 'wei', 压: 'ya', 缩: 'suo', 杀: 'sha', 毒: 'du',
  安: 'an', 全: 'quan', 卫: 'wei', 士: 'shi', 火: 'huo', 绒: 'rong', 输: 'shu', 入: 'ru',
  法: 'fa', 搜: 'sou', 迅: 'xun', 极: 'ji', 夸: 'kua', 克: 'ke', 猎: 'lie', 豹: 'bao',
};

const HANZI_RE = /[\u4e00-\u9fff]/;

// 未命中字典时用中文拼音排序边界粗略推算声母（零依赖，覆盖绝大多数简体常用字）
const INITIAL_BOUNDARIES = [
  ['a', '阿'], ['b', '芭'], ['c', '擦'], ['d', '搭'], ['e', '蛾'],
  ['f', '发'], ['g', '噶'], ['h', '哈'], ['j', '击'], ['k', '喀'],
  ['l', '垃'], ['m', '妈'], ['n', '拿'], ['o', '哦'], ['p', '啪'],
  ['q', '期'], ['r', '然'], ['s', '撒'], ['t', '塌'], ['w', '挖'],
  ['x', '昔'], ['y', '压'], ['z', '匝'],
];

function guessInitialByLocale(ch) {
  if (!HANZI_RE.test(ch)) return ch.toLowerCase();
  let last = '';
  for (const [letter, anchor] of INITIAL_BOUNDARIES) {
    if (ch.localeCompare(anchor, 'zh-CN-u-co-pinyin') >= 0) last = letter;
    else break;
  }
  return last;
}

function toPinyin(text) {
  const s = String(text || '');
  let out = '';
  for (const ch of s) {
    if (CHAR_MAP[ch]) out += CHAR_MAP[ch];
    else if (HANZI_RE.test(ch)) out += guessInitialByLocale(ch);
    else out += ch.toLowerCase();
  }
  return out;
}

function toInitials(text) {
  const s = String(text || '');
  let out = '';
  for (const ch of s) {
    if (CHAR_MAP[ch]) out += CHAR_MAP[ch][0];
    else if (HANZI_RE.test(ch)) out += guessInitialByLocale(ch);
    else if (/[a-zA-Z0-9]/.test(ch)) out += ch.toLowerCase();
    else if (/[\s\-_./]/.test(ch)) out += '';
  }
  return out;
}

function matchesPinyin(text, query) {
  const s = String(text || '');
  const q = String(query || '').trim().toLowerCase().replace(/\s+/g, '');
  if (!q || !/^[a-z0-9]+$/.test(q)) return 0;
  if (!HANZI_RE.test(s)) return 0;
  const full = toPinyin(s).replace(/\s+/g, '');
  const init = toInitials(s);
  if (init === q) return 760;
  if (full === q) return 800;
  if (init.startsWith(q)) return 700 - Math.min(60, init.length - q.length);
  if (full.startsWith(q)) return 680 - Math.min(60, full.length - q.length);
  const initIdx = init.indexOf(q);
  if (initIdx !== -1) return 560 - Math.min(80, initIdx * 6);
  const fullIdx = full.indexOf(q);
  if (fullIdx !== -1) return 520 - Math.min(80, fullIdx * 4);
  return 0;
}

module.exports = {
  toPinyin,
  toInitials,
  matchesPinyin,
};
