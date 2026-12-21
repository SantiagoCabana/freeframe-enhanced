"use client";

import * as React from "react";
import { useTranslations } from 'next-intl';
import useSWR from "swr";
import {
  Check,
  Copy,
  Link2,
  Loader2,
  Share2,
  Plus,
  Search,
} from "lucide-react";
import { cn, copyToClipboard } from "@/lib/utils";
import { withBasePath } from "@/lib/base-path";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { api } from "@/lib/api";
import { embedCode } from "@/lib/embed-code";
import { useShareLinks } from "@/hooks/use-share-links";
import { ShareCreateDialog } from "@/components/projects/share-create-dialog";
import type { ShareLinkListItem, ShareLink, AssetResponse } from "@/types";

// ─── Share Dialog (Dropdown) ─────────────────────────────────────────────────

type AddResult =
  | { token: string; kind: "added" | "already" }
  | { token: string; kind: "error"; message: string };

function shareUrl(token: string) {
  return `${typeof window === 'undefined' ? '' : window.location.origin}${withBasePath(`/share/${token}`)}`;
}

interface ShareDialogProps {
  assetId: string;
  assetName?: string;
  projectId?: string;
  asset?: AssetResponse | null;
  classroomIntegration?: boolean;
  inline?: boolean;
  canEdit?: boolean;
}

export function ShareDialog({
  assetId,
  assetName,
  projectId,
  asset,
  classroomIntegration = false,
  inline = false,
  canEdit = false,
}: ShareDialogProps) {
  const t = useTranslations('sharing');
  const [dropdownOpen, setDropdownOpen] = React.useState(false);
  const [search, setSearch] = React.useState("");
  const [addingToToken, setAddingToToken] = React.useState<string | null>(null);
  const [addResult, setAddResult] = React.useState<AddResult | null>(null);
  const [copied, setCopied] = React.useState<{ token: string; ok: boolean; kind: 'link' | 'integration' } | null>(null);
  const [createDialogOpen, setCreateDialogOpen] = React.useState(false);
  const dropdownRef = React.useRef<HTMLDivElement>(null);
  const sectionId = React.useId();
  // One pending reset per message. A newer result cancels the older timer, so
  // an earlier add or copy can never wipe a later result, or an error that
  // should stay on screen.
  const addResetRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const copyResetRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);

  React.useEffect(
    () => () => {
      if (addResetRef.current) clearTimeout(addResetRef.current);
      if (copyResetRef.current) clearTimeout(copyResetRef.current);
    },
    [],
  );

  const { shareLinks, isLoading, error, mutateShareLinks } = useShareLinks(projectId ?? "", assetId);

  // Stable references for ShareCreateDialog props
  const stableAssets = React.useMemo(
    () => (asset ? [asset as AssetResponse] : []),
    [asset],
  );
  const emptyFolders = React.useMemo(() => [] as never[], []);
  const stablePreselectedItem = React.useMemo(
    () =>
      asset
        ? { type: "asset" as const, id: asset.id, name: asset.name }
        : { type: "asset" as const, id: assetId, name: assetName || "Asset" },
    [asset, assetId, assetName],
  );

  // Close dropdown on outside click
  React.useEffect(() => {
    if (!dropdownOpen) return;
    function handleClick(e: MouseEvent) {
      if (
        dropdownRef.current &&
        !dropdownRef.current.contains(e.target as Node)
      ) {
        setDropdownOpen(false);
      }
    }
    document.addEventListener("mousedown", handleClick);
    return () => document.removeEventListener("mousedown", handleClick);
  }, [dropdownOpen]);

  // Close dropdown on Escape
  React.useEffect(() => {
    if (!dropdownOpen) return;
    function handleKey(e: KeyboardEvent) {
      if (e.key === "Escape") setDropdownOpen(false);
    }
    document.addEventListener("keydown", handleKey);
    return () => document.removeEventListener("keydown", handleKey);
  }, [dropdownOpen]);

  const filteredLinks = React.useMemo(() => {
    if (!search.trim()) return shareLinks;
    const q = search.toLowerCase();
    return shareLinks.filter(
      (l) =>
        l.title.toLowerCase().includes(q) ||
        l.target_name.toLowerCase().includes(q),
    );
  }, [shareLinks, search]);

  // Links that already show this asset, directly or through a folder or the
  // whole project, are for copying: adding to them would change nothing.
  const currentLinks = filteredLinks.filter((l) => l.contains_asset);
  const otherLinks = filteredLinks.filter((l) => !l.contains_asset);
  const inlineLink = shareLinks.find((link) => link.contains_asset === 'direct' && link.share_type === 'asset');
  const multipleDirectLinks = shareLinks.filter((link) => link.contains_asset === 'direct' && link.share_type === 'asset').length > 1;
  const { data: details, error: detailsError, mutate: mutateDetails } = useSWR<ShareLink>(
    inline && inlineLink ? `/share/${inlineLink.token}/details` : null,
    (url: string) => api.get<ShareLink>(url),
  );
  const [updating, setUpdating] = React.useState(false);
  const [updateError, setUpdateError] = React.useState('');
  const [origin, setOrigin] = React.useState('');
  React.useEffect(() => { setOrigin(window.location.origin); }, []);

  function integrationCode(link: ShareLinkListItem) {
    return embedCode(link.token, assetId, new URL(process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8000', origin).href, origin);
  }

  async function updatePermission(updates: { allow_download?: boolean; permission?: 'view' | 'comment' }) {
    if (!inlineLink || updating) return;
    setUpdating(true);
    setUpdateError('');
    try {
      const updated = await api.patch<ShareLink>(`/share/${inlineLink.token}`, updates);
      await mutateDetails(updated, { revalidate: false });
      await mutateShareLinks();
    } catch {
      setUpdateError(t('permissionError'));
    } finally {
      setUpdating(false);
    }
  }

  async function handleCopy(link: ShareLinkListItem, kind: 'link' | 'integration' = 'link') {
    const ok = await copyToClipboard(kind === 'link' ? shareUrl(link.token) : integrationCode(link));
    if (copyResetRef.current) clearTimeout(copyResetRef.current);
    setCopied({ token: link.token, ok, kind });
    copyResetRef.current = setTimeout(() => {
      copyResetRef.current = null;
      setCopied(null);
    }, 2000);
  }

  function clearAddReset() {
    if (addResetRef.current) clearTimeout(addResetRef.current);
    addResetRef.current = null;
  }

  async function handleAddToLink(link: ShareLinkListItem) {
    setAddingToToken(link.token);
    clearAddReset();
    setAddResult(null);
    try {
      const res = await api.post<{ added?: boolean }>(
        `/share/${link.token}/add-asset/${assetId}`,
        {},
      );
      clearAddReset();
      setAddResult({ token: link.token, kind: res.added ? "added" : "already" });
      mutateShareLinks();
      addResetRef.current = setTimeout(() => {
        addResetRef.current = null;
        setAddResult(null);
      }, 2000);
    } catch (err) {
      clearAddReset();
      setAddResult({
        token: link.token,
        kind: "error",
        message: err instanceof Error ? err.message : "Could not add to this link",
      });
    } finally {
      setAddingToToken(null);
    }
  }

  function addStatus(token: string) {
    if (addResult?.token !== token) return null;
    if (addResult.kind === "error") {
      return (
        <p role="alert" className="text-[10px] text-status-error">
          {addResult.message}
        </p>
      );
    }
    return (
      <p className="text-[10px] text-status-success">
        {addResult.kind === "added" ? "Added to this link" : "Already in this link"}
      </p>
    );
  }

  function handleNewShareLink() {
    setDropdownOpen(false);
    setCreateDialogOpen(true);
  }

  return (
    <>
      <div className="relative" ref={dropdownRef}>
        {!inline && <Button
          variant="secondary"
          size="sm"
          onClick={() => setDropdownOpen(!dropdownOpen)}
          className={cn(
            dropdownOpen && "bg-bg-hover",
          )}
        >
          <Share2 className="h-4 w-4" />
          Share
        </Button>}

        {inline ? (
          <div className="space-y-5">
            {isLoading ? <p className="text-xs text-text-secondary">{t('loadLink')}</p> : error ? <p role="alert" className="text-xs text-status-error">{t('loadLinksError')}</p> : inlineLink ? (
              <>
                {multipleDirectLinks && <p role="status" className="text-xs text-text-secondary">{t('olderLinks')}</p>}
                <section aria-labelledby={`${sectionId}-permissions`} className="space-y-3 border-b border-border pb-5">
                  <h4 id={`${sectionId}-permissions`} className="text-sm font-semibold text-text-primary">{t('viewerPermissions')}</h4>
                  {detailsError ? <p role="alert" className="text-xs text-status-error">{t('permissionsError')}</p> : !details ? <p className="text-xs text-text-secondary">{t('loadingPermissions')}</p> : <>
                    <div className="flex items-center justify-between gap-4"><label htmlFor={`${sectionId}-downloads`} className="text-sm text-text-primary">{t('downloads')}</label><Switch id={`${sectionId}-downloads`} checked={details.allow_download} disabled={!canEdit || updating} onCheckedChange={(checked) => void updatePermission({ allow_download: checked })} /></div>
                    <div className="flex items-center justify-between gap-4"><label htmlFor={`${sectionId}-comments`} className="text-sm text-text-primary">{t('comments')}</label><Switch id={`${sectionId}-comments`} checked={details.permission === 'comment' || details.permission === 'approve'} disabled={!canEdit || updating} onCheckedChange={(checked) => void updatePermission({ permission: checked ? 'comment' : 'view' })} /></div>
                  </>}
                  {updateError && <p role="alert" className="text-xs text-status-error">{updateError}</p>}
                </section>
                <section className="space-y-3">
                <label className="block text-sm font-semibold text-text-primary" htmlFor={`${sectionId}-link`}>{t('link')}</label>
                <input id={`${sectionId}-link`} readOnly value={shareUrl(inlineLink.token)} className="w-full rounded-md border border-border bg-bg-primary p-2 text-xs text-text-primary" />
                <button type="button" onClick={() => handleCopy(inlineLink)} className="w-full rounded-md bg-accent px-3 py-2 text-sm font-medium text-white">{copied?.token === inlineLink.token && copied.kind === 'link' ? (copied.ok ? t('copied') : t('copyError')) : t('copyLink')}</button>
                {(!inlineLink.is_enabled || inlineLink.is_expired) && <p className="text-xs text-status-error">{t('inactive')}</p>}
                </section>
                {classroomIntegration && <div className="space-y-2 border-t border-border pt-3">
                  <h4 className="text-sm font-semibold text-text-primary">{t('embed')}</h4>
                  <p className="text-xs text-text-secondary">{t('embedNote')}</p>
                  <div role="textbox" aria-label={t('embedCode')} aria-readonly="true" aria-multiline="true" tabIndex={0} className="max-h-96 min-h-64 overflow-y-auto rounded-md border border-border bg-bg-primary py-2 font-mono text-xs leading-5 text-text-primary focus-visible:outline-2 focus-visible:outline-accent">
                    {(origin ? integrationCode(inlineLink) : '').split('\n').map((line, index) => (
                      <div key={index} className="flex">
                        <span aria-hidden="true" className="w-9 shrink-0 select-none pr-2 text-right text-text-tertiary">{index + 1}</span>
                        <span className="min-w-0 flex-1 whitespace-pre-wrap break-all pr-2">{line || '\u00a0'}</span>
                      </div>
                    ))}
                  </div>
                  <button type="button" disabled={!origin || !inlineLink.is_enabled || inlineLink.is_expired} onClick={() => handleCopy(inlineLink, 'integration')} className="flex w-full items-center justify-center gap-2 rounded-md border border-border bg-bg-secondary px-3 py-2 text-sm font-medium text-text-primary transition-colors hover:bg-bg-hover focus-visible:outline-2 focus-visible:outline-accent disabled:cursor-not-allowed disabled:opacity-50">
                    <Copy aria-hidden="true" className="h-4 w-4" />
                    {copied?.token === inlineLink.token && copied.kind === 'integration' ? (copied.ok ? t('copied') : t('copyError')) : t('copyHtml')}
                  </button>
                </div>}
              </>
            ) : <>
              <p className="text-xs text-text-secondary">{t('noDirectLink')}</p>
              {canEdit && <Button size="sm" onClick={handleNewShareLink}>{t('createLink')}</Button>}
            </>}
          </div>
        ) : dropdownOpen && (
          <div
            className={cn(
              !inline && "absolute right-0 top-full mt-1.5 z-50 max-h-[min(32rem,80dvh)] w-80 max-w-[calc(100vw-2rem)] overflow-y-auto rounded-xl border border-border bg-bg-elevated shadow-xl animate-in fade-in-0 zoom-in-95 duration-150",
            )}
          >
            {/* New Share Link button */}
            <div className="p-2">
              <button
                onClick={handleNewShareLink}
                className="flex w-full items-center justify-center gap-2 rounded-lg bg-accent px-4 py-2.5 text-sm font-medium text-white hover:bg-accent/90 transition-colors"
              >
                <Plus className="h-4 w-4" />
                New Share Link
              </button>
              {classroomIntegration && <p className="px-1 pt-2 text-xs text-text-secondary">Incrustar en clases: copia el atributo y colócalo en el video existente del reproductor de clases. Usa un enlace directo sin contraseña. Quien tenga el código puede acceder al video.</p>}
            </div>

            {/* Divider + existing links */}
            {projectId && (
              <div className="border-t border-border">
                {/* Search (only if more than 3 links) */}
                {shareLinks.length > 3 && (
                  <div className="px-2 pt-2">
                    <div className="relative">
                      <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-text-tertiary" />
                      <input
                        type="text"
                        value={search}
                        onChange={(e) => setSearch(e.target.value)}
                        placeholder={`Search ${shareLinks.length} Share Links`}
                        className="flex h-8 w-full rounded-md border border-border bg-bg-secondary pl-8 pr-3 text-sm text-text-primary placeholder:text-text-tertiary focus:outline-none focus:border-accent"
                        autoFocus
                      />
                    </div>
                  </div>
                )}

                {/* Links list */}
                <div className="max-h-72 overflow-y-auto px-1 pb-1.5">
                  {isLoading ? (
                    <div className="flex items-center justify-center py-6">
                      <Loader2 className="h-4 w-4 animate-spin text-text-tertiary" />
                    </div>
                  ) : filteredLinks.length === 0 ? (
                    <p className="py-4 text-center text-xs text-text-tertiary">
                      {search ? "No matching share links" : "No share links yet"}
                    </p>
                  ) : (
                    <>
                      {currentLinks.length > 0 && (
                        <section aria-labelledby={`${sectionId}-current`}>
                          <p
                            id={`${sectionId}-current`}
                            className="px-2 pt-2.5 pb-1.5 text-xs font-medium text-text-tertiary"
                          >
                            Links to this asset
                          </p>
                          {currentLinks.map((link) => {
                            const copyState = copied?.token === link.token && copied.kind === 'link' ? copied : null;
                            const integrationState = copied?.token === link.token && copied.kind === 'integration' ? copied : null;
                            const name = link.title || link.target_name;
                            return (
                              <div
                                key={link.id}
                                className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2"
                              >
                                <div className="flex h-8 w-8 items-center justify-center rounded-md bg-bg-tertiary shrink-0">
                                  <Link2 className="h-4 w-4 text-text-tertiary" />
                                </div>
                                <div className="min-w-0 flex-1">
                                  <p className="text-sm text-text-primary truncate">
                                    {name}
                                  </p>
                                  {addStatus(link.token) ??
                                    ((!link.is_enabled ||
                                      link.is_expired ||
                                      link.contains_asset === "indirect") && (
                                      <p className="text-[10px] text-text-tertiary truncate">
                                        {!link.is_enabled
                                          ? "Access disabled"
                                          : link.is_expired
                                            ? "Expired"
                                            : "Through a folder or the whole project"}
                                      </p>
                                    ))}
                                </div>
                                <button
                                  type="button"
                                  onClick={() => handleCopy(link)}
                                  aria-label={`Copy link ${name}`}
                                  className={cn(
                                    "flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-xs transition-colors",
                                    copyState?.ok
                                      ? "text-status-success"
                                      : copyState
                                        ? "text-status-error"
                                        : "text-text-secondary hover:bg-bg-hover hover:text-text-primary",
                                  )}
                                >
                                  {copyState?.ok ? (
                                    <Check className="h-3.5 w-3.5" />
                                  ) : (
                                    <Copy className="h-3.5 w-3.5" />
                                  )}
                                  {copyState ? (copyState.ok ? "Copied" : "Copy failed") : "Copy"}
                                </button>
                                {classroomIntegration && link.contains_asset === 'direct' && link.share_type === 'asset' && link.is_enabled && !link.is_expired && (
                                  <button type="button" onClick={() => handleCopy(link, 'integration')}
                                    aria-label={`Copiar código para incrustar ${name}`}
                                    className="shrink-0 rounded-md px-2 py-1 text-xs text-text-secondary hover:bg-bg-hover hover:text-text-primary">
                                    {integrationState ? (integrationState.ok ? 'Copiado' : 'Error al copiar') : 'Incrustar'}
                                  </button>
                                )}
                              </div>
                            );
                          })}
                        </section>
                      )}

                      {otherLinks.length > 0 && (
                        <section aria-labelledby={`${sectionId}-other`}>
                          <p
                            id={`${sectionId}-other`}
                            className="px-2 pt-2.5 pb-1.5 text-xs font-medium text-text-tertiary"
                          >
                            Add to another share link
                          </p>
                          {otherLinks.map((link) => {
                            const isAdding = addingToToken === link.token;
                            return (
                              <button
                                key={link.id}
                                onClick={() => handleAddToLink(link)}
                                disabled={isAdding}
                                className={cn(
                                  "flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors",
                                  "hover:bg-bg-hover disabled:opacity-70",
                                )}
                              >
                                <div className="flex h-8 w-8 items-center justify-center rounded-md bg-bg-tertiary shrink-0">
                                  {isAdding ? (
                                    <Loader2 className="h-4 w-4 animate-spin text-text-tertiary" />
                                  ) : (
                                    <Plus className="h-4 w-4 text-text-tertiary" />
                                  )}
                                </div>
                                <div className="min-w-0 flex-1">
                                  <p className="text-sm text-text-primary truncate">
                                    {link.title || link.target_name}
                                  </p>
                                  {addStatus(link.token)}
                                </div>
                              </button>
                            );
                          })}
                        </section>
                      )}
                    </>
                  )}
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* ShareCreateDialog for new link */}
      {projectId && (
        <ShareCreateDialog
          open={createDialogOpen}
          onOpenChange={setCreateDialogOpen}
          projectId={projectId}
          currentFolderId={asset?.folder_id ?? null}
          assets={stableAssets}
          folders={emptyFolders}
          preselectedItem={stablePreselectedItem}
          currentViewAvailable={false}
          onShareCreated={() => {
            mutateShareLinks();
          }}
        />
      )}
    </>
  );
}
