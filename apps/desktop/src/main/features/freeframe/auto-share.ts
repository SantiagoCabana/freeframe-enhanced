import type { ShareSummary } from '../../../shared/contracts/index.js';

interface ShareClient {
  listAssetShares(assetId: string): Promise<unknown>;
  createShare(targetType: 'asset', targetId: string, options: unknown): Promise<unknown>;
  updateShare(token: string, changes: unknown): Promise<unknown>;
  deleteShare(token: string): Promise<unknown>;
}

const pending = new Map<string, Promise<ShareSummary | null>>();

const AUTOMATIC_OPTIONS = {
  visibility: 'public',
  permission: 'view',
  allow_download: false,
  show_versions: false,
  show_watermark: false,
  password: null,
  expires_at: null
} as const;

function isActiveShare(value: unknown): value is ShareSummary {
  if (!value || typeof value !== 'object' || !('token' in value)) return false;
  const share = value as ShareSummary;
  return typeof share.token === 'string' && share.token.length > 0
    && share.is_active !== false && share.is_enabled !== false;
}

function isAutomaticShare(share: ShareSummary): boolean {
  return share.visibility === AUTOMATIC_OPTIONS.visibility
    && share.permission === AUTOMATIC_OPTIONS.permission
    && share.allow_download === AUTOMATIC_OPTIONS.allow_download
    && share.show_versions === AUTOMATIC_OPTIONS.show_versions
    && share.show_watermark === AUTOMATIC_OPTIONS.show_watermark
    && !share.has_password && !share.password && !share.expires_at;
}

async function ensureOne(
  client: ShareClient,
  assetId: string,
  title: string,
  create: boolean
): Promise<ShareSummary | null> {
  const existing = await client.listAssetShares(assetId);
  if (Array.isArray(existing)) {
    const activeShares = existing.filter(isActiveShare)
      .sort((a, b) => Number(isAutomaticShare(b)) - Number(isAutomaticShare(a))
        || Number(b.visibility === 'public') - Number(a.visibility === 'public')
        || String(a.created_at || '').localeCompare(String(b.created_at || ''))
        || a.token.localeCompare(b.token));
    // Los enlaces existentes son del usuario: se reutiliza uno y ninguno se
    // borra, regenera ni modifica, aunque haya varios.
    const active = activeShares[0];
    if (active) return active;
  }
  // Una versión nueva de un video existente nunca recrea un enlace que el
  // usuario eliminó o desactivó: solo el primer envío de un video crea uno.
  if (!create) return null;

  const created = await client.createShare('asset', assetId, {
    title,
    ...AUTOMATIC_OPTIONS
  });
  if (!isActiveShare(created) || !isAutomaticShare(created)) {
    throw new Error('FreeFrame devolvió un enlace público incompleto.');
  }
  return created;
}

export function ensurePublicAssetShare(
  client: ShareClient,
  assetId: string,
  title: string,
  { create = true }: { create?: boolean } = {}
): Promise<ShareSummary | null> {
  const current = pending.get(assetId);
  if (current) return current;
  const operation = ensureOne(client, assetId, title, create).finally(() => {
    if (pending.get(assetId) === operation) pending.delete(assetId);
  });
  pending.set(assetId, operation);
  return operation;
}
