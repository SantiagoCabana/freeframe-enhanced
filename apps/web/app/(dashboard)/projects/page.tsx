"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import useSWR from "swr";
import * as Dialog from "@radix-ui/react-dialog";
import {
  Plus,
  AlertCircle,
  FolderOpen,
  X,
  Users,
  Share2,
  Globe,
  ChevronLeft,
  ChevronRight,
} from "lucide-react";
import { cn, formatBytes } from "@/lib/utils";
import { api } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ProjectCard } from "@/components/projects/project-card";
import { useProjectMenu } from "@/components/projects/menus/project-menu";
import { ContextMenuArea } from "@/components/shared/item-menu";
import { AssetCard } from "@/components/projects/asset-card";
import { downloadAsset, fetchAssetDownloadOptions } from "@/lib/asset-download";
import { ProjectPoster } from "@/components/projects/project-poster";
import { ProjectsAppearancePopover } from "@/components/projects/projects-appearance-popover";
import { ProjectsSortPopover } from "@/components/projects/projects-sort-popover";
import { EmptyState } from "@/components/shared/empty-state";
import { useAuthStore } from "@/stores/auth-store";
import { useProjectsViewStore } from "@/stores/projects-view-store";
import type { ViewLayout, CardSize } from "@/stores/view-store";
import { sortProjects } from "@/lib/project-sort";
import { usePageTitle } from "@/hooks/use-page-title";
import { useProjectsViewReady } from "@/hooks/use-projects-view-ready";
import { useLocale, useTranslations } from "next-intl";
import type { AssetResponse, Project, ProjectType, User } from "@/types";

const projectGridColsMap: Record<CardSize, string> = {
  S: "grid-cols-3 sm:grid-cols-4 lg:grid-cols-6 xl:grid-cols-8",
  M: "grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5",
  L: "grid-cols-1 sm:grid-cols-2 lg:grid-cols-3",
};

interface CreateProjectForm {
  name: string;
  description: string;
  project_type: ProjectType;
}

function ProjectListRow({
  project,
  showRole,
  isOwner,
}: {
  project: Project;
  showRole?: boolean;
  isOwner?: boolean;
}) {
  // The card's menu, on right-click: a list row has no ⋯ button.
  const { items: menuItems } = useProjectMenu(project, { isOwner });
  const roleName =
    project.role === "owner"
      ? "Owner"
      : project.role === "editor"
        ? "Editor"
        : project.role === "reviewer"
          ? "Reviewer"
          : project.role === "viewer"
            ? "Viewer"
            : "Member";

  return (
    <>
    <ContextMenuArea items={menuItems}>
    <Link
      href={`/projects/${project.id}`}
      className="flex items-center gap-4 px-4 py-3 hover:bg-bg-hover transition-colors border-b border-border last:border-b-0"
    >
      {/* The card's picture, so a project looks the same in both views. */}
      <div className="relative h-9 w-9 shrink-0 overflow-hidden rounded-lg">
        <ProjectPoster project={project} />
      </div>
      <div className="flex-1 min-w-0">
        <span className="text-sm font-medium text-text-primary truncate block">
          {project.name}
        </span>
        <span className="text-2xs text-text-tertiary">
          {(project.asset_count ?? 0) > 0
            ? `${project.asset_count} item${(project.asset_count ?? 0) !== 1 ? "s" : ""} · ${formatBytes(project.storage_bytes ?? 0)}`
            : "No assets yet"}
        </span>
      </div>
      <div className="hidden sm:flex items-center gap-1.5 text-xs text-text-tertiary">
        <Users className="h-3 w-3" />
        {project.member_count ?? 1}
      </div>
      <span className="hidden md:block text-xs text-text-tertiary w-28">
        {new Date(project.created_at).toLocaleDateString("en-US", {
          month: "short",
          day: "numeric",
          year: "numeric",
        })}
      </span>
      {showRole && (
        <span
          className={cn(
            "hidden sm:inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-medium w-fit",
            project.role === "owner"
              ? "bg-accent/10 text-accent"
              : project.role === "editor"
                ? "bg-blue-500/10 text-blue-400"
                : project.role === "reviewer"
                  ? "bg-amber-500/10 text-amber-400"
                  : "bg-bg-tertiary text-text-tertiary",
          )}
        >
          {roleName}
        </span>
      )}
    </Link>
    </ContextMenuArea>
    </>
  );
}

function ProjectSection({
  title,
  icon,
  projects,
  viewMode,
  cardSize,
  showCardInfo,
  emptyMessage,
  onNewProject,
  showNewButton,
  showRole,
  userId,
}: {
  title: string;
  icon?: React.ReactNode;
  projects: Project[];
  viewMode: ViewLayout;
  cardSize: CardSize;
  showCardInfo: boolean;
  emptyMessage: string;
  onNewProject?: () => void;
  showNewButton?: boolean;
  showRole?: boolean;
  userId?: string;
}) {
  const t = useTranslations('home');
  if (projects.length === 0 && !showNewButton) {
    return null;
  }

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2">
        {icon}
        <h2 className="text-base font-semibold text-text-primary">{title}</h2>
        <span className="flex h-5 min-w-5 items-center justify-center rounded-full bg-bg-tertiary px-1.5 text-[10px] font-medium text-text-tertiary">
          {projects.length}
        </span>
      </div>

      {projects.length === 0 && showNewButton ? (
        <button
          onClick={onNewProject}
          className="group flex w-full items-center gap-4 rounded-xl border-2 border-dashed border-border bg-bg-secondary/30 px-5 py-8 hover:border-accent/40 hover:bg-bg-secondary/60 transition-all duration-200"
        >
          <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-bg-tertiary text-text-tertiary group-hover:bg-accent group-hover:text-white transition-colors">
            <Plus className="h-5 w-5" />
          </div>
          <div className="text-left">
            <p className="text-sm font-medium text-text-primary">
              {t('createFirst')}
            </p>
            <p className="text-xs text-text-tertiary mt-0.5">
              {t('organize')}
            </p>
          </div>
        </button>
      ) : viewMode === "grid" ? (
        <div className={cn("grid gap-4", projectGridColsMap[cardSize])}>
          {projects.map((project) => (
            <ProjectCard
              key={project.id}
              project={project}
              showRole={showRole}
              isOwner={!!userId && project.created_by === userId}
              showInfo={showCardInfo}
            />
          ))}
          {showNewButton && onNewProject && (
            <button
              onClick={onNewProject}
              className="group flex h-full min-h-full flex-col items-center justify-center gap-2.5 rounded-xl border-2 border-dashed border-border bg-bg-secondary/30 hover:border-accent/40 hover:bg-bg-secondary/60 transition-all duration-200"
            >
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-bg-tertiary text-text-tertiary group-hover:bg-accent group-hover:text-white transition-colors">
                <Plus className="h-5 w-5" />
              </div>
              <span className="text-sm text-text-secondary group-hover:text-text-primary transition-colors">
                {t('newProject')}
              </span>
            </button>
          )}
        </div>
      ) : (
        <div className="rounded-xl border border-border overflow-hidden bg-bg-secondary">
          {projects.map((project) => (
            <ProjectListRow
              key={project.id}
              project={project}
              showRole={showRole}
              isOwner={!!userId && project.created_by === userId}
            />
          ))}
          {showNewButton && onNewProject && (
            <button
              onClick={onNewProject}
              className="flex items-center gap-3 px-4 py-3 w-full hover:bg-bg-hover transition-colors text-left border-t border-border"
            >
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border-2 border-dashed border-border text-text-tertiary">
                <Plus className="h-3.5 w-3.5" />
              </div>
              <span className="text-sm text-text-secondary">{t('newProject')}</span>
            </button>
          )}
        </div>
      )}
    </div>
  );
}

export default function ProjectsPage() {
  const t = useTranslations('home');
  const locale = useLocale();
  usePageTitle("Projects");
  const router = useRouter();
  const { user } = useAuthStore();
  const {
    layout: viewMode,
    cardSize,
    showCardInfo,
    sortKey,
    sortDirection,
  } = useProjectsViewStore();
  // Until the user's appearance is known, draw no projects: anything drawn
  // at the defaults would jump to their settings a moment later.
  const viewReady = useProjectsViewReady();
  const [dialogOpen, setDialogOpen] = React.useState(false);
  const recentStrip = React.useRef<HTMLDivElement>(null);
  const [atStart, setAtStart] = React.useState(true);
  const [atEnd, setAtEnd] = React.useState(false);
  const [isCreating, setIsCreating] = React.useState(false);
  const [formError, setFormError] = React.useState("");

  const [form, setForm] = React.useState<CreateProjectForm>({
    name: "",
    description: "",
    project_type: "personal",
  });

  const {
    data: projects,
    error: projectsError,
    isLoading,
    mutate,
  } = useSWR<Project[]>("/projects", () => api.get<Project[]>("/projects"));

  const { data: recentVideos, error: recentError, isLoading: recentLoading } = useSWR<AssetResponse[]>(
    "/me/assets?asset_type=video&limit=12",
    (key: string) => api.get<AssetResponse[]>(key),
  );
  const updateRecentPosition = () => {
    const strip = recentStrip.current;
    if (!strip) return;
    setAtStart(strip.scrollLeft <= 1);
    setAtEnd(strip.scrollLeft + strip.clientWidth >= strip.scrollWidth - 1);
  };
  React.useEffect(() => {
    updateRecentPosition();
    window.addEventListener('resize', updateRecentPosition);
    return () => window.removeEventListener('resize', updateRecentPosition);
  }, [recentVideos]);
  const moveRecent = (direction: -1 | 1) => {
    const strip = recentStrip.current;
    if (!strip) return;
    strip.scrollBy({ left: direction * strip.clientWidth, behavior: 'smooth' });
  };
  const recentAuthorIds = React.useMemo(() => Array.from(new Set((recentVideos ?? []).map((video) => video.created_by))).sort(), [recentVideos]);
  const authorsKey = recentAuthorIds.length ? `/users?ids=${recentAuthorIds.join(',')}` : null;
  const { data: recentAuthors } = useSWR<User[]>(authorsKey, (key: string) => api.get<User[]>(key));

  const sortedProjects = React.useMemo(
    () => sortProjects(projects ?? [], sortKey, sortDirection),
    [projects, sortKey, sortDirection],
  );

  const myProjects = React.useMemo(
    () => sortedProjects.filter((p) => p.created_by === user?.id),
    [sortedProjects, user?.id],
  );

  const sharedProjects = React.useMemo(
    () => sortedProjects.filter((p) => p.created_by !== user?.id && p.role),
    [sortedProjects, user?.id],
  );

  const publicProjects = React.useMemo(
    () =>
      sortedProjects.filter(
        (p) => p.is_public && p.created_by !== user?.id && !p.role,
      ),
    [sortedProjects, user?.id],
  );

  const resetForm = () => {
    setForm({ name: "", description: "", project_type: "personal" });
    setFormError("");
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.name.trim()) {
      setFormError(t('nameRequired'));
      return;
    }
    setIsCreating(true);
    setFormError("");
    try {
      const created = await api.post<Project>("/projects", {
        name: form.name.trim(),
        description: form.description.trim() || null,
        project_type: form.project_type,
      });
      await mutate();
      setDialogOpen(false);
      resetForm();
      router.push(`/projects/${created.id}`);
    } catch (err) {
      const message =
        err instanceof Error ? err.message : t('createFailed');
      setFormError(message);
    } finally {
      setIsCreating(false);
    }
  };

  return (
    <div className="space-y-6 px-4 py-5 sm:px-7 sm:py-6">
      {/* Header */}
      {/* Title, view controls, New Project on one line; on a phone the
          view controls drop to their own line under the title. The title
          sits in an h-8 row so it centers with the h-8 buttons. */}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <div>
          <h1 className="flex min-h-9 items-center text-2xl font-bold tracking-tight text-text-primary">
            {t('library')}
          </h1>
        </div>

        <div
          className={cn(
            "order-last flex w-full items-center gap-1 sm:order-none sm:w-auto",
            // Keeps its space, so nothing shifts when the real labels appear.
            !viewReady && "invisible",
          )}
        >
          <ProjectsAppearancePopover />
          <div className="h-4 w-px bg-border mx-0.5" />
          <ProjectsSortPopover />
        </div>

        <div className="ml-auto flex items-center gap-2">
          <Dialog.Root
            open={dialogOpen}
            onOpenChange={(open) => {
              setDialogOpen(open);
              if (!open) resetForm();
            }}
          >
            <Dialog.Trigger asChild>
              <Button size="sm">
                <Plus className="h-4 w-4" />
                {t('newProject')}
              </Button>
            </Dialog.Trigger>

            <Dialog.Portal>
              <Dialog.Overlay className="fixed inset-0 z-40 bg-black/50 backdrop-blur-sm data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0" />
              <Dialog.Content className="fixed left-1/2 top-1/2 z-50 w-[calc(100%-2rem)] max-w-md -translate-x-1/2 -translate-y-1/2 data-[state=open]:slide-in-from-left-1/2 data-[state=open]:slide-in-from-top-[48%] data-[state=closed]:slide-out-to-left-1/2 data-[state=closed]:slide-out-to-top-[48%] max-h-[calc(100dvh-2rem)] overflow-y-auto rounded-xl border border-border bg-bg-secondary p-6 shadow-xl data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95">
                <Dialog.Close className="absolute right-4 top-4 text-text-tertiary hover:text-text-primary transition-colors">
                  <X className="h-4 w-4" />
                </Dialog.Close>

                <Dialog.Title className="text-base font-semibold text-text-primary">
                  {t('newProject')}
                </Dialog.Title>
                <Dialog.Description className="mt-1 text-sm text-text-secondary">
                  {t('createDescription')}
                </Dialog.Description>

                <form onSubmit={handleCreate} className="mt-5 space-y-4">
                  <Input
                    label={t('projectName')}
                    placeholder={t('projectPlaceholder')}
                    value={form.name}
                    onChange={(e) =>
                      setForm((f) => ({ ...f, name: e.target.value }))
                    }
                    required
                  />

                  <div className="flex flex-col gap-1.5">
                    <label className="text-sm font-medium text-text-secondary">
                      {t('description')}
                    </label>
                    <textarea
                      rows={2}
                      placeholder={t('optionalDescription')}
                      value={form.description}
                      onChange={(e) =>
                        setForm((f) => ({ ...f, description: e.target.value }))
                      }
                      className="flex w-full rounded-md border border-border bg-bg-secondary px-3 py-2 text-sm text-text-primary placeholder:text-text-tertiary resize-none focus:outline-none focus:border-border-focus focus:ring-1 focus:ring-border-focus"
                    />
                  </div>

                  {formError && (
                    <p className="text-sm text-status-error">{formError}</p>
                  )}

                  <div className="flex justify-end gap-2 pt-2">
                    <Dialog.Close asChild>
                      <Button type="button" variant="secondary" size="sm">
                        {t('cancel')}
                      </Button>
                    </Dialog.Close>
                    <Button type="submit" size="sm" loading={isCreating}>
                      {t('create')}
                    </Button>
                  </div>
                </form>
              </Dialog.Content>
            </Dialog.Portal>
          </Dialog.Root>
        </div>
      </div>

      <section aria-labelledby="recent-videos" className="space-y-3">
        <div className="flex items-center justify-between gap-4">
          <h2 id="recent-videos" className="text-base font-semibold text-text-primary">{t('recent')}</h2>
          {!!recentVideos?.length && <div className="flex items-center gap-1">
            <button type="button" aria-label={t('previous')} disabled={atStart} onClick={() => moveRecent(-1)} className="rounded-md p-2 text-text-secondary hover:bg-bg-hover disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-accent"><ChevronLeft className="h-4 w-4" /></button>
            <button type="button" aria-label={t('next')} disabled={atEnd} onClick={() => moveRecent(1)} className="rounded-md p-2 text-text-secondary hover:bg-bg-hover disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-accent"><ChevronRight className="h-4 w-4" /></button>
          </div>}
        </div>
        {recentLoading ? <p className="text-sm text-text-tertiary">{t('loading')}</p> : recentError && !recentVideos?.length ? (
          <p role="status" className="text-sm text-text-secondary">{t('error')}</p>
        ) : recentVideos?.length ? (
          <div ref={recentStrip} onScroll={updateRecentPosition} className="flex gap-4 overflow-x-auto pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
            {recentVideos.map((video) => {
              const author = recentAuthors?.find((person) => person.id === video.created_by) ?? (user?.id === video.created_by ? user : undefined);
              const date = new Date(video.created_at);
              return (
                <div key={video.id} role="link" tabIndex={0} aria-label={video.name} onClick={() => router.push(`/projects/${video.project_id}/assets/${video.id}`)} onKeyDown={(event) => { if (event.target === event.currentTarget && event.key === 'Enter') router.push(`/projects/${video.project_id}/assets/${video.id}`) }} className="w-[calc((100%-1rem)/2)] min-w-0 shrink-0 sm:w-[calc((100%-2rem)/3)] lg:w-[calc((100%-3rem)/4)] xl:w-[calc((100%-4rem)/5)]">
                  <AssetCard asset={video} projectId={video.project_id} thumbnailUrl={video.thumbnail_url} author={author} dateLabel={Number.isNaN(date.getTime()) ? '' : new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'long', year: 'numeric' }).format(date)} onDownload={(rendition) => { void downloadAsset(video.id, rendition).catch(() => {}) }} loadDownloadOptions={() => fetchAssetDownloadOptions(video.id)} />
                </div>
              );
            })}
          </div>
        ) : <p className="text-sm text-text-tertiary">{t('empty')}</p>}
      </section>

      {/* Content */}
      {!viewReady ? null : isLoading ? (
        viewMode === "list" ? (
          <div className="rounded-xl border border-border overflow-hidden bg-bg-secondary">
            {Array.from({ length: 5 }).map((_, i) => (
              <div
                key={i}
                className="flex items-center gap-4 px-4 py-3 border-b border-border last:border-b-0"
              >
                <div className="h-9 w-9 shrink-0 animate-pulse rounded-lg bg-bg-tertiary" />
                <div className="flex-1 space-y-1.5">
                  <div className="h-3 w-1/3 animate-pulse rounded bg-bg-tertiary" />
                  <div className="h-2.5 w-1/5 animate-pulse rounded bg-bg-tertiary" />
                </div>
              </div>
            ))}
          </div>
        ) : (
          <div className={cn("grid gap-4", projectGridColsMap[cardSize])}>
            {Array.from({ length: 5 }).map((_, i) => (
              <div
                key={i}
                className="flex flex-col rounded-xl overflow-hidden border border-border"
              >
                <div className="aspect-square animate-pulse bg-bg-tertiary" />
                {showCardInfo && (
                  <div className="px-3 py-2.5">
                    <div className="h-3 w-2/3 animate-pulse rounded bg-bg-tertiary" />
                  </div>
                )}
              </div>
            ))}
          </div>
        )
      ) : projectsError && !projects ? (
        <div className="rounded-xl border border-border bg-bg-secondary">
          <EmptyState
            icon={AlertCircle}
            title={t('projectsError')}
            description={t('projectsErrorHint')}
            action={{ label: t('retry'), onClick: () => mutate() }}
          />
        </div>
      ) : !projects || projects.length === 0 ? (
        <div className="rounded-xl border border-border bg-bg-secondary">
          <EmptyState
            icon={FolderOpen}
            title={t('noProjects')}
            description={t('noProjectsDescription')}
            action={{
              label: t('newProject'),
              onClick: () => setDialogOpen(true),
            }}
          />
        </div>
      ) : (
        <div className="space-y-6">
          <ProjectSection
            title={t('myProjects')}
            icon={<FolderOpen className="h-4 w-4 text-text-tertiary" />}
            projects={myProjects}
            viewMode={viewMode}
            cardSize={cardSize}
            showCardInfo={showCardInfo}
            emptyMessage="You haven't created any projects yet."
            onNewProject={() => setDialogOpen(true)}
            showNewButton
            userId={user?.id}
          />
          {sharedProjects.length > 0 && (
            <ProjectSection
              title={t('sharedProjects')}
              icon={<Share2 className="h-4 w-4 text-text-tertiary" />}
              projects={sharedProjects}
              viewMode={viewMode}
              cardSize={cardSize}
              showCardInfo={showCardInfo}
              emptyMessage=""
              showRole
              userId={user?.id}
            />
          )}
          {publicProjects.length > 0 && (
            <ProjectSection
              title={t('publicProjects')}
              icon={<Globe className="h-4 w-4 text-text-tertiary" />}
              projects={publicProjects}
              viewMode={viewMode}
              cardSize={cardSize}
              showCardInfo={showCardInfo}
              emptyMessage=""
              userId={user?.id}
            />
          )}
        </div>
      )}
    </div>
  );
}
