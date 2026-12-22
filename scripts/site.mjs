/**
 * The homepage in `site/`, published at https://whorl.rharv.com/.
 *
 *   node scripts/site.mjs build   write the finished page to site/dist
 *   node scripts/site.mjs check   fail when the page points at something missing
 *
 * `build` copies the page and adds the dev tools screenshot and the logo from
 * where they already live, so the page never holds a second copy. `check` runs
 * in `pnpm lint`. It resolves each local file and each link into this
 * repository, and compares the page's commands and example with the README's,
 * whose example the docs check compiles.
 */

import { cpSync, existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const SITE = join(ROOT, 'site')
const DIST = join(SITE, 'dist')
const HOME = 'https://whorl.rharv.com/'
const REPOSITORY = 'https://github.com/rrharvey/whorl'

/** Files the page shows that live elsewhere in the repository. */
const BORROWED = {
  'devtools-dark.png': 'docs/images/devtools-dark.png',
  'whorl.svg': 'packages/devtools/ui/public/whorl.svg',
}
const OWN = ['index.html', 'style.css', 'copy.js', 'fonts', 'screens', 'robots.txt', 'sitemap.xml']

function build() {
  rmSync(DIST, { recursive: true, force: true })
  mkdirSync(DIST)
  for (const name of OWN) cpSync(join(SITE, name), join(DIST, name), { recursive: true })
  for (const [name, from] of Object.entries(BORROWED)) cpSync(join(ROOT, from), join(DIST, name))
  console.log(`site built: open ${join(DIST, 'index.html')}`)
}

/** Where a link from the page leads in this repository, or undefined when it leads elsewhere. */
function target(link) {
  const path = link.startsWith(HOME) ? link.slice(HOME.length) : link
  if (path.startsWith(REPOSITORY)) {
    const file = /^\/(?:blob|tree)\/main\/([^#]+)/.exec(path.slice(REPOSITORY.length))
    return file === null ? undefined : join(ROOT, file[1])
  }
  if (/^(https?:|#)/.test(path)) return undefined
  if (path === '' || path === './') return SITE
  if (BORROWED[path] !== undefined) return join(ROOT, BORROWED[path])
  return OWN.includes(path.split('/')[0]) ? join(SITE, path) : join(DIST, 'not-published', path)
}

/** The text a reader sees in the element with this id. */
function textOf(html, id) {
  const found = new RegExp(`<pre\\b[^>]*\\bid="${id}"[^>]*>([\\s\\S]*?)</pre>`).exec(html)
  return found?.[1].replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&').trim()
}

function check() {
  const problems = []
  const html = readFileSync(join(SITE, 'index.html'), 'utf8')
  const css = readFileSync(join(SITE, 'style.css'), 'utf8')
  const readme = readFileSync(join(ROOT, 'README.md'), 'utf8')

  const links = [
    ...[...html.matchAll(/\b(?:href|src|srcset|content)="([^"]+)"/g)]
      .filter(([attribute, link]) => !attribute.startsWith('content') || link.startsWith(HOME))
      .map(([, link]) => link),
    ...[...css.matchAll(/url\('([^']+)'\)/g)].map(([, link]) => link),
  ]
  for (const link of links) {
    const file = target(link)
    if (file !== undefined && !existsSync(file)) problems.push(`nothing is at ${link}`)
    if (link.startsWith('#') && !html.includes(`id="${link.slice(1)}"`)) {
      problems.push(`no element has the id ${link}`)
    }
  }

  const blocks = (language) =>
    [...readme.matchAll(new RegExp(`\`\`\`${language}\\n([\\s\\S]*?)\`\`\``, 'g'))].map(
      ([, code]) => code.trim(),
    )
  if (textOf(html, 'config') !== blocks('ts')[0]) {
    problems.push('the example differs from the first ts example in README.md')
  }
  if (textOf(html, 'install') !== blocks('sh').join('\n')) {
    problems.push('the commands differ from the sh examples in README.md')
  }

  for (const problem of problems) console.error(`site/index.html: ${problem}`)
  if (problems.length > 0) process.exit(1)
  console.log(`site ok: ${links.length} links, and the example matches the README`)
}

const commands = { build, check }
const command = commands[process.argv[2]]
if (command === undefined) {
  console.error('usage: node scripts/site.mjs <build|check>')
  process.exit(1)
}
command()
