import { cookies, headers } from 'next/headers'
import { resolveLocale } from './locale'

export async function getInitialLocale() {
  const [cookieStore, requestHeaders] = await Promise.all([cookies(), headers()])
  return resolveLocale(cookieStore.get('ff_locale')?.value, requestHeaders.get('accept-language'))
}
