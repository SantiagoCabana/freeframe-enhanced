/**
 * Borrado definitivo en R2.
 *
 * Cada resultado dice cuantos objetos salieron del bucket y bajo que
 * prefijos, para poder auditar que solo se toco lo que se pidio.
 */

/**
 * Resultado del borrado definitivo: cuantos objetos salieron del bucket y bajo
 * que prefijos, para poder auditar que solo se toco el video pedido.
 */
export interface AssetPurgeResult {
  assetId: string;
  deletedObjects: number;
  /** Archivos que el servidor no pudo borrar; quedan para revisarlos. */
  failedObjects: number;
  prefixes: string[];
}

export interface ProjectPurgeResult {
  projectId: string;
  deletedObjects: number;
  /** Archivos que el servidor no pudo borrar; quedan para revisarlos. */
  failedObjects: number;
  prefixes: string[];
}

export interface FolderPurgeResult {
  folderId: string;
  projectId: string;
  deletedAssets: number;
  deletedObjects: number;
  /** Archivos que el servidor no pudo borrar; quedan para revisarlos. */
  failedObjects: number;
  prefixes: string[];
}
