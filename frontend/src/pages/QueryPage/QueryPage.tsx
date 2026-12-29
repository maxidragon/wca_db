import React, { useState, useEffect, useMemo, useRef } from "react";
import { backendRequest } from "../../utils/request";
import type { Monaco } from "@monaco-editor/react";
import type { IDisposable } from "monaco-editor";
import { useSearchParams } from "react-router-dom";
import { useSavedList } from "../../utils/useSavedList";
import { getSchema } from "../../utils/utils";
import { VscAdd, VscChromeClose } from "react-icons/vsc";
import toast from "react-hot-toast";
import ActionButtons from "./Components/ActionButtons";

/** A row of whatever the user's own SELECT returned: its columns are known only at runtime. */
export type QueryResultRow = Record<string, unknown>;

// Taken from the provider monaco itself expects, so the suggestions this page builds cannot
// drift from what it accepts.
type CompletionProvider = Parameters<
  Monaco["languages"]["registerCompletionItemProvider"]
>[1];
type Suggestion = NonNullable<
  Awaited<ReturnType<NonNullable<CompletionProvider["provideCompletionItems"]>>>
>["suggestions"][number];

// What every request asks for. The pageSize state follows the response instead, which for a
// query with its own LIMIT is its row count, so it must not be sent back as the next request's.
const PAGE_SIZE = 20;

const QueryPage: React.FC = () => {
  const [editorModule, setEditorModule] = useState<typeof import("./localEditor")>();
  const { Editor, monaco } = editorModule ?? {};
  const [searchParams] = useSearchParams();
  // A shared link only fills the Sandbox: it never runs the query, which can be heavy and is
  // logged against the user, and never touches the saved queries.
  const [defaultQueryValue, setDefaultQueryValue] = useState<string>(
    searchParams.get("query") || ""
  );
  const [query, setQuery] = useState<string>(defaultQueryValue);
  const [results, setResults] = useState<QueryResultRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(PAGE_SIZE);
  const [total, setTotal] = useState(0);
  const [isLoading, setIsLoading] = useState(false);
  const [isExporting, setIsExporting] = useState(false);
  // The SQL behind the results on screen, parameters filled in: an export downloads what the
  // table shows even after the editor has moved on.
  const [executedQuery, setExecutedQuery] = useState<string | null>(null);
  const { items: savedQueries, save, available, importLegacy } = useSavedList("query");
  const [currentQueryIndex, setCurrentQueryIndex] = useState<number>(-1);
  const [queryNameChangeIndex, setQueryNameChangeIndex] = useState<
    number | null
  >(null);

  const params = useMemo(() => {
    const matches = query.match(/:\w+/g) || [];
    return Array.from(new Set(matches));
  }, [query]);

  const [paramValues, setParamValues] = useState<Record<string, string>>({});
  const [autocompleteEnabled, setAutocompleteEnabled] = useState<boolean>(
    () => {
      const saved = localStorage.getItem("autocompleteEnabled");
      return saved !== null ? saved === "true" : true;
    }
  );

  const toggleAutocomplete = () => {
    setAutocompleteEnabled((prev) => {
      localStorage.setItem("autocompleteEnabled", (!prev).toString());
      return !prev;
    });
  };

  useEffect(() => {
    if (!autocompleteEnabled || editorModule) return;
    let active = true;
    import("./localEditor").then(
      (editor) => {
        if (active) setEditorModule(editor);
      },
      () => {
        if (!active) return;
        setAutocompleteEnabled(false);
        toast.error("Could not load autocomplete. You can still edit and run SQL.");
      }
    );
    return () => { active = false; };
  }, [autocompleteEnabled, editorModule]);

  useEffect(() => {
    if (!monaco) return;
    let active = true;
    let provider: IDisposable | undefined;
    const addSuggestions = async () => {
      const response = await getSchema();
      if (!active) return;
      if (response.status === 200 && response.data) {
        const schemaData = response.data;

        provider = monaco.languages.registerCompletionItemProvider("sql", {
          triggerCharacters: [" ", ".", ","],
          provideCompletionItems: (model, position) => {
            const textUntilPosition = model.getValueInRange({
              startLineNumber: 1,
              startColumn: 1,
              endLineNumber: position.lineNumber,
              endColumn: position.column,
            });

            const word = model.getWordUntilPosition(position);
            const range = {
              startLineNumber: position.lineNumber,
              endLineNumber: position.lineNumber,
              startColumn: word.startColumn,
              endColumn: word.endColumn,
            };

            const suggestions: Suggestion[] = [];
            const keywords = [
              "SELECT",
              "FROM",
              "WHERE",
              "JOIN",
              "LEFT JOIN",
              "RIGHT JOIN",
              "INNER JOIN",
              "GROUP BY",
              "ORDER BY",
              "LIMIT",
              "AS",
              "ON",
              "AND",
              "OR",
              "NOT",
              "DISTINCT",
            ];
            keywords.forEach((kw) =>
              suggestions.push({
                label: kw,
                kind: monaco.languages.CompletionItemKind.Keyword,
                insertText: kw,
                range,
              })
            );

            const tableMatches = Array.from(
              textUntilPosition.matchAll(/(?:FROM|JOIN)\s+(\w+)/gi)
            );
            const usedTables = tableMatches.map((m) => m[1]);
            const lastTokens = textUntilPosition.match(/(\w+|\.)+/g) || [];
            const lastToken = lastTokens[lastTokens.length - 1] || "";
            const tableDotMatch = lastToken.match(/^(\w+)\.$/);

            if (tableDotMatch && schemaData[tableDotMatch[1]]) {
              schemaData[tableDotMatch[1]].columns.forEach((col) => {
                suggestions.push({
                  label: col.name,
                  kind: monaco.languages.CompletionItemKind.Field,
                  insertText: col.name,
                  detail: col.type,
                  range,
                });
              });
              return { suggestions };
            }

            const selectContext = /SELECT[\s\S]*$/i.test(textUntilPosition);
            const lastChar = textUntilPosition.slice(-1);
            if (
              selectContext &&
              (lastChar === " " ||
                lastChar === "," ||
                lastToken.toUpperCase() !== "FROM")
            ) {
              usedTables.forEach((t) => {
                if (schemaData[t]) {
                  schemaData[t].columns.forEach((col) => {
                    suggestions.push({
                      label: col.name,
                      kind: monaco.languages.CompletionItemKind.Field,
                      insertText: col.name,
                      detail: `${t}.${col.name}`,
                      range,
                    });
                  });
                }
              });
            }

            if (
              /WHERE\s*$|AND\s*$|ON\s*$|GROUP\s+BY\s*$|ORDER\s+BY\s*$/i.test(
                textUntilPosition
              )
            ) {
              usedTables.forEach((t) => {
                if (schemaData[t]) {
                  schemaData[t].columns.forEach((col) => {
                    suggestions.push({
                      label: col.name,
                      kind: monaco.languages.CompletionItemKind.Field,
                      insertText: col.name,
                      detail: `${t}.${col.name}`,
                      range,
                    });
                  });
                }
              });
            }

            if (/FROM\s*$|JOIN\s*$/i.test(textUntilPosition)) {
              Object.keys(schemaData).forEach((table) => {
                suggestions.push({
                  label: table,
                  kind: monaco.languages.CompletionItemKind.Class,
                  insertText: table,
                  detail: "table",
                  range,
                });
              });
            }

            if (
              /SELECT\s*$/i.test(textUntilPosition) ||
              lastToken === "," ||
              selectContext
            ) {
              Object.entries(schemaData).forEach(([tableName, table]) => {
                table.columns.forEach((col) => {
                  suggestions.push({
                    label: col.name,
                    kind: monaco.languages.CompletionItemKind.Field,
                    insertText: col.name,
                    detail: `${col.name} (${tableName})`,
                    range,
                  });
                });
              });
            }

            return { suggestions };
          },
        });
      } else if (response.status !== 401) {
        // A 401 has already ended the session in backendRequest.
        toast.error("Error fetching schema");
      }
    };
    addSuggestions().catch(() => {
      if (active) toast.error("Error fetching schema");
    });
    return () => {
      active = false;
      provider?.dispose();
    };
  }, [monaco]);

  const editQuery = (text: string) => {
    setQuery(text);
    if (currentQueryIndex < 0) setDefaultQueryValue(text);
    else save(savedQueries.map((item, index) =>
      index === currentQueryIndex ? { ...item, query: text } : item
    ));
  };

  const createQuery = () => {
    if (!save([...savedQueries, { name: "New query", query: "" }])) return;
    setCurrentQueryIndex(savedQueries.length);
    setQuery("");
  };

  const loadQuery = (index: number) => {
    if (index === -1) {
      setQuery(defaultQueryValue);
      setCurrentQueryIndex(-1);
    } else {
      setQuery(savedQueries[index].query);
      setCurrentQueryIndex(index);
    }
  };

  const removeQuery = (id: number) => {
    if (!save(savedQueries.filter((_, index) => index !== id))) return;
    if (currentQueryIndex === id) {
      setQuery(defaultQueryValue);
      setCurrentQueryIndex(-1);
    } else if (currentQueryIndex > id) {
      setCurrentQueryIndex(currentQueryIndex - 1);
    }
  };

  const renameEditedQuery = (newName: string) => {
    save(savedQueries.map((item, index) =>
      index === queryNameChangeIndex ? { ...item, name: newName } : item
    ));
  };

  const handleExecute = async (newPage = 1) => {
    if (!query.trim()) return;
    let finalQuery = query;
    params.forEach((p) => {
      const value = paramValues[p] ?? "";
      finalQuery = finalQuery.replace(new RegExp(p, "g"), value);
    });

    try {
      setIsLoading(true);
      const res = await backendRequest("api/query", "POST", true, {
        query: finalQuery,
        page: newPage,
        pageSize: PAGE_SIZE,
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || "Unknown error");
        setResults([]);
        setExecutedQuery(null);
      } else {
        setResults(data.rows || []);
        setExecutedQuery(finalQuery);
        setError(null);
        setPage(newPage);
        setPageSize(data.pageSize || pageSize);
        setTotal(data.total || 0);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not run the query");
      setResults([]);
      setExecutedQuery(null);
    } finally {
      setIsLoading(false);
    }
  };

  const handleExport = async () => {
    if (!executedQuery) return;
    try {
      setIsExporting(true);
      const res = await backendRequest("api/query/export", "POST", true, {
        query: executedQuery,
      });
      if (!res.ok) {
        // A 401 has already ended the session in backendRequest.
        if (res.status !== 401) {
          const data = await res.json().catch(() => ({}));
          toast.error(data.error || "Could not export the results");
        }
        return;
      }
      const name =
        currentQueryIndex >= 0 ? savedQueries[currentQueryIndex].name : "";
      const fileName =
        name.trim().replace(/[^\w.-]+/g, "_").replace(/^_+|_+$/g, "") ||
        "query-results";
      const url = URL.createObjectURL(await res.blob());
      const link = document.createElement("a");
      link.href = url;
      link.download = `${fileName}.csv`;
      link.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : "Could not export the results"
      );
    } finally {
      setIsExporting(false);
    }
  };

  // The editor binds its shortcut once, on mount, so it calls through this ref to reach the
  // handler of the latest render rather than the one from the first.
  const executeFromShortcut = useRef(() => {});
  useEffect(() => {
    executeFromShortcut.current = () => {
      if (!isLoading) handleExecute(1);
    };
  });

  const handleShare = () => {
    const base = window.location.origin + window.location.pathname;
    navigator.clipboard.writeText(`${base}?query=${encodeURIComponent(query)}`);
    // Parameter values stay out of the link: they can be personal, and whoever opens it gets
    // the same inputs to fill in.
    toast.success(
      params.length > 0
        ? "Query link copied to clipboard (parameter values are not included)"
        : "Query link copied to clipboard"
    );
  };

  const columns = results.length > 0 ? Object.keys(results[0]) : [];

  return (
    <div className="max-w-6xl mx-auto p-4">
      <div className="flex gap-2 mb-4 overflow-x-auto">
        <div
          className={`flex line-clamp-1 min-w-max max-h-10 px-4 py-2 bg-gray-400 rounded cursor-pointer ${
            currentQueryIndex === -1 ? "opacity-100" : "opacity-50"
          }`}
          onClick={() => loadQuery(-1)}
        >
          Sandbox
        </div>
        <button
          className="px-4 py-2 bg-green-500 text-white rounded cursor-pointer"
          aria-label="New saved query"
          disabled={!available}
          onClick={createQuery}
        >
          <VscAdd />
        </button>
        {savedQueries.map((q, index) => (
          <div
            key={index}
            className={`flex line-clamp-1 min-w-max max-h-10 px-4 py-2 bg-gray-300 rounded cursor-pointer ${
              currentQueryIndex === index ? "opacity-100" : "opacity-50"
            }`}
          >
            {queryNameChangeIndex === index ? (
              <input
                value={q.name}
                autoFocus
                onChange={(e) => renameEditedQuery(e.target.value)}
                onBlur={() => setQueryNameChangeIndex(null)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") setQueryNameChangeIndex(null);
                }}
                className="px-1 border rounded"
              />
            ) : (
              <span className="cursor-pointer" onClick={() => loadQuery(index)}>
                {q.name}
              </span>
            )}
            <button
              className="ml-2 text-sm text-gray-700"
              onClick={() => setQueryNameChangeIndex(index)}
            >
              ✏️
            </button>
            <button
              className="ml-2 text-sm text-red-500"
              onClick={() => removeQuery(index)}
            >
              <VscChromeClose />
            </button>
          </div>
        ))}
      </div>

      {!available && <p className="mb-3 text-sm">Saved queries are unavailable. Check your browser storage or log in again.</p>}
      {importLegacy && (
        <button type="button" onClick={importLegacy} className="mb-3 cursor-pointer text-sm text-blue-700 underline">
          Import older queries from this browser
        </button>
      )}

      {autocompleteEnabled && !Editor ? (
        <p role="status" className="h-[200px] mb-3">Loading SQL editor…</p>
      ) : autocompleteEnabled && Editor ? (
        <div className="border border-gray-300 rounded mb-3 shadow-sm">
          <Editor
            height="200px"
            defaultLanguage="sql"
            value={query}
            onChange={(val) => editQuery(val || "")}
            onMount={(editor, monacoInstance) => {
              const { KeyMod, KeyCode } = monacoInstance;
              // Ctrl+Enter everywhere, and Cmd+Enter as well on macOS.
              [
                KeyMod.CtrlCmd | KeyCode.Enter,
                KeyMod.WinCtrl | KeyCode.Enter,
              ].forEach((keybinding) =>
                editor.addCommand(keybinding, () =>
                  executeFromShortcut.current()
                )
              );
            }}
            options={{ minimap: { enabled: false }, fontSize: 14 }}
          />
        </div>
      ) : (
        <textarea
          className="w-full p-3 border border-gray-300 rounded mb-3 shadow-sm focus:outline-none focus:ring-2 focus:ring-blue-400"
          rows={4}
          value={query}
          onChange={(e) => editQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
              e.preventDefault();
              executeFromShortcut.current();
            }
          }}
          placeholder="Enter query..."
        />
      )}

      <div className="flex items-center mb-3 gap-3">
        <span className="font-medium">Autocomplete</span>
        <button
          type="button"
          role="switch"
          aria-label="Autocomplete"
          aria-checked={autocompleteEnabled}
          onClick={toggleAutocomplete}
          className={`relative inline-flex h-6 w-12 items-center rounded-full transition-colors duration-300 focus:outline-none cursor-pointer ${
            autocompleteEnabled ? "bg-blue-500" : "bg-gray-300"
          }`}
        >
          <span
            className={`inline-block h-5 w-5 transform rounded-full bg-white transition-transform duration-300 ${
              autocompleteEnabled ? "translate-x-6" : "translate-x-1"
            }`}
          />
        </button>
      </div>

      {params.length > 0 && (
        <div className="mb-3 space-y-2">
          {params.map((p) => (
            <div key={p} className="flex items-center gap-2">
              <label className="w-24 font-medium">{p}</label>
              <input
                type="text"
                value={paramValues[p] || ""}
                onChange={(e) =>
                  setParamValues((prev) => ({ ...prev, [p]: e.target.value }))
                }
                className="flex-1 p-2 border rounded"
                placeholder={`Enter value for ${p}`}
              />
            </div>
          ))}
        </div>
      )}

      <ActionButtons
        isLoading={isLoading}
        page={page}
        pageSize={pageSize}
        total={total}
        setQuery={editQuery}
        setResults={setResults}
        setError={setError}
        setPage={setPage}
        setTotal={setTotal}
        setParamValues={setParamValues}
        setExecutedQuery={setExecutedQuery}
        handleExecute={handleExecute}
        handleShare={handleShare}
        canExport={executedQuery !== null}
        isExporting={isExporting}
        handleExport={handleExport}
      />

      {isLoading && (
        <div className="flex justify-center my-4">
          <div className="w-6 h-6 border-4 border-blue-500 border-t-transparent rounded-full animate-spin"></div>
        </div>
      )}
      {error && !isLoading && <p className="text-red-500 mb-3">{error}</p>}
      {!isLoading && results.length > 0 ? (
        <div className="overflow-x-auto border rounded shadow">
          <table className="min-w-full border-collapse">
            <thead className="bg-gray-100">
              <tr>
                {columns.map((col) => (
                  <th key={col} className="border px-3 py-2 text-left">
                    {col}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {results.map((row, idx) => (
                <tr key={idx} className="odd:bg-gray-50">
                  {columns.map((col) => (
                    <td
                      key={col}
                      className="border px-3 py-2 whitespace-pre-wrap"
                    >
                      {row[col] == null ? " " : String(row[col])}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
          <p className="p-2 text-gray-600">
            Page {page} of {Math.ceil(total / pageSize)}, total records: {total}
          </p>
        </div>
      ) : (
        !error &&
        !isLoading && <p className="text-gray-600">No results to display.</p>
      )}
    </div>
  );
};

export default QueryPage;
