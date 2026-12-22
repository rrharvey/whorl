// The parts of the docs that are built from the code.
//
// A generated section in a markdown file sits between two comments:
//
//   <!-- generated: event-types. Run pnpm docs:generate to update it. -->
//   ...
//   <!-- end generated -->
//
// The name after "generated:" picks a generator below. `pnpm docs:generate`
// rewrites every section, and `pnpm docs:check` fails when a section differs
// from what its generator builds now. A section is compared cell by cell, so
// the formatter's column padding never counts as a difference.

import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const START = /^<!-- generated: ([\w-]+)\..*-->\s*$/
const END = '<!-- end generated -->'

/** A markdown table from a header row and body rows. Cells must not hold a `|`. */
function table(header, rows) {
  return [tableRow(header), tableRow(header.map(() => '---')), ...rows.map(tableRow)].join('\n')
}

function tableRow(cells) {
  return `| ${cells.join(' | ')} |`
}

const code = (text) => `\`${text}\``

/** The table of every event type, from `EVENT_TYPES` in the events package. */
async function eventTypes(root) {
  const { EVENT_TYPES } = await import(
    join(root, 'packages', 'whorl', 'src', 'events', 'event-types.ts')
  )
  const stream = { run: 'run', conversation: 'conversation', either: 'run or conversation' }
  const rows = EVENT_TYPES.map((entry) => [
    code(entry.type),
    entry.entity,
    entry.durability === 'transient' ? 'none, sent live only' : stream[entry.stream],
    entry.notWritten === true ? `${entry.summary}. Whorl never writes it` : entry.summary,
  ])
  return table(['Event', 'About', 'Stream', 'What it records'], rows)
}

function protocolSchema(root) {
  const path = join(root, 'packages', 'whorl', 'protocol', 'client-protocol.schema.json')
  return JSON.parse(readFileSync(path, 'utf8')).$defs
}

function definition(defs, ref) {
  return defs[ref.replace('#/$defs/', '')]
}

/** The fields of an object definition: required ones first, then the optional ones. */
function fieldList(def) {
  if (def === undefined || def.properties === undefined) return 'none'
  const required = new Set(def.required ?? [])
  const names = Object.keys(def.properties)
  const must = names.filter((name) => required.has(name)).map(code)
  const may = names.filter((name) => !required.has(name)).map(code)
  if (must.length === 0 && may.length === 0) return 'none'
  const parts = []
  if (must.length > 0) parts.push(must.join(', '))
  if (may.length > 0) parts.push(`optional ${may.join(', ')}`)
  return parts.join('; ').replace('; ', ', and ')
}

/** The table of client events and their payload fields, from the protocol schema. */
function clientEvents(root) {
  const defs = protocolSchema(root)
  const scopes = {
    '#/$defs/ConversationScope': 'conversation',
    '#/$defs/RunScope': 'run',
    '#/$defs/StepScope': 'run, in a step',
    '#/$defs/ToolCallScope': 'run, for one tool call',
  }
  const rows = defs.KnownEventRules.allOf.map((rule) => {
    const type = rule.if.properties.type.const
    const event = definition(defs, rule.then.$ref)
    const stream =
      event.properties?.durability?.const === 'transient'
        ? 'none, sent live only'
        : (scopes[event.$ref] ?? 'see the schema')
    const payloadRef = event.properties?.payload?.$ref
    const payload = payloadRef === undefined ? undefined : definition(defs, payloadRef)
    return [code(type), stream, fieldList(payload)]
  })
  return table(['Event', 'Stream', 'Payload fields'], rows)
}

/** The routes a client calls, with their request and answer bodies, from the protocol schema. */
function clientRoutes(root) {
  const defs = protocolSchema(root)
  const routes = new Map()
  const route = (name) => {
    if (!routes.has(name)) routes.set(name, { name, request: undefined, answers: [] })
    return routes.get(name)
  }
  for (const def of Object.values(defs)) {
    const match = /^((?:GET|POST) \/\S+?)\.(?:\s|$)/.exec(def.description ?? '')
    if (match !== null) route(match[1]).request = def
  }
  const known = [...routes.keys()]
  for (const def of Object.values(defs)) {
    const match = /^(2\d\d) from (.+?)(?:\.\s|\.?$)/.exec(def.description ?? '')
    if (match === null) continue
    for (const raw of match[2].split(' and ')) {
      // A description may shorten a path as `.../branches`. It means the
      // request route that ends that way.
      const [method, path] = raw.trim().split(' ')
      const full = path.startsWith('...')
        ? known.find((name) => name.startsWith(method) && name.endsWith(path.slice(3)))
        : `${method} ${path}`
      route(full ?? raw.trim()).answers.push(`${match[1]} ${fieldList(def)}`)
    }
  }
  const rows = [...routes.values()].map((entry) => [
    code(entry.name),
    entry.request === undefined ? 'none' : fieldList(entry.request),
    entry.answers.join('; ') || 'see the schema',
    entry.request?.properties?.expectedHeadNodeId === undefined ? 'no' : 'yes',
  ])
  return table(['Route', 'Request fields', 'Success', 'Head guard'], rows)
}

const GENERATORS = {
  'event-types': eventTypes,
  'client-events': clientEvents,
  'client-routes': clientRoutes,
}

/**
 * The generated sections in a file's text, each with what its generator builds
 * now. A section whose name has no generator comes back with `error` set.
 */
export async function generatedSections(root, text) {
  const lines = text.split('\n')
  const sections = []
  for (let index = 0; index < lines.length; index += 1) {
    const start = START.exec(lines[index])
    if (start === null) continue
    const end = lines.indexOf(END, index + 1)
    const generator = GENERATORS[start[1]]
    const section = { name: start[1], startLine: index + 1, endLine: end + 1 }
    if (end === -1) section.error = `the generated section "${start[1]}" has no ${END} line`
    else if (generator === undefined) section.error = `no generator is named "${start[1]}"`
    else {
      section.current = lines
        .slice(index + 1, end)
        .join('\n')
        .trim()
      section.generator = generator
    }
    sections.push(section)
  }
  const wanted = await Promise.all(sections.map((section) => section.generator?.(root)))
  sections.forEach((section, index) => {
    section.wanted = wanted[index]
  })
  return sections
}

/** A table with its column padding removed. */
function normalizeTable(text) {
  return text
    .trim()
    .split('\n')
    .map((line) => line.replace(/\s+/g, ' ').replace(/-{3,}/g, '---').trim())
    .join('\n')
}

/** Whether two tables hold the same cells, whatever the column padding. */
export function sameTable(a, b) {
  return normalizeTable(a) === normalizeTable(b)
}

/** The file's text with every generated section rebuilt. */
export async function regenerate(root, text) {
  const lines = text.split('\n')
  const sections = await generatedSections(root, text)
  for (const section of sections.toReversed()) {
    if (section.error !== undefined) throw new Error(section.error)
    lines.splice(section.startLine, section.endLine - section.startLine - 1, '', section.wanted, '')
  }
  return lines.join('\n')
}

// The core package's README, which npm shows on the package's page, is the
// repository README with every relative link made a full URL, because npm
// cannot follow a link relative to the repository. Links to a package folder
// point at the package's npm page.

const REPOSITORY_URL = 'https://github.com/rrharvey/whorl'
const RAW_URL = 'https://raw.githubusercontent.com/rrharvey/whorl/main'
const PACKAGE_FOLDERS = {
  whorl: '@rharvey/whorl',
  anthropic: '@rharvey/whorl-anthropic',
  openai: '@rharvey/whorl-openai',
  postgres: '@rharvey/whorl-postgres',
  react: '@rharvey/whorl-react',
  opentelemetry: '@rharvey/whorl-opentelemetry',
  devtools: '@rharvey/whorl-devtools',
  testing: '@rharvey/whorl-testing',
}

/** Where the core package's README lives, relative to the repository root. */
export const PACKAGE_README = 'packages/whorl/README.md'

/** The core package's README, built from the repository README. */
export function packageReadme(root) {
  const fullUrl = (path, kind) => {
    const folder = /^packages\/(\w+)\/?$/.exec(path)
    if (folder !== null && PACKAGE_FOLDERS[folder[1]] !== undefined) {
      return `https://www.npmjs.com/package/${PACKAGE_FOLDERS[folder[1]]}`
    }
    if (kind === 'image') return `${RAW_URL}/${path}`
    const isFile = /\.\w+$/.test(path) || path === 'LICENSE'
    return `${REPOSITORY_URL}/${isFile ? 'blob' : 'tree'}/main/${path}`
  }
  const text = readFileSync(join(root, 'README.md'), 'utf8')
    .replace(
      /(src|srcset)="\.\/([^"]+)"/g,
      (_, name, path) => `${name}="${fullUrl(path, 'image')}"`,
    )
    .replace(/href="\.\/([^"]+)"/g, (_, path) => `href="${fullUrl(path, 'link')}"`)
    .replace(
      /\]\(\.\/([^)#]*)(#[^)]*)?\)/g,
      (_, path, hash) => `](${fullUrl(path, 'link')}${hash ?? ''})`,
    )
  return `<!-- Generated from the repository README by pnpm docs:generate. Edit README.md instead. -->\n\n${text}`
}
