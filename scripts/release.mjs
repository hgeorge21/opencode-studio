#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ROOT_DIR = path.resolve(import.meta.dirname, '..');

const PACKAGE_FILES = [
  'package.json',
  'packages/shared/package.json',
  'apps/server/package.json',
  'apps/web/package.json',
];

const WORKSPACE_KEYS = ['', 'packages/shared', 'apps/server', 'apps/web'];

const SEMVER_RE = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/;

function readJson(relPath) {
  const fullPath = path.join(ROOT_DIR, relPath);
  return JSON.parse(fs.readFileSync(fullPath, 'utf8'));
}

function writeJson(relPath, data) {
  const fullPath = path.join(ROOT_DIR, relPath);
  fs.writeFileSync(fullPath, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
}

function parseSemver(version) {
  const match = SEMVER_RE.exec(version);
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] ?? null,
  };
}

function runGit(args) {
  return execFileSync('git', args, {
    cwd: ROOT_DIR,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function checkVersions(expectedVersion = null) {
  const versions = new Map();
  for (const rel of PACKAGE_FILES) {
    const pkg = readJson(rel);
    if (typeof pkg.version !== 'string' || !parseSemver(pkg.version)) {
      throw new Error(`${rel} has invalid semver version: ${JSON.stringify(pkg.version)}`);
    }
    versions.set(rel, pkg.version);
  }

  const unique = new Set(versions.values());
  if (unique.size !== 1) {
    const details = [...versions.entries()].map(([file, v]) => `  ${file}: ${v}`).join('\n');
    throw new Error(`Workspace package versions are out of sync:\n${details}`);
  }

  const [version] = unique;
  if (expectedVersion && version !== expectedVersion) {
    throw new Error(`Expected workspace version ${expectedVersion}, found ${version}`);
  }

  const lockPath = path.join(ROOT_DIR, 'package-lock.json');
  if (fs.existsSync(lockPath)) {
    const lock = readJson('package-lock.json');
    if (lock.version !== version) {
      throw new Error(`package-lock.json root version (${lock.version}) != package.json (${version})`);
    }
    for (const key of WORKSPACE_KEYS) {
      const entry = lock.packages?.[key];
      if (entry && entry.version !== version) {
        throw new Error(
          `package-lock.json packages["${key}"].version (${entry.version}) != package.json (${version})`
        );
      }
    }
  }

  const bunLockPath = path.join(ROOT_DIR, 'bun.lock');
  if (fs.existsSync(bunLockPath)) {
    const bunLockText = fs.readFileSync(bunLockPath, 'utf8');
    for (const ws of ['apps/server', 'apps/web', 'packages/shared']) {
      const wsRe = new RegExp(`"${ws.replace('/', '\\/')}":\\s*\\{[\\s\\S]*?"version":\\s*"([^"]+)"`);
      const match = wsRe.exec(bunLockText);
      if (match && match[1] !== version) {
        throw new Error(`bun.lock workspaces["${ws}"].version (${match[1]}) != package.json (${version})`);
      }
    }
  }

  return version;
}

function updateBunLockVersions(nextVersion) {
  const bunLockPath = path.join(ROOT_DIR, 'bun.lock');
  if (!fs.existsSync(bunLockPath)) return;

  let text = fs.readFileSync(bunLockPath, 'utf8');
  for (const ws of ['apps/server', 'apps/web', 'packages/shared']) {
    const wsRe = new RegExp(`("${ws.replace('/', '\\/')}":\\s*\\{[\\s\\S]*?"version":\\s*")([^"]+)(")`);
    if (wsRe.test(text)) {
      text = text.replace(wsRe, `$1${nextVersion}$3`);
    }
  }
  fs.writeFileSync(bunLockPath, text, 'utf8');
}

function bumpVersion(arg, flags = {}) {
  const current = checkVersions();
  const parsed = parseSemver(current);
  const normalized = arg.startsWith('v') && parseSemver(arg.slice(1)) ? arg.slice(1) : arg;
  let next;

  if (normalized === 'major') {
    next = `${parsed.major + 1}.0.0`;
  } else if (normalized === 'minor') {
    next = `${parsed.major}.${parsed.minor + 1}.0`;
  } else if (normalized === 'patch') {
    next = `${parsed.major}.${parsed.minor}.${parsed.patch + 1}`;
  } else if (parseSemver(normalized)) {
    next = normalized;
  } else {
    throw new Error(
      `Invalid bump target "${arg}". Use major, minor, patch, or an explicit semver (e.g. 0.2.0 or 0.2.0-rc.1).`
    );
  }

  if (next === current) {
    throw new Error(`Target version ${next} is identical to current version ${current}.`);
  }

  for (const rel of PACKAGE_FILES) {
    const pkg = readJson(rel);
    pkg.version = next;
    writeJson(rel, pkg);
  }

  const lockPath = path.join(ROOT_DIR, 'package-lock.json');
  if (fs.existsSync(lockPath)) {
    const lock = readJson('package-lock.json');
    lock.version = next;
    for (const key of WORKSPACE_KEYS) {
      if (lock.packages?.[key]) {
        lock.packages[key].version = next;
      }
    }
    writeJson('package-lock.json', lock);
  }

  updateBunLockVersions(next);

  // Re-verify lockstep immediately
  checkVersions(next);

  const tag = `v${next}`;
  const branch = `release/${tag}`;
  const nextParsed = parseSemver(next);
  const isPrerelease = nextParsed.prerelease !== null;

  const outputPath = flags['github-output'];
  if (typeof outputPath === 'string' && outputPath.length > 0) {
    const lines = [
      `previous_version=${current}`,
      `version=${next}`,
      `tag=${tag}`,
      `branch=${branch}`,
      `prerelease=${isPrerelease ? 'true' : 'false'}`,
    ];
    fs.appendFileSync(outputPath, `${lines.join('\n')}\n`, 'utf8');
  }

  console.log(`Updated workspace version: ${current} -> ${next}`);
  console.log('');
  console.log('Next steps to cut the release:');
  console.log(
    '  git add package.json packages/shared/package.json apps/server/package.json apps/web/package.json package-lock.json bun.lock'
  );
  console.log(`  git commit -m "chore(release): ${tag}"`);
  console.log('  git push origin main');
  console.log(`  git tag -a ${tag} -m "Release ${tag}"`);
  console.log(`  git push origin ${tag}`);
}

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

function checkTag(flags) {
  let tag = typeof flags.tag === 'string' ? flags.tag.trim() : '';
  if (!tag) {
    const currentVersion = checkVersions();
    tag = `v${currentVersion}`;
  }
  if (!tag.startsWith('v')) {
    throw new Error(`Release tag must start with "v" (got "${tag}").`);
  }

  const version = tag.slice(1);
  const parsed = parseSemver(version);
  if (!parsed) {
    throw new Error(`Release tag "${tag}" is not valid semver (expected vMAJOR.MINOR.PATCH[-prerelease]).`);
  }

  checkVersions(version);

  const sourceSha = runGit(['rev-parse', 'HEAD']);
  const isPrerelease = parsed.prerelease !== null;

  if (!isPrerelease && !flags['skip-main-check']) {
    let onMain = false;
    for (const ref of ['origin/main', 'main']) {
      try {
        execFileSync('git', ['merge-base', '--is-ancestor', sourceSha, ref], {
          cwd: ROOT_DIR,
          stdio: 'ignore',
        });
        onMain = true;
        break;
      } catch {
        // try next ref
      }
    }
    if (!onMain) {
      throw new Error(
        `Stable release tag "${tag}" (${sourceSha}) must point to a commit on main. Merge to main first, or use a prerelease tag (e.g. ${tag}-rc.1).`
      );
    }
  }

  let tagExists = false;
  try {
    execFileSync('git', ['rev-parse', '-q', '--verify', `refs/tags/${tag}`], {
      cwd: ROOT_DIR,
      stdio: 'ignore',
    });
    tagExists = true;
  } catch {
    tagExists = false;
  }

  const outputPath = flags['github-output'];
  if (typeof outputPath === 'string' && outputPath.length > 0) {
    const lines = [
      `tag=${tag}`,
      `version=${version}`,
      `source_sha=${sourceSha}`,
      `prerelease=${isPrerelease ? 'true' : 'false'}`,
      `tag_exists=${tagExists ? 'true' : 'false'}`,
    ];
    fs.appendFileSync(outputPath, `${lines.join('\n')}\n`, 'utf8');
  }

  console.log(
    JSON.stringify(
      {
        ok: true,
        tag,
        version,
        source_sha: sourceSha,
        prerelease: isPrerelease,
        tag_exists: tagExists,
      },
      null,
      2
    )
  );
}

function main() {
  const [command, ...rest] = process.argv.slice(2);
  try {
    if (command === 'check-versions') {
      const version = checkVersions();
      console.log(`Workspace versions verified in lockstep: ${version}`);
      return;
    }
    if (command === 'bump') {
      const target = rest[0];
      if (!target || target.startsWith('--')) {
        throw new Error('Usage: release.mjs bump <major|minor|patch|X.Y.Z> [--github-output <file>]');
      }
      bumpVersion(target, parseFlags(rest.slice(1)));
      return;
    }
    if (command === 'check-tag') {
      checkTag(parseFlags(rest));
      return;
    }

    console.error('Usage:');
    console.error('  release.mjs check-versions');
    console.error('  release.mjs bump <major|minor|patch|X.Y.Z> [--github-output <file>]');
    console.error('  release.mjs check-tag [--tag <vX.Y.Z>] [--github-output <file>] [--skip-main-check]');
    process.exit(1);
  } catch (err) {
    console.error(`[release] ERROR: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}

main();
