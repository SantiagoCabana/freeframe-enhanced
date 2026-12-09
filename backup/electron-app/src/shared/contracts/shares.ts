/**
 * Enlaces para compartir: a quien apuntan y con que permisos.
 */

export type ShareTargetType = 'asset' | 'folder' | 'project';
export type ShareVisibility = 'public' | 'secure';
export type SharePermission = 'view' | 'comment' | 'approve';

export interface ShareOptions {
  title?: string;
  description?: string | null;
  visibility?: ShareVisibility;
  permission?: SharePermission;
  password?: string | null;
  allow_download?: boolean;
  show_versions?: boolean;
  show_watermark?: boolean;
  expires_at?: string | null;
}

export interface ShareSummary extends ShareOptions {
  token: string;
  target_type?: ShareTargetType;
  target_id?: string;
  is_active?: boolean;
  is_enabled?: boolean;
  has_password?: boolean;
  created_at?: string;
}
