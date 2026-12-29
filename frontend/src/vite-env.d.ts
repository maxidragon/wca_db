/// <reference types="vite/client" />

// Monaco's core entry loads the editor commands and re-exports its typed API.
declare module "monaco-editor/esm/vs/editor/edcore.main.js" {
  export * from "monaco-editor/esm/vs/editor/editor.api.js";
}
