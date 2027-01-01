import { Fragment, useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import {
  LuBanknote,
  LuCalendarDays,
  LuChevronLeft,
  LuChevronRight,
  LuCircleAlert,
  LuHandCoins,
  LuLoaderCircle,
  LuPackageX,
  LuReceiptText,
  LuShoppingBag,
  LuTrendingUp,
  LuTriangleAlert,
  LuUndo2,
  LuUsers,
  LuWallet,
} from 'react-icons/lu'
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { api } from '@/lib/api'
import { useToast } from '@/components/ui/Toast'
import PageBanner from '@/components/ui/PageBanner'
import ActionButton from '@/components/ui/ActionButton'
import StatCard from '@/components/ui/StatCard'
import { cn } from '@/lib/utils'
import ShiftSummaryModal, { type ShiftSession, type ShiftSummary } from '@/components/shifts/ShiftSummaryModal'
import PrintReportButton from '@/components/documents/PrintReportButton'
import type { ReportDocData } from '@/components/documents/pdf'

type Period = 'day' | 'week' | 'month' | 'custom'
type Location = { id: string; name: string }

type Cards = {
  totalRevenue: number
  totalExpenses: number
  netProfit: number
  capitalInvested: number
  transactions: number
  averageSale: number
  itemsSold: number
  menuOrdersCompleted: number
}
type RevenueBreakdown = {
  posSalesCash: number
  creditGiven?: number
  creditRepaymentsCash?: number
  folioDepositsCash: number
  folioSettlementsCash: number
  roomSalesValue?: number
  roomSalesCount?: number
  roomDiscountsGiven?: number
  serviceCenterCash: number
  totalRevenue: number
  taxCollected: number
  discountsGiven: number
  complimentaryValue: number
  complimentaryCogs: number
  completedSalesValue: number
  totalSoldValue?: number
  grossPosSales?: number
  roomGross?: number
  breakfastSales?: number
  invoiceGross?: number
  invoiceCount?: number
  cashCollected?: number
  cogs: number
  unresolvedCostLines: number
  discountsAll?: number
  soldNetValue?: number
  unpaidValue?: number
  expensesOnly?: number
  salariesPaid?: number
  inventoryConsumptionExpenses?: number
}
// complimentaryValue: given away on complimentary orders - no revenue, this is the menu value.
type TopItem = { kind?: 'MENU' | 'PRODUCT' | 'SERVICE' | 'OTHER'; name: string; variant?: string | null; qty: number; revenue: number; complimentaryValue?: number }
const itemRevenue = (i: TopItem) => (i.complimentaryValue != null ? `KSh 0 (value ${formatKes(i.complimentaryValue)})` : formatKes(i.revenue))
type SoldByKind = { kind: 'MENU' | 'PRODUCT' | 'SERVICE'; lines: number; qty: number; revenue: number }
type MembershipActivity = {
  registered: { count: number; value: number; rows: { customer: string; plan: string; startsAt: string; price: number }[] }
  renewed: { count: number; value: number; rows: { customer: string; plan: string; paidAt: string; amount: number }[] }
  bookings: { count: number; byService: { name: string; count: number }[]; rows: { customer: string; service: string; startsAt: string; status: string }[] }
}
type CountBucket = { name: string; count: number; total: number }
type TrendPoint = { date: string; revenue: number }
type LocationBucket = {
  locationId: string | null
  name: string
  transactions: number
  revenue: number
  avgSale: number
  percentOfTotal: number
  expenses: number
  netProfit: number
  profitPercent: number
  noLocation?: boolean
  details?: string[]
}
type MethodPlace = { name: string; noLocation: boolean; count: number; total: number; details: string[] }
type MethodBucket = { name: string; count: number; total: number; percentOfTotal: number; locationName?: string | null; byLocation?: MethodPlace[] }
type EmployeeBucket = { employeeId: string | null; name: string; branch: string; count: number; total: number; percentOfTotal: number; discounts?: number; collected?: number }
type Debtors = {
  total: number
  customers: { total: number; top: { id: string; name: string; balance: number }[] }
  unsettledFolios: { total: number; top: { folioNo: string; reservationNo: string; guestName: string; balance: number }[] }
}
type Creditors = { total: number; top: { id: string; name: string; balance: number }[] }
type TaxLine = { key: string; label: string; treatment: string; rate: number; mode: string; net: number; tax: number; gross: number }

type SalesReport = {
  range: { period: Period; start: string; end: string }
  cards: Cards
  revenueBreakdown: RevenueBreakdown
  topItems: TopItem[]
  soldItems: TopItem[]
  soldByKind: SoldByKind[]
  membershipActivity: MembershipActivity
  expensesByCategory: CountBucket[]
  purchasesBySupplier: CountBucket[]
  trend: TrendPoint[]
  salesByLocation: LocationBucket[]
  byPaymentMethod: MethodBucket[]
  byEmployee: EmployeeBucket[]
  voided: { count: number; value: number }
  returns: { supported: boolean; count: number; value: number; note: string }
  cancelledPurchases: { count: number; value: number }
  debtors: Debtors
  creditors: Creditors
  expectedProfit: number
  taxBreakdown: TaxLine[]
}

const formatKes = (value: number) => `KSh ${value.toLocaleString('en-KE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
const toLocalIso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
const todayIso = () => toLocalIso(new Date())

function stepAnchor(period: 'day' | 'week' | 'month', iso: string, dir: 1 | -1) {
  const d = new Date(`${iso}T00:00:00`)
  if (period === 'day') d.setDate(d.getDate() + dir)
  else if (period === 'week') d.setDate(d.getDate() + dir * 7)
  else d.setMonth(d.getMonth() + dir)
  return toLocalIso(d)
}

// The trading day in progress right now, named by the calendar date it
// started on — before the rollover hour (e.g. 8am with a 9am rollover) that's
// still YESTERDAY's date, so the picker must not default to plain today.
// Nairobi is a fixed UTC+3, same convention as the server.
function currentBusinessDateIso(startHour: number) {
  const shifted = new Date(Date.now() + 3 * 60 * 60 * 1000)
  if (shifted.getUTCHours() < startHour) shifted.setUTCDate(shifted.getUTCDate() - 1)
  return shifted.toISOString().slice(0, 10)
}

const hourLabel = (hour: number) => `${hour % 12 === 0 ? 12 : hour % 12}:00 ${hour < 12 ? 'AM' : 'PM'}`

function rangeLabel(period: Period, startIso: string, endIso: string, startHour: number) {
  const s = new Date(startIso)
  // With a non-midnight rollover the range ends the next morning; label it by
  // the last trading day it covers, not the calendar day it spills into.
  const e = new Date(new Date(endIso).getTime() - startHour * 60 * 60 * 1000)
  if (period === 'day') {
    const day = s.toLocaleDateString('en-KE', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })
    return startHour === 0 ? day : `${day} · ${hourLabel(startHour)} → ${hourLabel(startHour)} next day`
  }
  return `${s.toLocaleDateString('en-KE', { day: 'numeric', month: 'short' })} – ${e.toLocaleDateString('en-KE', { day: 'numeric', month: 'short', year: 'numeric' })}`
}

const KIND_LABEL = { MENU: 'Menu items', PRODUCT: 'Products', SERVICE: 'Services' } as const
const whenText = (iso: string) => new Date(iso).toLocaleString('en-KE', { dateStyle: 'short', timeStyle: 'short' })

function buildReportDoc(report: SalesReport, startHour: number): ReportDocData {
  const c = report.cards
  const countBucketRows = (rows: CountBucket[], total: number) => rows.map((r) => [r.name, r.count, total ? `${((r.total / total) * 100).toFixed(1)}%` : '0.0%', formatKes(r.total)])
  return {
    reportTitle: 'Sales Report',
    kicker: 'Reports',
    rangeLabel: rangeLabel(report.range.period, report.range.start, report.range.end, startHour),
    generatedAt: new Date().toISOString(),
    cards: [
      { label: 'Total Revenue', value: formatKes(c.totalRevenue), hint: 'Everything sold, gross, before discounts' },
      { label: 'Total Expenses', value: formatKes(c.totalExpenses), hint: 'Expenses + salaries + consumed stock' },
      { label: 'Net Profit', value: formatKes(c.netProfit), hint: 'Sold after discounts, less cost of goods and expenses' },
      { label: 'Capital Invested', value: formatKes(c.capitalInvested), hint: 'Supplier payments - not an expense' },
      { label: 'POS Transactions', value: String(c.transactions) },
      { label: 'Average POS Sale', value: formatKes(c.averageSale) },
      { label: 'POS Items Sold', value: String(c.itemsSold) },
      { label: 'Debtors', value: formatKes(report.debtors.total), hint: 'Owed to you - live' },
      { label: 'Creditors', value: formatKes(report.creditors.total), hint: 'Owed to suppliers - live' },
      { label: 'Expected Profit', value: formatKes(report.expectedProfit), hint: 'Same as Net Profit' },
    ],
    sections: [
      ...(['MENU', 'PRODUCT', 'SERVICE'] as const).map((kind) => ({
        title: `${KIND_LABEL[kind]} sold`,
        columns: [{ label: 'Item' }, { label: 'Qty', align: 'right' as const }, { label: 'Revenue', align: 'right' as const }],
        rows: report.soldItems.filter((i) => i.kind === kind).map((i) => [i.variant ? `${i.name} (${i.variant})` : i.name, i.qty, itemRevenue(i)]),
      })),
      {
        title: 'Memberships registered',
        columns: [{ label: 'Customer' }, { label: 'Plan' }, { label: 'Starts' }, { label: 'Price', align: 'right' as const }],
        rows: report.membershipActivity.registered.rows.map((r) => [r.customer, r.plan, whenText(r.startsAt), formatKes(r.price)]),
      },
      {
        title: 'Membership renewals',
        columns: [{ label: 'Customer' }, { label: 'Plan' }, { label: 'Paid' }, { label: 'Amount', align: 'right' as const }],
        rows: report.membershipActivity.renewed.rows.map((r) => [r.customer, r.plan, whenText(r.paidAt), formatKes(r.amount)]),
      },
      {
        title: 'Service bookings',
        columns: [{ label: 'Customer' }, { label: 'Service' }, { label: 'Starts' }, { label: 'Status' }],
        rows: report.membershipActivity.bookings.rows.map((r) => [r.customer, r.service, whenText(r.startsAt), r.status]),
      },
      {
        title: 'Top 10 Selling Menu Items',
        columns: [{ label: 'Item' }, { label: 'Qty', align: 'right' }, { label: 'Revenue', align: 'right' }],
        rows: report.topItems.map((i) => [i.name, i.qty, itemRevenue(i)]),
      },
      {
        title: 'Sales by Location',
        columns: [{ label: 'Location' }, { label: 'Transactions', align: 'right' }, { label: '% of Total', align: 'right' }, { label: 'Revenue', align: 'right' }, { label: 'Expenses', align: 'right' }, { label: 'Net Profit', align: 'right' }],
        rows: report.salesByLocation.map((l) => [l.noLocation ? `NO LOCATION${l.details?.length ? ` - ${l.details.join('; ')}` : ''}` : l.name,l.transactions, `${l.percentOfTotal.toFixed(1)}%`, formatKes(l.revenue), formatKes(l.expenses), formatKes(l.netProfit)]),
      },
      {
        title: 'Sales by Payment Method',
        columns: [{ label: 'Method' }, { label: 'Count', align: 'right' }, { label: '% of Total', align: 'right' }, { label: 'Total', align: 'right' }],
        // Each method, then where its money was taken; a no-location line says what it was.
        rows: report.byPaymentMethod.flatMap((m) => [
          [m.name, m.count || '—', `${m.percentOfTotal.toFixed(1)}%`, formatKes(m.total)],
          ...((m.byLocation?.length ?? 0) > 1 || m.byLocation?.some((p) => p.noLocation)
            ? (m.byLocation ?? []).map((p) => [`   ${p.noLocation ? 'NO LOCATION' : p.name}${p.details.length ? ` - ${p.details.join('; ')}` : ''}`, p.count, '', formatKes(p.total)])
            : []),
        ]),
      },
      {
        title: 'Sales by Employee',
        columns: [{ label: 'Employee' }, { label: 'Branch' }, { label: 'Count', align: 'right' }, { label: '% of Total', align: 'right' }, { label: 'Sold', align: 'right' }, { label: 'Discounts', align: 'right' }, { label: 'Collected', align: 'right' }],
        rows: report.byEmployee.map((e) => [e.name, e.branch, e.count, `${e.percentOfTotal.toFixed(1)}%`, formatKes(e.total), formatKes(e.discounts ?? 0), formatKes(e.collected ?? 0)]),
      },
      {
        title: 'Tax Breakdown',
        columns: [{ label: 'Treatment' }, { label: 'Net', align: 'right' }, { label: 'Tax', align: 'right' }, { label: 'Gross', align: 'right' }],
        rows: report.taxBreakdown.map((t) => [t.label, formatKes(t.net), formatKes(t.tax), formatKes(t.gross)]),
      },
      { title: 'Expenses by Category', columns: [{ label: 'Category' }, { label: 'Times Paid', align: 'right' }, { label: '% of Total', align: 'right' }, { label: 'Total', align: 'right' }], rows: countBucketRows(report.expensesByCategory, report.revenueBreakdown.expensesOnly ?? c.totalExpenses) },
      { title: 'Purchases by Supplier', columns: [{ label: 'Supplier' }, { label: 'Deliveries', align: 'right' }, { label: '% of Total', align: 'right' }, { label: 'Value', align: 'right' }], rows: countBucketRows(report.purchasesBySupplier, c.capitalInvested) },
      {
        title: 'Who Owes You',
        columns: [{ label: 'Customer / Guest' }, { label: 'Balance', align: 'right' }],
        rows: [
          ...report.debtors.customers.top.map((d) => [d.name, formatKes(d.balance)]),
          ...report.debtors.unsettledFolios.top.map((f) => [`${f.guestName} (${f.reservationNo})`, formatKes(f.balance)]),
        ],
      },
      { title: 'Who You Owe', columns: [{ label: 'Supplier' }, { label: 'Balance', align: 'right' }], rows: report.creditors.top.map((s) => [s.name, formatKes(s.balance)]) },
    ],
  }
}

export default function Reports() {
  const toast = useToast()
  const [period, setPeriod] = useState<Period>('day')
  const [startHour, setStartHour] = useState<number | null>(null)
  const [anchor, setAnchor] = useState(todayIso())
  const [customFrom, setCustomFrom] = useState(todayIso())
  const [customTo, setCustomTo] = useState(todayIso())
  const [locationId, setLocationId] = useState('')
  const [openMethods, setOpenMethods] = useState<Set<string>>(new Set())
  const [locations, setLocations] = useState<Location[]>([])
  const [report, setReport] = useState<SalesReport | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [employeeBreakdown, setEmployeeBreakdown] = useState<{ session: ShiftSession; summary: ShiftSummary } | null>(null)
  const [loadingEmployeeId, setLoadingEmployeeId] = useState<string | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const query = new URLSearchParams({ period })
      if (period === 'custom') { query.set('from', customFrom); query.set('to', customTo) } else { query.set('date', anchor) }
      if (locationId) query.set('locationId', locationId)
      const response = await api<SalesReport>(`/reports/sales?${query}`)
      setReport(response)
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : 'Could not load the sales report'
      setError(message)
      toast.error(message)
    } finally {
      setLoading(false)
    }
  }, [period, anchor, customFrom, customTo, locationId, toast])

  useEffect(() => {
    api<{ profile: { businessDayStartHour?: number } | null }>('/business-profile')
      .then((r) => {
        const hour = r.profile?.businessDayStartHour ?? 0
        const businessToday = currentBusinessDateIso(hour)
        setAnchor(businessToday); setCustomFrom(businessToday); setCustomTo(businessToday)
        setStartHour(hour)
      })
      .catch(() => setStartHour(0))
  }, [])

  // Wait for the start hour so the first load already uses the right default day.
  useEffect(() => { if (startHour !== null) void load() }, [load, startHour])
  useEffect(() => { api<{ locations: Location[] }>('/locations').then((r) => setLocations(r.locations)).catch(() => {}) }, [])

  async function openEmployeeBreakdown(bucket: EmployeeBucket) {
    if (!bucket.employeeId || !report) return
    setLoadingEmployeeId(bucket.employeeId)
    try {
      const query = new URLSearchParams({ from: report.range.start, to: report.range.end })
      const { employee, summary } = await api<{ employee: { id: string; firstName: string; lastName: string }; summary: ShiftSummary }>(`/reports/employees/${bucket.employeeId}/breakdown?${query}`)
      // No real ShiftSession backs a business-day breakdown (it can span
      // several shifts, or none) — this shape just satisfies the modal's
      // display needs; readOnly below hides the review/payroll panels that
      // would otherwise edit a specific shift row.
      const session: ShiftSession = {
        id: `report:${employee.id}`,
        status: 'ENDED',
        requestedStartAt: summary.from,
        approvedStartAt: summary.from,
        requestedEndAt: summary.to,
        approvedEndAt: summary.to,
        rejectionReason: null,
        cashVariance: null,
        employee: { id: employee.id, firstName: employee.firstName, lastName: employee.lastName, jobTitle: rangeLabel(period, report.range.start, report.range.end, startHour ?? 0), supervisorId: null, isSupervisor: false, defaultLocation: null },
      }
      setEmployeeBreakdown({ session, summary })
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : "Could not load this employee's sales")
    } finally {
      setLoadingEmployeeId(null)
    }
  }

  const cogsNote = report && report.revenueBreakdown.unresolvedCostLines > 0
    ? `Cost of goods sold could not be resolved for ${report.revenueBreakdown.unresolvedCostLines} sold line${report.revenueBreakdown.unresolvedCostLines === 1 ? '' : 's'} (a service, or a menu item with no product/recipe linked) — those count as zero cost here.`
    : null

  return (
    <div className="dashboard-square mx-auto max-w-7xl px-6 py-6 sm:px-8 sm:py-8 lg:px-10">
      <PageBanner kicker="Reports" title="Sales Report" />

      <div className="mt-6 space-y-3 rounded-sm border bg-card p-4 shadow-sm">
        <div className="flex flex-wrap items-center gap-3">
          <div className="inline-flex rounded-sm border p-0.5">
            {(['day', 'week', 'month', 'custom'] as Period[]).map((p) => (
              <button
                key={p}
                onClick={() => setPeriod(p)}
                className={cn('rounded-sm px-3 py-1.5 text-xs font-semibold uppercase tracking-wide', period === p ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-muted')}
              >
                {p === 'day' ? 'Daily' : p === 'week' ? 'Weekly' : p === 'month' ? 'Monthly' : 'Range'}
              </button>
            ))}
          </div>

          {period === 'custom' ? (
            <div className="flex flex-wrap items-center gap-2">
              <LuCalendarDays className="text-muted-foreground" />
              <input type="date" value={customFrom} onChange={(e) => setCustomFrom(e.target.value)} className="rounded-sm border bg-background px-2.5 py-1.5 text-sm outline-none focus:ring-2 focus:ring-ring" />
              <span className="text-sm text-muted-foreground">to</span>
              <input type="date" value={customTo} onChange={(e) => setCustomTo(e.target.value)} className="rounded-sm border bg-background px-2.5 py-1.5 text-sm outline-none focus:ring-2 focus:ring-ring" />
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-1">
              <ActionButton tone="neutral" icon={<LuChevronLeft />} title="Previous" onClick={() => setAnchor((a) => stepAnchor(period, a, -1))} />
              <input type="date" value={anchor} onChange={(e) => setAnchor(e.target.value)} className="rounded-sm border bg-background px-2.5 py-1.5 text-sm outline-none focus:ring-2 focus:ring-ring" />
              <ActionButton tone="neutral" icon={<LuChevronRight />} title="Next" onClick={() => setAnchor((a) => stepAnchor(period, a, 1))} />
              {report && <span className="ml-2 text-sm font-medium text-muted-foreground">{rangeLabel(period, report.range.start, report.range.end, startHour ?? 0)}</span>}
            </div>
          )}

          <select value={locationId} onChange={(e) => setLocationId(e.target.value)} className="ml-auto rounded-sm border bg-background px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-ring">
            <option value="">All Locations</option>
            {locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
          </select>
          <PrintReportButton data={report ? buildReportDoc(report, startHour ?? 0) : null} disabled={loading} />
        </div>
      </div>

      {error && <div className="mt-5 flex items-center gap-2 rounded-sm border border-destructive/25 bg-destructive/10 p-3 text-sm text-destructive"><LuCircleAlert />{error}</div>}

      {loading || !report ? (
        <div className="mt-7 flex min-h-64 items-center justify-center gap-2 text-sm text-muted-foreground"><LuLoaderCircle className="animate-spin" /> Loading report…</div>
      ) : (
        <>
          <section className="mt-7 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {([
              ['Total Revenue', formatKes(report.cards.totalRevenue), <LuWallet key="a" />],
              ['Total Expenses', formatKes(report.cards.totalExpenses), <LuReceiptText key="c" />],
              ['Net Profit', formatKes(report.cards.netProfit), <LuBanknote key="d" />],
              ['Capital Invested', formatKes(report.cards.capitalInvested), <LuHandCoins key="e" />],
            ] as const).map(([label, value, icon], i) => <StatCard key={label} index={i} label={label} value={value} icon={icon} />)}
          </section>
          <section className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {([
              ['POS Transactions', report.cards.transactions, <LuShoppingBag key="f" />],
              ['Average POS Sale', formatKes(report.cards.averageSale), <LuTrendingUp key="g" />],
              ['POS Items Sold', report.cards.itemsSold, <LuShoppingBag key="h" />],
              ['Menu Orders Completed', report.cards.menuOrdersCompleted, <LuReceiptText key="i" />],
            ] as const).map(([label, value, icon]) => <PlainStat key={label} label={label} value={value} icon={icon} />)}
          </section>

          {/* Revenue & Expense Breakdown */}
          <section className="mt-7 overflow-hidden rounded-sm border bg-card shadow-sm">
            <header className="border-b border-l-4 border-l-accent p-4"><h2 className="font-display text-lg font-semibold leading-tight">Revenue &amp; Expense Breakdown</h2><p className="text-xs text-muted-foreground">Every figure above traces back to something real — here's exactly where it comes from.</p></header>
            <div className="space-y-5 p-4">
              <div className="rounded-sm border bg-muted/30 p-3 text-sm">
                <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Total Revenue — everything sold, gross</p>
                <p className="mt-1">
                  <span className="font-semibold">{formatKes(report.revenueBreakdown.grossPosSales ?? 0)}</span> POS and services sold
                  {' + '}<span className="font-semibold">{formatKes(report.revenueBreakdown.roomGross ?? 0)}</span> room charges
                  {(report.revenueBreakdown.breakfastSales ?? 0) > 0 && <>{' + '}<span className="font-semibold">{formatKes(report.revenueBreakdown.breakfastSales ?? 0)}</span> room breakfast (restaurant)</>}
                  {' + '}<span className="font-semibold">{formatKes(report.revenueBreakdown.serviceCenterCash)}</span> memberships
                  {' + '}<span className="font-semibold">{formatKes(report.revenueBreakdown.invoiceGross ?? 0)}</span> invoices
                  {' = '}<span className="font-semibold text-secondary">{formatKes(report.revenueBreakdown.totalSoldValue ?? 0)}</span>
                </p>
                <p className="mt-1 text-xs text-muted-foreground">Gross, before discounts. Paid or not. Complimentary rooms and complimentary orders are left out. Invoices count on the day they're issued; invoices raised from a stay or an order are left out, because that stay or order is already counted. Cash actually collected in this period: {formatKes(report.revenueBreakdown.cashCollected ?? 0)}.</p>
                <div className="mt-3 grid gap-2 sm:grid-cols-2">
                  <div className="rounded-sm border bg-card p-2.5">
                    <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Tax Collected</p>
                    <p className="mt-0.5 font-semibold">{formatKes(report.revenueBreakdown.taxCollected)}</p>
                  </div>
                  <div className="rounded-sm border bg-card p-2.5">
                    <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Discounts Given</p>
                    <p className="mt-0.5 font-semibold">{formatKes(report.revenueBreakdown.discountsGiven)}</p>
                  </div>
                  <div className="rounded-sm border bg-card p-2.5">
                    <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Room Sales</p>
                    <p className="mt-0.5 font-semibold">{formatKes(report.revenueBreakdown.roomSalesValue ?? 0)}</p>
                    <p className="text-[11px] text-muted-foreground">{report.revenueBreakdown.roomSalesCount ?? 0} stay{(report.revenueBreakdown.roomSalesCount ?? 0) === 1 ? '' : 's'} charged</p>
                  </div>
                  {(report.revenueBreakdown.breakfastSales ?? 0) > 0 && (
                    <div className="rounded-sm border bg-card p-2.5">
                      <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Room Breakfast</p>
                      <p className="mt-0.5 font-semibold">{formatKes(report.revenueBreakdown.breakfastSales ?? 0)}</p>
                      <p className="text-[11px] text-muted-foreground">Billed to rooms, counted as restaurant sales</p>
                    </div>
                  )}
                  <div className="rounded-sm border bg-card p-2.5">
                    <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Room Discounts</p>
                    <p className="mt-0.5 font-semibold">{formatKes(report.revenueBreakdown.roomDiscountsGiven ?? 0)}</p>
                  </div>
                  <div className="rounded-sm border bg-card p-2.5">
                    <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Complementary Value</p>
                    <p className="mt-0.5 font-semibold">{formatKes(report.revenueBreakdown.complimentaryValue)}</p>
                  </div>
                  <div className="rounded-sm border bg-card p-2.5">
                    <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Complimentary Cost</p>
                    <p className="mt-0.5 font-semibold">{formatKes(report.revenueBreakdown.complimentaryCogs)}</p>
                  </div>
                </div>
              </div>


              {(['MENU', 'PRODUCT', 'SERVICE'] as const).map((kind) => {
                const rows = report.soldItems.filter((i) => i.kind === kind)
                const totals = report.soldByKind.find((k) => k.kind === kind)
                return (
                  <div key={kind}>
                    <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{KIND_LABEL[kind]} sold · {totals?.qty ?? 0} units · {formatKes(totals?.revenue ?? 0)}</p>
                    <ActivityTable headers={['Item', 'Qty', 'Revenue']} rows={rows.map((i) => [<span key="n">{i.name}{i.variant ? <span className="ml-1.5 text-secondary">· {i.variant}</span> : null}</span>, <span key="q" className="tabular-nums">{i.qty}</span>, <span key="r" className="tabular-nums">{itemRevenue(i)}</span>])} />
                  </div>
                )
              })}

              <div className="space-y-4 rounded-sm border p-4">
                <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Memberships and bookings in this period</p>
                <div className="grid gap-3 sm:grid-cols-3">
                  <div className="rounded-sm border bg-card p-3"><p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Registered</p><p className="mt-1 text-lg font-semibold">{report.membershipActivity.registered.count}</p><p className="text-xs text-muted-foreground">{formatKes(report.membershipActivity.registered.value)} in plan fees</p></div>
                  <div className="rounded-sm border bg-card p-3"><p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Renewed</p><p className="mt-1 text-lg font-semibold">{report.membershipActivity.renewed.count}</p><p className="text-xs text-muted-foreground">{formatKes(report.membershipActivity.renewed.value)} paid</p></div>
                  <div className="rounded-sm border bg-card p-3"><p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Service bookings</p><p className="mt-1 text-lg font-semibold">{report.membershipActivity.bookings.count}</p><p className="text-xs text-muted-foreground">{report.membershipActivity.bookings.byService.map((b) => `${b.name} ${b.count}`).join(' · ') || 'None'}</p></div>
                </div>
                <div>
                  <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Registered</p>
                  <ActivityTable headers={['Customer', 'Plan', 'Starts', 'Price']} rows={report.membershipActivity.registered.rows.map((r) => [r.customer, r.plan, whenText(r.startsAt), formatKes(r.price)])} />
                </div>
                <div>
                  <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Renewed</p>
                  <ActivityTable headers={['Customer', 'Plan', 'Paid', 'Amount']} rows={report.membershipActivity.renewed.rows.map((r) => [r.customer, r.plan, whenText(r.paidAt), formatKes(r.amount)])} />
                </div>
                <div>
                  <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Service bookings</p>
                  <ActivityTable headers={['Customer', 'Service', 'Starts', 'Status']} rows={report.membershipActivity.bookings.rows.map((r) => [r.customer, r.service, whenText(r.startsAt), r.status])} />
                </div>
                <p className="text-xs text-muted-foreground">Memberships extended by changing their end date aren't logged yet, so they aren't counted here.</p>
              </div>

              <div className="rounded-sm border bg-muted/30 p-3 text-sm">
                <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Net Profit — after discounts, cost of goods and expenses</p>
                <p className="mt-1">
                  <span className="font-semibold">{formatKes(report.revenueBreakdown.totalSoldValue ?? 0)}</span> total revenue
                  {' − '}<span className="font-semibold">{formatKes(report.revenueBreakdown.discountsAll ?? 0)}</span> discounts
                  {' − '}<span className="font-semibold">{formatKes(report.revenueBreakdown.cogs)}</span> cost of goods sold
                  {' − '}<span className="font-semibold">{formatKes(report.cards.totalExpenses)}</span> expenses, salaries and consumed stock
                  {' = '}<span className="font-semibold text-secondary">{formatKes(report.cards.netProfit)}</span>
                </p>
                <p className="mt-1 text-xs text-muted-foreground">Total revenue is gross sales. Net profit is what the business keeps after discounts, cost of goods, expenses, salaries and stock consumed outside sales.{cogsNote ? ` ${cogsNote}` : ''}</p>
              </div>

              <div>
                <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Total Expenses — where the money went ({formatKes(report.cards.totalExpenses)})</p>
                <p className="mb-2 text-xs text-muted-foreground">
                  <span className="font-semibold">{formatKes(report.revenueBreakdown.expensesOnly ?? report.cards.totalExpenses)}</span> day-to-day expenses (below)
                  {' + '}<span className="font-semibold">{formatKes(report.revenueBreakdown.salariesPaid ?? 0)}</span> salaries paid
                  {' + '}<span className="font-semibold">{formatKes(report.revenueBreakdown.inventoryConsumptionExpenses ?? 0)}</span> consumed stock
                </p>
                {report.expensesByCategory.length === 0 ? (
                  <p className="text-sm text-muted-foreground">No expenses recorded this period.</p>
                ) : (
                  <div className="overflow-hidden rounded-sm border">
                    <table className="w-full text-left text-sm">
                      <thead className="bg-primary text-xs uppercase text-primary-foreground"><tr><th className="px-4 py-2">Category</th><th className="px-4 py-2 text-right">Times Paid</th><th className="px-4 py-2 text-right">Total</th><th className="px-4 py-2 text-right">% of Total</th></tr></thead>
                      <tbody>{report.expensesByCategory.map((c) => {
                        const base = report.revenueBreakdown.expensesOnly ?? report.cards.totalExpenses
                        return (
                        <tr key={c.name} className="border-t"><td className="px-4 py-2 font-medium">{c.name}</td><td className="px-4 py-2 text-right tabular-nums">{c.count}</td><td className="px-4 py-2 text-right tabular-nums font-semibold">{formatKes(c.total)}</td><td className="px-4 py-2 text-right tabular-nums">{base ? ((c.total / base) * 100).toFixed(1) : '0.0'}%</td></tr>
                      )})}</tbody>
                    </table>
                  </div>
                )}
                <p className="mt-2 text-xs text-muted-foreground">Supplier payments (Capital Invested) aren't counted here — see the card above. Salaries, and a full breakdown of every outflow, are on the <Link to="/reports/expenses-report" className="font-semibold text-secondary hover:underline">Expenses Report</Link>.</p>
              </div>

              <div>
                <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Purchases by supplier — Capital Invested ({formatKes(report.cards.capitalInvested)})</p>
                {report.purchasesBySupplier.length === 0 ? (
                  <p className="text-sm text-muted-foreground">No stock received this period.</p>
                ) : (
                  <div className="overflow-hidden rounded-sm border">
                    <table className="w-full text-left text-sm">
                      <thead className="bg-primary text-xs uppercase text-primary-foreground"><tr><th className="px-4 py-2">Supplier</th><th className="px-4 py-2 text-right">Deliveries</th><th className="px-4 py-2 text-right">Goods Received Value</th></tr></thead>
                      <tbody>{report.purchasesBySupplier.map((s) => (
                        <tr key={s.name} className="border-t"><td className="px-4 py-2 font-medium">{s.name}</td><td className="px-4 py-2 text-right tabular-nums">{s.count}</td><td className="px-4 py-2 text-right tabular-nums font-semibold">{formatKes(s.total)}</td></tr>
                      ))}</tbody>
                    </table>
                  </div>
                )}
                <p className="mt-2 text-xs text-muted-foreground">This is what came in from suppliers this period — Capital Invested above is what was actually paid to them, which can differ.</p>
              </div>
            </div>
          </section>

          {/* Trend */}
          <section className="mt-6 overflow-hidden rounded-sm border bg-card p-4 shadow-sm">
            <h2 className="font-semibold">Total Revenue Trend — 5 days before and after this period's end</h2>
            <div className="mt-4 h-64">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={report.trend}>
                  <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" />
                  <XAxis dataKey="date" tickFormatter={(d: string) => new Date(d).toLocaleDateString('en-KE', { month: 'short', day: 'numeric' })} tick={{ fontSize: 12 }} />
                  <YAxis tickFormatter={(v: number) => v.toLocaleString()} tick={{ fontSize: 12 }} width={70} />
                  <Tooltip formatter={(v) => formatKes(Number(v))} labelFormatter={(d) => new Date(String(d)).toLocaleDateString('en-KE', { weekday: 'short', month: 'short', day: 'numeric' })} />
                  <Line type="linear" dataKey="revenue" stroke="var(--secondary)" strokeWidth={2} dot={{ r: 3 }} />
                </LineChart>
              </ResponsiveContainer>
            </div>
          </section>

          {/* Sales by Location */}
          <BreakdownSection
            title="Sales by Location"
            rows={report.salesByLocation.map((l) => ({ key: l.locationId ?? 'unassigned', label: l.name, value: l.revenue, percent: l.percentOfTotal }))}
          >
            <table className="w-full text-left text-sm">
              <thead className="bg-primary text-xs uppercase text-primary-foreground"><tr><th className="px-4 py-2.5">Location</th><th className="px-4 py-2.5 text-right">Transactions</th><th className="px-4 py-2.5 text-right">Revenue</th><th className="px-4 py-2.5 text-right">Avg Sale</th><th className="px-4 py-2.5 text-right">Net Profit</th><th className="px-4 py-2.5 text-right">Profit %</th><th className="px-4 py-2.5 text-right">% of Total</th></tr></thead>
              <tbody>{report.salesByLocation.map((l) => (
                <tr key={l.locationId ?? 'unassigned'} className={cn('border-t', l.noLocation && 'bg-warning/10')}>
                  <td className="px-4 py-2.5 font-medium">
                    <span className={cn(l.noLocation && 'font-bold uppercase tracking-wide text-warning')}>{l.name}</span>
                    {(l.details ?? []).map((d) => <span key={d} className="block text-[11px] font-normal text-foreground/80">{d}</span>)}
                  </td>
                  <td className="px-4 py-2.5 text-right tabular-nums">{l.transactions}</td>
                  <td className="px-4 py-2.5 text-right tabular-nums font-semibold">{formatKes(l.revenue)}</td>
                  <td className="px-4 py-2.5 text-right tabular-nums">{formatKes(l.avgSale)}</td>
                  <td className={cn('px-4 py-2.5 text-right tabular-nums font-semibold', l.netProfit >= 0 ? 'text-success' : 'text-destructive')}>{formatKes(l.netProfit)}</td>
                  <td className={cn('px-4 py-2.5 text-right tabular-nums', l.netProfit >= 0 ? 'text-success' : 'text-destructive')}>{l.profitPercent.toFixed(1)}%</td>
                  <td className="px-4 py-2.5 text-right tabular-nums">{l.percentOfTotal.toFixed(1)}%</td>
                </tr>
              ))}</tbody>
            </table>
          </BreakdownSection>

          {/* Sales by Payment Method */}
          <BreakdownSection
            title="Sales by Payment Method"
            note="Collected this period by method (credit repayments excluded so they aren't counted twice). Unpaid is sold but not collected yet: credit, open room folios and unpaid orders. Complimentary is given away, not sold."
            rows={report.byPaymentMethod.map((m) => ({ key: m.name, label: m.name, value: m.total, percent: m.percentOfTotal }))}
          >
            <table className="w-full text-left text-sm">
              <thead className="bg-primary text-xs uppercase text-primary-foreground"><tr><th className="px-4 py-2.5">Method</th><th className="px-4 py-2.5 text-right">Payments</th><th className="px-4 py-2.5 text-right">Total</th><th className="px-4 py-2.5 text-right">% of Total</th></tr></thead>
              <tbody>{report.byPaymentMethod.map((m) => {
                const places = m.byLocation ?? []
                const open = openMethods.has(m.name)
                const noLocationTotal = places.filter((p) => p.noLocation).reduce((s, p) => s + p.total, 0)
                const toggle = () => setOpenMethods((prev) => { const next = new Set(prev); if (next.has(m.name)) next.delete(m.name); else next.add(m.name); return next })
                return (
                <Fragment key={m.name}>
                  <tr className={cn('border-t', places.length > 0 && 'cursor-pointer hover:bg-muted/40')} onClick={places.length > 0 ? toggle : undefined}>
                    <td className="px-4 py-2.5 font-medium">
                      {places.length > 0 && <LuChevronRight className={cn('mr-1.5 inline size-3.5 text-muted-foreground transition-transform', open && 'rotate-90')} />}
                      {m.name}
                      {!m.byLocation && m.locationName && <span className="ml-2 rounded-sm bg-muted px-1.5 py-0.5 text-[11px] font-normal text-muted-foreground">{m.locationName}</span>}
                      {/* Stays visible while collapsed, so money with no location is never just added in silently. */}
                      {noLocationTotal > 0 && <span className="ml-2 rounded-sm bg-warning/15 px-1.5 py-0.5 text-[11px] font-semibold text-warning">{formatKes(noLocationTotal)} no location</span>}
                    </td>
                    <td className="px-4 py-2.5 text-right tabular-nums">{m.count || '—'}</td><td className="px-4 py-2.5 text-right tabular-nums font-semibold">{formatKes(m.total)}</td><td className="px-4 py-2.5 text-right tabular-nums">{m.percentOfTotal.toFixed(1)}%</td>
                  </tr>
                  {/* Where the method's money was taken. Money with no location says what it was and who took it. */}
                  {open && places.map((p) => (
                    <tr key={`${m.name}:${p.name}`} className={cn('text-xs', p.noLocation ? 'bg-warning/10' : 'text-muted-foreground')}>
                      <td className="py-1.5 pl-9 pr-4">
                        <span className={cn(p.noLocation && 'font-bold uppercase tracking-wide text-warning')}>{p.noLocation ? 'No location' : p.name}</span>
                        {p.details.map((d) => <span key={d} className="block text-[11px] font-normal normal-case tracking-normal text-foreground/80">{d}</span>)}
                      </td>
                      <td className="px-4 py-1.5 text-right tabular-nums">{p.count}</td>
                      <td className={cn('px-4 py-1.5 text-right tabular-nums', p.noLocation && 'font-semibold text-warning')}>{formatKes(p.total)}</td>
                      <td className="px-4 py-1.5" />
                    </tr>
                  ))}
                </Fragment>
                )
              })}</tbody>
            </table>
          </BreakdownSection>

          {/* Sales by Employee */}
          <BreakdownSection
            title="Sales by Employee"
            note="Revenue: sold this period, credited to whoever created the sale (collecting an older room bill isn't counted); rooms are at the full price. Discounts: room discounts each person gave this period. Collected: money each person actually took in, whatever it was for - invoices and room deposits too - so everyone holding money is listed, on a shift or not."
            rows={report.byEmployee.map((e) => ({ key: e.name, label: e.name, value: e.total, percent: e.percentOfTotal }))}
          >
            <table className="w-full text-left text-sm">
              <thead className="bg-primary text-xs uppercase text-primary-foreground"><tr><th className="px-4 py-2.5">Employee</th><th className="px-4 py-2.5">Branch</th><th className="px-4 py-2.5 text-right">Transactions</th><th className="px-4 py-2.5 text-right">Revenue</th><th className="px-4 py-2.5 text-right">Avg Sale</th><th className="px-4 py-2.5 text-right">% of Total</th><th className="px-4 py-2.5 text-right">Discounts</th><th className="px-4 py-2.5 text-right">Collected</th></tr></thead>
              <tbody>{report.byEmployee.map((e) => (
                <tr key={e.name} className={cn('border-t', e.employeeId && 'cursor-pointer hover:bg-muted/40')} onClick={() => void openEmployeeBreakdown(e)}>
                  <td className="px-4 py-2.5 font-medium">{e.name}</td>
                  <td className="px-4 py-2.5 text-muted-foreground">{e.branch}</td>
                  <td className="px-4 py-2.5 text-right tabular-nums">{e.count}</td>
                  <td className="px-4 py-2.5 text-right tabular-nums font-semibold">
                    {loadingEmployeeId === e.employeeId ? <LuLoaderCircle className="ml-auto size-4 animate-spin" /> : formatKes(e.total)}
                  </td>
                  <td className="px-4 py-2.5 text-right tabular-nums">{formatKes(e.count ? e.total / e.count : 0)}</td>
                  <td className="px-4 py-2.5 text-right tabular-nums">{e.percentOfTotal.toFixed(1)}%</td>
                  <td className={cn('px-4 py-2.5 text-right tabular-nums', (e.discounts ?? 0) > 0.01 && 'text-destructive')}>{(e.discounts ?? 0) > 0.01 ? `-${formatKes(e.discounts!)}` : '—'}</td>
                  <td className="px-4 py-2.5 text-right tabular-nums font-semibold">{e.collected !== undefined ? formatKes(e.collected) : '—'}</td>
                </tr>
              ))}</tbody>
            </table>
          </BreakdownSection>

          {/* Voided sales & Returns */}
          <section className="mt-6 grid gap-4 sm:grid-cols-2">
            <div className="rounded-sm border bg-card p-4 shadow-sm">
              <p className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground"><LuPackageX className="size-3.5" /> Voided Sales</p>
              <p className="mt-1 text-2xl font-semibold">{report.voided.count}</p>
              <p className="text-sm text-muted-foreground">Worth {formatKes(report.voided.value)} — removed entirely from every figure above.</p>
            </div>
            <div className="rounded-sm border bg-card p-4 shadow-sm">
              <p className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground"><LuUndo2 className="size-3.5" /> Processed Returns</p>
              <p className="mt-1 text-2xl font-semibold">{report.returns.count}</p>
              <p className="text-sm text-muted-foreground">{report.returns.note}</p>
            </div>
          </section>

          {/* Cancelled purchases */}
          <section className="mt-4 rounded-sm border bg-card p-4 shadow-sm">
            <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Cancelled Purchases</p>
            <p className="mt-1 text-2xl font-semibold">{report.cancelledPurchases.count}</p>
            <p className="text-sm text-muted-foreground">Worth {formatKes(report.cancelledPurchases.value)} — never counted toward capital invested or supplier spend.</p>
          </section>

          {/* Debtors, Creditors & Expected Profit */}
          <section className="mt-6 overflow-hidden rounded-sm border bg-card shadow-sm">
            <header className="border-b border-l-4 border-l-accent p-4"><h2 className="font-display text-lg font-semibold leading-tight">Debtors, Creditors &amp; Expected Profit</h2><p className="text-xs text-muted-foreground">A live snapshot as of today — not scoped to the period selected above.</p></header>
            <div className="grid gap-3 p-4 sm:grid-cols-3">
              <div className="rounded-sm border bg-secondary/5 p-4">
                <p className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-secondary"><LuUsers className="size-3.5" /> Debtors</p>
                <p className="mt-1 text-2xl font-semibold">{formatKes(report.debtors.total)}</p>
                <p className="text-xs text-muted-foreground">Unpaid balances owed to you — customer credit + unsettled room bills</p>
              </div>
              <div className="rounded-sm border bg-destructive/5 p-4">
                <p className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-destructive"><LuTriangleAlert className="size-3.5" /> Creditors</p>
                <p className="mt-1 text-2xl font-semibold">{formatKes(report.creditors.total)}</p>
                <p className="text-xs text-muted-foreground">Unpaid balances you owe suppliers — {report.creditors.top.length} supplier{report.creditors.top.length === 1 ? '' : 's'}</p>
              </div>
              <div className={cn('rounded-sm border p-4', report.expectedProfit >= 0 ? 'bg-success/5' : 'bg-destructive/5')}>
                <p className={cn('flex items-center gap-2 text-xs font-semibold uppercase tracking-wide', report.expectedProfit >= 0 ? 'text-success' : 'text-destructive')}><LuTrendingUp className="size-3.5" /> Expected Profit</p>
                <p className="mt-1 text-2xl font-semibold">{formatKes(report.expectedProfit)}</p>
                <p className="text-xs text-muted-foreground">Net Profit + money owed to you − money you owe</p>
              </div>
            </div>
            <div className="grid gap-4 border-t p-4 sm:grid-cols-2">
              <div>
                <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Who owes you</p>
                {report.debtors.customers.top.length === 0 && report.debtors.unsettledFolios.top.length === 0 ? (
                  <p className="text-sm text-muted-foreground">Nobody owes you right now.</p>
                ) : (
                  <div className="space-y-1.5">
                    {report.debtors.customers.top.map((c) => <RowLine key={c.id} label={c.name} value={formatKes(c.balance)} />)}
                    {report.debtors.unsettledFolios.top.map((f) => <RowLine key={f.folioNo} label={`${f.guestName} (${f.reservationNo})`} value={formatKes(f.balance)} />)}
                  </div>
                )}
              </div>
              <div>
                <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Who you owe</p>
                {report.creditors.top.length === 0 ? (
                  <p className="text-sm text-muted-foreground">You don't owe any supplier right now.</p>
                ) : (
                  <div className="space-y-1.5">{report.creditors.top.map((s) => <RowLine key={s.id} label={s.name} value={formatKes(s.balance)} />)}</div>
                )}
              </div>
            </div>
          </section>

          {/* Tax breakdown */}
          {report.taxBreakdown.length > 0 && (
            <section className="mt-6 overflow-hidden rounded-sm border bg-card shadow-sm">
              <header className="border-b border-l-4 border-l-accent p-4"><h2 className="font-display text-lg font-semibold leading-tight">Tax Breakdown</h2><p className="text-xs text-muted-foreground">Tax collected this period, by rate — see the standalone Products report for a per-item view.</p></header>
              <table className="w-full text-left text-sm">
                <thead className="bg-primary text-xs uppercase text-primary-foreground"><tr><th className="px-4 py-2.5">Treatment</th><th className="px-4 py-2.5 text-right">Net</th><th className="px-4 py-2.5 text-right">Tax</th><th className="px-4 py-2.5 text-right">Gross</th></tr></thead>
                <tbody>{report.taxBreakdown.map((t) => (
                  <tr key={t.key} className="border-t"><td className="px-4 py-2.5 font-medium">{t.label}</td><td className="px-4 py-2.5 text-right tabular-nums">{formatKes(t.net)}</td><td className="px-4 py-2.5 text-right tabular-nums">{formatKes(t.tax)}</td><td className="px-4 py-2.5 text-right tabular-nums font-semibold">{formatKes(t.gross)}</td></tr>
                ))}</tbody>
              </table>
            </section>
          )}
        </>
      )}
      {employeeBreakdown && (
        <ShiftSummaryModal
          title="Sales breakdown"
          session={employeeBreakdown.session}
          summary={employeeBreakdown.summary}
          readOnly
          onClose={() => setEmployeeBreakdown(null)}
        />
      )}
    </div>
  )
}

function ActivityTable({ headers, rows }: { headers: string[]; rows: React.ReactNode[][] }) {
  if (rows.length === 0) return <p className="text-sm text-muted-foreground">None in this period.</p>
  return (
    <div className="max-h-80 overflow-auto rounded-sm border">
      <table className="w-full text-left text-sm">
        <thead className="sticky top-0 bg-primary text-xs uppercase text-primary-foreground"><tr>{headers.map((h) => <th key={h} className="px-4 py-2">{h}</th>)}</tr></thead>
        <tbody>{rows.map((cells, i) => <tr key={i} className="border-t">{cells.map((cell, j) => <td key={j} className="px-4 py-2">{cell}</td>)}</tr>)}</tbody>
      </table>
    </div>
  )
}

function BreakdownSection({ title, note, rows, children }: { title: string; note?: string; rows: { key: string; label: string; value: number; percent: number }[]; children: React.ReactNode }) {
  return (
    <section className="mt-6 overflow-hidden rounded-sm border bg-card shadow-sm">
      <header className="border-b border-l-4 border-l-accent p-4"><h2 className="font-display text-lg font-semibold leading-tight">{title}</h2>{note && <p className="text-xs text-muted-foreground">{note}</p>}</header>
      {rows.length === 0 ? (
        <p className="p-6 text-center text-sm text-muted-foreground">No activity in this period.</p>
      ) : (
        <>
          <div className="space-y-3 p-4">
            {rows.map((r) => (
              <div key={r.key}>
                <div className="flex items-center justify-between text-sm"><span className="font-medium">{r.label}</span><span className="tabular-nums font-semibold">{formatKes(r.value)}</span></div>
                <div className="mt-1 h-2 overflow-hidden rounded-full bg-muted"><div className="h-full rounded-full bg-secondary" style={{ width: `${Math.min(100, Math.max(0, r.percent))}%` }} /></div>
              </div>
            ))}
          </div>
          <div className="overflow-x-auto border-t">{children}</div>
        </>
      )}
    </section>
  )
}

function PlainStat({ label, value, icon }: { label: string; value: string | number; icon: React.ReactNode }) {
  return (
    <div className="rounded-sm border bg-card p-4 shadow-sm">
      <div className="flex items-center justify-between gap-3">
        <span className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">{label}</span>
        <span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground">{icon}</span>
      </div>
      <p className="mt-3 font-display text-2xl font-semibold tabular-nums">{value}</p>
    </div>
  )
}

function RowLine({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-center justify-between rounded-sm border bg-muted/30 px-3 py-2 text-sm">
      <span className="truncate">{label}</span>
      <span className="shrink-0 font-semibold tabular-nums">{value}</span>
    </div>
  )
}
