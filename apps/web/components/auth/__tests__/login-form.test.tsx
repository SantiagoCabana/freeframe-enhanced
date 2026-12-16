import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { NextIntlClientProvider } from 'next-intl'
import messages from '@/messages/en.json'

const replace = vi.fn()
const post = vi.fn()
const setTokens = vi.fn()
const fetchUser = vi.fn()
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace }) }))
vi.mock('@/lib/api', () => ({ api: { post: (...args: unknown[]) => post(...args) }, ApiError: class ApiError extends Error { detail = this.message } }))
vi.mock('@/lib/auth', () => ({ setTokens: (...args: unknown[]) => setTokens(...args) }))
vi.mock('@/stores/auth-store', () => ({ useAuthStore: { getState: () => ({ fetchUser }) } }))
import { LoginForm } from '../login-form'

describe('password login', () => {
  beforeEach(() => { vi.clearAllMocks(); fetchUser.mockResolvedValue(undefined) })

  it('only offers email and password', () => {
    render(<NextIntlClientProvider locale="en" messages={messages}><LoginForm /></NextIntlClientProvider>)
    expect(screen.getByLabelText(/email address/i)).toBeInTheDocument()
    expect(screen.getByLabelText(/^password$/i)).toBeInTheDocument()
    expect(screen.queryByText(/magic code/i)).not.toBeInTheDocument()
  })

  it('validates empty fields without a request', async () => {
    render(<NextIntlClientProvider locale="en" messages={messages}><LoginForm /></NextIntlClientProvider>)
    fireEvent.click(screen.getByRole('button', { name: /^sign in$/i }))
    expect(await screen.findByRole('alert')).toHaveTextContent(/email and password are required/i)
    expect(post).not.toHaveBeenCalled()
  })

  it('signs in, stores tokens and loads the user', async () => {
    post.mockResolvedValue({ access_token: 'access', refresh_token: 'refresh' })
    render(<NextIntlClientProvider locale="en" messages={messages}><LoginForm /></NextIntlClientProvider>)
    fireEvent.change(screen.getByLabelText(/email address/i), { target: { value: ' user@example.test ' } })
    fireEvent.change(screen.getByLabelText(/^password$/i), { target: { value: 'password' } })
    fireEvent.click(screen.getByRole('button', { name: /^sign in$/i }))
    await waitFor(() => expect(replace).toHaveBeenCalledWith('/projects'))
    expect(post).toHaveBeenCalledWith('/auth/login', { email: 'user@example.test', password: 'password' })
    expect(setTokens).toHaveBeenCalledWith('access', 'refresh')
    expect(fetchUser).toHaveBeenCalledOnce()
  })

  it('shows failures without navigating', async () => {
    post.mockRejectedValue(new Error('network'))
    render(<NextIntlClientProvider locale="en" messages={messages}><LoginForm /></NextIntlClientProvider>)
    fireEvent.change(screen.getByLabelText(/email address/i), { target: { value: 'user@example.test' } })
    fireEvent.change(screen.getByLabelText(/^password$/i), { target: { value: 'wrong' } })
    fireEvent.click(screen.getByRole('button', { name: /^sign in$/i }))
    expect(await screen.findByRole('alert')).toHaveTextContent(/unable to sign in/i)
    expect(replace).not.toHaveBeenCalled()
    expect(setTokens).not.toHaveBeenCalled()
  })
})
