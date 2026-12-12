import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const distDir = path.join(ROOT, 'dist');
const stageDir = path.join(distDir, 'stage', pkg.name);
const zipPath = path.join(distDir, `${pkg.name}-v${pkg.version}.zip`);

fs.rmSync(stageDir, { recursive: true, force: true });
fs.rmSync(zipPath, { force: true });
fs.mkdirSync(stageDir, { recursive: true });

for (const item of ['plugin.json', 'package.json', 'README.md', 'LICENSE', 'install.sh', 'install.ps1', 'install.bat', 'assets', 'client', 'sidecars']) {
  const src = path.join(ROOT, item);
  if (fs.existsSync(src)) fs.cpSync(src, path.join(stageDir, item), { recursive: true });
}

execFileSync('zip', ['-qr', zipPath, pkg.name], { cwd: path.join(distDir, 'stage') });
fs.rmSync(path.join(distDir, 'stage'), { recursive: true, force: true });
console.log(`Built plugin archive: ${zipPath}`);
