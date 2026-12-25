import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from "react";
import type { FormEvent } from "react";
import {
  LuBedDouble,
  LuCircleAlert,
  LuCircleCheck,
  LuCoffee,
  LuDoorOpen,
  LuLoaderCircle,
  LuPencil,
  LuPlus,
  LuPrinter,
  LuReceiptText,
  LuSearch,
  LuSettings2,
  LuSparkles,
  LuTrash2,
  LuUsers,
} from "react-icons/lu";

import { api } from "@/lib/api";
import SharedStatCard from "@/components/ui/StatCard";
import ActionButton from "@/components/ui/ActionButton";
import PageBanner from "@/components/ui/PageBanner";
import ModalShell from "@/components/ui/ModalShell";
import StatusPill from "@/components/ui/StatusPill";
import { cn } from "@/lib/utils";
import { TAX_CHOICES, taxChoiceLabel, taxChoiceOf, taxPayload, type BizTax, type TaxChoice } from "@/lib/taxChoices";
import { computeFinancialsFromRows } from "@/lib/orderTotals";
import { useAppSelector } from "@/store/hooks";
import type { DocProfile, RateCardDocData, RateCardType } from "@/components/documents/pdf";

const DocumentViewer = lazy(() => import("@/components/documents/DocumentViewer"));

type RoomStatus = "VACANT" | "OCCUPIED" | "OUT_OF_SERVICE";
type Cleanliness = "CLEAN" | "DIRTY" | "INSPECTING";
type FolioLineItem = {
  id: string;
  amount: string | number;
  quantity: number;
  taxRate?: string | number | null;
  taxMode?: "INCLUSIVE" | "EXCLUSIVE" | null;
  taxTreatment?: "STANDARD" | "ZERO_RATED" | "EXEMPT" | null;
};
type FolioPayment = { id: string; amount: string | number };
type Folio = { lineItems: FolioLineItem[]; payments: FolioPayment[] };
type Stay = {
  id: string;
  checkIn: string;
  checkOut: string;
  customer: { firstName: string; lastName: string | null };
  folio: Folio | null;
};
type UnitOption = { id: string; name: string; systemKey?: string | null; measurementKind?: string | null };
type RateOption = { id: string; name: string; price: string | number; mealPlan?: MealPlan | null; breakfastAdults?: number; unit: UnitOption | null };
type BreakfastSettings = { breakfastAdultPrice: string | number | null; breakfastChildPrice: string | number | null; breakfastLocationId: string | null };
type AuditEmployee = { id: string; firstName: string; lastName: string } | null;
type Room = {
  id: string;
  number: string;
  name: string | null;
  roomType: { id: string; name: string; baseRate: string | number; rates?: RateOption[]; priceUnit?: UnitOption | null };
  floor: string | null;
  wing: string | null;
  notes: string | null;
  capacity: number;
  nightlyRate: string | number;
  status: RoomStatus;
  cleanliness: Cleanliness;
  reservations: Stay[];
  _count: { reservations: number };
  createdAt: string;
  updatedAt: string;
  createdByEmployee: AuditEmployee;
  updatedByEmployee: AuditEmployee;
};
type Summary = {
  total: number;
  vacant: number;
  occupied: number;
  outOfService: number;
  dirty: number;
};
type RoomType = {
  id: string;
  name: string;
  description: string | null;
  capacity: number;
  baseRate: string | number;
  amenities: string[];
  taxRate: string | number | null;
  taxMode: "INCLUSIVE" | "EXCLUSIVE" | null;
  taxTreatment: "STANDARD" | "ZERO_RATED" | "EXEMPT" | null;
  isActive: boolean;
  priceUnit: UnitOption | null;
  rates: RateOption[];
  createdAt: string;
  updatedAt: string;
  createdByEmployee: AuditEmployee;
  updatedByEmployee: AuditEmployee;
};
type MealPlan = "ROOM_ONLY" | "BED_AND_BREAKFAST" | "HALF_BOARD" | "FULL_BOARD";
const MEAL_PLANS: [MealPlan, string][] = [["ROOM_ONLY", "Room only (no breakfast)"], ["BED_AND_BREAKFAST", "Bed & Breakfast"], ["HALF_BOARD", "Half Board (incl. breakfast)"], ["FULL_BOARD", "Full Board (incl. breakfast)"]];
const mealPlanLabel = (plan: MealPlan) => ({ ROOM_ONLY: "room only", BED_AND_BREAKFAST: "B&B", HALF_BOARD: "half board", FULL_BOARD: "full board" })[plan];
type VariantRow = { name: string; price: string; unitId: string; mealPlan: MealPlan | ""; breakfastAdults: string };
type TypeForm = {
  name: string;
  description: string;
  capacity: string;
  price: string;
  unitId: string;
  amenities: string;
  taxChoice: TaxChoice;
  taxRate: string;
  isActive: boolean;
  variants: VariantRow[];
};
// No default values — the inputs carry placeholders instead, so nothing gets
// saved by accident.
const emptyTypeForm: TypeForm = {
  name: "",
  description: "",
  capacity: "",
  price: "",
  unitId: "",
  amenities: "",
  taxChoice: "INHERIT",
  taxRate: "",
  isActive: true,
  variants: [],
};
const emptyVariant: VariantRow = { name: "", price: "", unitId: "", mealPlan: "", breakfastAdults: "0" };
type RoomForm = {
  number: string;
  name: string;
  roomTypeId: string;
  floor: string;
  wing: string;
  notes: string;
  capacity: string;
  nightlyRate: string;
  status: RoomStatus;
  cleanliness: Cleanliness;
};
const emptyForm: RoomForm = {
  number: "",
  name: "",
  roomTypeId: "",
  floor: "",
  wing: "",
  notes: "",
  capacity: "",
  nightlyRate: "",
  status: "VACANT",
  cleanliness: "CLEAN",
};
const formatKes = (value: number) =>
  `KSh ${value.toLocaleString("en-KE", { maximumFractionDigits: 2 })}`;
const unitLabel = (name?: string | null) => (name ? name.toLowerCase().replace(/^per\s+/, "") : "");
/** "3 rates · from KSh 3,500" or "KSh 8,500 / night". */
function typePriceSummary(type: { baseRate: string | number; priceUnit?: UnitOption | null; rates?: RateOption[] }) {
  const rates = type.rates ?? [];
  if (rates.length > 0) return `${rates.length} rate${rates.length === 1 ? "" : "s"} · from ${formatKes(Math.min(...rates.map((r) => Number(r.price))))}`;
  return `${formatKes(Number(type.baseRate))}${type.priceUnit ? ` / ${unitLabel(type.priceUnit.name)}` : ""}`;
}
// The real folio (room charges + services + ad-hoc + any POS orders billed
// to this stay), not a hand-rolled approximation — replaces the old
// POS-orders-only sum, which never included room charges and ignored
// discount/tax entirely.
const folioTotal = (stay: Stay | undefined, bizTax: BizTax | null) => {
  const folio = stay?.folio;
  if (!folio) return 0;
  const fallbackRate = bizTax?.taxRate != null ? Number(bizTax.taxRate) : 16;
  const fallbackMode = bizTax?.taxMode ?? "INCLUSIVE";
  const fallbackTreatment = bizTax?.taxTreatment ?? "STANDARD";
  const rows = folio.lineItems.map((item) => ({
    sub: Number(item.amount) * item.quantity,
    tax: {
      rate: item.taxRate != null ? Number(item.taxRate) : fallbackRate,
      mode: item.taxMode ?? fallbackMode,
      treatment: item.taxTreatment ?? fallbackTreatment,
    },
  }));
  const charges = computeFinancialsFromRows(rows, 0).total;
  const paid = folio.payments.reduce((sum, payment) => sum + Number(payment.amount), 0);
  return charges - paid;
};

export default function Rooms() {
  const user = useAppSelector((s) => s.auth.user);
  const canManageRoomState = Boolean(user?.isSupervisor) || user?.role?.name === "Super Admin";
  const [rooms, setRooms] = useState<Room[]>([]);
  const [roomTypes, setRoomTypes] = useState<RoomType[]>([]);
  const [summary, setSummary] = useState<Summary>({
    total: 0,
    vacant: 0,
    occupied: 0,
    outOfService: 0,
    dirty: 0,
  });
  const [filter, setFilter] = useState<"ALL" | RoomStatus>("ALL");
  const [search, setSearch] = useState("");
  const [form, setForm] = useState<RoomForm>(emptyForm);
  const [editing, setEditing] = useState<Room | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [showTypes, setShowTypes] = useState(false);
  const [editingType, setEditingType] = useState<RoomType | null>(null);
  const [typeForm, setTypeForm] = useState<TypeForm>(emptyTypeForm);
  const [units, setUnits] = useState<UnitOption[]>([]);
  const [bizTax, setBizTax] = useState<BizTax | null>(null);
  const [docProfile, setDocProfile] = useState<DocProfile>(null);
  const [rateCard, setRateCard] = useState<RateCardDocData | null>(null);
  const [breakfast, setBreakfast] = useState<BreakfastSettings | null>(null);
  const [showBreakfast, setShowBreakfast] = useState(false);
  const brandBase = useAppSelector((s) => s.tenant.themeBaseColor);
  const brandAccent = useAppSelector((s) => s.tenant.themeAccentColor);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [response, typeResponse, unitResponse] = await Promise.all([
        api<{ rooms: Room[]; summary: Summary }>("/rooms/rooms"),
        api<{ types: RoomType[] }>("/rooms/types"),
        api<{ units: UnitOption[] }>("/units-of-measure"),
      ]);
      // Any unit works for room pricing, built-in or a property's own — the
      // only requirement is that it declares how it's measured (Hours,
      // Minutes, Days, Headcount or Each), since that drives the check-in/
      // check-out (or attendee count) auto-calculation.
      setUnits(unitResponse.units.filter((u) => u.measurementKind));
      setRooms(response.rooms);
      setSummary(response.summary);
      setRoomTypes(typeResponse.types);
      setError("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not load rooms");
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => {
    api<{ profile: (BizTax & NonNullable<DocProfile>) | null }>("/business-profile").then((r) => { setBizTax(r.profile); setDocProfile(r.profile); }).catch(() => {});
    api<{ settings: BreakfastSettings }>("/rooms/breakfast").then((r) => setBreakfast(r.settings)).catch(() => {});
  }, []);
  const adultBreakfastPrice = Number(breakfast?.breakfastAdultPrice ?? 0);

  /** The A4 hand-out price list: every active room type with its rates, priced as the system sells them. */
  function printRateCard() {
    const types: RateCardType[] = roomTypes.filter((t) => t.isActive).map((t) => {
      const unitOf = (u: UnitOption | null | undefined) => (u?.name ? u.name.replace(/s$/i, "").toLowerCase() : "night");
      // A type sold by rate uses its rates; otherwise each room's own price (usually one).
      const roomPrices = [...new Set(rooms.filter((r) => r.roomType.id === t.id).map((r) => Number(r.nightlyRate)))].sort((a, b) => a - b);
      const rates = t.rates.length > 0
        ? [...t.rates].sort((a, b) => Number(a.price) - Number(b.price)).map((r) => ({ name: r.name, mealPlan: r.mealPlan ? MEAL_PLANS.find(([v]) => v === r.mealPlan)?.[1] ?? null : null, price: Number(r.price), unit: unitOf(r.unit ?? t.priceUnit) }))
        : (roomPrices.length ? roomPrices : [Number(t.baseRate)]).map((price) => ({ name: "Standard rate", mealPlan: null, price, unit: unitOf(t.priceUnit) }));
      const treatment = t.taxTreatment ?? bizTax?.taxTreatment ?? null;
      const mode = t.taxMode ?? bizTax?.taxMode ?? null;
      const rate = Number(t.taxRate ?? bizTax?.taxRate ?? 0);
      const taxNote = treatment === "EXEMPT" ? "VAT exempt." : treatment === "ZERO_RATED" ? "Zero-rated for VAT." : rate > 0 ? (mode === "EXCLUSIVE" ? `Prices exclude VAT (${rate}%), added on the bill.` : `Prices include VAT (${rate}%).`) : null;
      return { name: t.name, description: t.description, capacity: t.capacity, amenities: t.amenities, taxNote, rates };
    });
    setRateCard({ types, baseColor: brandBase, accentColor: brandAccent, printedAt: new Date().toISOString() });
  }

  const visibleRooms = useMemo(
    () =>
      rooms.filter(
        (room) =>
          (filter === "ALL" || room.status === filter) &&
          (!search.trim() ||
            `${room.number} ${room.name ?? ""} ${room.roomType.name}`
              .toLowerCase()
              .includes(search.toLowerCase().trim())),
      ),
    [filter, rooms, search],
  );
  const formType = roomTypes.find((type) => type.id === form.roomTypeId);
  const formTypeHasRates = (formType?.rates.length ?? 0) > 0;
  function openCreate() {
    setEditing(null);
    setForm({ ...emptyForm });
    setShowForm(true);
    setError("");
  }
  function openEdit(room: Room) {
    setEditing(room);
    setForm({
      number: room.number,
      name: room.name ?? "",
      roomTypeId: room.roomType.id,
      floor: room.floor ?? "",
      wing: room.wing ?? "",
      notes: room.notes ?? "",
      capacity: String(room.capacity),
      nightlyRate: String(room.nightlyRate),
      status: room.status,
      cleanliness: room.cleanliness,
    });
    setShowForm(true);
    setError("");
  }

  async function saveRoom(event: FormEvent) {
    event.preventDefault();
    setSaving(true);
    setError("");
    setNotice("");
    try {
      await api(editing ? `/rooms/rooms/${editing.id}` : "/rooms/rooms", {
        method: editing ? "PATCH" : "POST",
        body: JSON.stringify({
          number: form.number,
          name: form.name.trim() || undefined,
          roomTypeId: form.roomTypeId,
          floor: form.floor,
          wing: form.wing,
          notes: form.notes,
          status: form.status,
          cleanliness: form.cleanliness,
          capacity: Number(form.capacity),
          ...(formTypeHasRates ? {} : { nightlyRate: Number(form.nightlyRate) }),
        }),
      });
      setNotice(
        editing
          ? `Room ${form.number} updated.`
          : `Room ${form.number} created.`,
      );
      setShowForm(false);
      await load();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not save room");
    } finally {
      setSaving(false);
    }
  }

  async function quickUpdate(
    room: Room,
    changes: Partial<Pick<Room, "status" | "cleanliness">>,
  ) {
    setError("");
    setNotice("");
    try {
      await api(`/rooms/rooms/${room.id}`, {
        method: "PATCH",
        body: JSON.stringify(changes),
      });
      setNotice(`Room ${room.number} updated.`);
      await load();
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "Could not update room",
      );
    }
  }

  async function removeRoom(room: Room) {
    if (!window.confirm(`Delete room ${room.number}?`)) return;
    try {
      await api(`/rooms/rooms/${room.id}`, { method: "DELETE" });
      setNotice(`Room ${room.number} deleted.`);
      await load();
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "Could not delete room",
      );
    }
  }

  function selectRoomType(id: string) {
    const selected = roomTypes.find((type) => type.id === id);
    setForm({
      ...form,
      roomTypeId: id,
      capacity: selected ? String(selected.capacity) : "",
      nightlyRate: selected && selected.rates.length === 0 && Number(selected.baseRate) > 0 ? String(Number(selected.baseRate)) : "",
    });
  }
  function editRoomType(type: RoomType) {
    setEditingType(type);
    setTypeForm({
      name: type.name,
      description: type.description ?? "",
      capacity: String(type.capacity),
      price: type.rates.length === 0 ? String(Number(type.baseRate)) : "",
      unitId: type.priceUnit?.id ?? "",
      amenities: type.amenities.join(", "),
      taxChoice: taxChoiceOf(type),
      taxRate: type.taxRate != null ? String(Number(type.taxRate)) : "",
      isActive: type.isActive,
      variants: type.rates.map((r) => ({ name: r.name, price: String(Number(r.price)), unitId: r.unit?.id ?? "", mealPlan: r.mealPlan ?? "", breakfastAdults: String(r.breakfastAdults ?? 0) })),
    });
  }
  function setVariant(index: number, patch: Partial<VariantRow>) {
    setTypeForm((current) => ({ ...current, variants: current.variants.map((v, i) => (i === index ? { ...v, ...patch } : v)) }));
  }
  function resetTypeForm() {
    setEditingType(null);
    setTypeForm(emptyTypeForm);
  }
  async function saveRoomType(event: FormEvent) {
    event.preventDefault();
    setError("");
    const hasVariants = typeForm.variants.length > 0;
    if (hasVariants && typeForm.variants.some((v) => !v.name.trim() || v.price.trim() === "" || !v.unitId || !v.mealPlan)) {
      setError("Every variant needs a name, a price, a unit of measure and what meals it includes.");
      return;
    }
    if (!hasVariants && (typeForm.price.trim() === "" || !typeForm.unitId)) {
      setError("Set a price and its unit of measure, or add at least one variant.");
      return;
    }
    setSaving(true);
    try {
      await api(
        editingType ? `/rooms/types/${editingType.id}` : "/rooms/types",
        {
          method: editingType ? "PATCH" : "POST",
          body: JSON.stringify({
            name: typeForm.name,
            description: typeForm.description,
            capacity: Number(typeForm.capacity),
            isActive: typeForm.isActive,
            amenities: typeForm.amenities
              .split(",")
              .map((item) => item.trim())
              .filter(Boolean),
            rates: typeForm.variants.map((v) => ({ name: v.name.trim(), price: Number(v.price), unitId: v.unitId, mealPlan: v.mealPlan || undefined, breakfastAdults: v.mealPlan && v.mealPlan !== "ROOM_ONLY" ? Number(v.breakfastAdults) || 0 : 0 })),
            ...(hasVariants ? {} : { baseRate: Number(typeForm.price), priceUnitId: typeForm.unitId }),
            ...taxPayload(typeForm.taxChoice, typeForm.taxRate),
          }),
        },
      );
      setNotice(editingType ? "Room type updated." : "Room type created.");
      resetTypeForm();
      await load();
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "Could not save room type",
      );
    } finally {
      setSaving(false);
    }
  }
  async function removeRoomType(type: RoomType) {
    if (!window.confirm(`Delete room type ${type.name}?`)) return;
    try {
      await api(`/rooms/types/${type.id}`, { method: "DELETE" });
      setNotice("Room type deleted.");
      await load();
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "Could not delete room type",
      );
    }
  }

  return (
    <div className="dashboard-square mx-auto max-w-7xl px-6 py-6 sm:px-8 sm:py-8 lg:px-10">
      <PageBanner kicker="Room operations" title="Room Management" />
      {rateCard && (
        <Suspense fallback={null}>
          <DocumentViewer kind="rate-card" data={rateCard} profile={docProfile} onClose={() => setRateCard(null)} />
        </Suspense>
      )}
      {error && (
        <div className="mt-5 flex items-center gap-2 border border-destructive/25 bg-destructive/10 p-3 text-sm text-destructive">
          <LuCircleAlert />
          {error}
        </div>
      )}
      {notice && (
        <div className="mt-5 flex items-center gap-2 border border-success/25 bg-success/10 p-3 text-sm text-success">
          <LuCircleCheck />
          {notice}
        </div>
      )}
      <section className="mt-6 grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
        <SummaryCard index={0} label="All rooms" value={summary.total} icon={<LuBedDouble />} tone="secondary" />
        <SummaryCard index={1} label="Vacant" value={summary.vacant} icon={<LuDoorOpen />} tone="success" />
        <SummaryCard index={2} label="Occupied" value={summary.occupied} icon={<LuUsers />} tone="secondary" />
        <SummaryCard index={3} label="Out of service" value={summary.outOfService} icon={<LuCircleAlert />} tone="warning" />
        <SummaryCard index={4} label="Need cleaning" value={summary.dirty} icon={<LuSparkles />} tone="warning" />
      </section>

      <section className="mt-6 overflow-hidden border bg-card shadow-sm">
        <div className="flex flex-col gap-3 border-b p-4 lg:flex-row lg:items-center">
          <div className="border-l-4 border-accent pl-3 lg:mr-auto">
            <h2 className="font-display text-xl font-semibold leading-tight">Room board</h2>
            <p className="text-xs text-muted-foreground">Live occupancy, housekeeping status and folio balances.</p>
          </div>
          <select value={filter} onChange={(e) => setFilter(e.target.value as "ALL" | RoomStatus)} className="border bg-background px-3 py-2.5 text-sm outline-none focus:ring-2 focus:ring-ring">
            <option value="ALL">All statuses</option>
            <option value="VACANT">Vacant</option>
            <option value="OCCUPIED">Occupied</option>
            <option value="OUT_OF_SERVICE">Out of service</option>
          </select>
          <label className="relative">
            <LuSearch className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
            <input
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Search rooms…"
              className="w-full border bg-background py-2.5 pl-9 pr-3 text-sm outline-none focus:ring-2 focus:ring-ring lg:w-56"
            />
          </label>
          <div className="flex gap-2">
            <ActionButton tone="neutral" icon={<LuPrinter />} onClick={printRateCard}>Rate card</ActionButton>
            <ActionButton tone="neutral" icon={<LuCoffee />} onClick={() => setShowBreakfast(true)}>Breakfast</ActionButton>
            <ActionButton tone="neutral" icon={<LuSettings2 />} onClick={() => setShowTypes(true)}>Room types</ActionButton>
            <ActionButton tone="primary" icon={<LuPlus />} onClick={openCreate}>Add room</ActionButton>
          </div>
        </div>
        {loading ? (
          <div className="flex min-h-72 items-center justify-center gap-2 text-sm text-muted-foreground">
            <LuLoaderCircle className="animate-spin" /> Loading rooms…
          </div>
        ) : visibleRooms.length === 0 ? (
          <div className="p-16 text-center text-sm text-muted-foreground">No rooms match this view.</div>
        ) : (
          <div className="grid gap-4 bg-muted/30 p-4 md:grid-cols-2 xl:grid-cols-3">
            {visibleRooms.map((room) => (
              <RoomCard
                key={room.id}
                room={room}
                bizTax={bizTax}
                canManageRoomState={canManageRoomState}
                onEdit={() => openEdit(room)}
                onDelete={() => void removeRoom(room)}
                onStatus={(status) => void quickUpdate(room, { status })}
                onCleanliness={(cleanliness) => void quickUpdate(room, { cleanliness })}
              />
            ))}
          </div>
        )}
      </section>

      {showForm && (
        <ModalShell
          kicker={editing ? "Edit room" : "New room"}
          title={editing ? `Room ${editing.number}` : "Add room inventory"}
          onClose={() => setShowForm(false)}
          footer={
            <>
              <button type="button" onClick={() => setShowForm(false)} className="border-2 border-foreground/20 bg-card px-4 py-2 text-xs font-bold uppercase tracking-wider hover:bg-muted">Cancel</button>
              <button form="room-form" disabled={saving || !form.roomTypeId} className="inline-flex items-center gap-2 bg-primary px-5 py-2 text-xs font-bold uppercase tracking-wider text-primary-foreground transition hover:brightness-110 disabled:opacity-60">
                {saving && <LuLoaderCircle className="animate-spin" />}
                {editing ? "Save changes" : "Create room"}
              </button>
            </>
          }
        >
          <form id="room-form" onSubmit={saveRoom} className="p-5">
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Room number">
                <input required value={form.number} onChange={(e) => setForm({ ...form, number: e.target.value })} className="input" />
              </Field>
              <Field label="Room name">
                <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="Optional" className="input" />
              </Field>
              <div className="sm:col-span-2">
                <Field label="Room type">
                  <select required value={form.roomTypeId} onChange={(event) => selectRoomType(event.target.value)} className="input">
                    <option value="" disabled>Select room type</option>
                    {roomTypes
                      .filter((type) => type.isActive || type.id === form.roomTypeId)
                      .map((type) => (
                        <option key={type.id} value={type.id}>
                          {type.name} · {type.capacity} guests · {typePriceSummary(type)}
                        </option>
                      ))}
                  </select>
                </Field>
                {roomTypes.find((type) => type.id === form.roomTypeId) && (
                  <div className="mt-2 border border-l-4 border-l-secondary bg-secondary/5 p-3 text-xs text-muted-foreground">
                    <p>{roomTypes.find((type) => type.id === form.roomTypeId)?.description || "No description"}</p>
                    <p className="mt-1 font-medium text-secondary">
                      {roomTypes.find((type) => type.id === form.roomTypeId)?.amenities.join(" · ") || "No amenities configured"}
                    </p>
                  </div>
                )}
              </div>
              <Field label="Floor">
                <input value={form.floor} onChange={(e) => setForm({ ...form, floor: e.target.value })} placeholder="e.g. 2" className="input" />
              </Field>
              <Field label="Wing">
                <input value={form.wing} onChange={(e) => setForm({ ...form, wing: e.target.value })} placeholder="e.g. East Wing" className="input" />
              </Field>
              <Field label="Guest capacity">
                <input required min="1" type="number" value={form.capacity} onChange={(e) => setForm({ ...form, capacity: e.target.value })} placeholder="e.g. 2" className="input" />
              </Field>
              {formTypeHasRates ? (
                <p className="border border-dashed p-3 text-xs text-muted-foreground">This room type is sold by rate — each variant carries its own price, chosen at check-in.</p>
              ) : (
                <Field label={`Price${formType?.priceUnit ? ` (per ${unitLabel(formType.priceUnit.name)})` : ""}`}>
                  <input required min="0" type="number" value={form.nightlyRate} onChange={(e) => setForm({ ...form, nightlyRate: e.target.value })} placeholder="e.g. 8500" className="input" />
                </Field>
              )}
              <Field label="Room status">
                <select disabled={Boolean(editing) && !canManageRoomState} value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value as RoomStatus })} className="input disabled:cursor-not-allowed disabled:opacity-60">
                  <option value="VACANT">Vacant</option>
                  <option value="OCCUPIED">Occupied</option>
                  <option value="OUT_OF_SERVICE">Out of service</option>
                </select>
                {editing && !canManageRoomState && <span className="mt-1 block text-xs text-muted-foreground">Only supervisors can change room status.</span>}
              </Field>
              <Field label="Housekeeping">
                <select disabled={Boolean(editing) && !canManageRoomState} value={form.cleanliness} onChange={(e) => setForm({ ...form, cleanliness: e.target.value as Cleanliness })} className="input disabled:cursor-not-allowed disabled:opacity-60">
                  <option value="CLEAN">Clean</option>
                  <option value="DIRTY">Dirty</option>
                  <option value="INSPECTING">Inspecting</option>
                </select>
                {editing && !canManageRoomState && <span className="mt-1 block text-xs text-muted-foreground">Only supervisors can change housekeeping state.</span>}
              </Field>
              <div className="sm:col-span-2">
                <Field label="Notes">
                  <textarea value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} placeholder="Anything worth remembering about this room" className="input" rows={2} />
                </Field>
              </div>
            </div>
            {editing && (editing.createdByEmployee || editing.updatedByEmployee) && (
              <p className="mt-5 border-t pt-3 text-xs text-muted-foreground">
                {editing.createdByEmployee && <>Created by {editing.createdByEmployee.firstName} {editing.createdByEmployee.lastName} on {new Date(editing.createdAt).toLocaleDateString('en-KE')}</>}
                {editing.createdByEmployee && editing.updatedByEmployee && " · "}
                {editing.updatedByEmployee && <>Last updated by {editing.updatedByEmployee.firstName} {editing.updatedByEmployee.lastName} on {new Date(editing.updatedAt).toLocaleDateString('en-KE')}</>}
              </p>
            )}
          </form>
        </ModalShell>
      )}

      {showBreakfast && (
        <BreakfastSettingsModal
          settings={breakfast}
          onClose={() => setShowBreakfast(false)}
          onSaved={(saved) => { setBreakfast(saved); setShowBreakfast(false); setNotice("Breakfast settings saved."); }}
        />
      )}

      {showTypes && (
        <ModalShell
          size="xl"
          kicker="Admin customization"
          title="Room types"
          subtitle="Capacity, rates and amenities used when adding rooms."
          onClose={() => { setShowTypes(false); resetTypeForm(); }}
        >
          <div className="grid gap-0 lg:grid-cols-[320px_1fr]">
            <form onSubmit={saveRoomType} className="border-b bg-muted/30 p-5 lg:border-b-0 lg:border-r">
              <p className="mb-3 border-l-4 border-accent pl-2 text-xs font-bold uppercase tracking-wider text-muted-foreground">
                {editingType ? "Edit room type" : "New room type"}
              </p>
              <div className="space-y-3">
                <input required value={typeForm.name} onChange={(e) => setTypeForm({ ...typeForm, name: e.target.value })} placeholder="Type name, e.g. Boardroom" className="input" />
                <textarea value={typeForm.description} onChange={(e) => setTypeForm({ ...typeForm, description: e.target.value })} placeholder="Description" className="input" />
                <input required min="1" type="number" value={typeForm.capacity} onChange={(e) => setTypeForm({ ...typeForm, capacity: e.target.value })} placeholder="Guest capacity, e.g. 20" className="input" />
                <input value={typeForm.amenities} onChange={(e) => setTypeForm({ ...typeForm, amenities: e.target.value })} placeholder="Amenities, comma separated" className="input" />
                <div>
                  <p className="text-xs font-bold uppercase tracking-wider text-muted-foreground">Tax</p>
                  <p className="mt-0.5 text-[11px] text-muted-foreground">Applies to every rate under this type — e.g. VAT-exclusive rates from a client rate sheet.</p>
                  <div className="mt-1.5 grid grid-cols-2 gap-1.5">
                    <select className="input" value={typeForm.taxChoice} onChange={(e) => setTypeForm({ ...typeForm, taxChoice: e.target.value as TaxChoice })}>
                      {TAX_CHOICES.map((c) => <option key={c.key} value={c.key}>{taxChoiceLabel(c, bizTax)}</option>)}
                    </select>
                    <input
                      type="number" min="0" max="100" step="0.01"
                      placeholder={typeForm.taxChoice.startsWith("STANDARD") ? `Blank = ${Number(bizTax?.taxRate ?? 16)}%` : "Not used"}
                      value={typeForm.taxChoice.startsWith("STANDARD") ? typeForm.taxRate : ""}
                      disabled={!typeForm.taxChoice.startsWith("STANDARD")}
                      onChange={(e) => setTypeForm({ ...typeForm, taxRate: e.target.value })}
                      className="input"
                    />
                  </div>
                </div>
                <div>
                  <p className="text-xs font-bold uppercase tracking-wider text-muted-foreground">Rate variants</p>
                  <p className="mt-0.5 text-[11px] text-muted-foreground">e.g. Bed only · KSh 3,500 · Night. With variants, guests are sold one of them and the single price below is not used.</p>
                  <div className="mt-2 space-y-2">
                    {typeForm.variants.map((v, i) => (
                      <div key={i} className="space-y-1.5 border bg-card p-2">
                        <div className="flex gap-1.5">
                          <input value={v.name} onChange={(e) => setVariant(i, { name: e.target.value })} placeholder="Variant name" className="input flex-1" />
                          <ActionButton tone="neutral" icon={<LuTrash2 />} title="Remove variant" onClick={() => setTypeForm({ ...typeForm, variants: typeForm.variants.filter((_, x) => x !== i) })} />
                        </div>
                        <div className="grid grid-cols-2 gap-1.5">
                          <input type="number" min="0" value={v.price} onChange={(e) => setVariant(i, { price: e.target.value })} placeholder="Price" className="input" />
                          <select value={v.unitId} onChange={(e) => setVariant(i, { unitId: e.target.value })} className="input">
                            <option value="" disabled>Unit</option>
                            {units.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
                          </select>
                        </div>
                        {/* What the guest gets with this rate - the morning breakfast list reads this, never the name. */}
                        <select value={v.mealPlan} onChange={(e) => setVariant(i, { mealPlan: e.target.value as MealPlan })} aria-label="Meals included" className={cn("input w-full", !v.mealPlan && "text-muted-foreground")}>
                          <option value="" disabled>Meals included…</option>
                          {MEAL_PLANS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                        </select>
                        {v.mealPlan && v.mealPlan !== "ROOM_ONLY" && (() => {
                          // The breakfast share of the price is billed apart and counted for the restaurant.
                          const count = Number(v.breakfastAdults) || 0;
                          const share = count * adultBreakfastPrice;
                          return (
                            <div className="flex flex-wrap items-center gap-1.5">
                              <label className="flex items-center gap-1.5 text-xs font-medium">
                                Adult breakfasts in this price
                                <input type="number" min="0" max="20" value={v.breakfastAdults} onChange={(e) => setVariant(i, { breakfastAdults: e.target.value })} className="input w-16" />
                              </label>
                              <span className="text-[11px] text-muted-foreground">
                                {count === 0
                                  ? "0 = breakfast stays inside the room price"
                                  : adultBreakfastPrice > 0
                                    ? `Room ${formatKes(Math.max(0, Number(v.price || 0) - share))} + breakfast ${formatKes(share)} (restaurant) per night`
                                    : "Set the breakfast price (Breakfast button) to split it out"}
                              </span>
                            </div>
                          );
                        })()}
                      </div>
                    ))}
                  </div>
                  <button type="button" onClick={() => setTypeForm({ ...typeForm, variants: [...typeForm.variants, { ...emptyVariant }] })} className="mt-2 inline-flex items-center gap-1.5 border-2 border-dashed px-3 py-1.5 text-xs font-bold uppercase tracking-wider text-secondary hover:bg-secondary/5">
                    <LuPlus className="size-3.5" /> Add variant
                  </button>
                </div>
                {typeForm.variants.length === 0 && (
                  <div>
                    <p className="text-xs font-bold uppercase tracking-wider text-muted-foreground">Price (no variants)</p>
                    <div className="mt-2 grid grid-cols-2 gap-1.5">
                      <input required type="number" min="0" value={typeForm.price} onChange={(e) => setTypeForm({ ...typeForm, price: e.target.value })} placeholder="Price, e.g. 8500" className="input" />
                      <select required value={typeForm.unitId} onChange={(e) => setTypeForm({ ...typeForm, unitId: e.target.value })} className="input">
                        <option value="" disabled>Unit</option>
                        {units.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
                      </select>
                    </div>
                  </div>
                )}
                <label className="flex items-center gap-2 text-sm">
                  <input type="checkbox" checked={typeForm.isActive} onChange={(e) => setTypeForm({ ...typeForm, isActive: e.target.checked })} /> Active for new rooms
                </label>
              </div>
              {editingType && (editingType.createdByEmployee || editingType.updatedByEmployee) && (
                <p className="mt-4 border-t pt-3 text-xs text-muted-foreground">
                  {editingType.createdByEmployee && <>Created by {editingType.createdByEmployee.firstName} {editingType.createdByEmployee.lastName} on {new Date(editingType.createdAt).toLocaleDateString('en-KE')}</>}
                  {editingType.createdByEmployee && editingType.updatedByEmployee && " · "}
                  {editingType.updatedByEmployee && <>Last updated by {editingType.updatedByEmployee.firstName} {editingType.updatedByEmployee.lastName} on {new Date(editingType.updatedAt).toLocaleDateString('en-KE')}</>}
                </p>
              )}
              <div className="mt-5 flex gap-2">
                <button disabled={saving} className="inline-flex items-center gap-2 bg-primary px-4 py-2 text-xs font-bold uppercase tracking-wider text-primary-foreground transition hover:brightness-110 disabled:opacity-60">
                  {saving && <LuLoaderCircle className="animate-spin" />}
                  {editingType ? "Save type" : "Create type"}
                </button>
                {editingType && (
                  <button type="button" onClick={resetTypeForm} className="border-2 border-foreground/20 bg-card px-4 py-2 text-xs font-bold uppercase tracking-wider hover:bg-muted">Cancel edit</button>
                )}
              </div>
            </form>
            <section className="p-5">
              <p className="mb-3 border-l-4 border-accent pl-2 text-xs font-bold uppercase tracking-wider text-muted-foreground">Property room types</p>
              <div className="space-y-3">
                {roomTypes.map((type) => (
                  <article key={type.id} className="border border-l-4 border-l-secondary bg-card p-4">
                    <div className="flex justify-between gap-3">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <h4 className="font-semibold">{type.name}</h4>
                          {!type.isActive && <StatusPill tone="muted">Inactive</StatusPill>}
                        </div>
                        <p className="mt-1 text-xs text-muted-foreground">
                          {type.description || "No description"} · {type.capacity} guests · {typePriceSummary(type)}
                        </p>
                        {type.amenities.length > 0 && (
                          <div className="mt-2 flex flex-wrap gap-1">
                            {type.amenities.map((amenity) => (
                              <span key={amenity} className="bg-muted px-2 py-0.5 text-[10px] font-medium text-muted-foreground">{amenity}</span>
                            ))}
                          </div>
                        )}
                        {type.rates.length > 0 && (
                          <div className="mt-2 flex flex-wrap gap-1.5">
                            {type.rates.map((rate) => (
                              <StatusPill key={rate.id} tone="secondary">{rate.name}: {formatKes(Number(rate.price))}{rate.unit ? ` / ${unitLabel(rate.unit.name)}` : ""}{rate.mealPlan ? ` · ${mealPlanLabel(rate.mealPlan)}` : " · meals not set"}</StatusPill>
                            ))}
                          </div>
                        )}
                      </div>
                      <div className="flex shrink-0 gap-1.5">
                        <ActionButton tone="neutral" icon={<LuPencil />} title="Edit type" onClick={() => editRoomType(type)} />
                        <ActionButton tone="neutral" icon={<LuTrash2 />} title="Delete type" onClick={() => void removeRoomType(type)} />
                      </div>
                    </div>
                  </article>
                ))}
                {roomTypes.length === 0 && <p className="border border-dashed p-8 text-center text-sm text-muted-foreground">No room types yet.</p>}
              </div>
            </section>
          </div>
        </ModalShell>
      )}
    </div>
  );
}

function RoomCard({
  room,
  bizTax,
  canManageRoomState,
  onEdit,
  onDelete,
  onStatus,
  onCleanliness,
}: {
  room: Room;
  bizTax: BizTax | null;
  canManageRoomState: boolean;
  onEdit: () => void;
  onDelete: () => void;
  onStatus: (status: RoomStatus) => void;
  onCleanliness: (cleanliness: Cleanliness) => void;
}) {
  const stay = room.reservations[0];
  const charge = folioTotal(stay, bizTax);
  // Occupied or dirty means the room can't be sold right now — make that
  // conspicuous instead of blending in with the other status colors.
  const unavailable = room.status === "OCCUPIED" || room.cleanliness === "DIRTY";
  const statusTone =
    room.status === "OUT_OF_SERVICE"
      ? "bg-warning"
      : unavailable
        ? "bg-destructive"
        : "bg-success";
  return (
    <article className="flex flex-col overflow-hidden border bg-card shadow-sm transition hover:shadow-md">
      <div className={`h-1.5 ${statusTone}`} />
      <div className="flex flex-1 flex-col p-4">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="text-[11px] font-bold uppercase tracking-[0.18em] text-muted-foreground">{room.roomType.name}</p>
            <h2 className="mt-0.5 font-display text-3xl font-bold leading-none">{room.number}</h2>
            {room.name && <p className="mt-1 truncate text-sm text-muted-foreground">{room.name}</p>}
            {(room.floor || room.wing) && (
              <p className="text-xs text-muted-foreground">{[room.floor && `Floor ${room.floor}`, room.wing].filter(Boolean).join(" · ")}</p>
            )}
          </div>
          <div className="flex shrink-0 gap-1.5">
            <ActionButton tone="neutral" icon={<LuPencil />} title="Edit room" onClick={onEdit} />
            <ActionButton tone="neutral" icon={<LuTrash2 />} title="Delete room" onClick={onDelete} />
          </div>
        </div>
        <div className="mt-4 grid grid-cols-2 gap-2">
          <div className="flex border bg-background">
            <span className="w-1.5 shrink-0 bg-secondary" />
            <div className="p-2.5">
              <p className="text-[10px] font-bold uppercase tracking-[0.16em] text-muted-foreground">{(room.roomType.rates?.length ?? 0) > 0 ? "Rates" : "Price"}</p>
              <p className="mt-0.5 text-sm font-bold tabular-nums">{typePriceSummary({ baseRate: room.nightlyRate, priceUnit: room.roomType.priceUnit, rates: room.roomType.rates })}</p>
            </div>
          </div>
          <div className="flex border bg-background">
            <span className="w-1.5 shrink-0 bg-muted-foreground" />
            <div className="p-2.5">
              <p className="text-[10px] font-bold uppercase tracking-[0.16em] text-muted-foreground">Capacity</p>
              <p className="mt-0.5 text-sm font-bold">{room.capacity} guests</p>
            </div>
          </div>
        </div>
        {stay ? (
          <div className="mt-3 border border-l-4 border-l-secondary bg-secondary/5 p-3">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-[10px] font-bold uppercase tracking-[0.16em] text-muted-foreground">Checked-in guest</p>
                <p className="text-sm font-semibold">{stay.customer.firstName} {stay.customer.lastName ?? ""}</p>
              </div>
              <LuUsers className="text-secondary" />
            </div>
            <div className="mt-2.5 flex items-center justify-between border-t pt-2.5">
              <span className="flex items-center gap-1.5 text-xs text-muted-foreground"><LuReceiptText /> Folio balance</span>
              <strong className="text-sm tabular-nums text-secondary">{formatKes(charge)}</strong>
            </div>
          </div>
        ) : (
          <div className="mt-3 border border-dashed p-3 text-center text-xs text-muted-foreground">No checked-in guest</div>
        )}
        <div className="mt-auto grid grid-cols-2 gap-2 pt-3">
          <select
            disabled={!canManageRoomState}
            value={room.status}
            onChange={(e) => onStatus(e.target.value as RoomStatus)}
            title={canManageRoomState ? undefined : "Only supervisors can change room status"}
            className={cn("border-2 px-2 py-2 text-xs font-bold uppercase tracking-wide disabled:cursor-not-allowed disabled:opacity-70", room.status === "OCCUPIED" ? "border-destructive/50 bg-destructive/10 text-destructive" : room.status === "OUT_OF_SERVICE" ? "border-warning/50 bg-warning/15 text-warning" : "border-success/50 bg-success/10 text-success")}
          >
            <option value="VACANT">Vacant</option>
            <option value="OCCUPIED">Occupied</option>
            <option value="OUT_OF_SERVICE">Out of service</option>
          </select>
          <select
            disabled={!canManageRoomState}
            value={room.cleanliness}
            onChange={(e) => onCleanliness(e.target.value as Cleanliness)}
            title={canManageRoomState ? undefined : "Only supervisors can change housekeeping state"}
            className={cn("border-2 px-2 py-2 text-xs font-bold uppercase tracking-wide disabled:cursor-not-allowed disabled:opacity-70", room.cleanliness === "CLEAN" ? "border-success/50 bg-success/10 text-success" : room.cleanliness === "DIRTY" ? "border-destructive/50 bg-destructive/10 text-destructive" : "border-secondary/50 bg-secondary/10 text-secondary")}
          >
            <option value="CLEAN">Clean</option>
            <option value="DIRTY">Dirty</option>
            <option value="INSPECTING">Inspecting</option>
          </select>
        </div>
      </div>
    </article>
  );
}

const ROOM_TONE_INDEX: Record<"success" | "secondary" | "warning", number> = { success: 1, secondary: 4, warning: 0 };

function SummaryCard({
  icon,
  label,
  value,
  tone,
  index,
}: {
  icon: React.ReactNode;
  label: string;
  value: number;
  tone: "success" | "secondary" | "warning";
  index?: number;
}) {
  return <SharedStatCard index={index ?? ROOM_TONE_INDEX[tone]} icon={icon} label={label} value={value} />;
}
function Field({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <label className="text-sm font-medium">
      {label}
      <span className="mt-1.5 block">{children}</span>
    </label>
  );
}

/** The property's breakfast prices and which location's sales breakfast counts as. A B&B
 * rate's breakfast share (Adult breakfasts in this price x the adult price) is billed apart
 * from the room; kids' and extra breakfasts are added on the stay at these prices. */
function BreakfastSettingsModal({ settings, onClose, onSaved }: { settings: BreakfastSettings | null; onClose: () => void; onSaved: (settings: BreakfastSettings) => void }) {
  const [adult, setAdult] = useState(settings?.breakfastAdultPrice != null ? String(Number(settings.breakfastAdultPrice)) : "");
  const [child, setChild] = useState(settings?.breakfastChildPrice != null ? String(Number(settings.breakfastChildPrice)) : "");
  const [locationId, setLocationId] = useState(settings?.breakfastLocationId ?? "");
  const [locations, setLocations] = useState<{ id: string; name: string; type: string }[]>([]);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState("");
  useEffect(() => {
    api<{ locations: { id: string; name: string; type: string }[] }>("/locations").then((r) => {
      setLocations(r.locations);
      // A new setup defaults to the restaurant.
      if (!settings?.breakfastLocationId) setLocationId((current) => current || r.locations.find((l) => l.type === "RESTAURANT")?.id || "");
    }).catch(() => {});
  }, [settings?.breakfastLocationId]);

  async function save(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    setProblem("");
    try {
      const result = await api<{ settings: BreakfastSettings }>("/rooms/breakfast", { method: "PUT", body: JSON.stringify({ breakfastAdultPrice: adult, breakfastChildPrice: child, breakfastLocationId: locationId }) });
      onSaved(result.settings);
    } catch (cause) {
      setProblem(cause instanceof Error ? cause.message : "Could not save breakfast settings");
    } finally {
      setSaving(false);
    }
  }

  return (
    <ModalShell size="sm" kicker="Room Management" title="Breakfast" subtitle="Breakfast is billed apart from the room and counted as the restaurant's sales." onClose={onClose}>
      <form onSubmit={save} className="space-y-3">
        <div className="grid grid-cols-2 gap-2">
          <label className="text-xs font-medium">Adult breakfast (KSh)<input type="number" min="0" step="0.01" value={adult} onChange={(e) => setAdult(e.target.value)} placeholder="e.g. 1200" className="input mt-1 w-full" /></label>
          <label className="text-xs font-medium">Kids breakfast (KSh)<input type="number" min="0" step="0.01" value={child} onChange={(e) => setChild(e.target.value)} placeholder="e.g. 650" className="input mt-1 w-full" /></label>
        </div>
        <label className="block text-xs font-medium">
          Breakfast sales count for
          <select value={locationId} onChange={(e) => setLocationId(e.target.value)} className="input mt-1 w-full">
            <option value="">The stay's own location (reception)</option>
            {locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
          </select>
        </label>
        <p className="text-[11px] text-muted-foreground">On each B&amp;B rate, set how many adult breakfasts its price includes (Room types). From the next check-in, the bill shows the room and the breakfast as two lines. Kids' breakfast is added on the stay with Add breakfast.</p>
        {problem && <p className="text-xs font-semibold text-destructive">{problem}</p>}
        <button disabled={saving} className="inline-flex items-center gap-2 rounded-sm bg-primary px-4 py-2 text-xs font-semibold text-primary-foreground disabled:opacity-60">{saving && <LuLoaderCircle className="animate-spin" />} Save</button>
      </form>
    </ModalShell>
  );
}
