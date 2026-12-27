import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'

export type Locale = 'ru' | 'en'
type Choices = Record<string, readonly [ru: string, en: string]>
type Translate<T extends Choices> = (key: keyof T) => string
const localeKey = 'kontur.locale'

export function initialLocale(): Locale {
  try {
    return localStorage.getItem(localeKey) === 'en' ? 'en' : 'ru'
  } catch {
    return 'ru'
  }
}

const LocaleContext = createContext<{ locale: Locale; setLocale: (locale: Locale) => void }>({
  locale: 'ru', setLocale: () => undefined,
})

export function LocaleProvider({ children }: { children: ReactNode }) {
  const [locale, set] = useState(initialLocale)
  const setLocale = useCallback((value: Locale) => {
    set(value)
    try { localStorage.setItem(localeKey, value) } catch { /* only for this tab */ }
  }, [])
  useEffect(() => { document.documentElement.lang = locale }, [locale])
  const value = useMemo(() => ({ locale, setLocale }), [locale, setLocale])
  return <LocaleContext.Provider value={value}>{children}</LocaleContext.Provider>
}

export const useLocale = () => useContext(LocaleContext)

export function useText<const T extends Choices>(dict: T): Translate<T> {
  const { locale } = useLocale()
  return useCallback((key: keyof T) => dict[key]![locale === 'ru' ? 0 : 1], [locale, dict])
}

export const common = {
  brand: ['Контур задач', 'Kontur Tasks'],
  loading: ['Загрузка…', 'Loading…'],
  unavailable: ['Не удалось подключиться', 'Connection failed'],
  unavailableDetail: ['Проверьте соединение и попробуйте ещё раз.', 'Check your connection and try again.'],
  reload: ['Повторить', 'Try again'],
  loadingApp: ['Открываем рабочее пространство', 'Opening your workspace'],
  appError: ['Не удалось открыть приложение', 'Could not open the app'],
  refresh: ['Обновить страницу', 'Reload page'],
  cancel: ['Отмена', 'Cancel'],
  close: ['Закрыть', 'Close'],
  create: ['Создать', 'Create'],
  save: ['Сохранить', 'Save'],
  delete: ['Удалить', 'Delete'],
  edit: ['Изменить', 'Edit'],
  back: ['Назад', 'Back'],
  next: ['Далее', 'Next'],
  more: ['Показать ещё', 'Load more'],
  settings: ['Настройки', 'Settings'],
  actions: ['Действия', 'Actions'],
  lang: ['Язык интерфейса', 'Interface language'],
  search: ['Поиск', 'Search'],
  yes: ['Да', 'Yes'],
  no: ['Нет', 'No'],
} as const satisfies Choices

export function useTitle(title: string) {
  const t = useText(common)
  useEffect(() => {
    document.title = title ? `${title} · ${t('brand')}` : t('brand')
  }, [title, t])
}
