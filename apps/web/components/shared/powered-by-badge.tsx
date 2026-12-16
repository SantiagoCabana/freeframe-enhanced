'use client'

import * as React from 'react'
import { useBranding } from '@/components/shared/branding-provider'
import { cn } from '@/lib/utils'
import { ThemedDefaultLogo } from '@/components/shared/themed-default-logo'

interface PoweredByBadgeProps {
  className?: string
  showOrgName?: boolean
  showIcon?: boolean
}

const FREEFRAME_REPO_URL = 'https://github.com/SantiagoCabana/freeframe-enhanced'

export function PoweredByBadge({
  className,
  showOrgName,
  showIcon = true,
}: PoweredByBadgeProps) {
  const { poweredByFreeframe, orgName } = useBranding()

  if (!poweredByFreeframe) return null

  const classes = cn(
    'inline-flex items-center gap-1.5 text-xs text-text-tertiary',
    className,
  )
  const content = (
    <>
      {showIcon && (
        <ThemedDefaultLogo
          variant="mark"
          decorative
          className="h-3.5 w-3.5 shrink-0 object-contain"
        />
      )}
      <span>
        {showOrgName ? orgName || 'FreeFrame Enhanced' : 'FreeFrame Enhanced'}
      </span>
    </>
  )

  // A custom organization name should not link to the FreeFrame repository.
  if (showOrgName) {
    return <p className={classes}>{content}</p>
  }

  return (
    <a
      href={FREEFRAME_REPO_URL}
      target="_blank"
      rel="noopener noreferrer"
      title="FreeFrame on GitHub"
      className={cn(classes, 'transition-colors hover:text-text-secondary')}
    >
      {content}
    </a>
  )
}
