// jsdom has no layout, so it implements none of the scrolling methods. The
// stream scrolls the row under the cursor into view, which would throw here.
// Doing nothing is the honest stand-in: there is nothing to scroll.

// Not part of tsconfig.json's `include` — Vite's esbuild loader runs this file
// directly, no `tsc` needed, so it stays outside the package's browser-only
// `types: []` config.

Element.prototype.scrollIntoView = function scrollIntoView(): void {}
