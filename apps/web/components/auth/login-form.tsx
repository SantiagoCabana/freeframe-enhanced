'use client'

import * as React from 'react'
import { useRouter } from 'next/navigation'
import { api, ApiError } from '@/lib/api'
import { setTokens } from '@/lib/auth'
import { useAuthStore } from '@/stores/auth-store'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import type { AuthTokens } from '@/types'
import { useTranslations } from 'next-intl'

export function LoginForm() {
  const t = useTranslations('auth')
  const router = useRouter()
  const [email, setEmail] = React.useState('')
  const [password, setPassword] = React.useState('')
  const [error, setError] = React.useState('')
  const [loading, setLoading] = React.useState(false)

  async function handleLogin(event: React.FormEvent) {
    event.preventDefault()
    setError('')
    const address = email.trim()
    if (!address || !password) {
      setError(t('required'))
      return
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address)) {
      setError(t('invalidEmail'))
      return
    }
    setLoading(true)
    try {
      const tokens = await api.post<AuthTokens>('/auth/login', { email: address, password })
      setTokens(tokens.access_token, tokens.refresh_token)
      await useAuthStore.getState().fetchUser()
      router.replace('/projects')
    } catch (err) {
      setError(err instanceof ApiError && err.detail !== 'Invalid credentials' ? err.detail : t('failed'))
    } finally {
      setLoading(false)
    }
  }

  return (
    <div>
      <div className="mb-8">
        <h1 className="mb-2 text-2xl font-semibold text-text-primary">{t('signin')}</h1>
        <p className="text-sm text-text-secondary">{t('intro')}</p>
      </div>
      <form onSubmit={handleLogin} className="flex flex-col gap-5" noValidate>
        {error && <p role="alert" className="rounded-lg border border-status-error/30 bg-status-error/10 px-4 py-3 text-sm text-status-error">{error}</p>}
        <Input label={t('email')} type="email" placeholder="you@example.com" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} className="h-12 rounded-lg" />
        <Input label={t('password')} type="password" placeholder={t('passwordPlaceholder')} autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} className="h-12 rounded-lg" />
        <Button type="submit" size="lg" loading={loading} className="mt-1 w-full rounded-full">{t('signin')}</Button>
      </form>
    </div>
  )
}
