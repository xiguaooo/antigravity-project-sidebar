import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const TARGET = path.join(os.homedir(), '.gemini', 'config', 'plugins', 'antigravity-project-sidebar');

const INCLUDE = ['plugin.json', 'package.json', 'README.md', 'LICENSE', 'assets', 'client', 'sidecars'];

fs.mkdirSync(TARGET, { recursive: true });
for (const item of INCLUDE) {
  const src = path.join(ROOT, item);
  const dst = path.join(TARGET, item);
  if (!fs.existsSync(src)) continue;
  fs.cpSync(src, dst, { recursive: true, force: true });
}

console.log(`Installed antigravity-project-sidebar to: ${TARGET}`);
