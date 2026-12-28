import { createContext, useContext, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { FeatureProfile, Feature } from '../../../packages/contracts/src/features.js'
import { accessFor } from './feature-model'
import { Loading } from './frame'
import { Problem } from './ui'
import { useSite } from './work-context'

function useFeatureList() {
  const { key, api } = useSite()
  return useQuery({
    queryKey: [...key, '/features'],
    queryFn: ({ signal }) => api.request<FeatureProfile>('/features', { signal }),
    staleTime: 60000,
  })
}
const Context = createContext<ReturnType<typeof useFeatureList> | null>(null)
export function FeatureProvider({ children }: { children: ReactNode }) {
  const result = useFeatureList()
  // Optional tools stay hidden on failure. Core navigation and exports remain usable.
  return <Context.Provider value={result}>{children}</Context.Provider>
}
export function useFeature(module: Feature) {
  const result = useContext(Context)
  return !!result?.isSuccess && result.data.modules.includes(module)
}
export function FeatureGate({
  module,
  children,
  route = false,
}: {
  module: Feature
  children: ReactNode
  route?: boolean
}) {
  const result = useContext(Context)
  if (result?.isSuccess && result.data.modules.includes(module)) return <>{children}</>
  if (!route) return null
  if (!result || result.isPending) return <Loading />
  if (result.isError) return <Problem reason={result.error} retry={() => void result.refetch()} />
  return <Problem reason={{ status: 403, code: 'FEATURE_DISABLED' }} />
}
export function useOperation(operation: string) {
  const result = useContext(Context)
  return accessFor(result?.isSuccess ? result.data.modules : [])(operation)
}

export function PortfolioGate({ children, route = false }: { children: ReactNode; route?: boolean }) {
  return (
    <FeatureGate module="PORTFOLIO" route={route}>
      <FeatureGate module="GOALS" route={route}>
        <FeatureGate module="PLANS" route={route}>
          {children}
        </FeatureGate>
      </FeatureGate>
    </FeatureGate>
  )
}
