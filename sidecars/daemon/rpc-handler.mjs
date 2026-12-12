import { readPartitionsData, writePartitionsData } from './store.mjs';

const TITLE_CACHE_MAX = 800;
const titleCache = new Map();
const titleInflight = new Map();

export function getTitleWidth(str) {
  let w = 0;
  for (const ch of String(str || '')) {
    w += (ch.codePointAt(0) || 0) > 0xff ? 2 : 1;
  }
  return w;
}

export function truncateByWidth(str, maxWidth = 26) {
  const s = String(str || '').trim();
  if (!s || getTitleWidth(s) <= maxWidth) return s;
  let w = 0;
  let out = '';
  for (const ch of s) {
    const cw = (ch.codePointAt(0) || 0) > 0xff ? 2 : 1;
    if (w + cw > maxWidth - 2) break;
    out += ch;
    w += cw;
  }
  return out.replace(/[\s\-_:,，、.。]+$/, '') + '…';
}

export function compactZhTitle(rawZh, maxWidth = 26) {
  let s = String(rawZh || '').replace(/[\r\n]+/g, ' ').replace(/\s{2,}/g, ' ').trim();
  if (!s) return '';
  s = s.replace(/^["'「『“]+|["'」』”]+$/g, '').replace(/[。；;，,]+$/g, '').trim();
  const strippedPrefix = s.replace(/^(?:请帮我|帮我|关于|如何|进行|实现一个|排查并修复|修复关于|探讨|讨论)\s*/, '').trim();
  if (getTitleWidth(strippedPrefix) >= 10) s = strippedPrefix;
  const strippedSuffix = s.replace(/(?:的相关问题|的问题|的讨论|的实现|功能开发|的修复|问题排查)$/, '').trim();
  if (getTitleWidth(strippedSuffix) >= 10) s = strippedSuffix;
  return truncateByWidth(s, maxWidth);
}

async function fetchGtxTranslate(text, targetLang = 'zh-CN') {
  const tl = targetLang === 'zh-TW' ? 'zh-TW' : 'zh-CN';
  const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=${encodeURIComponent(tl)}&dt=t&q=${encodeURIComponent(text)}`;
  const ac = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = ac ? setTimeout(() => { try { ac.abort(); } catch {} }, 6000) : 0;
  try {
    const res = await fetch(url, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      ...(ac ? { signal: ac.signal } : {}),
    });
    if (!res.ok) throw new Error(`GTX HTTP ${res.status}`);
    const json = await res.json();
    if (!Array.isArray(json) || !Array.isArray(json[0])) return '';
    return json[0].map((seg) => (Array.isArray(seg) && typeof seg[0] === 'string' ? seg[0] : '')).join('');
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function setCache(key, val) {
  if (titleCache.size >= TITLE_CACHE_MAX) {
    const oldest = titleCache.keys().next().value;
    if (oldest !== undefined) titleCache.delete(oldest);
  }
  titleCache.set(key, val);
}

export async function translateTitlesBatch(titles, targetLang = 'zh-CN') {
  const tl = targetLang === 'zh-TW' ? 'zh-TW' : 'zh-CN';
  const out = Object.create(null);
  const pending = [];
  for (const raw of titles) {
    const orig = typeof raw === 'string' ? raw.trim().slice(0, 240) : '';
    if (!orig) continue;
    const key = `${tl}\0${orig}`;
    if (titleCache.has(key)) {
      out[orig] = titleCache.get(key);
      continue;
    }
    if (!pending.includes(orig)) pending.push(orig);
  }
  if (pending.length === 0) return out;

  const CHUNK_SIZE = 15;
  for (let i = 0; i < pending.length; i += CHUNK_SIZE) {
    const chunk = pending.slice(i, i + CHUNK_SIZE);
    const batchKey = `${tl}\0${chunk.join('\n')}`;
    let task = titleInflight.get(batchKey);
    if (!task) {
      task = (async () => {
        const map = Object.create(null);
        try {
          const joined = chunk.map((t) => t.replace(/[\r\n]+/g, ' ')).join('\n');
          const translated = await fetchGtxTranslate(joined, tl);
          const lines = translated ? translated.split(/\r?\n/) : [];
          if (lines.length === chunk.length) {
            for (let k = 0; k < chunk.length; k++) {
              const fullZh = String(lines[k] || '').trim() || chunk[k];
              map[chunk[k]] = { zh: compactZhTitle(fullZh) || compactZhTitle(chunk[k]), fullZh };
            }
            return map;
          }
        } catch {}
        await Promise.allSettled(
          chunk.map(async (orig) => {
            try {
              const fullZh = (await fetchGtxTranslate(orig, tl)) || orig;
              map[orig] = { zh: compactZhTitle(fullZh) || compactZhTitle(orig), fullZh };
            } catch {
              map[orig] = { zh: compactZhTitle(orig), fullZh: orig };
            }
          })
        );
        return map;
      })();
      titleInflight.set(batchKey, task);
      task.finally(() => {
        if (titleInflight.get(batchKey) === task) titleInflight.delete(batchKey);
      });
    }
    const chunkRes = await task;
    for (const orig of chunk) {
      const rec = chunkRes && chunkRes[orig];
      if (rec && rec.zh) {
        setCache(`${tl}\0${orig}`, rec);
        out[orig] = rec;
      }
    }
  }
  return out;
}

export async function handleSidebarRpc(payload, { evalTarget, broadcastAll } = {}) {
  let parsed;
  try {
    parsed = JSON.parse(payload);
  } catch {
    return;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return;
  const action = typeof parsed.action === 'string' ? parsed.action.trim() : '';

  if (action === 'load') {
    const res = readPartitionsData();
    const expr = `(() => { try { (window.__agPrismProjectPartitions || globalThis.__agPrismProjectPartitions)?.applyPersistedState?.(${JSON.stringify(res.data)}, ${Boolean(res.exists)}); } catch {} })()`;
    if (typeof evalTarget === 'function') await evalTarget(expr);
    return;
  }

  if (action === 'save') {
    const saved = writePartitionsData(parsed.data);
    const expr = `(() => { try { (window.__agPrismProjectPartitions || globalThis.__agPrismProjectPartitions)?.applyPersistedState?.(${JSON.stringify(saved)}, true); } catch {} })()`;
    if (typeof broadcastAll === 'function') await broadcastAll(expr);
    return;
  }

  if (action === 'translate-titles') {
    const titles = Array.isArray(parsed.titles) ? parsed.titles.slice(0, 40) : [];
    const targetLang = parsed.lang === 'zh-TW' ? 'zh-TW' : 'zh-CN';
    const translations = await translateTitlesBatch(titles, targetLang);
    if (Object.keys(translations).length > 0 && typeof evalTarget === 'function') {
      const expr = `(() => { try { (window.__agPrismProjectPartitions || globalThis.__agPrismProjectPartitions)?.applyTranslatedTitles?.(${JSON.stringify(translations)}); } catch {} })()`;
      await evalTarget(expr);
    }
  }
}
