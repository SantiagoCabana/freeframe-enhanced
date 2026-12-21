"use client";

import * as React from "react";
import { usePathname } from "next/navigation";
import { useAuthStore } from "@/stores/auth-store";
import { useUploadStore } from "@/stores/upload-store";
import { Sidebar } from "@/components/layout/sidebar";
import { Header } from "@/components/layout/header";
import { CommandPalette } from "@/components/layout/command-palette";
import { KeyboardShortcuts } from "@/components/layout/keyboard-shortcuts";
import { UploadsPanel } from "@/components/layout/uploads-panel";
import { UploadSSEBridge } from "@/components/layout/upload-sse-bridge";
import { useUploadLeaveGuard } from "@/hooks/use-upload-leave-guard";
import { refuseFileDrag } from "@/lib/drag";
import { cn } from "@/lib/utils";
import { MEDIA_MD } from "@/hooks/use-media-query";

export default function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const pathname = usePathname();
  const [sidebarCollapsed, setSidebarCollapsed] = React.useState(false);
  const [commandOpen, setCommandOpen] = React.useState(false);

  // Open by default, except on a phone, where the expanded rail would cover
  // most of the page.
  React.useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    if (!window.matchMedia(MEDIA_MD).matches) setSidebarCollapsed(true);
  }, []);
  const { fetchUser } = useAuthStore();
  const fetchHistory = useUploadStore((s) => s.fetchHistory);

  // Ask the browser to confirm before the tab goes away with uploads in it.
  useUploadLeaveGuard();

  // The asset viewer renders its own top bar.
  const isAssetViewer = /\/projects\/[^/]+\/assets\/[^/]+/.test(pathname);

  React.useEffect(() => {
    fetchUser();
    fetchHistory();
  }, [fetchUser, fetchHistory]);

  // Global keyboard shortcut for command palette
  React.useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && e.key === "k") {
        e.preventDefault();
        setCommandOpen((prev) => !prev);
      }
    }
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, []);

  return (
    // The shell refuses a file drag nothing inside it took. Every drop target
    // stops the event when it accepts, so anything arriving here was wanted by
    // nobody, and the browser's own handling of it navigates the tab to the
    // file, including when the drop lands on the header or sidebar.
    <div
      className="flex h-dvh overflow-hidden bg-bg-primary pl-safe pr-safe"
      onDragOver={refuseFileDrag}
      onDrop={refuseFileDrag}
    >
      <Sidebar
        collapsed={sidebarCollapsed}
        onToggle={() => setSidebarCollapsed((c) => !c)}
      />

      {/* Main content area */}
      <main
        className={cn(
          "flex flex-1 flex-col overflow-hidden transition-[margin] duration-200 ease-spring",
          sidebarCollapsed ? "ml-[52px]" : "ml-[220px]",
        )}
      >
        {!isAssetViewer && <Header onSearchOpen={() => setCommandOpen(true)} />}

        <div className="relative flex-1 overflow-y-auto">{children}</div>
      </main>

      <UploadsPanel railCollapsed={sidebarCollapsed} />
      <UploadSSEBridge />
      <CommandPalette open={commandOpen} onOpenChange={setCommandOpen} />
      <KeyboardShortcuts standalone />
    </div>
  );
}
