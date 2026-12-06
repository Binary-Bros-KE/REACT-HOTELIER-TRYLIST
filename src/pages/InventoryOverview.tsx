import { useCallback, useEffect, useMemo, useState } from 'react'
import { LuBox, LuCircleAlert, LuLoaderCircle, LuPackageX, LuTriangleAlert, LuWallet } from 'react-icons/lu'
import { api, hasApiTenant } from '@/lib/api'
import PageBanner from '@/components/ui/PageBanner'
import { useToast } from '@/components/ui/Toast'
import StatCard from '@/components/ui/StatCard'
import { cn } from '@/lib/utils'
import { packAndUnit } from '@/components/ui/PackQtyInput'
import SearchableSelect from '@/components/ui/SearchableSelect'
import PrintReportButton from '@/components/documents/PrintReportButton'
import type { ReportDocData, ReportSection } from '@/components/documents/pdf'
import { productTagLabel } from '@/lib/productTags'
import LocationMovements from '@/components/inventory/LocationMovements'
import { useAppSelector } from '@/store/hooks'

type Location = { id: string; name: string }
type CategoryBucket = { category: string; units: number; value: number; percent: number }
type StockProduct = {
  productId: string
  name: string
  sku: string | null
  category: string | null
  quantity: number
  unit: string
  unitCost: number
  packSize: number | null
  packLabel: string | null
  packUnit: { id: string; name: string } | null
  value: number
  sellingPrice: number | null
  sellingValue: number | null
  /** Over the report period: stock at its start, what came in, what left for orders. */
  opening: number
  added: number
  sold: number
  low: boolean
  out: boolean
}
type Summary = { totalProducts: number; totalUnits: number; lowStockCount: number; outOfStockCount: number; stockValue: number; byCategory: CategoryBucket[] }
type LocationOverview = Summary & { locationId: string; name: string; type: string; products: StockProduct[] }
type Overview = { mode: 'live' | 'asOf'; asOfDate: string; from: string; overall: Summary; locations: LocationOverview[] }

const formatKes = (value: number) => `KSh ${value.toLocaleString('en-KE', { maximumFractionDigits: 0 })}`
const stockQty = (product: StockProduct) => packAndUnit(product.quantity, Number(product.packSize) || 0, product.packLabel ?? '', product.packUnit?.name ?? product.unit)
const toLocalIso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

const CHART_COLORS = ['#2563eb', '#16a34a', '#db2777', '#d97706', '#0891b2', '#7c3aed', '#dc2626', '#65a30d']

// Printed per category: prices are per UOM (a bottle for pack-tracked stock), so every
// quantity is shown in that same UOM - 2.5 bottles, not 1,875 ml.
const reportTableColumns: ReportSection['columns'] = [
  { label: 'Name', flex: 2.2 }, { label: 'UOM', flex: 0.9 }, { label: 'Cost Price', align: 'right' }, { label: 'Selling', align: 'right' },
  { label: 'Opening', align: 'right' }, { label: 'Added', align: 'right' }, { label: 'Sold', align: 'right' }, { label: 'Closing', align: 'right' },
  { label: 'Stock Cost Value', align: 'right', flex: 1.2 }, { label: 'Stock Selling Value', align: 'right', flex: 1.2 },
]
const uom = (p: StockProduct) => (Number(p.packSize) > 0 ? p.packLabel || 'pack' : p.unit)
const inUom = (p: StockProduct, qty: number) => (Number(p.packSize) > 0 ? qty / Number(p.packSize) : qty).toLocaleString('en-KE', { maximumFractionDigits: 2 })
const reportRow = (p: StockProduct) => [
  p.name, uom(p), formatKes(p.unitCost), p.sellingPrice != null ? formatKes(p.sellingPrice) : '-',
  inUom(p, p.opening), inUom(p, p.added), inUom(p, p.sold), inUom(p, p.quantity),
  formatKes(p.value), p.sellingValue != null ? formatKes(p.sellingValue) : '-',
]
// A product with no stock at any point and no movement in the period is left off the print.
const printable = (p: StockProduct) => [p.opening, p.added, p.sold, p.quantity].some((q) => Math.abs(q) > 0.0005)

function productCategorySections(products: StockProduct[], titleFor: (category: string) => string): ReportSection[] {
  const buckets = new Map<string, StockProduct[]>()
  for (const product of products) {
    const category = product.category ?? 'Uncategorised'
    buckets.set(category, [...(buckets.get(category) ?? []), product])
  }
  return [...buckets.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([category, bucket]) => ({
      title: titleFor(category),
      compact: true,
      columns: reportTableColumns,
      rows: bucket.sort((a, b) => a.name.localeCompare(b.name)).map(reportRow),
      totals: ['Total', '', '', '', '', '', '', '', formatKes(bucket.reduce((n, p) => n + p.value, 0)), formatKes(bucket.reduce((n, p) => n + (p.sellingValue ?? 0), 0))],
    }))
}

function rangeLabelFor(overview: Overview) {
  const fmt = (iso: string) => new Date(`${iso}T12:00:00`).toLocaleDateString('en-KE', { day: 'numeric', month: 'long', year: 'numeric' })
  const end = overview.mode === 'live' ? 'now' : fmt(overview.asOfDate)
  return overview.from === overview.asOfDate ? `${fmt(overview.from)} (opening at the start of the day, closing ${overview.mode === 'live' ? 'now' : 'at its end'})` : `${fmt(overview.from)} to ${end}`
}

// One operation's section on its own: only the products tagged for it.
function buildSectionDoc(overview: Overview, loc: LocationOverview): ReportDocData {
  return {
    reportTitle: `${loc.name} Stock`,
    kicker: 'Inventory Report',
    rangeLabel: rangeLabelFor(overview),
    generatedAt: new Date().toISOString(),
    cards: [
      { label: 'Products', value: loc.totalProducts.toLocaleString() },
      { label: 'Units On Hand', value: loc.totalUnits.toLocaleString() },
      { label: 'Low Stock', value: loc.lowStockCount.toLocaleString(), hint: 'At or below reorder level' },
      { label: 'Out of Stock', value: loc.outOfStockCount.toLocaleString() },
      { label: 'Stock Value', value: formatKes(loc.stockValue) },
    ],
    sections: productCategorySections(loc.products.filter(printable), (category) => `${category} - ${loc.name} products (${productTagLabel(loc.type)})`),
  }
}

function buildReportDoc(overview: Overview): ReportDocData {
  const o = overview.overall
  return {
    reportTitle: 'Inventory Report',
    kicker: 'Reports',
    rangeLabel: rangeLabelFor(overview),
    generatedAt: new Date().toISOString(),
    cards: [
      { label: 'Total Products', value: o.totalProducts.toLocaleString() },
      { label: 'Total Units On Hand', value: o.totalUnits.toLocaleString() },
      { label: 'Low Stock', value: o.lowStockCount.toLocaleString(), hint: 'At or below reorder level' },
      { label: 'Out of Stock', value: o.outOfStockCount.toLocaleString() },
      { label: 'Stock Value', value: formatKes(o.stockValue) },
    ],
    sections: [
      { title: 'Stock Value by Category', columns: [{ label: 'Category' }, { label: 'Units', align: 'right' }, { label: 'Value', align: 'right' }, { label: '% of Total', align: 'right' }], rows: o.byCategory.map((c) => [c.category, c.units.toLocaleString(), formatKes(c.value), `${c.percent}%`]) },
      ...overview.locations.flatMap((loc): ReportSection[] => {
        return productCategorySections(loc.products.filter(printable), (category) => `${loc.name} - ${category}`)
      }),
    ],
  }
}

function SetupMessage() {
  return <div className="mx-auto max-w-7xl px-6 py-16 text-center"><p className="text-sm text-muted-foreground">Workspace not resolved yet.</p></div>
}

export default function InventoryOverview() {
  const toast = useToast()
  // Count stock in a location's Stock take (sets the stock to what was counted).
  const role = useAppSelector((s) => s.auth.user?.role)
  const canCount = role?.name === 'Super Admin' || Boolean(role?.permissions.includes('STOCK_TAKE'))
  const [tab, setTab] = useState<'live' | 'asOf' | 'period'>('live')
  const [asOfDate, setAsOfDate] = useState(toLocalIso(new Date()))
  // Period tab: stock as of `asOfDate`, with opening / added / sold counted from `fromDate`.
  const [fromDate, setFromDate] = useState(toLocalIso(new Date()))
  const [locationId, setLocationId] = useState('')
  const [locations, setLocations] = useState<Location[]>([])
  const [overview, setOverview] = useState<Overview | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [locationFilter, setLocationFilter] = useState<Record<string, 'ALL' | 'LOW_OUT'>>({})
  // Each location's card shows its live stock, or switches to its stock movements.
  const [locationView, setLocationView] = useState<Record<string, 'STOCK' | 'MOVEMENTS'>>({})
  const [categoryFilter, setCategoryFilter] = useState('')

  const load = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const query = new URLSearchParams()
      if (tab !== 'live') query.set('asOfDate', asOfDate)
      if (tab === 'period') query.set('from', fromDate)
      if (locationId) query.set('locationId', locationId)
      const response = await api<Overview>(`/reports/inventory-overview?${query}`)
      setOverview(response)
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : 'Could not load the inventory report'
      setError(message)
      toast.error(message)
    } finally {
      setLoading(false)
    }
  }, [tab, asOfDate, fromDate, locationId, toast])

  useEffect(() => { void load() }, [load])
  useEffect(() => { api<{ locations: Location[] }>('/locations').then((r) => setLocations(r.locations)).catch(() => {}) }, [])

  const maxCategoryValue = useMemo(() => Math.max(1, ...(overview?.overall.byCategory.map((c) => c.value) ?? [1])), [overview])
  const categoryOptions = useMemo(() => {
    const names = new Set<string>()
    let hasUncategorized = false
    for (const loc of overview?.locations ?? []) {
      for (const product of loc.products) {
        if (product.category) names.add(product.category)
        else hasUncategorized = true
      }
    }
    return [
      { value: '', label: 'All categories' },
      ...[...names].sort((a, b) => a.localeCompare(b)).map((name) => ({ value: name, label: name })),
      ...(hasUncategorized ? [{ value: '__uncategorized__', label: 'Uncategorized' }] : []),
    ]
  }, [overview])
  const categoryMatches = (product: StockProduct) => !categoryFilter || (categoryFilter === '__uncategorized__' ? !product.category : product.category === categoryFilter)

  if (!hasApiTenant()) return <SetupMessage />

  return (
    <div className="dashboard-square mx-auto max-w-7xl px-6 py-6 sm:px-8 sm:py-8 lg:px-10">
      <PageBanner kicker="Reports" title="Inventory Report" />

      <div className="mt-6 flex flex-wrap items-center gap-1 border bg-card p-1 shadow-sm">
        {(['live', 'asOf', 'period'] as const).map((t) => (
          <button key={t} onClick={() => setTab(t)} className={cn('px-4 py-1.5 text-xs font-bold uppercase tracking-wider', tab === t ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-muted')}>
            {t === 'live' ? 'Live' : t === 'asOf' ? 'As Of Date' : 'Period'}
          </button>
        ))}
        {tab === 'period' && (
          <>
            <input type="date" value={fromDate} max={asOfDate} onChange={(e) => setFromDate(e.target.value)} aria-label="From" className="ml-1 rounded-sm border bg-background px-2.5 py-1.5 text-sm outline-none focus:ring-2 focus:ring-ring" />
            <span className="text-xs text-muted-foreground">to</span>
            <input type="date" value={asOfDate} min={fromDate} max={toLocalIso(new Date())} onChange={(e) => setAsOfDate(e.target.value)} aria-label="To" className="rounded-sm border bg-background px-2.5 py-1.5 text-sm outline-none focus:ring-2 focus:ring-ring" />
          </>
        )}
        {tab === 'asOf' && (
          <input type="date" value={asOfDate} max={toLocalIso(new Date())} onChange={(e) => setAsOfDate(e.target.value)} className="ml-1 rounded-sm border bg-background px-2.5 py-1.5 text-sm outline-none focus:ring-2 focus:ring-ring" />
        )}
        <select value={locationId} onChange={(e) => setLocationId(e.target.value)} className="ml-auto border bg-background px-3 py-1.5 text-sm outline-none">
          <option value="">All locations</option>
          {locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
        </select>
        <PrintReportButton data={overview ? buildReportDoc(overview) : null} disabled={loading} />
      </div>

      {error && <div className="mt-5 flex items-center gap-2 rounded-sm border border-destructive/25 bg-destructive/10 p-3 text-sm text-destructive"><LuCircleAlert />{error}</div>}

      {loading || !overview ? (
        <div className="mt-7 flex min-h-64 items-center justify-center gap-2 text-sm text-muted-foreground"><LuLoaderCircle className="animate-spin" /> Loading report…</div>
      ) : (
        <>
          <section className="mt-7 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <StatCard index={0} label="Total products" value={overview.overall.totalProducts.toLocaleString()} icon={<LuBox />} hint="Distinct products with stock, across every location" />
            <StatCard index={1} label="Total units on hand" value={overview.overall.totalUnits.toLocaleString()} icon={<LuWallet />} hint="Every unit, everywhere it's held" />
            <StatCard label="Low stock" value={overview.overall.lowStockCount.toLocaleString()} icon={<LuTriangleAlert />} tone={overview.overall.lowStockCount > 0 ? 'warn' : undefined} hint="At or below reorder level, anywhere" />
            <StatCard label="Out of stock" value={overview.overall.outOfStockCount.toLocaleString()} icon={<LuPackageX />} tone={overview.overall.outOfStockCount > 0 ? 'danger' : undefined} hint="Zero on hand, anywhere" />
          </section>

          <section className="mt-6 overflow-hidden rounded-sm border bg-card shadow-sm">
            <header className="border-b border-l-4 border-l-accent p-4"><h2 className="font-display text-lg font-semibold leading-tight">Stock value by category</h2></header>
            {overview.overall.byCategory.length === 0 ? (
              <p className="p-6 text-center text-sm text-muted-foreground">No stock on hand.</p>
            ) : (
              <>
                <div className="space-y-2 p-4">
                  {overview.overall.byCategory.map((c, i) => (
                    <div key={c.category} className="flex items-center gap-3">
                      <span className="w-36 shrink-0 truncate text-sm">{c.category}</span>
                      <div className="h-5 flex-1 overflow-hidden rounded-sm bg-muted">
                        <div className="h-full rounded-sm" style={{ width: `${Math.max(2, (c.value / maxCategoryValue) * 100)}%`, backgroundColor: CHART_COLORS[i % CHART_COLORS.length] }} />
                      </div>
                      <span className="w-28 shrink-0 text-right text-sm tabular-nums">{formatKes(c.value)}</span>
                    </div>
                  ))}
                </div>
                <div className="overflow-x-auto border-t">
                  <table className="w-full text-left text-sm">
                    <thead className="bg-primary text-xs uppercase tracking-wider text-primary-foreground">
                      <tr><th className="px-4 py-2.5">Category</th><th className="px-4 py-2.5 text-right">Units</th><th className="px-4 py-2.5 text-right">Value</th><th className="px-4 py-2.5 text-right">% of total</th></tr>
                    </thead>
                    <tbody>
                      {overview.overall.byCategory.map((c) => (
                        <tr key={c.category} className="border-t">
                          <td className="px-4 py-3">{c.category}</td>
                          <td className="px-4 py-3 text-right tabular-nums text-muted-foreground">{c.units.toLocaleString()}</td>
                          <td className="px-4 py-3 text-right font-semibold tabular-nums">{formatKes(c.value)}</td>
                          <td className="px-4 py-3 text-right tabular-nums text-muted-foreground">{c.percent}%</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </section>

          <div className="mt-6 space-y-6">
            <div className="rounded-sm border bg-card p-4 shadow-sm">
              <label className="block max-w-sm text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                Category
                <SearchableSelect
                  value={categoryFilter}
                  onChange={setCategoryFilter}
                  options={categoryOptions}
                  placeholder="All categories"
                  searchPlaceholder="Search categories..."
                  emptyText="No categories match."
                  className="mt-1.5 font-normal normal-case tracking-normal"
                />
              </label>
            </div>
            {overview.locations.map((loc) => {
              const filter = locationFilter[loc.locationId] ?? 'ALL'
              const view = locationView[loc.locationId] ?? 'STOCK'
              const categoryRows = loc.products.filter(categoryMatches)
              const rows = filter === 'ALL' ? categoryRows : categoryRows.filter((p) => p.low || p.out)
              return (
                <section key={loc.locationId} className="overflow-hidden rounded-sm border bg-card shadow-sm">
                  <header className="flex flex-wrap items-center justify-between gap-3 border-b border-l-4 border-l-accent p-4">
                    <div className="min-w-0">
                      <h2 className="font-display text-lg font-semibold leading-tight">{loc.name}</h2>
                      <p className="text-xs text-muted-foreground">{productTagLabel(loc.type)} products and everything held here</p>
                    </div>
                    <div className="flex flex-wrap items-center gap-4 text-xs text-muted-foreground">
                      <span><span className="font-semibold text-foreground">{loc.totalProducts}</span> products</span>
                      <span className={cn(loc.lowStockCount > 0 && 'font-semibold text-warning')}>{loc.lowStockCount} low stock</span>
                      <span className={cn(loc.outOfStockCount > 0 && 'font-semibold text-destructive')}>{loc.outOfStockCount} out of stock</span>
                      <span>Stock value <span className="font-semibold text-foreground">{formatKes(loc.stockValue)}</span></span>
                      <div className="inline-flex border p-0.5">
                        {(['STOCK', 'MOVEMENTS'] as const).map((v) => (
                          <button key={v} type="button" onClick={() => setLocationView((s) => ({ ...s, [loc.locationId]: v }))} className={cn('px-3 py-1 text-xs font-bold uppercase tracking-wide', view === v ? 'bg-black text-white' : 'text-muted-foreground hover:bg-muted')}>
                            {v === 'STOCK' ? 'Stock' : 'Stock take'}
                          </button>
                        ))}
                      </div>
                      {view === 'STOCK' && <PrintReportButton data={buildSectionDoc(overview, loc)} disabled={loading} label="Print section" />}
                    </div>
                  </header>
                  {view === 'MOVEMENTS' ? <LocationMovements locationId={loc.locationId} locationName={loc.name} canCount={canCount} /> : (<>
                  <div className="flex gap-1 border-b p-2">
                    {(['ALL', 'LOW_OUT'] as const).map((f) => (
                      <button key={f} onClick={() => setLocationFilter((s) => ({ ...s, [loc.locationId]: f }))} className={cn('rounded-sm px-3 py-1 text-xs font-semibold', filter === f ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-muted')}>
                        {f === 'ALL' ? 'All' : 'Low / out of stock'}
                      </button>
                    ))}
                  </div>
                  {rows.length === 0 ? (
                    <p className="p-6 text-center text-sm text-muted-foreground">{filter === 'ALL' ? 'No stock at this location.' : 'Nothing low or out of stock here.'}</p>
                  ) : (
                    <div className="max-h-96 overflow-auto">
                      <table className="w-full text-left text-sm">
                        <thead className="sticky top-0 bg-primary text-xs uppercase tracking-wider text-primary-foreground">
                          <tr>
                            <th className="px-4 py-2.5">Product</th>
                            <th className="px-4 py-2.5">Category</th>
                            <th className="px-4 py-2.5 text-right">Qty</th>
                            <th className="px-4 py-2.5 text-right">Unit cost</th>
                            <th className="px-4 py-2.5 text-right">Value</th>
                            <th className="px-4 py-2.5 text-right">%</th>
                          </tr>
                        </thead>
                        <tbody>
                          {rows.map((p) => (
                            <tr key={p.productId} className={cn('border-t', p.out && 'bg-destructive/5')}>
                              <td className="px-4 py-3">{p.name}</td>
                              <td className="px-4 py-3 text-muted-foreground">{p.category ?? '—'}</td>
                              <td className="px-4 py-3 text-right tabular-nums">
                                <span className={cn(p.out && 'font-semibold text-destructive')}>{stockQty(p)}</span>
                                {p.out && <span className="ml-1.5 keep-round border border-dashed border-destructive/70 px-1.5 py-0.5 text-[10px] font-bold uppercase text-destructive">Out of stock</span>}
                                {!p.out && p.low && <span className="ml-1.5 keep-round border border-dashed border-warning/70 px-1.5 py-0.5 text-[10px] font-bold uppercase text-warning">Low</span>}
                              </td>
                              <td className="px-4 py-3 text-right tabular-nums text-muted-foreground">{formatKes(p.unitCost)}</td>
                              <td className={cn('px-4 py-3 text-right font-semibold tabular-nums', p.out && 'text-destructive')}>{formatKes(p.value)}</td>
                              <td className="px-4 py-3 text-right tabular-nums text-muted-foreground">{loc.stockValue > 0 ? ((p.value / loc.stockValue) * 100).toFixed(1) : '0.0'}%</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                  </>)}
                </section>
              )
            })}
          </div>
        </>
      )}
    </div>
  )
}
