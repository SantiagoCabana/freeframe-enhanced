'use client'

import * as React from 'react'
import { useBranding, useEnsureBranding } from '@/components/shared/branding-provider'
import { useResolvedTheme } from '@/hooks/use-resolved-theme'
import { resolveBrandingLogo } from '@/lib/branding-logo'
import { ThemedDefaultLogo } from '@/components/shared/themed-default-logo'

/** Brand mark shown above the card on every auth screen (login, setup, invite). */
export function AuthBrandingHeader() {
  const { orgName, loginLogoUrl, orgLogoLight, orgLogoDark } = useBranding()
  useEnsureBranding()
  const theme = useResolvedTheme()
  const [logoErrored, setLogoErrored] = React.useState(false)

  const displayLogo = resolveBrandingLogo({
    theme,
    darkUrl: orgLogoDark,
    lightUrl: orgLogoLight,
    preferredUrl: loginLogoUrl,
  })

  React.useEffect(() => setLogoErrored(false), [displayLogo])

  return (
    <div className="relative flex items-center gap-3">
      {displayLogo && !logoErrored ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={displayLogo}
          alt={orgName}
          className="h-9 max-w-40 object-contain"
          onError={() => setLogoErrored(true)}
        />
      ) : (
        <ThemedDefaultLogo
          variant="full"
          alt="FreeFrame"
          className="h-9 max-w-40 object-contain"
        />
      )}
      {orgName !== 'FreeFrame' && <span className="text-lg font-semibold text-text-primary">{orgName}</span>}
    </div>
  )
}
