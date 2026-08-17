/** Vite hands back the file's text for a `?raw` import. */
declare module '*?raw' {
  const contents: string
  export default contents
}
