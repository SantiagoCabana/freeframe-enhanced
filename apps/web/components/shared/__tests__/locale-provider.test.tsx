import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import { useTimeZone, useTranslations } from 'next-intl'
import { LocaleProvider } from '../locale-provider'

function Consumer() {
  const timeZone = useTimeZone()
  const t = useTranslations('auth')
  return <div>{timeZone}: {t('email')}</div>
}

describe('LocaleProvider', () => {
  it('provides a consistent time zone and translations', () => {
    render(<LocaleProvider initialLocale="en"><Consumer /></LocaleProvider>)
    expect(screen.getByText(/^UTC:/)).toBeInTheDocument()
  })
})
