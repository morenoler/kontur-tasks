import { useQuery } from '@tanstack/react-query'
import { AppStatus, Logo } from './frame'
import { useTitle } from './locale'

export function App() {
  useTitle('')
  const ready = useQuery({
    queryKey: ['health'],
    queryFn: async ({ signal }) => {
      const result = await fetch('/health/ready', { signal, cache: 'no-store' })
      if (!result.ok) throw new Error('API unavailable')
      return true
    },
  })
  if (ready.isPending) return <AppStatus />
  if (ready.isError) return <AppStatus retry={() => void ready.refetch()} />
  return <main className="app-status"><Logo /></main>
}
