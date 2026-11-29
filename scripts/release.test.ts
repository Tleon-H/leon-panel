import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const checkVersionScript = join(root, 'scripts/check-version.cjs')
const extractNotesScript = join(root, 'scripts/extract-release-notes.cjs')
const promoteLatestScript = join(root, 'scripts/resolve-latest-promotion.cjs')

const {
  parseVersionFile,
  validatePrereleaseSuffix,
  validateReleaseTag,
  validateVersion,
} = require('./check-version.cjs')

const {
  extractReleaseNotes,
} = require('./extract-release-notes.cjs')

const {
  OCI_VERSION_KEY,
  buildPromotionCommands,
  classifyInspectError,
  compareSemverCore,
  evaluateLatestPromotion,
  executePromotion,
  extractOciVersionFromPayload,
  findHighestStableSemver,
  inspectRegistryTag,
  normalizeDigest,
  parseLsRemoteTags,
  parseSemverCore,
  resolveImageTargets,
} = require('./resolve-latest-promotion.cjs')

const DIGEST_040 = `sha256:${'0'.repeat(64)}`
const DIGEST_041 = `sha256:${'1'.repeat(64)}`
const DIGEST_042 = `sha256:${'2'.repeat(64)}`
const DIGEST_UNKNOWN = `sha256:${'f'.repeat(64)}`

function bumpPatch(version: string): string {
  const [major, minor, patch] = version.split('.').map(Number)
  return `${major}.${minor}.${patch + 1}`
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function createTempRepoFixture(version: string, options: { backendVersion?: string; code?: number; updatelog?: string } = {}): string {
  const dir = mkdtempSync(join(tmpdir(), 'leon-release-fixture-'))
  const backendVersion = options.backendVersion ?? version
  const code = options.code ?? 1
  mkdirSync(join(dir, 'service/assets'), { recursive: true })
  writeFileSync(
    join(dir, 'package.json'),
    JSON.stringify({ name: 'leon-panel', version }, null, 2),
    'utf8',
  )
  writeFileSync(join(dir, 'service/assets/version'), `${code}|${backendVersion}\n`, 'utf8')
  writeFileSync(
    join(dir, 'UPDATELOG.md'),
    options.updatelog ?? `# 更新日志\n\n## v${version}\n\nSimulated release notes for ${version}.\n\n- Verified version-bump resilience.\n\n## v0.1.0\n\nInitial release.\n`,
    'utf8',
  )
  return dir
}

interface MockEntry {
  status: string
  version?: string
  digest?: string
  error?: string
}

function createMemoryRegistry(initialState: Record<string, MockEntry> = {}) {
  const state: Record<string, MockEntry> = { ...initialState }
  return {
    state,
    inspectTag(imageRef: string) {
      const entry = state[imageRef]
      if (!entry)
        return { status: 'not_found', imageRef }
      if (entry.status === 'ok' && entry.version) {
        const parsed = parseSemverCore(entry.version)
        return {
          status: 'ok',
          imageRef,
          version: parsed ? parsed.version : entry.version,
          parsed,
          ...(entry.digest ? { digest: normalizeDigest(entry.digest) } : {}),
        }
      }
      return {
        imageRef,
        ...entry,
        ...(entry.digest ? { digest: normalizeDigest(entry.digest) } : {}),
      }
    },
    applyCommands(commands: Array<{ source: string; target: string; version: string }>) {
      for (const cmd of commands) {
        const srcEntry = state[cmd.source]
        state[cmd.target] = {
          status: 'ok',
          version: cmd.version,
          ...((srcEntry && srcEntry.digest) ? { digest: srcEntry.digest } : {}),
        }
      }
    },
  }
}

test('repository integration reads current version dynamically and accepts UPDATELOG with or without current section', () => {
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
  const [rawCode, backendVersion] = readFileSync(join(root, 'service/assets/version'), 'utf8').trim().split('|')
  const currentVersion: string = pkg.version
  const mismatchedVersion = bumpPatch(currentVersion)

  const { code, version } = validateVersion(root)
  assert.equal(code, Number(rawCode))
  assert.equal(version, currentVersion)
  assert.equal(backendVersion, currentVersion)

  const cleanEnv = { ...process.env }
  delete cleanEnv.GITHUB_REF_TYPE
  delete cleanEnv.GITHUB_REF_NAME

  assert.equal(
    execFileSync(process.execPath, [checkVersionScript, '--image-tag'], { env: cleanEnv, encoding: 'utf8' }).trim(),
    currentVersion,
  )
  assert.equal(
    execFileSync(process.execPath, [checkVersionScript, '--tag', `v${currentVersion}`, '--image-tag'], { env: cleanEnv, encoding: 'utf8' }).trim(),
    currentVersion,
  )
  assert.throws(() => execFileSync(
    process.execPath,
    [checkVersionScript, '--tag', `v${mismatchedVersion}`],
    { env: cleanEnv, stdio: 'pipe' },
  ))
  assert.equal(
    execFileSync(process.execPath, [checkVersionScript, '--prerelease', '--tag', `v${currentVersion}-beta.1`, '--image-tag'], { env: cleanEnv, encoding: 'utf8' }).trim(),
    `${currentVersion}-beta.1`,
  )

  const updatelog = readFileSync(join(root, 'UPDATELOG.md'), 'utf8')
  const hasCurrentHeading = new RegExp(`^##\\s+v?${escapeRegExp(currentVersion)}(?:\\s|$)`, 'm').test(updatelog)
  const currentNotes = extractReleaseNotes(updatelog, `v${currentVersion}`)

  const tmpOutDir = mkdtempSync(join(tmpdir(), 'leon-repo-notes-'))
  try {
    const outFile = join(tmpOutDir, 'notes.md')
    execFileSync(process.execPath, [extractNotesScript, '--tag', `v${currentVersion}`, '--output', outFile], { env: cleanEnv, stdio: 'pipe' })
    if (hasCurrentHeading) {
      assert.ok(currentNotes, `expected non-empty release notes for ## v${currentVersion}`)
      assert.doesNotMatch(currentNotes, /^##\s+/m)
      assert.equal(extractReleaseNotes(updatelog, currentVersion), currentNotes)
      assert.equal(existsSync(outFile), true)
      assert.equal(readFileSync(outFile, 'utf8').trim(), currentNotes)
    }
    else {
      assert.equal(currentNotes, null)
      assert.equal(existsSync(outFile), false, 'missing UPDATELOG section should fall back cleanly without writing notes file')
    }
  }
  finally {
    rmSync(tmpOutDir, { recursive: true, force: true })
  }

  const v010 = extractReleaseNotes(updatelog, 'v0.1.0')
  assert.ok(v010, 'expected historical final section v0.1.0 to be extracted')
})

test('check-version and extract-release-notes pass for bumped fixtures both with and without UPDATELOG entry', () => {
  const bumpedVersion = '0.4.2'
  const fixtureWithNotes = createTempRepoFixture(bumpedVersion)
  const fixtureWithoutNotes = createTempRepoFixture(bumpedVersion, {
    updatelog: '# 更新日志\n\n## v0.4.1\n\nPrevious release notes.\n',
  })
  const mismatchedFixtureDir = createTempRepoFixture(bumpedVersion, { backendVersion: '0.4.1' })

  try {
    const cleanEnv = { ...process.env }
    delete cleanEnv.GITHUB_REF_TYPE
    delete cleanEnv.GITHUB_REF_NAME

    const { code, version } = validateVersion(fixtureWithNotes)
    assert.equal(code, 1)
    assert.equal(version, bumpedVersion)

    assert.equal(validateReleaseTag(`v${bumpedVersion}`, bumpedVersion), bumpedVersion)
    assert.throws(() => validateReleaseTag('v0.4.1', bumpedVersion))
    assert.throws(() => validateReleaseTag(bumpedVersion, bumpedVersion))
    assert.throws(() => validateReleaseTag(`v${bumpedVersion}-beta.1`, bumpedVersion))

    assert.equal(validateReleaseTag(`v${bumpedVersion}-beta.1`, bumpedVersion, { prerelease: true }), `${bumpedVersion}-beta.1`)
    assert.equal(validateReleaseTag(`v${bumpedVersion}-rc.1`, bumpedVersion, { prerelease: true }), `${bumpedVersion}-rc.1`)
    assert.equal(validateReleaseTag(`v${bumpedVersion}-alpha`, bumpedVersion, { prerelease: true }), `${bumpedVersion}-alpha`)
    assert.throws(() => validateReleaseTag(`v${bumpedVersion}`, bumpedVersion, { prerelease: true }))
    assert.throws(() => validateReleaseTag('v0.4.1-beta.1', bumpedVersion, { prerelease: true }))
    assert.throws(() => validateReleaseTag(`v${bumpedVersion}-beta..1`, bumpedVersion, { prerelease: true }))
    assert.throws(() => validateReleaseTag(`v${bumpedVersion}-01`, bumpedVersion, { prerelease: true }))

    assert.equal(validatePrereleaseSuffix('beta.2'), 'beta.2')
    assert.throws(() => validatePrereleaseSuffix(''))
    assert.throws(() => validatePrereleaseSuffix('beta/1'))
    assert.throws(() => validatePrereleaseSuffix('../latest'))

    assert.deepEqual(parseVersionFile('2|1.2.3\n'), { code: 2, version: '1.2.3' })
    assert.throws(() => parseVersionFile('0|1.2.3'))
    assert.throws(() => parseVersionFile('abc|1.2.3'))
    assert.throws(() => parseVersionFile('1|1.2.3|extra'))

    assert.throws(() => validateVersion(mismatchedFixtureDir))

    // Synchronized version bump WITH UPDATELOG.md entry
    assert.equal(
      execFileSync(process.execPath, [checkVersionScript, '--root', fixtureWithNotes, '--tag', `v${bumpedVersion}`, '--image-tag'], { env: cleanEnv, encoding: 'utf8' }).trim(),
      bumpedVersion,
    )
    assert.equal(
      execFileSync(process.execPath, [checkVersionScript, '--root', fixtureWithNotes, '--prerelease', '--suffix', 'rc.2', '--image-tag'], { env: cleanEnv, encoding: 'utf8' }).trim(),
      `${bumpedVersion}-rc.2`,
    )
    const preEnv = { ...cleanEnv, GITHUB_REF_TYPE: 'tag', GITHUB_REF_NAME: `v${bumpedVersion}-beta.1` }
    assert.throws(() => execFileSync(process.execPath, [checkVersionScript, '--root', fixtureWithNotes], { env: preEnv, stdio: 'pipe' }))
    assert.equal(
      execFileSync(process.execPath, [checkVersionScript, '--root', fixtureWithNotes, '--prerelease', '--image-tag'], { env: preEnv, encoding: 'utf8' }).trim(),
      `${bumpedVersion}-beta.1`,
    )

    const outFile = join(fixtureWithNotes, 'extracted-notes.md')
    execFileSync(process.execPath, [extractNotesScript, '--root', fixtureWithNotes, '--tag', `v${bumpedVersion}`, '--output', outFile], { env: cleanEnv, stdio: 'pipe' })
    assert.equal(existsSync(outFile), true)
    assert.match(readFileSync(outFile, 'utf8'), /Simulated release notes for 0\.4\.2/)

    // Synchronized version bump WITHOUT UPDATELOG.md entry -> check-version passes and release notes fall back cleanly
    assert.equal(
      execFileSync(process.execPath, [checkVersionScript, '--root', fixtureWithoutNotes, '--tag', `v${bumpedVersion}`, '--image-tag'], { env: cleanEnv, encoding: 'utf8' }).trim(),
      bumpedVersion,
    )
    const fallbackOutFile = join(fixtureWithoutNotes, 'fallback-notes.md')
    writeFileSync(fallbackOutFile, 'stale content', 'utf8')
    execFileSync(process.execPath, [extractNotesScript, '--root', fixtureWithoutNotes, '--tag', `v${bumpedVersion}`, '--output', fallbackOutFile], { env: cleanEnv, stdio: 'pipe' })
    assert.equal(existsSync(fallbackOutFile), false, 'stale output file should be removed when version is absent from UPDATELOG.md')
    assert.throws(() => execFileSync(process.execPath, [extractNotesScript, '--root', fixtureWithoutNotes, '--tag', `v${bumpedVersion}`, '--strict'], { env: cleanEnv, stdio: 'pipe' }))
  }
  finally {
    rmSync(fixtureWithNotes, { recursive: true, force: true })
    rmSync(fixtureWithoutNotes, { recursive: true, force: true })
    rmSync(mismatchedFixtureDir, { recursive: true, force: true })
  }
})

test('extract-release-notes handles exact heading boundaries, CRLF, optional dates, and empty sections', () => {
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
  assert.equal(extractReleaseNotes(sample, 'v0.4.10'), 'Ten release')
  assert.equal(extractReleaseNotes(sample, 'v0.4.0'), null)
  assert.equal(extractReleaseNotes(sample, 'v9.9.9'), null)
})

test('queued promote-latest runs (queue: max, no eviction) converge :latest to untagged manual 0.4.2 in BOTH orderings across GHCR and Docker Hub', () => {
  const repo = 'Tleon-H/leon-panel'
  const ghcr = 'ghcr.io/tleon-h/leon-panel'
  const dh = 'alice/leon-panel'
  // Only v0.4.0 and v0.4.1 exist as Git tags; manual 0.4.2 has NO Git tag.
  const gitTags = ['v0.4.0', 'v0.4.1']

  for (const queueOrder of [['0.4.2', '0.4.1'], ['0.4.1', '0.4.2']]) {
    // Active run A already set :latest to 0.4.0; both manual 0.4.2 and rerun v0.4.1 pushed their
    // versioned images and wait in FIFO queue: max without evicting each other.
    const registry = createMemoryRegistry({
      [`${ghcr}:latest`]: { status: 'ok', version: '0.4.0', digest: DIGEST_040 },
      [`${ghcr}:0.4.0`]: { status: 'ok', version: '0.4.0', digest: DIGEST_040 },
      [`${ghcr}:0.4.1`]: { status: 'ok', version: '0.4.1', digest: DIGEST_041 },
      [`${ghcr}:0.4.2`]: { status: 'ok', version: '0.4.2', digest: DIGEST_042 },
      [`${dh}:latest`]: { status: 'ok', version: '0.4.0', digest: DIGEST_040 },
      [`${dh}:0.4.0`]: { status: 'ok', version: '0.4.0', digest: DIGEST_040 },
      [`${dh}:0.4.1`]: { status: 'ok', version: '0.4.1', digest: DIGEST_041 },
      [`${dh}:0.4.2`]: { status: 'ok', version: '0.4.2', digest: DIGEST_042 },
    })

    for (const runVersion of queueOrder) {
      const decision = evaluateLatestPromotion({
        candidateVersion: runVersion,
        existingTags: gitTags,
        repository: repo,
        dockerhubUsername: 'alice',
        dockerhubToken: 'token',
        dockerImageName: dh,
        inspectTag: registry.inspectTag,
      })
      assert.equal(decision.failed, false)
      registry.applyCommands(buildPromotionCommands(decision))
    }

    assert.equal(
      registry.state[`${ghcr}:latest`].version,
      '0.4.2',
      `GHCR :latest must converge to 0.4.2 for queue order ${queueOrder.join(' -> ')}`,
    )
    assert.equal(
      registry.state[`${dh}:latest`].version,
      '0.4.2',
      `Docker Hub :latest must converge to 0.4.2 for queue order ${queueOrder.join(' -> ')}`,
    )
  }
})

test('pending-run reconciliation converges :latest to highest published tagged version even if an older run executes last', () => {
  const repo = 'Tleon-H/leon-panel'
  const ghcr = 'ghcr.io/tleon-h/leon-panel'
  const dh = 'alice/leon-panel'

  const registry = createMemoryRegistry({
    [`${ghcr}:latest`]: { status: 'ok', version: '0.4.1' },
    [`${ghcr}:0.4.1`]: { status: 'ok', version: '0.4.1' },
    [`${ghcr}:0.4.3`]: { status: 'ok', version: '0.4.3' },
    [`${ghcr}:0.4.0`]: { status: 'ok', version: '0.4.0' },
    [`${dh}:latest`]: { status: 'ok', version: '0.4.1' },
    [`${dh}:0.4.1`]: { status: 'ok', version: '0.4.1' },
    [`${dh}:0.4.3`]: { status: 'ok', version: '0.4.3' },
    [`${dh}:0.4.0`]: { status: 'ok', version: '0.4.0' },
  })

  // v0.4.4 exists on git but its image is not yet pushed; 0.4.0 run reconciles :latest to 0.4.3.
  const decision = evaluateLatestPromotion({
    candidateVersion: '0.4.0',
    existingTags: ['v0.4.0', 'v0.4.1', 'v0.4.3', 'v0.4.4'],
    repository: repo,
    dockerhubUsername: 'alice',
    dockerhubToken: 'token',
    dockerImageName: dh,
    inspectTag: registry.inspectTag,
  })

  assert.equal(decision.failed, false)
  assert.equal(decision.shouldPromote, true)
  assert.equal(decision.targets.length, 2)
  assert.deepEqual(
    decision.targets.map(t => ({ registry: t.registry, version: t.version, source: t.source, target: t.target, reason: t.reason })),
    [
      {
        registry: 'ghcr',
        version: '0.4.3',
        source: `${ghcr}:0.4.3`,
        target: `${ghcr}:latest`,
        reason: 'reconciled-higher-published-version',
      },
      {
        registry: 'dockerhub',
        version: '0.4.3',
        source: `${dh}:0.4.3`,
        target: `${dh}:latest`,
        reason: 'reconciled-higher-published-version',
      },
    ],
  )

  const commands = buildPromotionCommands(decision)
  assert.ok(commands[0].args.includes(`index:${OCI_VERSION_KEY}=0.4.3`))
  assert.ok(commands[1].args.includes(`index:${OCI_VERSION_KEY}=0.4.3`))
  registry.applyCommands(commands)

  assert.equal(registry.state[`${ghcr}:latest`].version, '0.4.3')
  assert.equal(registry.state[`${dh}:latest`].version, '0.4.3')
})

test('unannotated legacy :latest uses digest matching on GHCR and Docker Hub (blocks older rerun, upgrades older digest, preserves unmatched digest)', () => {
  const repo = 'Tleon-H/leon-panel'
  const ghcr = 'ghcr.io/tleon-h/leon-panel'
  const dh = 'alice/leon-panel'
  const creds = {
    dockerhubUsername: 'alice',
    dockerhubToken: 'token',
    dockerImageName: dh,
  }

  // Case 1: Existing unannotated :latest digest matches known NEWER version (0.4.2) -> 0.4.1 rerun is BLOCKED
  const newerLegacyReg = createMemoryRegistry({
    [`${ghcr}:latest`]: { status: 'no_semver_metadata', digest: DIGEST_042 },
    [`${ghcr}:0.4.2`]: { status: 'no_semver_metadata', digest: DIGEST_042 },
    [`${ghcr}:0.4.1`]: { status: 'ok', version: '0.4.1', digest: DIGEST_041 },
    [`${dh}:latest`]: { status: 'no_semver_metadata', digest: DIGEST_042 },
    [`${dh}:0.4.2`]: { status: 'no_semver_metadata', digest: DIGEST_042 },
    [`${dh}:0.4.1`]: { status: 'ok', version: '0.4.1', digest: DIGEST_041 },
  })
  const blockedDecision = evaluateLatestPromotion({
    candidateVersion: '0.4.1',
    existingTags: ['v0.4.1', 'v0.4.2'],
    repository: repo,
    ...creds,
    inspectTag: newerLegacyReg.inspectTag,
  })
  assert.equal(blockedDecision.failed, false)
  assert.equal(blockedDecision.shouldPromote, false)
  assert.deepEqual(blockedDecision.targets, [])
  assert.deepEqual(
    blockedDecision.registries.map(r => ({ registry: r.registry, reason: r.reason, currentLatestVersion: r.currentLatestVersion })),
    [
      { registry: 'ghcr', reason: 'already-up-to-date', currentLatestVersion: '0.4.2' },
      { registry: 'dockerhub', reason: 'already-up-to-date', currentLatestVersion: '0.4.2' },
    ],
  )

  // Case 2: Existing unannotated :latest digest matches known OLDER version (0.4.0) -> 0.4.1 promotes cleanly
  const olderLegacyReg = createMemoryRegistry({
    [`${ghcr}:latest`]: { status: 'no_semver_metadata', digest: DIGEST_040 },
    [`${ghcr}:0.4.0`]: { status: 'no_semver_metadata', digest: DIGEST_040 },
    [`${ghcr}:0.4.1`]: { status: 'ok', version: '0.4.1', digest: DIGEST_041 },
    [`${dh}:latest`]: { status: 'no_semver_metadata', digest: DIGEST_040 },
    [`${dh}:0.4.0`]: { status: 'no_semver_metadata', digest: DIGEST_040 },
    [`${dh}:0.4.1`]: { status: 'ok', version: '0.4.1', digest: DIGEST_041 },
  })
  const upgradeDecision = evaluateLatestPromotion({
    candidateVersion: '0.4.1',
    existingTags: ['v0.4.0', 'v0.4.1'],
    repository: repo,
    ...creds,
    inspectTag: olderLegacyReg.inspectTag,
  })
  assert.equal(upgradeDecision.failed, false)
  assert.equal(upgradeDecision.shouldPromote, true)
  assert.deepEqual(
    upgradeDecision.targets.map(t => ({ registry: t.registry, version: t.version, reason: t.reason })),
    [
      { registry: 'ghcr', version: '0.4.1', reason: 'upgraded-unannotated-latest-by-digest-match' },
      { registry: 'dockerhub', version: '0.4.1', reason: 'upgraded-unannotated-latest-by-digest-match' },
    ],
  )

  // Case 3: Existing unannotated :latest digest matches NO known version -> preserve existing :latest with warning
  const unmatchedLegacyReg = createMemoryRegistry({
    [`${ghcr}:latest`]: { status: 'no_semver_metadata', digest: DIGEST_UNKNOWN },
    [`${ghcr}:0.4.0`]: { status: 'no_semver_metadata', digest: DIGEST_040 },
    [`${ghcr}:0.4.1`]: { status: 'ok', version: '0.4.1', digest: DIGEST_041 },
    [`${dh}:latest`]: { status: 'no_semver_metadata', digest: DIGEST_UNKNOWN },
    [`${dh}:0.4.0`]: { status: 'no_semver_metadata', digest: DIGEST_040 },
    [`${dh}:0.4.1`]: { status: 'ok', version: '0.4.1', digest: DIGEST_041 },
  })
  const preservedDecision = evaluateLatestPromotion({
    candidateVersion: '0.4.1',
    existingTags: ['v0.4.0', 'v0.4.1'],
    repository: repo,
    ...creds,
    inspectTag: unmatchedLegacyReg.inspectTag,
  })
  assert.equal(preservedDecision.failed, false)
  assert.equal(preservedDecision.shouldPromote, false)
  assert.deepEqual(preservedDecision.targets, [])
  for (const reg of preservedDecision.registries) {
    assert.equal(reg.reason, 'unannotated-latest-digest-unmatched')
    assert.match(reg.warning, /matched no known stable version/)
  }

  // Case 4: First-ever publish (404 not_found) still promotes cleanly on both registries
  const firstEverReg = createMemoryRegistry({
    [`${ghcr}:0.4.1`]: { status: 'ok', version: '0.4.1', digest: DIGEST_041 },
    [`${dh}:0.4.1`]: { status: 'ok', version: '0.4.1', digest: DIGEST_041 },
  })
  const firstEverDecision = evaluateLatestPromotion({
    candidateVersion: '0.4.1',
    existingTags: ['v0.4.1'],
    repository: repo,
    ...creds,
    inspectTag: firstEverReg.inspectTag,
  })
  assert.equal(firstEverDecision.failed, false)
  assert.equal(firstEverDecision.shouldPromote, true)
  assert.deepEqual(
    firstEverDecision.targets.map(t => ({ registry: t.registry, version: t.version, reason: t.reason })),
    [
      { registry: 'ghcr', version: '0.4.1', reason: 'first-stable-release' },
      { registry: 'dockerhub', version: '0.4.1', reason: 'first-stable-release' },
    ],
  )
})

test('resolve-latest-promotion handles numeric SemVer, prereleases, split-registry states, and fail-closed inspect errors', () => {
  assert.equal(parseSemverCore('v0.10.0')?.minor, 10)
  assert.equal(parseSemverCore('v0.10.0-beta.1'), null)
  assert.equal(parseSemverCore('not-a-version'), null)
  assert.ok(compareSemverCore(parseSemverCore('0.10.0'), parseSemverCore('0.9.0')) > 0, 'SemVer must compare numerically')
  assert.equal(findHighestStableSemver(['v0.2.0', 'v0.9.0', 'v0.10.0', 'v0.11.0-beta.1', 'misc'])?.version, '0.10.0')

  const repo = 'Tleon-H/leon-panel'
  const ghcr = 'ghcr.io/tleon-h/leon-panel'
  const dh = 'alice/leon-panel'

  // Numeric SemVer trap (0.9.0 < 0.10.0)
  const lexReg = createMemoryRegistry({
    [`${ghcr}:latest`]: { status: 'ok', version: '0.10.0' },
    [`${ghcr}:0.10.0`]: { status: 'ok', version: '0.10.0' },
    [`${ghcr}:0.9.0`]: { status: 'ok', version: '0.9.0' },
  })
  const lexTrap = evaluateLatestPromotion({
    candidateVersion: '0.9.0',
    existingTags: ['v0.9.0', 'v0.10.0'],
    repository: repo,
    inspectTag: lexReg.inspectTag,
  })
  assert.equal(lexTrap.failed, false)
  assert.equal(lexTrap.shouldPromote, false)
  assert.equal(lexTrap.reason, 'already-up-to-date')

  // Prerelease candidate never touches :latest
  const preDecision = evaluateLatestPromotion({
    candidateVersion: '0.5.0-beta.1',
    existingTags: ['v0.4.1'],
    repository: repo,
    inspectTag: lexReg.inspectTag,
  })
  assert.equal(preDecision.failed, false)
  assert.equal(preDecision.shouldPromote, false)
  assert.equal(preDecision.reason, 'prerelease-or-non-semver')
  assert.deepEqual(preDecision.targets, [])

  // Per-registry independence: GHCR is at 0.4.2 (protected), Docker Hub has no :latest yet
  const splitReg = createMemoryRegistry({
    [`${ghcr}:latest`]: { status: 'ok', version: '0.4.2' },
    [`${ghcr}:0.4.1`]: { status: 'ok', version: '0.4.1' },
    [`${dh}:0.4.1`]: { status: 'ok', version: '0.4.1' },
  })
  const splitDecision = evaluateLatestPromotion({
    candidateVersion: '0.4.1',
    existingTags: ['v0.4.1'],
    repository: repo,
    dockerhubUsername: 'alice',
    dockerhubToken: 'token',
    dockerImageName: dh,
    inspectTag: splitReg.inspectTag,
  })
  assert.equal(splitDecision.failed, false)
  assert.equal(splitDecision.shouldPromote, true)
  assert.deepEqual(splitDecision.targets.map(t => ({ registry: t.registry, version: t.version })), [
    { registry: 'dockerhub', version: '0.4.1' },
  ])

  // Registry inspect error fails closed and never overwrites :latest
  const errReg = createMemoryRegistry({
    [`${ghcr}:latest`]: { status: 'error', error: 'HTTP 503 Service Unavailable' },
    [`${ghcr}:0.4.1`]: { status: 'ok', version: '0.4.1' },
  })
  const errDecision = evaluateLatestPromotion({
    candidateVersion: '0.4.1',
    existingTags: ['v0.4.1'],
    repository: repo,
    inspectTag: errReg.inspectTag,
  })
  assert.equal(errDecision.failed, true)
  assert.equal(errDecision.shouldPromote, false)
  assert.deepEqual(errDecision.targets, [])
  assert.equal(errDecision.reason, 'registry-inspect-error')
})

test('registry inspect parser, digest reader, and error classifier handle OCI indexes, config labels, 404, and transient errors', () => {
  assert.equal(extractOciVersionFromPayload({ annotations: { [OCI_VERSION_KEY]: '0.4.2' } }), '0.4.2')
  assert.equal(extractOciVersionFromPayload({ manifests: [{ annotations: { [OCI_VERSION_KEY]: '0.4.3' } }] }), '0.4.3')
  assert.equal(extractOciVersionFromPayload({ config: { Labels: { [OCI_VERSION_KEY]: '0.4.4' } } }), '0.4.4')
  assert.equal(extractOciVersionFromPayload({ 'linux/amd64': { config: { Labels: { [OCI_VERSION_KEY]: '0.4.5' } } } }), '0.4.5')

  assert.equal(classifyInspectError('ERROR: ghcr.io/tleon-h/leon-panel:latest: not found'), 'not_found')
  assert.equal(classifyInspectError('manifest unknown: manifest unknown'), 'not_found')
  assert.equal(classifyInspectError('UNAUTHORIZED: authentication required (401)'), 'error')
  assert.equal(classifyInspectError('denied: requested access to the resource is denied (403)'), 'error')
  assert.equal(classifyInspectError('429 Too Many Requests'), 'error')
  assert.equal(classifyInspectError('503 Service Unavailable'), 'error')
  assert.equal(classifyInspectError('dial tcp: connection refused'), 'error')

  // Fallback to --format {{json .Image}} when raw manifest lacks index annotations
  const calls: string[][] = []
  const inspected = inspectRegistryTag('ghcr.io/tleon-h/leon-panel:latest', {
    runner: (_cmd: string, args: string[]) => {
      calls.push(args)
      if (args.includes('--raw'))
        return JSON.stringify({ mediaType: 'application/vnd.oci.image.index.v1+json', manifests: [] })
      return JSON.stringify({ 'linux/amd64': { config: { Labels: { [OCI_VERSION_KEY]: '0.4.2' } } } })
    },
  })
  assert.equal(inspected.status, 'ok')
  assert.equal(inspected.version, '0.4.2')
  assert.equal(calls.length, 2)

  // Missing OCI version metadata automatically fetches manifest digest via {{.Manifest.Digest}}
  const legacyInspected = inspectRegistryTag('ghcr.io/tleon-h/leon-panel:latest', {
    runner: (_cmd: string, args: string[]) => {
      if (args.includes('{{.Manifest.Digest}}'))
        return `${DIGEST_040}\n`
      return JSON.stringify({ config: { Labels: {} } })
    },
  })
  assert.equal(legacyInspected.status, 'no_semver_metadata')
  assert.equal(legacyInspected.digest, DIGEST_040)

  // Unrecognized digest output fails closed
  const badDigestInspected = inspectRegistryTag('ghcr.io/tleon-h/leon-panel:latest', {
    runner: (_cmd: string, args: string[]) => {
      if (args.includes('{{.Manifest.Digest}}'))
        return 'not-a-digest\n'
      return JSON.stringify({ config: { Labels: {} } })
    },
  })
  assert.equal(badDigestInspected.status, 'error')

  // Partial Docker Hub config skipped gracefully
  const partial = resolveImageTargets({
    repository: 'Tleon-H/leon-panel',
    imageTag: '0.4.1',
    dockerhubUsername: 'alice',
    dockerhubToken: '',
    dockerImageName: 'alice/leon-panel',
  })
  assert.equal(partial.ghcrImage, 'ghcr.io/tleon-h/leon-panel')
  assert.equal(partial.dockerhubEnabled, false)
  assert.deepEqual(partial.versionedTags, ['ghcr.io/tleon-h/leon-panel:0.4.1'])

  // executePromotion invokes docker buildx imagetools create with OCI annotations
  const recordedCalls: Array<{ cmd: string; args: string[] }> = []
  const decision = evaluateLatestPromotion({
    candidateVersion: '0.4.2',
    existingTags: ['v0.4.1', 'v0.4.2'],
    repository: 'Tleon-H/leon-panel',
    dockerhubUsername: 'alice',
    dockerhubToken: 'token',
    dockerImageName: 'alice/leon-panel',
    inspectTag: createMemoryRegistry({
      'ghcr.io/tleon-h/leon-panel:0.4.2': { status: 'ok', version: '0.4.2' },
      'alice/leon-panel:0.4.2': { status: 'ok', version: '0.4.2' },
    }).inspectTag,
  })
  executePromotion(decision, {
    dryRun: false,
    runner: (cmd: string, args: string[]) => {
      recordedCalls.push({ cmd, args })
    },
  })
  assert.deepEqual(recordedCalls, [
    {
      cmd: 'docker',
      args: [
        'buildx', 'imagetools', 'create',
        '--annotation', 'index:org.opencontainers.image.version=0.4.2',
        '--annotation', 'index:org.opencontainers.image.source=https://github.com/Tleon-H/leon-panel',
        '-t', 'ghcr.io/tleon-h/leon-panel:latest',
        'ghcr.io/tleon-h/leon-panel:0.4.2',
      ],
    },
    {
      cmd: 'docker',
      args: [
        'buildx', 'imagetools', 'create',
        '--annotation', 'index:org.opencontainers.image.version=0.4.2',
        '--annotation', 'index:org.opencontainers.image.source=https://github.com/Tleon-H/leon-panel',
        '-t', 'alice/leon-panel:latest',
        'alice/leon-panel:0.4.2',
      ],
    },
  ])

  assert.deepEqual(
    parseLsRemoteTags([
      'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\trefs/tags/v0.3.1',
      'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb\trefs/tags/v0.3.1^{}',
      'cccccccccccccccccccccccccccccccccccccccc\trefs/tags/v0.4.1',
      'dddddddddddddddddddddddddddddddddddddddd\trefs/heads/master',
    ].join('\n')),
    ['v0.3.1', 'v0.4.1'],
  )
})

test('resolve-latest-promotion CLI supports real git tags, mock registry, dry-run, fail-closed exit, and GITHUB_OUTPUT', () => {
  const dir = mkdtempSync(join(tmpdir(), 'leon-git-tags-'))
  try {
    execFileSync('git', ['init'], { cwd: dir, stdio: 'pipe' })
    execFileSync('git', ['config', 'user.email', 'test@leon.local'], { cwd: dir, stdio: 'pipe' })
    execFileSync('git', ['config', 'user.name', 'Leon Test'], { cwd: dir, stdio: 'pipe' })
    writeFileSync(join(dir, 'README.md'), 'init\n', 'utf8')
    execFileSync('git', ['add', 'README.md'], { cwd: dir, stdio: 'pipe' })
    execFileSync('git', ['commit', '-m', 'chore: init'], { cwd: dir, stdio: 'pipe' })
    for (const tag of ['v0.3.1', 'v0.9.0', 'v0.10.0', 'v0.11.0-beta.1'])
      execFileSync('git', ['tag', tag], { cwd: dir, stdio: 'pipe' })

    const mockSkipFile = join(dir, 'mock-skip.json')
    writeFileSync(mockSkipFile, JSON.stringify({
      'ghcr.io/tleon-h/leon-panel:latest': '0.10.0',
      'ghcr.io/tleon-h/leon-panel:0.10.0': '0.10.0',
      'ghcr.io/tleon-h/leon-panel:0.9.0': '0.9.0',
    }), 'utf8')

    const ghOutSkip = join(dir, 'gh-out-skip.txt')
    const skipJson = JSON.parse(execFileSync(
      process.execPath,
      [
        promoteLatestScript,
        '--version', '0.9.0',
        '--repo', 'Tleon-H/leon-panel',
        '--tags-from-git',
        '--cwd', dir,
        '--mock-registry', mockSkipFile,
        '--dry-run',
        '--json',
        '--github-output', ghOutSkip,
      ],
      { encoding: 'utf8', env: { ...process.env, DOCKERHUB_USERNAME: '', DOCKERHUB_TOKEN: '', DOCKER_IMAGE_NAME: '' } },
    ))
    assert.equal(skipJson.shouldPromote, false)
    assert.equal(skipJson.failed, false)
    assert.deepEqual(skipJson.commands, [])
    assert.match(readFileSync(ghOutSkip, 'utf8'), /should_promote=false/)

    const mockPromoteFile = join(dir, 'mock-promote.json')
    writeFileSync(mockPromoteFile, JSON.stringify({
      'ghcr.io/tleon-h/leon-panel:latest': '0.9.0',
      'ghcr.io/tleon-h/leon-panel:0.10.0': '0.10.0',
      'alice/leon-panel:latest': '0.9.0',
      'alice/leon-panel:0.10.0': '0.10.0',
    }), 'utf8')

    const ghOutPromote = join(dir, 'gh-out-promote.txt')
    const promoteJson = JSON.parse(execFileSync(
      process.execPath,
      [
        promoteLatestScript,
        '--version', '0.9.0',
        '--repo', 'Tleon-H/leon-panel',
        '--tags-from-git',
        '--cwd', dir,
        '--mock-registry', mockPromoteFile,
        '--dry-run',
        '--json',
        '--github-output', ghOutPromote,
      ],
      {
        encoding: 'utf8',
        env: {
          ...process.env,
          DOCKERHUB_USERNAME: 'alice',
          DOCKERHUB_TOKEN: 'token',
          DOCKER_IMAGE_NAME: 'alice/leon-panel',
        },
      },
    ))
    assert.equal(promoteJson.shouldPromote, true)
    assert.equal(promoteJson.commands.length, 2)
    assert.deepEqual(promoteJson.commands.map((c: { version: string }) => c.version), ['0.10.0', '0.10.0'])
    assert.match(readFileSync(ghOutPromote, 'utf8'), /should_promote=true/)

    // Fail-closed CLI exit code when registry inspection errors
    const mockErrorFile = join(dir, 'mock-error.json')
    writeFileSync(mockErrorFile, JSON.stringify({
      'ghcr.io/tleon-h/leon-panel:latest': { status: 'error', error: '401 Unauthorized' },
    }), 'utf8')
    assert.throws(() => execFileSync(
      process.execPath,
      [
        promoteLatestScript,
        '--version', '0.10.0',
        '--repo', 'Tleon-H/leon-panel',
        '--tags-from-git',
        '--cwd', dir,
        '--mock-registry', mockErrorFile,
        '--dry-run',
      ],
      { stdio: 'pipe', env: { ...process.env, DOCKERHUB_USERNAME: '', DOCKERHUB_TOKEN: '', DOCKER_IMAGE_NAME: '' } },
    ))
  }
  finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('release workflows queue pending promote-latest runs (queue: max), decouple GitHub Release, and stamp OCI annotations', () => {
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
  assert.match(stable, /index:org\.opencontainers\.image\.version=/)
  assert.match(stable, /manifest:org\.opencontainers\.image\.version=/)
  assert.match(stable, /scripts\/resolve-latest-promotion\.cjs/)
  assert.match(stable, /--targets-only/)
  assert.match(stable, /--tags-from-remote origin/)
  assert.match(stable, /--execute/)

  // Verify promote-latest concurrency preserves pending runs (group + cancel-in-progress: false + queue: max)
  const promoteStart = stable.indexOf('\n  promote-latest:')
  const releaseStart = stable.indexOf('\n  release:')
  assert.ok(promoteStart !== -1 && releaseStart > promoteStart)
  const promoteSection = stable.slice(promoteStart, releaseStart)
  assert.match(promoteSection, /concurrency:\s*\n\s+group:\s*release-latest-tag\s*\n\s+cancel-in-progress:\s*false\s*\n\s+queue:\s*max\b/)

  // Verify release job depends ONLY on docker (decoupled from promote-latest)
  const releaseSection = stable.slice(releaseStart)
  assert.match(releaseSection, /needs:\s*docker\b/)
  assert.doesNotMatch(releaseSection, /needs:.*promote-latest/)

  assert.match(beta, /-\s*'v\*-\*'/)
  assert.match(beta, /--prerelease/)
  assert.match(beta, /--latest=false/)
  assert.doesNotMatch(beta, /:latest\b/)
})
