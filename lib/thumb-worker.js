'use strict';
// Isolated worker process for synchronous Win32 PrintWindow thumbnail capture.
// Spawned on demand via Electron utilityProcess so a slow window never freezes the Dock main thread.
const win32 = require('./win32-shell');

function handleMessage(msg) {
  if (!msg || typeof msg !== 'object') return;
  const { reqId, hwnd, maxW, maxH } = msg;
  const addr = Number(hwnd);
  if (!addr || !Number.isFinite(addr)) {
    process.parentPort.postMessage({ reqId, ok: false });
    return;
  }
  try {
    const bmp = win32.captureWindowBitmapByHwnd
      ? win32.captureWindowBitmapByHwnd(addr, maxW || 240, maxH || 148)
      : null;
    if (bmp && bmp.buffer && bmp.width && bmp.height) {
      process.parentPort.postMessage({
        reqId,
        ok: true,
        width: bmp.width,
        height: bmp.height,
        buffer: bmp.buffer,
      });
    } else {
      process.parentPort.postMessage({ reqId, ok: false });
    }
  } catch {
    process.parentPort.postMessage({ reqId, ok: false });
  }
}

if (process.parentPort && typeof process.parentPort.on === 'function') {
  process.parentPort.on('message', (e) => handleMessage(e && e.data));
}
