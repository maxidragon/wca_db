import { Link } from "react-router-dom";
import type { ComparedPerson } from "./types";

export default function PersonHeadings({
  persons,
  compact = false,
}: {
  persons: ComparedPerson[];
  compact?: boolean;
}) {
  return persons.map((person) => (
    <th key={person.wca_id} scope="col" className={`py-2 text-right normal-case ${compact ? "px-2 sm:px-3" : "px-3"}`}>
      <Link
        to={`/person?wca_id=${person.wca_id}`}
        className="text-sm font-semibold text-blue-600 hover:underline"
      >
        {person.name}
      </Link>
      <span className="block font-normal whitespace-nowrap">
        {person.wca_id}
        <span className={compact ? "hidden sm:inline" : ""}> · {person.country_name}</span>
      </span>
    </th>
  ));
}
