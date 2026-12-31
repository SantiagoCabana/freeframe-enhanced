/**
 * FreeFrame remoto: sesion, proyectos, carpetas, videos y miniaturas.
 */

export interface ProjectSummary {
  id: string;
  name: string;
  role?: string | null;
  assetCount?: number;
  storageBytes?: number;
  deleted_at?: string | null;
}

/** Espacio usado por toda la instancia. `limitBytes` 0 = sin limite. */
export interface StorageUsage {
  usedBytes: number;
  limitBytes: number;
}

/** Datos que muestra «Configuración del proyecto». */
export interface ProjectDetails {
  id: string;
  name: string;
  description: string | null;
  isPublic: boolean;
  posterUrl: string | null;
  role: string | null;
  assetCount: number;
  storageBytes: number;
  memberCount: number;
}

export interface ProjectChanges {
  name?: string;
  description?: string | null;
  isPublic?: boolean;
}

export interface FolderSummary {
  id: string;
  name: string;
  item_count?: number;
  parent_id?: string | null;
  project_id?: string;
  deleted_at?: string | null;
  children?: FolderSummary[];
}

export interface MediaFileSummary {
  id?: string;
  mime_type?: string | null;
  file_size_bytes?: number | null;
  width?: number | null;
  height?: number | null;
  duration_seconds?: number | null;
  fps?: number | null;
  original_filename?: string | null;
}

export interface AssetVersionSummary {
  id?: string;
  version_number?: number;
  processing_status?: string;
  created_at?: string;
  ready_at?: string | null;
  /** Lista pero sin publicar: los enlaces compartidos no la muestran. */
  is_private?: boolean;
  /** La versión que reproducen los enlaces compartidos del video. */
  is_published?: boolean;
  files?: MediaFileSummary[];
}

export interface AssetSummary {
  id: string;
  name: string;
  asset_type?: string;
  project_id?: string;
  projectId?: string;
  folder_id?: string | null;
  thumbnail_url?: string | null;
  description?: string | null;
  status?: string;
  created_at?: string;
  updated_at?: string;
  deleted_at?: string | null;
  latest_version?: AssetVersionSummary | null;
  original_filename?: string | null;
}

/** Video de «Recientes»: el orden lo marca su última versión lista. */
export interface RecentVideoSummary extends AssetSummary {
  project_name: string;
  activity_at: string;
}

export interface AssetSearchResult {
  kind: 'video' | 'folder' | 'project';
  id: string;
  name: string;
  status?: string;
  project_id: string;
  project_name: string;
  folder_id?: string | null;
  folder_name?: string | null;
  folder_path?: Array<{ id: string; name: string }>;
  updated_at?: string;
}

export interface FreeFrameSession {
  email: string;
  userName: string | null;
  projectId: string | null;
  projectName: string | null;
  persisted: boolean;
}

/** Servidor de FreeFrame configurado en este equipo. */
export interface FreeFrameServer {
  apiUrl: string;
  webUrl: string | null;
}

export interface ServerConfigResult {
  server: FreeFrameServer;
  /** True si el cambio de servidor cerró la sesión anterior. */
  signedOut: boolean;
}

export interface FreeFrameStatus {
  loggedIn: boolean;
  canPersist: boolean;
  offline?: boolean;
  expired?: boolean;
  session?: FreeFrameSession | null;
  error?: string;
  /** null mientras no se haya configurado ningún servidor. */
  server?: FreeFrameServer | null;
}

export interface LoginCredentials {
  email: string;
  password: string;
}

export interface LoginResult {
  session: FreeFrameSession | null;
  ingestAvailable: boolean;
  ingestReason: string | null;
}

export interface AssetStreamResult {
  url: string;
}

export interface GlobalTrashState {
  projects: ProjectSummary[];
  purgedAssetIds: string[];
  purgedFolderIds: string[];
  retentionDays: number;
}

export interface ThumbnailUploadTarget {
  assetId: string;
  versionId: string;
  thumbnailId: string;
  url: string;
  contentType: 'image/jpeg';
  cacheControl: string;
  maxBytes: number;
}

export interface ThumbnailUploadResult {
  assetId: string;
  versionId: string;
  thumbnailId: string;
  thumbnailKey: string;
  sizeBytes: number;
}

export interface ThumbnailHistoryItem {
  id: string;
  versionId: string;
  url: string;
  sizeBytes: number;
  source: 'generated' | 'frame' | 'upload';
  isActive: boolean;
  createdAt: string;
}
