const path = require('node:path');
const { execFile } = require('node:child_process');
const { isProtectedProcessName } = require('./system-details');
function nativeRequest(request) {
  return new Promise((resolve) => {
    const encoded = Buffer.from(JSON.stringify({ ...request, self: process.pid }), 'utf8').toString('base64');
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, 'process-termination.ps1'), '-Request', encoded], { windowsHide: true, timeout: 10000, maxBuffer: 128 * 1024 }, (error, stdout) => {
      if (error) return resolve({ok:false,reason:'inspection-failed'});
      try { resolve(JSON.parse(stdout.trim())); } catch { resolve({ok:false,reason:'inspection-failed'}); }
    });
  });
}
function normalizeName(name) { return String(name || '').replace(/\.exe$/i, '').toLowerCase(); }
function validateTarget(expected, actual, selfPid = process.pid) {
  if (!expected || !Number.isInteger(expected.pid) || expected.pid<=4 || expected.pid===selfPid || isProtectedProcessName(expected.name)) return 'protected';
  if (!actual || !actual.ok) return actual && actual.reason || 'inspection-failed';
  if (actual.critical || isProtectedProcessName(actual.name)) return 'protected';
  if (expected.pid!==actual.pid || normalizeName(expected.name)!==normalizeName(actual.name) || !/^\d+$/.test(String(actual.started || '')) || (expected.started && String(expected.started)!==String(actual.started)) || (expected.path && String(expected.path).toLowerCase()!==String(actual.path || '').toLowerCase())) return 'identity-changed';
  return '';
}
function createProcessTerminator({ inspect = (target) => nativeRequest(target), terminate = (target) => nativeRequest({...target,terminate:true}), confirm, selfPid = process.pid } = {}) {
  const pending = new Set();
  return async (expected) => {
    if (!expected || pending.has(expected.pid)) return {ok:false,reason:'busy'};
    pending.add(expected.pid);
    try {
      const before = await inspect(expected); const reason = validateTarget(expected,before,selfPid);
      if (reason) return {ok:false,reason};
      if (!confirm || !(await confirm(before))) return {ok:false,reason:'cancelled'};
      // Native execution checks the same identity again on the handle it terminates.
      return await terminate({pid:before.pid,name:before.name,started:String(before.started),path:before.path});
    } catch { return {ok:false,reason:'failed'}; } finally { pending.delete(expected.pid); }
  };
}
const REASONS = { protected:'此进程受保护，不能结束', 'identity-changed':'进程身份已变化，请刷新后重试', 'identity-missing':'缺少启动时间，请刷新后重试', 'access-denied':'权限不足，无法结束此进程', exited:'进程已退出', 'inspection-failed':'无法读取进程身份', 'cannot-check-protection':'无法确认进程保护状态', busy:'正在处理此进程', failed:'结束进程失败' };
function terminationMessage(result) { return result && result.ok ? '已结束所选进程' : (REASONS[result && result.reason] || '操作未完成，请刷新后重试'); }
module.exports = { nativeRequest, validateTarget, createProcessTerminator, terminationMessage };
