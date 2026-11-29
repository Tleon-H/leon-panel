const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const fs = require('node:fs')

const SEMVER_CORE_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/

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
    versionedTags,
    latestTargets,
  }
}

function evaluateLatestPromotion({
  candidateVersion,
  existingTags = [],
  repository,
  dockerhubUsername = '',
  dockerhubToken = '',
  dockerImageName = '',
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
      reason: 'prerelease-or-non-semver',
      candidateVersion: String(candidateVersion || '').trim(),
      highestStableVersion: highestExisting ? highestExisting.version : null,
      ghcrImage: imageTargets.ghcrImage,
      dockerhubEnabled: imageTargets.dockerhubEnabled,
      dockerhubImage: imageTargets.dockerhubImage,
      targets: [],
    }
  }

  let shouldPromote = false
  let reason = 'older-than-highest-stable'

  if (!highestExisting) {
    shouldPromote = true
    reason = 'first-stable-release'
  }
  else {
    const cmp = compareSemverCore(candidateParsed, highestExisting)
    if (cmp > 0) {
      shouldPromote = true
      reason = 'newer-than-highest-stable'
    }
    else if (cmp === 0) {
      shouldPromote = true
      reason = 'matches-highest-stable'
    }
    else {
      shouldPromote = false
      reason = 'older-than-highest-stable'
    }
  }

  return {
    shouldPromote,
    reason,
    candidateVersion: candidateParsed.version,
    highestStableVersion: highestExisting ? highestExisting.version : null,
    ghcrImage: imageTargets.ghcrImage,
    dockerhubEnabled: imageTargets.dockerhubEnabled,
    dockerhubImage: imageTargets.dockerhubImage,
    targets: shouldPromote ? imageTargets.latestTargets : [],
  }
}

function buildPromotionCommands(decision) {
  if (!decision.shouldPromote)
    return []
  return decision.targets.map(entry => ({
    registry: entry.registry,
    command: 'docker',
    args: ['buildx', 'imagetools', 'create', '-t', entry.target, entry.source],
    source: entry.source,
    target: entry.target,
  }))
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

function runCli(argv = process.argv.slice(2), env = process.env) {
  const targetsOnly = argv.includes('--targets-only')
  const jsonOutput = argv.includes('--json')
  const execute = argv.includes('--execute')
  const dryRun = argv.includes('--dry-run')
  const githubOutputPath = getOptionValue(argv, '--github-output')
  const cwd = getOptionValue(argv, '--cwd') || process.cwd()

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

  const decision = evaluateLatestPromotion({
    candidateVersion: versionArg,
    existingTags,
    repository,
    dockerhubUsername,
    dockerhubToken,
    dockerImageName,
  })

  if (githubOutputPath) {
    appendGithubOutput(githubOutputPath, {
      should_promote: String(decision.shouldPromote),
      reason: decision.reason,
      candidate_version: decision.candidateVersion,
      highest_stable_version: decision.highestStableVersion || '',
      ghcr_image: decision.ghcrImage,
      dockerhub_enabled: String(decision.dockerhubEnabled),
      dockerhub_image: decision.dockerhubImage || '',
    })
  }

  const commands = buildPromotionCommands(decision)

  if (execute || dryRun)
    executePromotion(decision, { dryRun })

  if (jsonOutput) {
    process.stdout.write(`${JSON.stringify({ ...decision, commands }, null, 2)}\n`)
  }
  else if (decision.shouldPromote) {
    const highestText = decision.highestStableVersion || 'none'
    console.log(`Promoting :latest for ${decision.candidateVersion} (reason: ${decision.reason}, highest stable tag: ${highestText}).`)
    if (!decision.dockerhubEnabled)
      console.log('Docker Hub credentials/variable (DOCKERHUB_USERNAME, DOCKERHUB_TOKEN, DOCKER_IMAGE_NAME) are not fully configured; skipping Docker Hub :latest promotion.')
    for (const cmd of commands)
      console.log(`${dryRun ? '[dry-run] ' : ''}${cmd.command} ${cmd.args.join(' ')}`)
  }
  else {
    const highestText = decision.highestStableVersion || 'none'
    console.log(`Skipping :latest promotion for ${decision.candidateVersion} (reason: ${decision.reason}, highest stable tag: ${highestText}).`)
  }

  return { ...decision, commands }
}

if (require.main === module)
  runCli()

module.exports = {
  SEMVER_CORE_RE,
  parseSemverCore,
  compareSemverCore,
  findHighestStableSemver,
  parseLsRemoteTags,
  readGitTags,
  resolveImageTargets,
  evaluateLatestPromotion,
  buildPromotionCommands,
  executePromotion,
  runCli,
}
