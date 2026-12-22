#!/usr/bin/env node
// Checks and versions the publishable packages under packages/.
//
// Whorl publishes to the public npm registry. Every package under packages/
// names that registry in `publishConfig.registry`, so a machine whose own
// .npmrc points the @rharvey scope somewhere else still publishes to npm, and
// sets `publishConfig.access` to "public", because npm makes a new scoped
// package private otherwise. The examples and the workspace root stay
// `"private": true`, which makes npm and pnpm refuse to publish them at all.
//
// All the packages share one version, so a host installs a set that was
// built and tested together.
//
//   node scripts/packages.mjs check              check every manifest
//   node scripts/packages.mjs check --tag v0.2.0 also check the version matches a git tag
//                                                and CHANGELOG.md has notes for it
//   node scripts/packages.mjs version 0.2.0      set every package, and the docs' version text, to 0.2.0,
//                                                and add an empty "## 0.2.0" section to CHANGELOG.md
//   node scripts/packages.mjs notes 0.2.0        print the CHANGELOG.md notes for 0.2.0
//   node scripts/packages.mjs guard-publish      refuse a publish not run by pnpm
//
// `guard-publish` is every package's `prepublishOnly` script. npm publishes
// `workspace:^` and `catalog:` ranges as written, which no host can install,
// while pnpm turns them into real versions in the package it uploads. So a
// publish that npm runs stops here.

import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setDocsVersion } from './docs.mjs'

const ROOT = new URL('..', import.meta.url).pathname
const SCOPE = '@rharvey'
// Every published package carries the repository's license, so a reader of
// the registry page knows the terms without opening the repository.
const LICENSE = 'MIT'
// The Node range every package runs on, the same as the workspace root's, so
// an install on an older Node warns before anything fails at run time.
const NODE_ENGINE = '>=24.0.0'
const REGISTRY = 'https://registry.npmjs.org/'
const ACCESS = 'public'
const REPOSITORY = 'git+https://github.com/rrharvey/whorl.git'
// Where npm's page for every package sends a reader.
const HOMEPAGE = 'https://whorl.rharv.com/'
// npm search matches a package on its keywords and description. These terms are
// on every package, and each adds the ones for its own job.
const SHARED_KEYWORDS = ['ai-agents', 'ai-agent', 'agent-framework', 'llm', 'typescript', 'whorl']
const GUARD = 'node ../../scripts/packages.mjs guard-publish'
const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/

function manifestsIn(dir) {
  return readdirSync(join(ROOT, dir))
    .map((name) => ({ dir: `${dir}/${name}`, path: join(ROOT, dir, name, 'package.json') }))
    .filter(({ path }) => existsSync(path))
}

function read(path) {
  return JSON.parse(readFileSync(path, 'utf8'))
}

function check(tag) {
  const problems = []
  const versions = new Set()

  for (const { dir, path } of manifestsIn('packages')) {
    const manifest = read(path)
    const folder = dir.slice('packages/'.length)
    // The core package is the one named for Whorl itself.
    const expectedName = folder === 'whorl' ? `${SCOPE}/whorl` : `${SCOPE}/whorl-${folder}`
    if (manifest.name !== expectedName) {
      problems.push(`${dir}: name is ${manifest.name}, expected ${expectedName}`)
    }
    if (manifest.private !== undefined) {
      problems.push(`${dir}: drop "private", every package under packages/ is published`)
    }
    if (manifest.license !== LICENSE) {
      problems.push(`${dir}: license must be "${LICENSE}", the license in the LICENSE file`)
    }
    if (manifest.engines?.node !== NODE_ENGINE) {
      problems.push(`${dir}: engines.node must be "${NODE_ENGINE}"`)
    }
    if (manifest.publishConfig?.registry !== REGISTRY) {
      problems.push(`${dir}: publishConfig.registry must be ${REGISTRY}`)
    }
    if (manifest.publishConfig?.access !== ACCESS) {
      problems.push(`${dir}: publishConfig.access must be "${ACCESS}", or npm keeps it private`)
    }
    if (manifest.repository?.url !== REPOSITORY || manifest.repository?.directory !== dir) {
      problems.push(`${dir}: repository must be ${REPOSITORY} with directory ${dir}`)
    }
    if (manifest.homepage !== HOMEPAGE) {
      problems.push(`${dir}: homepage must be ${HOMEPAGE}`)
    }
    if (typeof manifest.description !== 'string' || manifest.description === '') {
      problems.push(`${dir}: add a description, which npm search shows and matches`)
    }
    const missing = SHARED_KEYWORDS.filter((word) => !manifest.keywords?.includes(word))
    if (missing.length > 0) {
      problems.push(`${dir}: keywords must include ${missing.join(', ')}`)
    }
    if (!Array.isArray(manifest.files) || !manifest.files.includes('dist')) {
      problems.push(`${dir}: files must list "dist", or the built code does not ship`)
    }
    if (manifest.scripts?.prepublishOnly !== GUARD) {
      problems.push(`${dir}: scripts.prepublishOnly must be "${GUARD}"`)
    }
    // npm shows the README on the package's page and cannot follow a link
    // relative to the repository, so every link in it is a full URL.
    const readme = join(ROOT, dir, 'README.md')
    if (!existsSync(readme)) {
      problems.push(`${dir}: add a README.md, which npm shows on the package's page`)
    } else if (/\]\(\.{1,2}\/|(?:src|href)="\.{1,2}\//.test(readFileSync(readme, 'utf8'))) {
      problems.push(
        `${dir}: README.md links by a relative path, which breaks on npm; use a full URL`,
      )
    }
    if (typeof manifest.version !== 'string' || !SEMVER.test(manifest.version)) {
      problems.push(`${dir}: version ${manifest.version} is not x.y.z`)
    }
    versions.add(manifest.version)
  }

  if (versions.size > 1) {
    problems.push(`packages disagree on the version: ${[...versions].join(', ')}`)
  }
  if (tag !== undefined && (versions.size !== 1 || `v${[...versions][0]}` !== tag)) {
    problems.push(`tag ${tag} does not match the package version ${[...versions].join(', ')}`)
  }
  // A release carries notes written by hand, so the workflow refuses to stage a
  // version whose CHANGELOG.md section is missing or still empty.
  if (tag !== undefined && versions.size === 1 && releaseNotes([...versions][0]) === '') {
    problems.push(
      `CHANGELOG.md has no notes under "## ${[...versions][0]}"; write them in the release PR`,
    )
  }

  for (const { dir, path } of [
    ...manifestsIn('examples'),
    ...manifestsIn('tools'),
    { dir: 'the workspace root', path: join(ROOT, 'package.json') },
  ]) {
    if (read(path).private !== true) {
      problems.push(`${dir}: must stay "private": true so it can never be published`)
    }
  }

  if (problems.length > 0) {
    for (const problem of problems) console.error(problem)
    process.exit(1)
  }
  console.log(`packages ok: ${manifestsIn('packages').length} at ${[...versions].join(', ')}`)
}

const CHANGELOG = join(ROOT, 'CHANGELOG.md')
const NOTES_PROMPT =
  '<!-- What this release gives a host, and what a host must change. The pull requests are listed below it on GitHub. -->'

/** The notes under `## <version>` in CHANGELOG.md, without comments, or '' when there are none. */
function releaseNotes(version) {
  if (!existsSync(CHANGELOG)) return ''
  const lines = readFileSync(CHANGELOG, 'utf8').split('\n')
  const start = lines.findIndex((line) => line.trim() === `## ${version}`)
  if (start === -1) return ''
  const end = lines.findIndex((line, index) => index > start && line.startsWith('## '))
  return lines
    .slice(start + 1, end === -1 ? undefined : end)
    .join('\n')
    .replace(/<!--[\s\S]*?-->/g, '')
    .trim()
}

/** Adds an empty `## <version>` section to the top of CHANGELOG.md, unless it has one. */
function addChangelogSection(version) {
  const text = readFileSync(CHANGELOG, 'utf8')
  if (text.split('\n').some((line) => line.trim() === `## ${version}`)) return
  const first = text.indexOf('\n## ')
  const section = `## ${version}\n\n${NOTES_PROMPT}\n\n`
  const updated =
    first === -1
      ? `${text.trimEnd()}\n\n${section}`
      : `${text.slice(0, first + 1)}${section}${text.slice(first + 1)}`
  writeFileSync(CHANGELOG, updated)
}

function printNotes(version) {
  process.stdout.write(`${releaseNotes(version)}\n`)
}

function setVersion(version) {
  if (version === undefined || !SEMVER.test(version)) {
    console.error('usage: node scripts/packages.mjs version <x.y.z>')
    process.exit(1)
  }
  for (const { path } of manifestsIn('packages')) {
    const manifest = read(path)
    manifest.version = version
    writeFileSync(path, `${JSON.stringify(manifest, null, 2)}\n`)
  }
  console.log(`set ${manifestsIn('packages').length} packages to ${version}`)
  // The docs write the current release as "Whorl x.y.z", and the docs check
  // fails when that text and the packages disagree.
  console.log(`set the version text in ${setDocsVersion(version)} docs to ${version}`)
  addChangelogSection(version)
  console.log(`added "## ${version}" to CHANGELOG.md: write the release notes there`)
}

function guardPublish() {
  const agent = process.env['npm_config_user_agent'] ?? ''
  if (!agent.startsWith('pnpm/')) {
    console.error(
      'publish whorl packages with pnpm, which turns workspace:^ and catalog: ranges into real versions. ' +
        `This publish came from "${agent || 'an unknown tool'}".`,
    )
    process.exit(1)
  }
}

const [command, ...rest] = process.argv.slice(2)
if (command === 'guard-publish') {
  guardPublish()
} else if (command === 'check') {
  const tagIndex = rest.indexOf('--tag')
  const tag = tagIndex === -1 ? undefined : rest[tagIndex + 1]
  if (tagIndex !== -1 && tag === undefined) {
    console.error('--tag needs a value, like --tag v0.2.0')
    process.exit(1)
  }
  check(tag)
} else if (command === 'version') {
  setVersion(rest[0])
} else if (command === 'notes') {
  printNotes(rest[0])
} else {
  console.error(
    'usage: node scripts/packages.mjs check [--tag vX.Y.Z] | version <x.y.z> | notes <x.y.z> | guard-publish',
  )
  process.exit(1)
}
