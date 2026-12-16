import type { ReactElement, ReactNode } from 'react'
import { render as baseRender, type RenderOptions } from '@testing-library/react'
import { NextIntlClientProvider } from 'next-intl'
import messages from '@/messages/en.json'

export function render(ui: ReactElement, options?: RenderOptions) {
  return baseRender(ui, { wrapper: ({ children }: { children: ReactNode }) => <NextIntlClientProvider locale="en" messages={messages}>{children}</NextIntlClientProvider>, ...options })
}
