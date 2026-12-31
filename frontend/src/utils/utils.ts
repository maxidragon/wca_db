import { backendRequest } from "./request";

export interface SchemaColumn {
  name: string;
  type: string;
}

export type DatabaseSchema = Record<
  string,
  {
    columns: SchemaColumn[];
    /** The rows of a small lookup table such as `events`. */
    values?: { id: string; name: string }[];
  }
>;

export const getMetadata = async () => {
  try {
    const res = await backendRequest("api/metadata", "GET", false);
    if (res.ok) {
      return await res.json();
    }
  } catch (err) {
    console.error("Failed to fetch metadata", err);
  }
  return null;
};

export const getSchema = async (): Promise<{
  status: number;
  data: DatabaseSchema | null;
}> => {
  const response = await backendRequest("api/schema", "GET", true);
  return {
    status: response.status,
    data: response.status === 200 ? await response.json() : null,
  };
};
