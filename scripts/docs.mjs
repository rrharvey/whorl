#!/usr/bin/env node
// Checks that the docs still match the code.
//
//   node scripts/docs.mjs check            run every check, exit 1 on any failure
//   node scripts/docs.mjs version 1.9.0    rewrite "Whorl x.y.z" in the docs
//   node scripts/docs.mjs generate         rebuild the generated sections
//
// `pnpm lint` runs the check, so a doc that drifts from the code fails the
// build the way a type error does. Each failure names the file, the line, and
// how to fix it. The checks:
//
// - Links. Every relative link in a markdown file points at a file that exists,
//   and every #anchor points at a heading in that file.
// - Code examples. Every ```ts and ```tsx block compiles against the packages' sources.
//   Setup a reader does not need, such as an import or a `declare const`, goes
//   in an HTML comment that starts with `docs-check setup`, right above the
//   block. A block that is deliberately incomplete is marked ```ts partial. The
//   check skips it and prints how many there are.
// - Backticked names. A name in backticks, such as `createHttpHost` or
//   `host.fetch`, appears somewhere in the source. A renamed function then
//   fails the docs that still use the old name.
// - Version text. "Whorl 1.8.0" in a doc matches the packages' version.
//   `pnpm packages:version` rewrites it.
// - Generated sections. A table built from the code, such as the list of event
//   types, matches what its generator builds now. `pnpm docs:generate`
//   rebuilds them. scripts/docs-generated.mjs has the generators.
// - History phrases. Pages describe what the code does today. Phrases like
//   "used to" or "no longer" tell the story of how it got here, and that story
//   belongs in a decision record under docs/decisions/.
// - Covered code. Every page in docs/ names the code it describes in a
//   `<!-- covers: ... -->` comment under its title, and every path or glob in it
//   matches a file. `node scripts/docs.mjs affected` lists the pages whose code
//   a branch changed.
// - Style. AGENTS.md's banned words fail the check. Its punctuation and phrasing
//   rules, such as no semicolons in prose, print as warnings.
//
// Decision records are skipped by the version, name, history and covers
// checks, because they record names and choices as they stood when the record
// was written.

import { spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import {
  PACKAGE_README,
  generatedSections,
  packageReadme,
  regenerate,
  sameTable,
} from './docs-generated.mjs'

const ROOT = resolve(new URL('..', import.meta.url).pathname)
const VERSION_TEXT = /\bWhorl (\d+\.\d+\.\d+)\b/g
const HISTORY_PHRASES = [
  'earlier version',
  'an earlier',
  'used to',
  'no longer',
  'once called',
  'we rejected',
  'we settled',
  'we chose',
  'would have',
  'when it lands',
  'for now',
  'stage [0-9]',
]
const HISTORY = new RegExp(`\\b(${HISTORY_PHRASES.join('|')})\\b`, 'i')
// Code comments describe the program at run time, where "an earlier step" and
// "no longer matches" are facts, not history. The API pages built from those
// comments are checked against the phrases that only ever tell a story.
const API_HISTORY_PHRASES = [
  'earlier version',
  'once called',
  'we rejected',
  'we settled',
  'we chose',
  'when it lands',
  'for now',
  'stage [0-9]',
  'design doc',
  'used to be',
]
const API_HISTORY = new RegExp(`\\b(${API_HISTORY_PHRASES.join('|')})\\b`, 'i')
const SETUP_START = '<!-- docs-check setup'
const COVERS = /<!--\s*covers:\s*(.*?)\s*-->/
// Pages that describe no code of their own: the index, the glossary, the writing
// guide, and a page left behind only to point old links at the new ones.
const NO_COVERS = new Set([
  'README.md',
  'glossary.md',
  'writing.md',
  // Pointer pages, kept because published READMEs link to their addresses.
  'user-guide.md',
  'openai-compatible-hosts.md',
  'running-on-several-machines.md',
])
// AGENTS.md bans these words outright, in every page and in the API pages
// built from code comments. Each one has a plain replacement.
const BANNED_WORDS = [
  {
    pattern: /\bpseudonym(ous|s)?\b/i,
    fix: 'say the record stores a stand-in id, and only the host maps it to a person',
  },
  {
    pattern: /\bfenc(e|ed|es|ing)\b/i,
    fix: "say the new writer takes over and the old writer's next write is rejected",
  },
  { pattern: /\bTL;DR\b/i, fix: 'let the summary under the title carry the key points' },
]
// AGENTS.md's sentence rules. They warn and never fail, because a table cell or
// a quoted name can break one for a good reason.
const STYLE_WARNINGS = [
  { pattern: /[a-z)]; [a-z]/, rule: 'a semicolon in prose', fix: 'write two sentences' },
  { pattern: / — /, rule: 'an em-dash aside', fix: 'give the clause its own sentence' },
  {
    pattern: /\brather than\b/i,
    rule: '"rather than"',
    fix: 'give the rejected option its own sentence',
  },
  {
    pattern: /\bisn't just\b|\bnot only\b/i,
    rule: 'a "not only X but Y" contrast',
    fix: 'say each half plainly',
  },
]
const SKIP_DIRS = new Set(['node_modules', 'dist', '.git', 'coverage', '.claude'])

/** Every file under `dir` whose name passes `keep`, skipping build output. */
function walk(dir, keep, out = []) {
  if (!existsSync(dir)) return out
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue
    const path = join(dir, entry.name)
    if (entry.isDirectory()) walk(path, keep, out)
    else if (keep(entry.name)) out.push(path)
  }
  return out
}

/** The markdown files the check covers: docs, the READMEs, and AGENTS.md. */
function markdownFiles() {
  const files = [join(ROOT, 'README.md'), join(ROOT, 'AGENTS.md')]
  files.push(...walk(join(ROOT, 'docs'), (name) => name.endsWith('.md')))
  for (const parent of ['packages', 'examples']) {
    for (const name of readdirSync(join(ROOT, parent))) {
      const readme = join(ROOT, parent, name, 'README.md')
      if (existsSync(readme)) files.push(readme)
    }
  }
  return files.filter((file) => existsSync(file))
}

function isDecisionRecord(file) {
  return relative(ROOT, file).startsWith(join('docs', 'decisions'))
}

// tools/api-docs writes these pages from the code's TSDoc comments. Their code
// blocks are type signatures, not examples, and every name in them comes from
// the code, so only the link and history checks apply.
function isApiReference(file) {
  return relative(ROOT, file).startsWith(join('docs', 'reference', 'api'))
}

/**
 * Splits a markdown file into prose lines and fenced code blocks. A code block
 * remembers its language, the line its fence is on, and the setup comment
 * right above it, if there is one.
 */
function parse(file) {
  const lines = readFileSync(file, 'utf8').split('\n')
  const prose = []
  const blocks = []
  let block
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]
    const fence = /^\s*(```+|~~~+)\s*(.*)$/.exec(line)
    if (block === undefined && fence !== null) {
      block = { info: fence[2].trim(), fence: fence[1], line: index + 1, body: [], setup: [] }
      block.setup = setupAbove(lines, index)
    } else if (block !== undefined) {
      if (line.trim().startsWith(block.fence) && line.trim().replace(/[`~]/g, '') === '') {
        blocks.push(block)
        block = undefined
      } else {
        block.body.push(line)
      }
    } else {
      prose.push({ text: line, line: index + 1 })
    }
  }
  return { prose: dropHtmlComments(prose), blocks }
}

/** The lines of a `docs-check setup` comment that ends just above `fenceIndex`. */
function setupAbove(lines, fenceIndex) {
  // The formatter puts a blank line between the comment and the fence.
  let end = fenceIndex - 1
  while (end >= 0 && lines[end].trim() === '') end -= 1
  if (end < 0 || lines[end].trim() !== '-->') return []
  for (let index = end - 1; index >= 0; index -= 1) {
    if (lines[index].trim().startsWith(SETUP_START)) return lines.slice(index + 1, end)
    if (lines[index].includes('-->')) return []
  }
  return []
}

/** Prose lines with HTML comments removed, so setup code is not read as prose. */
function dropHtmlComments(prose) {
  const kept = []
  let inComment = false
  for (const entry of prose) {
    let text = entry.text
    if (inComment) {
      const end = text.indexOf('-->')
      if (end === -1) continue
      text = text.slice(end + 3)
      inComment = false
    }
    text = text.replace(/<!--.*?-->/g, '')
    const start = text.indexOf('<!--')
    if (start !== -1) {
      text = text.slice(0, start)
      inComment = true
    }
    kept.push({ text, line: entry.line })
  }
  return kept
}

/** The inline code spans on a line, and the line with them blanked out. */
function codeSpans(text) {
  const spans = []
  const rest = text.replace(/(`+)(.+?)\1/g, (_, ticks, code) => {
    spans.push(code.trim())
    return ' '.repeat(ticks.length * 2 + code.length)
  })
  return { spans, rest }
}

/** A heading's anchor, the way GitHub builds it. */
function slug(heading) {
  return heading
    .trim()
    .toLowerCase()
    .replace(/<[^>]+>/g, '')
    .replace(/[^\p{L}\p{N}\s_-]/gu, '')
    .replace(/\s/g, '-')
}

const anchorCache = new Map()
/** The anchors GitHub gives the headings of a markdown file. */
export function anchorsOf(file) {
  let anchors = anchorCache.get(file)
  if (anchors !== undefined) return anchors
  anchors = new Set()
  const seen = new Map()
  for (const { text } of parse(file).prose) {
    const heading = /^#{1,6}\s+(.*?)\s*#*\s*$/.exec(text)
    if (heading === null) continue
    const base = slug(heading[1])
    const count = seen.get(base) ?? 0
    seen.set(base, count + 1)
    anchors.add(count === 0 ? base : `${base}-${count}`)
  }
  anchorCache.set(file, anchors)
  return anchors
}

/** The closest of `options` to `wanted`, by shared words, to suggest in a fix. */
function closest(wanted, options) {
  const words = new Set(wanted.split(/[-_.]/))
  let best
  let bestScore = 0
  for (const option of options) {
    const score = option.split(/[-_.]/).filter((word) => words.has(word)).length
    if (score > bestScore) {
      best = option
      bestScore = score
    }
  }
  return best
}

function checkLinks(file, prose, problems) {
  for (const { text, line } of prose) {
    const { rest } = codeSpans(text)
    for (const match of rest.matchAll(/\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) {
      const target = match[1]
      if (/^[a-z]+:/i.test(target)) continue
      const [path, anchor] = target.split('#')
      const resolved = path === '' ? file : resolve(dirname(file), decodeURI(path))
      if (!existsSync(resolved)) {
        problems.push({
          file,
          line,
          message: `the link to ${target} points at a file that does not exist`,
          fix: 'point it at the page that covers this now, or remove the link',
        })
        continue
      }
      if (anchor === undefined || anchor === '' || !resolved.endsWith('.md')) continue
      const anchors = anchorsOf(resolved)
      if (!anchors.has(anchor)) {
        const suggestion = closest(anchor, anchors)
        problems.push({
          file,
          line,
          message: `the link to ${target} names a heading that ${relative(ROOT, resolved)} does not have`,
          fix:
            suggestion === undefined
              ? 'link to the page without the #anchor'
              : `use #${suggestion}, or link to the page without the #anchor`,
        })
      }
    }
  }
}

function checkHistory(file, prose, problems, phrases = HISTORY) {
  for (const { text, line } of prose) {
    const match = phrases.exec(codeSpans(text).rest)
    if (match === null) continue
    problems.push({
      file,
      line,
      message: `"${match[1]}" tells how the code got here`,
      fix: 'say what the code does today, and move the history to a decision record in docs/decisions/',
    })
  }
}

function checkVersion(file, prose, version, problems) {
  for (const { text, line } of prose) {
    for (const match of text.matchAll(VERSION_TEXT)) {
      if (match[1] === version) continue
      problems.push({
        file,
        line,
        message: `"${match[0]}" does not match the packages' version, ${version}`,
        fix: `write Whorl ${version}, or run pnpm packages:version ${version}`,
      })
    }
  }
}

/**
 * Everything a backticked name could be found in: the source of every package
 * and example, the package manifests, and the workflow files.
 */
function isSourceFile(name) {
  return /\.(ts|tsx|mjs|js|json|ya?ml|sql|css|html|sh)$/.test(name) && name !== 'pnpm-lock.yaml'
}

function sourceCorpus() {
  const files = [
    ...walk(join(ROOT, 'packages'), isSourceFile),
    ...walk(join(ROOT, 'examples'), isSourceFile),
    ...walk(join(ROOT, 'scripts'), isSourceFile),
    ...walk(join(ROOT, '.github'), isSourceFile),
    ...['package.json', 'pnpm-workspace.yaml', 'tsconfig.json', 'tsconfig.base.json'].map((name) =>
      join(ROOT, name),
    ),
  ].filter((path) => existsSync(path))
  const text = files.map((path) => readFileSync(path, 'utf8')).join('\n')
  const tokens = new Set(text.match(/[A-Za-z_$][\w$]*/g))
  return { text, tokens }
}

/**
 * Whether a backticked span looks like a code name worth checking: an
 * identifier, a dotted path such as `host.fetch`, or either one called with
 * no arguments. Prose in backticks, paths, commands and values are left alone.
 */
function nameIn(span) {
  const name = span.replace(/\(\)$/, '')
  if (!/^[A-Za-z_$][\w$]*(\.[A-Za-z_$][\w$]*)*$/.test(name)) return undefined
  if (/^(true|false|null|undefined)$/.test(name)) return undefined
  // A file name such as `hub.ts` or `event-log.md` is checked by the link check
  // when it is linked, and is not a name in the code.
  if (/\.(ts|js|mjs|md|json|sql|db|yml|yaml|html|css)$/.test(name)) return undefined
  return name
}

function checkNames(file, prose, blocks, corpus, problems) {
  // A page's own examples can define names, such as a host function the example
  // calls, and the prose may name them too.
  const local = new Set(
    blocks.flatMap((block) => block.body.join('\n').match(/[A-Za-z_$][\w$]*/g) ?? []),
  )
  for (const { text, line } of prose) {
    for (const span of codeSpans(text).spans) {
      const name = nameIn(span)
      if (name === undefined) continue
      if (local.has(name) || corpus.tokens.has(name) || corpus.text.includes(name)) continue
      const parts = name.split('.')
      if (parts.length > 1 && parts.every((part) => corpus.tokens.has(part))) continue
      problems.push({
        file,
        line,
        message: `\`${span}\` does not appear anywhere in the source`,
        fix: 'use the name the code has today, or drop the backticks if it is not a code name',
      })
    }
  }
}

/**
 * Compiles every ```ts and ```tsx example against the packages' own sources, with
 * the repo's strict settings. Package imports resolve to `packages/<name>/src`, so
 * the check needs no build first.
 *
 * The two kinds compile apart. A tsx example is a React component and sees the
 * DOM, and the server code a ts example may import does not compile beside the
 * DOM's own `fetch` types.
 */
function checkExamples(examples, problems) {
  const kinds = [
    { info: 'ts', options: {} },
    {
      info: 'tsx',
      options: { lib: ['es2024', 'dom', 'dom.iterable'], jsx: 'react-jsx' },
      // React's types are installed for the package that uses them, where an
      // example outside that package cannot find them by itself.
      paths: (dir) => {
        const types = relative(dir, join(ROOT, 'packages/react/node_modules/@types/react'))
        return { react: [`${types}/index.d.ts`], 'react/*': [`${types}/*.d.ts`] }
      },
    },
  ]
  for (const { info, options, paths } of kinds) {
    const dir = join(ROOT, 'node_modules', '.cache', 'docs-check', info)
    const ofKind = examples.filter((example) => example.info === info)
    compileExamples(ofKind, problems, dir, { options, paths: paths?.(dir) ?? {} })
  }
}

function compileExamples(examples, problems, dir, extra) {
  if (examples.length === 0) return
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(dir, { recursive: true })
  const where = new Map()
  examples.forEach((example, index) => {
    // An example whose first line names its file, such as `// src/agent.ts`,
    // is written under that name, so another example on the same page can
    // import it the way the reader's project would.
    const page = relative(ROOT, example.file).replace(/[^\w]/g, '_')
    const named = /^\/\/\s*([\w./-]+\.ts)\s*$/.exec(example.body[0] ?? '')
    const name = named === null ? `example-${index}.${example.info}` : join(page, named[1])
    const source = [...example.setup, ...example.body].join('\n')
    mkdirSync(dirname(join(dir, name)), { recursive: true })
    writeFileSync(join(dir, name), `${source}\nexport {}\n`)
    where.set(name, example)
  })
  const base = JSON.parse(stripJsonComments(readFileSync(join(ROOT, 'tsconfig.base.json'), 'utf8')))
  const tsconfig = {
    compilerOptions: {
      ...base.compilerOptions,
      composite: false,
      declaration: false,
      declarationMap: false,
      sourceMap: false,
      noEmit: true,
      allowImportingTsExtensions: true,
      // An example shows one thing, and often leaves a value unused.
      noUnusedLocals: false,
      noUnusedParameters: false,
      types: ['node'],
      ...extra.options,
      paths: {
        ...extra.paths,
        ...packageEntries(dir),
      },
    },
    include: ['**/*.ts', '**/*.tsx'],
  }
  writeFileSync(join(dir, 'tsconfig.json'), JSON.stringify(tsconfig, null, 2))
  const tsc = join(ROOT, 'node_modules', '.bin', 'tsc')
  const result = spawnSync(tsc, ['-p', 'tsconfig.json', '--pretty', 'false'], {
    cwd: dir,
    encoding: 'utf8',
  })
  const output = `${result.stdout}${result.stderr}`
  for (const raw of output.split('\n')) {
    const match = /^(.*?)\((\d+),(\d+)\): error (TS\d+): (.*)$/.exec(raw.trim())
    if (match === null) continue
    const example = where.get(relative(dir, resolve(dir, match[1])))
    if (example === undefined) {
      problems.push({
        file: resolve(dir, match[1]),
        line: Number(match[2]),
        message: `the examples' compile hit an error in the source: ${match[5]}`,
        fix: 'fix the source, then run the check again',
      })
      continue
    }
    const lineInExample = Number(match[2]) - example.setup.length
    const inSetup = lineInExample < 1
    problems.push({
      file: example.file,
      line: inSetup ? example.line - 1 : example.line + lineInExample,
      message: `the ts example does not compile${inSetup ? ' (in its setup comment)' : ''}: ${match[5]}`,
      fix: 'fix the example to match the code, add what it needs in a <!-- docs-check setup --> comment above it, or mark it ```ts partial',
    })
  }
  if (result.status !== 0 && !problems.some((problem) => problem.message.includes('compile'))) {
    problems.push({
      file: join(dir, 'tsconfig.json'),
      line: 1,
      message: `tsc failed: ${output.trim().split('\n')[0]}`,
      fix: 'run the check again with the output above',
    })
  }
}

function stripJsonComments(text) {
  return text.replace(/^\s*\/\/.*$/gm, '')
}

function packagesVersion() {
  return JSON.parse(readFileSync(join(ROOT, 'packages', 'whorl', 'package.json'), 'utf8')).version
}

async function checkGenerated(file) {
  const problems = []
  for (const section of await generatedSections(ROOT, readFileSync(file, 'utf8'))) {
    if (section.error !== undefined) {
      problems.push({
        file,
        line: section.startLine,
        message: section.error,
        fix: 'fix the markers',
      })
    } else if (!sameTable(section.current, section.wanted)) {
      problems.push({
        file,
        line: section.startLine,
        message: `the generated section "${section.name}" no longer matches the code`,
        fix: 'run pnpm docs:generate, and never edit a generated section by hand',
      })
    }
  }
  return problems
}

/** The core package's README as `pnpm docs:generate` writes it, formatted. */
function formattedPackageReadme() {
  const file = join(tmpdir(), `whorl-package-readme-${process.pid}.md`)
  writeFileSync(file, packageReadme(ROOT))
  spawnSync(join(ROOT, 'node_modules', '.bin', 'oxfmt'), [file], { encoding: 'utf8' })
  const text = readFileSync(file, 'utf8')
  rmSync(file)
  return text
}

function checkPackageReadme() {
  const file = join(ROOT, PACKAGE_README)
  if (existsSync(file) && readFileSync(file, 'utf8') === formattedPackageReadme()) return []
  return [
    {
      file,
      line: 1,
      message: 'the core package README no longer matches the repository README',
      fix: 'run pnpm docs:generate, and edit README.md, never this copy',
    },
  ]
}

async function generate() {
  const formatter = join(ROOT, 'node_modules', '.bin', 'oxfmt')
  writeFileSync(join(ROOT, PACKAGE_README), formattedPackageReadme())
  const files = markdownFiles().filter((file) =>
    readFileSync(file, 'utf8').includes('<!-- generated: '),
  )
  const before = files.map((file) => readFileSync(file, 'utf8'))
  const rebuilt = await Promise.all(before.map((text) => regenerate(ROOT, text)))
  let changed = 0
  files.forEach((file, index) => {
    writeFileSync(file, rebuilt[index])
    spawnSync(formatter, [file], { encoding: 'utf8' })
    if (readFileSync(file, 'utf8') !== before[index]) changed += 1
  })
  console.log(`rebuilt the generated sections, ${changed} files changed`)
}

/** The page's `covers:` globs, or undefined when it has none. */
function coversOf(file) {
  const match = COVERS.exec(readFileSync(file, 'utf8'))
  return match === null ? undefined : match[1].split(/\s+/).filter((glob) => glob !== '')
}

/** A glob as a regular expression: `**` spans folders, `*` stays inside one. */
function globPattern(glob) {
  const body = glob
    .split(/(\*\*\/?|\*)/)
    .map((part) => {
      if (part === '**/') return '(?:.*/)?'
      if (part === '**') return '.*'
      if (part === '*') return '[^/]*'
      return part.replace(/[.+?^${}()|[\]\\]/g, '\\$&')
    })
    .join('')
  return new RegExp(`^${body}$`)
}

/**
 * A path for each entry a package exports, such as `@rharvey/whorl` or
 * `@rharvey/whorl/run`, pointing at the source file it is built from.
 */
function packageEntries(dir) {
  const paths = {}
  for (const name of readdirSync(join(ROOT, 'packages'))) {
    const manifestPath = join(ROOT, 'packages', name, 'package.json')
    if (!existsSync(manifestPath)) continue
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
    for (const [key, target] of Object.entries(manifest.exports ?? {})) {
      if (typeof target !== 'object' || typeof target.default !== 'string') continue
      const source = target.default.replace(/^\.\/dist\//, 'src/').replace(/\.js$/, '.ts')
      paths[key === '.' ? manifest.name : `${manifest.name}/${key.slice(2)}`] = [
        relative(dir, join(ROOT, 'packages', name, source)),
      ]
    }
  }
  return paths
}

/** Every file git knows about, as repo-relative paths. */
function trackedFiles() {
  const result = spawnSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], {
    cwd: ROOT,
    encoding: 'utf8',
  })
  return result.stdout.split('\n').filter((line) => line !== '')
}

/** The pages in docs/ that must name the code they cover. */
function coveredPages() {
  return markdownFiles().filter(
    (file) =>
      dirname(relative(ROOT, file)) === 'docs' &&
      !NO_COVERS.has(relative(join(ROOT, 'docs'), file)),
  )
}

function checkCovers(files, problems) {
  for (const file of coveredPages()) {
    const globs = coversOf(file)
    if (globs === undefined || globs.length === 0) {
      problems.push({
        file,
        line: 1,
        message: 'the page names no code it covers',
        fix: 'add `<!-- covers: packages/<name>/src/<file>.ts ... -->` under the title',
      })
      continue
    }
    for (const glob of globs) {
      const pattern = globPattern(glob)
      if (!files.some((path) => pattern.test(path))) {
        problems.push({
          file,
          line: 1,
          message: `covers: ${glob} matches no file`,
          fix: 'point it at the code the page describes now',
        })
      }
    }
  }
}

function checkStyle(file, prose, problems, warnings) {
  for (const { text, line } of prose) {
    const { rest } = codeSpans(text)
    for (const { pattern, fix } of BANNED_WORDS) {
      const match = pattern.exec(rest)
      if (match !== null)
        problems.push({ file, line, message: `"${match[0]}" is a banned word`, fix })
    }
    if (isApiReference(file) || rest.trimStart().startsWith('|')) continue
    for (const { pattern, rule, fix } of STYLE_WARNINGS) {
      if (pattern.test(rest)) warnings.push({ file, line, message: rule, fix })
    }
  }
}

/** The pages whose covered code changed between `base` and the working tree. */
function affected(base) {
  const merge = spawnSync('git', ['merge-base', base, 'HEAD'], { cwd: ROOT, encoding: 'utf8' })
  if (merge.status !== 0) {
    console.error(
      `no merge base with ${base}. Pass another base: node scripts/docs.mjs affected <ref>`,
    )
    process.exit(2)
  }
  const diff = spawnSync('git', ['diff', '--name-only', merge.stdout.trim()], {
    cwd: ROOT,
    encoding: 'utf8',
  })
  const untracked = spawnSync('git', ['ls-files', '--others', '--exclude-standard'], {
    cwd: ROOT,
    encoding: 'utf8',
  })
  const changed = [...diff.stdout.split('\n'), ...untracked.stdout.split('\n')].filter(
    (line) => line !== '' && !line.startsWith('docs/') && !/\.test(-support)?\.tsx?$/.test(line),
  )
  const pages = []
  for (const file of coveredPages()) {
    const patterns = (coversOf(file) ?? []).map(globPattern)
    const hits = changed.filter((path) => patterns.some((pattern) => pattern.test(path)))
    if (hits.length > 0) pages.push({ page: relative(ROOT, file), hits })
  }
  if (pages.length === 0) {
    console.log(`no docs page covers the ${changed.length} files changed since ${base}`)
    return
  }
  console.log(`read these pages, because this branch changed code they describe:\n`)
  for (const { page, hits } of pages) {
    console.log(page)
    for (const hit of hits.slice(0, 5)) console.log(`  ${hit}`)
    if (hits.length > 5) console.log(`  and ${hits.length - 5} more`)
  }
}

/**
 * Every skill in `.agents/skills` needs a link in `.claude/skills`, the only
 * folder Claude Code reads. Without it the skill is missing there, silently.
 */
function checkSkills(problems) {
  const shared = join(ROOT, '.agents', 'skills')
  if (!existsSync(shared)) return
  for (const entry of readdirSync(shared, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const file = join(shared, entry.name, 'SKILL.md')
    const link = join(ROOT, '.claude', 'skills', entry.name)
    if (existsSync(link) && realpathSync(link) === realpathSync(join(shared, entry.name))) continue
    problems.push({
      file,
      line: 1,
      message: `.claude/skills/${entry.name} does not link to this skill`,
      fix: `run: ln -s ../../.agents/skills/${entry.name} .claude/skills/${entry.name}`,
    })
  }
}

async function check() {
  const version = packagesVersion()
  const corpus = sourceCorpus()
  const problems = []
  const warnings = []
  const examples = []
  let partial = 0
  checkCovers(trackedFiles(), problems)
  checkSkills(problems)
  for (const file of markdownFiles()) {
    const { prose, blocks } = parse(file)
    checkLinks(file, prose, problems)
    if (file !== join(ROOT, 'AGENTS.md')) checkStyle(file, prose, problems, warnings)
    if (isDecisionRecord(file)) continue
    if (isApiReference(file)) {
      checkHistory(file, prose, problems, API_HISTORY)
      continue
    }
    checkVersion(file, prose, version, problems)
    checkNames(file, prose, blocks, corpus, problems)
    if (relative(ROOT, file).startsWith('docs')) checkHistory(file, prose, problems)
    for (const block of blocks) {
      if (block.info === 'ts partial') partial += 1
      else if (block.info === 'ts' || block.info === 'tsx') examples.push({ ...block, file })
    }
  }
  checkExamples(examples, problems)
  const generated = await Promise.all(markdownFiles().map((file) => checkGenerated(file)))
  problems.push(...generated.flat())
  problems.push(...checkPackageReadme())

  for (const { file, line, message, fix } of problems) {
    console.error(`${relative(ROOT, file)}:${line}: ${message}\n  fix: ${fix}`)
  }
  const verbose = process.argv.includes('--warnings')
  if (verbose) {
    for (const { file, line, message, fix } of warnings) {
      console.warn(`warning ${relative(ROOT, file)}:${line}: ${message}\n  fix: ${fix}`)
    }
  }
  const summary = `${examples.length} ts examples compiled, ${partial} marked partial, ${warnings.length} style warnings${verbose || warnings.length === 0 ? '' : ' (list them with --warnings)'}`
  if (problems.length > 0) {
    console.error(`\ndocs check failed: ${problems.length} problems (${summary})`)
    process.exit(1)
  }
  console.log(`docs ok: ${markdownFiles().length} files, ${summary}`)
}

/** Rewrites every "Whorl x.y.z" in the docs to `version`. */
export function setDocsVersion(version) {
  let changed = 0
  for (const file of markdownFiles()) {
    if (isDecisionRecord(file)) continue
    const text = readFileSync(file, 'utf8')
    const next = text.replace(VERSION_TEXT, `Whorl ${version}`)
    if (next !== text) {
      writeFileSync(file, next)
      changed += 1
    }
  }
  return changed
}

if (
  process.argv[1] !== undefined &&
  resolve(process.argv[1]) === resolve(new URL(import.meta.url).pathname)
) {
  const [command, ...rest] = process.argv.slice(2)
  if (command === 'check') {
    await check()
  } else if (command === 'generate') {
    await generate()
  } else if (command === 'affected') {
    affected(rest[0] ?? 'origin/main')
  } else if (command === 'version' && rest[0] !== undefined) {
    console.log(`set the version text in ${setDocsVersion(rest[0])} docs to ${rest[0]}`)
  } else {
    console.error(
      'usage: node scripts/docs.mjs check [--warnings] | affected [base] | generate | version <x.y.z>',
    )
    process.exit(1)
  }
}
