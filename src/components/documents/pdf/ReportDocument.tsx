import { Document, Page, StyleSheet, Text, View } from '@react-pdf/renderer'
import { palette, s, dateTime } from './theme'
import type { DocProfile } from './theme'
import { Footer } from './parts'

// A generic printable for every /reports/* page — the summary cards plus
// whichever named breakdown tables that page already shows on screen (same
// sections, same numbers). Deliberately not the raw per-row detail tables
// (Expenses/Purchases "Detail" tabs, etc.) — those can run to hundreds of
// rows and already have their own CSV export; a printed report is meant to
// be a shareable summary, not a database dump. Landscape, since most report
// tables (by product, by employee, tax breakdown) run 5+ columns wide.

export type ReportCard = { label: string; value: string; hint?: string }
/** `flex`: the column's share of the table width (default 1) - e.g. 2 for a name column. */
export type ReportColumn = { label: string; align?: 'left' | 'right'; flex?: number }
/** A cell with a bold first line (e.g. a total) and plain lines under it (its breakdown). */
export type ReportBreakdownCell = { head: string; lines: string[] }
/** A short status printed as a coloured badge, e.g. Paid (green) / Unpaid (red) / Partial (amber). */
export type ReportPillCell = { pill: string; tone: 'success' | 'danger' | 'warn' }
export type ReportRow = (string | number | ReportBreakdownCell | ReportPillCell)[] | { kind: 'group'; label: string }
/** `totals`: an optional last row, printed grey with black bold text so it stands out. */
export type ReportSection = { title: string; note?: string; compact?: boolean; columns: ReportColumn[]; rows: ReportRow[]; totals?: (string | number)[] }
export type ReportDocData = {
  reportTitle: string
  kicker?: string
  rangeLabel: string
  generatedAt: string
  cards: ReportCard[]
  sections: ReportSection[]
}

const rs = StyleSheet.create({
  headRight: { alignItems: 'flex-end' },
  kicker: { fontSize: 7.5, color: palette.faint, letterSpacing: 1.2, fontFamily: 'Helvetica-Bold', textAlign: 'right' },
  reportTitle: { fontSize: 14, fontFamily: 'Helvetica-Bold', color: palette.ink, textAlign: 'right', marginTop: 2 },
  rangeLabel: { fontSize: 9, color: palette.muted, textAlign: 'right', marginTop: 3 },

  cardsRow: { flexDirection: 'row', flexWrap: 'wrap', marginTop: 14, gap: 5 },
  card: { flexGrow: 1, minWidth: 90, borderWidth: 1, borderColor: palette.line, borderRadius: 2, padding: 6 },
  cardLabel: { fontSize: 5.8, color: palette.faint, letterSpacing: 0.6, fontFamily: 'Helvetica-Bold' },
  cardValue: { fontSize: 10.5, fontFamily: 'Helvetica-Bold', color: palette.navy, marginTop: 2 },
  cardHint: { fontSize: 5.8, color: palette.muted, marginTop: 1.5 },

  sectionWrap: { marginTop: 18 },
  sectionWrapCompact: { marginTop: 8 },
  sectionTitle: { fontSize: 10, fontFamily: 'Helvetica-Bold', color: palette.ink },
  sectionTitleCompact: { fontSize: 8 },
  sectionNote: { fontSize: 7.5, color: palette.muted, marginTop: 1, marginBottom: 6 },
  sectionNoteCompact: { fontSize: 6.2, marginBottom: 2 },

  table: { borderWidth: 1, borderColor: palette.line, marginTop: 6 },
  tableCompact: { marginTop: 2 },
  th: { flexDirection: 'row', backgroundColor: palette.shade, borderBottomWidth: 1, borderBottomColor: palette.line },
  thText: { flex: 1, fontSize: 7, fontFamily: 'Helvetica-Bold', color: palette.muted, letterSpacing: 0.5, paddingVertical: 5, paddingHorizontal: 6, borderRightWidth: 1, borderRightColor: palette.hairline },
  thTextLast: { flex: 1, fontSize: 7, fontFamily: 'Helvetica-Bold', color: palette.muted, letterSpacing: 0.5, paddingVertical: 5, paddingHorizontal: 6 },
  thTextCompact: { fontSize: 5.4, paddingVertical: 1, paddingHorizontal: 2.5, color: palette.ink },
  tr: { flexDirection: 'row', borderBottomWidth: 1, borderBottomColor: palette.hairline },
  trAlt: { backgroundColor: '#fafafa' },
  td: { flex: 1, fontSize: 8, paddingVertical: 4.5, paddingHorizontal: 6, borderRightWidth: 1, borderRightColor: palette.hairline },
  tdLast: { flex: 1, fontSize: 8, paddingVertical: 4.5, paddingHorizontal: 6 },
  tdCompact: { fontSize: 5.7, paddingVertical: 0.8, paddingHorizontal: 2.5 },
  groupRow: { backgroundColor: '#f2f2f2', borderTopWidth: 1, borderTopColor: palette.ink, borderBottomWidth: 1, borderBottomColor: palette.hairline },
  totalRow: { flexDirection: 'row', backgroundColor: '#d9d9d9', borderTopWidth: 1, borderTopColor: palette.ink },
  totalText: { fontFamily: 'Helvetica-Bold', color: '#000000' },
  breakdownHead: { fontFamily: 'Helvetica-Bold', marginBottom: 1.5 },
  pill: { alignSelf: 'flex-start', fontSize: 7, fontFamily: 'Helvetica-Bold', color: palette.white, paddingVertical: 1.5, paddingHorizontal: 5, borderRadius: 2 },
  groupText: { fontSize: 6.2, fontFamily: 'Helvetica-Bold', color: palette.ink, letterSpacing: 0.2, paddingVertical: 1.8, paddingHorizontal: 3 },
})

function ReportHeader({ profile, data }: { profile: DocProfile; data: ReportDocData }) {
  const contact = [profile?.address, [profile?.city, profile?.county].filter(Boolean).join(', ')].filter(Boolean).join(' · ')
  return (
    <View>
      <View style={s.headRow}>
        <View style={s.headLeft}>
          <Text style={s.bizName}>{profile?.businessName ?? 'Business Name'}</Text>
          {contact ? <Text style={s.bizLine}>{contact}</Text> : null}
          <Text style={s.bizLine}>{[profile?.primaryPhone, profile?.email].filter(Boolean).join('  ·  ') || ' '}</Text>
          {profile?.kraPin ? <Text style={s.bizLine}>PIN: {profile.kraPin}</Text> : null}
        </View>
        <View style={[s.headRight, rs.headRight]}>
          {data.kicker ? <Text style={rs.kicker}>{data.kicker.toUpperCase()}</Text> : null}
          <Text style={rs.reportTitle}>{data.reportTitle}</Text>
          <Text style={rs.rangeLabel}>{data.rangeLabel}</Text>
        </View>
      </View>
      <View style={s.rule} />
    </View>
  )
}

function Cards({ cards }: { cards: ReportCard[] }) {
  if (cards.length === 0) return null
  return (
    <View style={rs.cardsRow}>
      {cards.map((c, i) => (
        <View key={i} style={rs.card}>
          <Text style={rs.cardLabel}>{c.label.toUpperCase()}</Text>
          <Text style={rs.cardValue}>{c.value}</Text>
          {c.hint ? <Text style={rs.cardHint}>{c.hint}</Text> : null}
        </View>
      ))}
    </View>
  )
}

function SectionTable({ section }: { section: ReportSection }) {
  if (section.rows.length === 0) return null
  const compact = section.compact === true
  return (
    <View style={[rs.sectionWrap, compact ? rs.sectionWrapCompact : undefined]}>
      <Text style={[rs.sectionTitle, compact ? rs.sectionTitleCompact : undefined]}>{section.title}</Text>
      {section.note ? <Text style={[rs.sectionNote, compact ? rs.sectionNoteCompact : undefined]}>{section.note}</Text> : <View style={{ marginBottom: compact ? 3 : 6 }} />}
      <View style={[rs.table, compact ? rs.tableCompact : undefined]}>
        <View style={rs.th} fixed>
          {section.columns.map((col, i) => (
            <Text key={i} style={[i === section.columns.length - 1 ? rs.thTextLast : rs.thText, compact ? rs.thTextCompact : undefined, col.align === 'right' ? { textAlign: 'right' } : undefined, col.flex ? { flex: col.flex } : undefined]}>
              {col.label.toUpperCase()}
            </Text>
          ))}
        </View>
        {section.rows.map((row, ri) => {
          if (!Array.isArray(row)) {
            return <View key={ri} style={rs.groupRow} wrap={false}><Text style={rs.groupText}>{row.label.toUpperCase()}</Text></View>
          }
          return (
            <View key={ri} style={[rs.tr, ri % 2 === 1 ? rs.trAlt : undefined]} wrap={false}>
              {row.map((cell, ci) => {
                const cellStyle = [ci === row.length - 1 ? rs.tdLast : rs.td, compact ? rs.tdCompact : undefined, section.columns[ci]?.align === 'right' ? { textAlign: 'right' as const } : undefined, section.columns[ci]?.flex ? { flex: section.columns[ci].flex } : undefined]
                if (typeof cell !== 'object') return <Text key={ci} style={cellStyle}>{String(cell)}</Text>
                if ('pill' in cell) {
                  const bg = cell.tone === 'success' ? palette.success : cell.tone === 'danger' ? palette.danger : '#d97706'
                  return <View key={ci} style={cellStyle}><Text style={[rs.pill, { backgroundColor: bg }]}>{cell.pill.toUpperCase()}</Text></View>
                }
                // One Text per line (not "\n" in one Text): lines stay as tight as a single
                // row, with a small gap only under the bold total.
                const lineStyle = { fontSize: compact ? 5.7 : 8, lineHeight: 1.15, textAlign: section.columns[ci]?.align === 'right' ? 'right' as const : 'left' as const }
                return (
                  <View key={ci} style={cellStyle}>
                    <Text style={[lineStyle, rs.breakdownHead]}>{cell.head}</Text>
                    {cell.lines.map((line, li) => <Text key={li} style={lineStyle}>{line}</Text>)}
                  </View>
                )
              })}
            </View>
          )
        })}
        {section.totals ? (
          <View style={rs.totalRow} wrap={false}>
            {section.totals.map((cell, ci) => (
              <Text key={ci} style={[ci === section.totals!.length - 1 ? rs.tdLast : rs.td, compact ? rs.tdCompact : undefined, rs.totalText, section.columns[ci]?.align === 'right' ? { textAlign: 'right' as const } : undefined, section.columns[ci]?.flex ? { flex: section.columns[ci].flex } : undefined]}>{String(cell)}</Text>
            ))}
          </View>
        ) : null}
      </View>
    </View>
  )
}

export default function ReportDocument({ data, profile }: { data: ReportDocData; profile: DocProfile }) {
  return (
    <Document title={data.reportTitle} author={profile?.businessName ?? 'HOTELIER'}>
      <Page size="A4" style={s.page}>
        <ReportHeader profile={profile} data={data} />
        <Cards cards={data.cards} />
        {data.sections.map((section, i) => <SectionTable key={i} section={section} />)}
        <Text style={{ fontSize: 7, color: palette.faint, marginTop: 14 }}>Generated {dateTime(data.generatedAt)}</Text>
        <Footer profile={profile} />
      </Page>
    </Document>
  )
}
