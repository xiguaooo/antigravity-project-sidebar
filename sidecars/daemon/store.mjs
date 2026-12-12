import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const hasOwn = Object.prototype.hasOwnProperty;
const emptyMap = () => Object.create(null);

export function getDefaultStorePath() {
  return path.join(
    os.homedir(),
    '.gemini',
    'antigravity',
    'sidecar_data',
    'antigravity-project-sidebar',
    'partitions.json'
  );
}

export function normalizePartitionsData(raw) {
  const def = {
    version: 1,
    partitions: [],
    projectToPartition: emptyMap(),
    expandedProjects: emptyMap(),
    convAliases: emptyMap(),
    convToProject: emptyMap(),
    pinnedConvs: emptyMap(),
  };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return def;

  const partitions = [];
  const seenIds = new Set();
  if (Array.isArray(raw.partitions)) {
    for (const p of raw.partitions) {
      if (partitions.length >= 100) break;
      if (!p || typeof p !== 'object') continue;
      const id = typeof p.id === 'string' ? p.id.trim().slice(0, 80) : '';
      const name = typeof p.name === 'string' ? p.name.trim().slice(0, 60) : '';
      if (!id || !name || seenIds.has(id)) continue;
      seenIds.add(id);
      const color =
        typeof p.color === 'string' && /^(?:blue|emerald|amber|rose|violet)$/.test(p.color)
          ? p.color
          : '';
      partitions.push(
        color
          ? { id, name, collapsed: Boolean(p.collapsed), color }
          : { id, name, collapsed: Boolean(p.collapsed) }
      );
    }
  }

  const copyStringMap = (src, maxEntries, maxValLen, validator = null) => {
    const out = emptyMap();
    if (!src || typeof src !== 'object' || Array.isArray(src)) return out;
    let count = 0;
    for (const k of Object.keys(src)) {
      if (count >= maxEntries) break;
      if (!hasOwn.call(src, k)) continue;
      const key = typeof k === 'string' ? k.trim().slice(0, 128) : '';
      const val = typeof src[k] === 'string' ? src[k].trim().slice(0, maxValLen) : '';
      if (!key || !val || FORBIDDEN_KEYS.has(key)) continue;
      if (validator && !validator(val)) continue;
      if (!hasOwn.call(out, key)) count += 1;
      out[key] = val;
    }
    return out;
  };

  const copyBoolMap = (src, maxEntries) => {
    const out = emptyMap();
    if (!src || typeof src !== 'object' || Array.isArray(src)) return out;
    let count = 0;
    for (const k of Object.keys(src)) {
      if (count >= maxEntries) break;
      if (!hasOwn.call(src, k)) continue;
      const key = typeof k === 'string' ? k.trim().slice(0, 128) : '';
      if (!key || FORBIDDEN_KEYS.has(key) || !src[k]) continue;
      if (!hasOwn.call(out, key)) count += 1;
      out[key] = true;
    }
    return out;
  };

  return {
    version: 1,
    partitions,
    projectToPartition: copyStringMap(raw.projectToPartition, 500, 80, (v) => seenIds.has(v)),
    expandedProjects: copyBoolMap(raw.expandedProjects, 500),
    convAliases: copyStringMap(raw.convAliases, 800, 60),
    convToProject: copyStringMap(raw.convToProject, 800, 128, (v) => !FORBIDDEN_KEYS.has(v)),
    pinnedConvs: copyBoolMap(raw.pinnedConvs, 500),
  };
}

export function readPartitionsData(filePath = getDefaultStorePath()) {
  const resolved = path.resolve(filePath);
  try {
    if (!fs.existsSync(resolved)) return { exists: false, data: normalizePartitionsData(null) };
    const st = fs.lstatSync(resolved);
    if (st.isSymbolicLink() || !st.isFile() || st.size > 512 * 1024) {
      return { exists: false, data: normalizePartitionsData(null) };
    }
    const parsed = JSON.parse(fs.readFileSync(resolved, 'utf8'));
    return { exists: true, data: normalizePartitionsData(parsed) };
  } catch {
    return { exists: false, data: normalizePartitionsData(null) };
  }
}

export function writePartitionsData(rawData, filePath = getDefaultStorePath()) {
  const normalized = normalizePartitionsData(rawData);
  const resolved = path.resolve(filePath);
  const dir = path.dirname(resolved);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmpPath = `${resolved}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmpPath, JSON.stringify(normalized, null, 2) + '\n', { mode: 0o600 });
  fs.renameSync(tmpPath, resolved);
  return normalized;
}
