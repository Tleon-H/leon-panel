import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const checkVersionScript = join(root, 'scripts/check-version.cjs')
const extractNotesScript = join(root, 'scripts/extract-release-notes.cjs')

const {
  parseVersionFile,
  validatePrereleaseSuffix,
  validateReleaseTag,
  validateVersion,
} = require('./check-version.cjs')

const {
  extractReleaseNotes,
} = require('./extract-release-notes.cjs')

test('check-version validates repository version and stable/prerelease tags', () => {
  const { code, version } = validateVersion(root)
  assert.equal(code, 1)
  assert.equal(version, '0.4.1')

  assert.equal(validateReleaseTag('v0.4.1', '0.4.1'), '0.4.1')
  assert.throws(() => validateReleaseTag('v0.4.0', '0.4.1'))
  assert.throws(() => validateReleaseTag('0.4.1', '0.4.1'))
  assert.throws(() => validateReleaseTag('v0.4.1-beta.1', '0.4.1'))

  assert.equal(validateReleaseTag('v0.4.1-beta.1', '0.4.1', { prerelease: true }), '0.4.1-beta.1')
  assert.equal(validateReleaseTag('v0.4.1-rc.1', '0.4.1', { prerelease: true }), '0.4.1-rc.1')
  assert.equal(validateReleaseTag('v0.4.1-alpha', '0.4.1', { prerelease: true }), '0.4.1-alpha')
  assert.throws(() => validateReleaseTag('v0.4.1', '0.4.1', { prerelease: true }))
  assert.throws(() => validateReleaseTag('v0.4.0-beta.1', '0.4.1', { prerelease: true }))
  assert.throws(() => validateReleaseTag('v0.4.1-beta..1', '0.4.1', { prerelease: true }))
  assert.throws(() => validateReleaseTag('v0.4.1-01', '0.4.1', { prerelease: true }))

  assert.equal(validatePrereleaseSuffix('beta.2'), 'beta.2')
  assert.throws(() => validatePrereleaseSuffix(''))
  assert.throws(() => validatePrereleaseSuffix('beta/1'))
  assert.throws(() => validatePrereleaseSuffix('../latest'))

  assert.deepEqual(parseVersionFile('2|1.2.3\n'), { code: 2, version: '1.2.3' })
  assert.throws(() => parseVersionFile('0|1.2.3'))
  assert.throws(() => parseVersionFile('abc|1.2.3'))
  assert.throws(() => parseVersionFile('1|1.2.3|extra'))
})

test('check-version CLI enforces tag consistency for stable and prerelease modes', () => {
  const cleanEnv = { ...process.env }
  delete cleanEnv.GITHUB_REF_TYPE
  delete cleanEnv.GITHUB_REF_NAME

  assert.equal(
    execFileSync(process.execPath, [checkVersionScript, '--image-tag'], { env: cleanEnv, encoding: 'utf8' }).trim(),
    '0.4.1',
  )
  assert.equal(
    execFileSync(process.execPath, [checkVersionScript, '--tag', 'v0.4.1', '--image-tag'], { env: cleanEnv, encoding: 'utf8' }).trim(),
    '0.4.1',
  )
  assert.equal(
    execFileSync(process.execPath, [checkVersionScript, '--prerelease', '--tag', 'v0.4.1-beta.1', '--image-tag'], { env: cleanEnv, encoding: 'utf8' }).trim(),
    '0.4.1-beta.1',
  )
  assert.equal(
    execFileSync(process.execPath, [checkVersionScript, '--prerelease', '--suffix', 'rc.2', '--image-tag'], { env: cleanEnv, encoding: 'utf8' }).trim(),
    '0.4.1-rc.2',
  )

  const preEnv = { ...cleanEnv, GITHUB_REF_TYPE: 'tag', GITHUB_REF_NAME: 'v0.4.1-beta.1' }
  assert.throws(() => execFileSync(process.execPath, [checkVersionScript], { env: preEnv, stdio: 'pipe' }))
  assert.equal(
    execFileSync(process.execPath, [checkVersionScript, '--prerelease', '--image-tag'], { env: preEnv, encoding: 'utf8' }).trim(),
    '0.4.1-beta.1',
  )
})

test('extract-release-notes parses exact version sections from UPDATELOG.md', () => {
  const updatelog = readFileSync(join(root, 'UPDATELOG.md'), 'utf8')
  const v041 = extractReleaseNotes(updatelog, 'v0.4.1')
  assert.ok(v041, 'expected v0.4.1 release notes in UPDATELOG.md')
  assert.match(v041, /MySQL 8\.0/)
  assert.doesNotMatch(v041, /## v0\.4\.0/)
  assert.equal(extractReleaseNotes(updatelog, '0.4.1'), v041)

  const v010 = extractReleaseNotes(updatelog, 'v0.1.0')
  assert.ok(v010, 'expected final section v0.1.0 to be extracted')
  assert.match(v010, /首个独立版本发布/)

  const sample = [
    '# Changelog',
    '',
    '## v0.4.10',
    'Ten release',
    '',
    '## v0.4.1-beta.1',
    'Beta release',
    '',
    '## 0.4.1 (2026-11-29)',
    'Exact target body',
    '',
    '## v0.4.0',
    '',
    '## v0.3.0',
    'Older body',
  ].join('\r\n')

  assert.equal(extractReleaseNotes(sample, 'v0.4.1'), 'Exact target body')
  assert.equal(extractReleaseNotes(sample, 'v0.4.1-beta.1'), 'Beta release')
  assert.equal(extractReleaseNotes(sample, 'v0.4.0'), null)
  assert.equal(extractReleaseNotes(sample, 'v9.9.9'), null)
})

test('extract-release-notes CLI writes output file and supports graceful fallback', () => {
  const dir = mkdtempSync(join(tmpdir(), 'leon-release-notes-'))
  try {
    const outFile = join(dir, 'notes.md')
    execFileSync(process.execPath, [extractNotesScript, '--tag', 'v0.4.1', '--output', outFile], { stdio: 'pipe' })
    assert.equal(existsSync(outFile), true)
    assert.match(readFileSync(outFile, 'utf8'), /MySQL 8\.0/)

    writeFileSync(outFile, 'stale content', 'utf8')
    execFileSync(process.execPath, [extractNotesScript, '--tag', 'v9.9.9', '--output', outFile], { stdio: 'pipe' })
    assert.equal(existsSync(outFile), false, 'stale output file should be removed when version is missing')

    assert.throws(() => execFileSync(process.execPath, [extractNotesScript, '--tag', 'v9.9.9', '--strict'], { stdio: 'pipe' }))
  }
  finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('release workflows use modern actions, least privilege, GHCR + optional Docker Hub, and non-overlapping triggers', () => {
  const stable = readFileSync(join(root, '.github/workflows/docker-build-push.yml'), 'utf8')
  const beta = readFileSync(join(root, '.github/workflows/docker-build-push-beta.yml'), 'utf8')

  for (const workflow of [stable, beta]) {
    assert.match(workflow, /actions\/checkout@v4/)
    assert.match(workflow, /docker\/setup-qemu-action@v3/)
    assert.match(workflow, /docker\/setup-buildx-action@v3/)
    assert.match(workflow, /docker\/login-action@v3/)
    assert.match(workflow, /docker\/build-push-action@v6/)
    assert.match(workflow, /platforms:\s*linux\/amd64,linux\/arm64\b/)
    assert.doesNotMatch(workflow, /linux\/arm\b/)
    assert.match(workflow, /registry:\s*ghcr\.io/)
    assert.match(workflow, /packages:\s*write/)
    assert.match(workflow, /contents:\s*write/)
    assert.match(workflow, /cache-from:\s*type=gha/)
    assert.match(workflow, /scripts\/extract-release-notes\.cjs/)
  }

  assert.match(stable, /-\s*'v\*'/)
  assert.match(stable, /-\s*'!v\*-\*'/)
  assert.match(beta, /-\s*'v\*-\*'/)
  assert.match(beta, /--prerelease/)
  assert.match(beta, /--latest=false/)
  assert.doesNotMatch(beta, /:latest\b/)
})
