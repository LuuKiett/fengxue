import * as XLSX from 'xlsx'
import { pinyin as toPinyin } from 'pinyin-pro'

// Parser for the "Tự Học Từ Vựng" (/custom-topics) Excel import. The reference file
// (Chineses.xlsx) has no header row and is laid out as STT | Hán tự | Pinyin | Nghĩa |
// Ghi chú, but users may also add a header row or drop the STT column — so instead of
// fixed column names, the Hán tự column is detected as the one holding the most CJK
// cells in the first sheet, and pinyin/nghĩa/ghi chú are the 3 columns right after it.
// Rows whose Hán tự cell has no CJK character (header rows, blank rows) are skipped.
//
// Optional "Ví dụ" column: one cell holding the example on separate lines (Alt+Enter)
// — line 1 Hán tự, line 2 Pinyin, line 3 Nghĩa. Located by a header cell containing
// "ví dụ"/"example" if there is one, else it's the column right after Ghi chú. The
// downloadable template (/api/custom-topics/template) uses exactly this layout.

export interface ParsedVocabRow {
  hanzi: string
  pinyin: string
  vietnamese: string
  note: string
  example: ParsedExample | null
}

export interface ParsedExample {
  hanzi: string
  pinyin: string
  vietnamese: string
}

// "我\nWo\nTôi" -> {hanzi:'我', pinyin:'Wo', vietnamese:'Tôi'}. With only 2 lines the
// 2nd is the meaning and pinyin is generated; a cell without any Hán tự is ignored.
export function parseExampleCell(raw: string): ParsedExample | null {
  const lines = raw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
  if (lines.length === 0 || !CJK_RE.test(lines[0])) return null
  const hanzi = lines[0]
  if (lines.length === 1) return { hanzi, pinyin: generatePinyin(hanzi), vietnamese: '' }
  if (lines.length === 2) return { hanzi, pinyin: generatePinyin(hanzi), vietnamese: lines[1] }
  return { hanzi, pinyin: lines[1], vietnamese: lines.slice(2).join(' ') }
}

const EXAMPLE_HEADER_RE = /ví\s*dụ|vi\s*du|example/i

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
      const c = cell(v)
      // Multi-line cells are example sentences, not the Hán tự column.
      if (CJK_RE.test(c) && !c.includes('\n')) cjkCounts[i] = (cjkCounts[i] || 0) + 1
    })
  }
  if (cjkCounts.length === 0) return []
  let hanziCol = 0
  cjkCounts.forEach((n, i) => {
    if ((n || 0) > (cjkCounts[hanziCol] || 0)) hanziCol = i
  })

  let exampleCol = hanziCol + 4
  for (const r of rows) {
    if (CJK_RE.test(cell(r[hanziCol]))) continue // header rows have no CJK in Hán tự
    const idx = r.findIndex((v) => EXAMPLE_HEADER_RE.test(cell(v)))
    if (idx >= 0) { exampleCol = idx; break }
  }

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
    const example = parseExampleCell(cell(r[exampleCol]))
    result.push({ hanzi, pinyin, vietnamese, note, example })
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
// match wins): an empty Nghĩa cell takes the dictionary's meaning, and a word without
// its own "Ví dụ" cell gets the dictionary's example sentence when one exists. Missing pinyin falls back to the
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
    const ex = r.example
    records.push({
      hanzi: r.hanzi,
      pinyin: r.pinyin || d?.pinyin || generatePinyin(r.hanzi),
      vietnamese,
      note: r.note || null,
      example_hanzi: ex ? ex.hanzi : hasExample ? d!.example_hanzi : null,
      example_pinyin: ex ? ex.pinyin || null : hasExample ? d!.example_pinyin : null,
      example_vietnamese: ex ? ex.vietnamese || null : hasExample ? d!.example_vietnamese : null,
      order_index: records.length,
    })
  }
  return { records, skipped }
}
