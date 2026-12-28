export const assetKinds = ['TEXT', 'NUMBER', 'DATE', 'BOOLEAN', 'ENUM', 'USER', 'OBJECT'] as const
export const assetStates = ['AVAILABLE', 'ASSIGNED', 'REPAIR', 'RETIRED'] as const
export const assetDispositions = ['AVAILABLE', 'REPAIR'] as const
export const assetDirections = ['IN', 'OUT', 'BOTH'] as const
export const assetEvents = [
  'CREATED',
  'UPDATED',
  'LINKED',
  'UNLINKED',
  'ISSUE_LINKED',
  'ISSUE_UNLINKED',
  'ISSUED',
  'RETURNED',
] as const
export type AssetKind = (typeof assetKinds)[number]
export type AssetEvent = (typeof assetEvents)[number]
export type AssetDirection = (typeof assetDirections)[number]
