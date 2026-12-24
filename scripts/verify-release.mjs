#!/usr/bin/env node
import { execFileSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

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

function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  hash.update(fs.readFileSync(filePath));
  return hash.digest('hex');
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (!addr || typeof addr === 'string') {
        srv.close();
        reject(new Error('Failed to allocate ephemeral port'));
        return;
      }
      const { port } = addr;
      srv.close(() => resolve(port));
    });
  });
}

async function waitForHealth(baseUrl, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  let lastErr = 'no response';
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${baseUrl}/api/health`);
      if (res.ok) {
        return await res.json();
      }
      lastErr = `HTTP ${res.status}`;
    } catch (err) {
      lastErr = err instanceof Error ? err.message : String(err);
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`Timed out waiting for ${baseUrl}/api/health (${lastErr})`);
}

async function smokeTestServer(extractedDir) {
  const isBun = typeof globalThis.Bun !== 'undefined';

  if (isBun) {
    execFileSync('bun', ['install', '--frozen-lockfile', '--production'], {
      cwd: extractedDir,
      stdio: 'inherit',
    });
  } else {
    execFileSync('npm', ['ci', '--omit=dev'], {
      cwd: extractedDir,
      stdio: 'inherit',
    });
  }

  const port = await getFreePort();
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'opencode-studio-smoke-data-'));

  const cmd = isBun ? 'bun' : 'node';
  const args = isBun
    ? ['run', 'apps/server/src/index.ts']
    : ['--experimental-strip-types', 'apps/server/src/index.ts'];

  const child = spawn(cmd, args, {
    cwd: extractedDir,
    env: {
      ...process.env,
      HOST: '127.0.0.1',
      PORT: String(port),
      STUDIO_DATA_DIR: dataDir,
      REQUIRE_TAILSCALE_AUTH: 'false',
      LOCAL_OPENCODE_URL: 'http://127.0.0.1:49999',
      GITHUB_TOKEN: '',
      GH_TOKEN: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let logs = '';
  child.stdout.on('data', (chunk) => {
    logs += chunk.toString();
  });
  child.stderr.on('data', (chunk) => {
    logs += chunk.toString();
  });

  try {
    const baseUrl = `http://127.0.0.1:${port}`;
    const health = await waitForHealth(baseUrl);
    if (!health || health.ok !== true || health.service !== 'opencode-studio') {
      throw new Error(`Unexpected /api/health payload: ${JSON.stringify(health)}`);
    }

    const htmlRes = await fetch(`${baseUrl}/`);
    const html = await htmlRes.text();
    if (!htmlRes.ok || !html.includes('<title>') || !htmlRes.headers.get('content-type')?.includes('text/html')) {
      throw new Error(`Root PWA check failed: HTTP ${htmlRes.status}`);
    }

    const manifestRes = await fetch(`${baseUrl}/manifest.webmanifest`);
    if (!manifestRes.ok) {
      throw new Error(`PWA manifest check failed: HTTP ${manifestRes.status}`);
    }

    const swRes = await fetch(`${baseUrl}/sw.js`);
    if (!swRes.ok) {
      throw new Error(`Service worker check failed: HTTP ${swRes.status}`);
    }

    console.log(`Smoke test passed on ${baseUrl} (runtime=${health.runtime})`);
  } catch (err) {
    console.error('Server output during smoke test:\n' + logs);
    throw err;
  } finally {
    child.kill('SIGTERM');
    await new Promise((resolve) => {
      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        resolve();
      }, 3000);
      child.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
    });
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
}

async function main() {
  const flags = parseFlags(process.argv.slice(2));
  const dir = path.resolve(process.cwd(), typeof flags.dir === 'string' ? flags.dir : 'dist/release');
  const skipSmoke = Boolean(flags['skip-smoke']);

  const buildInfoPath = path.join(dir, 'build-info.json');
  const checksumPath = path.join(dir, 'SHA256SUMS.txt');

  if (!fs.existsSync(buildInfoPath)) {
    throw new Error(`Missing build-info.json in ${dir}`);
  }
  if (!fs.existsSync(checksumPath)) {
    throw new Error(`Missing SHA256SUMS.txt in ${dir}`);
  }

  const buildInfo = JSON.parse(fs.readFileSync(buildInfoPath, 'utf8'));
  const tarballPath = path.join(dir, buildInfo.tarball);
  if (!fs.existsSync(tarballPath)) {
    throw new Error(`Missing tarball ${buildInfo.tarball} in ${dir}`);
  }

  if (typeof flags['expected-version'] === 'string' && buildInfo.version !== flags['expected-version']) {
    throw new Error(`build-info.json version (${buildInfo.version}) != expected (${flags['expected-version']})`);
  }
  if (typeof flags['expected-sha'] === 'string' && buildInfo.commitSha !== flags['expected-sha']) {
    throw new Error(`build-info.json commitSha (${buildInfo.commitSha}) != expected (${flags['expected-sha']})`);
  }
  if (typeof flags['expected-tag'] === 'string' && buildInfo.tag !== flags['expected-tag']) {
    throw new Error(`build-info.json tag (${buildInfo.tag}) != expected (${flags['expected-tag']})`);
  }

  const actualSha256 = sha256File(tarballPath);
  if (buildInfo.sha256 !== actualSha256) {
    throw new Error(`Tarball SHA-256 mismatch vs build-info.json (${actualSha256} != ${buildInfo.sha256})`);
  }

  const checksumLine = fs.readFileSync(checksumPath, 'utf8').trim();
  const expectedLine = `${actualSha256}  ${buildInfo.tarball}`;
  if (checksumLine !== expectedLine) {
    throw new Error(`SHA256SUMS.txt mismatch: got "${checksumLine}", expected "${expectedLine}"`);
  }
  console.log(`Checksum verified: ${buildInfo.tarball} (${actualSha256})`);

  const extractTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'opencode-studio-verify-'));
  try {
    execFileSync('tar', ['-xzf', tarballPath, '-C', extractTmp], { stdio: 'inherit' });
    const extractedDir = path.join(extractTmp, `opencode-studio-${buildInfo.tag}`);
    if (!fs.existsSync(extractedDir)) {
      throw new Error(`Expected top-level directory opencode-studio-${buildInfo.tag} inside tarball`);
    }

    const requiredFiles = [
      'package.json',
      'bun.lock',
      'package-lock.json',
      'build-info.json',
      'packages/shared/src/index.ts',
      'apps/server/src/index.ts',
      'apps/web/dist/index.html',
      'apps/web/dist/manifest.webmanifest',
      'apps/web/dist/sw.js',
      'deploy/install-linux.sh',
      'deploy/opencode-studio.service',
    ];
    for (const rel of requiredFiles) {
      if (!fs.existsSync(path.join(extractedDir, rel))) {
        throw new Error(`Extracted tarball is missing required file: ${rel}`);
      }
    }
    console.log(`Tarball layout verified (${requiredFiles.length} required paths present).`);

    if (!skipSmoke) {
      await smokeTestServer(extractedDir);
    }
  } finally {
    fs.rmSync(extractTmp, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(`[verify-release] ERROR: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
