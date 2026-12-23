// A file taken in as its text at build time (vite's ?raw), such as artifact-runtime.js.
declare module "*?raw" {
  const text: string;
  export default text;
}
