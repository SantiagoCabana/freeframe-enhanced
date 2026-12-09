'use strict';

export interface RejectedFile {
  path: string;
  name: string;
  reason: string;
}

export interface FilePreflight {
  accepted: string[];
  rejected: RejectedFile[];
}

export interface PreflightDestination {
  projectId?: string;
  folderId?: string | null;
}

export async function preflightFiles(filePaths: string[], destination: PreflightDestination = {}): Promise<FilePreflight> {
  void destination;
  const response = await window.api.library.preflight(filePaths);
  return response.ok && response.data
    ? response.data
    : { accepted: [], rejected: filePaths.map((path) => ({ path, name: path.split(/[\\/]/).pop() || path, reason: response.error || 'No se pudo verificar el archivo.' })) };
}

export function preflightMessage(result: FilePreflight): string {
  if (!result.rejected.length) return '';
  const names = result.rejected.slice(0, 3).map((item) => `“${item.name}”`).join(', ');
  const remaining = result.rejected.length > 3 ? ` y ${result.rejected.length - 3} más` : '';
  const reason = result.rejected[0]?.reason || 'No se pudo agregar al lote.';
  return `${result.rejected.length} ${result.rejected.length === 1 ? 'video rechazado' : 'videos rechazados'}: ${names}${remaining}. ${reason}`;
}
