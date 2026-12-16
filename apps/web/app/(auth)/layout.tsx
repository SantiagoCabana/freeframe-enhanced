import type { Metadata } from "next"
import { AuthBrandingHeader } from "@/components/auth/auth-branding-header"
import { getServerBranding } from "@/lib/branding-server"

// A static "FreeFrame — Auth" here overrode the root layout's title, so the
// sign-in tab named the product no matter how the instance was branded. The
// name is resolved on the server for the same reason it is in the root layout:
// the tab is readable before any script has run.
export async function generateMetadata(): Promise<Metadata> {
  const branding = await getServerBranding()
  return { title: `${branding?.org_name || "FreeFrame"} — Auth` }
}

export default function AuthLayout({
  children,
}: {
  children: React.ReactNode
}) {
  return (
    <main className="flex min-h-screen items-center justify-center bg-bg-primary px-6 py-12">
      <div className="w-full max-w-sm">
        <div className="mb-8"><AuthBrandingHeader /></div>
        {children}
      </div>
    </main>
  )
}
