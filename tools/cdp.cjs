'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, execFileSync } = require('node:child_process');
const { pathToFileURL } = require('node:url');

const BROWSER_CANDIDATES = [
  process.env.RESQ_BROWSER || '',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  path.join(process.env.LOCALAPPDATA || '', 'Google', 'Chrome', 'Application', 'chrome.exe'),
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  path.join(process.env.LOCALAPPDATA || '', 'Microsoft', 'Edge', 'Application', 'msedge.exe')
].filter(Boolean);

function detectBrowser() {
  for (const candidate of BROWSER_CANDIDATES) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

function getBrowserVersion(executablePath) {
  try {
    if (process.platform === 'win32') {
      const escaped = executablePath.replace(/'/g, "''");
      const out = execFileSync(
        'powershell.exe',
        ['-NoProfile', '-Command', `(Get-Item -LiteralPath '${escaped}').VersionInfo.ProductVersion`],
        { encoding: 'utf8', timeout: 5000 }
      ).trim();
      if (out) return out;
    }
    const out = execFileSync(executablePath, ['--version'], { encoding: 'utf8', timeout: 5000 }).trim();
    return out || 'unknown';
  } catch {
    return 'unknown';
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function killProcessTree(proc) {
  if (!proc || proc.exitCode !== null) return;
  if (process.platform === 'win32' && proc.pid) {
    try {
      execFileSync('taskkill', ['/PID', String(proc.pid), '/T', '/F'], {
        stdio: 'ignore',
        timeout: 5000
      });
      return;
    } catch {
      // Fall through to direct kill.
    }
  }
  try {
    proc.kill('SIGKILL');
  } catch {
    // Already exited.
  }
}

async function removeDirWithRetry(dirPath, attempts = 8) {
  for (let i = 0; i < attempts; i += 1) {
    try {
      fs.rmSync(dirPath, { recursive: true, force: true });
      return;
    } catch {
      await sleep(150);
    }
  }
}

async function waitForDebugPort(proc, userDataDir, timeoutMs) {
  const portFile = path.join(userDataDir, 'DevToolsActivePort');
  let stderrBuf = '';
  const deadline = Date.now() + timeoutMs;

  const onStderr = (chunk) => {
    stderrBuf += chunk.toString('utf8');
  };
  proc.stderr.on('data', onStderr);

  try {
    while (Date.now() < deadline) {
      if (proc.exitCode !== null) {
        throw new Error(`Browser exited early (code ${proc.exitCode}): ${stderrBuf.trim()}`);
      }
      const match = stderrBuf.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//);
      if (match) {
        return Number(match[1]);
      }
      if (fs.existsSync(portFile)) {
        const lines = fs.readFileSync(portFile, 'utf8').trim().split(/\r?\n/);
        const parsed = Number(lines[0]);
        if (Number.isInteger(parsed) && parsed > 0) {
          return parsed;
        }
      }
      await sleep(100);
    }
    throw new Error(`Timed out waiting for DevTools port after ${timeoutMs}ms. ${stderrBuf.trim()}`);
  } finally {
    proc.stderr.off('data', onStderr);
  }
}

async function getPageWsUrl(port, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/list`);
      if (res.ok) {
        const targets = await res.json();
        const page = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
        if (page) return page.webSocketDebuggerUrl;
      }
    } catch {
      // Server still warming up.
    }
    await sleep(100);
  }
  throw new Error(`Timed out waiting for page target on port ${port}`);
}

class CdpSession {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.nextId = 1;
    this.pending = new Map();
    this.handlers = new Map();
  }

  async open(timeoutMs = 10000) {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('CDP WebSocket open timeout')), timeoutMs);
      this.ws.addEventListener('open', () => {
        clearTimeout(timer);
        resolve();
      }, { once: true });
      this.ws.addEventListener('error', (err) => {
        clearTimeout(timer);
        reject(new Error(`CDP WebSocket error: ${err.message || 'connection failed'}`));
      }, { once: true });
    });

    this.ws.addEventListener('message', (event) => {
      let msg;
      try {
        msg = JSON.parse(String(event.data));
      } catch {
        return;
      }
      if (typeof msg.id === 'number') {
        const entry = this.pending.get(msg.id);
        if (!entry) return;
        this.pending.delete(msg.id);
        clearTimeout(entry.timer);
        if (msg.error) {
          entry.reject(new Error(`CDP ${entry.method}: ${msg.error.message}`));
        } else {
          entry.resolve(msg.result);
        }
      } else if (msg.method) {
        const list = this.handlers.get(msg.method);
        if (list) {
          for (const fn of list) fn(msg.params || {});
        }
      }
    });
  }

  on(method, fn) {
    if (!this.handlers.has(method)) this.handlers.set(method, []);
    this.handlers.get(method).push(fn);
  }

  off(method, fn) {
    const list = this.handlers.get(method);
    if (!list) return;
    const idx = list.indexOf(fn);
    if (idx !== -1) list.splice(idx, 1);
  }

  send(method, params = {}, timeoutMs = 15000) {
    const id = this.nextId;
    this.nextId += 1;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP timeout waiting for ${method}`));
      }, timeoutMs);
      this.pending.set(id, { method, resolve, reject, timer });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async evaluate(expression, options = {}) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      returnByValue: options.returnByValue !== false,
      awaitPromise: Boolean(options.awaitPromise)
    }, options.timeoutMs || 15000);
    if (res.exceptionDetails) {
      const detail = res.exceptionDetails.exception
        ? res.exceptionDetails.exception.description || res.exceptionDetails.text
        : res.exceptionDetails.text;
      throw new Error(`Page evaluation error: ${detail}`);
    }
    return res.result ? res.result.value : undefined;
  }

  close() {
    for (const [, entry] of this.pending) {
      clearTimeout(entry.timer);
      entry.reject(new Error('CDP session closed'));
    }
    this.pending.clear();
    try {
      this.ws.close();
    } catch {
      // Ignore close error.
    }
  }
}

async function withPage(options, callback) {
  const opts = options || {};
  const executablePath = opts.executablePath || detectBrowser();
  if (!executablePath) {
    throw new Error('No supported browser executable (Chrome/Edge) found.');
  }

  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'resq-cdp-'));
  const width = opts.width || 1280;
  const height = opts.height || 800;
  const timeoutMs = opts.timeoutMs || 15000;

  const args = [
    '--headless=new',
    '--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    '--disable-sync',
    '--disable-background-networking',
    '--disable-component-update',
    '--disable-default-apps',
    '--mute-audio',
    `--window-size=${width},${height}`,
    '--remote-debugging-port=0',
    `--user-data-dir=${userDataDir}`,
    'about:blank'
  ];

  const proc = spawn(executablePath, args, { stdio: ['ignore', 'ignore', 'pipe'] });
  let session = null;

  try {
    const port = await waitForDebugPort(proc, userDataDir, timeoutMs);
    const wsUrl = await getPageWsUrl(port, timeoutMs);
    session = new CdpSession(wsUrl);
    await session.open(timeoutMs);

    const events = {
      consoleErrors: [],
      pageErrors: [],
      externalRequests: []
    };

    session.on('Runtime.exceptionThrown', (params) => {
      const details = params.exceptionDetails || {};
      events.pageErrors.push(details.text || (details.exception && details.exception.description) || 'Uncaught exception');
    });

    session.on('Runtime.consoleAPICalled', (params) => {
      if (params.type === 'error') {
        const text = (params.args || []).map((a) => a.value ?? a.description ?? a.type).join(' ');
        events.consoleErrors.push(text);
      }
    });

    session.on('Log.entryAdded', (params) => {
      const entry = params.entry || {};
      if (entry.level === 'error') {
        events.consoleErrors.push(entry.text || 'Log error');
      }
    });

    session.on('Network.requestWillBeSent', (params) => {
      const reqUrl = (params.request && params.request.url) || '';
      if (/^(https?|wss?):/i.test(reqUrl)) {
        events.externalRequests.push(reqUrl);
      }
    });

    await session.send('Page.enable');
    await session.send('Runtime.enable');
    await session.send('Log.enable');
    await session.send('Network.enable');

    return await callback({ session, events, executablePath });
  } finally {
    if (session) session.close();
    killProcessTree(proc);
    await removeDirWithRetry(userDataDir);
  }
}

async function navigateFile(session, filePath, timeoutMs = 15000) {
  const fileUrl = pathToFileURL(path.resolve(filePath)).href;
  let onLoad;
  const loaded = new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      session.off('Page.loadEventFired', onLoad);
      reject(new Error(`Load timeout for ${fileUrl}`));
    }, timeoutMs);
    onLoad = () => {
      clearTimeout(timer);
      session.off('Page.loadEventFired', onLoad);
      resolve();
    };
    session.on('Page.loadEventFired', onLoad);
  });
  await session.send('Page.navigate', { url: fileUrl });
  await loaded;
  return fileUrl;
}

module.exports = {
  detectBrowser,
  getBrowserVersion,
  withPage,
  navigateFile
};
