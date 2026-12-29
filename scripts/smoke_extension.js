'use strict';

const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const WebSocket = require('ws');

const EXTENSION_DIR = path.resolve(__dirname, '..', 'yahoo-sync');
const LAUNCH_TIMEOUT_MS = 15000;
const WORKER_TIMEOUT_MS = 10000;
const POPUP_SETTLE_MS = 1000;

function findChromeBinary() {
  if (process.env.CHROME_BIN) {
    if (fs.existsSync(process.env.CHROME_BIN)) {
      return process.env.CHROME_BIN;
    }
    throw new Error(`CHROME_BIN does not exist: ${process.env.CHROME_BIN}`);
  }

  const candidates = process.platform === 'darwin'
    ? [
        '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
        '/Applications/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
        '/Applications/Chromium.app/Contents/MacOS/Chromium',
      ]
    : [
        '/usr/bin/google-chrome',
        '/usr/bin/google-chrome-stable',
        '/usr/bin/chromium',
        '/usr/bin/chromium-browser',
        '/snap/bin/chromium',
      ];

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }

  const pathDirs = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  const names = process.platform === 'win32'
    ? ['chrome.exe', 'msedge.exe']
    : ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser'];

  for (const dir of pathDirs) {
    for (const name of names) {
      const full = path.join(dir, name);
      if (fs.existsSync(full)) {
        return full;
      }
    }
  }

  throw new Error(
    'No Chrome or Chromium binary found. Set CHROME_BIN or install google-chrome / chromium.'
  );
}

function launchBrowser(chromeBin, userDataDir) {
  const args = [
    '--headless=new',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-background-networking',
    '--disable-sync',
    '--enable-unsafe-extension-debugging',
    '--remote-debugging-port=0',
    `--user-data-dir=${userDataDir}`,
  ];
  if (process.platform === 'linux') {
    args.push('--no-sandbox');
  }
  args.push('about:blank');

  const proc = spawn(chromeBin, args, {
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  const wsUrlPromise = new Promise((resolve, reject) => {
    let settled = false;
    let output = '';
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        reject(new Error(`Timed out waiting for DevTools WebSocket URL.\nBrowser output:\n${output}`));
      }
    }, LAUNCH_TIMEOUT_MS);

    function onChunk(chunk) {
      const text = chunk.toString('utf8');
      output += text;
      const match = output.match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (match && !settled) {
        settled = true;
        clearTimeout(timer);
        resolve(match[1]);
      }
    }

    proc.stderr.on('data', onChunk);
    proc.stdout.on('data', onChunk);

    proc.once('error', (err) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        reject(err);
      }
    });

    proc.once('exit', (code, signal) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        reject(new Error(`Browser exited early (code=${code}, signal=${signal}).\nOutput:\n${output}`));
      }
    });
  });

  return { proc, wsUrlPromise };
}

function createCdpClient(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let nextId = 1;
    const pending = new Map();
    const listeners = new Map();

    function on(method, fn) {
      if (!listeners.has(method)) listeners.set(method, new Set());
      listeners.get(method).add(fn);
      return () => listeners.get(method)?.delete(fn);
    }

    function send(method, params = {}, sessionId) {
      return new Promise((res, rej) => {
        const id = nextId++;
        pending.set(id, { res, rej, method });
        const payload = { id, method, params };
        if (sessionId) payload.sessionId = sessionId;
        ws.send(JSON.stringify(payload), (err) => {
          if (err) {
            pending.delete(id);
            rej(err);
          }
        });
      });
    }

    ws.on('open', () => resolve({ ws, send, on }));
    ws.on('error', (err) => {
      for (const { rej } of pending.values()) rej(err);
      pending.clear();
      reject(err);
    });
    ws.on('close', () => {
      for (const { rej, method } of pending.values()) {
        rej(new Error(`WebSocket closed while awaiting ${method}`));
      }
      pending.clear();
    });

    ws.on('message', (raw) => {
      let msg;
      try {
        msg = JSON.parse(raw.toString('utf8'));
      } catch {
        return;
      }
      if (msg.id !== undefined && pending.has(msg.id)) {
        const { res, rej, method } = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) {
          rej(new Error(`CDP ${method} failed: ${msg.error.message} (${msg.error.code})`));
        } else {
          res(msg.result || {});
        }
        return;
      }
      if (msg.method && listeners.has(msg.method)) {
        for (const fn of listeners.get(msg.method)) {
          fn(msg.params || {}, msg.sessionId);
        }
      }
    });
  });
}

function formatException(params) {
  const details = params.exceptionDetails || {};
  const text = details.text || 'Uncaught exception';
  const desc = details.exception && (details.exception.description || details.exception.value);
  return desc ? `${text}: ${desc}` : text;
}

async function waitForServiceWorker(cdp, extId, sessionLabels) {
  const prefix = `chrome-extension://${extId}/`;
  const isMatchingWorker = (info) =>
    info && info.type === 'service_worker' && typeof info.url === 'string' && info.url.startsWith(prefix);

  const attachedSessions = new Set();

  const attachIfWorker = async (info) => {
    if (!isMatchingWorker(info)) return null;
    const { sessionId } = await cdp.send('Target.attachToTarget', {
      targetId: info.targetId,
      flatten: true,
    });
    if (!attachedSessions.has(sessionId)) {
      attachedSessions.add(sessionId);
      sessionLabels.set(sessionId, 'service_worker');
      await cdp.send('Runtime.enable', {}, sessionId);
    }
    return { targetInfo: info, sessionId };
  };

  return new Promise((resolve, reject) => {
    let done = false;
    const timer = setTimeout(() => {
      if (!done) {
        done = true;
        offCreated();
        offChanged();
        reject(new Error(`Timed out waiting for service_worker target for extension ${extId}`));
      }
    }, WORKER_TIMEOUT_MS);

    const finish = (result, err) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      offCreated();
      offChanged();
      if (err) reject(err);
      else resolve(result);
    };

    const handleInfo = (info) => {
      if (!isMatchingWorker(info)) return;
      attachIfWorker(info).then(
        (res) => {
          if (res) finish(res);
        },
        (err) => finish(null, err)
      );
    };

    const offCreated = cdp.on('Target.targetCreated', (params) => handleInfo(params.targetInfo));
    const offChanged = cdp.on('Target.targetInfoChanged', (params) => handleInfo(params.targetInfo));

    cdp.send('Target.getTargets').then(
      ({ targetInfos = [] }) => {
        const existing = targetInfos.find(isMatchingWorker);
        if (existing) {
          handleInfo(existing);
        }
      },
      (err) => finish(null, err)
    );
  });
}

async function stopBrowser(proc, cdp) {
  if (cdp && cdp.ws && cdp.ws.readyState === WebSocket.OPEN) {
    try {
      await Promise.race([
        cdp.send('Browser.close'),
        new Promise((r) => setTimeout(r, 1000)),
      ]);
    } catch {
      // Ignore close errors during teardown
    }
    try {
      cdp.ws.close();
    } catch {
      // Ignore
    }
  }

  if (proc && proc.exitCode === null && proc.signalCode === null) {
    proc.kill('SIGTERM');
    await new Promise((resolve) => {
      const killTimer = setTimeout(() => {
        if (proc.exitCode === null && proc.signalCode === null) {
          proc.kill('SIGKILL');
        }
        resolve();
      }, 2000);
      proc.once('exit', () => {
        clearTimeout(killTimer);
        resolve();
      });
    });
  }
}

async function main() {
  const chromeBin = findChromeBinary();
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hockey-ext-smoke-'));
  let proc = null;
  let cdp = null;

  try {
    const launched = launchBrowser(chromeBin, userDataDir);
    proc = launched.proc;
    const wsUrl = await launched.wsUrlPromise;
    cdp = await createCdpClient(wsUrl);

    const uncaughtErrors = [];
    const sessionLabels = new Map();

    cdp.on('Runtime.exceptionThrown', (params, sessionId) => {
      const label = sessionLabels.get(sessionId) || sessionId || 'browser';
      uncaughtErrors.push(`[${label}] ${formatException(params)}`);
    });

    cdp.on('Runtime.consoleAPICalled', (params, sessionId) => {
      if (params.type !== 'error') return;
      const label = sessionLabels.get(sessionId) || sessionId || 'browser';
      const args = (params.args || [])
        .map((a) => a.value ?? a.description ?? a.type)
        .join(' ');
      uncaughtErrors.push(`[${label}] console.error: ${args}`);
    });

    await cdp.send('Target.setDiscoverTargets', { discover: true });

    const loadRes = await cdp.send('Extensions.loadUnpacked', { path: EXTENSION_DIR });
    const extId = loadRes && loadRes.id;
    if (!extId) {
      throw new Error('Extensions.loadUnpacked did not return an extension id');
    }
    console.log(`✓ Loaded unpacked extension (${extId}) from ${EXTENSION_DIR}`);

    const sw = await waitForServiceWorker(cdp, extId, sessionLabels);
    console.log(`✓ Service worker registered and attached (${sw.targetInfo.url})`);

    const popupUrl = `chrome-extension://${extId}/popup.html`;
    const { targetId: popupTargetId } = await cdp.send('Target.createTarget', { url: popupUrl });
    const { sessionId: popupSessionId } = await cdp.send('Target.attachToTarget', {
      targetId: popupTargetId,
      flatten: true,
    });
    sessionLabels.set(popupSessionId, 'popup.html');
    await cdp.send('Runtime.enable', {}, popupSessionId);

    await new Promise((r) => setTimeout(r, POPUP_SETTLE_MS));

    const evalRes = await cdp.send(
      'Runtime.evaluate',
      {
        expression: `({
          readyState: document.readyState,
          title: document.title,
          hasStatusPill: Boolean(document.getElementById('status-pill')),
          statusText: document.getElementById('status-text')?.textContent || ''
        })`,
        returnByValue: true,
      },
      popupSessionId
    );

    if (evalRes.exceptionDetails) {
      uncaughtErrors.push(`[popup.html] ${formatException(evalRes)}`);
    }

    const popupInfo = evalRes.result && evalRes.result.value;
    if (!popupInfo || popupInfo.readyState !== 'complete' || !popupInfo.hasStatusPill) {
      throw new Error(`Popup failed to render expected DOM: ${JSON.stringify(popupInfo)}`);
    }
    const statusText = typeof popupInfo.statusText === 'string' ? popupInfo.statusText.trim() : '';
    if (!statusText || statusText === 'Checking...') {
      throw new Error(`Popup script did not update #status-text: ${JSON.stringify(popupInfo)}`);
    }
    console.log(`✓ Opened popup.html (${popupInfo.title}, status="${popupInfo.statusText}")`);

    if (uncaughtErrors.length > 0) {
      throw new Error(`Uncaught extension errors detected:\n${uncaughtErrors.join('\n')}`);
    }

    console.log('✓ Extension smoke check passed with zero uncaught exceptions');
  } finally {
    await stopBrowser(proc, cdp);
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(`✗ Extension smoke check failed: ${err.message}`);
  process.exit(1);
});
