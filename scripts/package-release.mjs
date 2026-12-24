#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROOT_DIR = path.resolve(import.meta.dirname, '..');

function parseFlags(args) {
  const flags = {};
  for (let i = 0; i < args.length; i += 1) {
    const token = args[i];
    if (token.startsWith('--')) {
      const key = token.slice(2);
      const next = args[i + 1];
      if (!next || next.startsWith('--')) {
        flags[key] = true;
      } else {
        flags[key] = next;
        i += 1;
      }
    }
  }
  return flags;
}

function runCmd(cmd, args, cwd = ROOT_DIR) {
  return execFileSync(cmd, args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function copyIntoStage(stageDir, relSrc, relDest = relSrc) {
  const src = path.join(ROOT_DIR, relSrc);
  if (!fs.existsSync(src)) {
    throw new Error(`Required release file/directory not found: ${relSrc}`);
  }
  const dest = path.join(stageDir, relDest);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.cpSync(src, dest, { recursive: true });
}

function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  hash.update(fs.readFileSync(filePath));
  return hash.digest('hex');
}

function main() {
  const flags = parseFlags(process.argv.slice(2));
  const rootPkg = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'package.json'), 'utf8'));

  const version = typeof flags.version === 'string' ? flags.version : rootPkg.version;
  const tag = typeof flags.tag === 'string' ? flags.tag : `v${version}`;
  const outDir = path.resolve(ROOT_DIR, typeof flags['out-dir'] === 'string' ? flags['out-dir'] : 'dist/release');

  let commitSha = typeof flags.sha === 'string' ? flags.sha : '';
  if (!commitSha) {
    try {
      commitSha = runCmd('git', ['rev-parse', 'HEAD']);
    } catch {
      commitSha = 'unknown';
    }
  }

  // Ensure the web PWA build output exists before packaging
  const webDistIndex = path.join(ROOT_DIR, 'apps/web/dist/index.html');
  const webDistSw = path.join(ROOT_DIR, 'apps/web/dist/sw.js');
  if (!fs.existsSync(webDistIndex) || !fs.existsSync(webDistSw)) {
    throw new Error(
      'Missing built web assets in apps/web/dist (expected index.html and sw.js). Run the web build first.'
    );
  }

  fs.mkdirSync(outDir, { recursive: true });

  const bundleName = `opencode-studio-${tag}`;
  const tarballName = `${bundleName}.tar.gz`;
  const tarballPath = path.join(outDir, tarballName);

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'opencode-studio-pkg-'));
  const stageDir = path.join(tmpRoot, bundleName);
  fs.mkdirSync(stageDir, { recursive: true });

  try {
    // Root metadata and lockfiles
    for (const file of [
      'package.json',
      'bun.lock',
      'package-lock.json',
      'tsconfig.base.json',
      'LICENSE',
      'README.md',
      '.env.example',
    ]) {
      copyIntoStage(stageDir, file);
    }

    // Shared workspace
    copyIntoStage(stageDir, 'packages/shared/package.json');
    copyIntoStage(stageDir, 'packages/shared/tsconfig.json');
    copyIntoStage(stageDir, 'packages/shared/src');

    // Server workspace (runtime source only, excluding tests/data)
    copyIntoStage(stageDir, 'apps/server/package.json');
    copyIntoStage(stageDir, 'apps/server/tsconfig.json');
    copyIntoStage(stageDir, 'apps/server/src');

    // Pre-built Web PWA assets + workspace manifest for lockfile integrity
    copyIntoStage(stageDir, 'apps/web/package.json');
    copyIntoStage(stageDir, 'apps/web/dist');

    // Linux host deploy templates
    copyIntoStage(stageDir, 'deploy');

    const buildInfo = {
      name: rootPkg.name,
      version,
      tag,
      commitSha,
      builtAt: new Date().toISOString(),
      tarball: tarballName,
      runtime: typeof globalThis.Bun !== 'undefined' ? `bun ${globalThis.Bun.version}` : `node ${process.versions.node}`,
    };

    const buildInfoJson = `${JSON.stringify(buildInfo, null, 2)}\n`;
    fs.writeFileSync(path.join(stageDir, 'build-info.json'), buildInfoJson, 'utf8');

    // Build tarball
    if (fs.existsSync(tarballPath)) {
      fs.rmSync(tarballPath, { force: true });
    }
    execFileSync('tar', ['-czf', tarballPath, '-C', tmpRoot, bundleName], {
      stdio: 'inherit',
    });

    const sha256 = sha256File(tarballPath);
    const sizeBytes = fs.statSync(tarballPath).size;

    const finalBuildInfo = {
      ...buildInfo,
      sha256,
      sizeBytes,
    };

    fs.writeFileSync(path.join(outDir, 'build-info.json'), `${JSON.stringify(finalBuildInfo, null, 2)}\n`, 'utf8');
    fs.writeFileSync(path.join(outDir, 'SHA256SUMS.txt'), `${sha256}  ${tarballName}\n`, 'utf8');

    console.log(`Packaged ${tarballPath} (${(sizeBytes / 1024).toFixed(1)} KiB)`);
    console.log(`SHA-256: ${sha256}`);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

try {
  main();
} catch (err) {
  console.error(`[package-release] ERROR: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
}
