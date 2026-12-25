import { useCallback, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import type { FormEvent, ReactNode } from "react";
import {
  LuBan,
  LuBedDouble,
  LuBuilding2,
  LuCalendarCheck,
  LuCircleCheck,
  LuCircleAlert,
  LuCheck,
  LuFileText,
  LuBanknote,
  LuLoaderCircle,
  LuLogIn,
  LuMapPin,
  LuMoveRight,
  LuPencil,
  LuPrinter,
  LuUserPlus,
  LuUserRound,
  LuUsersRound,
  LuUsers,
  LuUserX,
  LuX,
} from "react-icons/lu";
import { api } from "@/lib/api";
import { cn } from "@/lib/utils";
import { useToast } from "@/components/ui/Toast";
import { useAppSelector } from "@/store/hooks";
import { useWorkingLocation } from "@/lib/useWorkingLocation";
import { folioPots, ROOM_POT } from "@/lib/folioAllocation";
import { useCustomerPhoneRequired } from "@/lib/useCustomerPhoneRequired";
import SharedStatCard from "@/components/ui/StatCard";
import ActionButton from "@/components/ui/ActionButton";
import ConfirmModal from "@/components/ui/ConfirmModal";
import SearchableSelect from "@/components/ui/SearchableSelect";
import { hasVariants, roomPricing, roomPriceHint, toApiDate, unitWord, type RoomRateOption } from "@/lib/roomRates";
import GroupCheckInModal from "@/components/reception/GroupCheckInModal";
import GroupModal from "@/components/reception/GroupModal";
import RoomTermsFields, { CreditFields, defaultTerms, termsDiscount, termsFromReservation, termsInvalid, termsPayload, type RoomTerms } from "@/components/reception/RoomTerms";
import DocumentViewer from "@/components/documents/DocumentViewer";
import type { DocProfile } from "@/components/documents/pdf";
import ReceiptPreviewModal from "@/components/pos/ReceiptPreviewModal";
import type { ReceiptProfile } from "@/components/pos/OrderReceipt";
import { computeFinancialsFromRows } from "@/lib/orderTotals";
import type { BizTax } from "@/lib/taxChoices";
import { ReservationStatusLabel } from "@/lib/reservationStatus";

const RESERVATION_SOURCES = ["WALK_IN", "PHONE", "WEBSITE", "BOOKING_ENGINE", "TRAVEL_AGENT", "OTA", "CORPORATE", "OTHER"] as const;
const CANCELLATION_REASONS = ["CHANGED_MIND", "NO_SHOW", "FOUND_ALTERNATIVE", "DUPLICATE_BOOKING", "HOTEL_CANCELLED", "OTHER"] as const;
const CUSTOMER_TYPES = ["PERSONAL", "BUSINESS"] as const;

const titleCase = (value: string) => value.charAt(0) + value.slice(1).toLowerCase().replaceAll("_", " ");

type Customer = { id: string; firstName: string; lastName: string; email: string | null; phone: string | null; idNumber?: string | null };
type Room = {
  id: string;
  number: string;
  name: string | null;
  roomType: { id: string; name: string; rates: RoomRateOption[]; priceUnit: { id: string; name: string; systemKey?: string | null; measurementKind?: string | null } | null };
  capacity: number;
  nightlyRate: string | number;
  status: string;
  cleanliness: string;
};
type Service = { id: string; name: string; price: string | number; unit: { name: string } };
type FolioLineItem = {
  id: string;
  source: "ROOM" | "SERVICE" | "POS_ORDER" | "AD_HOC" | "DISCOUNT" | "BREAKFAST";
  label: string;
  amount: string | number;
  quantity: number;
  sourceRefId?: string | null;
  createdAt: string;
  taxRate?: string | number | null;
  taxMode?: "INCLUSIVE" | "EXCLUSIVE" | null;
  taxTreatment?: "STANDARD" | "ZERO_RATED" | "EXEMPT" | null;
};
type PaymentMethod = { id: string; name: string; requiresReference: boolean };
// A B&B rate's breakfast share, billed beside its room line (managed with the room, not removable).
const isRateBreakfast = (item: FolioLineItem) => item.source === "BREAKFAST" && Boolean(item.sourceRefId?.startsWith("RATE_BREAKFAST:"));
type FolioPayment = { id: string; kind: "DEPOSIT" | "SETTLEMENT"; paymentMethod: PaymentMethod; amount: string | number; reference: string | null; createdAt: string; appliesToLineId?: string | null; appliesToRoom?: boolean };
type Folio = { id: string; folioNo: string; status: "OPEN" | "SETTLED"; lineItems: FolioLineItem[]; payments: FolioPayment[]; creditAmount?: string | number; creditReason?: string | null; creditExpectedAt?: string | null; creditOutstanding?: number };
type Guest = { id: string; name: string; idNumber: string | null; notes: string | null; addedAt: string };
type ReservationStatus = "PENDING" | "CONFIRMED" | "CHECKED_IN" | "CHECKED_OUT" | "CANCELLED" | "NO_SHOW";
type ReservationActivity = {
  id: string;
  action: string;
  summary: string;
  occurredAt: string;
  employee: { id: string; firstName: string; lastName: string } | null;
  location: { id: string; name: string } | null;
};
type Reservation = {
  id: string;
  reservationNo: string;
  // Not checked in yet: what's still to pay for the stay as booked, less any deposit (server-priced).
  expectedBalance?: number | null;
  checkIn: string;
  checkOut: string;
  adults: number;
  children: number;
  source: (typeof RESERVATION_SOURCES)[number];
  bookingDate: string;
  status: ReservationStatus;
  cancellationReason: (typeof CANCELLATION_REASONS)[number] | null;
  cancellationNotes: string | null;
  notes: string | null;
  customer: Customer;
  room: Room;
  rateId?: string | null;
  rateName?: string | null;
  // The price per unit frozen on the booking (null on old bookings: priced from the live rate).
  agreedPrice?: string | number | null;
  location: { id: string; name: string } | null;
  folio: Folio | null;
  additionalGuests: Guest[];
  activities: ReservationActivity[];
  group?: { id: string; name: string; groupNo: string } | null;
  roomSaleType?: "PAID" | "COMPLIMENTARY";
  complimentaryReason?: string | null;
  discountType?: "PERCENT" | "AMOUNT" | null;
  discountBasis?: "TOTAL" | "PER_UNIT" | null;
  discountValue?: string | number;
  discountReason?: string | null;
};
type DeskLocation = { id: string; name: string; isActive?: boolean };
type GroupRow = {
  id: string;
  groupNo: string;
  name: string;
  customer: { firstName: string; lastName: string };
  summary: { rooms: number; pending: number; checkedIn: number; checkedOut: number; guests: number; charges: number; paid: number; balance: number; creditOutstanding: number };
};
type LinkedCommercialDocument = {
  id: string;
  documentNo: string;
  type: "QUOTATION" | "INVOICE";
  status: string;
  title: string | null;
  intro: string | null;
  headerText: string | null;
  footerText: string | null;
  issuedAt: string | null;
  expiresAt: string | null;
  dueAt: string | null;
  depositRequired: string | number;
  customer: { firstName: string; lastName: string | null; businessName: string | null; phone: string | null; email: string | null; billingEmail?: string | null; billingPhone?: string | null; address?: string | null } | null;
  prospectName: string | null;
  prospectPhone: string | null;
  prospectEmail: string | null;
  prospectAddress: string | null;
  location: { name: string } | null;
  lines: { description: string; details: string | null; quantity: string | number; unitLabel: string | null; unitPrice: string | number; lineTotal: string | number; taxRate: string | number; taxMode: string; taxTreatment: string }[];
  payments: { amount: string | number; kind: string; reference: string | null; paidAt: string; paymentMethod: { name: string } }[];
  subtotal: string | number;
  net: string | number;
  taxAmount: string | number;
  total: string | number;
  paidAmount: string | number;
  balance: string | number;
};

const date = (offset = 0) => {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  return d.toISOString().slice(0, 10);
};
const formatKes = (value: number) => `KSh ${value.toLocaleString("en-KE", { maximumFractionDigits: 2 })}`;
// Live mirror of the server's folioTotals (reception.routes.ts) — see the
// identical helper in Stays.tsx for the reasoning.
function folioTotals(folio: Folio | null, bizTax: BizTax | null) {
  if (!folio) return { charges: 0, paid: 0, balance: 0, tax: null };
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
  const fin = computeFinancialsFromRows(rows, 0);
  const paid = folio.payments.reduce((sum, p) => sum + Number(p.amount), 0);
  return { charges: fin.total, paid, balance: fin.total - paid, tax: fin };
}

/** api() that also tells the server which reception desk (location) this action is happening at. */
function apiAt(locationId: string) {
  return <T,>(path: string, init: RequestInit = {}) =>
    api<T>(path, { ...init, headers: { ...(locationId ? { "x-location-id": locationId } : {}), ...(init.headers as Record<string, string> | undefined) } });
}

type PillTone = "warning" | "secondary" | "success" | "muted" | "danger" | "info";
const PILL_TONES: Record<PillTone, string> = {
  info: "border-blue-500/70 bg-blue-50 text-blue-700",
  warning: "border-warning/70 text-warning",
  secondary: "border-secondary/70 text-secondary",
  success: "border-success/70 text-success",
  muted: "border-muted-foreground/50 text-muted-foreground",
  danger: "border-destructive/70 text-destructive",
};
function Pill({ tone, children }: { tone: PillTone; children: ReactNode }) {
  return <span className={cn("keep-round inline-block border border-dashed px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wider", PILL_TONES[tone])}>{children}</span>;
}
const STATUS_TONE: Record<ReservationStatus, PillTone> = {
  PENDING: "warning",
  CONFIRMED: "warning",
  CHECKED_IN: "success",
  CHECKED_OUT: "muted",
  CANCELLED: "danger",
  NO_SHOW: "danger",
};

const TH = "px-5 py-3 text-xs font-bold uppercase tracking-wider";

/** Shared hard-edged modal chrome for every Reception dialog. */
function ModalShell({ kicker, title, subtitle, onClose, footer, wide, tall, children }: {
  kicker: string;
  title: string;
  subtitle?: string;
  onClose: () => void;
  footer?: ReactNode;
  wide?: boolean;
  tall?: boolean;
  children: ReactNode;
}) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
      <div className={cn("flex max-h-[92vh] w-full flex-col overflow-hidden border-2 border-foreground/25 bg-card shadow-[8px_8px_0_0_rgba(0,0,0,0.25)]", tall && "h-[92vh]", wide ? "max-w-2xl" : "max-w-md")}>
        <div className="flex items-start justify-between gap-4 border-b-4 border-accent bg-muted/60 px-5 py-4">
          <div className="min-w-0">
            <p className="text-[11px] font-bold uppercase tracking-[0.2em] text-secondary">{kicker}</p>
            <h2 className="mt-0.5 truncate font-display text-2xl font-semibold leading-tight">{title}</h2>
            {subtitle && <p className="text-sm text-muted-foreground">{subtitle}</p>}
          </div>
          <button type="button" onClick={onClose} className="flex shrink-0 items-center gap-1.5 bg-black px-3 py-1.5 text-xs font-bold uppercase tracking-wider text-white transition hover:bg-black/80"><LuX className="size-4" /> Close</button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto">{children}</div>
        {footer && <div className="flex flex-wrap items-center justify-end gap-2 border-t-2 border-foreground/15 bg-muted/40 px-5 py-3.5">{footer}</div>}
      </div>
    </div>
  );
}

export default function Reception() {
  const toast = useToast();
  const user = useAppSelector((s) => s.auth.user);
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [rooms, setRooms] = useState<Room[]>([]);
  const [bookings, setBookings] = useState<Reservation[]>([]);
  const [locations, setLocations] = useState<DeskLocation[]>([]);
  const [businessName, setBusinessName] = useState("");
  const [bizTax, setBizTax] = useState<BizTax | null>(null);
  const [kidsBreakfastPrice, setKidsBreakfastPrice] = useState(0);
  const [kidsAtCheckIn, setKidsAtCheckIn] = useState<{ reservation: Reservation; arrivedOn?: string } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [working, setWorking] = useState("");
  const [cancelling, setCancelling] = useState<Reservation | null>(null);
  const [depositFor, setDepositFor] = useState<Reservation | null>(null);
  const [editing, setEditing] = useState<Reservation | null>(null);
  const [earlyArrival, setEarlyArrival] = useState<Reservation | null>(null);
  const [stayOpen, setStayOpen] = useState<Reservation | null>(null);
  const [newGuestOpen, setNewGuestOpen] = useState(false);
  const [groups, setGroups] = useState<GroupRow[]>([]);
  const [newGroupOpen, setNewGroupOpen] = useState(false);
  const [groupOpenId, setGroupOpenId] = useState<string | null>(null);
  const [showClosedGroups, setShowClosedGroups] = useState(false);
  const { fixed: fixedLocation, options: pickableLocations, selectedId: selectedLocationId, setLocation, effectiveId: deskId } = useWorkingLocation(locations);
  const at = useMemo(() => apiAt(deskId), [deskId]);
  const isSuperAdmin = user?.role?.name === "Super Admin";

  const load = useCallback(async (quiet = false) => {
    if (!quiet) setLoading(true);
    try {
      const [c, r, b, g] = await Promise.all([
        api<{ customers: Customer[] }>("/reception/customers"),
        api<{ rooms: Room[] }>("/rooms/rooms"),
        api<{ reservations: Reservation[] }>("/reception/reservations"),
        api<{ groups: GroupRow[] }>("/reception/groups"),
      ]);
      setCustomers(c.customers);
      setRooms(r.rooms);
      setBookings(b.reservations);
      setGroups(g.groups);
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load Reception");
    } finally {
      if (!quiet) setLoading(false);
    }
  }, []);
  useEffect(() => {
    void load();
    const timer = window.setInterval(() => void load(true), 10000);
    return () => window.clearInterval(timer);
  }, [load]);
  useEffect(() => {
    api<{ locations: DeskLocation[] }>("/locations").then((r) => setLocations(r.locations)).catch(() => {});
    api<{ profile: ({ businessName: string; breakfastChildPrice?: string | number | null } & BizTax) | null }>("/business-profile").then((r) => {
      setBusinessName(r.profile?.businessName ?? "");
      setBizTax(r.profile);
      setKidsBreakfastPrice(Number(r.profile?.breakfastChildPrice ?? 0));
    }).catch(() => {});
  }, []);

  // A link from an invoice opens its stay: /reservations?stay=<reservation id>.
  const [searchParams, setSearchParams] = useSearchParams();
  useEffect(() => {
    const stayId = searchParams.get("stay");
    if (!stayId || bookings.length === 0) return;
    const booking = bookings.find((b) => b.id === stayId);
    if (booking) setStayOpen(booking);
    setSearchParams({}, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bookings]);

  // Keep the open stay panel's data fresh against the latest load, and close
  // it automatically once the reservation reaches a terminal state.
  useEffect(() => {
    if (!stayOpen) return;
    const fresh = bookings.find((b) => b.id === stayOpen.id);
    if (!fresh || fresh.status !== "CHECKED_IN") { setStayOpen(null); return; }
    setStayOpen(fresh);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bookings]);

  const available = rooms.filter((r) => r.status === "VACANT" && r.cleanliness === "CLEAN");
  // Checked-out and cancelled/no-show stays move to Guest Stays — this list
  // stays a working queue instead of growing without bound.
  const activeBookings = bookings.filter((b) => b.status !== "CHECKED_OUT" && b.status !== "CANCELLED" && b.status !== "NO_SHOW");

  // Check in: a nightly booking whose check-in day is still ahead asks first whether the guest
  // arrived early (start the stay today and charge the extra nights) or keeps the booked dates.
  function startCheckIn(reservation: Reservation) {
    const booked = reservation.checkIn.slice(0, 10);
    if (reservation.checkIn.endsWith("T00:00:00.000Z") && localToday() < booked) setEarlyArrival(reservation);
    else askKidsBreakfast(reservation);
  }

  // A nightly booking with children asks whether the kids have breakfast (billed every morning).
  function askKidsBreakfast(reservation: Reservation, arrivedOn?: string) {
    if (reservation.children > 0 && kidsBreakfastPrice > 0 && reservation.checkIn.endsWith("T00:00:00.000Z")) setKidsAtCheckIn({ reservation, arrivedOn });
    else void checkIn(reservation, arrivedOn);
  }

  async function checkIn(reservation: Reservation, arrivedOn?: string, kidsBreakfast = 0) {
    setWorking(reservation.id);
    try {
      await at(`/reception/reservations/${reservation.id}/check-in`, { method: "PATCH", body: JSON.stringify({ ...(arrivedOn ? { arrivedOn } : {}), ...(kidsBreakfast > 0 ? { kidsBreakfast } : {}) }) });
      toast.success(`Room ${reservation.room.number}: guest checked in${arrivedOn ? " from today" : ""}.`);
      await load();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not check in");
    } finally {
      setWorking("");
    }
  }

  async function confirmBooking(reservation: Reservation) {
    setWorking(reservation.id);
    try {
      await at(`/reception/reservations/${reservation.id}/confirm`, { method: "PATCH" });
      toast.success(`${reservation.customer.firstName}'s booking is confirmed.`);
      await load();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not confirm the booking");
    } finally {
      setWorking("");
    }
  }

  async function markNoShow(reservation: Reservation) {
    if (!window.confirm(`Mark ${reservation.customer.firstName} ${reservation.customer.lastName} as a no-show?`)) return;
    setWorking(reservation.id);
    try {
      await at(`/reception/reservations/${reservation.id}/no-show`, { method: "PATCH" });
      toast.success("Marked as no-show.");
      await load();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not update reservation");
    } finally {
      setWorking("");
    }
  }

  // Who received the guest, and at which desk: the check-in (or, for a booking
  // not yet arrived, the creation) event's employee + location.
  const deskInfo = (b: Reservation) => {
    const event = b.activities.find((a) => a.action === "CHECKED_IN") ?? b.activities.find((a) => a.action === "CREATED");
    return { desk: event?.location?.name ?? b.location?.name ?? null, by: event?.employee ? `${event.employee.firstName} ${event.employee.lastName}` : null };
  };

  const paymentInfo = (b: Reservation) => {
    const totals = folioTotals(b.folio, bizTax);
    const paid = totals.paid;
    const balance = totals.balance;
    // A complimentary room has nothing to collect; only extras (if any) can still be owed.
    if (b.roomSaleType === "COMPLIMENTARY") return { label: "Complimentary", tone: "info" as PillTone, detail: balance > 0.01 ? `${formatKes(balance)} extras due` : "No charge" };
    // Before check-in the room isn't charged yet, so money taken is a deposit, not a settled bill.
    if (b.status === "PENDING" || b.status === "CONFIRMED") {
      const toPay = b.expectedBalance != null ? Math.max(0, b.expectedBalance) : null;
      const due = toPay != null && toPay > 0.01 ? `${formatKes(toPay)} to pay` : null;
      if (paid > 0.01) return { label: due ? "Deposit" : "Paid", tone: (due ? "warning" : "success") as PillTone, detail: [`${formatKes(paid)} deposit paid`, due].filter(Boolean).join(" · ") };
      if (due) return { label: "Pending", tone: "danger" as PillTone, detail: due };
    }
    if (paid > 0.01 && balance > 0.01) return { label: "Partially paid", tone: "warning" as PillTone, detail: `${formatKes(paid)} paid · ${formatKes(balance)} due` };
    if (paid > 0.01 && balance <= 0.01) return { label: "Paid", tone: "success" as PillTone, detail: `${formatKes(paid)} paid` };
    return { label: "Pending", tone: "danger" as PillTone, detail: balance > 0.01 ? `${formatKes(balance)} due` : "No payment yet" };
  };

  return (
    <div className="dashboard-square mx-auto max-w-7xl px-6 py-6 sm:px-8 sm:py-8 lg:px-10">
      <div className="relative">
        <div className="pointer-events-none absolute -bottom-2 left-3 right-1 top-2 rotate-[0.6deg] border border-black/10 bg-white/70" aria-hidden="true" />
        <div className="pointer-events-none absolute -left-2.5 -top-2.5 size-12 rotate-12 bg-[#f2921a] shadow-lg" aria-hidden="true" />
        <div
          className="relative flex flex-wrap items-center justify-between gap-2.5 overflow-hidden border border-black/10 bg-[#faf7f0] px-4 py-3 text-slate-800 shadow-[0_1px_1px_rgba(2,6,23,0.05),0_3px_5px_rgba(2,6,23,0.06),0_12px_22px_-8px_rgba(2,6,23,0.18)] sm:gap-3 sm:px-5 sm:py-4"
          style={{ backgroundImage: "repeating-linear-gradient(to bottom, transparent 0, transparent 27px, rgba(2,6,23,0.055) 28px)" }}
        >
          <div>
            <p className="text-xs font-semibold uppercase tracking-[0.18em] text-slate-500">Reception</p>
            <h1 className="mt-0.5 font-display text-sm font-semibold text-slate-900 sm:mt-1 sm:text-2xl">Check In</h1>
          </div>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs font-medium text-slate-600 sm:gap-4">
            <span className="hidden items-center gap-1.5 sm:flex"><LuBuilding2 className="size-3.5" /> {businessName || "—"}</span>
            <span className="flex items-center gap-1.5"><LuUserRound className="size-3.5" /> {user ? `${user.firstName} ${user.lastName}` : "—"}</span>
            {fixedLocation ? (
              <span className="flex items-center gap-1.5"><LuMapPin className="size-3.5" /> {fixedLocation.name}</span>
            ) : pickableLocations.length > 0 ? (
              <label className="flex items-center gap-1.5">
                <LuMapPin className="size-3.5" />
                <select value={selectedLocationId} onChange={(e) => setLocation(e.target.value)} className="border border-slate-300 bg-white px-1.5 py-1 text-xs font-medium text-slate-700 outline-none">
                  <option value="">Select desk…</option>
                  {pickableLocations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
                </select>
              </label>
            ) : null}
          </div>
        </div>
      </div>

      {error && <div className="mt-5 flex items-center gap-2 border border-destructive/30 bg-destructive/10 p-3 text-sm text-destructive"><LuCircleAlert />{error}</div>}

      <section className="mt-6 grid gap-4 sm:grid-cols-3">
        <StatCard icon={<LuBedDouble className="size-4" />} label="Ready rooms" value={available.length} tone="primary" />
        <StatCard icon={<LuUsers className="size-4" />} label="Guests in house" value={bookings.filter((b) => b.status === "CHECKED_IN").length} tone="secondary" />
        <StatCard icon={<LuCalendarCheck className="size-4" />} label="Upcoming" value={bookings.filter((b) => b.status === "PENDING" || b.status === "CONFIRMED").length} tone="accent" />
      </section>

      <section className="mt-6 overflow-hidden border bg-card shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b p-4">
          <div className="border-l-4 border-accent pl-3">
            <h2 className="font-display text-xl font-semibold leading-tight">Reservations &amp; check-ins</h2>
            <p className="text-xs text-muted-foreground">Completed and cancelled stays move to Guest Stays.</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <ActionButton tone="secondary" icon={<LuUsersRound />} onClick={() => setNewGroupOpen(true)}>New Group</ActionButton>
            <ActionButton tone="primary" icon={<LuUserPlus />} onClick={() => setNewGuestOpen(true)}>New Guest</ActionButton>
          </div>
        </div>
        {loading ? (
          <div className="p-16 text-center"><LuLoaderCircle className="mx-auto animate-spin" /></div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[760px] text-left text-sm">
              <thead className="bg-primary text-primary-foreground">
                <tr>
                  <th className={TH}>Guest</th>
                  <th className={TH}>Room</th>
                  <th className={TH}>Desk</th>
                  <th className={TH}>Payment</th>
                  <th className={TH}>Status</th>
                  <th className={cn(TH, "text-right")}>Action</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {activeBookings.map((b) => {
                  const info = deskInfo(b);
                  const payment = paymentInfo(b);
                  return (
                    <tr key={b.id} className="align-middle even:bg-muted/30">
                      <td className="px-5 py-3.5">
                        <p className="font-semibold">{b.customer.firstName} {b.customer.lastName}</p>
                        <p className="text-xs text-muted-foreground">{new Date(b.checkIn).toLocaleDateString('en-KE')} – {new Date(b.checkOut).toLocaleDateString('en-KE')}</p>
                        {b.group && <button type="button" onClick={() => setGroupOpenId(b.group!.id)} className="mt-1 text-xs font-semibold text-secondary hover:underline">Group: {b.group.name}</button>}
                      </td>
                      <td className="px-5 py-3.5">{b.room.number} · {b.room.roomType.name}</td>
                      <td className="px-5 py-3.5">
                        <p className="text-sm font-medium">{info.desk ?? "—"}</p>
                        {info.by && <p className="text-xs text-muted-foreground">by {info.by}</p>}
                      </td>
                      <td className="px-5 py-3.5">
                        <Pill tone={payment.tone}>{payment.label}</Pill>
                        <p className="mt-1 text-xs text-muted-foreground">{payment.detail}</p>
                      </td>
                      <td className="px-5 py-3.5">
                        <Pill tone={STATUS_TONE[b.status]}><ReservationStatusLabel status={b.status} /></Pill>
                        {b.source === "WEBSITE" && <p className="mt-1"><Pill tone="secondary">Web booking</Pill></p>}
                      </td>
                      <td className="px-5 py-3.5">
                        <div className="flex flex-wrap justify-end gap-2">
                          {(b.status === "PENDING" || b.status === "CONFIRMED") && (
                            <>
                              {b.status === "PENDING" && <ActionButton tone="secondary" icon={<LuCalendarCheck />} title="Confirm booking" loading={working === b.id} onClick={() => void confirmBooking(b)} />}
                              <ActionButton tone="primary" icon={<LuLogIn />} title="Check in" loading={working === b.id} onClick={() => startCheckIn(b)} />
                              <ActionButton tone="success" icon={<LuBanknote />} title="Record deposit" onClick={() => setDepositFor(b)} />
                              <ActionButton tone="neutral" icon={<LuPencil />} title="Edit booking (dates, room, guests)" onClick={() => setEditing(b)} />
                              {isSuperAdmin && <ActionButton tone="danger" icon={<LuBan />} title="Cancel reservation" onClick={() => setCancelling(b)} />}
                              {new Date(b.checkIn) <= new Date() && (
                                <ActionButton tone="neutral" icon={<LuUserX />} title="Mark as no-show" onClick={() => void markNoShow(b)} />
                              )}
                            </>
                          )}
                          {b.status === "CHECKED_IN" && (
                            <>
                              <ActionButton tone="success" icon={<LuBedDouble />} title="Manage stay" onClick={() => setStayOpen(b)} />
                              {isSuperAdmin && <ActionButton tone="danger" icon={<LuBan />} title="Cancel stay" onClick={() => setCancelling(b)} />}
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
                {activeBookings.length === 0 && (
                  <tr><td colSpan={6} className="px-5 py-10 text-center text-sm text-muted-foreground">No reservations yet.</td></tr>
                )}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {(() => {
        const visibleGroups = groups.filter((g) => showClosedGroups || g.summary.pending + g.summary.checkedIn > 0 || g.summary.creditOutstanding > 0.01);
        if (groups.length === 0) return null;
        return (
          <section className="mt-6 overflow-hidden border bg-card shadow-sm">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b p-4">
              <div className="border-l-4 border-secondary pl-3">
                <h2 className="font-display text-xl font-semibold leading-tight">Groups</h2>
                <p className="text-xs text-muted-foreground">Parties booked together — check in, check out and pay for all their rooms at once.</p>
              </div>
              <label className="flex items-center gap-2 text-xs text-muted-foreground"><input type="checkbox" checked={showClosedGroups} onChange={(e) => setShowClosedGroups(e.target.checked)} /> Show completed groups</label>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[760px] text-left text-sm">
                <thead className="bg-primary text-primary-foreground"><tr><th className={TH}>Group</th><th className={TH}>Rooms</th><th className={TH}>Guests</th><th className={cn(TH, "text-right")}>Balance</th><th className={cn(TH, "text-right")}>Action</th></tr></thead>
                <tbody className="divide-y">
                  {visibleGroups.map((g) => (
                    <tr key={g.id} className="align-middle even:bg-muted/30">
                      <td className="px-5 py-3.5"><p className="font-semibold">{g.name}</p><p className="text-xs text-muted-foreground">{g.groupNo} · {g.customer.firstName} {g.customer.lastName}</p></td>
                      <td className="px-5 py-3.5">{g.summary.rooms}<span className="block text-xs text-muted-foreground">{g.summary.checkedIn} in house{g.summary.pending > 0 ? ` · ${g.summary.pending} waiting` : ""}{g.summary.checkedOut > 0 ? ` · ${g.summary.checkedOut} out` : ""}</span></td>
                      <td className="px-5 py-3.5">{g.summary.guests}</td>
                      <td className="px-5 py-3.5 text-right tabular-nums">{formatKes(Math.max(0, g.summary.balance))}{g.summary.creditOutstanding > 0.01 && <span className="block text-xs font-semibold text-warning">{formatKes(g.summary.creditOutstanding)} on credit</span>}</td>
                      <td className="px-5 py-3.5 text-right"><ActionButton tone="success" icon={<LuUsersRound />} title="Manage group" onClick={() => setGroupOpenId(g.id)} /></td>
                    </tr>
                  ))}
                  {visibleGroups.length === 0 && <tr><td colSpan={5} className="px-5 py-8 text-center text-sm text-muted-foreground">No active groups.</td></tr>}
                </tbody>
              </table>
            </div>
          </section>
        );
      })()}

      {newGroupOpen && (
        <GroupCheckInModal
          customers={customers}
          rooms={rooms}
          at={at}
          onClose={() => setNewGroupOpen(false)}
          onDone={(id) => { setNewGroupOpen(false); void load(); setGroupOpenId(id); }}
          onCustomerCreated={() => void load(true)}
        />
      )}
      {groupOpenId && (
        <GroupModal
          groupId={groupOpenId}
          at={at}
          rooms={rooms}
          customers={customers}
          onClose={() => setGroupOpenId(null)}
          onChanged={() => void load(true)}
          onOpenStay={(id) => { const b = bookings.find((x) => x.id === id); if (b) setStayOpen(b); }}
        />
      )}
      {newGuestOpen && (
        <NewGuestModal
          customers={customers}
          rooms={rooms}
          at={at}
          onClose={() => setNewGuestOpen(false)}
          onDone={() => { setNewGuestOpen(false); void load(); }}
          onCustomerCreated={() => void load(true)}
          kidsBreakfastPrice={kidsBreakfastPrice}
        />
      )}
      {earlyArrival && (
        <EarlyArrivalModal
          reservation={earlyArrival}
          onClose={() => setEarlyArrival(null)}
          onChoose={(startToday) => { const r = earlyArrival; setEarlyArrival(null); askKidsBreakfast(r, startToday ? localToday() : undefined); }}
        />
      )}
      {kidsAtCheckIn && (
        <KidsBreakfastModal
          reservation={kidsAtCheckIn.reservation}
          arrivedOn={kidsAtCheckIn.arrivedOn}
          price={kidsBreakfastPrice}
          onClose={() => setKidsAtCheckIn(null)}
          onChoose={(kids) => { const k = kidsAtCheckIn; setKidsAtCheckIn(null); void checkIn(k.reservation, k.arrivedOn, kids); }}
        />
      )}
      {editing && (
        <EditBookingModal reservation={editing} rooms={rooms} at={at} onClose={() => setEditing(null)} onDone={() => { setEditing(null); void load(true); }} />
      )}
      {depositFor && (
        <DepositModal reservation={depositFor} at={at} onClose={() => setDepositFor(null)} onDone={() => { setDepositFor(null); void load(true); }} />
      )}
      {cancelling && (
        <CancelModal
          reservation={cancelling}
          at={at}
          onClose={() => setCancelling(null)}
          onCancelled={() => { setCancelling(null); void load(); }}
        />
      )}
      {stayOpen && (
        <StayModal
          reservation={stayOpen}
          rooms={rooms}
          at={at}
          onClose={() => setStayOpen(null)}
          onChanged={() => load(true)}
          onCheckedOut={() => { setStayOpen(null); void load(); }}
        />
      )}
    </div>
  );
}

type ApiAt = ReturnType<typeof apiAt>;

const STEPS = ["Guest", "Room & stay", "Booking"] as const;

function StepLabel({ n, label, state, onClick }: { n: number; label: string; state: "done" | "current" | "todo"; onClick?: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={!onClick}
      className={cn(
        "flex flex-1 items-center gap-2 border-b-4 px-3 py-2.5 text-left text-xs font-bold uppercase tracking-wider transition",
        state === "current" ? "border-secondary bg-card text-foreground" : state === "done" ? "border-success bg-card text-success hover:bg-muted" : "border-transparent text-muted-foreground",
      )}
    >
      <span className={cn("flex size-5 items-center justify-center text-[11px]", state === "current" ? "bg-secondary text-secondary-foreground" : state === "done" ? "bg-success text-white" : "bg-muted")}>
        {state === "done" ? <LuCheck className="size-3" /> : n}
      </span>
      {label}
    </button>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div>
      <p className="mb-2 border-l-4 border-accent pl-2 text-xs font-bold uppercase tracking-wider text-muted-foreground">{title}</p>
      <div className="grid gap-3 sm:grid-cols-2">{children}</div>
    </div>
  );
}

/** Active payment methods a deposit can be taken with (Room Charge bills a POS order to a
 * folio, so it can't pay the folio itself). */
function useDepositMethods() {
  const [methods, setMethods] = useState<PaymentMethod[]>([]);
  useEffect(() => {
    api<{ methods: (PaymentMethod & { code: string })[] }>("/payment-methods?activeOnly=true")
      .then((r) => setMethods(r.methods.filter((m) => m.code !== "ROOM_CHARGE")))
      .catch(() => {});
  }, []);
  return methods;
}

type DepositDraft = { paymentMethodId: string; amount: string; reference: string };
const emptyDeposit: DepositDraft = { paymentMethodId: "", amount: "", reference: "" };

/** Why a deposit can't be sent yet, or null. A blank amount is fine when the deposit is optional. */
function depositProblem(d: DepositDraft, methods: PaymentMethod[], optional: boolean) {
  if (!d.amount.trim()) return optional ? null : "Enter the deposit amount";
  if (!(Number(d.amount) > 0)) return "Enter a deposit amount above zero";
  const method = methods.find((m) => m.id === d.paymentMethodId);
  if (!method) return "Choose how the deposit was paid";
  if (method.requiresReference && !d.reference.trim()) return `Enter the ${method.name} reference`;
  return null;
}

function DepositFields({ value, onChange, methods }: { value: DepositDraft; onChange: (next: DepositDraft) => void; methods: PaymentMethod[] }) {
  const method = methods.find((m) => m.id === value.paymentMethodId);
  return (
    <>
      <label className="text-sm font-medium">Amount
        <input type="number" min="0" step="0.01" className="input mt-1.5" placeholder="KSh" value={value.amount} onChange={(e) => onChange({ ...value, amount: e.target.value })} />
      </label>
      <label className="text-sm font-medium">Paid with
        <select className="input mt-1.5" value={value.paymentMethodId} onChange={(e) => onChange({ ...value, paymentMethodId: e.target.value })}>
          <option value="">Choose…</option>
          {methods.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
        </select>
      </label>
      <label className="text-sm font-medium sm:col-span-2">Reference {method?.requiresReference ? <span className="text-destructive">*</span> : <span className="font-normal text-muted-foreground">(optional)</span>}
        <input className="input mt-1.5" placeholder={method?.requiresReference ? "e.g. M-Pesa code" : ""} value={value.reference} onChange={(e) => onChange({ ...value, reference: e.target.value })} />
      </label>
    </>
  );
}

const depositPayload = (d: DepositDraft) => ({ paymentMethodId: d.paymentMethodId, amount: Number(d.amount), reference: d.reference.trim() || undefined });

/** Takes a deposit on a booking before the guest arrives (pending or confirmed). The server
 * caps it at what the stay is expected to cost. */
function DepositModal({ reservation, at, onClose, onDone }: { reservation: Reservation; at: ApiAt; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const methods = useDepositMethods();
  const [deposit, setDeposit] = useState<DepositDraft>(emptyDeposit);
  const [saving, setSaving] = useState(false);
  const problem = depositProblem(deposit, methods, false);
  const paid = (reservation.folio?.payments ?? []).reduce((sum, p) => sum + Number(p.amount), 0);

  async function save() {
    if (problem) { toast.error(problem); return; }
    setSaving(true);
    try {
      await at(`/reception/reservations/${reservation.id}/folio/deposits`, { method: "POST", body: JSON.stringify(depositPayload(deposit)) });
      toast.success("Deposit recorded.");
      onDone();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not record the deposit");
    } finally {
      setSaving(false);
    }
  }

  return (
    <ModalShell
      kicker="Record deposit"
      title={`${reservation.customer.firstName} ${reservation.customer.lastName ?? ""}`.trim()}
      subtitle={`${reservation.reservationNo} · Room ${reservation.room.number}`}
      onClose={onClose}
      footer={
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className="border-2 border-foreground/20 bg-card px-4 py-2 text-xs font-bold uppercase tracking-wider hover:bg-muted">Cancel</button>
          <button type="button" onClick={() => void save()} disabled={saving || Boolean(problem)} className="bg-primary px-5 py-2 text-xs font-bold uppercase tracking-wider text-primary-foreground transition hover:brightness-110 disabled:opacity-50">{saving ? "Saving…" : "Record deposit"}</button>
        </div>
      }
    >
      <div className="space-y-4 p-5">
        {paid > 0 && <p className="text-sm text-muted-foreground">Already paid on this booking: <span className="font-semibold text-foreground">{formatKes(paid)}</span></p>}
        <div className="grid gap-3 sm:grid-cols-2"><DepositFields value={deposit} onChange={setDeposit} methods={methods} /></div>
        <p className="text-xs text-muted-foreground">The deposit counts against the stay's charges once the guest checks in. It can't be more than the stay is expected to cost.</p>
      </div>
    </ModalShell>
  );
}

/** The desk's own calendar date (never toISOString, which is UTC and a day off around midnight). */
function localToday() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** Checking in a guest before their booked day: start the stay today (the extra nights are
 * charged) or keep the booked dates. */
function EarlyArrivalModal({ reservation, onClose, onChoose }: { reservation: Reservation; onClose: () => void; onChoose: (startToday: boolean) => void }) {
  const booked = reservation.checkIn.slice(0, 10);
  const extra = Math.round((Date.parse(`${booked}T00:00:00Z`) - Date.parse(`${localToday()}T00:00:00Z`)) / 86_400_000);
  const shown = (iso: string) => new Date(`${iso.slice(0, 10)}T00:00:00`).toLocaleDateString("en-KE");
  return (
    <ModalShell
      kicker="Early arrival?"
      title={`${reservation.customer.firstName} ${reservation.customer.lastName ?? ""}`.trim()}
      subtitle={`${reservation.reservationNo} · Room ${reservation.room.number}`}
      onClose={onClose}
      footer={
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" onClick={onClose} className="border-2 border-foreground/20 bg-card px-4 py-2 text-xs font-bold uppercase tracking-wider hover:bg-muted">Cancel</button>
          <button type="button" onClick={() => onChoose(false)} className="border-2 border-foreground/20 bg-card px-4 py-2 text-xs font-bold uppercase tracking-wider hover:bg-muted">Keep booked dates</button>
          <button type="button" onClick={() => onChoose(true)} className="bg-primary px-5 py-2 text-xs font-bold uppercase tracking-wider text-primary-foreground transition hover:brightness-110">Start today (+{extra} night{extra === 1 ? "" : "s"})</button>
        </div>
      }
    >
      <div className="space-y-3 p-5 text-sm">
        <p>This guest is booked from <span className="font-semibold">{shown(reservation.checkIn)}</span> to <span className="font-semibold">{shown(reservation.checkOut)}</span>, but today is <span className="font-semibold">{shown(localToday())}</span>.</p>
        <p><span className="font-semibold">Start today</span> moves the stay to begin today and charges the {extra} extra night{extra === 1 ? "" : "s"}, if the room is free until then.</p>
        <p className="text-muted-foreground"><span className="font-semibold text-foreground">Keep booked dates</span> checks them in now but charges only the booked nights.</p>
      </div>
    </ModalShell>
  );
}

/** Checking in a booking with children: how many kids have breakfast, billed at the kids'
 * breakfast price every morning of the stay (from the morning after the first night). */
function KidsBreakfastModal({ reservation, arrivedOn, price, onClose, onChoose }: { reservation: Reservation; arrivedOn?: string; price: number; onClose: () => void; onChoose: (kids: number) => void }) {
  const [kids, setKids] = useState(String(reservation.children));
  const from = arrivedOn ?? reservation.checkIn.slice(0, 10);
  const mornings = Math.max(1, Math.round((Date.parse(reservation.checkOut.slice(0, 10)) - Date.parse(from)) / 86_400_000));
  const count = Math.max(0, Math.floor(Number(kids) || 0));
  return (
    <ModalShell
      kicker="Kids breakfast"
      title={`${reservation.customer.firstName} ${reservation.customer.lastName ?? ""}`.trim()}
      subtitle={`${reservation.reservationNo} · Room ${reservation.room.number} · ${reservation.children} child${reservation.children === 1 ? "" : "ren"}`}
      onClose={onClose}
      footer={
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" onClick={onClose} className="border-2 border-foreground/20 bg-card px-4 py-2 text-xs font-bold uppercase tracking-wider hover:bg-muted">Cancel</button>
          <button type="button" onClick={() => onChoose(0)} className="border-2 border-foreground/20 bg-card px-4 py-2 text-xs font-bold uppercase tracking-wider hover:bg-muted">No kids breakfast</button>
          <button type="button" disabled={count < 1} onClick={() => onChoose(count)} className="bg-primary px-5 py-2 text-xs font-bold uppercase tracking-wider text-primary-foreground transition hover:brightness-110 disabled:opacity-60">Check in + {formatKes(count * price * mornings)}</button>
        </div>
      }
    >
      <div className="space-y-3 p-5 text-sm">
        <label className="block text-sm font-medium">Kids having breakfast<input type="number" min="0" max="20" className="input mt-1.5 w-28" value={kids} onChange={(e) => setKids(e.target.value)} /></label>
        <p className="text-muted-foreground">{count} x {formatKes(price)} x {mornings} morning{mornings === 1 ? "" : "s"}, added to the bill and counted as restaurant sales. More can be added on the stay later.</p>
      </div>
    </ModalShell>
  );
}

/** A booking's date as a form value: a plain date for nightly stays (stored at midnight UTC),
 * a local date-time for one booked by the hour. */
function bookingInputValue(iso: string) {
  if (iso.slice(10) === "T00:00:00.000Z") return iso.slice(0, 10);
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** Changes a reserved (not yet checked-in) booking: dates, room, rate, guests, notes. The
 * server checks the room is free for the new dates and that a deposit already taken isn't
 * more than the changed stay would cost. */
function EditBookingModal({ reservation, rooms, at, onClose, onDone }: { reservation: Reservation; rooms: Room[]; at: ApiAt; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [roomId, setRoomId] = useState(reservation.room.id);
  const [rateId, setRateId] = useState(reservation.rateId ?? "");
  const [checkIn, setCheckIn] = useState(bookingInputValue(reservation.checkIn));
  const [checkOut, setCheckOut] = useState(bookingInputValue(reservation.checkOut));
  const [adults, setAdults] = useState(String(reservation.adults));
  const [children, setChildren] = useState(String(reservation.children));
  const [notes, setNotes] = useState(reservation.notes ?? "");
  const [saving, setSaving] = useState(false);

  // Any room but one taken out of service; whether it's free on the new dates is checked on save.
  const choices = rooms.filter((r) => r.status !== "OUT_OF_SERVICE" || r.id === reservation.room.id);
  const room = rooms.find((r) => r.id === roomId);
  const hourly = checkIn.length > 10;
  // Same as the server: the booked price stays while the room type and rate stay the same.
  const keepsPrice = room?.roomType.id === reservation.room.roomType.id && (rateId || null) === (reservation.rateId ?? null);
  const agreed = keepsPrice && reservation.agreedPrice != null ? Number(reservation.agreedPrice) : null;
  const pricing = room ? roomPricing(room, rateId, checkIn, checkOut, Number(adults) + Number(children), agreed) : null;
  const needsRate = Boolean(room) && hasVariants(room!) && !rateId;
  const datesValid = new Date(checkOut) > new Date(checkIn);
  const valid = Boolean(room) && !needsRate && datesValid && Number(adults) >= 1 && Number(children) >= 0;
  const paid = (reservation.folio?.payments ?? []).reduce((sum, p) => sum + Number(p.amount), 0);

  function pickRoom(id: string) {
    setRoomId(id);
    // A rate belongs to a room type: keep it only while the type stays the same.
    const next = rooms.find((r) => r.id === id);
    if (!next?.roomType.rates.some((r) => r.id === rateId)) setRateId("");
  }

  async function save() {
    if (!valid) return;
    setSaving(true);
    try {
      await at(`/reception/reservations/${reservation.id}`, {
        method: "PATCH",
        body: JSON.stringify({
          roomId,
          rateId: rateId || null,
          checkIn: toApiDate(checkIn),
          checkOut: toApiDate(checkOut),
          adults: Number(adults),
          children: Number(children),
          notes: notes.trim() || undefined,
        }),
      });
      toast.success("Booking updated.");
      onDone();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not update the booking");
    } finally {
      setSaving(false);
    }
  }

  return (
    <ModalShell
      kicker="Edit booking"
      title={`${reservation.customer.firstName} ${reservation.customer.lastName ?? ""}`.trim()}
      subtitle={`${reservation.reservationNo} · currently Room ${reservation.room.number}`}
      onClose={onClose}
      wide
      footer={
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className="border-2 border-foreground/20 bg-card px-4 py-2 text-xs font-bold uppercase tracking-wider hover:bg-muted">Cancel</button>
          <button type="button" onClick={() => void save()} disabled={saving || !valid} className="bg-primary px-5 py-2 text-xs font-bold uppercase tracking-wider text-primary-foreground transition hover:brightness-110 disabled:opacity-50">{saving ? "Saving…" : "Save changes"}</button>
        </div>
      }
    >
      <div className="space-y-5 p-5">
        <Section title="Room">
          <div className="sm:col-span-2">
            <SearchableSelect
              options={choices.map((r) => ({ value: r.id, label: `Room ${r.number}${r.name ? ` — ${r.name}` : ""} · ${r.roomType.name}`, hint: `${r.capacity} guests · ${roomPriceHint(r)}` }))}
              value={roomId}
              onChange={pickRoom}
              placeholder="Select a room"
              searchPlaceholder="Search rooms…"
              emptyText="No rooms match."
            />
          </div>
          {room && hasVariants(room) && (
            <label className="text-sm font-medium sm:col-span-2">Rate *
              <select className="input mt-1.5" value={rateId} onChange={(e) => setRateId(e.target.value)}>
                <option value="" disabled>Select a rate</option>
                {room.roomType.rates.map((r) => <option key={r.id} value={r.id}>{r.name} — KSh {Number(r.price).toLocaleString("en-KE")}{r.unit ? ` / ${unitWord(r.unit.name)}` : ""}</option>)}
              </select>
            </label>
          )}
        </Section>
        <Section title="Stay">
          <label className="text-sm font-medium">{hourly ? "Start" : "Check-in date"}<input type={hourly ? "datetime-local" : "date"} className="input mt-1.5" value={checkIn} onChange={(e) => setCheckIn(e.target.value)} /></label>
          <label className="text-sm font-medium">{hourly ? "End" : "Check-out date"}<input type={hourly ? "datetime-local" : "date"} className="input mt-1.5" min={checkIn} value={checkOut} onChange={(e) => setCheckOut(e.target.value)} /></label>
          <label className="text-sm font-medium">Adults<input type="number" min="1" className="input mt-1.5" value={adults} onChange={(e) => setAdults(e.target.value)} /></label>
          <label className="text-sm font-medium">Children<input type="number" min="0" className="input mt-1.5" value={children} onChange={(e) => setChildren(e.target.value)} /></label>
          <label className="text-sm font-medium sm:col-span-2">Notes <span className="font-normal text-muted-foreground">(optional)</span>
            <textarea rows={2} className="input mt-1.5" value={notes} onChange={(e) => setNotes(e.target.value)} />
          </label>
        </Section>
        {room && pricing && (
          <div className="flex items-start justify-between gap-3 border border-l-4 border-l-secondary bg-secondary/5 p-3">
            <div>
              <p className="text-sm font-semibold">Room {room.number} · {room.roomType.name}</p>
              <p className="mt-0.5 text-xs text-muted-foreground">{pricing.quantity} {unitWord(pricing.unitName)}{pricing.quantity === 1 ? "" : "s"}{pricing.rateName ? ` · ${pricing.rateName}` : ""} · sleeps {room.capacity}</p>
            </div>
            <p className="text-right text-sm font-bold text-secondary">{formatKes(pricing.total)}<span className="block text-[11px] font-normal text-muted-foreground">before any discount on this booking</span></p>
          </div>
        )}
        {!datesValid && <p className="text-xs font-semibold text-destructive">{hourly ? "End must be after start." : "Check-out must be after check-in."}</p>}
        {needsRate && <p className="text-xs font-semibold text-destructive">This room is sold by rate — pick one to continue.</p>}
        {paid > 0.01 && <p className="text-xs text-muted-foreground">{formatKes(paid)} deposit already paid. The change can&apos;t make the stay cost less than that.</p>}
      </div>
    </ModalShell>
  );
}

function NewGuestModal({ customers, rooms, at, onClose, onDone, onCustomerCreated, kidsBreakfastPrice }: {
  kidsBreakfastPrice: number;
  customers: Customer[];
  rooms: Room[];
  at: ApiAt;
  onClose: () => void;
  onDone: () => void;
  onCustomerCreated: () => void;
}) {
  const toast = useToast();
  const [step, setStep] = useState(0);
  const [mode, setMode] = useState<"existing" | "new">("existing");
  const phoneRequired = useCustomerPhoneRequired();
  const [customerId, setCustomerId] = useState("");
  const [guest, setGuest] = useState({
    firstName: "", lastName: "", phone: "", email: "", customerType: "PERSONAL" as (typeof CUSTOMER_TYPES)[number],
    idNumber: "",
    businessName: "", registrationNumber: "", kraPin: "", contactPerson: "", billingPhone: "", billingEmail: "",
  });
  const [roomId, setRoomId] = useState("");
  const [rateId, setRateId] = useState("");
  const [checkIn, setCheckIn] = useState(date());
  const [checkOut, setCheckOut] = useState(date(1));
  const [adults, setAdults] = useState("1");
  const [children, setChildren] = useState("0");
  const [kidsBreakfast, setKidsBreakfast] = useState("0");
  const [source, setSource] = useState<(typeof RESERVATION_SOURCES)[number]>("WALK_IN");
  const [bookingDate, setBookingDate] = useState(date());
  const [arrival, setArrival] = useState<"CHECKED_IN" | "PENDING">("CHECKED_IN");
  const [terms, setTerms] = useState<RoomTerms>(defaultTerms());
  const [notes, setNotes] = useState("");
  const depositMethods = useDepositMethods();
  const [deposit, setDeposit] = useState<DepositDraft>(emptyDeposit);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const available = rooms.filter((r) => r.status === "VACANT" && r.cleanliness === "CLEAN");
  const room = rooms.find((r) => r.id === roomId);
  const chosenCustomer = customers.find((c) => c.id === customerId);
  const pricing = room ? roomPricing(room, rateId, checkIn, checkOut, Number(adults) + Number(children)) : null;
  const hourly = Boolean(pricing?.hourly);
  const qty = pricing?.quantity ?? 0;
  const roomGross = pricing?.total ?? 0;
  const needsRate = Boolean(room) && hasVariants(room!) && !rateId;
  const roomOff = termsDiscount(terms, roomGross, qty);
  // Kids' breakfast when checking straight in: every morning of a nightly stay.
  const offersKidsBreakfast = arrival === "CHECKED_IN" && kidsBreakfastPrice > 0 && Number(children) > 0 && !hourly;
  const kidsBreakfastCount = offersKidsBreakfast ? Math.min(Number(children), Math.max(0, Math.floor(Number(kidsBreakfast) || 0))) : 0;
  const kidsMornings = Math.max(1, Math.round((Date.parse(checkOut.slice(0, 10)) - Date.parse(checkIn.slice(0, 10))) / 86_400_000));
  const guestValid = mode === "existing"
    ? Boolean(customerId)
    : (guest.customerType === "BUSINESS" ? Boolean(guest.businessName.trim()) : Boolean(guest.firstName.trim())) && (!phoneRequired || guest.phone.trim().length >= 9);
  const stayValid = Boolean(roomId) && !needsRate && new Date(checkOut) > new Date(checkIn) && Number(adults) >= 1 && !termsInvalid(terms);
  const depositIssue = depositProblem(deposit, depositMethods, true);
  const valid = [guestValid, stayValid, !depositIssue];
  const guestName = mode === "existing"
    ? (chosenCustomer ? `${chosenCustomer.firstName} ${chosenCustomer.lastName}` : "—")
    : (guest.customerType === "BUSINESS" ? guest.businessName.trim() : `${guest.firstName} ${guest.lastName}`.trim()) || "—";

  function pickRoom(id: string) {
    setRoomId(id);
    setRateId("");
    const dated = (v: string) => v.slice(0, 10);
    setCheckIn((v) => dated(v));
    setCheckOut((v) => dated(v));
  }
  function pickRate(id: string) {
    setRateId(id);
    const chosen = room?.roomType.rates.find((r) => r.id === id);
    const wantsTime = chosen?.unit?.measurementKind === "HOURS" || chosen?.unit?.systemKey === "HOUR";
    const stamp = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}T${String(d.getHours()).padStart(2, "0")}:00`;
    if (wantsTime) {
      const start = new Date();
      start.setMinutes(0, 0, 0);
      setCheckIn(stamp(start));
      setCheckOut(stamp(new Date(start.getTime() + 3_600_000)));
    } else {
      setCheckIn((v) => v.slice(0, 10) || date());
      setCheckOut((v) => (v.length > 10 || !v ? date(1) : v));
    }
  }

  async function complete() {
    setSaving(true);
    setError("");
    try {
      let id = customerId;
      if (mode === "new") {
        const created = await at<{ customer: Customer }>("/reception/customers", {
          method: "POST",
          body: JSON.stringify({
            ...guest,
            // The backend's one required "name" field always doubles as the
            // display name — for a business guest that's the business name,
            // not a person, so there's no separate first/last name to ask for.
            firstName: guest.customerType === "BUSINESS" ? guest.businessName.trim() : guest.firstName,
            lastName: guest.customerType === "BUSINESS" ? undefined : (guest.lastName || undefined),
            email: guest.email || undefined,
          }),
        });
        id = created.customer.id;
        // If the booking below fails, retrying must not create the guest twice.
        setCustomerId(id);
        setMode("existing");
        onCustomerCreated();
      }
      await at("/reception/reservations", {
        method: "POST",
        body: JSON.stringify({
          customerId: id,
          roomId,
          rateId: rateId || undefined,
          checkIn: toApiDate(checkIn),
          checkOut: toApiDate(checkOut),
          adults: Number(adults),
          children: Number(children),
          source,
          bookingDate,
          notes: notes.trim() || undefined,
          status: arrival,
          ...(kidsBreakfastCount > 0 ? { kidsBreakfast: kidsBreakfastCount } : {}),
          ...termsPayload(terms),
          ...(deposit.amount.trim() ? { deposit: depositPayload(deposit) } : {}),
        }),
      });
      const withDeposit = deposit.amount.trim() ? ` Deposit of ${formatKes(Number(deposit.amount))} recorded.` : "";
      toast.success(`${arrival === "CHECKED_IN" ? "Guest checked in." : "Reservation created."}${withDeposit}`);
      onDone();
    } catch (e) {
      const message = e instanceof Error ? e.message : "Could not complete this booking";
      setError(message);
      toast.error(message);
    } finally {
      setSaving(false);
    }
  }

  const last = step === STEPS.length - 1;
  return (
    <ModalShell
      wide
      tall
      kicker="Reception"
      title="New Guest"
      subtitle={STEPS[step]}
      onClose={onClose}
      footer={
        <>
          {step > 0 && <button type="button" onClick={() => setStep(step - 1)} className="border-2 border-foreground/20 bg-card px-4 py-2 text-xs font-bold uppercase tracking-wider hover:bg-muted">Back</button>}
          {!last ? (
            <button type="button" disabled={!valid[step]} onClick={() => setStep(step + 1)} className="bg-primary px-5 py-2 text-xs font-bold uppercase tracking-wider text-primary-foreground transition hover:brightness-110 disabled:opacity-50">Next</button>
          ) : (
            <button type="button" disabled={saving || !valid[0] || !valid[1] || !valid[2]} onClick={() => void complete()} className="inline-flex items-center gap-2 bg-success px-5 py-2 text-xs font-bold uppercase tracking-wider text-white transition hover:brightness-110 disabled:opacity-50">
              {saving && <LuLoaderCircle className="size-4 animate-spin" />} Complete
            </button>
          )}
        </>
      }
    >
      <div className="flex border-b bg-muted/40">
        {STEPS.map((label, i) => (
          <StepLabel key={label} n={i + 1} label={label} state={i === step ? "current" : i < step ? "done" : "todo"} onClick={i < step || (i > step && valid.slice(0, i).every(Boolean)) ? () => setStep(i) : undefined} />
        ))}
      </div>

      <div className="space-y-5 p-5">
        {error && <div className="flex items-center gap-2 border border-destructive/30 bg-destructive/10 p-3 text-sm text-destructive"><LuCircleAlert />{error}</div>}

        {step === 0 && (
          <>
            <div className="grid grid-cols-2 border-2 border-foreground/20 text-xs font-bold uppercase tracking-wider">
              {(["existing", "new"] as const).map((m) => (
                <button key={m} type="button" onClick={() => setMode(m)} className={cn("px-3 py-2.5 transition", mode === m ? "bg-secondary text-secondary-foreground" : "bg-card hover:bg-muted")}>
                  {m === "existing" ? "Existing guest" : "Create new guest"}
                </button>
              ))}
            </div>
            {mode === "existing" ? (
              <Section title="Select from your guests">
                <div className="sm:col-span-2">
                  <SearchableSelect
                    options={customers.map((c) => ({ value: c.id, label: `${c.firstName} ${c.lastName}`.trim(), hint: c.phone ?? undefined, keywords: c.idNumber ?? undefined }))}
                    value={customerId}
                    onChange={setCustomerId}
                    placeholder="Search guest by name, phone or ID/passport…"
                    searchPlaceholder="Search guests…"
                    emptyText="No guests match — create a new one."
                  />
                </div>
                {chosenCustomer && (
                  <p className="border bg-muted/40 p-3 text-xs text-muted-foreground sm:col-span-2">
                    {chosenCustomer.phone ?? "No phone"}{chosenCustomer.email ? ` · ${chosenCustomer.email}` : ""}{chosenCustomer.idNumber ? ` · ID ${chosenCustomer.idNumber}` : ""}
                  </p>
                )}
              </Section>
            ) : (
              <Section title={guest.customerType === "BUSINESS" ? "Company details" : "Guest details"}>
                <label className="text-sm font-medium sm:col-span-2">Guest type
                  <select className="input mt-1.5" value={guest.customerType} onChange={(e) => setGuest({ ...guest, customerType: e.target.value as (typeof CUSTOMER_TYPES)[number] })}>
                    {CUSTOMER_TYPES.map((t) => <option key={t} value={t}>{titleCase(t)}</option>)}
                  </select>
                </label>
                {guest.customerType === "BUSINESS" ? (
                  <>
                    <label className="text-sm font-medium sm:col-span-2">Business name *
                      <input className="input mt-1.5" placeholder="e.g. Acme Traders Ltd" value={guest.businessName} onChange={(e) => setGuest({ ...guest, businessName: e.target.value })} />
                    </label>
                    <label className="text-sm font-medium">Contact person
                      <input className="input mt-1.5" placeholder="e.g. Jane Doe" value={guest.contactPerson} onChange={(e) => setGuest({ ...guest, contactPerson: e.target.value })} />
                    </label>
                    <label className="text-sm font-medium">{phoneRequired ? "Phone *" : "Phone (optional)"}<input className="input mt-1.5" value={guest.phone} onChange={(e) => setGuest({ ...guest, phone: e.target.value })} /></label>
                    <label className="text-sm font-medium">Email<input type="email" className="input mt-1.5" value={guest.email} onChange={(e) => setGuest({ ...guest, email: e.target.value })} /></label>
                    <label className="text-sm font-medium">Billing phone <span className="font-normal text-muted-foreground">(if different)</span>
                      <input className="input mt-1.5" value={guest.billingPhone} onChange={(e) => setGuest({ ...guest, billingPhone: e.target.value })} />
                    </label>
                    <label className="text-sm font-medium">Billing email <span className="font-normal text-muted-foreground">(if different)</span>
                      <input type="email" className="input mt-1.5" value={guest.billingEmail} onChange={(e) => setGuest({ ...guest, billingEmail: e.target.value })} />
                    </label>
                    <label className="text-sm font-medium">Registration number
                      <input className="input mt-1.5" placeholder="e.g. BN-2024-104567" value={guest.registrationNumber} onChange={(e) => setGuest({ ...guest, registrationNumber: e.target.value })} />
                    </label>
                    <label className="text-sm font-medium">KRA PIN
                      <input className="input mt-1.5" placeholder="e.g. P051234567X" value={guest.kraPin} onChange={(e) => setGuest({ ...guest, kraPin: e.target.value })} />
                    </label>
                  </>
                ) : (
                  <>
                    <label className="text-sm font-medium">First name *<input className="input mt-1.5" value={guest.firstName} onChange={(e) => setGuest({ ...guest, firstName: e.target.value })} /></label>
                    <label className="text-sm font-medium">Last name<input className="input mt-1.5" value={guest.lastName} onChange={(e) => setGuest({ ...guest, lastName: e.target.value })} /></label>
                    <label className="text-sm font-medium">{phoneRequired ? "Phone *" : "Phone (optional)"}<input className="input mt-1.5" value={guest.phone} onChange={(e) => setGuest({ ...guest, phone: e.target.value })} /></label>
                    <label className="text-sm font-medium">Email<input type="email" className="input mt-1.5" value={guest.email} onChange={(e) => setGuest({ ...guest, email: e.target.value })} /></label>
                    <label className="text-sm font-medium sm:col-span-2">National ID / Passport
                      <input className="input mt-1.5" placeholder="e.g. 30112233" value={guest.idNumber} onChange={(e) => setGuest({ ...guest, idNumber: e.target.value })} />
                    </label>
                  </>
                )}
              </Section>
            )}
          </>
        )}

        {step === 1 && (
          <>
            <Section title="Room">
              <div className="sm:col-span-2">
                <SearchableSelect
                  options={available.map((r) => ({ value: r.id, label: `Room ${r.number}${r.name ? ` — ${r.name}` : ""} · ${r.roomType.name}`, hint: `${r.capacity} guests · ${roomPriceHint(r)}` }))}
                  value={roomId}
                  onChange={pickRoom}
                  placeholder={available.length ? "Select a clean, vacant room" : "No rooms are ready right now"}
                  searchPlaceholder="Search rooms…"
                  emptyText="No ready rooms match."
                  disabled={available.length === 0}
                />
                {rooms.length > available.length && <p className="mt-1.5 text-xs text-muted-foreground">{rooms.length - available.length} room(s) unavailable (occupied, dirty or out of service).</p>}
              </div>
              {room && hasVariants(room) && (
                <label className="text-sm font-medium sm:col-span-2">Rate *
                  <select className="input mt-1.5" value={rateId} onChange={(e) => pickRate(e.target.value)}>
                    <option value="" disabled>Select a rate</option>
                    {room.roomType.rates.map((r) => <option key={r.id} value={r.id}>{r.name} — KSh {Number(r.price).toLocaleString("en-KE")}{r.unit ? ` / ${unitWord(r.unit.name)}` : ""}</option>)}
                  </select>
                </label>
              )}
              {room && !hasVariants(room) && (
                <p className="border bg-muted/40 p-3 text-xs text-muted-foreground sm:col-span-2">Price: <span className="font-semibold text-foreground">{roomPriceHint(room)}</span></p>
              )}
            </Section>
            <Section title="Room terms">
              <div className="sm:col-span-2"><RoomTermsFields value={terms} onChange={setTerms} roomTotal={room ? roomGross : undefined} units={qty || 1} unitWord={unitWord(pricing?.unitName)} /></div>
            </Section>
            <Section title="Stay">
              <label className="text-sm font-medium">{hourly ? "Start" : "Check-in date"}<input type={hourly ? "datetime-local" : "date"} className="input mt-1.5" value={checkIn} onChange={(e) => setCheckIn(e.target.value)} /></label>
              <label className="text-sm font-medium">{hourly ? "End" : "Check-out date"}<input type={hourly ? "datetime-local" : "date"} className="input mt-1.5" min={checkIn} value={checkOut} onChange={(e) => setCheckOut(e.target.value)} /></label>
              <label className="text-sm font-medium">Adults<input type="number" min="1" className="input mt-1.5" value={adults} onChange={(e) => setAdults(e.target.value)} /></label>
              <label className="text-sm font-medium">Children<input type="number" min="0" className="input mt-1.5" value={children} onChange={(e) => setChildren(e.target.value)} /></label>
              {offersKidsBreakfast && (
                <label className="text-sm font-medium sm:col-span-2">Kids having breakfast
                  <input type="number" min="0" max={children} className="input mt-1.5 w-28" value={kidsBreakfast} onChange={(e) => setKidsBreakfast(e.target.value)} />
                  <span className="mt-1 block text-xs font-normal text-muted-foreground">{kidsBreakfastCount > 0 ? `${kidsBreakfastCount} x ${formatKes(kidsBreakfastPrice)} x ${kidsMornings} morning${kidsMornings === 1 ? "" : "s"} = ${formatKes(kidsBreakfastCount * kidsBreakfastPrice * kidsMornings)}, added at check-in (restaurant sales).` : `${formatKes(kidsBreakfastPrice)} per kid per morning. Leave 0 if the kids don't have breakfast.`}</span>
                </label>
              )}
            </Section>
            {room && (
              <div className="flex items-start justify-between gap-3 border border-l-4 border-l-secondary bg-secondary/5 p-3">
                <div>
                  <p className="text-sm font-semibold">Room {room.number} · {room.roomType.name}</p>
                  <p className="mt-0.5 text-xs text-muted-foreground">{needsRate ? "Choose a rate to see the price" : `${qty} ${unitWord(pricing?.unitName)}${qty === 1 ? "" : "s"}${pricing?.rateName ? ` · ${pricing.rateName}` : ""}`} · sleeps {room.capacity}</p>
                </div>
                <p className="text-right text-sm font-bold text-secondary">{formatKes(roomGross - roomOff)}<span className="block text-[11px] font-normal text-muted-foreground">{roomOff > 0 ? `${formatKes(roomGross)} less ${formatKes(roomOff)}` : `${formatKes(pricing?.unitPrice ?? 0)} / ${unitWord(pricing?.unitName)}`}</span></p>
              </div>
            )}
            {new Date(checkOut) <= new Date(checkIn) && <p className="text-xs font-semibold text-destructive">{hourly ? "End must be after start." : "Check-out must be after check-in."}</p>}
            {needsRate && <p className="text-xs font-semibold text-destructive">This room is sold by rate — pick one to continue.</p>}
          </>
        )}

        {step === 2 && (
          <>
            <Section title="Booking details">
              <label className="text-sm font-medium">Source
                <select className="input mt-1.5" value={source} onChange={(e) => setSource(e.target.value as (typeof RESERVATION_SOURCES)[number])}>
                  {RESERVATION_SOURCES.map((s) => <option key={s} value={s}>{titleCase(s)}</option>)}
                </select>
              </label>
              <label className="text-sm font-medium">Booking date<input type="date" className="input mt-1.5" value={bookingDate} onChange={(e) => setBookingDate(e.target.value)} /></label>
              <label className="text-sm font-medium sm:col-span-2">Notes <span className="font-normal text-muted-foreground">(optional)</span>
                <textarea rows={2} className="input mt-1.5" value={notes} onChange={(e) => setNotes(e.target.value)} />
              </label>
            </Section>
            <Section title="Arrival">
              <div className="grid grid-cols-2 border-2 border-foreground/20 text-xs font-bold uppercase tracking-wider sm:col-span-2">
                {([["CHECKED_IN", "Check in now"], ["PENDING", "Reserve for later"]] as const).map(([value, label]) => (
                  <button key={value} type="button" onClick={() => setArrival(value)} className={cn("px-3 py-2.5 transition", arrival === value ? "bg-secondary text-secondary-foreground" : "bg-card hover:bg-muted")}>{label}</button>
                ))}
              </div>
            </Section>
            <Section title="Deposit (optional)">
              <DepositFields value={deposit} onChange={setDeposit} methods={depositMethods} />
              <p className="text-xs text-muted-foreground sm:col-span-2">Leave the amount blank if the guest hasn&apos;t paid anything yet. A deposit can&apos;t be more than the stay is expected to cost.</p>
              {depositIssue && <p className="text-xs font-semibold text-destructive sm:col-span-2">{depositIssue}</p>}
            </Section>
            <div className="divide-y border bg-muted/30 text-sm">
              {([
                ["Guest", guestName],
                ["Room", room ? `Room ${room.number} · ${room.roomType.name}` : "—"],
                ["Stay", hourly ? `${new Date(checkIn).toLocaleString('en-KE')} – ${new Date(checkOut).toLocaleTimeString()} (${qty} ${unitWord(pricing?.unitName)}${qty === 1 ? "" : "s"})` : `${new Date(checkIn).toLocaleDateString('en-KE')} – ${new Date(checkOut).toLocaleDateString('en-KE')} (${qty} ${unitWord(pricing?.unitName)}${qty === 1 ? "" : "s"})`],
                ["Rate", pricing?.rateName ?? "Standard"],
                ["Guests", `${adults} adult${Number(adults) === 1 ? "" : "s"}${Number(children) > 0 ? `, ${children} child${Number(children) === 1 ? "" : "ren"}` : ""}`],
                ["Room sale", terms.roomSaleType === "COMPLIMENTARY" ? "Complimentary" : roomOff > 0 ? `Paid — ${formatKes(roomOff)} discount` : "Paid"],
                ["Room total", room ? formatKes(roomGross - roomOff) : "—"],
                // Kids' breakfast is billed on its own line at check-in, beside the room.
                ...(kidsBreakfastCount > 0 ? [
                  ["Kids breakfast", `${kidsBreakfastCount} x ${formatKes(kidsBreakfastPrice)} x ${kidsMornings} morning${kidsMornings === 1 ? "" : "s"} = ${formatKes(kidsBreakfastCount * kidsBreakfastPrice * kidsMornings)}`],
                  ["Total", formatKes(roomGross - roomOff + kidsBreakfastCount * kidsBreakfastPrice * kidsMornings)],
                ] as const : []),
                ["Deposit", deposit.amount.trim() && Number(deposit.amount) > 0 ? formatKes(Number(deposit.amount)) : "None"],
              ] as const).map(([k, v]) => (
                <div key={k} className="flex justify-between gap-4 px-3 py-2"><span className="text-muted-foreground">{k}</span><span className="text-right font-semibold">{v}</span></div>
              ))}
            </div>
          </>
        )}
      </div>
    </ModalShell>
  );
}

function CancelModal({ reservation, at, onClose, onCancelled }: { reservation: Reservation; at: ApiAt; onClose: () => void; onCancelled: () => void }) {
  const toast = useToast();
  // Starts empty on purpose: a preselected reason got submitted by mistake, so staff must pick one.
  const [reason, setReason] = useState<(typeof CANCELLATION_REASONS)[number] | "">("");
  const [notes, setNotes] = useState("");
  const [saving, setSaving] = useState(false);
  const activeStay = reservation.status === "CHECKED_IN" || reservation.status === "CHECKED_OUT";

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!reason) { toast.error("Select a reason for cancelling."); return; }
    setSaving(true);
    try {
      await at(`/reception/reservations/${reservation.id}/cancel`, { method: "PATCH", body: JSON.stringify({ cancellationReason: reason, cancellationNotes: notes || undefined }) });
      toast.success("Reservation cancelled.");
      onCancelled();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not cancel reservation");
    } finally {
      setSaving(false);
    }
  }

  return (
    <ModalShell
      kicker="Cancel reservation"
      title={`${reservation.customer.firstName} ${reservation.customer.lastName}`}
      subtitle={reservation.reservationNo}
      onClose={onClose}
      footer={
        <>
          <button type="button" onClick={onClose} className="border-2 border-foreground/20 bg-card px-4 py-2 text-xs font-bold uppercase tracking-wider hover:bg-muted">Back</button>
          <button form="cancel-reservation-form" disabled={saving || !reason} title={reason ? undefined : "Select a reason first"} className="inline-flex items-center gap-2 bg-destructive px-4 py-2 text-xs font-bold uppercase tracking-wider text-white transition hover:brightness-110 disabled:opacity-60">
            {saving && <LuLoaderCircle className="animate-spin" />} {activeStay ? "Cancel stay" : "Cancel reservation"}
          </button>
        </>
      }
    >
      <form id="cancel-reservation-form" onSubmit={submit} className="space-y-3 p-5">
        <label className="block text-sm font-medium">
          Reason <span className="text-destructive">*</span>
          <select required className="input mt-1.5" value={reason} onChange={(e) => setReason(e.target.value as (typeof CANCELLATION_REASONS)[number])}>
            <option value="" disabled>Please select reason</option>
            {CANCELLATION_REASONS.map((r) => <option key={r} value={r}>{titleCase(r)}</option>)}
          </select>
        </label>
        <label className="block text-sm font-medium">
          Notes (optional)
          <textarea rows={2} className="input mt-1.5" value={notes} onChange={(e) => setNotes(e.target.value)} />
        </label>
        {activeStay && <p className="border border-destructive/30 bg-destructive/10 p-3 text-xs font-semibold text-destructive">This will cancel the stay, free the room if it is occupied, and void its original payment ledger entries.</p>}
      </form>
    </ModalShell>
  );
}

/** Adults and children on a stay. Changing them re-prices a per-person room and
 * brings its folio and invoice along. */
function HeadcountEditor({ reservation, at, onChanged }: { reservation: Reservation; at: ApiAt; onChanged: () => void }) {
  const toast = useToast();
  const [adults, setAdults] = useState(String(reservation.adults));
  const [children, setChildren] = useState(String(reservation.children));
  const [saving, setSaving] = useState(false);
  const changed = Number(adults) !== reservation.adults || Number(children) !== reservation.children;
  async function save() {
    setSaving(true);
    try {
      await at(`/reception/reservations/${reservation.id}/guests-count`, { method: "PATCH", body: JSON.stringify({ adults: Number(adults), children: Number(children) }) });
      toast.success("Guests updated. The room charge and invoice have been updated to match.");
      onChanged();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not update the guests");
    } finally {
      setSaving(false);
    }
  }
  return (
    <div className="flex flex-wrap items-end gap-2 rounded-sm border p-3">
      <label className="text-xs font-medium">Adults<input type="number" min="1" className="input mt-1 w-24" value={adults} onChange={(e) => setAdults(e.target.value)} /></label>
      <label className="text-xs font-medium">Children<input type="number" min="0" className="input mt-1 w-24" value={children} onChange={(e) => setChildren(e.target.value)} /></label>
      <button type="button" disabled={!changed || saving || Number(adults) < 1} onClick={() => void save()} className="rounded-sm bg-secondary px-3 py-2 text-xs font-semibold text-secondary-foreground disabled:opacity-60">Save guests</button>
    </div>
  );
}

function StayModal({ reservation, rooms, at, onClose, onChanged, onCheckedOut }: { reservation: Reservation; rooms: Room[]; at: ApiAt; onClose: () => void; onChanged: () => void; onCheckedOut: () => void }) {
  const toast = useToast();
  const [services, setServices] = useState<Service[]>([]);
  const [paymentMethods, setPaymentMethods] = useState<PaymentMethod[]>([]);
  const [tab, setTab] = useState<"folio" | "room" | "extend" | "guests" | "checkout" | "activity">("folio");
  const [extendDate, setExtendDate] = useState(reservation.checkOut.slice(0, 10));
  const signedInUser = useAppSelector((s) => s.auth.user);
  // Moving check-out earlier takes nights off the folio: admins and supervisors only.
  const canMoveBack = signedInUser?.role?.name === "Super Admin" || Boolean(signedInUser?.isSupervisor);
  const movingBack = extendDate < reservation.checkOut.slice(0, 10);
  const [serviceId, setServiceId] = useState("");
  const [serviceQty, setServiceQty] = useState("1");
  const [adHocLabel, setAdHocLabel] = useState("");
  const [adHocAmount, setAdHocAmount] = useState("");
  const [breakfastAdults, setBreakfastAdults] = useState("0");
  const [breakfastKids, setBreakfastKids] = useState(String(reservation.children || 1));
  const [breakfastMornings, setBreakfastMornings] = useState("1");
  // Usually the next morning (local date, so a late-night entry still means tomorrow).
  const [breakfastFirstMorning, setBreakfastFirstMorning] = useState(() => {
    const d = new Date();
    d.setDate(d.getDate() + 1);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  });
  const [breakfastPrices, setBreakfastPrices] = useState<{ adult: number; child: number } | null>(null);
  const [guestName, setGuestName] = useState("");
  const [guestIdNumber, setGuestIdNumber] = useState("");
  const [guestCharge, setGuestCharge] = useState("");
  const [moveRoomId, setMoveRoomId] = useState("");
  const [moveRateId, setMoveRateId] = useState("");
  const [moveDate, setMoveDate] = useState(() => {
    const d = new Date(reservation.checkIn);
    d.setDate(d.getDate() + 1);
    return d.toISOString().slice(0, 10);
  });
  const [replacementRoomId, setReplacementRoomId] = useState("");
  const [roomRateId, setRoomRateId] = useState(reservation.rateId ?? "");
  const [payMethodId, setPayMethodId] = useState("");
  const [payAmount, setPayAmount] = useState("");
  const [payReference, setPayReference] = useState("");
  // What "Record deposit" pays for: "" (the whole folio), ROOM_POT, or a charged bill's line id.
  const [payFor, setPayFor] = useState("");
  const [creditReason, setCreditReason] = useState("");
  const [creditExpectedAt, setCreditExpectedAt] = useState("");
  const [termsOpen, setTermsOpen] = useState(false);
  const [terms, setTerms] = useState<RoomTerms>(termsFromReservation(reservation));
  const [busy, setBusy] = useState(false);
  const [confirmCheckout, setConfirmCheckout] = useState(false);
  const [bizTax, setBizTax] = useState<BizTax | null>(null);
  const [docProfile, setDocProfile] = useState<DocProfile>(null);
  const [linkedInvoices, setLinkedInvoices] = useState<LinkedCommercialDocument[]>([]);
  const [invoicePreview, setInvoicePreview] = useState<LinkedCommercialDocument | null>(null);
  const [receiptOrderId, setReceiptOrderId] = useState<string | null>(null);

  const loadLinkedInvoices = useCallback(async () => {
    if (!reservation.folio) { setLinkedInvoices([]); return; }
    try {
      const result = await api<{ documents: LinkedCommercialDocument[] }>(`/commercial-documents/source-links?source=HOTEL_STAY&sourceRefId=${reservation.folio.id}`);
      setLinkedInvoices(result.documents);
    } catch {
      setLinkedInvoices([]);
    }
  }, [reservation.folio]);

  useEffect(() => {
    api<{ profile: (BizTax & NonNullable<DocProfile> & { breakfastAdultPrice?: string | number | null; breakfastChildPrice?: string | number | null }) | null }>("/business-profile").then((r) => {
      setBizTax(r.profile); setDocProfile(r.profile);
      setBreakfastPrices({ adult: Number(r.profile?.breakfastAdultPrice ?? 0), child: Number(r.profile?.breakfastChildPrice ?? 0) });
    }).catch(() => {});
    api<{ services: Service[] }>("/services").then((r) => setServices(r.services)).catch(() => {});
    api<{ methods: (PaymentMethod & { code: string })[] }>("/payment-methods?activeOnly=true").then((r) => {
      // Room Charge only makes sense as a way to bill a POS order to this
      // folio — offering it here, to settle the folio itself, is circular.
      const methods = r.methods.filter((m) => m.code !== "ROOM_CHARGE");
      setPaymentMethods(methods);
    }).catch(() => {});
  }, []);

  useEffect(() => {
    void loadLinkedInvoices();
  }, [loadLinkedInvoices]);

  const selectedPayMethod = paymentMethods.find((m) => m.id === payMethodId);
  const vacantRooms = rooms.filter((r) => r.id !== reservation.room.id && r.status === "VACANT" && r.cleanliness === "CLEAN");
  const moveRoom = rooms.find((r) => r.id === moveRoomId);
  // A same-type room on the same rate keeps the price the stay was booked at, as the server does.
  const bookedPrice = (r: Room | undefined, rate: string) => (r && r.roomType.id === reservation.room.roomType.id && (rate || null) === (reservation.rateId ?? null) && reservation.agreedPrice != null ? Number(reservation.agreedPrice) : null);
  const movePricing = moveRoom ? roomPricing(moveRoom, moveRateId, moveDate, reservation.checkOut.slice(0, 10), reservation.adults + reservation.children, bookedPrice(moveRoom, moveRateId)) : null;
  const moveNeedsRate = Boolean(moveRoom) && hasVariants(moveRoom!) && !moveRateId;
  const canReplaceRoomCharge = (reservation.folio?.payments.length ?? 0) === 0;
  const localDateKey = (value: string | Date) => {
    const date = typeof value === "string" ? new Date(value) : value;
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
  };
  const todayKey = localDateKey(new Date());
  const checkInKey = localDateKey(reservation.checkIn);
  const canCorrectCheckInRoom = canReplaceRoomCharge && todayKey === checkInKey;
  const replacementRoom = rooms.find((r) => r.id === replacementRoomId) ?? reservation.room;
  const roomChargePricing = roomPricing(replacementRoom, roomRateId, reservation.checkIn, reservation.checkOut, reservation.adults + reservation.children, bookedPrice(replacementRoom, roomRateId));
  const roomChargeNeedsRate = hasVariants(replacementRoom) && !roomRateId;
  const upgradeMin = new Date(new Date(reservation.checkIn).getTime() + 86_400_000).toISOString().slice(0, 10);
  const upgradeMax = new Date(new Date(reservation.checkOut).getTime() - 86_400_000).toISOString().slice(0, 10);
  const canUpgradeLater = upgradeMin <= upgradeMax;

  const totals = folioTotals(reservation.folio, bizTax);
  // Which charges the payments cover: each charged bill on its own, the room & stay charges together.
  const { pots, potOfLine } = useMemo(() => {
    const folio = reservation.folio;
    if (!folio) return { pots: [], potOfLine: new Map() };
    return folioPots(folio.lineItems, folio.payments, (line) => (Number(line.amount) < 0 ? -1 : 1) * folioTotals({ ...folio, lineItems: [{ ...line, amount: Math.abs(Number(line.amount)) }], payments: [] }, bizTax).charges);
  }, [reservation.folio, bizTax]);
  const owingPots = pots.filter((pot) => pot.owing > 0.01);
  const payForPot = pots.find((pot) => pot.key === payFor);
  const enteredPay = Number(payAmount) || 0;
  // Whatever the guest isn't paying now is left owing — completed on credit.
  const onCredit = Math.round((totals.balance - enteredPay) * 100) / 100;

  async function saveTerms() {
    if (termsInvalid(terms)) { toast.error(termsInvalid(terms)!); return; }
    setBusy(true);
    try {
      await at(`/reception/reservations/${reservation.id}/room-terms`, { method: "PATCH", body: JSON.stringify(termsPayload(terms)) });
      toast.success("Room terms updated.");
      setTermsOpen(false);
      onChanged();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not update room terms");
    } finally {
      setBusy(false);
    }
  }

  async function extend(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      await at(`/reception/reservations/${reservation.id}/extend`, { method: "PATCH", body: JSON.stringify({ checkOut: extendDate }) });
      toast.success(movingBack ? "Check-out date moved back." : "Stay extended.");
      onChanged();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not extend stay");
    } finally {
      setBusy(false);
    }
  }

  async function replaceRoomCharge(e: FormEvent) {
    e.preventDefault();
    if (roomChargeNeedsRate) { toast.error("Choose a room rate"); return; }
    setBusy(true);
    try {
      await at(`/reception/reservations/${reservation.id}/room-charge`, { method: "PATCH", body: JSON.stringify({ roomId: replacementRoom.id, rateId: roomRateId || undefined }) });
      toast.success(replacementRoom.id === reservation.room.id ? "Room charge updated." : "Check-in room corrected.");
      setReplacementRoomId("");
      onChanged();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not update room charge");
    } finally {
      setBusy(false);
    }
  }

  async function changeRoom(e: FormEvent) {
    e.preventDefault();
    if (!moveRoomId) return;
    if (moveNeedsRate) { toast.error("Choose the new room rate"); return; }
    setBusy(true);
    try {
      await at(`/reception/reservations/${reservation.id}/change-room`, { method: "PATCH", body: JSON.stringify({ roomId: moveRoomId, effectiveAt: toApiDate(moveDate), rateId: moveRateId || undefined }) });
      toast.success("Room changed and folio charges split.");
      setMoveRoomId(""); setMoveRateId("");
      onChanged();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not change room");
    } finally {
      setBusy(false);
    }
  }

  async function addServiceCharge(e: FormEvent) {
    e.preventDefault();
    if (!serviceId) return;
    setBusy(true);
    try {
      await at(`/reception/reservations/${reservation.id}/folio/charges`, { method: "POST", body: JSON.stringify({ source: "SERVICE", sourceRefId: serviceId, quantity: Number(serviceQty) || 1 }) });
      toast.success("Service added to folio.");
      setServiceId(""); setServiceQty("1");
      onChanged();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not add service");
    } finally {
      setBusy(false);
    }
  }

  async function addAdHocCharge(e: FormEvent) {
    e.preventDefault();
    if (!adHocLabel.trim() || !adHocAmount) return;
    setBusy(true);
    try {
      await at(`/reception/reservations/${reservation.id}/folio/charges`, { method: "POST", body: JSON.stringify({ source: "AD_HOC", label: adHocLabel, amount: Number(adHocAmount) }) });
      toast.success("Charge added to folio.");
      setAdHocLabel(""); setAdHocAmount("");
      onChanged();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not add charge");
    } finally {
      setBusy(false);
    }
  }

  async function addBreakfast(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      await at(`/reception/reservations/${reservation.id}/folio/breakfast`, { method: "POST", body: JSON.stringify({ adults: Number(breakfastAdults) || 0, children: Number(breakfastKids) || 0, mornings: Number(breakfastMornings) || 1, firstMorning: breakfastFirstMorning || undefined }) });
      toast.success("Breakfast added to folio.");
      onChanged();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not add breakfast");
    } finally {
      setBusy(false);
    }
  }

  async function removeCharge(lineItemId: string) {
    try {
      await at(`/reception/reservations/${reservation.id}/folio/charges/${lineItemId}`, { method: "DELETE" });
      toast.success("Charge removed.");
      onChanged();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not remove charge");
    }
  }

  async function generateInvoice() {
    if (!reservation.folio) return;
    setBusy(true);
    try {
      const result = await api<{ document: { documentNo: string } }>("/commercial-documents/from-folio", {
        method: "POST",
        body: JSON.stringify({ reservationId: reservation.id }),
      });
      toast.success(`${result.document.documentNo} created.`);
      await loadLinkedInvoices();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not create invoice");
    } finally {
      setBusy(false);
    }
  }

  async function addGuest(e: FormEvent) {
    e.preventDefault();
    if (!guestName.trim()) return;
    setBusy(true);
    try {
      await at(`/reception/reservations/${reservation.id}/guests`, { method: "POST", body: JSON.stringify({ name: guestName, idNumber: guestIdNumber || undefined, extraChargeAmount: guestCharge ? Number(guestCharge) : undefined }) });
      toast.success("Guest added.");
      setGuestName(""); setGuestIdNumber(""); setGuestCharge("");
      onChanged();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not add guest");
    } finally {
      setBusy(false);
    }
  }

  async function removeGuest(guestId: string) {
    try {
      await at(`/reception/reservations/${reservation.id}/guests/${guestId}`, { method: "DELETE" });
      onChanged();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not remove guest");
    }
  }

  async function addDeposit() {
    if (!payAmount || !payMethodId) return;
    if (selectedPayMethod?.requiresReference && !payReference.trim()) { toast.error(`${selectedPayMethod.name} requires a reference number`); return; }
    setBusy(true);
    try {
      await at(`/reception/reservations/${reservation.id}/folio/deposits`, { method: "POST", body: JSON.stringify({ paymentMethodId: payMethodId, amount: Number(payAmount), reference: payReference || undefined, appliesTo: payFor || undefined }) });
      toast.success(payForPot ? `Payment recorded for ${payForPot.label}.` : "Deposit recorded.");
      setPayMethodId(""); setPayAmount(""); setPayReference(""); setPayFor("");
      onChanged();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not record deposit");
    } finally {
      setBusy(false);
    }
  }

  async function completeCheckout() {
    setConfirmCheckout(false);
    const amount = Number(payAmount) || 0;
    if (amount > 0 && !payMethodId) { toast.error("Choose a payment method"); return; }
    if (amount > totals.balance + 0.01) { toast.error(`Amount exceeds the balance due of ${formatKes(totals.balance)}`); return; }
    if (amount > 0 && selectedPayMethod?.requiresReference && !payReference.trim()) { toast.error(`${selectedPayMethod.name} requires a reference number`); return; }
    if (onCredit > 0.01 && (creditReason.trim().length < 3 || !creditExpectedAt)) { toast.error("Give a reason for the credit and an expected payment date"); return; }
    setBusy(true);
    try {
      await at(`/reception/reservations/${reservation.id}/checkout`, { method: "PATCH", body: JSON.stringify({ paymentMethodId: amount > 0 ? payMethodId : undefined, amount, reference: payReference || undefined, ...(onCredit > 0.01 ? { creditReason: creditReason.trim(), creditExpectedAt } : {}) }) });
      toast.success(onCredit > 0.01 ? `Room ${reservation.room.number}: checked out on credit (${formatKes(onCredit)} owing).` : `Room ${reservation.room.number}: checked out and sent to Housekeeping.`);
      setPayMethodId(""); setPayAmount(""); setPayReference("");
      onCheckedOut();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not check out");
    } finally {
      setBusy(false);
    }
  }

  return (
    <ModalShell
      wide
      kicker={reservation.folio?.folioNo ?? "Stay"}
      title={`${reservation.customer.firstName} ${reservation.customer.lastName}`}
      subtitle={`Room ${reservation.room.number} · ${reservation.room.roomType.name} · ${reservation.reservationNo}`}
      onClose={onClose}
    >
        <div className="flex border-b bg-muted/40">
          {([["folio", "Folio"], ["room", "Room"], ["extend", "Extend"], ["guests", "Guests"], ["checkout", "Checkout"], ["activity", "Activity"]] as const).map(([value, label]) => (
            <button key={value} onClick={() => setTab(value)} className={cn("flex-1 border-b-4 px-3 py-2.5 text-xs font-bold uppercase tracking-wider transition", tab === value ? "border-secondary bg-card text-foreground" : "border-transparent text-muted-foreground hover:bg-muted hover:text-foreground")}>
              {label}
            </button>
          ))}
        </div>

        <div className="p-5">
          {tab === "folio" && (
            <div className="space-y-5">
              <div className="overflow-hidden rounded-sm border">
                <table className="w-full text-left text-sm">
                  <thead className="bg-primary text-xs uppercase tracking-wider text-primary-foreground">
                    <tr><th className="px-3 py-2">Charge</th><th className="px-3 py-2">Qty</th><th className="px-3 py-2 text-right">Amount</th><th /></tr>
                  </thead>
                  <tbody>
                    {(reservation.folio?.lineItems ?? []).map((item) => (
                      <tr key={item.id} className="border-t">
                        <td className="px-3 py-2">{item.label}</td>
                        <td className="px-3 py-2">{item.quantity}</td>
                        <td className="px-3 py-2 text-right">{formatKes(Number(item.amount) * item.quantity)}</td>
                        <td className="px-2 py-2 text-right">
                          <div className="flex items-center justify-end gap-1">
                            {(() => {
                              const pot = potOfLine.get(item.id);
                              if (!pot || pot.total <= 0.01) return null;
                              if (pot.owing <= 0.01) return <span title={pot.key === ROOM_POT ? "Room & stay charges paid" : "This bill is paid"} className="inline-flex items-center gap-1 text-xs font-semibold text-success"><LuCircleCheck className="size-4" /> Paid</span>;
                              if (pot.key !== ROOM_POT && pot.paid > 0.01) return <span className="text-xs font-semibold text-warning">{formatKes(pot.paid)} paid</span>;
                              return null;
                            })()}
                            {item.source === "POS_ORDER" && item.sourceRefId && (
                              <button type="button" onClick={() => setReceiptOrderId(item.sourceRefId ?? null)} title="View / print receipt" className="rounded-sm p-1.5 text-muted-foreground transition hover:bg-muted hover:text-foreground">
                                <LuPrinter className="size-4" />
                              </button>
                            )}
                            {item.source !== "ROOM" && item.source !== "DISCOUNT" && !isRateBreakfast(item) && <button onClick={() => void removeCharge(item.id)} className="text-xs text-destructive hover:underline">Remove</button>}
                          </div>
                        </td>
                      </tr>
                    ))}
                    {(reservation.folio?.lineItems.length ?? 0) === 0 && <tr><td colSpan={4} className="px-3 py-6 text-center text-xs text-muted-foreground">No charges yet.</td></tr>}
                  </tbody>
                </table>
              </div>
              <div className="rounded-sm bg-muted/40 p-3 text-sm">
                <div className="flex justify-between"><span>Charges</span><span>{formatKes(totals.charges)}</span></div>
                <div className="flex justify-between text-success"><span>Paid</span><span>-{formatKes(totals.paid)}</span></div>
                <div className="mt-1 flex justify-between border-t pt-1 font-bold"><span>Balance</span><span>{formatKes(totals.balance)}</span></div>
                {totals.tax && totals.tax.taxAmount > 0.005 && (
                  <p className="mt-1 text-xs text-muted-foreground">Includes {formatKes(totals.tax.taxAmount)} tax</p>
                )}
                {totals.balance > 0.01 && !linkedInvoices.some((doc) => doc.status !== "CANCELLED" && doc.status !== "VOID") && (
                  <button type="button" onClick={() => void generateInvoice()} disabled={busy} className="mt-3 inline-flex items-center gap-2 rounded-sm border bg-card px-3 py-2 text-xs font-semibold hover:bg-muted disabled:opacity-60">
                    {busy ? <LuLoaderCircle className="animate-spin" /> : <LuFileText />} Generate invoice
                  </button>
                )}
              </div>

              {linkedInvoices.length > 0 && (
                <div className="rounded-sm border p-3">
                  <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Invoices from this folio</p>
                  <div className="space-y-2">
                    {linkedInvoices.map((doc) => (
                      <div key={doc.id} className="flex flex-col gap-2 rounded-sm bg-muted/40 p-3 text-sm sm:flex-row sm:items-center">
                        <div className="min-w-0 flex-1">
                          <p className="font-semibold">{doc.documentNo} <span className="text-xs font-normal text-muted-foreground">· {doc.status.replaceAll("_", " ")}</span></p>
                          <p className="text-xs text-muted-foreground">Total {formatKes(Number(doc.total))} · Balance {formatKes(Number(doc.balance))}</p>
                        </div>
                        <button type="button" onClick={() => setInvoicePreview(doc)} className="inline-flex items-center justify-center gap-2 rounded-sm border bg-card px-3 py-2 text-xs font-semibold hover:bg-muted">
                          <LuFileText /> View
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <div className="rounded-sm border p-3">
                <div className="flex items-center justify-between gap-3">
                  <p className="text-sm"><span className="font-semibold">Room sale:</span> {reservation.roomSaleType === "COMPLIMENTARY" ? "Complimentary" : reservation.discountType && Number(reservation.discountValue) > 0 ? `Paid — ${reservation.discountType === "PERCENT" ? `${Number(reservation.discountValue)}%` : `${formatKes(Number(reservation.discountValue))}${reservation.discountBasis === "PER_UNIT" ? " per unit" : ""}`} discount` : "Paid"}</p>
                  <button type="button" onClick={() => { setTerms(termsFromReservation(reservation)); setTermsOpen((v) => !v); }} className="text-xs font-semibold text-secondary hover:underline">{termsOpen ? "Close" : "Change room terms"}</button>
                </div>
                {termsOpen && (
                  <div className="mt-3 space-y-3">
                    <RoomTermsFields value={terms} onChange={setTerms} roomTotal={totals.charges > 0 ? reservation.folio?.lineItems.filter((l) => l.source === "ROOM" || isRateBreakfast(l)).reduce((sum, l) => sum + Number(l.amount) * l.quantity, 0) : undefined} units={reservation.folio?.lineItems.filter((l) => l.source === "ROOM").reduce((sum, l) => sum + Number(l.quantity), 0) || 1} unitWord="night" />
                    <button type="button" disabled={busy} onClick={() => void saveTerms()} className="inline-flex items-center gap-2 rounded-sm bg-primary px-4 py-2 text-xs font-semibold text-primary-foreground disabled:opacity-60">{busy && <LuLoaderCircle className="animate-spin" />} Save room terms</button>
                  </div>
                )}
              </div>

              <FieldGroup title="Add addon service">
                <form onSubmit={addServiceCharge} className="flex gap-2 sm:col-span-2">
                  <select className="input flex-1" value={serviceId} onChange={(e) => setServiceId(e.target.value)}>
                    <option value="">Select a service</option>
                    {services.map((s) => <option key={s.id} value={s.id}>{s.name} — {formatKes(Number(s.price))}/{s.unit.name}</option>)}
                  </select>
                  <input type="number" min="1" className="input w-20" value={serviceQty} onChange={(e) => setServiceQty(e.target.value)} />
                  <button disabled={busy || !serviceId} className="rounded-sm bg-secondary px-3 text-xs font-semibold text-secondary-foreground disabled:opacity-60">Add</button>
                </form>
              </FieldGroup>
              {reservation.status === "CHECKED_IN" && (() => {
                const adults = Number(breakfastAdults) || 0;
                const kids = Number(breakfastKids) || 0;
                const mornings = Number(breakfastMornings) || 1;
                const priced = breakfastPrices && (adults === 0 || breakfastPrices.adult > 0) && (kids === 0 || breakfastPrices.child > 0);
                const total = breakfastPrices ? (adults * breakfastPrices.adult + kids * breakfastPrices.child) * mornings : 0;
                return (
                  <FieldGroup title="Add breakfast">
                    <form onSubmit={addBreakfast} className="flex flex-wrap items-end gap-2 sm:col-span-2">
                      <label className="text-xs font-medium">Kids<input type="number" min="0" className="input mt-1 w-20" value={breakfastKids} onChange={(e) => setBreakfastKids(e.target.value)} /></label>
                      <label className="text-xs font-medium">Adults<input type="number" min="0" className="input mt-1 w-20" value={breakfastAdults} onChange={(e) => setBreakfastAdults(e.target.value)} /></label>
                      <label className="text-xs font-medium">Mornings<input type="number" min="1" className="input mt-1 w-20" value={breakfastMornings} onChange={(e) => setBreakfastMornings(e.target.value)} /></label>
                      <label className="text-xs font-medium">First morning<input type="date" className="input mt-1 w-36" value={breakfastFirstMorning} onChange={(e) => setBreakfastFirstMorning(e.target.value)} /></label>
                      <button disabled={busy || adults + kids < 1 || !priced} className="rounded-sm bg-secondary px-3 py-2 text-xs font-semibold text-secondary-foreground disabled:opacity-60">Add{total > 0 ? ` ${formatKes(total)}` : ""}</button>
                      <p className="w-full text-xs text-muted-foreground">
                        {breakfastPrices && (breakfastPrices.adult > 0 || breakfastPrices.child > 0)
                          ? `Kids ${formatKes(breakfastPrices.child)}, adults ${formatKes(breakfastPrices.adult)} per morning. Counted as restaurant sales.`
                          : "Set the breakfast prices in Room Management > Breakfast first."}
                      </p>
                    </form>
                  </FieldGroup>
                );
              })()}
              <FieldGroup title="Add one-time charge">
                <form onSubmit={addAdHocCharge} className="flex gap-2 sm:col-span-2">
                  <input placeholder="Description" className="input flex-1" value={adHocLabel} onChange={(e) => setAdHocLabel(e.target.value)} />
                  <input type="number" min="0" placeholder="Amount" className="input w-28" value={adHocAmount} onChange={(e) => setAdHocAmount(e.target.value)} />
                  <button disabled={busy || !adHocLabel.trim() || !adHocAmount} className="rounded-sm bg-secondary px-3 text-xs font-semibold text-secondary-foreground disabled:opacity-60">Add</button>
                </form>
              </FieldGroup>
            </div>
          )}

          {tab === "room" && (
            <div className="space-y-5">
              <div className="rounded-sm border p-3">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <p className="text-sm font-semibold">Correct check-in room</p>
                    <p className="text-xs text-muted-foreground">Use only when the guest rejects the first room before any payment.</p>
                  </div>
                  <Pill tone={canCorrectCheckInRoom ? "success" : "muted"}>{canCorrectCheckInRoom ? "Check-in day" : canReplaceRoomCharge ? "Past check-in day" : "Payment recorded"}</Pill>
                </div>
                <form onSubmit={replaceRoomCharge} className="mt-3 grid gap-3 sm:grid-cols-2">
                  <div className="sm:col-span-2">
                    <SearchableSelect
                      options={vacantRooms.map((r) => ({ value: r.id, label: `Room ${r.number}${r.name ? ` — ${r.name}` : ""} · ${r.roomType.name}`, hint: `${r.capacity} guests · ${roomPriceHint(r)}` }))}
                      value={replacementRoomId}
                      onChange={(value) => { setReplacementRoomId(value); setRoomRateId(""); }}
                      placeholder={`Keep room ${reservation.room.number}, or pick the correct room`}
                      searchPlaceholder="Search rooms..."
                      emptyText="No ready rooms match."
                      disabled={!canCorrectCheckInRoom || vacantRooms.length === 0}
                    />
                  </div>
                  {hasVariants(replacementRoom) ? (
                    <label className="text-sm font-medium sm:col-span-2">Replacement room rate
                      <select className="input mt-1.5" value={roomRateId} onChange={(e) => setRoomRateId(e.target.value)} disabled={!canCorrectCheckInRoom}>
                        <option value="">Select a rate</option>
                        {replacementRoom.roomType.rates.map((r) => <option key={r.id} value={r.id}>{r.name} — {formatKes(Number(r.price))}{r.unit ? ` / ${unitWord(r.unit.name)}` : ""}</option>)}
                      </select>
                    </label>
                  ) : (
                    <p className="border bg-muted/40 p-3 text-xs text-muted-foreground sm:col-span-2">Price: <span className="font-semibold text-foreground">{roomPriceHint(replacementRoom)}</span></p>
                  )}
                  {roomChargePricing && <p className="border border-l-4 border-l-primary bg-primary/5 p-3 text-sm font-semibold sm:col-span-2">New charge: {formatKes(roomChargePricing.total)} <span className="block text-xs font-normal text-muted-foreground">{roomChargePricing.quantity} {unitWord(roomChargePricing.unitName)}{roomChargePricing.quantity === 1 ? "" : "s"}{roomChargePricing.rateName ? ` · ${roomChargePricing.rateName}` : ""}</span></p>}
                  <div className="flex items-end sm:col-span-2">
                    <button disabled={busy || !canCorrectCheckInRoom || roomChargeNeedsRate} className="inline-flex w-full items-center justify-center gap-2 rounded-sm bg-primary px-4 py-2.5 text-sm font-semibold text-primary-foreground disabled:opacity-60">
                      {busy && <LuLoaderCircle className="animate-spin" />} Correct room and charge
                    </button>
                  </div>
                  {!canCorrectCheckInRoom && <p className="text-xs font-semibold text-warning sm:col-span-2">{canReplaceRoomCharge ? "Same-day room correction is only available on the check-in date." : "Room correction is locked after any payment. Use later room upgrade/change for the remaining stay instead."}</p>}
                </form>
              </div>

              <div className="rounded-sm border p-3">
                <div className="mb-3">
                  <p className="text-sm font-semibold">Upgrade/change room later</p>
                  <p className="text-xs text-muted-foreground">The old room keeps its charge up to the move date. The new room charges from the move date to check-out.</p>
                </div>
                <form onSubmit={changeRoom} className="grid gap-3 sm:grid-cols-2">
                  <label className="text-sm font-medium">Move date
                    <input type="date" className="input mt-1.5" min={upgradeMin} max={upgradeMax} value={moveDate} onChange={(e) => setMoveDate(e.target.value)} disabled={!canUpgradeLater} />
                  </label>
                  <div className="sm:col-span-2">
                    <SearchableSelect
                      options={vacantRooms.map((r) => ({ value: r.id, label: `Room ${r.number}${r.name ? ` — ${r.name}` : ""} · ${r.roomType.name}`, hint: `${r.capacity} guests · ${roomPriceHint(r)}` }))}
                      value={moveRoomId}
                      onChange={(value) => { setMoveRoomId(value); setMoveRateId(""); }}
                      placeholder={vacantRooms.length ? "Select the new clean, vacant room" : "No clean vacant rooms right now"}
                      searchPlaceholder="Search rooms..."
                      emptyText="No ready rooms match."
                      disabled={!canUpgradeLater || vacantRooms.length === 0}
                    />
                  </div>
                  {moveRoom && hasVariants(moveRoom) && (
                    <label className="text-sm font-medium sm:col-span-2">New room rate
                      <select className="input mt-1.5" value={moveRateId} onChange={(e) => setMoveRateId(e.target.value)}>
                        <option value="">Select a rate</option>
                        {moveRoom.roomType.rates.map((r) => <option key={r.id} value={r.id}>{r.name} — {formatKes(Number(r.price))}{r.unit ? ` / ${unitWord(r.unit.name)}` : ""}</option>)}
                      </select>
                    </label>
                  )}
                  {moveRoom && (
                    <div className="flex items-start justify-between gap-3 border border-l-4 border-l-secondary bg-secondary/5 p-3 sm:col-span-2">
                      <div>
                        <p className="text-sm font-semibold">Move to room {moveRoom.number}</p>
                        <p className="text-xs text-muted-foreground">{moveNeedsRate ? "Choose a rate to preview the remaining charge" : `${movePricing?.quantity ?? 0} ${unitWord(movePricing?.unitName)}${movePricing?.quantity === 1 ? "" : "s"}${movePricing?.rateName ? ` · ${movePricing.rateName}` : ""}`}</p>
                      </div>
                      <p className="text-right text-sm font-bold text-secondary">{movePricing ? formatKes(movePricing.total) : "—"}</p>
                    </div>
                  )}
                  {!canUpgradeLater && <p className="text-xs font-semibold text-warning sm:col-span-2">There is no later stay date before check-out. Use same-day room correction if no payment has been recorded.</p>}
                  <button disabled={busy || !canUpgradeLater || !moveRoomId || moveNeedsRate} className="inline-flex items-center justify-center gap-2 rounded-sm bg-secondary px-4 py-2.5 text-sm font-semibold text-secondary-foreground disabled:opacity-60 sm:col-span-2">
                    {busy ? <LuLoaderCircle className="animate-spin" /> : <LuMoveRight />} Change room
                  </button>
                </form>
              </div>
            </div>
          )}

          {tab === "extend" && (
            <form onSubmit={extend} className="space-y-3">
              <label className="block text-sm font-medium">
                New check-out date
                <input type="date" required min={reservation.checkIn.slice(0, 10)} className="input mt-1.5" value={extendDate} onChange={(e) => setExtendDate(e.target.value)} />
              </label>
              <p className="text-xs text-muted-foreground">Current check-out: {new Date(reservation.checkOut).toLocaleDateString('en-KE')}. A later date extends the stay. An earlier date takes the nights after it off the room charges and recalculates the room discount{canMoveBack ? '' : ' (admins and supervisors only)'}. Refund anything already paid for those nights first.</p>
              <button disabled={busy || (movingBack && !canMoveBack) || extendDate === reservation.checkOut.slice(0, 10)} className="inline-flex items-center gap-2 rounded-sm bg-primary px-4 py-2.5 text-sm font-semibold text-primary-foreground disabled:opacity-60">
                {busy && <LuLoaderCircle className="animate-spin" />} {movingBack ? 'Move check-out back' : 'Extend stay'}
              </button>
            </form>
          )}

          {tab === "guests" && (
            <div className="space-y-4">
              <HeadcountEditor reservation={reservation} at={at} onChanged={onChanged} />
              <form onSubmit={addGuest} className="flex gap-2">
                <input placeholder="Guest name" className="input flex-1" value={guestName} onChange={(e) => setGuestName(e.target.value)} />
                <input placeholder="ID/Passport (optional)" className="input flex-1" value={guestIdNumber} onChange={(e) => setGuestIdNumber(e.target.value)} />
                <input type="number" min="0" step="0.01" placeholder="Charge (optional)" className="input w-36" value={guestCharge} onChange={(e) => setGuestCharge(e.target.value)} />
                <button disabled={busy || !guestName.trim()} className="rounded-sm bg-secondary px-3 text-xs font-semibold text-secondary-foreground disabled:opacity-60">Add</button>
              </form>
              <div className="space-y-2">
                {reservation.additionalGuests.map((g) => (
                  <div key={g.id} className="flex items-center justify-between rounded-sm border p-3 text-sm">
                    <div>
                      <p className="font-medium">{g.name}{g.idNumber ? ` · ${g.idNumber}` : ""}</p>
                      <p className="text-xs text-muted-foreground">Added {new Date(g.addedAt).toLocaleString('en-KE')}</p>
                    </div>
                    <button onClick={() => void removeGuest(g.id)} className="text-xs text-destructive hover:underline">Remove</button>
                  </div>
                ))}
                {reservation.additionalGuests.length === 0 && <p className="text-center text-sm text-muted-foreground">No additional guests recorded.</p>}
              </div>
            </div>
          )}

          {tab === "checkout" && (
            <div className="space-y-4">
              <div className="rounded-sm bg-muted/40 p-3 text-sm">
                <div className="flex justify-between"><span>Total charges</span><span>{formatKes(totals.charges)}</span></div>
                <div className="flex justify-between text-success"><span>Paid so far</span><span>-{formatKes(totals.paid)}</span></div>
                <div className="mt-1 flex justify-between border-t pt-1 font-bold"><span>Balance due</span><span>{formatKes(totals.balance)}</span></div>
                {totals.tax && totals.tax.taxAmount > 0.005 && (
                  <p className="mt-1 text-xs text-muted-foreground">Includes {formatKes(totals.tax.taxAmount)} tax</p>
                )}
              </div>
              {owingPots.length > 1 && (
                <label className="block text-xs font-semibold text-muted-foreground">
                  Pays for (Record deposit)
                  <select className="input mt-1" value={payFor} onChange={(e) => { const key = e.target.value; setPayFor(key); const pot = pots.find((x) => x.key === key); setPayAmount(pot ? String(pot.owing) : ""); }}>
                    <option value="">The whole folio (oldest charges first)</option>
                    {owingPots.map((pot) => <option key={pot.key} value={pot.key}>{pot.label} — {formatKes(pot.owing)} owing</option>)}
                  </select>
                </label>
              )}
              <div className="grid grid-cols-3 gap-2">
                <select className="input" value={payMethodId} onChange={(e) => setPayMethodId(e.target.value)}>
                  <option value="">Choose payment method</option>
                  {paymentMethods.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
                </select>
                <input type="number" min="0" step="0.01" max={Math.max(0, totals.balance)} placeholder="Amount" className="input" value={payAmount} onChange={(e) => setPayAmount(e.target.value)} />
                <input placeholder={selectedPayMethod?.requiresReference ? "Reference *" : "Reference (optional)"} required={selectedPayMethod?.requiresReference} className="input" value={payReference} onChange={(e) => setPayReference(e.target.value)} />
              </div>
              {enteredPay > totals.balance + 0.01 && <p className="text-xs font-semibold text-destructive">Amount exceeds the balance due of {formatKes(totals.balance)}.</p>}
              {payForPot && enteredPay > payForPot.owing + 0.01 && <p className="text-xs font-semibold text-destructive">Amount exceeds the {formatKes(payForPot.owing)} owing on {payForPot.label}.</p>}
              {totals.balance > 0.01 && (
                <button type="button" onClick={() => setPayAmount(String(Math.round(totals.balance * 100) / 100))} className="text-xs font-semibold text-secondary hover:underline">Pay the full balance ({formatKes(totals.balance)})</button>
              )}
              {onCredit > 0.01 && <CreditFields reason={creditReason} expectedAt={creditExpectedAt} onReason={setCreditReason} onExpectedAt={setCreditExpectedAt} />}
              {onCredit > 0.01 && <p className="text-xs font-semibold text-warning">{formatKes(onCredit)} will be left owing on this guest's account.</p>}
              <div className="grid grid-cols-2 gap-2">
                <button type="button" onClick={() => void addDeposit()} disabled={busy || !payAmount || !payMethodId || enteredPay > totals.balance + 0.01 || (payForPot != null && enteredPay > payForPot.owing + 0.01)} className="rounded-sm border px-4 py-2.5 text-sm font-semibold hover:bg-muted disabled:opacity-60">Record deposit</button>
                <button type="button" onClick={() => setConfirmCheckout(true)} disabled={busy || enteredPay > totals.balance + 0.01 || Boolean(payFor)} title={payFor ? "Checkout settles the whole folio - set Pays for back to the whole folio" : undefined} className={cn("inline-flex items-center justify-center gap-2 rounded-sm px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-60", onCredit > 0.01 ? "bg-warning" : "bg-success")}>
                  {busy && <LuLoaderCircle className="animate-spin" />} {onCredit > 0.01 ? "Complete on credit" : "Complete checkout"}
                </button>
              </div>
              <p className="text-xs text-muted-foreground">"Record deposit" adds a payment without ending the stay. "Complete checkout" settles the folio, frees the room, and sends it to Housekeeping.</p>
            </div>
          )}

          {tab === "activity" && (
            <div className="space-y-2">
              {reservation.activities.length === 0 && <p className="text-center text-sm text-muted-foreground">No activity recorded yet.</p>}
              {reservation.activities.map((a) => (
                <div key={a.id} className="flex items-start justify-between gap-3 rounded-sm border p-3 text-sm">
                  <div>
                    <p className="font-medium">{a.summary}</p>
                    <p className="text-xs text-muted-foreground">{a.location ? a.location.name : "Location unknown"}</p>
                  </div>
                  <p className="shrink-0 text-xs text-muted-foreground">{new Date(a.occurredAt).toLocaleString('en-KE')}</p>
                </div>
              ))}
            </div>
          )}
        </div>
        <ConfirmModal
          open={confirmCheckout}
          tone="warning"
          title="Check this guest out?"
          message={onCredit > 0.01 ? `${formatKes(onCredit)} will remain owing on this guest account.` : `This will close the stay for room ${reservation.room.number}, settle the folio, and send the room to housekeeping.`}
          confirmLabel={onCredit > 0.01 ? "Complete on credit" : "Complete checkout"}
          loading={busy}
          onCancel={() => setConfirmCheckout(false)}
          onConfirm={() => void completeCheckout()}
        />
        {invoicePreview && docProfile && <DocumentViewer kind="commercial-document" data={invoicePreview} profile={docProfile} onClose={() => setInvoicePreview(null)} />}
        {receiptOrderId && <ReceiptPreviewModal orderId={receiptOrderId} profile={docProfile as ReceiptProfile} onClose={() => setReceiptOrderId(null)} />}
    </ModalShell>
  );
}

function FieldGroup({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="border-t pt-4">
      <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{title}</p>
      <div className="grid gap-2 sm:grid-cols-2">{children}</div>
    </div>
  );
}

const TONE_INDEX: Record<"primary" | "secondary" | "accent", number> = { primary: 2, secondary: 4, accent: 1 };

function StatCard({ icon, label, value, tone }: { icon: ReactNode; label: string; value: number; tone: "primary" | "secondary" | "accent" }) {
  return <SharedStatCard index={TONE_INDEX[tone]} icon={icon} label={label} value={value} />;
}
