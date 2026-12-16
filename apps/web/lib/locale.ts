export type Locale = 'en' | 'es'

export function resolveLocale(preference?: string, acceptLanguage?: string | null): Locale {
  if (preference === 'en' || preference === 'es') return preference
  const languages = (acceptLanguage || '').split(',').map((part, index) => {
    const [language, ...params] = part.trim().split(';')
    const quality = params.find((param) => /^\s*q\s*=/i.test(param))
    const value = quality ? Number(quality.split('=')[1]) : 1
    return { language, quality: value, index }
  }).filter(({ language, quality }) => /^[a-z]{2,8}(?:-[a-z0-9]{1,8})*$/i.test(language) && Number.isFinite(quality) && quality > 0 && quality <= 1)
    .sort((a, b) => b.quality - a.quality || a.index - b.index)
  return languages[0]?.language.toLowerCase().split('-')[0] === 'es' ? 'es' : 'en'
}
