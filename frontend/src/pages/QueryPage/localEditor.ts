import { loader } from "@monaco-editor/react";
import * as monaco from "monaco-editor/esm/vs/editor/edcore.main.js";
import "monaco-editor/esm/vs/basic-languages/sql/sql.contribution.js";
import EditorWorker from "monaco-editor/esm/vs/editor/editor.worker.js?worker";

// Configure the React loader before the first editor mounts. Otherwise it
// injects a script from its default CDN. Basic SQL uses the core editor worker.
Object.assign(self, {
  MonacoEnvironment: { getWorker: () => new EditorWorker() } satisfies monaco.Environment,
});
loader.config({ monaco });

export { Editor } from "@monaco-editor/react";
export { monaco };
