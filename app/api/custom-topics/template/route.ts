import { NextResponse } from 'next/server'
import * as XLSX from 'xlsx'

// Downloadable sample sheet for the "Tự Học Từ Vựng" (/custom-topics) Excel import.
// Layout must match lib/utils/customTopicImport.ts: STT | Hán tự | Pinyin | Nghĩa |
// Ghi chú | Ví dụ, where the Ví dụ cell holds Hán tự / Pinyin / Nghĩa on 3 lines.
export async function GET() {
  const rows: (string | number)[][] = [
    ['STT', 'Hán tự', 'Pinyin', 'Nghĩa', 'Ghi chú', 'Ví dụ (Hán tự / Pinyin / Nghĩa — mỗi cái 1 dòng)'],
    [1, '我', 'wǒ', 'tôi', '', '我是學生。\nWǒ shì xuéshēng.\nTôi là học sinh.'],
    [2, '喜歡', 'xǐhuān', 'thích', 'động từ', '我喜歡喝茶。\nWǒ xǐhuān hē chá.\nTôi thích uống trà.'],
    [3, '朋友', 'péngyǒu', 'bạn bè', '', '他是我的好朋友。\nTā shì wǒ de hǎo péngyǒu.\nAnh ấy là bạn tốt của tôi.'],
    [4, '學校', 'xuéxiào', 'trường học', 'Không có ví dụ cũng được', ''],
  ]

  const sheet = XLSX.utils.aoa_to_sheet(rows)
  sheet['!cols'] = [{ wch: 6 }, { wch: 14 }, { wch: 16 }, { wch: 22 }, { wch: 22 }, { wch: 40 }]
  // Wrap the multi-line Ví dụ cells so the 3 lines show up as 3 lines in Excel.
  for (let r = 1; r < rows.length; r++) {
    const ref = XLSX.utils.encode_cell({ r, c: 5 })
    if (sheet[ref]) sheet[ref].s = { alignment: { wrapText: true, vertical: 'top' } }
  }

  const wb = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(wb, sheet, 'Từ vựng')
  const buffer = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' })

  return new NextResponse(buffer, {
    headers: {
      'Content-Disposition': 'attachment; filename="mau-tu-hoc-tu-vung.xlsx"',
      'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    },
  })
}
