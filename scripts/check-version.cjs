const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const SEMVER_CORE_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/
const SEMVER_PRERELEASE_RE = /^(?:0|[1-9]\d*|[0-9A-Za-z-]*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|[0-9A-Za-z-]*[A-Za-z-][0-9A-Za-z-]*))*$/

function parseVersionFile(rawContent) {
  const parts = rawContent.trim().split('|')
  assert.equal(parts.length, 2, 'Version file must follow <code>|<version> format')
  const [codeRaw, version] = parts
  const code = Number(codeRaw)
  assert.equal(Number.isInteger(code) && code >= 1, true, 'Version code must be a positive integer')
  return { code, version }
}

function validateVersion(rootDir = path.resolve(__dirname, '..')) {
  const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'))
  const versionRaw = fs.readFileSync(path.join(rootDir, 'service/assets/version'), 'utf8')
  const { code, version } = parseVersionFile(versionRaw)

  assert.equal(pkg.name, 'leon-panel')
  assert.match(pkg.version, SEMVER_CORE_RE, 'Version must follow SemVer X.Y.Z')
  assert.equal(version, pkg.version, 'Frontend and backend versions must match')

  return { code, version }
}

function validatePrereleaseSuffix(suffix) {
  assert.equal(typeof suffix === 'string' && suffix.length > 0, true, 'Prerelease suffix must be a non-empty string')
  assert.match(suffix, SEMVER_PRERELEASE_RE, 'Prerelease suffix must follow SemVer prerelease identifier syntax')
  return suffix
}

function validateReleaseTag(tagName, version, options = {}) {
  const { prerelease = false } = options
  assert.equal(typeof tagName === 'string' && tagName.length > 0, true, 'Release tag must be non-empty')

  if (!prerelease) {
    assert.equal(tagName, `v${version}`, 'Release tag must match the code version')
    return version
  }

  const prefix = `v${version}-`
  assert.equal(tagName.startsWith(prefix), true, `Prerelease tag must start with ${prefix}`)
  const suffix = tagName.slice(prefix.length)
  validatePrereleaseSuffix(suffix)
  return `${version}-${suffix}`
}

function getOptionValue(argv, flag) {
  const index = argv.indexOf(flag)
  if (index === -1)
    return undefined
  const value = argv[index + 1]
  assert.equal(typeof value === 'string' && value.length > 0 && !value.startsWith('--'), true, `Missing value for ${flag}`)
  return value
}

function resolveRelease(argv = process.argv.slice(2), env = process.env, defaultRootDir = path.resolve(__dirname, '..')) {
  const rootDir = getOptionValue(argv, '--root') || defaultRootDir
  const { code, version } = validateVersion(rootDir)
  const prerelease = argv.includes('--prerelease')
  const explicitTag = getOptionValue(argv, '--tag')
  const explicitSuffix = getOptionValue(argv, '--suffix')
  const refTag = env.GITHUB_REF_TYPE === 'tag' ? env.GITHUB_REF_NAME : undefined
  const activeTag = explicitTag ?? refTag

  let imageTag = version
  if (activeTag !== undefined) {
    imageTag = validateReleaseTag(activeTag, version, { prerelease })
  }
  else if (explicitSuffix !== undefined) {
    assert.equal(prerelease, true, '--suffix requires --prerelease')
    imageTag = `${version}-${validatePrereleaseSuffix(explicitSuffix)}`
  }
  else if (prerelease) {
    assert.fail('Prerelease mode requires a git tag or --suffix')
  }

  return { code, version, imageTag, prerelease }
}

if (require.main === module) {
  const argv = process.argv.slice(2)
  const { version, imageTag } = resolveRelease(argv, process.env)
  if (argv.includes('--image-tag'))
    console.log(imageTag)
  else
    console.log(`Leon Panel ${version} (image tag ${imageTag})`)
}

module.exports = {
  SEMVER_CORE_RE,
  SEMVER_PRERELEASE_RE,
  parseVersionFile,
  validateVersion,
  validatePrereleaseSuffix,
  validateReleaseTag,
  resolveRelease,
}
