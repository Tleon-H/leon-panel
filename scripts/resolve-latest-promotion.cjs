const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const fs = require('node:fs')

const SEMVER_CORE_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/
const DIGEST_RE = /^sha256:[0-9a-f]{64}$/i
const OCI_VERSION_KEY = 'org.opencontainers.image.version'
const NOT_FOUND_ERROR_RE = /\b(not found|manifest unknown|manifest_unknown|name_unknown)\b/i
const TRANSIENT_OR_AUTH_ERROR_RE = /\b(unauthorized|denied|forbidden|timeout|timed out|connection refused|temporary failure|no such host|too many requests|service unavailable|bad gateway|gateway timeout|internal server error|401|403|429|5\d\d)\b/i

function parseSemverCore(raw) {
  if (typeof raw !== 'string')
    return null
  const normalized = raw.trim().replace(/^v/, '')
  const match = SEMVER_CORE_RE.exec(normalized)
  if (!match)
    return null
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    version: normalized,
  }
}

function normalizeDigest(raw) {
  if (typeof raw !== 'string')
    return null
  const trimmed = raw.trim().toLowerCase()
  return DIGEST_RE.test(trimmed) ? trimmed : null
}

function compareSemverCore(a, b) {
  if (a.major !== b.major)
    return a.major - b.major
  if (a.minor !== b.minor)
    return a.minor - b.minor
  return a.patch - b.patch
}

function findHighestStableSemver(tags) {
  let highest = null
  for (const tag of tags) {
    const parsed = parseSemverCore(tag)
    if (!parsed)
      continue
    if (!highest || compareSemverCore(parsed, highest) > 0)
      highest = parsed
  }
  return highest
}

function collectStableCandidatesDescending(existingTags, candidateVersion) {
  const byVersion = new Map()
  for (const tag of existingTags || []) {
    const parsed = parseSemverCore(tag)
    if (parsed && !byVersion.has(parsed.version))
      byVersion.set(parsed.version, parsed)
  }
  const candidateParsed = parseSemverCore(candidateVersion)
  if (candidateParsed && !byVersion.has(candidateParsed.version))
    byVersion.set(candidateParsed.version, candidateParsed)

  return Array.from(byVersion.values()).sort((a, b) => compareSemverCore(b, a))
}

function parseLsRemoteTags(output) {
  const tags = []
  for (const line of String(output || '').split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed)
      continue
    const parts = trimmed.split(/\s+/)
    const ref = parts[1]
    if (!ref || !ref.startsWith('refs/tags/') || ref.endsWith('^{}'))
      continue
    tags.push(ref.slice('refs/tags/'.length))
  }
  return tags
}

function readGitTags({ mode, remote = 'origin', cwd = process.cwd() }) {
  if (mode === 'remote') {
    const out = execFileSync('git', ['ls-remote', '--tags', '--refs', remote], {
      cwd,
      encoding: 'utf8',
    })
    return parseLsRemoteTags(out)
  }
  const out = execFileSync('git', ['tag', '-l'], {
    cwd,
    encoding: 'utf8',
  })
  return out
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean)
}

function resolveImageTargets({
  repository,
  imageTag,
  dockerhubUsername = '',
  dockerhubToken = '',
  dockerImageName = '',
}) {
  assert.equal(typeof repository === 'string' && repository.trim().length > 0, true, 'Repository must be non-empty (owner/repo)')
  assert.equal(typeof imageTag === 'string' && imageTag.trim().length > 0, true, 'Image tag must be non-empty')

  const cleanTag = imageTag.trim()
  const ghcrImage = `ghcr.io/${repository.trim().toLowerCase()}`
  const dhUser = typeof dockerhubUsername === 'string' ? dockerhubUsername.trim() : ''
  const dhToken = typeof dockerhubToken === 'string' ? dockerhubToken.trim() : ''
  const dhImage = typeof dockerImageName === 'string' ? dockerImageName.trim() : ''
  const dockerhubEnabled = Boolean(dhUser && dhToken && dhImage)

  const registries = [
    { registry: 'ghcr', image: ghcrImage },
  ]
  const versionedTags = [`${ghcrImage}:${cleanTag}`]
  const latestTargets = [
    {
      registry: 'ghcr',
      image: ghcrImage,
      source: `${ghcrImage}:${cleanTag}`,
      target: `${ghcrImage}:latest`,
    },
  ]

  if (dockerhubEnabled) {
    registries.push({ registry: 'dockerhub', image: dhImage })
    versionedTags.push(`${dhImage}:${cleanTag}`)
    latestTargets.push({
      registry: 'dockerhub',
      image: dhImage,
      source: `${dhImage}:${cleanTag}`,
      target: `${dhImage}:latest`,
    })
  }

  return {
    ghcrImage,
    dockerhubEnabled,
    dockerhubImage: dockerhubEnabled ? dhImage : null,
    registries,
    versionedTags,
    latestTargets,
  }
}

function extractOciVersionFromPayload(payload) {
  if (!payload || typeof payload !== 'object')
    return null

  const directAnnotation = payload.annotations && payload.annotations[OCI_VERSION_KEY]
  if (typeof directAnnotation === 'string' && directAnnotation.trim())
    return directAnnotation.trim()

  const directLabel = payload.config && payload.config.Labels && payload.config.Labels[OCI_VERSION_KEY]
  if (typeof directLabel === 'string' && directLabel.trim())
    return directLabel.trim()

  if (Array.isArray(payload.manifests)) {
    for (const manifest of payload.manifests) {
      const manifestAnnotation = manifest && manifest.annotations && manifest.annotations[OCI_VERSION_KEY]
      if (typeof manifestAnnotation === 'string' && manifestAnnotation.trim())
        return manifestAnnotation.trim()
    }
  }

  for (const value of Object.values(payload)) {
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      const nestedLabel = value.config && value.config.Labels && value.config.Labels[OCI_VERSION_KEY]
      if (typeof nestedLabel === 'string' && nestedLabel.trim())
        return nestedLabel.trim()
    }
  }

  return null
}

function classifyInspectError(errorOutput) {
  const message = String(errorOutput || '').trim()
  if (TRANSIENT_OR_AUTH_ERROR_RE.test(message))
    return 'error'
  if (NOT_FOUND_ERROR_RE.test(message))
    return 'not_found'
  return 'error'
}

function inspectManifestDigest(imageRef, runner = execFileSync) {
  try {
    const out = runner('docker', ['buildx', 'imagetools', 'inspect', '--format', '{{.Manifest.Digest}}', imageRef], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    const digest = normalizeDigest(out)
    if (!digest)
      return { ok: false, error: `Unrecognized manifest digest output for ${imageRef}: ${String(out || '').trim()}` }
    return { ok: true, digest }
  }
  catch (err) {
    const errText = [err && err.stderr, err && err.stdout, err && err.message].filter(Boolean).join('\n')
    return { ok: false, error: errText.trim() || `Failed to inspect digest for ${imageRef}` }
  }
}

function inspectRegistryTag(imageRef, options = {}) {
  const { runner = execFileSync, includeDigest = false } = options
  let rawStdout = ''
  try {
    rawStdout = runner('docker', ['buildx', 'imagetools', 'inspect', '--raw', imageRef], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    })
  }
  catch (err) {
    const errText = [err && err.stderr, err && err.stdout, err && err.message].filter(Boolean).join('\n')
    const kind = classifyInspectError(errText)
    if (kind === 'not_found')
      return { status: 'not_found', imageRef }
    return { status: 'error', imageRef, error: errText.trim() || 'Registry inspect failed' }
  }

  let parsedVersion = null
  try {
    const rawJson = JSON.parse(rawStdout)
    const rawVersion = extractOciVersionFromPayload(rawJson)
    parsedVersion = parseSemverCore(rawVersion)
  }
  catch {
    return { status: 'error', imageRef, error: 'Failed to parse registry manifest JSON' }
  }

  if (!parsedVersion) {
    // Fallback: inspect image config Labels (covers images without index-level annotations)
    try {
      const configStdout = runner('docker', ['buildx', 'imagetools', 'inspect', '--format', '{{json .Image}}', imageRef], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      const configJson = JSON.parse(configStdout)
      const labelVersion = extractOciVersionFromPayload(configJson)
      parsedVersion = parseSemverCore(labelVersion)
    }
    catch (err) {
      const errText = [err && err.stderr, err && err.stdout, err && err.message].filter(Boolean).join('\n')
      return { status: 'error', imageRef, error: errText.trim() || 'Registry config inspect failed' }
    }
  }

  let digest = null
  if (includeDigest || !parsedVersion) {
    const digestResult = inspectManifestDigest(imageRef, runner)
    if (!digestResult.ok)
      return { status: 'error', imageRef, error: digestResult.error }
    digest = digestResult.digest
  }

  if (parsedVersion) {
    return {
      status: 'ok',
      imageRef,
      version: parsedVersion.version,
      parsed: parsedVersion,
      ...(digest ? { digest } : {}),
    }
  }

  return {
    status: 'no_semver_metadata',
    imageRef,
    digest,
  }
}

function reconcileRegistryLatest({
  registry,
  image,
  candidateVersion,
  existingTags = [],
  inspectTag,
  repository,
}) {
  const candidateParsed = parseSemverCore(candidateVersion)
  const highestGitTag = findHighestStableSemver(existingTags)
  const latestRef = `${image}:latest`

  if (!candidateParsed) {
    return {
      registry,
      image,
      shouldPromote: false,
      failed: false,
      reason: 'prerelease-or-non-semver',
      currentLatestStatus: 'skipped',
      currentLatestVersion: null,
      selectedVersion: null,
      highestGitStableVersion: highestGitTag ? highestGitTag.version : null,
      source: null,
      target: latestRef,
    }
  }

  const latestInspection = inspectTag(latestRef, { includeDigest: false })
  if (!latestInspection || latestInspection.status === 'error') {
    return {
      registry,
      image,
      shouldPromote: false,
      failed: true,
      reason: 'registry-inspect-error',
      error: (latestInspection && latestInspection.error) || `Failed to inspect ${latestRef}`,
      currentLatestStatus: 'error',
      currentLatestVersion: null,
      selectedVersion: null,
      highestGitStableVersion: highestGitTag ? highestGitTag.version : null,
      source: null,
      target: latestRef,
    }
  }

  const candidatesDesc = collectStableCandidatesDescending(existingTags, candidateParsed.version)

  let currentLatestParsed = latestInspection.status === 'ok'
    ? (latestInspection.parsed || parseSemverCore(latestInspection.version))
    : null
  let currentLatestVersion = currentLatestParsed ? currentLatestParsed.version : null
  let matchedUnannotatedByDigest = false

  // When existing :latest lacks OCI SemVer metadata (e.g. legacy pre-PR image), safely resolve its
  // version floor by matching its manifest digest against known stable tags in the SAME registry.
  // If no known stable version matches the digest, preserve existing :latest without overwriting it.
  if (latestInspection.status === 'no_semver_metadata') {
    const latestDigest = normalizeDigest(latestInspection.digest)
    if (!latestDigest) {
      return {
        registry,
        image,
        shouldPromote: false,
        failed: false,
        reason: 'unannotated-latest-digest-unmatched',
        warning: `Existing ${latestRef} has no ${OCI_VERSION_KEY} SemVer metadata and no readable digest; preserving existing :latest without overwriting.`,
        currentLatestStatus: 'no_semver_metadata',
        currentLatestVersion: null,
        currentLatestDigest: null,
        selectedVersion: null,
        highestGitStableVersion: highestGitTag ? highestGitTag.version : null,
        source: null,
        target: latestRef,
      }
    }

    let highestPublished = null
    let matchedFloor = null
    for (const candidate of candidatesDesc) {
      const versionRef = `${image}:${candidate.version}`
      const tagInspection = inspectTag(versionRef, { includeDigest: true })
      if (!tagInspection || tagInspection.status === 'error') {
        return {
          registry,
          image,
          shouldPromote: false,
          failed: true,
          reason: 'registry-inspect-error',
          error: (tagInspection && tagInspection.error) || `Failed to inspect ${versionRef}`,
          currentLatestStatus: 'no_semver_metadata',
          currentLatestVersion: null,
          currentLatestDigest: latestDigest,
          selectedVersion: null,
          highestGitStableVersion: highestGitTag ? highestGitTag.version : null,
          source: null,
          target: latestRef,
        }
      }

      if (tagInspection.status === 'not_found')
        continue

      if (!highestPublished)
        highestPublished = candidate

      const candidateDigest = normalizeDigest(tagInspection.digest)
      if (!matchedFloor && candidateDigest && candidateDigest === latestDigest)
        matchedFloor = candidate
    }

    if (!matchedFloor) {
      return {
        registry,
        image,
        shouldPromote: false,
        failed: false,
        reason: 'unannotated-latest-digest-unmatched',
        warning: `Existing ${latestRef} has no ${OCI_VERSION_KEY} SemVer metadata and its digest (${latestDigest}) matched no known stable version; preserving existing :latest without overwriting.`,
        currentLatestStatus: 'no_semver_metadata',
        currentLatestVersion: null,
        currentLatestDigest: latestDigest,
        selectedVersion: null,
        highestGitStableVersion: highestGitTag ? highestGitTag.version : null,
        source: null,
        target: latestRef,
      }
    }

    currentLatestParsed = matchedFloor
    currentLatestVersion = matchedFloor.version
    matchedUnannotatedByDigest = true

    if (!highestPublished) {
      return {
        registry,
        image,
        shouldPromote: false,
        failed: false,
        reason: 'no-published-stable-candidate',
        currentLatestStatus: 'no_semver_metadata',
        currentLatestVersion,
        currentLatestDigest: latestDigest,
        selectedVersion: null,
        highestGitStableVersion: highestGitTag ? highestGitTag.version : null,
        source: null,
        target: latestRef,
      }
    }

    const cmp = compareSemverCore(highestPublished, currentLatestParsed)
    if (cmp < 0) {
      return {
        registry,
        image,
        shouldPromote: false,
        failed: false,
        reason: 'older-than-registry-latest',
        currentLatestStatus: 'no_semver_metadata',
        currentLatestVersion,
        currentLatestDigest: latestDigest,
        selectedVersion: null,
        highestGitStableVersion: highestGitTag ? highestGitTag.version : null,
        source: null,
        target: latestRef,
      }
    }
    if (cmp === 0 && highestPublished.version !== candidateParsed.version) {
      return {
        registry,
        image,
        shouldPromote: false,
        failed: false,
        reason: 'already-up-to-date',
        currentLatestStatus: 'no_semver_metadata',
        currentLatestVersion,
        currentLatestDigest: latestDigest,
        selectedVersion: highestPublished.version,
        highestGitStableVersion: highestGitTag ? highestGitTag.version : null,
        source: null,
        target: latestRef,
      }
    }

    const reason = cmp > 0
      ? (highestPublished.version !== candidateParsed.version ? 'reconciled-higher-over-unannotated-latest' : 'upgraded-unannotated-latest-by-digest-match')
      : 'refreshed-highest-stable'

    return {
      registry,
      image,
      shouldPromote: true,
      failed: false,
      reason,
      currentLatestStatus: 'no_semver_metadata',
      currentLatestVersion,
      currentLatestDigest: latestDigest,
      matchedUnannotatedByDigest,
      selectedVersion: highestPublished.version,
      highestGitStableVersion: highestGitTag ? highestGitTag.version : null,
      source: `${image}:${highestPublished.version}`,
      target: latestRef,
      repository,
    }
  }

  // Standard path (:latest is either not_found or ok with readable SemVer).
  // Walk descending by numeric SemVer to find the highest PUBLISHED stable image in this registry.
  let selected = null
  for (const candidate of candidatesDesc) {
    if (currentLatestParsed && compareSemverCore(candidate, currentLatestParsed) < 0)
      break

    const versionRef = `${image}:${candidate.version}`
    const tagInspection = inspectTag(versionRef, { includeDigest: false })
    if (!tagInspection || tagInspection.status === 'error') {
      return {
        registry,
        image,
        shouldPromote: false,
        failed: true,
        reason: 'registry-inspect-error',
        error: (tagInspection && tagInspection.error) || `Failed to inspect ${versionRef}`,
        currentLatestStatus: latestInspection.status,
        currentLatestVersion,
        selectedVersion: null,
        highestGitStableVersion: highestGitTag ? highestGitTag.version : null,
        source: null,
        target: latestRef,
      }
    }

    if (tagInspection.status === 'not_found')
      continue

    selected = candidate
    break
  }

  if (!selected) {
    const reason = currentLatestParsed ? 'older-than-registry-latest' : 'no-published-stable-candidate'
    return {
      registry,
      image,
      shouldPromote: false,
      failed: false,
      reason,
      currentLatestStatus: latestInspection.status,
      currentLatestVersion,
      selectedVersion: null,
      highestGitStableVersion: highestGitTag ? highestGitTag.version : null,
      source: null,
      target: latestRef,
    }
  }

  if (currentLatestParsed) {
    const cmp = compareSemverCore(selected, currentLatestParsed)
    if (cmp < 0) {
      return {
        registry,
        image,
        shouldPromote: false,
        failed: false,
        reason: 'older-than-registry-latest',
        currentLatestStatus: latestInspection.status,
        currentLatestVersion,
        selectedVersion: null,
        highestGitStableVersion: highestGitTag ? highestGitTag.version : null,
        source: null,
        target: latestRef,
      }
    }
    if (cmp === 0 && selected.version !== candidateParsed.version) {
      return {
        registry,
        image,
        shouldPromote: false,
        failed: false,
        reason: 'already-up-to-date',
        currentLatestStatus: latestInspection.status,
        currentLatestVersion,
        selectedVersion: selected.version,
        highestGitStableVersion: highestGitTag ? highestGitTag.version : null,
        source: null,
        target: latestRef,
      }
    }
  }

  let reason = 'newer-than-registry-latest'
  if (latestInspection.status === 'not_found')
    reason = 'first-stable-release'
  else if (selected.version !== candidateParsed.version)
    reason = 'reconciled-higher-published-version'
  else if (currentLatestParsed && compareSemverCore(selected, currentLatestParsed) === 0)
    reason = 'refreshed-highest-stable'

  return {
    registry,
    image,
    shouldPromote: true,
    failed: false,
    reason,
    currentLatestStatus: latestInspection.status,
    currentLatestVersion,
    selectedVersion: selected.version,
    highestGitStableVersion: highestGitTag ? highestGitTag.version : null,
    source: `${image}:${selected.version}`,
    target: latestRef,
    repository,
  }
}

function evaluateLatestPromotion({
  candidateVersion,
  existingTags = [],
  repository,
  dockerhubUsername = '',
  dockerhubToken = '',
  dockerImageName = '',
  inspectTag,
}) {
  const candidateParsed = parseSemverCore(candidateVersion)
  const highestExisting = findHighestStableSemver(existingTags)
  const imageTargets = resolveImageTargets({
    repository,
    imageTag: candidateParsed ? candidateParsed.version : String(candidateVersion || '').trim().replace(/^v/, ''),
    dockerhubUsername,
    dockerhubToken,
    dockerImageName,
  })

  if (!candidateParsed) {
    return {
      shouldPromote: false,
      failed: false,
      reason: 'prerelease-or-non-semver',
      candidateVersion: String(candidateVersion || '').trim(),
      highestStableVersion: highestExisting ? highestExisting.version : null,
      ghcrImage: imageTargets.ghcrImage,
      dockerhubEnabled: imageTargets.dockerhubEnabled,
      dockerhubImage: imageTargets.dockerhubImage,
      registries: [],
      targets: [],
    }
  }

  const effectiveInspectTag = inspectTag || ((ref, opts) => inspectRegistryTag(ref, opts))

  const registryResults = imageTargets.registries.map(entry =>
    reconcileRegistryLatest({
      registry: entry.registry,
      image: entry.image,
      candidateVersion: candidateParsed.version,
      existingTags,
      inspectTag: effectiveInspectTag,
      repository,
    }),
  )

  const failedResults = registryResults.filter(r => r.failed)
  const promoteTargets = registryResults
    .filter(r => r.shouldPromote && !r.failed)
    .map(r => ({
      registry: r.registry,
      image: r.image,
      version: r.selectedVersion,
      source: r.source,
      target: r.target,
      reason: r.reason,
      repository,
    }))

  const anyFailed = failedResults.length > 0
  const shouldPromote = promoteTargets.length > 0
  let summaryReason = 'no-promotion-needed'
  if (anyFailed)
    summaryReason = 'registry-inspect-error'
  else if (shouldPromote)
    summaryReason = promoteTargets[0].reason
  else if (registryResults.length > 0)
    summaryReason = registryResults[0].reason

  return {
    shouldPromote,
    failed: anyFailed,
    reason: summaryReason,
    candidateVersion: candidateParsed.version,
    highestStableVersion: highestExisting ? highestExisting.version : null,
    ghcrImage: imageTargets.ghcrImage,
    dockerhubEnabled: imageTargets.dockerhubEnabled,
    dockerhubImage: imageTargets.dockerhubImage,
    registries: registryResults,
    targets: promoteTargets,
  }
}

function buildPromotionCommands(decision) {
  if (!decision.shouldPromote || !Array.isArray(decision.targets))
    return []
  return decision.targets.map((entry) => {
    const args = [
      'buildx',
      'imagetools',
      'create',
      '--annotation',
      `index:${OCI_VERSION_KEY}=${entry.version}`,
    ]
    if (entry.repository)
      args.push('--annotation', `index:org.opencontainers.image.source=https://github.com/${entry.repository}`)
    args.push('-t', entry.target, entry.source)
    return {
      registry: entry.registry,
      version: entry.version,
      command: 'docker',
      args,
      source: entry.source,
      target: entry.target,
    }
  })
}

function executePromotion(decision, options = {}) {
  const { dryRun = false, runner = execFileSync } = options
  const commands = buildPromotionCommands(decision)
  const executed = []
  for (const cmd of commands) {
    if (!dryRun)
      runner(cmd.command, cmd.args, { stdio: 'inherit' })
    executed.push(cmd)
  }
  return executed
}

function appendGithubOutput(outputPath, entries) {
  const lines = []
  for (const [key, value] of Object.entries(entries)) {
    if (Array.isArray(value)) {
      lines.push(`${key}<<EOF`)
      for (const item of value)
        lines.push(String(item))
      lines.push('EOF')
    }
    else {
      lines.push(`${key}=${value ?? ''}`)
    }
  }
  fs.appendFileSync(outputPath, `${lines.join('\n')}\n`, 'utf8')
}

function getOptionValue(argv, flag) {
  const index = argv.indexOf(flag)
  if (index === -1)
    return undefined
  const value = argv[index + 1]
  assert.equal(typeof value === 'string' && value.length > 0 && !value.startsWith('--'), true, `Missing value for ${flag}`)
  return value
}

function createStaticInspector(mockFilePath) {
  const data = JSON.parse(fs.readFileSync(mockFilePath, 'utf8'))
  return (imageRef) => {
    const entry = data[imageRef]
    if (!entry)
      return { status: 'not_found', imageRef }
    if (typeof entry === 'string') {
      const parsed = parseSemverCore(entry)
      return parsed
        ? { status: 'ok', imageRef, version: parsed.version, parsed }
        : { status: 'no_semver_metadata', imageRef }
    }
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
  }
}

function runCli(argv = process.argv.slice(2), env = process.env) {
  const targetsOnly = argv.includes('--targets-only')
  const jsonOutput = argv.includes('--json')
  const execute = argv.includes('--execute')
  const dryRun = argv.includes('--dry-run')
  const githubOutputPath = getOptionValue(argv, '--github-output')
  const cwd = getOptionValue(argv, '--cwd') || process.cwd()
  const mockRegistryPath = getOptionValue(argv, '--mock-registry')

  const repository = getOptionValue(argv, '--repo') || env.GITHUB_REPOSITORY
  const versionArg = getOptionValue(argv, '--version') || getOptionValue(argv, '--tag') || env.IMAGE_TAG

  const dockerhubUsername = env.DOCKERHUB_USERNAME || ''
  const dockerhubToken = env.DOCKERHUB_TOKEN || ''
  const dockerImageName = env.DOCKER_IMAGE_NAME || ''

  if (targetsOnly) {
    const resolved = resolveImageTargets({
      repository,
      imageTag: versionArg,
      dockerhubUsername,
      dockerhubToken,
      dockerImageName,
    })

    if (githubOutputPath) {
      appendGithubOutput(githubOutputPath, {
        ghcr_image: resolved.ghcrImage,
        dockerhub_enabled: String(resolved.dockerhubEnabled),
        dockerhub_image: resolved.dockerhubImage || '',
        tags: resolved.versionedTags,
      })
    }

    if (jsonOutput) {
      process.stdout.write(`${JSON.stringify(resolved, null, 2)}\n`)
    }
    else {
      if (resolved.dockerhubEnabled)
        console.log(`Docker Hub publishing enabled for ${resolved.dockerhubImage}.`)
      else
        console.log('Docker Hub credentials/variable (DOCKERHUB_USERNAME, DOCKERHUB_TOKEN, DOCKER_IMAGE_NAME) are not fully configured; skipping Docker Hub and publishing to GHCR only.')
      console.log(`Resolved versioned tags: ${resolved.versionedTags.join(', ')}`)
    }

    return resolved
  }

  let existingTags = []
  const explicitTags = getOptionValue(argv, '--tags')
  if (explicitTags !== undefined) {
    existingTags = explicitTags
      .split(',')
      .map(t => t.trim())
      .filter(Boolean)
  }
  else if (argv.includes('--tags-empty')) {
    existingTags = []
  }
  else if (argv.includes('--tags-from-remote')) {
    const remoteIndex = argv.indexOf('--tags-from-remote')
    const nextArg = argv[remoteIndex + 1]
    const remote = (nextArg && !nextArg.startsWith('--')) ? nextArg : 'origin'
    existingTags = readGitTags({ mode: 'remote', remote, cwd })
  }
  else if (argv.includes('--tags-from-git')) {
    existingTags = readGitTags({ mode: 'local', cwd })
  }

  const inspectTag = mockRegistryPath ? createStaticInspector(mockRegistryPath) : undefined

  const decision = evaluateLatestPromotion({
    candidateVersion: versionArg,
    existingTags,
    repository,
    dockerhubUsername,
    dockerhubToken,
    dockerImageName,
    inspectTag,
  })

  if (githubOutputPath) {
    appendGithubOutput(githubOutputPath, {
      should_promote: String(decision.shouldPromote),
      failed: String(decision.failed),
      reason: decision.reason,
      candidate_version: decision.candidateVersion,
      highest_stable_version: decision.highestStableVersion || '',
      ghcr_image: decision.ghcrImage,
      dockerhub_enabled: String(decision.dockerhubEnabled),
      dockerhub_image: decision.dockerhubImage || '',
    })
  }

  const commands = buildPromotionCommands(decision)

  if ((execute || dryRun) && commands.length > 0)
    executePromotion(decision, { dryRun })

  if (jsonOutput) {
    process.stdout.write(`${JSON.stringify({ ...decision, commands }, null, 2)}\n`)
  }
  else {
    for (const reg of decision.registries) {
      if (reg.failed)
        console.error(`[${reg.registry}] Failed closed (will not overwrite :latest): ${reg.error}`)
      else if (reg.warning)
        console.warn(`[${reg.registry}] ${reg.warning}`)
      else if (reg.shouldPromote)
        console.log(`[${reg.registry}] Reconciling :latest -> ${reg.selectedVersion} (reason: ${reg.reason}, previous :latest: ${reg.currentLatestVersion || reg.currentLatestStatus}).`)
      else
        console.log(`[${reg.registry}] Skipping :latest promotion for ${decision.candidateVersion} (reason: ${reg.reason}, current :latest: ${reg.currentLatestVersion || reg.currentLatestStatus}).`)
    }
    if (!decision.dockerhubEnabled)
      console.log('Docker Hub credentials/variable (DOCKERHUB_USERNAME, DOCKERHUB_TOKEN, DOCKER_IMAGE_NAME) are not fully configured; skipping Docker Hub :latest reconciliation.')
    for (const cmd of commands)
      console.log(`${dryRun ? '[dry-run] ' : ''}${cmd.command} ${cmd.args.join(' ')}`)
  }

  if (decision.failed)
    process.exitCode = 1

  return { ...decision, commands }
}

if (require.main === module)
  runCli()

module.exports = {
  SEMVER_CORE_RE,
  DIGEST_RE,
  OCI_VERSION_KEY,
  parseSemverCore,
  normalizeDigest,
  compareSemverCore,
  findHighestStableSemver,
  collectStableCandidatesDescending,
  parseLsRemoteTags,
  readGitTags,
  resolveImageTargets,
  extractOciVersionFromPayload,
  classifyInspectError,
  inspectManifestDigest,
  inspectRegistryTag,
  reconcileRegistryLatest,
  evaluateLatestPromotion,
  buildPromotionCommands,
  executePromotion,
  runCli,
}
