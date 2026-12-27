import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { LuCircleAlert, LuCircleCheck, LuEye, LuLoaderCircle, LuSearch } from 'react-icons/lu'
import SearchModeToggle, { MIN_CODE_LENGTH, type SearchMode } from '@/components/ui/SearchModeToggle'
import { api } from '@/lib/api'
import { useToast } from '@/components/ui/Toast'
import { cn } from '@/lib/utils'
import PageBanner from '@/components/ui/PageBanner'
import ModalShell from '@/components/ui/ModalShell'
import StatusPill, { type PillTone } from '@/components/ui/StatusPill'
import StatCard from '@/components/ui/StatCard'
import ActionButton from '@/components/ui/ActionButton'
import MorningGuestReport from '@/components/reception/MorningGuestReport'
import { ActivityHistoryButton, useCanViewActivity } from '@/components/activity/ActivityHistory'
import { computeFinancialsFromRows } from '@/lib/orderTotals'
import { folioPots, ROOM_POT } from '@/lib/folioAllocation'
import { useAppSelector } from '@/store/hooks'
import type { BizTax } from '@/lib/taxChoices'
import { ReservationStatusLabel, reservationStatusText } from '@/lib/reservationStatus'

const titleCase = (value: string) => value.charAt(0) + value.slice(1).toLowerCase().replaceAll('_', ' ')
const formatKes = (value: number) => `KSh ${value.toLocaleString('en-KE', { maximumFractionDigits: 2 })}`

type ReservationStatus = 'PENDING' | 'CONFIRMED' | 'CHECKED_IN' | 'CHECKED_OUT' | 'CANCELLED' | 'NO_SHOW'
const STATUSES: ReservationStatus[] = ['PENDING', 'CONFIRMED', 'CHECKED_IN', 'CHECKED_OUT', 'CANCELLED', 'NO_SHOW']

type FolioLineItem = {
  id: string
  source: string
  sourceRefId?: string | null
  createdAt: string
  label: string
  amount: string | number
  quantity: number
  taxRate?: string | number | null
  taxMode?: 'INCLUSIVE' | 'EXCLUSIVE' | null
  taxTreatment?: 'STANDARD' | 'ZERO_RATED' | 'EXEMPT' | null
}
type FolioPayment = { id: string; kind: 'DEPOSIT' | 'SETTLEMENT'; paymentMethod: { id: string; name: string }; amount: string | number; reference: string | null; createdAt: string; appliesToLineId?: string | null; appliesToRoom?: boolean }
type Folio = { id: string; folioNo: string; status: 'OPEN' | 'SETTLED'; lineItems: FolioLineItem[]; payments: FolioPayment[]; creditAmount?: string | number; creditReason?: string | null; creditExpectedAt?: string | null; creditOutstanding?: number }
type Guest = { id: string; name: string; idNumber: string | null; addedAt: string }
type Activity = {
  id: string
  action: string
  summary: string
  occurredAt: string
  employee: { id: string; firstName: string; lastName: string } | null
  location: { id: string; name: string } | null
}
type Stay = {
  id: string
  reservationNo: string
  // Reserved (not checked in yet): what the guest still has to pay for the stay as booked,
  // less any deposit. The folio has no room charge until check-in, so its own balance reads 0.
  expectedBalance?: number | null
  checkIn: string
  checkOut: string
  status: ReservationStatus
  source: string
  roomSaleType?: 'PAID' | 'COMPLIMENTARY'
  cancellationReason: string | null
  cancellationNotes: string | null
  customer: { id: string; firstName: string; lastName: string | null; phone: string; customerNo: string }
  room: { number: string; roomType: { name: string } }
  location: { id: string; name: string } | null
  folio: Folio | null
  additionalGuests: Guest[]
  activities: Activity[]
}

// Live mirror of the server's folioTotals (reception.routes.ts): each line is
// its own signed amount (a DISCOUNT line already negative), taxed from its
// own snapshot with the property default as a fallback for lines saved
// before this existed. `charges` (== fin.total) only grows for EXCLUSIVE-tax
// lines — an INCLUSIVE line (the property default) totals exactly as before.
function folioTotals(folio: Folio | null, bizTax: BizTax | null) {
  if (!folio) return { charges: 0, paid: 0, balance: 0, tax: null }
  const fallbackRate = bizTax?.taxRate != null ? Number(bizTax.taxRate) : 16
  const fallbackMode = bizTax?.taxMode ?? 'INCLUSIVE'
  const fallbackTreatment = bizTax?.taxTreatment ?? 'STANDARD'
  const rows = folio.lineItems.map((item) => ({
    sub: Number(item.amount) * item.quantity,
    tax: {
      rate: item.taxRate != null ? Number(item.taxRate) : fallbackRate,
      mode: item.taxMode ?? fallbackMode,
      treatment: item.taxTreatment ?? fallbackTreatment,
    },
  }))
  const fin = computeFinancialsFromRows(rows, 0)
  const paid = folio.payments.reduce((sum, p) => sum + Number(p.amount), 0)
  return { charges: fin.total, paid, balance: fin.total - paid, tax: fin }
}

// A cancelled or no-show stay is closed: its charges stay on the folio for the
// record, but nothing is owed (reports exclude them the same way).
function stayBalance(stay: { status: string; expectedBalance?: number | null }, balance: number) {
  if (stay.status === 'CANCELLED' || stay.status === 'NO_SHOW') return 0
  return isReserved(stay) && stay.expectedBalance != null ? Math.max(0, stay.expectedBalance) : balance
}

const isReserved = (stay: { status: string }) => stay.status === 'PENDING' || stay.status === 'CONFIRMED'

type PaymentFilter = 'OWING' | 'PARTIAL' | 'UNPAID' | 'PAID' | 'COMPLIMENTARY' | 'CREDIT'
const PAYMENT_FILTERS: [PaymentFilter, string][] = [
  ['OWING', 'Owing (part paid + unpaid)'],
  ['PARTIAL', 'Partially paid'],
  ['UNPAID', 'Nothing paid'],
  ['PAID', 'Paid in full'],
  ['COMPLIMENTARY', 'Complimentary'],
  ['CREDIT', 'Checked out on credit'],
]

// Same reading as the Check In list's payment pill: complimentary first, then
// paid / partially paid / nothing paid. A stay checked out on credit owes what's
// left of that credit (repayments aren't folio payments). Cancelled and no-show
// stays owe nothing and have no payment state, so they only show under "All".
function matchesPaymentFilter(stay: Stay, totals: ReturnType<typeof folioTotals>, filter: PaymentFilter) {
  if (stay.status === 'CANCELLED' || stay.status === 'NO_SHOW') return false
  const onCredit = Number(stay.folio?.creditAmount ?? 0) > 0
  const owed = onCredit ? stay.folio?.creditOutstanding ?? 0 : totals.balance
  const paid = totals.paid
  const complimentary = stay.roomSaleType === 'COMPLIMENTARY'
  switch (filter) {
    case 'OWING': return owed > 0.01
    case 'PARTIAL': return !complimentary && paid > 0.01 && owed > 0.01
    case 'UNPAID': return !complimentary && paid <= 0.01 && owed > 0.01
    case 'PAID': return !complimentary && owed <= 0.01 && (paid > 0.01 || onCredit)
    case 'COMPLIMENTARY': return complimentary
    case 'CREDIT': return onCredit && owed > 0.01
  }
}

const STATUS_TONE: Record<ReservationStatus, PillTone> = {
  PENDING: 'warning',
  CONFIRMED: 'warning',
  CHECKED_IN: 'success',
  CHECKED_OUT: 'muted',
  CANCELLED: 'danger',
  NO_SHOW: 'danger',
}

// Which desk received the guest, and who dealt with them — the check-in
// (or, if they never arrived, creation) event.
function deskOf(stay: Stay) {
  const event = stay.activities.find((a) => a.action === 'CHECKED_IN') ?? stay.activities.find((a) => a.action === 'CREATED')
  return { desk: event?.location?.name ?? stay.location?.name ?? null, by: event?.employee ? `${event.employee.firstName} ${event.employee.lastName}` : null }
}

const TH = 'px-5 py-3 text-xs font-bold uppercase tracking-wider'
const TH_SM = 'px-3 py-2 text-[11px] font-bold uppercase tracking-wider'

export default function Stays() {
  const toast = useToast()
  const [stays, setStays] = useState<Stay[]>([])
  const [search, setSearch] = useState('')
  // "code": find the stays a payment code was used on, whatever the status and date filters.
  const [searchMode, setSearchMode] = useState<SearchMode>('text')
  const [statusFilter, setStatusFilter] = useState('')
  const [paymentFilter, setPaymentFilter] = useState<PaymentFilter | ''>('')
  // One day: stays that start on it (the first date of the Stay column).
  const [stayFrom, setStayFrom] = useState('')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [selected, setSelected] = useState<Stay | null>(null)
  const [bizTax, setBizTax] = useState<BizTax | null>(null)

  useEffect(() => {
    api<{ profile: BizTax | null }>('/business-profile').then((r) => setBizTax(r.profile)).catch(() => {})
  }, [])

  const load = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      // Newest check-in date first.
      const query = new URLSearchParams({ sort: 'checkIn' })
      // Until the code is long enough the list stays as filtered, without the text search.
      if (searchMode === 'code' && search.trim().length >= MIN_CODE_LENGTH) {
        query.set('code', search.trim())
      } else {
        if (searchMode === 'text' && search.trim()) query.set('search', search.trim())
        if (statusFilter) query.set('status', statusFilter)
        if (stayFrom) query.set('stayFrom', stayFrom)
      }
      const response = await api<{ reservations: Stay[] }>(`/reception/reservations${query.size ? `?${query}` : ''}`)
      setStays(response.reservations)
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : 'Could not load guest stays'
      setError(message)
      toast.error(message)
    } finally {
      setLoading(false)
    }
  }, [search, searchMode, statusFilter, stayFrom, toast])

  useEffect(() => {
    const timer = window.setTimeout(() => void load(), 250)
    return () => window.clearTimeout(timer)
  }, [load])
  // After a credit payment the list reloads — swap the open stay for its fresh copy.
  useEffect(() => {
    setSelected((current) => (current ? stays.find((s) => s.id === current.id) ?? current : current))
  }, [stays])
  // Every stay is already loaded, so the payment filter works on the list in hand.
  const visibleStays = paymentFilter ? stays.filter((stay) => matchesPaymentFilter(stay, folioTotals(stay.folio, bizTax), paymentFilter)) : stays
  // The cards count the list on screen, so a picked day (or search / filter) narrows them too.
  const stats = visibleStays.reduce((acc, stay) => {
    const totals = folioTotals(stay.folio, bizTax)
    if (stay.status === 'CANCELLED' || stay.status === 'NO_SHOW') { acc.closed += 1; return acc }
    acc.stays += 1
    acc.guests += 1 + stay.additionalGuests.length
    if (matchesPaymentFilter(stay, totals, 'COMPLIMENTARY')) acc.complimentary += 1
    else if (matchesPaymentFilter(stay, totals, 'PAID')) acc.settled += 1
    if (matchesPaymentFilter(stay, totals, 'OWING')) {
      acc.owing += 1
      acc.outstanding += Number(stay.folio?.creditAmount ?? 0) > 0 ? stay.folio?.creditOutstanding ?? 0 : totals.balance
    }
    acc.charges += totals.charges
    acc.collected += totals.paid
    return acc
  }, { stays: 0, guests: 0, settled: 0, owing: 0, outstanding: 0, complimentary: 0, closed: 0, charges: 0, collected: 0 })

  return (
    <div className="dashboard-square mx-auto max-w-7xl px-6 py-6 sm:px-8 sm:py-8 lg:px-10">
      <PageBanner kicker="Reception" title="Guest Stays">
        <MorningGuestReport date={stayFrom || undefined} />
      </PageBanner>

      {error && (
        <div className="mt-5 flex items-center gap-2 border border-destructive/25 bg-destructive/10 p-3 text-sm text-destructive">
          <LuCircleAlert />
          {error}
        </div>
      )}

      {/* Always on screen - a pulsing bar stands in for each number while the list loads, so nothing jumps. */}
      <section className="mt-6 grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-6">
        <StatCard index={4} label="Stays" value={loading ? <StatSkeleton /> : stats.stays} hint={loading ? <StatSkeleton small /> : `${stats.guests} guest${stats.guests === 1 ? '' : 's'}`} />
        <StatCard tone="success" label="Settled" value={loading ? <StatSkeleton /> : stats.settled} hint="Paid in full" />
        <StatCard tone="warn" label="Not settled" value={loading ? <StatSkeleton /> : stats.owing} hint={loading ? <StatSkeleton small /> : `${formatKes(stats.outstanding)} owing`} />
        <StatCard index={2} label="Complimentary" value={loading ? <StatSkeleton /> : stats.complimentary} hint="Free stays" />
        <StatCard tone="danger" label="Cancelled / no-show" value={loading ? <StatSkeleton /> : stats.closed} hint="Not counted above" />
        <StatCard index={6} label="Collected" value={loading ? <StatSkeleton /> : formatKes(stats.collected)} hint={loading ? <StatSkeleton small /> : `of ${formatKes(stats.charges)} charged`} />
      </section>

      <section className="mt-6 overflow-hidden border bg-card shadow-sm">
        <div className="flex flex-col gap-3 border-b p-4 sm:flex-row sm:items-center">
          <div className="border-l-4 border-accent pl-3 sm:mr-auto">
            <h2 className="font-display text-xl font-semibold leading-tight">All stays</h2>
            <p className="text-xs text-muted-foreground">{stayFrom ? `Stays starting ${new Date(`${stayFrom}T12:00:00`).toLocaleDateString('en-KE', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })}.` : 'Active, past, cancelled and no-show — with full folio history.'}</p>
          </div>
          <SearchModeToggle mode={searchMode} onChange={setSearchMode} textLabel="Stay" />
          <label className="relative sm:w-72">
            <LuSearch className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
            <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder={searchMode === 'code' ? 'M-Pesa / card code - any stay, any date' : 'Search guest, reservation no, room…'} className="w-full border bg-background py-2.5 pl-9 pr-3 text-sm outline-none focus:ring-2 focus:ring-ring" />
          </label>
          <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} className="border bg-background px-3 py-2.5 text-sm outline-none focus:ring-2 focus:ring-ring">
            <option value="">All statuses</option>
            {STATUSES.map((s) => <option key={s} value={s}>{reservationStatusText(s)}</option>)}
          </select>
          <select value={paymentFilter} onChange={(e) => setPaymentFilter(e.target.value as PaymentFilter | '')} className="border bg-background px-3 py-2.5 text-sm outline-none focus:ring-2 focus:ring-ring">
            <option value="">All payments</option>
            {PAYMENT_FILTERS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
          <label className="flex items-center gap-1" title="Stays that start on this day">
            <input type="date" value={stayFrom} onChange={(e) => setStayFrom(e.target.value)} aria-label="Stay starts on" className="w-40 border bg-background px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-ring" />
            {stayFrom && <button type="button" onClick={() => setStayFrom('')} className="px-1.5 text-xs font-semibold text-muted-foreground hover:text-foreground">Clear</button>}
          </label>
        </div>

        {loading ? (
          <div className="flex min-h-64 items-center justify-center gap-2 text-sm text-muted-foreground"><LuLoaderCircle className="animate-spin" /> Loading guest stays…</div>
        ) : visibleStays.length === 0 ? (
          <div className="min-h-64 p-16 text-center text-sm text-muted-foreground">No stays match your search.</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[900px] text-left text-sm">
              <thead className="bg-primary text-primary-foreground">
                <tr>
                  <th className={TH}>Guest</th>
                  <th className={TH}>Room</th>
                  <th className={TH}>Stay</th>
                  <th className={TH}>Desk</th>
                  <th className={TH}>Status</th>
                  <th className={cn(TH, 'text-right')}>Balance</th>
                  <th className={cn(TH, 'text-right')}>Action</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {visibleStays.map((stay) => {
                  const totals = folioTotals(stay.folio, bizTax)
                  const balance = stayBalance(stay, totals.balance)
                  const info = deskOf(stay)
                  return (
                    <tr key={stay.id} className="cursor-pointer align-middle transition even:bg-muted/30 hover:bg-muted/60" onClick={() => setSelected(stay)}>
                      <td className="px-5 py-3.5">
                        <p className="font-semibold">{stay.customer.firstName} {stay.customer.lastName ?? ''}</p>
                        <p className="text-xs text-muted-foreground">{stay.reservationNo}</p>
                      </td>
                      <td className="px-5 py-3.5 text-muted-foreground">{stay.room.number} · {stay.room.roomType.name}</td>
                      <td className="whitespace-nowrap px-5 py-3.5 text-xs text-muted-foreground">
                        {new Date(stay.checkIn).toLocaleDateString('en-KE')} – {new Date(stay.checkOut).toLocaleDateString('en-KE')}
                      </td>
                      <td className="px-5 py-3.5">
                        <p className="text-sm font-medium">{info.desk ?? '—'}</p>
                        {info.by && <p className="text-xs text-muted-foreground">by {info.by}</p>}
                      </td>
                      <td className="px-5 py-3.5"><StatusPill tone={STATUS_TONE[stay.status]}><ReservationStatusLabel status={stay.status} /></StatusPill></td>
                      <td className={cn('px-5 py-3.5 text-right font-semibold tabular-nums', balance > 0.005 && 'text-warning')}>
                        {formatKes(balance)}
                        {isReserved(stay) && stay.expectedBalance != null && (
                          <span className="block text-[11px] font-normal text-muted-foreground">{totals.paid > 0.005 ? `${formatKes(totals.paid)} deposit paid` : 'to pay on arrival'}</span>
                        )}
                      </td>
                      <td className="px-5 py-3.5 text-right">
                        <ActionButton tone="neutral" icon={<LuEye />} title="View stay" onClick={() => setSelected(stay)} />
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {selected && <StayDetailModal stay={selected} onClose={() => setSelected(null)} onChanged={() => void load()} />}
    </div>
  )
}

/** Placeholder for a stat card number (or its hint line) while the list loads - same height, so the card doesn't resize. */
function StatSkeleton({ small = false }: { small?: boolean }) {
  return <span className={cn('inline-block animate-pulse rounded bg-black/15 align-middle', small ? 'h-3 w-20' : 'h-7 w-14')} />
}

function SectionTitle({ children }: { children: string }) {
  return <p className="mb-2 border-l-4 border-accent pl-2 text-xs font-bold uppercase tracking-wider text-muted-foreground">{children}</p>
}

function StayDetailModal({ stay, onClose, onChanged }: { stay: Stay; onClose: () => void; onChanged: () => void }) {
  const toast = useToast()
  const canCollectCredit = useAppSelector((s) => s.auth.user?.role?.name === 'Super Admin' || Boolean(s.auth.user?.role?.permissions.includes('CREDIT_COLLECT')))
  const [bizTax, setBizTax] = useState<BizTax | null>(null)
  useEffect(() => {
    api<{ profile: BizTax | null }>('/business-profile').then((r) => setBizTax(r.profile)).catch(() => {})
  }, [])
  const totals = folioTotals(stay.folio, bizTax)
  const balance = stayBalance(stay, totals.balance)
  const reservedQuote = isReserved(stay) && stay.expectedBalance != null
  const info = deskOf(stay)
  const canViewActivity = useCanViewActivity()
  const credit = Number(stay.folio?.creditAmount ?? 0)
  const owing = stay.folio?.creditOutstanding ?? 0
  const [methods, setMethods] = useState<{ id: string; name: string; requiresReference: boolean; code: string }[]>([])
  const [methodId, setMethodId] = useState('')
  const [amount, setAmount] = useState(owing > 0 ? String(owing) : '')
  const [reference, setReference] = useState('')
  const [paying, setPaying] = useState(false)
  // Which charges the payments cover: each charged bill on its own, the room & stay charges together.
  const { pots, potOfLine } = stay.folio
    ? folioPots(stay.folio.lineItems, stay.folio.payments, (line) => (Number(line.amount) < 0 ? -1 : 1) * folioTotals({ ...stay.folio!, lineItems: [{ ...line, amount: Math.abs(Number(line.amount)) }], payments: [] }, bizTax).charges)
    : { pots: [], potOfLine: new Map() }
  // What the credit payment pays for: "" (whatever is owing, oldest first), ROOM_POT, or a charged bill's line.
  const [payFor, setPayFor] = useState('')
  const owingPots = pots.filter((pot) => pot.owing > 0.01)
  const payForPot = pots.find((pot) => pot.key === payFor)
  useEffect(() => {
    if (owing <= 0.01) return
    api<{ methods: { id: string; name: string; requiresReference: boolean; code: string }[] }>('/payment-methods?activeOnly=true')
      .then((r) => {
        const list = r.methods.filter((m) => m.code !== 'ROOM_CHARGE')
        setMethods(list)
        setMethodId((current) => list.some((m) => m.id === current) ? current : '')
      })
      .catch(() => {})
  }, [owing])
  useEffect(() => { setAmount(owing > 0 ? String(owing) : '') }, [owing])
  const method = methods.find((m) => m.id === methodId)

  async function receivePayment(event: FormEvent) {
    event.preventDefault()
    if (!methodId) { toast.error('Choose a payment method'); return }
    if (!(Number(amount) > 0)) return
    if (method?.requiresReference && !reference.trim()) { toast.error(`${method.name} requires a reference number`); return }
    setPaying(true)
    try {
      await api(`/reception/reservations/${stay.id}/folio/credit-payments`, { method: 'POST', body: JSON.stringify({ paymentMethodId: methodId, amount: Number(amount), reference: reference.trim() || undefined, appliesTo: payFor || undefined }) })
      toast.success(payForPot ? `Payment received for ${payForPot.label}.` : 'Payment received.')
      setReference('')
      setPayFor('')
      onChanged()
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : 'Could not record the payment')
    } finally {
      setPaying(false)
    }
  }
  return (
    <ModalShell
      size="lg"
      kicker={stay.folio?.folioNo ?? 'No folio'}
      title={`${stay.customer.firstName} ${stay.customer.lastName ?? ''}`.trim()}
      subtitle={`${stay.reservationNo} · Room ${stay.room.number} · ${stay.room.roomType.name} · ${titleCase(stay.source)}`}
      onClose={onClose}
    >
      {canViewActivity && <div className="flex justify-end border-b px-5 py-2"><ActivityHistoryButton targetType="Reservation" targetId={stay.id} label={stay.reservationNo} /></div>}
      <div className="grid grid-cols-2 border-b bg-card text-sm sm:grid-cols-4">
        {([
          ['Status', <StatusPill key="s" tone={STATUS_TONE[stay.status]}><ReservationStatusLabel status={stay.status} /></StatusPill>],
          ['Check-in', new Date(stay.checkIn).toLocaleDateString('en-KE')],
          ['Check-out', new Date(stay.checkOut).toLocaleDateString('en-KE')],
          ['Desk', info.desk ? `${info.desk}${info.by ? ` · ${info.by}` : ''}` : '—'],
        ] as const).map(([label, value]) => (
          <div key={label} className="border-r px-4 py-3 last:border-r-0">
            <p className="text-[10px] font-bold uppercase tracking-[0.18em] text-muted-foreground">{label}</p>
            <div className="mt-1 text-sm font-semibold">{value}</div>
          </div>
        ))}
      </div>

      <div className="space-y-5 p-5">
        {stay.status === 'CANCELLED' && stay.cancellationReason && (
          <div className="border-2 border-destructive/50 bg-destructive/10 p-3 text-sm text-destructive">
            <p className="font-bold">{titleCase(stay.cancellationReason)}</p>
            {stay.cancellationNotes && <p className="mt-1 text-xs">{stay.cancellationNotes}</p>}
          </div>
        )}

        {stay.folio && (
          <>
            <div>
              <SectionTitle>Charges</SectionTitle>
              <div className="overflow-hidden border">
                <table className="w-full text-left text-sm">
                  <thead className="bg-primary text-primary-foreground">
                    <tr><th className={TH_SM}>Charge</th><th className={TH_SM}>Qty</th><th className={cn(TH_SM, 'text-right')}>Amount</th></tr>
                  </thead>
                  <tbody className="divide-y">
                    {stay.folio.lineItems.map((item) => (
                      <tr key={item.id} className="even:bg-muted/30">
                        <td className="px-3 py-2">{item.label}</td>
                        <td className="px-3 py-2">{item.quantity}</td>
                        <td className="px-3 py-2 text-right tabular-nums">
                          {formatKes(Number(item.amount) * item.quantity)}
                          {(() => {
                            const pot = potOfLine.get(item.id)
                            if (!pot || pot.total <= 0.01) return null
                            if (pot.owing <= 0.01) return <span title={pot.key === ROOM_POT ? 'Room & stay charges paid' : 'This bill is paid'} className="ml-2 inline-flex items-center gap-1 text-xs font-semibold text-success"><LuCircleCheck className="size-4" /> Paid</span>
                            if (pot.key !== ROOM_POT && pot.paid > 0.01) return <span className="ml-2 text-xs font-semibold text-warning">{formatKes(pot.paid)} paid</span>
                            return null
                          })()}
                        </td>
                      </tr>
                    ))}
                    {stay.folio.lineItems.length === 0 && <tr><td colSpan={3} className="px-3 py-4 text-center text-xs text-muted-foreground">No charges.</td></tr>}
                  </tbody>
                </table>
              </div>
            </div>
            {stay.folio.payments.length > 0 && (
              <div>
                <SectionTitle>Payments</SectionTitle>
                <div className="overflow-hidden border">
                  <table className="w-full text-left text-sm">
                    <thead className="bg-primary text-primary-foreground">
                      <tr><th className={TH_SM}>Payment</th><th className={TH_SM}>Method</th><th className={cn(TH_SM, 'text-right')}>Amount</th></tr>
                    </thead>
                    <tbody className="divide-y">
                      {stay.folio.payments.map((p) => (
                        <tr key={p.id} className="even:bg-muted/30">
                          <td className="px-3 py-2">{titleCase(p.kind)}</td>
                          <td className="px-3 py-2">{p.paymentMethod.name}{p.reference ? ` · ${p.reference}` : ''}</td>
                          <td className="px-3 py-2 text-right tabular-nums">{formatKes(Number(p.amount))}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
            {credit > 0 && (
              <div className={cn('space-y-3 border-2 p-3', owing > 0.01 ? 'border-warning/60 bg-warning/5' : 'border-success/50 bg-success/5')}>
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <p className={cn('text-xs font-bold uppercase tracking-wider', owing > 0.01 ? 'text-warning' : 'text-success')}>{owing > 0.01 ? 'Checked out on credit' : 'Credit paid in full'}</p>
                    <p className="mt-1 text-sm">{formatKes(credit)} was left owing{stay.folio?.creditExpectedAt ? `, expected by ${new Date(stay.folio.creditExpectedAt).toLocaleDateString('en-KE')}` : ''}.</p>
                    {stay.folio?.creditReason && <p className="text-xs text-muted-foreground">Reason: {stay.folio.creditReason}</p>}
                  </div>
                  {owing > 0.01 && <p className="text-right text-lg font-bold tabular-nums text-warning">{formatKes(owing)}<span className="block text-[11px] font-normal text-muted-foreground">still owing</span></p>}
                </div>
                {owing > 0.01 && !canCollectCredit && <p className="text-xs font-semibold text-warning">Only an accountant or manager can clear debts - ask them to record this payment.</p>}
                {owing > 0.01 && canCollectCredit && owingPots.length > 1 && (
                  <label className="block text-xs font-semibold text-muted-foreground">
                    Pays for
                    <select className="input mt-1" value={payFor} onChange={(e) => { const key = e.target.value; setPayFor(key); const pot = pots.find((x) => x.key === key); setAmount(String(pot ? Math.min(pot.owing, owing) : owing)) }}>
                      <option value="">Whatever is owing (oldest charges first)</option>
                      {owingPots.map((pot) => <option key={pot.key} value={pot.key}>{pot.label} — {formatKes(pot.owing)} owing</option>)}
                    </select>
                  </label>
                )}
                {owing > 0.01 && canCollectCredit && (
                  <form onSubmit={receivePayment} className="grid gap-2 sm:grid-cols-[1fr_9rem_1fr_auto]">
                    <select className="input" value={methodId} onChange={(e) => setMethodId(e.target.value)}>
                      <option value="">Choose payment method</option>
                      {methods.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
                    </select>
                    <input type="number" min="0" step="0.01" max={owing} className="input" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="Amount" />
                    <input className="input" value={reference} onChange={(e) => setReference(e.target.value)} placeholder={method?.requiresReference ? 'Reference *' : 'Reference (optional)'} />
                    <button disabled={paying || !methodId || !(Number(amount) > 0)} className="inline-flex items-center justify-center gap-2 rounded-sm bg-success px-4 py-2 text-sm font-semibold text-white disabled:opacity-60">{paying && <LuLoaderCircle className="animate-spin" />} Receive payment</button>
                  </form>
                )}
              </div>
            )}
            <div className="grid grid-cols-3 gap-3">
              {([
                // Reserved: the stay as booked (charged at check-in), the deposit, and what's left to pay.
                [reservedQuote ? 'Expected cost' : 'Charges', formatKes(reservedQuote ? (stay.expectedBalance ?? 0) + totals.paid : totals.charges), 'bg-secondary'],
                [reservedQuote ? 'Deposit paid' : 'Paid', formatKes(totals.paid), 'bg-success'],
                [reservedQuote ? 'To pay' : 'Balance', formatKes(balance), balance > 0.005 ? 'bg-warning' : 'bg-muted-foreground'],
              ] as const).map(([label, value, bar]) => (
                <div key={label} className="flex border bg-card">
                  <span className={cn('w-1.5 shrink-0', bar)} />
                  <div className="min-w-0 flex-1 p-3">
                    <p className="text-[10px] font-bold uppercase tracking-[0.18em] text-muted-foreground">{label}</p>
                    <p className="mt-1 truncate text-lg font-bold tabular-nums leading-tight">{value}</p>
                  </div>
                </div>
              ))}
            </div>
            {totals.tax && totals.tax.taxAmount > 0.005 && (
              <p className="text-xs text-muted-foreground">
                Includes {formatKes(totals.tax.taxAmount)} tax on {formatKes(totals.tax.net)} net
                {totals.tax.taxLines.length > 1 ? ` (${totals.tax.taxLines.map((l) => l.label).join(', ')})` : ` (${totals.tax.taxLines[0]?.label})`}
              </p>
            )}
          </>
        )}

        {stay.additionalGuests.length > 0 && (
          <div>
            <SectionTitle>Additional guests</SectionTitle>
            <div className="divide-y border">
              {stay.additionalGuests.map((g) => (
                <div key={g.id} className="flex items-center justify-between gap-3 px-3 py-2.5 text-sm even:bg-muted/30">
                  <span>{g.name}{g.idNumber ? ` · ${g.idNumber}` : ''}</span>
                  <span className="text-xs text-muted-foreground">{new Date(g.addedAt).toLocaleDateString('en-KE')}</span>
                </div>
              ))}
            </div>
          </div>
        )}

        {stay.activities.length > 0 && (
          <div>
            <SectionTitle>Activity</SectionTitle>
            <div className="divide-y border">
              {stay.activities.map((a) => (
                <div key={a.id} className="flex items-start justify-between gap-3 px-3 py-2.5 text-sm even:bg-muted/30">
                  <div>
                    <p>{a.summary}</p>
                    <p className="text-xs text-muted-foreground">{a.location ? a.location.name : 'Location unknown'}</p>
                  </div>
                  <span className="shrink-0 text-xs text-muted-foreground">{new Date(a.occurredAt).toLocaleString('en-KE')}</span>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </ModalShell>
  )
}
