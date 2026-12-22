/// <reference types="vite/client" />

declare module '*.ps1' {
  const contents: string;
  export default contents;
}
