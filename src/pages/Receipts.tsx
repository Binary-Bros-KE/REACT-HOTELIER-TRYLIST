import { useCallback, useEffect, useMemo, useState } from 'react'
import { LuBan, LuCalendarDays, LuChevronLeft, LuChevronRight, LuCircleAlert, LuLoaderCircle, LuMapPin, LuPrinter, LuReceiptText, LuSearch, LuUserRound, LuWallet } from 'react-icons/lu'
import { useLocation } from 'react-router-dom'
import SearchModeToggle, { MIN_CODE_LENGTH, type SearchMode } from '@/components/ui/SearchModeToggle'
import { useHidesSalesTotals } from '@/lib/salesTotals'
import { api } from '@/lib/api'
import { cn } from '@/lib/utils'
import { useToast } from '@/components/ui/Toast'
import { useAppSelector } from '@/store/hooks'
import { useWorkingLocation } from '@/lib/useWorkingLocation'
import StatCard from '@/components/ui/StatCard'
import { type ReceiptOrder, type ReceiptProfile } from '@/components/pos/OrderReceipt'
import OrderSettlementPanel from '@/components/pos/OrderSettlementPanel'
import ReceiptPreviewModal from '@/components/pos/ReceiptPreviewModal'
import PageBanner from '@/components/ui/PageBanner'
import ActionButton from '@/components/ui/ActionButton'
import StatusPill, { type PillTone } from '@/components/ui/StatusPill'
import ReasonModal from '@/components/ui/ReasonModal'
import { TouchInput } from '@/components/ui/TouchInput'

type PaymentStatus = 'UNPAID' | 'PARTIAL' | 'PAID'
type ReceiptRow = ReceiptOrder & {
  total: number
  paid: number
  paymentStatus?: PaymentStatus
  createdBy: string | null
  customer?: { firstName: string; lastName: string | null; phone: string | null } | null
  billGroupId?: string | null
  // The server's "whole bill" list, and the rows of that bill this row stands for once merged.
  billParts?: { orderNumber: number; locationName: string | null }[]
  merged?: ReceiptRow[]
}
type LocationOption = { id: string; name: string }
type PaymentMethod = { id: string; name: string; requiresReference: boolean }
type EmployeeOption = { id: string; firstName: string; lastName: string | null }
type PaymentFilter = 'ALL' | 'UNPAID' | 'PARTIAL' | 'PAID'
type StatusFilter = 'ALL' | 'COMPLETED' | 'CANCELLED'

// Applied to each status fetched (COMPLETED, CANCELLED) — kept in step with
// the same cap used for the POS Completed/Cancelled tabs and the Approvals
// history view, so every "recent sales" list in the app behaves the same
// way. ~100 full order payloads (items/payments/tax breakdown included) run
// well under 1MB even on a slow connection; 500 would push multiple MB on
// every page load for no real benefit — nobody scrolls that far back. A
// narrower date range (below) is the intended way to reach further back.
const PAGE_SIZE = 100
type RegisterSummary = { sales: number; salesCount: number; collected: number; outstanding: number; cancelled: number; cancelledCount: number }
const EMPTY_SUMMARY: RegisterSummary = { sales: 0, salesCount: 0, collected: 0, outstanding: 0, cancelled: 0, cancelledCount: 0 }

const formatKes = (value: number | string) => `KSh ${Number(value).toLocaleString()}`

/** One row per bill: the parts of a linked bill on this page merge into the row of their lowest number.
 * A cancelled part stays its own row - it's no longer on the bill. */
function mergeLinkedRows(rows: ReceiptRow[]): ReceiptRow[] {
  const byBill = new Map<string, ReceiptRow[]>()
  for (const row of rows) if (row.billGroupId && row.status !== 'CANCELLED') byBill.set(row.billGroupId, [...(byBill.get(row.billGroupId) ?? []), row])
  return rows.flatMap((row) => {
    const parts = row.billGroupId && row.status !== 'CANCELLED' ? byBill.get(row.billGroupId) ?? [] : []
    if (parts.length < 2) return [row]
    // Shown where the bill's newest part sorts.
    if (parts[0].id !== row.id) return []
    const ordered = [...parts].sort((a, b) => a.orderNumber - b.orderNumber)
    const total = ordered.reduce((sum, part) => sum + part.total, 0)
    const paid = ordered.reduce((sum, part) => sum + part.paid, 0)
    return [{
      ...ordered[0],
      total,
      paid,
      paymentStatus: total - paid <= 0.01 ? 'PAID' : paid > 0.01 ? 'PARTIAL' : 'UNPAID',
      customer: ordered.find((part) => part.customer)?.customer ?? null,
      creditExpectedAt: ordered.find((part) => part.creditExpectedAt)?.creditExpectedAt ?? null,
      items: ordered.flatMap((part) => part.items),
      payments: ordered.flatMap((part) => part.payments),
      merged: ordered,
    }]
  })
}
const rowLabel = (row: ReceiptRow) => (row.merged ? row.merged.map((part) => `#${part.orderNumber}`).join(' + ') : `#${row.orderNumber}`)
// This row is only a part of its bill: a location filter or the page break left the rest out.
const partOfLabel = (row: ReceiptRow) => (!row.merged && row.billParts && row.status !== 'CANCELLED' ? `Part of bill ${row.billParts.map((part) => `#${part.orderNumber}`).join(' + ')}` : null)

const badgeFor = (row: ReceiptRow): { label: string; tone: PillTone } => {
  if (row.status === 'CANCELLED') return { label: 'Cancelled', tone: 'danger' }
  if (row.saleType === 'COMPLIMENTARY') return { label: 'Complementary', tone: 'warning' }
  const owed = Math.max(0, row.total - row.paid)
  if (owed > 0.01 && row.creditExpectedAt && new Date(row.creditExpectedAt).getTime() < Date.now()) return { label: 'Overdue', tone: 'danger' }
  if (row.paymentStatus === 'PAID' || owed <= 0.01) return { label: 'Paid', tone: 'success' }
  if (row.paymentStatus === 'PARTIAL' || row.paid > 0.01) return { label: 'Part-paid', tone: 'warning' }
  return { label: 'On credit', tone: 'danger' }
}

const TH = 'px-5 py-3 text-xs font-bold uppercase tracking-wider'

/** channel: leave unset for every sale (Sales > Receipts) or pass 'SERVICES' for the Service Center's own receipts. */
export default function Receipts({ channel }: { channel?: 'FOOD' | 'PRODUCTS' | 'SERVICES' } = {}) {
  const isServices = channel === 'SERVICES'
  const path = useLocation().pathname
  const isReception = path.startsWith('/reception')
  const toast = useToast()
  const user = useAppSelector((s) => s.auth.user)
  const isSuperAdmin = user?.role?.name === 'Super Admin'
  const [orders, setOrders] = useState<ReceiptRow[]>([])
  // Every receipt, newest order number back to the first, one page at a time.
  const [page, setPage] = useState(1)
  const [total, setTotal] = useState(0)
  const [summary, setSummary] = useState<RegisterSummary>(EMPTY_SUMMARY)
  const hideTotals = useHidesSalesTotals()
  const [locations, setLocations] = useState<LocationOption[]>([])
  const [employees, setEmployees] = useState<EmployeeOption[]>([])
  const [profile, setProfile] = useState<ReceiptProfile>(null)
  const [paymentMethods, setPaymentMethods] = useState<PaymentMethod[]>([])
  const [search, setSearch] = useState('')
  // "code": look a payment code up across every sale, whatever the period and status filters.
  const [searchMode, setSearchMode] = useState<SearchMode>('text')
  // The search runs on the server, across every order - typing waits a moment first.
  const [serverSearch, setServerSearch] = useState('')
  useEffect(() => {
    const timer = window.setTimeout(() => setServerSearch(search.trim()), 350)
    return () => window.clearTimeout(timer)
  }, [search])
  const [paymentFilter, setPaymentFilter] = useState<PaymentFilter>('ALL')
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('ALL')
  const [employeeFilter, setEmployeeFilter] = useState('')
  // How the period is chosen: a custom date-and-time range, or one business
  // day (the property's shift hours, e.g. 09:00 to 09:00) — same convention
  // as the Stock Ledger's period filter.
  const [periodMode, setPeriodMode] = useState<'custom' | 'shift'>('custom')
  const [startHour, setStartHour] = useState(0)
  const [shiftDate, setShiftDate] = useState('')
  const [dateFrom, setDateFrom] = useState('')
  const [dateTo, setDateTo] = useState('')
  const [overridesOnly, setOverridesOnly] = useState(false)
  const [loading, setLoading] = useState(true)
  // False until locations and staff first arrive, so their filters hold a skeleton instead of popping in.
  const [optionsLoaded, setOptionsLoaded] = useState(false)
  const [error, setError] = useState('')
  const [manageId, setManageId] = useState<string | null>(null)
  const [receiptOrderId, setReceiptOrderId] = useState<string | null>(null)
  const [voidingId, setVoidingId] = useState<string | null>(null)
  const [voidTarget, setVoidTarget] = useState<ReceiptRow | null>(null)

  const { fixed: fixedLocation, options: pickableLocations, selectedId: selectedLocationId, setLocation, effectiveId: effectiveLocationId } = useWorkingLocation(locations, { persist: false, startOnAll: true })

  useEffect(() => {
    api<{ profile: { businessDayStartHour?: number } | null }>('/business-profile')
      .then((r) => {
        const h = r.profile?.businessDayStartHour ?? 0
        setStartHour(h)
        // The business day we are in right now: before the start hour it is still yesterday's.
        const d = new Date(Date.now() - h * 3_600_000)
        setShiftDate(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`)
      })
      .catch(() => {})
  }, [])

  const load = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      let query = effectiveLocationId ? `&locationId=${effectiveLocationId}` : ''
      if (channel) query += `&channel=${channel}`
      if (overridesOnly) query += '&overridden=true'
      if (employeeFilter) query += `&employeeId=${employeeFilter}`
      // Until the code is long enough the list stays as filtered, without the text search.
      const byCode = searchMode === 'code' && serverSearch.length >= MIN_CODE_LENGTH
      if (byCode) query += `&code=${encodeURIComponent(serverSearch)}`
      else if (periodMode === 'shift' && shiftDate) query += `&shiftDate=${shiftDate}`
      else if (periodMode === 'custom') {
        if (dateFrom) query += `&from=${dateFrom}`
        if (dateTo) query += `&to=${dateTo}`
      }
      if (!byCode && statusFilter !== 'ALL') query += `&status=${statusFilter}`
      if (!byCode && paymentFilter !== 'ALL') query += `&paymentStatus=${paymentFilter}`
      if (searchMode === 'text' && serverSearch) query += `&search=${encodeURIComponent(serverSearch)}`
      const [register, profileResponse, locationResponse, employeeResponse, methodsResponse] = await Promise.all([
        api<{ orders: ReceiptRow[]; total: number; summary: RegisterSummary }>(`/pos/orders/register?page=${page}&pageSize=${PAGE_SIZE}${query}`),
        api<{ profile: ReceiptProfile }>('/business-profile'),
        api<{ locations: LocationOption[] }>('/locations'),
        api<{ employees: EmployeeOption[] }>('/employees'),
        api<{ methods: (PaymentMethod & { code: string })[] }>('/payment-methods?activeOnly=true'),
      ])
      setOrders(register.orders)
      setTotal(register.total)
      setSummary(register.summary ?? EMPTY_SUMMARY)
      setProfile(profileResponse.profile)
      setLocations(locationResponse.locations)
      setEmployees(employeeResponse.employees)
      setPaymentMethods(methodsResponse.methods.filter((m) => m.code !== 'ROOM_CHARGE'))
      setOptionsLoaded(true)
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : 'Could not load receipts'
      setError(message)
      toast.error(message)
    } finally {
      setLoading(false)
    }
  }, [effectiveLocationId, channel, overridesOnly, statusFilter, paymentFilter, employeeFilter, periodMode, shiftDate, dateFrom, dateTo, serverSearch, searchMode, page, toast])

  // A new filter starts again from the newest receipts.
  useEffect(() => { setPage(1) }, [effectiveLocationId, channel, overridesOnly, statusFilter, paymentFilter, employeeFilter, periodMode, shiftDate, dateFrom, dateTo, serverSearch, searchMode])
  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE))

  useEffect(() => { void load() }, [load])

  async function voidSale(order: ReceiptRow, reason: string) {
    setVoidingId(order.id)
    try {
      for (const part of order.merged ?? [order]) await api(`/pos/orders/${part.id}/void`, { method: 'POST', body: JSON.stringify({ reason }) })
      toast.success(`${order.merged ? 'Bill' : 'Order'} ${rowLabel(order)} voided.`)
      setVoidTarget(null)
      await load()
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : 'Could not void this sale')
      // A bill's earlier parts may already be voided: show where it really stands.
      if (order.merged) await load()
    } finally {
      setVoidingId(null)
    }
  }

  const staffNames = useMemo(() => Object.fromEntries(employees.map((e) => [e.id, `${e.firstName} ${e.lastName ?? ''}`.trim()])), [employees])

  const visible = useMemo(() => mergeLinkedRows(orders), [orders])
  const statSkeleton = <span className="inline-block h-7 w-24 animate-pulse rounded bg-current align-middle opacity-15" />

  return (
    <div className="dashboard-square mx-auto max-w-7xl px-6 py-6 sm:px-8 sm:py-8 lg:px-10">
      <PageBanner kicker={isServices ? 'Service center' : isReception ? 'Reception' : 'Sales'} title={isServices ? 'Service Receipts' : 'Receipts'} />

      {!hideTotals && <section className="mt-6 grid grid-cols-2 gap-3 sm:grid-cols-4">
        <StatCard index={0} icon={<LuReceiptText className="size-4" />} label="Sales" value={optionsLoaded ? formatKes(summary.sales) : statSkeleton} hint={`${summary.salesCount} order${summary.salesCount === 1 ? '' : 's'}`} />
        <StatCard tone="success" icon={<LuWallet className="size-4" />} label="Collected" value={optionsLoaded ? formatKes(summary.collected) : statSkeleton} />
        <StatCard tone="warn" icon={<LuWallet className="size-4" />} label="Outstanding" value={optionsLoaded ? formatKes(summary.outstanding) : statSkeleton} />
        <StatCard tone="danger" icon={<LuBan className="size-4" />} label="Cancelled" value={optionsLoaded ? String(summary.cancelledCount) : statSkeleton} hint={formatKes(summary.cancelled)} />
      </section>}

      {error && (
        <div className="mt-5 flex items-center gap-2 border border-destructive/25 bg-destructive/10 p-3 text-sm text-destructive">
          <LuCircleAlert />
          {error}
        </div>
      )}

      <section className="mt-6 overflow-hidden border bg-card shadow-sm">
        <div className="border-b p-4">
          <div className="border-l-4 border-accent pl-3">
            <h2 className="font-display text-xl font-semibold leading-tight">Sales register</h2>
            <p className="text-xs text-muted-foreground">Every completed sale — plus cancelled orders, kept for the record — with the full breakdown and payment history.</p>
          </div>
          <div className="mt-4 flex flex-wrap items-end gap-3">
            <label className="flex min-w-[200px] flex-1 flex-col gap-1 text-xs font-bold uppercase tracking-wider text-muted-foreground">
              <span className="flex items-center justify-between gap-2">Search <SearchModeToggle mode={searchMode} onChange={setSearchMode} textLabel="Order" /></span>
              <span className="relative">
                <LuSearch className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
                <TouchInput value={search} onValueChange={setSearch} placeholder={searchMode === 'code' ? 'M-Pesa / card code - every sale, any date' : 'Order #, table, or customer…'} className="input pl-9 font-normal normal-case tracking-normal" />
              </span>
            </label>

            <label className="flex flex-col gap-1 text-xs font-bold uppercase tracking-wider text-muted-foreground">
              Payment
              <select aria-label="Filter by payment status" value={paymentFilter} onChange={(e) => setPaymentFilter(e.target.value as PaymentFilter)} className="input font-normal normal-case tracking-normal">
                <option value="ALL">All payment statuses</option>
                <option value="UNPAID">Unpaid</option>
                <option value="PARTIAL">Partially paid</option>
                <option value="PAID">Fully paid</option>
              </select>
            </label>

            <label className="flex flex-col gap-1 text-xs font-bold uppercase tracking-wider text-muted-foreground">
              Status
              <select aria-label="Filter by order status" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value as StatusFilter)} className="input font-normal normal-case tracking-normal">
                <option value="ALL">All statuses</option>
                <option value="COMPLETED">Completed</option>
                <option value="CANCELLED">Cancelled</option>
              </select>
            </label>

            <label className="flex flex-col gap-1 text-xs font-bold uppercase tracking-wider text-muted-foreground">
              Employee
              <select aria-label="Filter by employee" value={employeeFilter} onChange={(e) => setEmployeeFilter(e.target.value)} className="input font-normal normal-case tracking-normal">
                <option value="">All employees</option>
                {employees.map((e) => <option key={e.id} value={e.id}>{e.firstName} {e.lastName ?? ''}</option>)}
              </select>
            </label>

            {!optionsLoaded ? (
              <label className="flex flex-col gap-1 text-xs font-bold uppercase tracking-wider text-muted-foreground">
                Location
                <span className="input flex w-44 items-center"><span className="h-3 w-24 animate-pulse rounded bg-muted-foreground/20" /></span>
              </label>
            ) : fixedLocation ? (
              <label className="flex flex-col gap-1 text-xs font-bold uppercase tracking-wider text-muted-foreground">
                Location
                <span className="input flex items-center gap-1.5 font-normal normal-case tracking-normal text-muted-foreground"><LuMapPin className="size-3.5" /> {fixedLocation.name}</span>
              </label>
            ) : pickableLocations.length > 0 && (
              <label className="flex flex-col gap-1 text-xs font-bold uppercase tracking-wider text-muted-foreground">
                Location
                <select aria-label="Filter by location" value={selectedLocationId} onChange={(e) => setLocation(e.target.value)} className="input font-normal normal-case tracking-normal">
                  {/* "All" means every location this employee may see; the server scopes it. */}
                  <option value="">All locations</option>
                  {pickableLocations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
                </select>
              </label>
            )}

            {isServices && (
              <label className="flex items-center gap-2 self-end border bg-background px-3 py-2.5 text-xs font-bold uppercase tracking-wider text-muted-foreground">
                <input type="checkbox" checked={overridesOnly} onChange={(e) => setOverridesOnly(e.target.checked)} className="size-4 accent-secondary" />
                Price changed only
              </label>
            )}

            <div className="flex flex-col gap-1 text-xs font-bold uppercase tracking-wider text-muted-foreground">
              Period
              <div className="flex flex-wrap items-center gap-2">
                <div className="inline-flex border">
                  {([['custom', 'Custom'], ['shift', `Shift (${String(startHour).padStart(2, '0')}:00 - ${String(startHour).padStart(2, '0')}:00)`]] as const).map(([key, label]) => (
                    <button key={key} type="button" onClick={() => setPeriodMode(key)} className={cn('px-3 py-2 text-xs font-bold uppercase tracking-wide', periodMode === key ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-muted')}>{label}</button>
                  ))}
                </div>
                {periodMode === 'shift' && (
                  <>
                    <input type="date" value={shiftDate} onChange={(e) => setShiftDate(e.target.value)} className="input w-44 font-normal normal-case tracking-normal" />
                    <span className="text-xs font-normal normal-case tracking-normal text-muted-foreground">{shiftDate ? `${shiftDate} ${String(startHour).padStart(2, '0')}:00 to the next day ${String(startHour).padStart(2, '0')}:00` : ''}</span>
                  </>
                )}
                {periodMode === 'custom' && (
                  <>
                    <span className="relative">
                      <LuCalendarDays className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
                      <input type="datetime-local" value={dateFrom} onChange={(e) => setDateFrom(e.target.value)} aria-label="From" className="input pl-9 font-normal normal-case tracking-normal" />
                    </span>
                    <span className="text-xs font-normal normal-case tracking-normal text-muted-foreground">to</span>
                    <span className="relative">
                      <LuCalendarDays className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
                      <input type="datetime-local" value={dateTo} onChange={(e) => setDateTo(e.target.value)} aria-label="To" className="input pl-9 font-normal normal-case tracking-normal" />
                    </span>
                  </>
                )}
              </div>
            </div>
          </div>
        </div>

        {loading ? (
          <div className="min-h-64 divide-y" aria-busy="true" aria-label="Loading receipts">
            {Array.from({ length: 8 }, (_, i) => (
              <div key={i} className="flex items-center gap-4 px-4 py-4">
                <span className="h-4 w-20 animate-pulse rounded bg-muted-foreground/15" />
                <span className="h-4 w-16 animate-pulse rounded bg-muted-foreground/15" />
                <span className="hidden h-4 w-28 animate-pulse rounded bg-muted-foreground/15 sm:block" />
                <span className="hidden h-4 w-32 animate-pulse rounded bg-muted-foreground/15 md:block" />
                <span className="ml-auto h-4 w-20 animate-pulse rounded bg-muted-foreground/15" />
                <span className="h-4 w-16 animate-pulse rounded bg-muted-foreground/15" />
              </div>
            ))}
          </div>
        ) : visible.length === 0 ? (
          <div className="min-h-64 p-16 text-center text-sm text-muted-foreground">No sales {search.trim() || paymentFilter !== 'ALL' || statusFilter !== 'ALL' || employeeFilter || dateFrom || dateTo || periodMode === 'shift' ? 'match this view' : 'yet'}.</div>
        ) : (
          <>
          <div className="grid gap-3 p-4 md:hidden">
            {visible.map((order) => {
              const badge = badgeFor(order)
              const owed = Math.max(0, order.total - order.paid)
              return (
                <article key={order.id} className="border bg-background p-3 text-sm shadow-sm" onClick={() => setManageId(order.id)}>
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="font-semibold">{rowLabel(order)}</p>
                      {partOfLabel(order) && <p className="text-[11px] text-muted-foreground">{partOfLabel(order)}</p>}
                      {order.items.some((i) => i.listPrice) && <span className="mt-1 inline-block"><StatusPill tone="warning">Price changed</StatusPill></span>}
                    </div>
                    <StatusPill tone={badge.tone}>{badge.label}</StatusPill>
                  </div>
                  <p className="mt-1.5 text-xs text-muted-foreground">
                    {order.table?.label ?? (isServices ? '' : 'Takeaway')}
                    {order.createdBy && staffNames[order.createdBy] && <span className="ml-1.5 inline-flex items-center gap-1"><LuUserRound className="size-3" /> {staffNames[order.createdBy]}</span>}
                  </p>
                  {order.customer && (
                    <p className="mt-1 text-xs text-muted-foreground">{order.customer.firstName} {order.customer.lastName ?? ''}{order.customer.phone ? ` · ${order.customer.phone}` : ''}</p>
                  )}
                  <p className="mt-1 text-xs text-muted-foreground">{new Date(order.createdAt).toLocaleString('en-KE')} · {order.saleType === 'COMPLIMENTARY' ? (order.complimentaryRecipientName || (order.customer ? `${order.customer.firstName} ${order.customer.lastName ?? ''}`.trim() : 'Complimentary')) : [...new Set(order.payments.map((p) => p.paymentMethod.name))].join(', ') || '—'}</p>
                  <div className="mt-2.5 flex items-center justify-between border-t pt-2">
                    <div>
                      {order.status !== 'CANCELLED' && (
                        <>
                          <span className="block text-xs text-muted-foreground">Paid</span>
                          <span className="font-semibold tabular-nums">{formatKes(order.paid)}</span>
                          {owed > 0.01 && <span className="block text-[11px] font-semibold text-warning">owing {formatKes(owed)}</span>}
                        </>
                      )}
                    </div>
                    <div className="text-right">
                      <span className="block text-xs text-muted-foreground">Total</span>
                      <span className="font-semibold tabular-nums">{formatKes(order.total)}</span>
                    </div>
                  </div>
                  <div className="mt-3 flex justify-end gap-1.5" onClick={(e) => e.stopPropagation()}>
                    {order.status !== 'CANCELLED' && owed > 0.01 && (
                      <ActionButton tone="warning" icon={<LuWallet />} title="Take payment" onClick={() => setManageId(order.id)} />
                    )}
                    <ActionButton tone="neutral" icon={<LuPrinter />} title="View / print receipt" onClick={() => setReceiptOrderId(order.id)} />
                    <ActionButton tone="neutral" icon={<LuReceiptText />} title="Manage / request a return" onClick={() => setManageId(order.id)} />
                    {isSuperAdmin && order.status === 'COMPLETED' && (
                      <ActionButton tone="danger" icon={voidingId === order.id ? <LuLoaderCircle className="animate-spin" /> : <LuBan />} title="Void completed sale" onClick={() => setVoidTarget(order)} />
                    )}
                  </div>
                </article>
              )
            })}
          </div>
          <div className="hidden overflow-x-auto md:block">
            <table className="w-full min-w-[960px] text-left text-sm">
              <thead className="bg-primary text-primary-foreground">
                <tr>
                  <th className={TH}>Order</th>
                  <th className={TH}>{isServices ? 'Served by' : 'Table'}</th>
                  <th className={TH}>Customer</th>
                  <th className={TH}>Date</th>
                  <th className={TH}>Status</th>
                  <th className={cn(TH, 'text-right')}>Paid</th>
                  <th className={cn(TH, 'text-right')}>Total</th>
                  <th className={cn(TH, 'text-right')}>Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {visible.map((order) => {
                  const badge = badgeFor(order)
                  const owed = Math.max(0, order.total - order.paid)
                  return (
                    <tr key={order.id} className="cursor-pointer align-middle transition even:bg-muted/30 hover:bg-muted/60" onClick={() => setManageId(order.id)}>
                      <td className="px-5 py-3.5 font-semibold">{rowLabel(order)}{partOfLabel(order) && <span className="block text-[11px] font-normal text-muted-foreground">{partOfLabel(order)}</span>}{order.items.some((i) => i.listPrice) && <span className="mt-1 block"><StatusPill tone="warning">Price changed</StatusPill></span>}</td>
                      <td className="px-5 py-3.5 text-muted-foreground">
                        {order.table?.label ?? (isServices ? '' : 'Takeaway')}
                        {order.createdBy && staffNames[order.createdBy] && (
                          <span className="mt-0.5 flex items-center gap-1 text-[11px] text-muted-foreground/80"><LuUserRound className="size-3" /> {staffNames[order.createdBy]}</span>
                        )}
                      </td>
                      <td className="px-5 py-3.5 text-muted-foreground">
                        {order.customer ? (
                          <>
                            {order.customer.firstName} {order.customer.lastName ?? ''}
                            {order.customer.phone && <span className="block text-[11px] text-muted-foreground/80">{order.customer.phone}</span>}
                          </>
                        ) : '—'}
                      </td>
                      <td className="whitespace-nowrap px-5 py-3.5 text-muted-foreground">{new Date(order.createdAt).toLocaleString('en-KE')}</td>
                      <td className="px-5 py-3.5">
                        <StatusPill tone={badge.tone}>{badge.label}</StatusPill>
                        <span className="ml-2 text-xs text-muted-foreground">{order.saleType === 'COMPLIMENTARY' ? (order.complimentaryRecipientName || (order.customer ? `${order.customer.firstName} ${order.customer.lastName ?? ''}`.trim() : 'Complimentary')) : [...new Set(order.payments.map((p) => p.paymentMethod.name))].join(', ') || '—'}</span>
                      </td>
                      <td className="px-5 py-3.5 text-right tabular-nums text-muted-foreground">{order.status === 'CANCELLED' ? '—' : <>{formatKes(order.paid)}{owed > 0.01 && <span className="block text-[11px] font-semibold text-warning">owing {formatKes(owed)}</span>}</>}</td>
                      <td className="px-5 py-3.5 text-right font-semibold tabular-nums">{formatKes(order.total)}</td>
                      <td className="px-5 py-3.5">
                        <div className="flex justify-end gap-1.5" onClick={(e) => e.stopPropagation()}>
                          {order.status !== 'CANCELLED' && owed > 0.01 && (
                            <ActionButton tone="warning" icon={<LuWallet />} title="Take payment" onClick={() => setManageId(order.id)} />
                          )}
                          <ActionButton tone="neutral" icon={<LuPrinter />} title="View / print receipt" onClick={() => setReceiptOrderId(order.id)} />
                          <ActionButton tone="neutral" icon={<LuReceiptText />} title="Manage / request a return" onClick={() => setManageId(order.id)} />
                          {isSuperAdmin && order.status === 'COMPLETED' && (
                            <ActionButton tone="danger" icon={voidingId === order.id ? <LuLoaderCircle className="animate-spin" /> : <LuBan />} title="Void completed sale" onClick={() => setVoidTarget(order)} />
                          )}
                        </div>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
          {pageCount > 1 && (
            <div className="flex flex-wrap items-center justify-between gap-3 border-t p-4 text-sm">
              <span className="text-muted-foreground">
                {((page - 1) * PAGE_SIZE + 1).toLocaleString()}–{Math.min(page * PAGE_SIZE, total).toLocaleString()} of {total.toLocaleString()} receipts
              </span>
              <div className="flex items-center gap-2">
                <button type="button" disabled={page <= 1} onClick={() => setPage((p) => p - 1)} className="inline-flex items-center gap-1 border px-3 py-1.5 text-xs font-semibold hover:bg-muted disabled:opacity-40"><LuChevronLeft className="size-3.5" /> Newer</button>
                <span className="text-xs font-semibold tabular-nums">Page {page} of {pageCount}</span>
                <button type="button" disabled={page >= pageCount} onClick={() => setPage((p) => p + 1)} className="inline-flex items-center gap-1 border px-3 py-1.5 text-xs font-semibold hover:bg-muted disabled:opacity-40">Older <LuChevronRight className="size-3.5" /></button>
              </div>
            </div>
          )}
          </>
        )}
      </section>

      {manageId && (
        <OrderSettlementPanel
          orderId={manageId}
          title="Receipt"
          paymentMethods={paymentMethods}
          onClose={() => setManageId(null)}
          onChanged={() => void load()}
        />
      )}

      {receiptOrderId && (
        <ReceiptPreviewModal
          orderId={receiptOrderId}
          profile={profile}
          onClose={() => setReceiptOrderId(null)}
        />
      )}

      {voidTarget && (
        <ReasonModal
          title={`Void completed sale ${rowLabel(voidTarget)}?`}
          tone="danger"
          confirmLabel="Void sale"
          busy={voidingId === voidTarget.id}
          onCancel={() => setVoidTarget(null)}
          onConfirm={(reason) => void voidSale(voidTarget, reason)}
        />
      )}
    </div>
  )
}
