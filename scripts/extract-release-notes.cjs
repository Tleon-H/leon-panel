const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function normalizeVersion(tagOrVersion) {
  assert.equal(typeof tagOrVersion === 'string' && tagOrVersion.trim().length > 0, true, 'Version or tag must be non-empty')
  return tagOrVersion.trim().replace(/^v/, '')
}

function extractReleaseNotes(markdown, tagOrVersion) {
  const target = normalizeVersion(tagOrVersion)
  const headingRe = new RegExp(`^##\\s+v?${escapeRegExp(target)}(?:\\s|$)`)
  const lines = markdown.split(/\r?\n/)

  let startIndex = -1
  for (let i = 0; i < lines.length; i += 1) {
    if (headingRe.test(lines[i])) {
      startIndex = i + 1
      break
    }
  }

  if (startIndex === -1)
    return null

  const bodyLines = []
  for (let i = startIndex; i < lines.length; i += 1) {
    if (/^##\s+/.test(lines[i]))
      break
    bodyLines.push(lines[i])
  }

  const notes = bodyLines.join('\n').trim()
  return notes.length > 0 ? notes : null
}

function getOptionValue(argv, flag) {
  const index = argv.indexOf(flag)
  if (index === -1)
    return undefined
  const value = argv[index + 1]
  assert.equal(typeof value === 'string' && value.length > 0 && !value.startsWith('--'), true, `Missing value for ${flag}`)
  return value
}

function runCli(argv = process.argv.slice(2), env = process.env, defaultRootDir = path.resolve(__dirname, '..')) {
  const rootDir = getOptionValue(argv, '--root') || defaultRootDir
  const filePath = getOptionValue(argv, '--file') || path.join(rootDir, 'UPDATELOG.md')
  const outputPath = getOptionValue(argv, '--output')
  const strict = argv.includes('--strict')

  let target = getOptionValue(argv, '--tag') || getOptionValue(argv, '--version')
  if (!target && env.GITHUB_REF_TYPE === 'tag' && env.GITHUB_REF_NAME)
    target = env.GITHUB_REF_NAME
  if (!target) {
    const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'))
    target = pkg.version
  }

  const markdown = fs.readFileSync(filePath, 'utf8')
  const notes = extractReleaseNotes(markdown, target)

  if (!notes) {
    if (outputPath && fs.existsSync(outputPath))
      fs.unlinkSync(outputPath)
    if (strict)
      throw new Error(`No release notes found for ${target} in ${filePath}`)
    return null
  }

  if (outputPath) {
    fs.mkdirSync(path.dirname(path.resolve(outputPath)), { recursive: true })
    fs.writeFileSync(outputPath, `${notes}\n`, 'utf8')
  }
  else {
    process.stdout.write(`${notes}\n`)
  }

  return notes
}

if (require.main === module)
  runCli()

module.exports = {
  normalizeVersion,
  extractReleaseNotes,
  runCli,
}
