import { Document, Image, Page, StyleSheet, Text, View } from '@react-pdf/renderer'
import { resolveLogoUrl } from '@/lib/api'
import { money, palette } from './theme'
import type { DocProfile } from './theme'

// A hand-out price list of the rooms: the property's logo and brand colours on top, then one
// card per room type with its rates. Built from the live room setup at the moment it's printed.

export type RateCardRate = { name: string; mealPlan: string | null; price: number; unit: string }
export type RateCardType = {
  name: string
  description: string | null
  capacity: number
  amenities: string[]
  taxNote: string | null
  rates: RateCardRate[]
}
export type RateCardDocData = {
  types: RateCardType[]
  /** The tenant's theme colours (hex); fall back to the document navy. */
  baseColor?: string | null
  accentColor?: string | null
  printedAt: string
}

const HEX = /^#([0-9a-f]{6}|[0-9a-f]{3})$/i
const hex = (value: string | null | undefined, fallback: string) => {
  if (!value || !HEX.test(value.trim())) return fallback
  const v = value.trim()
  return v.length === 4 ? `#${v[1]}${v[1]}${v[2]}${v[2]}${v[3]}${v[3]}` : v
}
/** White text on a dark colour, ink on a light one. */
const textOn = (color: string) => {
  const n = parseInt(color.slice(1), 16)
  const lum = (0.299 * ((n >> 16) & 255) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255
  return lum > 0.62 ? palette.ink : palette.white
}

const s = StyleSheet.create({
  page: { paddingBottom: 56, fontFamily: 'Helvetica', fontSize: 9, color: palette.ink },
  band: { paddingHorizontal: 36, paddingTop: 30, paddingBottom: 24, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  brand: { flexDirection: 'row', alignItems: 'center', maxWidth: 330 },
  logoBox: { backgroundColor: palette.white, padding: 5, borderRadius: 4, marginRight: 12 },
  logo: { width: 52, height: 52, objectFit: 'contain' },
  bizName: { fontSize: 17, fontFamily: 'Helvetica-Bold' },
  bizSub: { fontSize: 8, marginTop: 3, opacity: 0.85 },
  titleBox: { alignItems: 'flex-end' },
  title: { fontSize: 22, fontFamily: 'Helvetica-Bold', letterSpacing: 2 },
  titleSub: { fontSize: 8, marginTop: 4, letterSpacing: 1, opacity: 0.85 },
  stripe: { height: 4 },
  body: { paddingHorizontal: 36, paddingTop: 22 },
  intro: { fontSize: 9, color: palette.muted, marginBottom: 14 },
  card: { borderWidth: 1, borderColor: palette.hairline, borderRadius: 4, marginBottom: 14, flexDirection: 'row' },
  cardBar: { width: 5, borderTopLeftRadius: 4, borderBottomLeftRadius: 4 },
  cardBody: { flex: 1, padding: 12 },
  typeRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start' },
  typeName: { fontSize: 13, fontFamily: 'Helvetica-Bold' },
  sleeps: { fontSize: 8, fontFamily: 'Helvetica-Bold', paddingHorizontal: 7, paddingVertical: 3, borderRadius: 8 },
  description: { fontSize: 8.5, color: palette.muted, marginTop: 4, lineHeight: 1.4 },
  amenities: { fontSize: 8, color: palette.ink, marginTop: 5 },
  table: { marginTop: 9, borderWidth: 1, borderColor: palette.hairline, borderRadius: 3 },
  th: { flexDirection: 'row', paddingVertical: 5, paddingHorizontal: 8 },
  thText: { fontSize: 7.5, fontFamily: 'Helvetica-Bold', letterSpacing: 0.8 },
  tr: { flexDirection: 'row', paddingVertical: 6, paddingHorizontal: 8, borderTopWidth: 1, borderTopColor: palette.hairline },
  colRate: { flex: 1 },
  colPlan: { width: 120 },
  colPrice: { width: 130, textAlign: 'right' },
  price: { fontFamily: 'Helvetica-Bold', fontSize: 10 },
  per: { fontSize: 7.5, color: palette.muted },
  taxNote: { fontSize: 7.5, color: palette.muted, marginTop: 5 },
  empty: { fontSize: 9, color: palette.muted, textAlign: 'center', marginTop: 40 },
  footer: { position: 'absolute', left: 36, right: 36, bottom: 22, borderTopWidth: 1, borderTopColor: palette.hairline, paddingTop: 7, flexDirection: 'row', justifyContent: 'space-between' },
  footerText: { fontSize: 7.5, color: palette.muted },
})

export default function RateCardDocument({ data, profile }: { data: RateCardDocData; profile: DocProfile }) {
  const base = hex(data.baseColor, palette.navy)
  const accent = hex(data.accentColor, base)
  const onBase = textOn(base)
  const currency = profile?.currency ?? 'KES'
  const logoUrl = profile?.documentLogoUrl ? resolveLogoUrl(profile.documentLogoUrl) : null
  const place = [profile?.address, [profile?.city, profile?.county].filter(Boolean).join(', ')].filter(Boolean).join(' · ')
  const contact = [profile?.primaryPhone, profile?.alternativePhone, profile?.email, profile?.website].filter(Boolean).join('  ·  ')
  const printed = new Date(data.printedAt).toLocaleDateString('en-KE', { day: 'numeric', month: 'long', year: 'numeric' })

  return (
    <Document title={`${profile?.businessName ?? 'Room'} rate card`} author={profile?.businessName ?? 'HOTELIER'}>
      <Page size="A4" style={s.page}>
        <View style={[s.band, { backgroundColor: base }]}>
          <View style={s.brand}>
            {logoUrl ? <View style={s.logoBox}><Image src={logoUrl} style={s.logo} /></View> : null}
            <View>
              <Text style={[s.bizName, { color: onBase }]}>{profile?.businessName ?? 'Our rooms'}</Text>
              {place ? <Text style={[s.bizSub, { color: onBase }]}>{place}</Text> : null}
            </View>
          </View>
          <View style={s.titleBox}>
            <Text style={[s.title, { color: onBase }]}>ROOM RATES</Text>
            <Text style={[s.titleSub, { color: onBase }]}>AS OF {printed.toUpperCase()}</Text>
          </View>
        </View>
        <View style={[s.stripe, { backgroundColor: accent }]} />

        <View style={s.body}>
          <Text style={s.intro}>Prices per room, by rate. Rates are subject to availability and may change without notice.</Text>
          {data.types.length === 0 ? <Text style={s.empty}>No room types are set up yet.</Text> : null}
          {data.types.map((type) => (
            <View key={type.name} style={s.card} wrap={false}>
              <View style={[s.cardBar, { backgroundColor: accent }]} />
              <View style={s.cardBody}>
                <View style={s.typeRow}>
                  <Text style={[s.typeName, { color: base }]}>{type.name}</Text>
                  <Text style={[s.sleeps, { backgroundColor: base, color: onBase }]}>SLEEPS {type.capacity}</Text>
                </View>
                {type.description ? <Text style={s.description}>{type.description}</Text> : null}
                {type.amenities.length > 0 ? <Text style={s.amenities}>{type.amenities.join('   ·   ')}</Text> : null}
                <View style={s.table}>
                  <View style={[s.th, { backgroundColor: base }]}>
                    <Text style={[s.thText, s.colRate, { color: onBase }]}>RATE</Text>
                    <Text style={[s.thText, s.colPlan, { color: onBase }]}>MEALS</Text>
                    <Text style={[s.thText, s.colPrice, { color: onBase }]}>PRICE</Text>
                  </View>
                  {type.rates.map((rate, i) => (
                    <View key={i} style={[s.tr, i % 2 === 1 ? { backgroundColor: palette.shade } : {}]}>
                      <Text style={s.colRate}>{rate.name}</Text>
                      <Text style={[s.colPlan, { color: palette.muted }]}>{rate.mealPlan ?? '—'}</Text>
                      <Text style={s.colPrice}>
                        <Text style={[s.price, { color: base }]}>{money(rate.price, currency)}</Text>
                        <Text style={s.per}>  / {rate.unit}</Text>
                      </Text>
                    </View>
                  ))}
                </View>
                {type.taxNote ? <Text style={s.taxNote}>{type.taxNote}</Text> : null}
              </View>
            </View>
          ))}
        </View>

        <View style={s.footer} fixed>
          <Text style={s.footerText}>{contact || profile?.businessName || ''}</Text>
          <Text style={s.footerText} render={({ pageNumber, totalPages }) => (totalPages > 1 ? `Page ${pageNumber} of ${totalPages}` : '')} />
        </View>
      </Page>
    </Document>
  )
}
