import { useLayoutEffect, useState } from 'react'
import { hideCachedData } from './identity'

// Use a previous response only if this mounted view actually displayed it.
// A denial followed by an offline retry must not resurrect retained query data.
export function useHideCachedData(query: {
  isSuccess: boolean
  isError: boolean
  data: unknown
  error: unknown
}) {
  const [shown, setShown] = useState<unknown>(undefined)
  const hidden = hideCachedData(query)
  const { isSuccess, isError, data } = query
  useLayoutEffect(() => {
    if (isSuccess) setShown(() => data)
    else if (hidden || !isError) setShown(undefined)
  }, [data, isSuccess, isError, hidden])
  return hidden || (isError && data !== shown)
}
