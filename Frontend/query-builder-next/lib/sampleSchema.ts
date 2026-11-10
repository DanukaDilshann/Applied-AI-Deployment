import type { SchemaRow } from "./types";

/**
 * Sample MI_ tables matching the DB naming convention. In the original tool this
 * is replaced at runtime by loading the real schema (the FOR JSON output of the
 * SSMS catalog query). Here it is also what the /api/schema route serves so the
 * app runs standalone.
 */
export const SAMPLE_SCHEMA_ROWS: SchemaRow[] = [
  // ADMIN
  { table: "MI_Admin_TemplatePage", column: "TemplatePageId", pk: 1 },
  { table: "MI_Admin_TemplatePage", column: "TemplateId", pk: 0 },
  { table: "MI_Admin_TemplatePage", column: "PageName", pk: 0 },
  { table: "MI_Admin_TemplatePage", column: "SortOrder", pk: 0 },
  { table: "MI_Admin_TemplateQuestion", column: "QuestionId", pk: 1 },
  { table: "MI_Admin_TemplateQuestion", column: "TemplatePageId", pk: 0 },
  { table: "MI_Admin_TemplateQuestion", column: "QuestionText", pk: 0 },
  { table: "MI_Admin_UserRole", column: "UserRoleId", pk: 1 },
  { table: "MI_Admin_UserRole", column: "UserId", pk: 0 },
  { table: "MI_Admin_UserRole", column: "RoleId", pk: 0 },
  { table: "MI_Admin_UserPermission", column: "PermissionId", pk: 1 },
  { table: "MI_Admin_UserPermission", column: "UserRoleId", pk: 0 },
  { table: "MI_Admin_UserPermission", column: "PermissionName", pk: 0 },
  // AI
  { table: "MI_AI_ChatHeader", column: "ChatHeaderId", pk: 1 },
  { table: "MI_AI_ChatHeader", column: "EmployeeId", pk: 0 },
  { table: "MI_AI_ChatHeader", column: "StartedDate", pk: 0 },
  { table: "MI_AI_ChatHistory", column: "ChatHistoryId", pk: 1 },
  { table: "MI_AI_ChatHistory", column: "ChatHeaderId", pk: 0 },
  { table: "MI_AI_ChatHistory", column: "Message", pk: 0 },
  { table: "MI_AI_ChatHistory", column: "CreatedDate", pk: 0 },
  { table: "MI_AI_BulkEmployeeUpload", column: "UploadId", pk: 1 },
  { table: "MI_AI_BulkEmployeeUpload", column: "FileName", pk: 0 },
  { table: "MI_AI_BulkEmployeeUpload", column: "Status", pk: 0 },
  { table: "MI_AI_BulkEmployeeUploadDetail", column: "DetailId", pk: 1 },
  { table: "MI_AI_BulkEmployeeUploadDetail", column: "UploadId", pk: 0 },
  { table: "MI_AI_BulkEmployeeUploadDetail", column: "RowData", pk: 0 },
  // ALY
  { table: "MI_ALY_Absentiesm_Anomaly", column: "AnomalyId", pk: 1 },
  { table: "MI_ALY_Absentiesm_Anomaly", column: "EmployeeId", pk: 0 },
  { table: "MI_ALY_Absentiesm_Anomaly", column: "AnomalyDate", pk: 0 },
  { table: "MI_ALY_Absentiesm_Anomaly", column: "Score", pk: 0 },
  { table: "MI_ALY_Absentiesm_Prediction", column: "PredictionId", pk: 1 },
  { table: "MI_ALY_Absentiesm_Prediction", column: "EmployeeId", pk: 0 },
  { table: "MI_ALY_Absentiesm_Prediction", column: "PredictedRate", pk: 0 },
  { table: "MI_ALY_Absentiesm_Seasonal", column: "SeasonalId", pk: 1 },
  { table: "MI_ALY_Absentiesm_Seasonal", column: "Period", pk: 0 },
  { table: "MI_ALY_Absentiesm_Seasonal", column: "Value", pk: 0 },
];

/** The sample used by the Paste overlay's "load a sample" link. */
export const SAMPLE_SQL = `SELECT MI_AI_ChatHeader.EmployeeId, MI_AI_ChatHistory.Message, MI_AI_ChatHistory.CreatedDate
FROM MI_AI_ChatHeader
INNER JOIN MI_AI_ChatHistory ON MI_AI_ChatHeader.ChatHeaderId = MI_AI_ChatHistory.ChatHeaderId;`;
