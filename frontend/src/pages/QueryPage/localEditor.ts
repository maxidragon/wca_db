import { loader } from "@monaco-editor/react";
import * as monaco from "monaco-editor/editor";
import "monaco-editor/features/register.all";
import "monaco-editor/languages/definitions/sql/register";
import EditorWorker from "monaco-editor/editor/editor.worker?worker";

// Configure the React loader before the first editor mounts. Otherwise it
// injects a script from its default CDN. Basic SQL uses the core editor worker.
Object.assign(self, {
  MonacoEnvironment: { getWorker: () => new EditorWorker() } satisfies monaco.Environment,
});
loader.config({ monaco });

export { Editor } from "@monaco-editor/react";
export { monaco };
