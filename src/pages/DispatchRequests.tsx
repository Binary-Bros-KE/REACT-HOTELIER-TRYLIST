import { useCallback, useEffect, useMemo, useState } from 'react'
import { LuBan, LuCircleAlert, LuList, LuLoaderCircle, LuPackageCheck, LuPencil, LuPrinter, LuRefreshCw, LuSearch, LuStore, LuX } from 'react-icons/lu'
import { api } from '@/lib/api'
import { cn } from '@/lib/utils'
import { printDispatchSlip, type DispatchSlip } from '@/lib/thermalPrinter'
import type { ReceiptProfile } from '@/components/pos/OrderReceipt'
import { useToast } from '@/components/ui/Toast'
import ActionButton from '@/components/ui/ActionButton'
import Button from '@/components/ui/Button'
import ModalShell from '@/components/ui/ModalShell'
import PageBanner from '@/components/ui/PageBanner'
import MorningGuestReport from '@/components/reception/MorningGuestReport'
import { sectionModuleEnabled } from '@/config/navigation'
import { useAppSelector } from '@/store/hooks'
import StatCard from '@/components/ui/StatCard'
import StatusPill from '@/components/ui/StatusPill'
import RecipeEditModal, { type RecipeDetail, type RecipeProduct } from '@/components/recipes/RecipeEditModal'
import VariantStockEditor, { stockFromVariant, stockPayload, type RecipeInfo, type VariantStock } from '@/components/menu/VariantStockEditor'

type Item = { id: string; productId: string; productName: string; requestedQty: string | number; dispatchedQty: string | number | null; storeQty?: number; product?: { unit: string } }
type Dish = {
  name: string
  quantity: number
  totalPrice?: string | number | null
  menuItemId: string | null
  variantId: string | null
  recipeId: string | null
  stockSource: string | null
  ingredients: { productId: string; name: string; quantity: number; unit: string; storeQty: number }[]
}
type Request = {
  id: string
  requestNo: string
  status: 'REQUESTED' | 'DISPATCHED' | 'REJECTED' | 'CANCELLED'
  orderNumber: number
  requestedAt: string
  requestedByName: string | null
  respondedAt: string | null
  respondedByName: string | null
  rejectReason: string | null
  note: string | null
  orderKind?: 'NEW_ORDER' | 'UPDATED_ORDER'
  rungUpBy: string | null
  existingDishes?: Dish[]
  dishes: Dish[]
  items: Item[]
  fromLocation: { name: string }
  toLocation: { name: string }
  order: { status: string; table: { label: string } | null }
}
type Tab = 'pending' | 'history'
type Filters = { search: string; employeeId: string; toLocationId: string; historyStatus: '' | 'DISPATCHED' | 'REJECTED' | 'CANCELLED'; from: string; to: string }
const NO_FILTERS: Filters = { search: '', employeeId: '', toLocationId: '', historyStatus: '', from: '', to: '' }
type RecipeEdit = { requestId: string; recipe: RecipeDetail; products: RecipeProduct[] }
type Variant = {
  id: string
  menuItemId: string
  name: string
  sku: string | null
  price: string
  stockProductId: string | null
  stockQtyPerUnit: string | null
  recipeId: string | null
  recipe: RecipeInfo | null
  ingredientOverrides: { productId: string; quantity: string | number; isRemoved: boolean; product: { id: string; name: string; unit: string } }[]
}
type VariantEdit = { requestId: string; variant: Variant; stock: VariantStock; recipes: RecipeInfo[]; products: RecipeProduct[] }

const POLL_MS = 10_000
const qty = (value: string | number) => Number(value).toLocaleString('en-KE', { maximumFractionDigits: 3 })
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString('en-KE', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—')
const STATUS_TONE = { REQUESTED: 'warning', DISPATCHED: 'success', REJECTED: 'danger', CANCELLED: 'muted' } as const
const STATUS_LABEL = { REQUESTED: 'Waiting', DISPATCHED: 'Dispatched', REJECTED: 'Rejected', CANCELLED: 'Cancelled' } as const
// A request cancelled while its order lives on was withdrawn by the kitchen
// (the order is still in the queue); only a cancelled order reads as Cancelled.
const statusLabel = (request: Pick<Request, 'status' | 'order'>) =>
  request.status === 'CANCELLED' && request.order.status !== 'CANCELLED' ? 'Withdrawn' : STATUS_LABEL[request.status]
const STOCK_EPSILON = 0.000001

function dishKeyFor(dish: Dish, index: number) {
  return `${index}:${dish.menuItemId ?? 'item'}:${dish.variantId ?? 'base'}`
}

function dishRowKey(dish: Dish, index: number, productId: string) {
  return `${dishKeyFor(dish, index)}:${productId}`
}

function buildDishAllocations(dishes: Dish[]) {
  const consumed = new Map<string, number>()
  const rows = new Map<string, { available: number; defaultSend: number; short: boolean }>()
  dishes.forEach((dish, dishIndex) => {
    dish.ingredients.forEach((ingredient) => {
      const used = consumed.get(ingredient.productId) ?? 0
      const available = Math.max(ingredient.storeQty - used, 0)
      // Send starts at what was asked, never a guess at what the store can manage. When that's more
      // than is there, the line is flagged and dispatch waits until the storekeeper sets it
      // themselves (to what they're really sending, or 0) - the server refuses it too.
      const defaultSend = ingredient.quantity
      rows.set(dishRowKey(dish, dishIndex, ingredient.productId), {
        available,
        defaultSend,
        short: available + STOCK_EPSILON < ingredient.quantity,
      })
      consumed.set(ingredient.productId, used + Math.min(defaultSend, available))
    })
  })
  return rows
}

/**
 * The order read dish by dish: each dish, then the stock ingredients it takes,
 * with what the dish asks for and what the store holds. When `sending` is given,
 * each ingredient also gets the quantity the store will send. Send quantities
 * are keyed by dish row, not product, so the same product used by two dishes
 * can be shorted on one dish without changing the other.
 */
function DishList({
  dishes,
  requesting,
  sending,
  onEditDishStock,
}: {
  dishes: Dish[]
  requesting: boolean
  sending?: { quantities: Record<string, string>; onChange: (rowKey: string, value: string) => void; over?: Set<string> }
  onEditDishStock?: (dish: Dish) => void
}) {
  const allocations = useMemo(() => buildDishAllocations(dishes), [dishes])
  if (dishes.length === 0) return null
  return (
    <div className="mt-3 space-y-4">
      {dishes.map((dish, index) => {
        const dishKey = dishKeyFor(dish, index)
        return (
        <div key={dishKey} className="border-l-4 border-accent pl-3">
          <div className="flex items-center justify-between gap-2">
            <p className="font-semibold">{qty(dish.quantity)} × {dish.name}</p>
            {onEditDishStock && dish.recipeId && requesting && (
              <button type="button" onClick={() => onEditDishStock(dish)} className="inline-flex items-center gap-1 text-xs font-semibold text-secondary hover:underline"><LuPencil className="size-3" /> Edit stock</button>
            )}
          </div>
          {dish.stockSource && <p className="mt-0.5 text-[11px] font-medium text-muted-foreground">{dish.stockSource}</p>}
          {dish.ingredients.length === 0 ? (
            <p className="mt-1 text-xs italic text-muted-foreground">No stock ingredients</p>
          ) : (
            <table className="mt-1 w-full text-sm">
              <thead>
                <tr className="text-left text-[10px] uppercase tracking-wider text-muted-foreground">
                  <th className="py-1 font-semibold">Ingredient</th>
                  <th className="py-1 text-right font-semibold">Asked</th>
                  {requesting && <th className="py-1 text-right font-semibold">Available</th>}
                  {sending && <th className="w-24 py-1 text-right font-semibold">Send</th>}
                </tr>
              </thead>
              <tbody>
                {dish.ingredients.map((g) => {
                  const rowKey = `${dishKey}:${g.productId}`
                  const allocation = allocations.get(rowKey) ?? { available: g.storeQty, defaultSend: Math.min(g.quantity, g.storeQty), short: g.storeQty + STOCK_EPSILON < g.quantity }
                  const short = requesting && allocation.short
                  return (
                    <tr key={rowKey} className="border-t border-dashed">
                      <td className="py-1">{g.name} <span className="text-xs text-muted-foreground">{g.unit}</span></td>
                      <td className="py-1 text-right tabular-nums">{qty(g.quantity)}</td>
                      {requesting && <td className={cn('py-1 text-right tabular-nums', short && 'font-semibold text-destructive')}>{qty(allocation.available)}</td>}
                      {sending && (
                        <td className="py-1 text-right">
                          <input type="number" min="0" step="any" className={cn('input h-7 w-20 text-right', sending.over?.has(g.productId) && 'border-2 border-destructive text-destructive')} value={sending.quantities[rowKey] ?? ''} onChange={(e) => sending.onChange(rowKey, e.target.value)} />
                        </td>
                      )}
                    </tr>
                  )
                })}
              </tbody>
            </table>
          )}
        </div>
        )
      })}
    </div>
  )
}

/** The store's inbox for kitchen ingredient requests: dispatch (a real stock transfer to the kitchen) or reject. */
export default function DispatchRequests() {
  const toast = useToast()
  // Hotels only: the store sends out the breakfast food, so it needs the rooms on breakfast.
  const hasRooms = sectionModuleEnabled('RECEPTION', useAppSelector((s) => s.tenant.moduleKeys))
  const [tab, setTab] = useState<Tab>('pending')
  const [requests, setRequests] = useState<Request[]>([])
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState('')
  const [dispatching, setDispatching] = useState<Request | null>(null)
  const [rejecting, setRejecting] = useState<Request | null>(null)
  const [viewing, setViewing] = useState<Request | null>(null)
  const [recipeEdit, setRecipeEdit] = useState<RecipeEdit | null>(null)
  const [variantEdit, setVariantEdit] = useState<VariantEdit | null>(null)
  const seen = useState(() => ({ ids: null as Set<string> | null }))[0]
  const [filters, setFilters] = useState<Filters>(NO_FILTERS)
  // Typing in search waits a moment before asking the server.
  const [search, setSearch] = useState('')
  useEffect(() => {
    const timer = window.setTimeout(() => setFilters((f) => (f.search === search.trim() ? f : { ...f, search: search.trim() })), 300)
    return () => window.clearTimeout(timer)
  }, [search])
  const [employees, setEmployees] = useState<{ id: string; firstName: string; lastName: string | null }[]>([])
  const [locations, setLocations] = useState<{ id: string; name: string; isActive?: boolean }[]>([])
  useEffect(() => {
    api<{ employees: { id: string; firstName: string; lastName: string | null }[] }>('/employees').then((r) => setEmployees(r.employees)).catch(() => {})
    api<{ locations: { id: string; name: string; isActive?: boolean }[] }>('/locations').then((r) => setLocations(r.locations.filter((l) => l.isActive !== false))).catch(() => {})
  }, [])
  // Status only applies to History.
  const activeFilters = Object.entries(filters).filter(([key, value]) => value && (key !== 'historyStatus' || tab === 'history'))
  const filtered = activeFilters.length > 0
  const setFilter = (patch: Partial<Filters>) => setFilters((f) => ({ ...f, ...patch }))
  const clearFilters = () => { setSearch(''); setFilters(NO_FILTERS) }
  // A request a filter brings back into view isn't a new arrival.
  useEffect(() => { seen.ids = null }, [filters, seen])

  // Manual print: this device's thermal printer if it has one, else the browser print sheet.
  async function printSlip(request: Request) {
    const slip: DispatchSlip = {
      requestNo: request.requestNo,
      orderNumber: request.orderNumber,
      table: request.order.table?.label ?? null,
      from: request.fromLocation.name,
      to: request.toLocation.name,
      requestedByName: request.requestedByName,
      waiterName: request.requestedByName ?? request.rungUpBy,
      rungUpBy: request.rungUpBy,
      requestedAt: request.requestedAt,
      note: request.note,
      kind: request.orderKind ?? ((request.existingDishes?.length ?? 0) > 0 ? 'UPDATED_ORDER' : 'NEW_ORDER'),
      existingDishes: (request.existingDishes ?? []).map((d) => ({ name: d.name, quantity: d.quantity, totalPrice: d.totalPrice, stockSource: d.stockSource, ingredients: d.ingredients.map((g) => ({ name: g.name, quantity: g.quantity, unit: g.unit })) })),
      dishes: request.dishes.map((d) => ({ name: d.name, quantity: d.quantity, totalPrice: d.totalPrice, stockSource: d.stockSource, ingredients: d.ingredients.map((g) => ({ name: g.name, quantity: g.quantity, unit: g.unit })) })),
      items: request.items.map((i) => ({ name: i.productName, quantity: Number(i.requestedQty), unit: i.product?.unit ?? '' })),
    }
    try {
      const { profile } = await api<{ profile: ReceiptProfile }>('/business-profile').catch(() => ({ profile: null as unknown as ReceiptProfile }))
      await printDispatchSlip(slip, profile ?? null)
    } catch (cause) { toast.error(cause instanceof Error ? cause.message : 'Could not print the slip') }
  }

  const load = useCallback(async (quiet = false) => {
    if (quiet) setRefreshing(true); else setLoading(true)
    try {
      const query = new URLSearchParams(activeFilters)
      if (tab === 'history') query.set('status', 'history')
      const data = await api<{ requests: Request[] }>(`/dispatch-requests${query.size ? `?${query}` : ''}`)
      if (tab === 'pending') {
        // Announce requests that arrived since the last poll.
        if (seen.ids) {
          const fresh = data.requests.filter((r) => !seen.ids!.has(r.id))
          if (fresh.length === 1) toast.info(`New request: order #${fresh[0].orderNumber} needs ingredients`)
          else if (fresh.length > 1) toast.info(`${fresh.length} new kitchen requests`)
        }
        seen.ids = new Set(data.requests.map((r) => r.id))
      }
      setRequests(data.requests); setError('')
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not load dispatch requests') }
    finally { setLoading(false); setRefreshing(false) }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, toast, seen, filters])

  useEffect(() => {
    void load()
    const timer = window.setInterval(() => { if (!document.hidden) void load(true) }, POLL_MS)
    return () => window.clearInterval(timer)
  }, [load])

  // Opens the stock setup that actually drives this dish. Variant recipes can
  // have invisible overrides, so editing only the base recipe would lie.
  async function openDishStock(requestId: string, dish: Dish) {
    try {
      if (dish.variantId && dish.menuItemId) {
        const [v, r, p] = await Promise.all([
          api<{ variants: Variant[] }>(`/menu-items/${dish.menuItemId}/variants`),
          api<{ recipes: RecipeInfo[] }>('/recipes'),
          api<{ products: RecipeProduct[] }>('/products?active=true'),
        ])
        const variant = v.variants.find((row) => row.id === dish.variantId)
        if (!variant) throw new Error('Variant stock setup was not found')
        setVariantEdit({ requestId, variant, stock: stockFromVariant(variant), recipes: r.recipes, products: p.products })
        return
      }
      if (!dish.recipeId) return
      const [r, p] = await Promise.all([api<{ recipe: RecipeDetail }>(`/recipes/${dish.recipeId}`), api<{ products: RecipeProduct[] }>('/products')])
      setRecipeEdit({ requestId, recipe: r.recipe, products: p.products })
    } catch (cause) { toast.error(cause instanceof Error ? cause.message : 'Could not open the recipe') }
  }

  async function refreshAfterStockEdit(requestId: string) {
    setRecipeEdit(null)
    setVariantEdit(null)
    try {
      const r = await api<{ request: Request }>(`/dispatch-requests/${requestId}/refresh`, { method: 'POST' })
      setDispatching((current) => (current && current.id === requestId ? r.request : current))
      setViewing((current) => (current && current.id === requestId ? r.request : current))
    } catch (cause) { toast.error(cause instanceof Error ? cause.message : 'Could not refresh the request') }
    void load(true)
  }

  // A corrected recipe rebuilds the waiting request from the order, so the store sees the new list.
  async function recipeSaved() {
    if (!recipeEdit) return
    await refreshAfterStockEdit(recipeEdit.requestId)
  }

  const pendingCount = tab === 'pending' ? requests.length : null

  return (
    <div className="dashboard-square mx-auto max-w-7xl px-6 py-8 sm:px-8 lg:px-10">
      <PageBanner kicker="Inventory" title="Dispatch Requests">
        <StatusPill tone="success">Live sync</StatusPill>
        {hasRooms && <MorningGuestReport />}
        <ActionButton tone="neutral" icon={<LuRefreshCw className={refreshing ? 'animate-spin' : ''} />} title="Refresh" onClick={() => void load(true)} />
      </PageBanner>

      <p className="mt-4 text-sm text-muted-foreground">Every order posted at a kitchen that uses the store lands here automatically. Dispatching takes the stock out of the store for the dishes and lets the chef start cooking. Print the slip to pick and hand over the items.</p>

      <div className="mt-5 flex w-fit border bg-card p-1">
        {([['pending', 'Waiting for you'], ['history', 'History']] as const).map(([key, label]) => (
          <button key={key} type="button" onClick={() => setTab(key)} className={cn('px-4 py-2 text-sm font-semibold transition', tab === key ? 'bg-black text-white' : 'text-muted-foreground hover:bg-muted')}>{label}{key === 'pending' && pendingCount ? ` (${pendingCount})` : ''}</button>
        ))}
      </div>

      <div className="mt-5 flex flex-wrap items-end gap-3 border bg-card p-3">
        <label className="flex flex-col gap-1 text-xs font-bold uppercase tracking-wider text-muted-foreground min-w-[220px] flex-1">
          Search
          <span className="relative">
            <LuSearch className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
            <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Request no. or order no." className="input pl-9 font-normal normal-case tracking-normal" />
          </span>
        </label>
        <label className="flex flex-col gap-1 text-xs font-bold uppercase tracking-wider text-muted-foreground">
          From
          <input type="date" value={filters.from} max={filters.to || undefined} onChange={(e) => setFilter({ from: e.target.value })} className="input w-40 font-normal normal-case tracking-normal" />
        </label>
        <label className="flex flex-col gap-1 text-xs font-bold uppercase tracking-wider text-muted-foreground">
          To
          <input type="date" value={filters.to} min={filters.from || undefined} onChange={(e) => setFilter({ to: e.target.value })} className="input w-40 font-normal normal-case tracking-normal" />
        </label>
        <label className="flex flex-col gap-1 text-xs font-bold uppercase tracking-wider text-muted-foreground">
          Employee
          <select value={filters.employeeId} onChange={(e) => setFilter({ employeeId: e.target.value })} title="Who rang the order up, asked for it, or dispatched it" className="input min-w-44 font-normal normal-case tracking-normal">
            <option value="">All employees</option>
            {employees.map((e) => <option key={e.id} value={e.id}>{e.firstName} {e.lastName ?? ''}</option>)}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-xs font-bold uppercase tracking-wider text-muted-foreground">
          For
          <select value={filters.toLocationId} onChange={(e) => setFilter({ toLocationId: e.target.value })} className="input min-w-40 font-normal normal-case tracking-normal">
            <option value="">All kitchens</option>
            {locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
          </select>
        </label>
        {tab === 'history' && (
          <label className="flex flex-col gap-1 text-xs font-bold uppercase tracking-wider text-muted-foreground">
            Status
            <select value={filters.historyStatus} onChange={(e) => setFilter({ historyStatus: e.target.value as Filters['historyStatus'] })} className="input font-normal normal-case tracking-normal">
              <option value="">All</option>
              <option value="DISPATCHED">Dispatched</option>
              <option value="REJECTED">Rejected</option>
              <option value="CANCELLED">Cancelled</option>
            </select>
          </label>
        )}
        {filtered && <ActionButton tone="neutral" icon={<LuX />} onClick={clearFilters}>Clear</ActionButton>}
      </div>

      {tab === 'pending' && <section className="mt-5 grid gap-4 sm:grid-cols-2"><StatCard tone={requests.length ? 'warn' : undefined} index={0} label="Waiting for dispatch" value={requests.length} icon={<LuStore />} /></section>}

      {error && <div className="mt-4 flex items-center gap-2 bg-destructive/10 p-3 text-sm text-destructive"><LuCircleAlert /> {error}</div>}

      {loading ? <div className="p-16 text-center"><LuLoaderCircle className="mx-auto animate-spin" /></div>
        : requests.length === 0 ? <div className="mt-5 border border-dashed p-16 text-center text-sm text-muted-foreground">{filtered ? 'No requests match these filters.' : tab === 'pending' ? 'No kitchen requests waiting. New ones appear here automatically.' : 'No dispatch history yet.'}</div>
        : (
          <div className="mt-5 grid gap-4 lg:grid-cols-2">
            {requests.map((request) => {
              const waiting = request.status === 'REQUESTED'
              return (
                <article key={request.id} className="flex flex-col border bg-card p-4 shadow-sm">
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <p className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">{request.requestNo}</p>
                      <h3 className="font-display text-lg font-semibold">Order #{request.orderNumber}{request.order.table ? ` · ${request.order.table.label}` : ''}</h3>
                      <p className="text-xs text-muted-foreground">{request.rungUpBy ? `Rung up by ${request.rungUpBy} · ` : ''}{request.fromLocation.name} → {request.toLocation.name}</p>
                    </div>
                    <StatusPill tone={STATUS_TONE[request.status]}>{statusLabel(request)}</StatusPill>
                  </div>
                  {/* The dishes and their ingredients are in View items, not repeated on the card. */}
                  <p className="mt-3 text-sm text-muted-foreground">
                    {request.dishes.length > 0
                      ? request.dishes.map((dish) => `${qty(dish.quantity)} × ${dish.name}`).join(" · ")
                      : "No dishes recorded"}
                    {request.items.length > 0 && <span className="block text-xs">{request.items.length} item{request.items.length === 1 ? "" : "s"} asked from the store</span>}
                  </p>
                  <p className="mt-3 text-xs text-muted-foreground">
                    Requested {when(request.requestedAt)}{request.requestedByName ? ` by ${request.requestedByName}` : ''}
                    {request.status !== 'REQUESTED' && request.respondedAt ? ` · ${statusLabel(request).toLowerCase()} ${when(request.respondedAt)}${request.respondedByName ? ` by ${request.respondedByName}` : ''}` : ''}
                  </p>
                  {request.rejectReason && <p className="mt-1 text-xs text-destructive">Reason: {request.rejectReason}</p>}
                  <div className="mt-auto flex flex-wrap gap-2 pt-4">
                    {waiting && <ActionButton tone="success" icon={<LuPackageCheck />} onClick={() => setDispatching(request)}>Dispatch</ActionButton>}
                    {waiting && <ActionButton tone="danger" icon={<LuBan />} onClick={() => setRejecting(request)}>Reject</ActionButton>}
                    <ActionButton tone="neutral" icon={<LuList />} onClick={() => setViewing(request)}>View items</ActionButton>
                    <ActionButton tone="neutral" icon={<LuPrinter />} onClick={() => void printSlip(request)}>Print slip</ActionButton>
                  </div>
                </article>
              )
            })}
          </div>
        )}

      {dispatching && <DispatchModal request={dispatching} onClose={() => setDispatching(null)} onDishStock={(dish) => void openDishStock(dispatching.id, dish)} onDone={() => { setDispatching(null); toast.success('Dispatched to the kitchen'); void load(true) }} />}
      {viewing && <ItemsModal request={viewing} onClose={() => setViewing(null)} onPrint={() => void printSlip(viewing)} onEditDishStock={(dish) => void openDishStock(viewing.id, dish)} />}
      {rejecting && <RejectModal request={rejecting} onClose={() => setRejecting(null)} onDone={() => { setRejecting(null); toast.success('Request rejected'); void load(true) }} />}
      {recipeEdit && <RecipeEditModal recipe={recipeEdit.recipe} products={recipeEdit.products} onClose={() => setRecipeEdit(null)} onSaved={() => void recipeSaved()} />}
      {variantEdit && <VariantStockModal edit={variantEdit} onChange={(stock) => setVariantEdit({ ...variantEdit, stock })} onClose={() => setVariantEdit(null)} onSaved={(requestId) => void refreshAfterStockEdit(requestId)} />}
    </div>
  )
}

function DispatchModal({ request, onClose, onDone, onDishStock }: { request: Request; onClose: () => void; onDone: () => void; onDishStock: (dish: Dish) => void }) {
  const toast = useToast()
  // Quantities are per visible dish ingredient row. We aggregate by product
  // only at submit time because the backend dispatch item is still per product.
  const [quantities, setQuantities] = useState<Record<string, string>>({})
  const [saving, setSaving] = useState(false)
  const allocations = useMemo(() => buildDishAllocations(request.dishes), [request.dishes])
  const dishLines = useMemo(() => request.dishes.flatMap((dish, dishIndex) => {
    return dish.ingredients.map((ingredient) => ({
      ...ingredient,
      rowKey: dishRowKey(dish, dishIndex, ingredient.productId),
    }))
  }), [request.dishes])
  const askedByProduct = useMemo(() => {
    const totals = new Map<string, number>()
    for (const item of request.items) totals.set(item.productId, Number(item.requestedQty))
    return totals
  }, [request.items])
  const defaultSendForRow = (rowKey: string, asked: number) => allocations.get(rowKey)?.defaultSend ?? asked
  const sendForRow = (rowKey: string, asked: number) => (quantities[rowKey] !== undefined ? Number(quantities[rowKey]) : defaultSendForRow(rowKey, asked))
  const sendTotals = useMemo(() => {
    const totals = new Map<string, number>()
    if (dishLines.length === 0) {
      for (const item of request.items) totals.set(item.productId, quantities[item.id] !== undefined ? Number(quantities[item.id]) : Number(item.requestedQty))
      return totals
    }
    for (const line of dishLines) totals.set(line.productId, (totals.get(line.productId) ?? 0) + sendForRow(line.rowKey, line.quantity))
    return totals
  }, [allocations, dishLines, quantities, request.items])
  const partial = [...askedByProduct].some(([productId, asked]) => (sendTotals.get(productId) ?? 0) < asked)
  // What the store holds of each product; sending more than that is refused until the storekeeper sets it.
  const storeByProduct = useMemo(() => {
    const held = new Map<string, number>()
    for (const item of request.items) if (item.storeQty !== undefined) held.set(item.productId, item.storeQty)
    for (const line of dishLines) held.set(line.productId, line.storeQty)
    return held
  }, [dishLines, request.items])
  const overStock = new Set([...sendTotals].filter(([productId, send]) => send > (storeByProduct.get(productId) ?? Infinity) + STOCK_EPSILON).map(([productId]) => productId))
  const overNames = [...new Set([...dishLines.filter((l) => overStock.has(l.productId)).map((l) => l.name), ...request.items.filter((i) => overStock.has(i.productId)).map((i) => i.productName)])]
  const anything = [...sendTotals.values()].some((send) => send > 0)

  function setSend(rowKey: string, value: string) {
    setQuantities((q) => ({ ...q, [rowKey]: value }))
  }

  async function save() {
    setSaving(true)
    try {
      const items = request.items.map((i) => ({ itemId: i.id, quantity: sendTotals.get(i.productId) || 0 }))
      await api(`/dispatch-requests/${request.id}/dispatch`, { method: 'POST', body: JSON.stringify({ items }) })
      onDone()
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : 'Could not dispatch')
      // The list has moved on since this modal opened: there's nothing to retry against here.
      if (cause instanceof Error && (cause as Error & { code?: string }).code === 'REQUEST_STALE') onClose()
      setSaving(false)
    }
  }

  // The sending view shows the same quantities the card did, plus the send column.
  const sending = {
    quantities: dishLines.length > 0
      ? Object.fromEntries(dishLines.map((line) => [line.rowKey, quantities[line.rowKey] ?? String(defaultSendForRow(line.rowKey, line.quantity))]))
      : Object.fromEntries(request.items.map((item) => [item.id, quantities[item.id] ?? String(Number(item.requestedQty))])),
    onChange: setSend,
    over: overStock,
  }

  return (
    <ModalShell kicker={request.requestNo} title={`Dispatch for order #${request.orderNumber}`} subtitle={`${request.fromLocation.name} → ${request.toLocation.name}${request.rungUpBy ? ` · rung up by ${request.rungUpBy}` : ''}`} onClose={onClose} size="md"
      footer={<Button onClick={() => void save()} disabled={!anything || saving || overStock.size > 0}>{saving ? 'Dispatching…' : 'Dispatch to kitchen'}</Button>}>
      <div className="space-y-3 p-5">
        <DishList dishes={request.dishes} requesting sending={sending} onEditDishStock={onDishStock} />
        {overStock.size > 0 && (
          <p className="border border-destructive/40 bg-destructive/10 p-2.5 text-xs font-semibold text-destructive">
            Not enough in {request.fromLocation.name} for {overNames.join(', ')} to dispatch
          </p>
        )}
        {partial && <p className="text-xs text-warning">You are sending less than was asked. The kitchen may not be able to finish the order.</p>}
        <p className="text-xs text-muted-foreground">This takes the sent items out of {request.fromLocation.name} and is recorded in the stock ledger.</p>
      </div>
    </ModalShell>
  )
}

function VariantStockModal({ edit, onChange, onClose, onSaved }: { edit: VariantEdit; onChange: (stock: VariantStock) => void; onClose: () => void; onSaved: (requestId: string) => void }) {
  const toast = useToast()
  const [saving, setSaving] = useState(false)
  const productOptions = useMemo(() => edit.products.map((p) => ({ value: p.id, label: p.name, hint: p.unit })), [edit.products])

  async function save() {
    setSaving(true)
    try {
      await api(`/menu-items/${edit.variant.menuItemId}/variants/${edit.variant.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          name: edit.variant.name,
          price: Number(edit.variant.price),
          sku: edit.variant.sku ?? undefined,
          ...stockPayload(edit.stock),
        }),
      })
      toast.success('Variant stock updated.')
      onSaved(edit.requestId)
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : 'Could not update variant stock')
      setSaving(false)
    }
  }

  return (
    <ModalShell
      kicker="Edit variant stock"
      title={edit.variant.name}
      subtitle="This dish uses variant-specific ingredients. These changes affect this variant, then the waiting dispatch request is rebuilt."
      onClose={onClose}
      size="md"
      footer={<Button onClick={() => void save()} disabled={saving}>{saving ? 'Saving...' : 'Save changes'}</Button>}
    >
      <div className="p-5">
        <VariantStockEditor value={edit.stock} onChange={onChange} productOptions={productOptions} recipes={edit.recipes} />
      </div>
    </ModalShell>
  )
}

/** A request on screen, laid out like the store works it: each dish, then the
 * ingredients it asks for. Waiting requests keep "Edit stock" per dish; a request with
 * no dish breakdown shows its plain product list. */
function ItemsModal({ request, onClose, onPrint, onEditDishStock }: { request: Request; onClose: () => void; onPrint: () => void; onEditDishStock?: (dish: Dish) => void }) {
  const waiting = request.status === 'REQUESTED'
  const unitOf = (item: Item) => item.product?.unit ?? ''
  // Once dispatched: anything that went out short of what was asked.
  const short = request.status === 'DISPATCHED'
    ? request.items.filter((item) => item.dispatchedQty != null && Number(item.dispatchedQty) + STOCK_EPSILON < Number(item.requestedQty))
    : []
  return (
    <ModalShell kicker={request.requestNo} title={`Order #${request.orderNumber}${request.order.table ? ` · ${request.order.table.label}` : ''}`} subtitle={`${request.fromLocation.name} → ${request.toLocation.name} · ${statusLabel(request)}`} onClose={onClose} size="md"
      footer={<Button variant="secondary" onClick={onPrint}><LuPrinter className="size-4" /> Print slip</Button>}>
      <div className="space-y-4 p-5">
        {request.dishes.length > 0 ? (
          <DishList dishes={request.dishes} requesting={waiting} onEditDishStock={waiting ? onEditDishStock : undefined} />
        ) : request.items.length > 0 ? (
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-[10px] uppercase tracking-wider text-muted-foreground">
                <th className="py-1 font-semibold">Item</th>
                <th className="py-1 text-right font-semibold">Asked</th>
              </tr>
            </thead>
            <tbody>
              {request.items.map((item) => (
                <tr key={item.id} className="border-t border-dashed">
                  <td className="py-1">{item.productName} <span className="text-xs text-muted-foreground">{unitOf(item)}</span></td>
                  <td className="py-1 text-right tabular-nums">{qty(item.requestedQty)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : <p className="border border-dashed p-6 text-center text-sm text-muted-foreground">Nothing recorded on this request.</p>}
        {short.length > 0 && (
          <div className="border border-warning/40 bg-warning/10 p-3 text-sm">
            <p className="font-semibold text-warning">Sent less than asked</p>
            <ul className="mt-1 space-y-0.5 text-xs">
              {short.map((item) => <li key={item.id}>{item.productName}: sent {qty(item.dispatchedQty!)} of {qty(item.requestedQty)} {unitOf(item)}</li>)}
            </ul>
          </div>
        )}
        {request.rejectReason && <p className="text-sm text-destructive">Rejected: {request.rejectReason}</p>}
        {request.note && <p className="text-sm text-muted-foreground">Note: {request.note}</p>}
      </div>
    </ModalShell>
  )
}

function RejectModal({ request, onClose, onDone }: { request: Request; onClose: () => void; onDone: () => void }) {
  const toast = useToast()
  const [reason, setReason] = useState('')
  const [saving, setSaving] = useState(false)
  async function save() {
    setSaving(true)
    try {
      await api(`/dispatch-requests/${request.id}/reject`, { method: 'POST', body: JSON.stringify({ reason }) })
      onDone()
    } catch (cause) { toast.error(cause instanceof Error ? cause.message : 'Could not reject'); setSaving(false) }
  }
  return (
    <ModalShell kicker={request.requestNo} title={`Reject order #${request.orderNumber}`} onClose={onClose} size="sm"
      footer={<Button variant="danger" onClick={() => void save()} disabled={reason.trim().length < 3 || saving}>{saving ? 'Rejecting…' : 'Reject request'}</Button>}>
      <div className="space-y-3 p-5">
        <label className="block text-sm font-medium">Reason for the kitchen
          <textarea rows={3} className="input mt-1.5" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Out of stock, expected tomorrow" />
        </label>
        <p className="text-xs text-muted-foreground">The chef sees this reason and can send a new request.</p>
      </div>
    </ModalShell>
  )
}
