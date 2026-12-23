'use strict';

const assert = require('assert');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const REPO_ROOT = path.resolve(__dirname, '..');
const MCP_DIR = path.join(REPO_ROOT, 'mcp');
const MCP_NODE_MODULES = path.join(MCP_DIR, 'node_modules');
const SERVER_PATH = path.join(MCP_DIR, 'server.js');
const TOOLS_PATH = path.join(MCP_DIR, 'lib', 'tools.js');
const TIMEOUT_MS = 10000;

function createLineReader(stream) {
  let buffer = '';
  const queue = [];
  const waiters = [];
  let ended = false;

  stream.setEncoding('utf8');
  stream.on('data', (chunk) => {
    buffer += chunk;
    let idx;
    while ((idx = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, idx).replace(/\r$/, '');
      buffer = buffer.slice(idx + 1);
      if (!line.trim()) continue;
      if (waiters.length > 0) {
        const resolve = waiters.shift();
        resolve(line);
      } else {
        queue.push(line);
      }
    }
  });

  const finish = () => {
    ended = true;
    while (waiters.length > 0) {
      const resolve = waiters.shift();
      resolve(null);
    }
  };
  stream.on('end', finish);
  stream.on('close', finish);

  return {
    nextLine() {
      if (queue.length > 0) return Promise.resolve(queue.shift());
      if (ended) return Promise.resolve(null);
      return new Promise((resolve) => waiters.push(resolve));
    },
  };
}

async function stopChild(proc) {
  if (!proc) return;
  try {
    if (proc.stdin && !proc.stdin.destroyed) proc.stdin.end();
  } catch {
    // Ignore stdin close errors during teardown
  }
  if (proc.exitCode !== null || proc.signalCode !== null) return;
  proc.kill('SIGTERM');
  await new Promise((resolve) => {
    const timer = setTimeout(() => {
      if (proc.exitCode === null && proc.signalCode === null) {
        proc.kill('SIGKILL');
      }
      resolve();
    }, 1000);
    proc.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

async function runSmoke() {
  if (!fs.existsSync(MCP_NODE_MODULES)) {
    throw new Error(
      `Missing ${path.relative(REPO_ROOT, MCP_NODE_MODULES)}. Install MCP dependencies first:\n` +
      '  cd mcp && npm install   # or: npm ci --prefix mcp'
    );
  }

  const expectedTools = Object.keys(require(TOOLS_PATH)).sort();
  let proc = null;
  let timeoutId = null;

  try {
    const result = await new Promise((resolve, reject) => {
      let settled = false;
      let stderr = '';

      const fail = (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeoutId);
        reject(err);
      };

      const succeed = (val) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeoutId);
        resolve(val);
      };

      timeoutId = setTimeout(() => {
        fail(new Error(`Timed out after ${TIMEOUT_MS}ms waiting for MCP stdio response.${stderr ? `\nServer stderr:\n${stderr}` : ''}`));
      }, TIMEOUT_MS);

      proc = spawn(process.execPath, [SERVER_PATH], {
        cwd: REPO_ROOT,
        stdio: ['pipe', 'pipe', 'pipe'],
      });

      proc.stderr.setEncoding('utf8');
      proc.stderr.on('data', (chunk) => {
        stderr += chunk;
      });

      proc.once('error', (err) => {
        fail(new Error(`Failed to spawn mcp/server.js: ${err.message}`));
      });

      proc.once('exit', (code, signal) => {
        fail(new Error(
          `mcp/server.js exited unexpectedly (code=${code}, signal=${signal}).` +
          (stderr ? `\nServer stderr:\n${stderr}` : '')
        ));
      });

      const reader = createLineReader(proc.stdout);

      const send = (msg) => {
        proc.stdin.write(JSON.stringify(msg) + '\n');
      };

      const readResponse = async (expectedId, label) => {
        while (true) {
          const line = await reader.nextLine();
          if (line === null) {
            throw new Error(`EOF on stdout while waiting for ${label}${stderr ? `\nServer stderr:\n${stderr}` : ''}`);
          }
          let msg;
          try {
            msg = JSON.parse(line);
          } catch (err) {
            throw new Error(`Invalid JSON from mcp/server.js during ${label}: ${line}`);
          }
          if (msg.id === expectedId) {
            if (msg.error) {
              throw new Error(`MCP ${label} returned error: ${JSON.stringify(msg.error)}`);
            }
            return msg.result;
          }
        }
      };

      (async () => {
        send({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: {
            protocolVersion: '2024-11-05',
            capabilities: {},
            clientInfo: { name: 'smoke-mcp', version: '1.0.0' },
          },
        });
        const initRes = await readResponse(1, 'initialize');
        if (!initRes || !initRes.protocolVersion) {
          throw new Error(`Unexpected initialize response: ${JSON.stringify(initRes)}`);
        }

        send({
          jsonrpc: '2.0',
          method: 'notifications/initialized',
        });

        send({
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/list',
          params: {},
        });
        const listRes = await readResponse(2, 'tools/list');
        if (!listRes || !Array.isArray(listRes.tools)) {
          throw new Error(`Unexpected tools/list response: ${JSON.stringify(listRes)}`);
        }

        const actualTools = listRes.tools.map((t) => t.name).sort();
        assert.deepStrictEqual(
          actualTools,
          expectedTools,
          `Registered MCP tools mismatch.\nExpected: ${expectedTools.join(', ')}\nActual:   ${actualTools.join(', ')}`
        );

        succeed(actualTools);
      })().catch(fail);
    });

    console.log(`✓ nhl-stats MCP stdio smoke check passed (${result.length} tools: ${result.join(', ')})`);
  } finally {
    clearTimeout(timeoutId);
    await stopChild(proc);
  }
}

runSmoke().catch((err) => {
  console.error(`✗ MCP smoke check failed: ${err.message}`);
  process.exit(1);
});
