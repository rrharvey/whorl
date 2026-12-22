import css from './style.css?raw'

/** The hex colours one theme sets in style.css, by token name without the dashes. */
export function themeColors(theme: 'dark' | 'light'): Record<string, string> {
  // The first :root block is the dark theme, and the one in the light media query is second.
  const block = css.split(':root {')[theme === 'dark' ? 1 : 2]?.split('}')[0] ?? ''
  return Object.fromEntries(
    [...block.matchAll(/--([\w-]+): (#[0-9a-f]{6});/g)].map((match) => [match[1], match[2]]),
  )
}
