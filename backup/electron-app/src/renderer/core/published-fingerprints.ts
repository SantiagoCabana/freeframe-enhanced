'use strict';

const KEY = 'library.publishedFingerprints';

interface PublishedFile {
  assetId: string | null;
  projectId: string | null;
  name: string;
  publishedAt: string;
}

type PublishedRegistry = Record<string, PublishedFile>;

interface PublishedAsset {
  assetId?: string | null;
  projectId?: string | null;
  name?: string | null;
}

async function readRegistry(): Promise<PublishedRegistry> {
  try {
    const response = await window.api.preferences.get<PublishedRegistry>(KEY, {});
    return response && response.ok && response.data && typeof response.data === 'object'
      ? response.data
      : {};
  } catch {
    return {};
  }
}

export async function fingerprintFile(filePath: string): Promise<string | null> {
  try {
    const hash = await window.api.files.fingerprint(filePath);
    return typeof hash === 'string' && hash.length === 64 ? hash : null;
  } catch {
    return null;
  }
}

export async function findPublishedFile(hash: string | null | undefined): Promise<PublishedFile | null> {
  if (!hash) return null;
  const registry = await readRegistry();
  return registry[hash] || null;
}

export async function rememberPublishedFile(
  hash: string | null | undefined,
  asset: PublishedAsset
): Promise<void> {
  if (!hash) return;
  try {
    const registry = await readRegistry();
    registry[hash] = {
      assetId: asset.assetId || null,
      projectId: asset.projectId || null,
      name: asset.name || 'Video sin título',
      publishedAt: new Date().toISOString()
    };
    await window.api.preferences.set(KEY, registry);
  } catch {
    // La huella solo habilita una advertencia; nunca debe bloquear una subida.
  }
}
