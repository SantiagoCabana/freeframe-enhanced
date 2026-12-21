/**
 * Identificadores y envoltorio de respuesta que usan todos los dominios.
 */

export type VideoId = number;
export type ProjectId = string;
export type FolderId = string;
export type AssetId = string;
export type VersionId = string;
export type UnknownRecord = Record<string, unknown>;

export interface IpcResult<T = unknown> {
  ok: boolean;
  data?: T;
  error?: string;
}
