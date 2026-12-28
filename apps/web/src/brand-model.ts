import type {
  CustomerProfile,
  CustomerProfileEdit,
  ProfileGrants,
} from '../../../packages/contracts/src/service.js'
export type Grant = ProfileGrants['grants'][number]
export type ProfileField = Grant['field']
export const profileFields = ['organizations', 'products', 'terms', 'requests', 'notes'] as const
export function grantFor(field: ProfileField, role: Grant[], personal: Grant[]): Grant {
  return (
    personal.find((row) => row.field === field) ??
    role.find((row) => row.field === field) ?? { field, can_read: false, can_write: false }
  )
}
type Profile = Pick<CustomerProfile, 'active' | 'writable' | 'products' | 'terms' | 'organizations' | 'notes'>
type Draft = { active: boolean; products: string; terms: string; organizations: string[]; notes: string }
export function profileChanges(profile: Profile, values: Draft, replace: ProfileField[], manage: boolean) {
  const data: CustomerProfileEdit = {}
  const may = (key: Exclude<ProfileField, 'requests'>) =>
    profile.writable.includes(key) && (profile[key] !== undefined || replace.includes(key))
  if (manage && profile.active !== values.active) data.active = values.active
  if (may('products') && values.products !== profile.products?.join('\n'))
    data.products = values.products
      .split('\n')
      .map((item) => item.trim())
      .filter(Boolean)
  if (may('terms') && values.terms !== profile.terms) data.terms = values.terms
  if (may('notes') && values.notes !== profile.notes) data.notes = values.notes
  if (
    may('organizations') &&
    (values.organizations.length !== profile.organizations?.length ||
      profile.organizations?.some((row) => !values.organizations.includes(row.id)))
  )
    data.org_ids = values.organizations
  return data
}
