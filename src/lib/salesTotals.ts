import { useAppSelector } from '@/store/hooks'

/** True for a role set to hide sales totals (Roles & Permissions): its staff see their bills one
 * by one, never what they add up to. The server holds the totals back too. Super Admin never. */
export function useHidesSalesTotals() {
  return useAppSelector((s) => Boolean(s.auth.user?.role?.hideSalesTotals) && s.auth.user?.role?.name !== 'Super Admin')
}
