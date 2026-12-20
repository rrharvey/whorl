// Writes the API reference pages in docs/reference/api from the TSDoc comments
// in packages/*/src, and checks that they match the code. It also writes each
// package's API.md: one line per export with its signature and the first
// sentence of its comment. A change to a package's public surface then shows up
// as a small diff in review.
//
//   node tools/api-docs/api-docs.mjs write   rewrite docs/reference/api and every API.md
//   node tools/api-docs/api-docs.mjs check   fail on a stale page or summary, an export with no comment,
//                                            or an export whose tier tag does not match its entry
//
// TypeDoc reads the sources with the TypeScript 6 copy this package depends on,
// because TypeScript 7 has no JavaScript API for it to call. Nothing here
// builds or type-checks the code. `pnpm build` and `pnpm typecheck` do that with
// TypeScript 7.

import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import { Application, OptionDefaults, ReflectionKind } from 'typedoc'
import { anchorsOf } from '../../scripts/docs.mjs'

const ROOT = new URL('../..', import.meta.url).pathname
const OUT = join(ROOT, 'docs/reference/api')
const TSCONFIG = join(ROOT, 'tools/api-docs/tsconfig.json')

// Folders under packages/ that publish no API of their own.
const SKIP = new Set()

function workspacePackages() {
  const found = new Map()
  for (const dir of readdirSync(join(ROOT, 'packages'))) {
    const manifestPath = join(ROOT, 'packages', dir, 'package.json')
    if (SKIP.has(dir) || !existsSync(manifestPath)) continue
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
    const deps = Object.keys({ ...manifest.dependencies, ...manifest.peerDependencies })
    found.set(manifest.name, { dir, name: manifest.name, deps, entries: entriesOf(dir, manifest) })
  }
  return found
}

// Each entry in the manifest's `exports` gets its own module: "." is the
// package's name, and "./testing" is "<name>/testing". A subpath entry's source
// is the file its built `default` was compiled from.
function entriesOf(dir, manifest) {
  const entries = []
  for (const [key, target] of Object.entries(manifest.exports ?? { '.': {} })) {
    const built = typeof target === 'string' ? target : (target.default ?? './dist/index.js')
    const source = built.replace(/^\.\/dist\//, 'src/').replace(/\.js$/, '.ts')
    const name = key === '.' ? manifest.name : `${manifest.name}/${key.slice(2)}`
    entries.push({
      name,
      file: join(ROOT, 'packages', dir, source),
      module: source.replace(/\.ts$/, ''),
    })
  }
  return entries
}

function isRoot(pkg, entry) {
  return entry.name === pkg.name
}

// TypeDoc gives a symbol to the first entry point that exports it, and every
// later entry point that re-exports it gets a link back. Listing each package
// after the packages it depends on puts every symbol on its home package's page.
function inDependencyOrder(packages) {
  const ordered = []
  const seen = new Set()
  const visit = (name) => {
    const pkg = packages.get(name)
    if (pkg === undefined || seen.has(name)) return
    seen.add(name)
    for (const dep of pkg.deps) visit(dep)
    ordered.push(pkg)
  }
  for (const name of [...packages.keys()].toSorted((a, b) => a.localeCompare(b))) visit(name)
  return ordered
}

async function render(out) {
  const packages = inDependencyOrder(workspacePackages())
  const app = await Application.bootstrapWithPlugins({
    // Within a package, the subpath entries come before ".", in the order the
    // manifest lists them. The "." entry re-exports from the others, so the
    // symbols land on the page of the entry they live in.
    entryPoints: packages.flatMap((pkg) =>
      [
        ...pkg.entries.filter((e) => !isRoot(pkg, e)),
        ...pkg.entries.filter((e) => isRoot(pkg, e)),
      ].map((entry) => entry.file),
    ),
    entryPointStrategy: 'resolve',
    tsconfig: TSCONFIG,
    plugin: ['typedoc-plugin-markdown'],
    out,
    name: 'Whorl API reference',
    readme: 'none',
    outputFileStrategy: 'modules',
    // TypeScript 6 is only reading the code here. The TypeScript 7 build
    // already reports type errors, and the two versions may disagree.
    skipErrorChecking: true,
    // Source links carry line numbers, so every edit anywhere would make a
    // page stale.
    disableSources: true,
    excludePrivate: true,
    // An export tagged @internal must not reach a public entry. Keeping it in
    // the project lets the check below name it.
    excludeInternal: false,
    modifierTags: [...OptionDefaults.modifierTags, ...TIERS.map((tier) => `@${tier}`)],
    hidePageHeader: true,
    hideBreadcrumbs: true,
    useCodeBlocks: true,
    logLevel: 'Warn',
  })
  const project = await app.convert()
  if (project === undefined) throw new Error('TypeDoc could not read the packages')

  // TypeDoc names each module after its folder, such as "agent/src". Readers
  // know the packages by their npm names.
  const byDir = new Map(
    packages.flatMap((pkg) =>
      pkg.entries.flatMap((entry) => [
        [`${pkg.dir}/${entry.module}`, entry.name],
        // An entry built from an index file is named after its folder.
        ...(entry.module.endsWith('/index')
          ? [[`${pkg.dir}/${entry.module.slice(0, -'/index'.length)}`, entry.name]]
          : []),
      ]),
    ),
  )
  for (const module of project.children ?? []) {
    module.name = byDir.get(module.name) ?? module.name
  }

  await app.generateOutputs(project)
  if (app.logger.hasErrors()) throw new Error('TypeDoc reported errors')
  fixAnchors(out)
  return project
}

// The markdown plugin slugs a property's anchor from its dotted path, so the
// `delta` property of `Variant` takes "variantdelta" before the `VariantDelta`
// heading does. Links to that heading then end in "-1", and GitHub has no such
// anchor. This points each such link back at the heading.
function fixAnchors(out) {
  for (const path of filesUnder(out).keys()) {
    const file = join(out, path)
    const text = readFileSync(file, 'utf8')
    const fixed = text.replaceAll(/\]\(([^)#\s]*)#([^)\s]+)\)/g, (link, target, anchor) => {
      const page = target === '' ? file : join(dirname(file), target)
      if (!existsSync(page)) return link
      const anchors = anchorsOf(page)
      const base = /^(.+)-\d+$/.exec(anchor)?.[1]
      if (anchors.has(anchor) || base === undefined || !anchors.has(base)) return link
      return `](${target}#${base})`
    })
    if (fixed !== text) writeFileSync(file, fixed)
  }
}

function hasComment(reflection) {
  if (reflection.comment !== undefined) return true
  const signatures = [
    ...(reflection.signatures ?? []),
    ...(reflection.type?.declaration?.signatures ?? []),
  ]
  return signatures.some((signature) => signature.comment !== undefined)
}

// Every exported symbol needs a comment. A re-export of a symbol another
// package owns is a link, and the owner's comment covers it.
function undocumented(project) {
  const missing = []
  for (const module of project.children ?? []) {
    for (const child of module.children ?? []) {
      if (child.kind === ReflectionKind.Reference) continue
      if (!hasComment(child)) missing.push(`${module.name}: ${child.name}`)
    }
  }
  return missing
}

// Every export carries one of these tags. A stable export keeps its shape until
// the next major release. An advanced export may change in any minor release,
// and it lives in an entry whose name ends in /advanced so an import shows the
// choice. An internal export is for Whorl's own modules and stays out of every
// entry.
const TIERS = ['stable', 'advanced', 'internal']

function tierOf(reflection) {
  const comments = [
    reflection.comment,
    ...(reflection.signatures ?? []).map((signature) => signature.comment),
  ]
  const tags = new Set()
  for (const comment of comments) {
    for (const tier of TIERS) if (comment?.modifierTags.has(`@${tier}`)) tags.add(tier)
  }
  return [...tags]
}

function entryTier(name) {
  return name.endsWith('/advanced') ? 'advanced' : 'stable'
}

// Each export's tag has to match its entry: stable in a plain entry, advanced in
// an /advanced one. A re-export is held to its target's tag.
function mistiered(project) {
  const problems = []
  for (const module of project.children ?? []) {
    const want = entryTier(module.name)
    for (const child of module.children ?? []) {
      const target =
        child.kind === ReflectionKind.Reference ? child.getTargetReflectionDeep() : child
      const tiers = tierOf(target)
      const where = `${module.name}: ${child.name}`
      if (tiers.length === 0) {
        problems.push(
          `${where} has no tier tag\n  fix: add @${want} to its comment, or move it to the entry its tier belongs in`,
        )
      } else if (tiers.length > 1) {
        problems.push(`${where} has more than one tier tag (${tiers.join(', ')})\n  fix: keep one`)
      } else if (tiers[0] !== want) {
        const fix =
          tiers[0] === 'internal'
            ? 'drop it from the entry, and import it by its module path inside the package'
            : `export it from ${want === 'stable' ? `${module.name}/advanced` : module.name.slice(0, -'/advanced'.length)}, or change its tag`
        problems.push(`${where} is tagged @${tiers[0]} in a ${want} entry\n  fix: ${fix}`)
      }
    }
  }
  return problems
}

const KIND_WORDS = new Map([
  [ReflectionKind.Function, 'function'],
  [ReflectionKind.Class, 'class'],
  [ReflectionKind.Interface, 'interface'],
  [ReflectionKind.TypeAlias, 'type'],
  [ReflectionKind.Variable, 'const'],
  [ReflectionKind.Enum, 'enum'],
  [ReflectionKind.Namespace, 'namespace'],
])

/** The first sentence of a reflection's comment, as plain text on one line. */
function firstSentence(reflection) {
  const comment = reflection.comment ?? reflection.signatures?.[0]?.comment
  const text = (comment?.summary ?? [])
    .map((part) => part.text)
    .join('')
    .replace(/\s+/g, ' ')
    .trim()
  const end = text.search(/[.!?](\s|$)/)
  return end === -1 ? text : text.slice(0, end + 1)
}

/** A one-line signature: parameters and return type for a function, the type for a const. */
function signatureOf(reflection) {
  const signature = reflection.signatures?.[0]
  if (signature !== undefined) {
    const params = (signature.parameters ?? [])
      .map(
        (param) =>
          `${param.name}${param.flags.isOptional ? '?' : ''}: ${param.type?.toString() ?? 'unknown'}`,
      )
      .join(', ')
    const extra =
      (reflection.signatures?.length ?? 1) > 1
        ? ` (+${reflection.signatures.length - 1} overloads)`
        : ''
    return `${reflection.name}(${params}): ${signature.type?.toString() ?? 'void'}${extra}`
  }
  if (reflection.kind === ReflectionKind.Variable && reflection.type !== undefined) {
    const type = reflection.type.toString()
    return type.length > 120 ? reflection.name : `${reflection.name}: ${type}`
  }
  return reflection.name
}

/** Each package's API.md text, keyed by the package's folder name. */
function summaries(project) {
  const modules = new Map((project.children ?? []).map((module) => [module.name, module]))
  const out = new Map()
  for (const pkg of workspacePackages().values()) {
    const root = modules.get(pkg.name)
    if (root === undefined) continue
    const lines = [
      `# ${pkg.name} API`,
      '',
      'Every export of this package, with its signature and the first sentence of its comment.',
      '`pnpm docs:api` writes this file from the code, and `pnpm check` fails when it is out of',
      'date. Do not edit it by hand.',
      `The [reference page](../../docs/reference/api/${pkg.name}.md) has the full comments.`,
      '',
      'Entries whose names end in `/advanced` hold the advanced exports, which may change in any',
      'minor release. Every other entry holds stable exports, which keep their shape until the next',
      'major release.',
      '',
    ]
    for (const entry of pkg.entries) {
      const module = modules.get(entry.name)
      if (module === undefined) continue
      if (entry.name !== pkg.name) {
        lines.push(
          '',
          `## ${entry.name}`,
          '',
          `${entryTier(entry.name) === 'stable' ? 'Stable' : 'Advanced'}. Imported from \`${entry.name}\`. The [reference page](../../docs/reference/api/${entry.name}.md) has the full comments.`,
          '',
        )
      }
      lines.push(...exportLines(module))
    }
    out.set(pkg.dir, `${lines.join('\n')}\n`)
  }
  return out
}

/** One line per export of a module: its kind, its signature and its first sentence. */
function exportLines(module) {
  const lines = []
  {
    const children = (module.children ?? []).toSorted((a, b) => a.name.localeCompare(b.name))
    for (const child of children) {
      if (child.kind === ReflectionKind.Reference) {
        lines.push(`- re-export \`${child.name}\``)
        continue
      }
      const kind =
        KIND_WORDS.get(child.kind) ?? ReflectionKind.singularString(child.kind).toLowerCase()
      const sentence = firstSentence(child)
      lines.push(`- ${kind} \`${signatureOf(child)}\`${sentence === '' ? '' : `: ${sentence}`}`)
    }
  }
  return lines
}

function summaryPath(dir) {
  return join(ROOT, 'packages', dir, 'API.md')
}

function staleSummaries(fresh) {
  const problems = []
  for (const [dir, text] of fresh) {
    const path = summaryPath(dir)
    if (!existsSync(path)) problems.push(`packages/${dir}/API.md: missing`)
    else if (readFileSync(path, 'utf8') !== text)
      problems.push(`packages/${dir}/API.md: out of date`)
  }
  return problems
}

function filesUnder(dir) {
  if (!existsSync(dir)) return new Map()
  const files = new Map()
  for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue
    const path = join(entry.parentPath, entry.name)
    files.set(relative(dir, path), readFileSync(path, 'utf8'))
  }
  return files
}

function stalePages(fresh, current) {
  const problems = []
  for (const [path, text] of fresh) {
    if (!current.has(path)) problems.push(`docs/reference/api/${path}: missing`)
    else if (current.get(path) !== text) problems.push(`docs/reference/api/${path}: out of date`)
  }
  for (const path of current.keys()) {
    if (!fresh.has(path)) problems.push(`docs/reference/api/${path}: no package writes this page`)
  }
  return problems
}

async function write() {
  rmSync(OUT, { recursive: true, force: true })
  const project = await render(OUT)
  console.log(`api docs: wrote ${filesUnder(OUT).size} pages to docs/reference/api`)
  const written = summaries(project)
  for (const [dir, text] of written) writeFileSync(summaryPath(dir), text)
  console.log(`api docs: wrote ${written.size} package API.md summaries`)
  const missing = undocumented(project)
  const tiers = mistiered(project)
  if (tiers.length > 0)
    console.log(`api docs: ${tiers.length} exports break the tier rules:\n  ${tiers.join('\n  ')}`)
  if (missing.length > 0) {
    console.log(`api docs: ${missing.length} exports have no comment:\n  ${missing.join('\n  ')}`)
  }
}

async function check() {
  const scratch = mkdtempSync(join(tmpdir(), 'whorl-api-docs-'))
  try {
    const project = await render(scratch)
    const problems = [
      ...[
        ...stalePages(filesUnder(scratch), filesUnder(OUT)),
        ...staleSummaries(summaries(project)),
      ].map((problem) => `${problem}\n  fix: run pnpm docs:api`),
      ...undocumented(project).map(
        (name) => `${name} has no comment\n  fix: add a TSDoc comment where it is declared`,
      ),
      ...mistiered(project),
    ]
    if (problems.length > 0) {
      for (const problem of problems) console.error(problem)
      process.exit(1)
    }
    console.log(`api docs ok: ${filesUnder(OUT).size} pages and every API.md match the code`)
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}

const command = process.argv[2]
if (command === 'write') await write()
else if (command === 'check') await check()
else {
  console.error('usage: node tools/api-docs/api-docs.mjs write|check')
  process.exit(1)
}
