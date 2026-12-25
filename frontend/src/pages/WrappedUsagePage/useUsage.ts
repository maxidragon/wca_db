import { useEffect, useState } from "react";
import { backendRequest } from "../../utils/request";
import type { Usage } from "./types";

const REFRESH_MS = 15_000;

interface State {
  usage: Usage | null;
  updatedAt: Date | null;
  error: string | null;
}

/** The counts, read again every fifteen seconds for as long as somebody can see the page. */
export function useUsage(): State {
  const [state, setState] = useState<State>({ usage: null, updatedAt: null, error: null });

  useEffect(() => {
    let timer: number | undefined;
    let request: AbortController | null = null;
    let refused = false;

    const load = async () => {
      window.clearTimeout(timer);
      request?.abort();
      const current = new AbortController();
      request = current;
      try {
        const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
        const response = await backendRequest(
          `api/wrapped-usage?time_zone=${encodeURIComponent(timeZone)}`,
          "GET",
          true,
          undefined,
          current.signal,
        );
        // Asking again would not change the answer.
        refused = response.status === 401 || response.status === 403;
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "Unknown error");
        setState({ usage: data, updatedAt: new Date(), error: null });
      } catch (error) {
        if (current.signal.aborted) return;
        // What was read before stays on the page.
        setState((previous) => ({
          ...previous,
          error: error instanceof Error ? error.message : "Could not load the counts",
        }));
      }
      if (!refused && !current.signal.aborted && !document.hidden) {
        timer = window.setTimeout(load, REFRESH_MS);
      }
    };

    const onVisibilityChange = () => {
      if (document.hidden) window.clearTimeout(timer);
      else if (!refused) load();
    };

    load();
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.clearTimeout(timer);
      request?.abort();
    };
  }, []);

  return state;
}
