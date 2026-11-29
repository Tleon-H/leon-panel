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
  buildPromotionCommands,
  compareSemverCore,
  evaluateLatestPromotion,
  executePromotion,
  findHighestStableSemver,
  parseLsRemoteTags,
  parseSemverCore,
  resolveImageTargets,
} = require('./resolve-latest-promotion.cjs')

function bumpPatch(version: string): string {
  const [major, minor, patch] = version.split('.').map(Number)
  return `${major}.${minor}.${patch + 1}`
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

test('repository integration reads current version dynamically without hardcoded version literals', () => {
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
  const currentNotes = extractReleaseNotes(updatelog, `v${currentVersion}`)
  assert.ok(currentNotes, `expected ## v${currentVersion} section in UPDATELOG.md`)
  assert.doesNotMatch(currentNotes, /^##\s+/m)
  assert.equal(extractReleaseNotes(updatelog, currentVersion), currentNotes)

  const v010 = extractReleaseNotes(updatelog, 'v0.1.0')
  assert.ok(v010, 'expected historical final section v0.1.0 to be extracted')
})

test('check-version and extract-release-notes succeed against an isolated simulated version bump fixture', () => {
  const bumpedVersion = '0.4.2'
  const fixtureDir = createTempRepoFixture(bumpedVersion)
  const mismatchedFixtureDir = createTempRepoFixture(bumpedVersion, { backendVersion: '0.4.1' })

  try {
    const cleanEnv = { ...process.env }
    delete cleanEnv.GITHUB_REF_TYPE
    delete cleanEnv.GITHUB_REF_NAME

    const { code, version } = validateVersion(fixtureDir)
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

    assert.equal(
      execFileSync(process.execPath, [checkVersionScript, '--root', fixtureDir, '--tag', `v${bumpedVersion}`, '--image-tag'], { env: cleanEnv, encoding: 'utf8' }).trim(),
      bumpedVersion,
    )
    assert.equal(
      execFileSync(process.execPath, [checkVersionScript, '--root', fixtureDir, '--prerelease', '--suffix', 'rc.2', '--image-tag'], { env: cleanEnv, encoding: 'utf8' }).trim(),
      `${bumpedVersion}-rc.2`,
    )

    const preEnv = { ...cleanEnv, GITHUB_REF_TYPE: 'tag', GITHUB_REF_NAME: `v${bumpedVersion}-beta.1` }
    assert.throws(() => execFileSync(process.execPath, [checkVersionScript, '--root', fixtureDir], { env: preEnv, stdio: 'pipe' }))
    assert.equal(
      execFileSync(process.execPath, [checkVersionScript, '--root', fixtureDir, '--prerelease', '--image-tag'], { env: preEnv, encoding: 'utf8' }).trim(),
      `${bumpedVersion}-beta.1`,
    )

    const outFile = join(fixtureDir, 'extracted-notes.md')
    execFileSync(process.execPath, [extractNotesScript, '--root', fixtureDir, '--tag', `v${bumpedVersion}`, '--output', outFile], { env: cleanEnv, stdio: 'pipe' })
    assert.equal(existsSync(outFile), true)
    assert.match(readFileSync(outFile, 'utf8'), /Simulated release notes for 0\.4\.2/)

    writeFileSync(outFile, 'stale content', 'utf8')
    execFileSync(process.execPath, [extractNotesScript, '--root', fixtureDir, '--tag', 'v9.9.9', '--output', outFile], { env: cleanEnv, stdio: 'pipe' })
    assert.equal(existsSync(outFile), false, 'stale output file should be removed when version is missing')

    assert.throws(() => execFileSync(process.execPath, [extractNotesScript, '--root', fixtureDir, '--tag', 'v9.9.9', '--strict'], { env: cleanEnv, stdio: 'pipe' }))
  }
  finally {
    rmSync(fixtureDir, { recursive: true, force: true })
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

test('resolve-latest-promotion enforces SemVer non-downgrade across first release, older rerun, out-of-order pushes, and prereleases', () => {
  assert.equal(parseSemverCore('v0.10.0')?.minor, 10)
  assert.equal(parseSemverCore('v0.10.0-beta.1'), null)
  assert.equal(parseSemverCore('not-a-version'), null)
  assert.ok(compareSemverCore(parseSemverCore('0.10.0'), parseSemverCore('0.9.0')) > 0, 'SemVer must compare numerically, not lexicographically')
  assert.equal(findHighestStableSemver(['v0.2.0', 'v0.9.0', 'v0.10.0', 'v0.11.0-beta.1', 'misc'])?.version, '0.10.0')

  const baseRepo = 'Tleon-H/leon-panel'

  // 1. First release (no existing stable tags, even if prerelease tags exist)
  const firstRelease = evaluateLatestPromotion({
    candidateVersion: '0.4.1',
    existingTags: ['v0.4.1-beta.1', 'notes'],
    repository: baseRepo,
  })
  assert.equal(firstRelease.shouldPromote, true)
  assert.equal(firstRelease.reason, 'first-stable-release')
  assert.equal(firstRelease.highestStableVersion, null)
  assert.deepEqual(firstRelease.targets.map(t => t.target), ['ghcr.io/tleon-h/leon-panel:latest'])

  // 2. Older version rerun (must NOT downgrade :latest on GHCR or Docker Hub)
  const olderRerun = evaluateLatestPromotion({
    candidateVersion: '0.4.1',
    existingTags: ['v0.3.1', 'v0.4.1', 'v0.4.2'],
    repository: baseRepo,
    dockerhubUsername: 'alice',
    dockerhubToken: 'secret-token',
    dockerImageName: 'alice/leon-panel',
  })
  assert.equal(olderRerun.shouldPromote, false)
  assert.equal(olderRerun.reason, 'older-than-highest-stable')
  assert.equal(olderRerun.highestStableVersion, '0.4.2')
  assert.deepEqual(olderRerun.targets, [])
  assert.deepEqual(buildPromotionCommands(olderRerun), [])

  // Numeric SemVer guard against lexicographical mistake (0.9.0 < 0.10.0)
  const lexTrap = evaluateLatestPromotion({
    candidateVersion: '0.9.0',
    existingTags: ['v0.9.0', 'v0.10.0'],
    repository: baseRepo,
  })
  assert.equal(lexTrap.shouldPromote, false)
  assert.equal(lexTrap.highestStableVersion, '0.10.0')

  // 3. Concurrent / out-of-order pushes (v0.4.1 and v0.4.2 both present on remote)
  const concurrentTags = ['v0.3.1', 'v0.4.1', 'v0.4.2']
  const lowerOutOfOrder = evaluateLatestPromotion({
    candidateVersion: 'v0.4.1',
    existingTags: concurrentTags,
    repository: baseRepo,
  })
  const higherOutOfOrder = evaluateLatestPromotion({
    candidateVersion: 'v0.4.2',
    existingTags: concurrentTags,
    repository: baseRepo,
  })
  assert.equal(lowerOutOfOrder.shouldPromote, false)
  assert.deepEqual(lowerOutOfOrder.targets, [])
  assert.equal(higherOutOfOrder.shouldPromote, true)
  assert.equal(higherOutOfOrder.reason, 'matches-highest-stable')
  assert.deepEqual(higherOutOfOrder.targets.map(t => t.source), ['ghcr.io/tleon-h/leon-panel:0.4.2'])

  // 4. Prerelease candidate (never touches :latest even if numerically higher)
  const prerelease = evaluateLatestPromotion({
    candidateVersion: '0.5.0-beta.1',
    existingTags: ['v0.4.1'],
    repository: baseRepo,
    dockerhubUsername: 'alice',
    dockerhubToken: 'secret-token',
    dockerImageName: 'alice/leon-panel',
  })
  assert.equal(prerelease.shouldPromote, false)
  assert.equal(prerelease.reason, 'prerelease-or-non-semver')
  assert.deepEqual(prerelease.targets, [])

  // Existing prerelease higher than candidate must NOT block stable promotion
  const stableWithHigherBeta = evaluateLatestPromotion({
    candidateVersion: '0.4.1',
    existingTags: ['v0.3.1', 'v0.4.1', 'v0.5.0-beta.1'],
    repository: baseRepo,
  })
  assert.equal(stableWithHigherBeta.shouldPromote, true)
  assert.equal(stableWithHigherBeta.highestStableVersion, '0.4.1')
})

test('resolve-latest-promotion gates GHCR vs Docker Hub targets and executes dry-run / mock promotion cleanly', () => {
  // Partial Docker Hub config must be skipped gracefully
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

  // Full Docker Hub config promotes both GHCR and Docker Hub multi-arch manifests
  const both = evaluateLatestPromotion({
    candidateVersion: '0.4.2',
    existingTags: ['v0.4.1', 'v0.4.2'],
    repository: 'Tleon-H/leon-panel',
    dockerhubUsername: 'alice',
    dockerhubToken: 'token',
    dockerImageName: 'alice/leon-panel',
  })
  assert.equal(both.shouldPromote, true)
  assert.equal(both.dockerhubEnabled, true)

  const recordedCalls: Array<{ cmd: string; args: string[] }> = []
  const executed = executePromotion(both, {
    dryRun: false,
    runner: (cmd: string, args: string[]) => {
      recordedCalls.push({ cmd, args })
    },
  })
  assert.equal(executed.length, 2)
  assert.deepEqual(recordedCalls, [
    {
      cmd: 'docker',
      args: ['buildx', 'imagetools', 'create', '-t', 'ghcr.io/tleon-h/leon-panel:latest', 'ghcr.io/tleon-h/leon-panel:0.4.2'],
    },
    {
      cmd: 'docker',
      args: ['buildx', 'imagetools', 'create', '-t', 'alice/leon-panel:latest', 'alice/leon-panel:0.4.2'],
    },
  ])

  // parseLsRemoteTags ignores peeled ^{} lines and non-tag refs
  const parsed = parseLsRemoteTags([
    'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\trefs/tags/v0.3.1',
    'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb\trefs/tags/v0.3.1^{}',
    'cccccccccccccccccccccccccccccccccccccccc\trefs/tags/v0.4.1',
    'dddddddddddddddddddddddddddddddddddddddd\trefs/heads/master',
  ].join('\n'))
  assert.deepEqual(parsed, ['v0.3.1', 'v0.4.1'])
})

test('resolve-latest-promotion CLI supports real git tags, dry-run, JSON output, and GITHUB_OUTPUT', () => {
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

    const ghOutSkip = join(dir, 'gh-out-skip.txt')
    const skipJson = JSON.parse(execFileSync(
      process.execPath,
      [
        promoteLatestScript,
        '--version', '0.9.0',
        '--repo', 'Tleon-H/leon-panel',
        '--tags-from-git',
        '--cwd', dir,
        '--dry-run',
        '--json',
        '--github-output', ghOutSkip,
      ],
      { encoding: 'utf8', env: { ...process.env, DOCKERHUB_USERNAME: '', DOCKERHUB_TOKEN: '', DOCKER_IMAGE_NAME: '' } },
    ))
    assert.equal(skipJson.shouldPromote, false)
    assert.equal(skipJson.highestStableVersion, '0.10.0')
    assert.deepEqual(skipJson.commands, [])
    assert.match(readFileSync(ghOutSkip, 'utf8'), /should_promote=false/)

    const ghOutPromote = join(dir, 'gh-out-promote.txt')
    const promoteJson = JSON.parse(execFileSync(
      process.execPath,
      [
        promoteLatestScript,
        '--version', '0.10.0',
        '--repo', 'Tleon-H/leon-panel',
        '--tags-from-git',
        '--cwd', dir,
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
    const outText = readFileSync(ghOutPromote, 'utf8')
    assert.match(outText, /should_promote=true/)
    assert.match(outText, /dockerhub_enabled=true/)
  }
  finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('release workflows use modern actions, serialized SemVer :latest promotion, GHCR + optional Docker Hub, and non-overlapping triggers', () => {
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
  assert.match(stable, /promote-latest:/)
  assert.match(stable, /group:\s*release-latest-tag/)
  assert.match(stable, /scripts\/resolve-latest-promotion\.cjs/)
  assert.match(stable, /--targets-only/)
  assert.match(stable, /--tags-from-remote origin/)
  assert.match(stable, /--execute/)

  assert.match(beta, /-\s*'v\*-\*'/)
  assert.match(beta, /--prerelease/)
  assert.match(beta, /--latest=false/)
  assert.doesNotMatch(beta, /:latest\b/)
})
