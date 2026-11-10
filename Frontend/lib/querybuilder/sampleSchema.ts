import type { SchemaRow } from "./types";

/**
 * No built-in example tables. The schema is loaded live from the database via
 * /api/schema, so the sidebar shows only real tables/categories.
 */
export const SAMPLE_SCHEMA_ROWS: SchemaRow[] = [];

/** Sample query for the Paste overlay's "load a sample" link (optional helper). */
export const SAMPLE_SQL = `SELECT MI_AI_ChatHeader.EmployeeId, MI_AI_ChatHistory.Message, MI_AI_ChatHistory.CreatedDate
FROM MI_AI_ChatHeader
INNER JOIN MI_AI_ChatHistory ON MI_AI_ChatHeader.ChatHeaderId = MI_AI_ChatHistory.ChatHeaderId;`;
