// `import svg from './x.svg' with { type: 'text' }` yields the raw markup as a
// string (bun's text loader). Ambient declaration for editor/typecheck; bun
// resolves the import at build/runtime regardless.
declare module '*.svg' {
  const content: string;
  export default content;
}
