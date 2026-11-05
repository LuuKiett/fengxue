import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { ensureProfile } from '@/lib/utils/ensureProfile'
import { buildWordRecords, defaultTopicName, parseVocabWorkbook, type DictEntry } from '@/lib/utils/customTopicImport'
import * as XLSX from 'xlsx'

const DICT_SELECT = 'hanzi, pinyin, vietnamese, example_hanzi, example_pinyin, example_vietnamese'
const CHUNK = 200

// Creates one "Tự Học Từ Vựng" topic per uploaded file (see lib/utils/customTopicImport.ts
// for the accepted sheet layout). Never touches an existing topic. Topics are shared
// with every user (migration 0024); created_by only gates rename/delete.
export async function POST(request: NextRequest) {
  try {
    const supabase = await createClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) {
      return NextResponse.json({ error: 'Chưa đăng nhập' }, { status: 401 })
    }
    await ensureProfile(supabase)

    const formData = await request.formData()
    const file = formData.get('file') as File | null
    if (!file) {
      return NextResponse.json({ error: 'Không tìm thấy file upload' }, { status: 400 })
    }
    const nameRaw = formData.get('name')
    const name = (typeof nameRaw === 'string' && nameRaw.trim()) || defaultTopicName()

    const workbook = XLSX.read(await file.arrayBuffer(), { type: 'array' })
    const rows = parseVocabWorkbook(workbook)
    if (rows.length === 0) {
      return NextResponse.json({
        error: 'Không tìm thấy từ vựng nào trong sheet đầu tiên. Cấu trúc cần có: (STT) | Hán tự | Pinyin | Nghĩa tiếng Việt | (Ghi chú) | (Ví dụ). Tải "Mẫu Excel" để xem cách ghi.',
      }, { status: 400 })
    }

    // Backfill meaning/pinyin/example from this app's own dictionaries.
    const allHanzi = Array.from(new Set(rows.map((r) => r.hanzi)))
    const dictEntries: DictEntry[] = []
    for (const table of ['dictionary_words', 'full_dictionary_words']) {
      for (let i = 0; i < allHanzi.length; i += CHUNK) {
        const { data } = await supabase.from(table).select(DICT_SELECT).in('hanzi', allHanzi.slice(i, i + CHUNK))
        dictEntries.push(...((data || []) as DictEntry[]))
      }
    }

    const { records, skipped } = buildWordRecords(rows, dictEntries)
    if (records.length === 0) {
      return NextResponse.json({ error: 'Không có dòng nào có đủ Hán tự và nghĩa tiếng Việt.' }, { status: 400 })
    }

    const { data: topic, error: topicError } = await supabase
      .from('custom_topics')
      .insert({ created_by: user.id, name })
      .select('id, name')
      .single()
    if (topicError || !topic) {
      return NextResponse.json({ error: topicError?.message || 'Không tạo được chủ đề' }, { status: 500 })
    }

    for (let i = 0; i < records.length; i += 500) {
      const { error } = await supabase
        .from('custom_topic_words')
        .insert(records.slice(i, i + 500).map((r) => ({ ...r, topic_id: topic.id })))
      if (error) {
        await supabase.from('custom_topics').delete().eq('id', topic.id)
        return NextResponse.json({ error: error.message }, { status: 500 })
      }
    }

    return NextResponse.json({ success: true, topic, importedCount: records.length, skipped })
  } catch (err) {
    console.error('Custom topic import error:', err)
    return NextResponse.json({ error: err instanceof Error ? err.message : 'Lỗi hệ thống khi import' }, { status: 500 })
  }
}
