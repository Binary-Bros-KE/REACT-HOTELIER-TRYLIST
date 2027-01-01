import { useEffect, useState, type ReactNode } from 'react'
import { LuLoaderCircle, LuX } from 'react-icons/lu'
import { api } from '@/lib/api'
import { cn } from '@/lib/utils'
import { useToast } from '@/components/ui/Toast'
import Avatar from '@/components/ui/Avatar'
import { useAppSelector } from '@/store/hooks'
import PrintReportButton from '@/components/documents/PrintReportButton'
import type { ReportDocData } from '@/components/documents/pdf'

export type ShiftSession = {
  id: string
  status: 'REQUESTED_START' | 'ACTIVE' | 'REQUESTED_END' | 'ENDED' | 'REJECTED_START' | 'REJECTED_END'
  requestedStartAt: string
  approvedStartAt: string | null
  requestedEndAt: string | null
  approvedEndAt: string | null
  rejectionReason: string | null
  cashVariance: number | string | null
  varianceNote?: string | null
  reviewedAt?: string | null
  reviewReason?: string | null
  employee: { id: string; firstName: string; lastName: string; jobTitle: string; supervisorId: string | null; isSupervisor: boolean; defaultLocation: { id: string; name: string } | null }
}

export type CategoryRow = { id: string; label: string; detail: string | null; createdAt: string; total: number }
// One room stay (folio), not one folio line - see the backend's roomStays.
export type RoomStayRow = {
  id: string
  reservationNo: string
  guestName: string
  roomNumber: string
  checkIn: string
  checkOut: string
  nights: number
  complimentary: boolean
  soldThisShift: number
  discount?: number
  stayCharges: number
  paid: number
  owing: number
}

const shortDay = (iso: string) => new Date(iso).toLocaleDateString('en-KE', { day: '2-digit', month: 'short' })
export type CategorySummary = { total: number; count: number }
// complimentaryValue: an item given away on a complimentary order - total is 0, this is its menu value.
export type ItemSummary = { name: string; quantity: number; total: number; complimentaryValue?: number }
const itemTotal = (r: ItemSummary) => (r.complimentaryValue ? `KSh 0 (value ${formatKes(r.complimentaryValue)})` : formatKes(r.total))
// Complimentary is neither a sale nor a payment, so it sits under the methods, apart.
const givenFreeLabel = 'Complimentary - given free, not part of sales'

export type ShiftSummary = {
  from: string
  to: string
  hours: number
  totalSales: number
  totalPaid: number
  complimentaryTotal: number
  complimentaryCount: number
  // Room discounts this person gave in the shift: sales are at the full price, these come off.
  roomDiscountTotal?: number
  roomDiscounts?: { id: string; reservationNo: string; guestName: string; roomNumber: string; label: string; reason: string | null; createdAt: string; amount: number }[]
  creditSales: number
  pendingOrders: number
  pendingHousekeepingTasks: number
  byPaymentMethod: { name: string; total: number; count: number }[]
  byCategory?: { rooms: CategorySummary; food: CategorySummary; products: CategorySummary; services: CategorySummary; memberships: CategorySummary }
  categorizedItems?: { food: ItemSummary[]; products: ItemSummary[]; services: ItemSummary[] }
  categorizedSales?: { rooms: RoomStayRow[]; food: CategoryRow[]; products: CategoryRow[]; services: CategoryRow[]; memberships: CategoryRow[] }
  transactions: {
    id: string
    transactionNo: string
    direction: 'IN' | 'OUT'
    source: string
    amount: number
    paymentMethod: string | null
    reference: string | null
    description: string | null
    createdAt: string
  }[]
  sales: {
    id: string
    kind?: 'POS_ORDER' | 'FOLIO'
    orderNumber?: number
    status?: string
    paymentStatus?: string
    saleType?: 'SALE' | 'COMPLIMENTARY'
    complimentaryRecipientName?: string | null
    label?: string
    source?: string
    reservationNo?: string
    folioNo?: string
    roomNumber?: string
    guestName?: string
    createdAt: string
    total: number
    paid: number
  }[]
}

export const formatKes = (value: number) => `KSh ${value.toLocaleString('en-KE', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`
const titleCase = (value: string) => value.charAt(0) + value.slice(1).toLowerCase().replaceAll('_', ' ')

// Every employee's summary adapts to whatever they actually did this shift —
// a receptionist who also books gym memberships and sells on the Products
// POS sees Rooms, Memberships and Products all show up here, same as anyone
// else who touched those, regardless of which location they're assigned to.
const CATEGORY_LABEL: Record<'rooms' | 'food' | 'products' | 'services' | 'memberships', string> = {
  rooms: 'Rooms', food: 'Food', products: 'Products', services: 'Services', memberships: 'Memberships',
}
const CATEGORY_BAR: Record<'rooms' | 'food' | 'products' | 'services' | 'memberships', string> = {
  rooms: 'bg-secondary', food: 'bg-accent', products: 'bg-success', services: 'bg-warning', memberships: 'bg-primary',
}

export type ShiftDecision = { cashVariance?: number; varianceNote?: string }

function buildShiftReportDoc(session: ShiftSession, summary: ShiftSummary): ReportDocData {
  const name = `${session.employee.firstName} ${session.employee.lastName}`
  const transactionsNet = summary.transactions.reduce((sum, t) => sum + (t.direction === 'IN' ? t.amount : -t.amount), 0)
  const rejected = session.status === 'REJECTED_START' || session.status === 'REJECTED_END'
  const statusLabel = rejected ? 'Rejected' : session.status === 'ENDED' ? 'Cleared' : session.status === 'REQUESTED_END' ? 'Awaiting review' : session.status === 'ACTIVE' ? 'In progress' : 'Pending'
  const variance = session.cashVariance != null ? Number(session.cashVariance) : 0
  const categories = (['rooms', 'food', 'products', 'services', 'memberships'] as const)
    .map((key) => ({ key, label: CATEGORY_LABEL[key], summary: summary.byCategory?.[key] }))
    .filter((c) => c.summary && c.summary.count > 0)
  const items = summary.categorizedItems
  const time = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  const lines = (count: number) => `${count} line${count === 1 ? '' : 's'}`
  const itemSection = (title: string, rows: ItemSummary[] | undefined) => ({
    title,
    columns: [{ label: 'Item' }, { label: 'Qty', align: 'right' as const }, { label: 'Total', align: 'right' as const }],
    rows: (rows ?? []).map((r) => [r.name, r.quantity, itemTotal(r)]),
  })
  const sections: ReportDocData['sections'] = []
  for (const c of categories) {
    if (c.key === 'rooms') {
      sections.push({
        title: 'Rooms',
        note: 'One row per stay. Charges, paid and owing cover the whole stay, not just what was rung up this shift.',
        columns: [
          { label: 'Guest' }, { label: 'Room' }, { label: 'Check-in' }, { label: 'Check-out' }, { label: 'Nights', align: 'right' as const },
          { label: 'Type' }, { label: 'Sold', align: 'right' as const }, { label: 'Discount', align: 'right' as const }, { label: 'Charges', align: 'right' as const }, { label: 'Paid', align: 'right' as const }, { label: 'Owing', align: 'right' as const },
        ],
        rows: (summary.categorizedSales?.rooms ?? []).map((r) => [
          r.guestName, r.roomNumber, shortDay(r.checkIn), shortDay(r.checkOut), r.nights,
          r.complimentary ? 'Complimentary' : 'Paid', formatKes(r.soldThisShift), (r.discount ?? 0) > 0.01 ? `-${formatKes(r.discount!)}` : '-', formatKes(r.stayCharges), formatKes(r.paid), formatKes(r.owing),
        ]),
      })
    } else if (c.key === 'food') {
      sections.push(itemSection(`Food sold (${lines(c.summary!.count)})`, items?.food))
    } else if (c.key === 'products') {
      sections.push(itemSection(`Products sold (${lines(c.summary!.count)})`, items?.products))
    } else if (c.key === 'services') {
      sections.push(itemSection(`Services sold (${lines(c.summary!.count)})`, items?.services))
    } else {
      sections.push({
        title: 'Memberships',
        columns: [{ label: 'Item' }, { label: 'Detail' }, { label: 'Time' }, { label: 'Total', align: 'right' as const }],
        rows: (summary.categorizedSales?.memberships ?? []).map((r) => [r.label, r.detail ?? '-', time(r.createdAt), formatKes(r.total)]),
      })
    }
  }
  return {
    reportTitle: `Shift Summary - ${name}`,
    kicker: session.employee.jobTitle || 'Employee',
    rangeLabel: `${summary.from ? new Date(summary.from).toLocaleString('en-KE', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) : '-'} to ${summary.to ? new Date(summary.to).toLocaleString('en-KE', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) : '-'} (${summary.hours.toFixed(2)}h)`,
    generatedAt: new Date().toISOString(),
    cards: [
      { label: 'Status', value: statusLabel, hint: rejected ? (session.rejectionReason ?? undefined) : undefined },
      ...(Math.abs(variance) > 0.005 ? [{ label: 'Cash variance', value: `${variance > 0 ? 'Over' : 'Short'} ${formatKes(Math.abs(variance))}`, hint: session.varianceNote ?? undefined }] : []),
      { label: 'Sales', value: formatKes(summary.totalSales), hint: `${summary.sales.length} sale(s)` },
      { label: 'Transactions', value: formatKes(transactionsNet), hint: `${summary.transactions.length} transaction(s)` },
      { label: 'Collected', value: formatKes(summary.totalPaid) },
      { label: 'Credit', value: formatKes(summary.creditSales) },
      { label: 'Complimentary', value: formatKes(summary.complimentaryTotal) },
      ...((summary.roomDiscountTotal ?? 0) > 0.01 ? [{ label: 'Room discounts', value: `-${formatKes(summary.roomDiscountTotal!)}`, hint: `${summary.roomDiscounts?.length ?? 0} given` }] : []),
      ...categories.map((c) => ({ label: c.label, value: formatKes(c.summary!.total), hint: c.key === 'rooms' ? `${c.summary!.count} stay(s)` : `${c.summary!.count} sale(s)` })),
    ],
    sections: [
      ...sections,
      ...(summary.roomDiscounts?.length ? [{
        title: 'Room discounts given',
        note: 'Sales count rooms at the full price; these came off what the guests paid.',
        columns: [{ label: 'Guest' }, { label: 'Room' }, { label: 'Booking' }, { label: 'Reason' }, { label: 'Time' }, { label: 'Amount', align: 'right' as const }],
        rows: summary.roomDiscounts.map((d) => [d.guestName, d.roomNumber, d.reservationNo, d.reason || '-', time(d.createdAt), d.amount > 0 ? `-${formatKes(d.amount)}` : `+${formatKes(-d.amount)} (undone)`]),
      }] : []),
      {
        title: 'Sales',
        columns: [{ label: 'Sale' }, { label: 'Status' }, { label: 'Time' }, { label: 'Total', align: 'right' as const }],
        rows: summary.sales.map((s) => {
          if (s.kind === 'FOLIO') {
            return [`${s.label ?? 'Room charge'} - Room ${s.roomNumber ?? ''} (${s.guestName ?? ''})`, titleCase(s.source ?? 'FOLIO'), time(s.createdAt), formatKes(s.total)]
          }
          const status = s.saleType === 'COMPLIMENTARY' ? `Complimentary${s.complimentaryRecipientName ? ` - ${s.complimentaryRecipientName}` : ''}` : (s.paymentStatus ?? '-')
          return [`Order #${s.orderNumber}`, status, time(s.createdAt), formatKes(s.total)]
        }),
      },
      {
        title: 'Sales by Payment Method',
        columns: [{ label: 'Method' }, { label: 'Count', align: 'right' as const }, { label: 'Total', align: 'right' as const }],
        rows: [
          ...summary.byPaymentMethod.map((m) => [m.name, m.count, formatKes(m.total)]),
          ...(summary.complimentaryTotal > 0.01 ? [[givenFreeLabel, summary.complimentaryCount, formatKes(summary.complimentaryTotal)]] : []),
        ],
      },
      {
        title: 'Transactions',
        columns: [{ label: 'Reference' }, { label: 'Method' }, { label: 'Time' }, { label: 'Amount', align: 'right' as const }],
        rows: summary.transactions.map((t) => [t.reference || t.transactionNo, t.paymentMethod ?? t.source, time(t.createdAt), `${t.direction === 'IN' ? '+' : '-'}${formatKes(t.amount)}`]),
      },
    ],
  }
}

// Super Admin implicitly holds every permission server-side; mirror that here
// so the controls show even before a tenant's role rows list the newer ones.
function useCan(permission: string) {
  const role = useAppSelector((s) => s.auth.user?.role)
  return role?.name === 'Super Admin' || Boolean(role?.permissions.includes(permission))
}

const nairobiMonth = (iso: string) => new Date(new Date(iso).getTime() + 3 * 3600_000).toISOString().slice(0, 7)

/**
 * The one "what did this employee do on this shift" modal — sales,
 * transactions, hours, payment-method breakdown. Used both for a live
 * end-shift handover review (approval mode: cash-variance input + Approve/
 * Reject) and for read-only browsing of past shifts (Dashboard's recent-
 * shifts list, Attendance's employee report) — same data, same layout,
 * wherever it's opened from.
 */
export default function ShiftSummaryModal({
  session, summary, approval, busyKey, readOnly, onClose, onApprove, onReject, onChanged,
}: {
  title: string
  session: ShiftSession
  summary: ShiftSummary
  approval?: boolean
  busyKey?: string
  /** No real ShiftSession backs this data (e.g. a Sales Report employee
   * breakdown spanning a business day, possibly several shifts, or none) —
   * suppress the review/payroll panels, which edit a specific shift row. */
  readOnly?: boolean
  onClose: () => void
  onApprove?: (decision: ShiftDecision) => void
  onReject?: (decision: ShiftDecision) => void
  /** Called after a review/payroll edit so the parent can refresh its lists. */
  onChanged?: () => void
}) {
  const canReview = useCan('SHIFT_REVIEW')
  const canSalary = useCan('SALARY_MANAGE')
  // The modal edits its own copy after a review so it reflects the change
  // immediately, without waiting on the parent to reload.
  const [live, setLive] = useState(session)
  useEffect(() => setLive(session), [session])
  const [somethingOff, setSomethingOff] = useState(false)
  const [cashInput, setCashInput] = useState('')
  const [noteInput, setNoteInput] = useState('')
  const cashBucket = summary.byPaymentMethod.find((m) => m.name.toLowerCase() === 'cash')
  const parsedVariance = somethingOff && cashInput.trim() !== '' ? Number(cashInput) : undefined
  const decision: ShiftDecision = somethingOff ? { cashVariance: parsedVariance, varianceNote: noteInput.trim() || undefined } : {}
  const flaggedMissingInfo = somethingOff && (!parsedVariance || Math.abs(parsedVariance) < 0.005 || !noteInput.trim())
  const decidedVariance = !approval && live.cashVariance != null ? Number(live.cashVariance) : null
  const decided = live.status === 'ENDED' || live.status === 'REJECTED_END'
  // Everything in the Transactions table below, money in minus money out — set
  // beside Sales so a missing or extra transaction stands out at a glance.
  const transactionsNet = summary.transactions.reduce((sum, t) => sum + (t.direction === 'IN' ? t.amount : -t.amount), 0)

  const rejected = live.status === 'REJECTED_START' || live.status === 'REJECTED_END'
  const statusLabel = rejected ? 'Rejected' : live.status === 'ENDED' ? 'Cleared' : live.status === 'REQUESTED_END' ? 'Awaiting review' : live.status === 'ACTIVE' ? 'In progress' : 'Pending'
  const statusTone = rejected ? 'bg-destructive text-white' : live.status === 'ENDED' ? 'bg-success text-white' : 'bg-accent text-accent-foreground'

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/60 px-4 py-8">
      <div className="w-full max-w-4xl border-2 border-foreground/25 bg-card shadow-[8px_8px_0_0_rgba(0,0,0,0.25)]">
        <div className="flex items-start justify-between gap-4 border-b-4 border-accent bg-muted/60 px-5 py-4">
          <div className="flex min-w-0 items-center gap-4">
            <Avatar size="lg" />
            <div className="min-w-0">
              <p className="text-[11px] font-bold uppercase tracking-[0.2em] text-secondary">Shift handover</p>
              <h2 className="mt-0.5 truncate font-display text-2xl font-semibold leading-tight">{session.employee.firstName} {session.employee.lastName}</h2>
              <p className="text-sm text-muted-foreground">{session.employee.jobTitle || 'Employee'}</p>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <PrintReportButton data={buildShiftReportDoc(session, summary)} />
            <button onClick={onClose} className="flex shrink-0 items-center gap-1.5 bg-black px-3 py-1.5 text-xs font-bold uppercase tracking-wider text-white transition hover:bg-black/80"><LuX className="size-4" /> Close</button>
          </div>
        </div>

        <div className="grid grid-cols-2 border-b bg-card text-sm sm:grid-cols-4">
          <MetaCell label="Status"><span className={cn('inline-block px-2 py-0.5 text-[11px] font-bold uppercase tracking-wider', statusTone)}>{statusLabel}</span></MetaCell>
          <MetaCell label="Started">{summary.from ? new Date(summary.from).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—'}</MetaCell>
          <MetaCell label={live.status === 'ACTIVE' ? 'Now' : 'Ended'}>{summary.to ? new Date(summary.to).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—'}</MetaCell>
          <MetaCell label="Duration"><span className="font-mono font-bold tabular-nums">{summary.hours.toFixed(2)} h</span></MetaCell>
        </div>

        <div className="space-y-5 p-5">
          {rejected && (
            <div className="border-2 border-destructive/50 bg-destructive/10 p-3">
              <p className="text-xs font-bold uppercase tracking-wider text-destructive">Rejected</p>
              <p className="mt-1 text-sm">{live.rejectionReason || <span className="italic text-muted-foreground">No reason given</span>}</p>
            </div>
          )}
          {decidedVariance != null && Math.abs(decidedVariance) > 0.005 && (
            <div className={cn('border-2 p-3 text-sm font-bold', decidedVariance > 0 ? 'border-success/50 bg-success/10 text-success' : 'border-destructive/50 bg-destructive/10 text-destructive')}>
              Cash {decidedVariance > 0 ? 'over' : 'short'} by {formatKes(Math.abs(decidedVariance))}
              {live.varianceNote && <p className="mt-1 text-sm font-normal text-foreground">{live.varianceNote}</p>}
            </div>
          )}
          {live.reviewedAt && (
            <p className="text-xs text-muted-foreground">Outcome edited {new Date(live.reviewedAt).toLocaleString('en-KE')}{live.reviewReason ? ' — ' + live.reviewReason : ''}</p>
          )}

          <div className={cn('grid grid-cols-2 gap-3', (summary.roomDiscountTotal ?? 0) > 0.01 ? 'lg:grid-cols-6' : 'lg:grid-cols-5')}>
            <ShiftMiniStat label="Sales" value={formatKes(summary.totalSales)} hint={`${summary.sales.length} sale${summary.sales.length === 1 ? '' : 's'}`} bar="bg-secondary" />
            <ShiftMiniStat label="Transactions" value={formatKes(transactionsNet)} hint={`${summary.transactions.length} transaction${summary.transactions.length === 1 ? '' : 's'}`} bar="bg-secondary" />
            <ShiftMiniStat label="Collected" value={formatKes(summary.totalPaid)} bar="bg-success" />
            <ShiftMiniStat label="Credit" value={formatKes(summary.creditSales)} bar="bg-warning" />
            <ShiftMiniStat label="Complimentary" value={formatKes(summary.complimentaryTotal)} bar="bg-accent" />
            {(summary.roomDiscountTotal ?? 0) > 0.01 && <ShiftMiniStat label="Room discounts" value={`-${formatKes(summary.roomDiscountTotal!)}`} hint={`${summary.roomDiscounts?.length ?? 0} given`} bar="bg-destructive" />}
          </div>

          {summary.byCategory && summary.categorizedSales && (() => {
            const categories = (['rooms', 'food', 'products', 'services', 'memberships'] as const)
              .map((key) => ({ key, label: CATEGORY_LABEL[key], summary: summary.byCategory![key], rows: summary.categorizedSales![key] }))
              .filter((c) => c.summary.count > 0)
            if (categories.length === 0) return null
            return (
              <div className="space-y-5">
                <div>
                  <p className="text-xs font-bold uppercase tracking-wider text-muted-foreground">What they did this shift</p>
                  <div className="mt-2 grid grid-cols-2 gap-3 lg:grid-cols-5">
                    {categories.map((c) => <ShiftMiniStat key={c.key} label={c.label} value={formatKes(c.summary.total)} hint={c.key === 'rooms' ? `${c.summary.count} stay${c.summary.count === 1 ? '' : 's'}` : `${c.summary.count} sale${c.summary.count === 1 ? '' : 's'}`} bar={CATEGORY_BAR[c.key]} />)}
                  </div>
                </div>
                {categories.map((c) => c.key === 'rooms' ? (
                  <ShiftSummaryTable key={c.key} title="Rooms" empty="" columns={['Guest / room', 'Stay', 'Nights', 'Type', 'Sold this shift', 'Discount', 'Charges', 'Paid', 'Owing']} right={[4, 5, 6, 7, 8]}>
                    {(c.rows as RoomStayRow[]).map((r) => (
                      <tr key={r.id}>
                        <td className="px-3 py-2"><p className="font-semibold">{r.guestName}</p><p className="text-[11px] text-muted-foreground">Room {r.roomNumber}</p></td>
                        <td className="px-3 py-2 text-xs tabular-nums">{shortDay(r.checkIn)} → {shortDay(r.checkOut)}</td>
                        <td className="px-3 py-2 tabular-nums">{r.nights}</td>
                        <td className="px-3 py-2">{r.complimentary ? <span className="border border-accent px-1.5 py-0.5 text-[11px] font-bold uppercase text-accent-foreground">Complimentary</span> : <span className="border border-success/50 px-1.5 py-0.5 text-[11px] font-bold uppercase text-success">Paid</span>}</td>
                        <td className="px-3 py-2 text-right tabular-nums">{formatKes(r.soldThisShift)}</td>
                        <td className={cn('px-3 py-2 text-right tabular-nums', (r.discount ?? 0) > 0.01 && 'text-destructive')}>{(r.discount ?? 0) > 0.01 ? `-${formatKes(r.discount!)}` : '—'}</td>
                        <td className="px-3 py-2 text-right tabular-nums">{formatKes(r.stayCharges)}</td>
                        <td className="px-3 py-2 text-right tabular-nums">{formatKes(r.paid)}</td>
                        <td className={cn('px-3 py-2 text-right font-bold tabular-nums', r.owing > 0.01 && 'text-warning')}>{formatKes(r.owing)}</td>
                      </tr>
                    ))}
                  </ShiftSummaryTable>
                ) : c.key === 'memberships' ? (
                  <ShiftSummaryTable key={c.key} title={c.label} empty="" columns={['Item', 'Detail', 'Time', 'Total']} right={[3]}>
                    {(c.rows as CategoryRow[]).map((r) => (
                      <tr key={r.id}>
                        <td className="px-3 py-2 font-semibold">{r.label}</td>
                        <td className="px-3 py-2 text-muted-foreground">{r.detail ?? '—'}</td>
                        <td className="px-3 py-2 tabular-nums">{new Date(r.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</td>
                        <td className="px-3 py-2 text-right font-bold tabular-nums">{formatKes(r.total)}</td>
                      </tr>
                    ))}
                  </ShiftSummaryTable>
                ) : (
                  <ShiftSummaryTable key={c.key} title={`${c.label} sold`} empty="" columns={['Item', 'Qty', 'Total']} right={[1, 2]}>
                    {(summary.categorizedItems?.[c.key] ?? []).map((r) => (
                      <tr key={r.name}>
                        <td className="px-3 py-2 font-semibold">{r.name}</td>
                        <td className="px-3 py-2 text-right tabular-nums">{r.quantity}</td>
                        <td className={cn('px-3 py-2 text-right tabular-nums', r.complimentaryValue ? 'text-muted-foreground' : 'font-bold')}>{itemTotal(r)}</td>
                      </tr>
                    ))}
                  </ShiftSummaryTable>
                ))}
              </div>
            )
          })()}

          {(summary.roomDiscounts?.length ?? 0) > 0 && (
            <ShiftSummaryTable title="Room discounts given" empty="" columns={['Guest / room', 'Booking', 'Reason', 'Time', 'Amount']} right={[4]}>
              {summary.roomDiscounts!.map((d) => (
                <tr key={d.id}>
                  <td className="px-3 py-2"><p className="font-semibold">{d.guestName}</p><p className="text-[11px] text-muted-foreground">Room {d.roomNumber}</p></td>
                  <td className="px-3 py-2 tabular-nums">{d.reservationNo}</td>
                  <td className="px-3 py-2 text-muted-foreground">{d.reason || '—'}</td>
                  <td className="px-3 py-2 tabular-nums">{new Date(d.createdAt).toLocaleString('en-KE', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })}</td>
                  <td className={cn('px-3 py-2 text-right font-bold tabular-nums', d.amount > 0 ? 'text-destructive' : 'text-success')}>{d.amount > 0 ? `-${formatKes(d.amount)}` : `+${formatKes(-d.amount)} (undone)`}</td>
                </tr>
              ))}
            </ShiftSummaryTable>
          )}
          <ShiftSummaryTable title="Sales by payment method" empty="No payments collected." columns={['Method', 'Count', 'Total']} right={[1, 2]}>
            {[
              ...summary.byPaymentMethod.map((m) => <tr key={m.name}><td className="px-3 py-2 font-medium">{m.name}</td><td className="px-3 py-2 text-right tabular-nums">{m.count}</td><td className="px-3 py-2 text-right font-bold tabular-nums">{formatKes(m.total)}</td></tr>),
              ...(summary.complimentaryTotal > 0.01 ? [<tr key="given-free" className="border-t-2 border-foreground/20 text-muted-foreground"><td className="px-3 py-2 italic">{givenFreeLabel}</td><td className="px-3 py-2 text-right tabular-nums">{summary.complimentaryCount}</td><td className="px-3 py-2 text-right tabular-nums">{formatKes(summary.complimentaryTotal)}</td></tr>] : []),
            ]}
          </ShiftSummaryTable>
          <ShiftSummaryTable title="Transactions" empty="No transactions recorded." columns={['Reference', 'Method', 'Time', 'Amount']} right={[3]}>
            {summary.transactions.map((t) => (
              <tr key={t.id}>
                <td className="px-3 py-2">
                  <p className="font-semibold">{t.reference || t.transactionNo}</p>
                  {t.reference && <p className="text-[11px] text-muted-foreground">Txn {t.transactionNo}</p>}
                </td>
                <td className="px-3 py-2">{t.paymentMethod ?? t.source}</td>
                <td className="px-3 py-2 tabular-nums">{new Date(t.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</td>
                <td className={cn('px-3 py-2 text-right font-bold tabular-nums', t.direction === 'IN' ? 'text-success' : 'text-destructive')}>{t.direction === 'IN' ? '+' : '-'}{formatKes(t.amount)}</td>
              </tr>
            ))}
          </ShiftSummaryTable>
          <ShiftSummaryTable title="Sales" empty="No sales recorded." columns={['Sale', 'Status', 'Time', 'Total']} right={[3]}>
            {summary.sales.map((s) => {
              const isFolio = s.kind === 'FOLIO'
              return (
                <tr key={s.id}>
                  <td className="px-3 py-2">
                    <p className="font-semibold">{isFolio ? s.label : `Order #${s.orderNumber}`}</p>
                    {isFolio && <p className="text-[11px] text-muted-foreground">Room {s.roomNumber} - {s.guestName}</p>}
                  </td>
                  <td className="px-3 py-2">{isFolio ? titleCase(s.source ?? 'FOLIO') : s.saleType === 'COMPLIMENTARY' ? `Complimentary${s.complimentaryRecipientName ? ` - ${s.complimentaryRecipientName}` : ''}` : s.paymentStatus}</td>
                  <td className="px-3 py-2 tabular-nums">{new Date(s.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</td>
                  <td className="px-3 py-2 text-right font-bold tabular-nums">{formatKes(s.total)}</td>
                </tr>
              )
            })}
          </ShiftSummaryTable>
        </div>
        {!approval && !readOnly && decided && (canReview || canSalary) && (
          <div className="space-y-3 border-t-2 border-foreground/15 bg-muted/30 p-5">
            <p className="text-xs font-bold uppercase tracking-wider text-muted-foreground">Adjustments</p>
            {!approval && decided && canReview && <ReviewPanel session={live} onSaved={(next) => { setLive(next); onChanged?.() }} />}
            {!approval && decided && canSalary && <PayrollPanel session={live} onSaved={() => onChanged?.()} />}
          </div>
        )}
        {approval && (onApprove || onReject) && (
          <div className="border-t-2 border-foreground/15 bg-muted/40 p-5">
            <p className="text-xs font-bold uppercase tracking-wider text-secondary">Outcome</p>
            <div className="mt-2 grid gap-2 sm:grid-cols-2">
              <button type="button" onClick={() => setSomethingOff(false)} className={cn('border-2 p-3 text-left text-sm transition', !somethingOff ? 'border-success bg-success/10' : 'bg-card hover:bg-muted')}>
                <span className="font-bold">Cleared</span>
                <span className="block text-xs text-muted-foreground">Nothing is wrong with this shift.</span>
              </button>
              <button type="button" onClick={() => setSomethingOff(true)} className={cn('border-2 p-3 text-left text-sm transition', somethingOff ? 'border-destructive bg-destructive/10' : 'bg-card hover:bg-muted')}>
                <span className="font-bold">Something is off</span>
                <span className="block text-xs text-muted-foreground">Record the amount and what happened.</span>
              </button>
            </div>
            {somethingOff && (
              <div className="mt-3 space-y-3">
                <div>
                  <label className="block text-xs font-bold uppercase tracking-wider text-muted-foreground">Amount off (KSh) — positive if over, negative if short</label>
                  <div className="mt-1.5 flex flex-wrap items-center gap-2">
                    <input type="number" step="0.01" value={cashInput} onChange={(e) => setCashInput(e.target.value)} placeholder="e.g. -500" className="w-40 border-2 bg-card px-3 py-2 text-sm" />
                    {cashBucket && <span className="text-xs text-muted-foreground">System cash total: {formatKes(cashBucket.total)}</span>}
                  </div>
                </div>
                <div>
                  <label className="block text-xs font-bold uppercase tracking-wider text-muted-foreground">Notes — what happened</label>
                  <textarea value={noteInput} onChange={(e) => setNoteInput(e.target.value)} maxLength={500} className="mt-1.5 min-h-20 w-full border-2 bg-card px-3 py-2 text-sm" placeholder="Explain the discrepancy" />
                </div>
              </div>
            )}
            <div className="mt-4 flex flex-wrap justify-end gap-2">
              {onReject && <button disabled={flaggedMissingInfo || busyKey === `${session.id}:reject-end`} onClick={() => onReject(decision)} className="inline-flex items-center gap-2 border-2 border-destructive px-4 py-2 text-sm font-bold uppercase tracking-wide text-destructive transition hover:bg-destructive/10 disabled:opacity-60">{busyKey === `${session.id}:reject-end` && <LuLoaderCircle className="size-4 animate-spin" />}Reject</button>}
              {onApprove && <button disabled={flaggedMissingInfo || busyKey === `${session.id}:approve-end`} onClick={() => onApprove(decision)} className={cn('inline-flex items-center gap-2 px-4 py-2 text-sm font-bold uppercase tracking-wide text-white transition hover:brightness-110 disabled:opacity-60', somethingOff ? 'bg-destructive' : 'bg-success')}>{busyKey === `${session.id}:approve-end` && <LuLoaderCircle className="size-4 animate-spin" />}{somethingOff ? 'End shift with discrepancy' : 'Mark cleared and end shift'}</button>}
            </div>
            {flaggedMissingInfo && <p className="mt-2 text-right text-xs text-muted-foreground">Enter the amount and a note to continue.</p>}
          </div>
        )}
      </div>
    </div>
  )
}

function MetaCell({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="border-r px-4 py-3 last:border-r-0">
      <p className="text-[10px] font-bold uppercase tracking-[0.18em] text-muted-foreground">{label}</p>
      <div className="mt-1 text-sm font-semibold">{children}</div>
    </div>
  )
}

function ShiftMiniStat({ label, value, hint, bar }: { label: string; value: string; hint?: string; bar: string }) {
  return (
    <div className="flex border bg-card">
      <span className={cn('w-1.5 shrink-0', bar)} />
      <div className="min-w-0 flex-1 p-3">
        <p className="text-[10px] font-bold uppercase tracking-[0.18em] text-muted-foreground">{label}</p>
        <p className="mt-1 truncate text-lg font-bold tabular-nums leading-tight">{value}</p>
        {hint && <p className="mt-0.5 text-[11px] text-muted-foreground">{hint}</p>}
      </div>
    </div>
  )
}

function ShiftSummaryTable({ title, empty, columns, right, children }: { title: string; empty: string; columns: string[]; right: number[]; children: ReactNode[] }) {
  return (
    <div className="overflow-hidden border">
      <div className="flex items-center justify-between border-l-4 border-accent bg-muted px-3 py-2">
        <span className="text-xs font-bold uppercase tracking-wider">{title}</span>
        <span className="text-[11px] font-bold tabular-nums text-muted-foreground">{children.length}</span>
      </div>
      {children.length === 0 ? <p className="p-3 text-sm text-muted-foreground">{empty}</p> : (
        <div className="max-h-56 overflow-y-auto">
          <table className="w-full text-left text-sm">
            <thead className="sticky top-0 bg-primary text-primary-foreground">
              <tr>{columns.map((c, i) => <th key={c} className={cn('px-3 py-2 text-[11px] font-bold uppercase tracking-wider', right.includes(i) && 'text-right')}>{c}</th>)}</tr>
            </thead>
            <tbody className="divide-y [&>tr:nth-child(even)]:bg-muted/30">{children}</tbody>
          </table>
        </div>
      )}
    </div>
  )
}

function ReviewPanel({ session, onSaved }: { session: ShiftSession; onSaved: (next: ShiftSession) => void }) {
  const toast = useToast()
  const [open, setOpen] = useState(false)
  const [saving, setSaving] = useState(false)
  const variance = session.cashVariance != null ? Number(session.cashVariance) : null
  const [status, setStatus] = useState<'ENDED' | 'REJECTED_END'>(session.status === 'REJECTED_END' ? 'REJECTED_END' : 'ENDED')
  const [amount, setAmount] = useState(variance != null ? String(variance) : '')
  const [note, setNote] = useState(session.varianceNote ?? '')
  const [reason, setReason] = useState('')
  const hasAmount = amount.trim() !== '' && Math.abs(Number(amount)) >= 0.005
  const invalid = reason.trim().length < 3 || (hasAmount && !note.trim())

  async function save() {
    setSaving(true)
    try {
      const { session: next } = await api<{ session: ShiftSession }>(`/shifts/${session.id}/review`, {
        method: 'PATCH',
        body: JSON.stringify({ status, reason: reason.trim(), cashVariance: hasAmount ? Number(amount) : undefined, varianceNote: hasAmount ? note.trim() : undefined }),
      })
      toast.success('Shift outcome updated.')
      setOpen(false)
      setReason('')
      onSaved({ ...session, ...next, employee: session.employee })
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : 'Could not update the shift')
    } finally {
      setSaving(false)
    }
  }

  if (!open) {
    return <button type="button" onClick={() => setOpen(true)} className="bg-secondary px-4 py-2 text-sm font-bold uppercase tracking-wide text-secondary-foreground transition hover:brightness-110">Edit details</button>
  }
  return (
    <div className="space-y-3 border bg-muted/20 p-4">
      <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Edit shift outcome</p>
      <div className="flex flex-wrap gap-2">
        {([['ENDED', 'Cleared'], ['REJECTED_END', 'Rejected']] as const).map(([value, label]) => (
          <button key={value} type="button" onClick={() => setStatus(value)} className={cn(' border px-3 py-1.5 text-sm font-semibold', status === value ? (value === 'ENDED' ? 'border-success bg-success/10' : 'border-destructive bg-destructive/10') : 'hover:bg-muted')}>{label}</button>
        ))}
      </div>
      <div>
        <label className="block text-xs font-semibold uppercase tracking-wide text-muted-foreground">Amount off (KSh) — positive if over, negative if short; leave empty for none</label>
        <input type="number" step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} className="mt-1.5 w-40 border px-3 py-2 text-sm" />
      </div>
      {hasAmount && (
        <div>
          <label className="block text-xs font-semibold uppercase tracking-wide text-muted-foreground">Notes — what happened</label>
          <textarea value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} className="mt-1.5 min-h-16 w-full border px-3 py-2 text-sm" />
        </div>
      )}
      <div>
        <label className="block text-xs font-semibold uppercase tracking-wide text-muted-foreground">Reason for this change <span className="text-destructive">*</span></label>
        <input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} className="mt-1.5 w-full border px-3 py-2 text-sm" placeholder="Why is the outcome being changed?" />
      </div>
      <div className="flex justify-end gap-2">
        <button type="button" onClick={() => setOpen(false)} className=" border px-3 py-1.5 text-sm font-semibold hover:bg-muted">Cancel</button>
        <button type="button" disabled={invalid || saving} onClick={() => void save()} className="inline-flex items-center gap-2 bg-primary px-4 py-1.5 text-sm font-semibold text-primary-foreground disabled:opacity-60">{saving && <LuLoaderCircle className="size-4 animate-spin" />}Save</button>
      </div>
    </div>
  )
}

type RecordedItem = { id: string; type: 'ALLOWANCE' | 'DEDUCTION'; label: string; amount: string | number; salary: { payslipNo: string; payPeriod: string; status: string } }

function PayrollPanel({ session, onSaved }: { session: ShiftSession; onSaved: () => void }) {
  const toast = useToast()
  const variance = session.cashVariance != null ? Number(session.cashVariance) : 0
  const [recorded, setRecorded] = useState<RecordedItem | null>(null)
  const [open, setOpen] = useState(false)
  const [saving, setSaving] = useState(false)
  const [type, setType] = useState<'ALLOWANCE' | 'DEDUCTION'>(variance > 0 ? 'ALLOWANCE' : 'DEDUCTION')
  const [amount, setAmount] = useState(variance ? String(Math.abs(variance)) : '')
  const [label, setLabel] = useState('')
  const [month, setMonth] = useState(nairobiMonth(session.approvedStartAt ?? session.requestedStartAt))

  useEffect(() => {
    api<{ item: RecordedItem | null }>(`/employee-salaries/by-shift/${session.id}`)
      .then(({ item }) => {
        setRecorded(item)
        if (item) { setType(item.type); setAmount(String(Number(item.amount))); setLabel(item.label); setMonth(item.salary.payPeriod.slice(0, 7)) }
      })
      .catch(() => {})
  }, [session.id])

  const locked = recorded != null && recorded.salary.status !== 'DRAFT'

  async function save() {
    setSaving(true)
    try {
      await api('/employee-salaries/from-shift', { method: 'POST', body: JSON.stringify({ shiftSessionId: session.id, type, amount: Number(amount), label: label.trim() || undefined, payPeriod: month + '-01' }) })
      toast.success(recorded ? 'Salary line updated.' : 'Added to ' + month + ' salary draft.')
      setOpen(false)
      const { item } = await api<{ item: RecordedItem | null }>(`/employee-salaries/by-shift/${session.id}`)
      setRecorded(item)
      onSaved()
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : 'Could not record the adjustment')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="space-y-2 border p-4">
      <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Payroll</p>
      {recorded && (
        <p className="text-sm">
          Recorded as a <span className="font-semibold">{recorded.type === 'DEDUCTION' ? 'deduction' : 'allowance'}</span> of {formatKes(Number(recorded.amount))} on the {new Date(recorded.salary.payPeriod).toLocaleDateString('en-KE', { month: 'long', year: 'numeric', timeZone: 'UTC' })} salary ({recorded.salary.payslipNo}, {recorded.salary.status.toLowerCase()}).
        </p>
      )}
      {locked ? (
        <p className="text-xs text-muted-foreground">That salary is already completed, so this line can no longer be changed.</p>
      ) : !open ? (
        <button type="button" onClick={() => setOpen(true)} className="bg-orange-500 px-4 py-2 text-sm font-bold uppercase tracking-wide text-white transition hover:bg-orange-600">{recorded ? 'Edit salary line' : 'Record deduction / allowance'}</button>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <label className="block text-xs font-semibold uppercase tracking-wide text-muted-foreground">Type</label>
            <select value={type} onChange={(e) => setType(e.target.value as 'ALLOWANCE' | 'DEDUCTION')} className="mt-1.5 w-full border px-3 py-2 text-sm">
              <option value="DEDUCTION">Deduction</option>
              <option value="ALLOWANCE">Allowance</option>
            </select>
          </div>
          <div>
            <label className="block text-xs font-semibold uppercase tracking-wide text-muted-foreground">Amount (KSh)</label>
            <input type="number" min="0" step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} className="mt-1.5 w-full border px-3 py-2 text-sm" />
          </div>
          <div>
            <label className="block text-xs font-semibold uppercase tracking-wide text-muted-foreground">Salary month</label>
            <input type="month" value={month} onChange={(e) => setMonth(e.target.value)} disabled={recorded != null} className="mt-1.5 w-full border px-3 py-2 text-sm disabled:opacity-60" />
          </div>
          <div>
            <label className="block text-xs font-semibold uppercase tracking-wide text-muted-foreground">Label (optional)</label>
            <input value={label} onChange={(e) => setLabel(e.target.value)} maxLength={120} className="mt-1.5 w-full border px-3 py-2 text-sm" placeholder="Shift shortage - 10 March" />
          </div>
          <p className="text-xs text-muted-foreground sm:col-span-2">Adds to that month's draft salary, or creates the draft if there isn't one yet. It's added up with everything else when the salary is completed.</p>
          <div className="flex justify-end gap-2 sm:col-span-2">
            <button type="button" onClick={() => setOpen(false)} className=" border px-3 py-1.5 text-sm font-semibold hover:bg-muted">Cancel</button>
            <button type="button" disabled={saving || !(Number(amount) > 0)} onClick={() => void save()} className="inline-flex items-center gap-2 bg-primary px-4 py-1.5 text-sm font-semibold text-primary-foreground disabled:opacity-60">{saving && <LuLoaderCircle className="size-4 animate-spin" />}{recorded ? 'Update' : 'Record'}</button>
          </div>
        </div>
      )}
    </div>
  )
}
