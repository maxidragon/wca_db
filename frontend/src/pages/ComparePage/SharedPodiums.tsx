import { formatDate } from "../../utils/results";
import { Card, EmptyMessage, WCA_ORIGIN } from "../PersonPage/components";
import PersonHeadings from "./PersonHeadings";
import type { Comparison } from "./types";

export default function SharedPodiums({ comparison }: { comparison: Comparison }) {
  const { persons, podiums } = comparison;
  return (
    <Card title="Shared podiums">
      {podiums.length === 0 ? (
        <EmptyMessage>No final podiums shared by all selected competitors match these filters.</EmptyMessage>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm tabular-nums">
            <thead className="bg-gray-50 text-left text-xs text-gray-500">
              <tr>
                <th scope="col" className="px-4 py-2">Competition</th>
                <th scope="col" className="px-4 py-2">Event</th>
                <PersonHeadings persons={persons} compact />
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {podiums.map((podium) => (
                <tr key={`${podium.competition_id}-${podium.event_id}`} className="hover:bg-gray-50">
                  <th scope="row" className="px-4 py-2 text-left font-normal">
                    <a
                      href={`${WCA_ORIGIN}/competitions/${podium.competition_id}/results/podiums`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-blue-600 hover:underline"
                    >
                      {podium.competition_name}
                    </a>
                    <span className="block text-xs text-gray-500">{formatDate(podium.start_date)}</span>
                  </th>
                  <td className="px-4 py-2">{podium.event_name}</td>
                  {podium.places.map((place, index) => (
                    <td key={persons[index].wca_id} className="px-2 py-2 text-right sm:px-3">
                      #{place}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}
