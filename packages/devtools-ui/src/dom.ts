/**
 * Builds elements via `createElement`/`textContent` only — never
 * `innerHTML` with interpolated data, anywhere in `views/*`. Trace payloads
 * and message content are model/tool output, i.e. untrusted-ish text, and
 * this is the rule this codebase relies on to avoid XSS in this package.
 */

type Attrs = Record<string, string>
type Child = Node | string | undefined | false

export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Attrs = {},
  ...children: readonly Child[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  for (const [name, value] of Object.entries(attrs)) {
    node.setAttribute(name, value)
  }
  for (const child of children) {
    if (child === undefined || child === false) continue
    node.append(typeof child === 'string' ? document.createTextNode(child) : child)
  }
  return node
}

export function clear(node: Element): void {
  node.replaceChildren()
}

export function mount(root: Element, ...children: readonly Child[]): void {
  clear(root)
  for (const child of children) {
    if (child === undefined || child === false) continue
    root.append(typeof child === 'string' ? document.createTextNode(child) : child)
  }
}
