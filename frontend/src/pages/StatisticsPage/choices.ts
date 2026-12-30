const topics: { title: string; entries: Record<string, string> }[] = [
  {
    title: "Attendance",
    entries: {
      "most-competitions": "Who competed most often?",
      "most-competitions-together": "Which pair competed together most often?",
      "most-persons": "Which competitions had the most competitors?",
    },
  },
  {
    title: "Rankings",
    entries: {
      "sum-of-ranks": "Who ranks best across events?",
      "sum-of-country-ranks": "Which countries lead across events?",
      "top-100": "What are the fastest 100 results?",
      "top-100-appearances": "Who appears in the top 100 most often?",
    },
  },
  {
    title: "Records",
    entries: {
      "records-person": "Who scores highest for records set?",
      "records-competition": "Which competitions score highest for records?",
      "oldest-standing-records": "Which records have lasted the longest?",
      "record-missers": "Who is fastest without a record?",
    },
  },
  {
    title: "Podiums & places",
    entries: {
      "medal-collection": "Who has the most gold, silver and bronze medals?",
      "best-podiums": "Which finals had the strongest top three?",
      "most-pos": "Who finished second or fourth most often?",
    },
  },
  {
    title: "Solves",
    entries: {
      "most-solves": "Who completed the most solves?",
      "most-solves-person-competition":
        "Who solved the most at a single competition?",
      "average-solves-per-competition":
        "Who averages the most solves per competition?",
      "most-solves-competition": "Which competition had the most solves?",
    },
  },
  {
    title: "Milestones",
    entries: {
      "all-events-achiever": "Who needed the fewest days to finish all events?",
      "uncrowned-kings": "Who is fastest without a win?",
      "podium-missers": "Who is fastest without a podium?",
    },
  },
];

export interface Choice {
  id: string;
  name: string;
}

export function statisticGroups(statistics: Choice[], query: string) {
  const words = query.toLowerCase().trim().split(/\s+/);
  const groups = new Map<string, (Choice & { question?: string })[]>();
  // The API owns the list. Keep new statistics selectable during rolling updates.
  for (const { id, name } of statistics) {
    const topic = topics.find(({ entries }) => Object.hasOwn(entries, id));
    const title = topic?.title ?? "Other";
    const question = topic?.entries[id];
    const terms = [title, name, question].join(" ").toLowerCase();
    if (!words.every((word) => terms.includes(word))) continue;
    const items = groups.get(title) ?? [];
    items.push({ id, name, question });
    groups.set(title, items);
  }
  return Array.from(groups, ([title, items]) => ({
    title,
    items: items.sort((a, b) => a.name.localeCompare(b.name, "en")),
  })).sort((a, b) => a.title.localeCompare(b.title, "en"));
}

const normalize = (text: string) =>
  text.toLowerCase().replaceAll("×", "x").replace(/\s+/g, "");

export function matchingEvents(events: Choice[], query: string) {
  const term = normalize(query);
  return events.filter(
    ({ id, name }) =>
      normalize(id).includes(term) || normalize(name).includes(term),
  );
}

export function eventSummary(events: Choice[], selected: string[]) {
  if (!selected.length) return "All events";
  const names = selected.map(
    (id) => events.find((event) => event.id === id)?.name ?? id,
  );
  if (names.length === 1) return names[0];
  const short = names.map((name) => name.replace(/×\d Cube$/, "")).join(", ");
  return short.length <= 24 ? short : names.length + " events selected";
}
