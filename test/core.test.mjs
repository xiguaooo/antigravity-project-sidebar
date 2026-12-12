import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { compactZhTitle, truncateByWidth } from '../sidecars/daemon/rpc-handler.mjs';
import { normalizePartitionsData } from '../sidecars/daemon/store.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('compactZhTitle strips verbose prefixes/suffixes and limits width', () => {
  assert.equal(compactZhTitle('关于侧边栏按项目分类的功能开发。'), '侧边栏按项目分类的');
  assert.equal(compactZhTitle('关于如何在侧边栏按项目分类的讨论。'), '如何在侧边栏按项目分类');
  const long = compactZhTitle('排查并修复一个非常长的对话标题用于验证最大宽度截断逻辑是否正常生效');
  assert.ok(long.endsWith('…'));
  assert.ok(long.length <= 16);
  assert.equal(truncateByWidth('短标题', 26), '短标题');
});

test('normalizePartitionsData guards prototype keys and validates fields', () => {
  const normalized = normalizePartitionsData({
    partitions: [
      { id: 'p1', name: 'Work', collapsed: false, color: 'blue' },
      { id: 'p2', name: 'InvalidColor', collapsed: true, color: 'neon' },
    ],
    projectToPartition: {
      __proto__: 'p1',
      projA: 'p1',
      projB: 'missing-part',
    },
    convAliases: { c1: '简短标题' },
    convToProject: { c1: 'projA' },
    pinnedConvs: { c1: true, c2: false },
  });

  assert.equal(normalized.partitions.length, 2);
  assert.equal(normalized.partitions[0].color, 'blue');
  assert.equal('color' in normalized.partitions[1], false);
  assert.equal(normalized.projectToPartition.projA, 'p1');
  assert.equal('projB' in normalized.projectToPartition, false);
  assert.equal(Object.getPrototypeOf(normalized.projectToPartition), null);
  assert.equal(normalized.convAliases.c1, '简短标题');
  assert.equal(normalized.convToProject.c1, 'projA');
  assert.equal(normalized.pinnedConvs.c1, true);
  assert.equal('c2' in normalized.pinnedConvs, false);
});

test('all client and daemon scripts pass node --check', () => {
  for (const rel of [
    'client/partitions-ui.js',
    'client/partitions-host.js',
    'client/partitions-client.js',
    'sidecars/daemon/main.mjs',
    'sidecars/daemon/rpc-handler.mjs',
    'sidecars/daemon/store.mjs',
  ]) {
    execFileSync(process.execPath, ['--check', path.join(ROOT, rel)]);
  }
});
