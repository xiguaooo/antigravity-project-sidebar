#!/usr/bin/env node
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { handleSidebarRpc } from './rpc-handler.mjs';
import { readPartitionsData } from './store.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PLUGIN_ROOT = path.resolve(__dirname, '..', '..');
const BINDING_NAME = '__agProjectSidebarCall';
const POLL_INTERVAL_MS = 2500;

function getActivePortCandidates() {
  const home = os.homedir();
  const appData = process.env.APPDATA || path.join(home, 'AppData', 'Roaming');
  return [
    path.join(home, '.gemini', 'antigravity', 'DevToolsActivePort'),
    path.join(home, 'Library', 'Application Support', 'Antigravity', 'DevToolsActivePort'),
    path.join(home, '.config', 'Antigravity', 'DevToolsActivePort'),
    path.join(appData, 'Antigravity', 'DevToolsActivePort'),
  ];
}

function discoverCdpPort() {
  for (const p of getActivePortCandidates()) {
    try {
      if (!fs.existsSync(p)) continue;
      const lines = fs.readFileSync(p, 'utf8').trim().split(/\r?\n/);
      const port = Number(lines[0]);
      if (Number.isInteger(port) && port > 0 && port < 65536) return port;
    } catch {}
  }
  return 0;
}

function buildClientBundle() {
  const files = ['partitions-ui.js', 'partitions-host.js', 'partitions-client.js'];
  const src = files
    .map((f) => fs.readFileSync(path.join(PLUGIN_ROOT, 'client', f), 'utf8'))
    .join(';\n');
  const codeHash = crypto.createHash('sha256').update(src).digest('hex').slice(0, 12);
  return { src, codeHash };
}

function buildInjectExpression(bundle) {
  const persisted = readPartitionsData();
  const bootCfg = { projectPartitions: 'on', language: 'auto' };
  return `(() => {
    try {
      const targetHash = ${JSON.stringify(bundle.codeHash)};
      const existing = window.__agPrismProjectPartitions || globalThis.__agPrismProjectPartitions;
      if (existing && existing.__prismCodeHash === targetHash && existing.getStatus?.()?.status !== 'destroyed') {
        return { ok: true, reused: true };
      }
      if (existing && typeof existing.destroy === 'function') {
        try { existing.destroy(); } catch {}
      }
      ${bundle.src};
      const factory = window.__agPrismProjectPartitionsFactory || globalThis.__agPrismProjectPartitionsFactory;
      if (factory && typeof factory.mountProjectPartitions === 'function') {
        const mounted = factory.mountProjectPartitions({
          root: window,
          doc: document,
          config: ${JSON.stringify(bootCfg)},
          initialState: ${JSON.stringify(persisted.exists ? persisted.data : null)},
          hasPersistedState: ${persisted.exists ? 'true' : 'false'},
          persistBinding: ${JSON.stringify(BINDING_NAME)},
        });
        if (mounted && typeof mounted === 'object') {
          mounted.__prismCodeHash = targetHash;
          window.__agPrismProjectPartitions = mounted;
          globalThis.__agPrismProjectPartitions = mounted;
        }
      }
      return { ok: true, status: 'mounted', codeHash: targetHash };
    } catch (err) {
      return { ok: false, error: String(err?.message || err) };
    }
  })()`;
}

class CdpTargetSession {
  constructor(target, bundle, onClose) {
    this.target = target;
    this.bundle = bundle;
    this.onClose = onClose;
    this.ws = null;
    this.nextId = 1;
    this.pending = new Map();
    this.closed = false;
  }

  async connect() {
    if (!this.target.webSocketDebuggerUrl) return;
    await new Promise((resolve, reject) => {
      const ws = new WebSocket(this.target.webSocketDebuggerUrl);
      this.ws = ws;
      ws.addEventListener('open', () => resolve(), { once: true });
      ws.addEventListener('error', (e) => reject(e?.error || new Error('WS error')), { once: true });
      ws.addEventListener('close', () => {
        this.closed = true;
        for (const p of this.pending.values()) p.reject(new Error('WS closed'));
        this.pending.clear();
        this.onClose?.(this.target.id);
      });
      ws.addEventListener('message', (ev) => this.handleMessage(ev.data));
    });

    await this.send('Runtime.enable');
    await this.send('Page.enable');
    await this.send('Runtime.addBinding', { name: BINDING_NAME });
    await this.inject();
  }

  send(method, params = {}) {
    if (!this.ws || this.closed) return Promise.reject(new Error('Session closed'));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP timeout: ${method}`));
      }, 6000);
      this.pending.set(id, {
        resolve: (v) => { clearTimeout(timer); resolve(v); },
        reject: (e) => { clearTimeout(timer); reject(e); },
      });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async evalExpr(expression) {
    if (this.closed) return;
    try {
      await this.send('Runtime.evaluate', { expression, returnByValue: true });
    } catch {}
  }

  async inject() {
    await this.evalExpr(buildInjectExpression(this.bundle));
  }

  handleMessage(raw) {
    let msg;
    try { msg = JSON.parse(String(raw)); } catch { return; }
    if (msg.id && this.pending.has(msg.id)) {
      const { resolve, reject } = this.pending.get(msg.id);
      this.pending.delete(msg.id);
      if (msg.error) reject(new Error(msg.error.message || 'CDP error'));
      else resolve(msg.result);
      return;
    }
    if (msg.method === 'Page.frameNavigated' && !msg.params?.frame?.parentId) {
      setTimeout(() => { if (!this.closed) void this.inject(); }, 400);
    } else if (msg.method === 'Runtime.bindingCalled' && msg.params?.name === BINDING_NAME) {
      void handleSidebarRpc(msg.params.payload, {
        evalTarget: (expr) => this.evalExpr(expr),
        broadcastAll: (expr) => broadcastEval(expr),
      });
    }
  }

  async teardown() {
    await this.evalExpr('(() => { try { window.__agPrismProjectPartitions?.destroy?.(); } catch {} })()');
    try { this.ws?.close(); } catch {}
    this.closed = true;
  }
}

const sessions = new Map();
let cachedBundle = buildClientBundle();

async function broadcastEval(expr) {
  await Promise.allSettled(Array.from(sessions.values()).map((s) => s.evalExpr(expr)));
}

async function scanTargets() {
  const port = discoverCdpPort();
  if (!port) return;
  let list = [];
  try {
    const res = await fetch(`http://127.0.0.1:${port}/json/list`);
    if (res.ok) list = await res.json();
  } catch {
    return;
  }
  if (!Array.isArray(list)) return;

  for (const t of list) {
    if (!t || t.type !== 'page' || !t.webSocketDebuggerUrl) continue;
    const url = String(t.url || '');
    const title = String(t.title || '');
    if (!/antigravity/i.test(title) && !url.includes('index.html')) continue;
    if (sessions.has(t.id)) continue;
    const sess = new CdpTargetSession(t, cachedBundle, (id) => sessions.delete(id));
    sessions.set(t.id, sess);
    sess.connect().catch(() => sessions.delete(t.id));
  }
}

let timer = null;
async function shutdown() {
  if (timer) { clearInterval(timer); timer = null; }
  await Promise.allSettled(Array.from(sessions.values()).map((s) => s.teardown()));
  process.exit(0);
}

process.on('SIGINT', () => { void shutdown(); });
process.on('SIGTERM', () => { void shutdown(); });

void scanTargets();
timer = setInterval(() => { void scanTargets(); }, POLL_INTERVAL_MS);
