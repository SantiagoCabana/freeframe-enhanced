/**
 * Borrado definitivo y limpieza de huerfanos en R2.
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
  prefixes: string[];
}

export interface ProjectPurgeResult {
  projectId: string;
  deletedObjects: number;
  prefixes: string[];
}

export interface FolderPurgeResult {
  folderId: string;
  projectId: string;
  deletedAssets: number;
  deletedObjects: number;
  prefixes: string[];
}

/**
 * Inventario de archivos que quedaron en el bucket sin ningun video que los
 * reclame. `keys` es la lista exacta que se puede borrar despues.
 */
export interface OrphanScanResult {
  projectId: string;
  objects: number;
  sizeBytes: number;
  keys: string[];
  unrecognisedKeys: number;
  recentSkipped: number;
  protectedSkipped: number;
  neverRegisteredObjects: number;
  abortedObjects: number;
  staleUploadObjects: number;
  minAgeHours: number;
  staleUploadHours: number;
  truncated: boolean;
}

export interface OrphanPurgeResult {
  projectId: string;
  deletedObjects: number;
  sizeBytes: number;
  skippedObjects: number;
}
