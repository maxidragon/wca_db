import { useState } from "react";
import toast from "react-hot-toast";
import { getToken, getUserInfo } from "./wcaAuth";
import { readSavedList, writeSavedList } from "./savedList";

function currentAccount() {
  return getToken() ? getUserInfo()?.wcaUserId : null;
}

export function useSavedList<F extends "query" | "params">(field: F) {
  const [list, setList] = useState(() => readSavedList(localStorage, field, currentAccount()));
  const items = list?.items ?? [];

  function save(change: typeof items | "import") {
    if (!list) return false;
    try {
      setList(writeSavedList(localStorage, list, currentAccount(), change));
      return true;
    } catch {
      toast.error("Could not save changes. Check browser storage and reload if another tab made changes.", {
        id: "saved-list-error",
      });
      return false;
    }
  }

  function importLegacy() {
    const label = field === "query" ? "queries" : "views";
    if (window.confirm(
      `Move all older ${label} saved in this browser to your WCA account on this device? Only continue if they are yours.`,
    )) save("import");
  }

  return { items, save, available: !!list, importLegacy: list?.hasLegacy ? importLegacy : null };
}
