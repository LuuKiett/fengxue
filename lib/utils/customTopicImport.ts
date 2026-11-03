import * as XLSX from 'xlsx'
import { pinyin as toPinyin } from 'pinyin-pro'

// Parser for the "Tự Học Từ Vựng" (/custom-topics) Excel import. The reference file
// (Chineses.xlsx) has no header row and is laid out as STT | Hán tự | Pinyin | Nghĩa |
// Ghi chú, but users may also add a header row or drop the STT column — so instead of
// fixed column names, the Hán tự column is detected as the one holding the most CJK
// cells in the first sheet, and pinyin/nghĩa/ghi chú are the 3 columns right after it.
// Rows whose Hán tự cell has no CJK character (header rows, blank rows) are skipped.

export interface ParsedVocabRow {
  hanzi: string
  pinyin: string
  vietnamese: string
  note: string
}

const CJK_RE = /[㐀-鿿]/

// pinyin-pro reads these characters with a rare/wrong reading regardless of context
// (see KNOWLEDGE.md "pinyin-pro mis-reads common function-word polyphones").
const POLYPHONE_FIXES: Record<string, string> = {
  們: 'men',
  麼: 'me',
  車: 'chē',
  還: 'hái',
  乾: 'gān',
}

// Only used when the sheet's pinyin cell is empty.
export function generatePinyin(hanzi: string): string {
  const chars = toPinyin(hanzi, { type: 'array', nonZh: 'consecutive' }) as string[]
  // `array` mode returns one entry per CJK char, and non-CJK runs as single entries —
  // walk the source string in parallel to apply per-character overrides.
  let pos = 0
  const parts = chars.map((p) => {
    const ch = hanzi[pos]
    if (ch && CJK_RE.test(ch)) {
      pos += 1
      return POLYPHONE_FIXES[ch] ?? p
    }
    pos += p.length
    return p.trim()
  })
  return parts.filter(Boolean).join(' ').replace(/\s+/g, ' ').trim()
}

const cell = (v: unknown) => (v === null || v === undefined ? '' : String(v).trim())

export function parseVocabWorkbook(workbook: XLSX.WorkBook): ParsedVocabRow[] {
  const sheet = workbook.Sheets[workbook.SheetNames[0]]
  if (!sheet) return []
  const rows = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, blankrows: false })

  const cjkCounts: number[] = []
  for (const r of rows) {
    r.forEach((v, i) => {
      if (CJK_RE.test(cell(v))) cjkCounts[i] = (cjkCounts[i] || 0) + 1
    })
  }
  if (cjkCounts.length === 0) return []
  let hanziCol = 0
  cjkCounts.forEach((n, i) => {
    if ((n || 0) > (cjkCounts[hanziCol] || 0)) hanziCol = i
  })

  const seen = new Set<string>()
  const result: ParsedVocabRow[] = []
  for (const r of rows) {
    const hanzi = cell(r[hanziCol])
    if (!hanzi || !CJK_RE.test(hanzi)) continue
    const pinyin = cell(r[hanziCol + 1])
    const vietnamese = cell(r[hanziCol + 2])
    const note = cell(r[hanziCol + 3])
    const key = `${hanzi}|${pinyin}`
    if (seen.has(key)) continue
    seen.add(key)
    result.push({ hanzi, pinyin, vietnamese, note })
  }
  return result
}

export function defaultTopicName(date: Date = new Date()): string {
  const dd = String(date.getDate()).padStart(2, '0')
  const mm = String(date.getMonth() + 1).padStart(2, '0')
  return `TỪ VỰNG ${dd}/${mm}/${date.getFullYear()}`
}

export interface DictEntry {
  hanzi: string
  pinyin: string
  vietnamese: string
  example_hanzi: string | null
  example_pinyin: string | null
  example_vietnamese: string | null
}

export interface CustomTopicWordRecord {
  hanzi: string
  pinyin: string
  vietnamese: string
  note: string | null
  example_hanzi: string | null
  example_pinyin: string | null
  example_vietnamese: string | null
  order_index: number
}

// Fills gaps from this app's own dictionaries (dictEntries, priority order — first
// match wins): an empty Nghĩa cell takes the dictionary's meaning, and every word gets
// the dictionary's example sentence when one exists. Missing pinyin falls back to the
// dictionary's, then to pinyin-pro. Rows still without a meaning are dropped (Flashcard/
// Nối Từ need one) and reported back as `skipped`.
export function buildWordRecords(rows: ParsedVocabRow[], dictEntries: DictEntry[]) {
  const byHanzi = new Map<string, DictEntry>()
  for (const d of dictEntries) if (!byHanzi.has(d.hanzi)) byHanzi.set(d.hanzi, d)

  const records: CustomTopicWordRecord[] = []
  const skipped: string[] = []
  for (const r of rows) {
    const d = byHanzi.get(r.hanzi)
    const vietnamese = r.vietnamese || d?.vietnamese || ''
    if (!vietnamese) {
      skipped.push(r.hanzi)
      continue
    }
    const hasExample = Boolean(d?.example_hanzi && d.example_vietnamese)
    records.push({
      hanzi: r.hanzi,
      pinyin: r.pinyin || d?.pinyin || generatePinyin(r.hanzi),
      vietnamese,
      note: r.note || null,
      example_hanzi: hasExample ? d!.example_hanzi : null,
      example_pinyin: hasExample ? d!.example_pinyin : null,
      example_vietnamese: hasExample ? d!.example_vietnamese : null,
      order_index: records.length,
    })
  }
  return { records, skipped }
}
