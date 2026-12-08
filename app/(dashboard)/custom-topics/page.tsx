'use client'

import React, { useState, useEffect, useRef, useMemo } from 'react'
import { createClient } from '@/lib/supabase/client'
import { fetchAllRows } from '@/lib/utils/supabasePagination'
import { shuffleArray } from '@/lib/utils/shuffle'
import { mergeCompletedWordOrder } from '@/lib/utils/progressMerge'
import { defaultTopicName } from '@/lib/utils/customTopicImport'
import { stripTones } from '@/lib/utils/pinyin'
import { ensureProfile } from '@/lib/utils/ensureProfile'
import Flashcard from '@/components/learn/Flashcard'
import MatchingExercise from '@/components/exercises/MatchingExercise'
import FillInExercise, { type FillInResult } from '@/components/exercises/FillInExercise'
import Pagination from '@/components/ui/Pagination'
import WordCardList from '@/components/dictionary/WordCardList'
import {
  ArrowLeft,
  ArrowRight,
  RotateCcw,
  CheckCircle,
  BookOpen,
  Puzzle,
  Keyboard,
  Trophy,
  Layers,
  XCircle,
  AlertTriangle,
  Search,
  Upload,
  Pencil,
  Trash2,
  FileSpreadsheet,
  Download,
} from 'lucide-react'
import confetti from 'canvas-confetti'

const STAGE_SIZE_PRESETS = [10, 20, 30, 50]
const DEFAULT_STAGE_SIZE = 50
const ITEMS_PER_ROUND = 15
const TABLE_PAGE_SIZE = 24

type StudyMode = 'flashcard' | 'matching' | 'fill_in'

// "Tự Học Từ Vựng" (/custom-topics): the /vocabulary-by-topic state machine with the
// level axis removed — each "topic" is one Excel import (custom_topics), and the
// `topicKey` naming kept from that page holds the custom_topics.id uuid. Topics are
// shared by every user (only the creator can rename/delete); progress is per-user in
// custom_topic_progress (migration 0024), same shape as topic_vocabulary_progress.
const TOPIC_ICON = '📝'

interface TopicInfo {
  topicKey: string
  total: number
  label: string
  icon: string
  createdAt: string
  createdBy: string | null
  learnedFlashcard: number
  // learnedFlashcard minus words currently flagged "Không Biết" on the flashcard row —
  // the pool Nối Từ draws from (same "known pool" rule as /review-dictionary/textbook).
  knownFlashcard: number
  // Flashcard Biết/Không Biết tracking, read off the mode='flashcard' progress row's
  // unknown_word_ids/unknown_resolved_count (same columns fill_in uses, migration 0021).
  unknownCount: number
  unknownResolvedCount: number
  learnedMatching: number
  learnedFillIn: number
  learnedMatchingAllWords: number
  learnedFillInAllWords: number
  // Words answered incorrectly/left incomplete on a Điền Từ submit — the "Điền Từ
  // Chưa Xong" retry pool for this topic, read off the mode='fill_in' progress row's
  // unknown_word_ids/unknown_resolved_count (migration 0021). Unrelated to
  // learnedFillIn's own "already correctly completed" count.
  fillInUnknownCount: number
  fillInUnknownResolvedCount: number
}

interface TopicWord {
  id: string
  hanzi: string
  pinyin: string
  vietnamese: string
  example_hanzi: string | null
  example_pinyin: string | null
  example_vietnamese: string | null
}

interface TopicTableWord extends TopicWord {
  note: string | null
}

interface ProgressRow {
  word_order: string[]
  current_index: number
  unknown_word_ids?: string[] | null
}

function getLearnedIds(progress: ProgressRow | null): string[] {
  return progress ? progress.word_order.slice(0, progress.current_index) : []
}

// Words reviewed via Flashcard minus whatever's currently flagged "Không Biết".
function getKnownIds(progress: ProgressRow | null): string[] {
  if (!progress) return []
  const unknownSet = new Set(progress.unknown_word_ids || [])
  return getLearnedIds(progress).filter((id) => !unknownSet.has(id))
}

// Pool a non-flashcard mode draws from: Nối Từ only uses words marked "Biết";
// Điền Từ uses every word reviewed in Flashcard (Biết + Không Biết), same split as
// /textbook so fill-in's max still reaches the topic's full size.
function getModePoolIds(flashcardProgress: ProgressRow | null, mode: StudyMode): string[] {
  return mode === 'matching' ? getKnownIds(flashcardProgress) : getLearnedIds(flashcardProgress)
}

// How many words are already "learned" in a given mode, and the size of the pool
// that mode draws new words from. Matching and Fill-in both draw independently from
// the count already learned in Flashcard — Fill-in does NOT require Matching first
// (per explicit user request: finishing Flashcard alone should unlock Fill-in).
function modeLearnedCount(info: TopicInfo, mode: StudyMode): number {
  return mode === 'flashcard' ? info.learnedFlashcard : mode === 'matching' ? info.learnedMatching : info.learnedFillIn
}
function modePoolTotal(info: TopicInfo, mode: StudyMode): number {
  return mode === 'flashcard' ? info.total : mode === 'matching' ? info.knownFlashcard : info.learnedFlashcard
}
const MODE_VERB: Record<StudyMode, string> = { flashcard: 'học', matching: 'nối', fill_in: 'điền' }
const MODE_LEARNED_LABEL: Record<StudyMode, string> = { flashcard: 'Đã học', matching: 'Đã nối', fill_in: 'Đã điền' }
const MODE_NEW_LABEL: Record<StudyMode, string> = { flashcard: 'Học Từ Mới', matching: 'Nối Từ Mới', fill_in: 'Điền Từ Mới' }

// Small circular progress indicator, compact enough for 3 to sit side by side on a card.
function ProgressRing({ percent, size = 30, stroke = 3.5 }: { percent: number; size?: number; stroke?: number }) {
  const radius = (size - stroke) / 2
  const circumference = 2 * Math.PI * radius
  const offset = circumference - (Math.min(100, Math.max(0, percent)) / 100) * circumference
  return (
    <div className="relative shrink-0" style={{ width: size, height: size }}>
      <svg width={size} height={size} className="-rotate-90">
        <circle cx={size / 2} cy={size / 2} r={radius} stroke="#eef0f3" strokeWidth={stroke} fill="none" />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          stroke="#34d399"
          strokeWidth={stroke}
          fill="none"
          strokeDasharray={circumference}
          strokeDashoffset={offset}
          strokeLinecap="round"
          className="transition-all duration-500"
        />
      </svg>
      <div className="absolute inset-0 flex items-center justify-center">
        <span className="text-[8px] font-black text-slate-600">{Math.round(percent)}%</span>
      </div>
    </div>
  )
}

const MODE_META: Record<StudyMode, { label: string; icon: typeof BookOpen; desc: string }> = {
  flashcard: { label: 'Flashcard', icon: BookOpen, desc: 'Học thẻ, sau đó nối từ và điền từ' },
  matching: { label: 'Nối Từ', icon: Puzzle, desc: 'Ôn lại các từ đã học bằng Flashcard' },
  fill_in: { label: 'Điền Từ', icon: Keyboard, desc: 'Ôn lại các từ đã học bằng Flashcard' },
}

// Shown only during a chained session (entered via "Flashcard") so it's clear the
// pipeline continues Flashcard -> Nối Từ -> Điền Từ, not just "Flashcard" alone.
function ChainStepTracker({ current }: { current: StudyMode }) {
  const order: StudyMode[] = ['flashcard', 'matching', 'fill_in']
  const currentIdx = order.indexOf(current)
  return (
    <div className="flex items-center justify-center gap-1.5 sm:gap-2 py-1">
      {order.map((m, i) => {
        const Icon = MODE_META[m].icon
        const state = i < currentIdx ? 'done' : i === currentIdx ? 'active' : 'upcoming'
        return (
          <React.Fragment key={m}>
            <div className="flex flex-col items-center gap-1">
              <div
                className={`w-9 h-9 rounded-full flex items-center justify-center border-2 transition-all ${
                  state === 'done'
                    ? 'bg-emerald-400 border-emerald-500 text-white'
                    : state === 'active'
                    ? 'bg-[#1877f2] border-blue-600 text-white shadow-md scale-110'
                    : 'bg-white border-slate-200 text-slate-300'
                }`}
              >
                {state === 'done' ? <CheckCircle className="w-4 h-4" /> : <Icon className="w-4 h-4" />}
              </div>
              <span className={`text-[10px] font-black uppercase tracking-wide ${state === 'upcoming' ? 'text-slate-300' : 'text-slate-600'}`}>
                {MODE_META[m].label}
              </span>
            </div>
            {i < order.length - 1 && (
              <div className={`h-0.5 w-8 sm:w-16 rounded-full mb-4 transition-all ${i < currentIdx ? 'bg-emerald-400' : 'bg-slate-200'}`} />
            )}
          </React.Fragment>
        )
      })}
    </div>
  )
}

export default function CustomTopicsPage() {
  const supabase = createClient()

  // Excel import modal ("Import Excel" button) and topic rename.
  const [importOpen, setImportOpen] = useState(false)
  const [importName, setImportName] = useState('')
  const [importFile, setImportFile] = useState<File | null>(null)
  const [importing, setImporting] = useState(false)
  const [importMessage, setImportMessage] = useState<{ type: 'error' | 'success'; text: string } | null>(null)
  const [renaming, setRenaming] = useState(false)
  const [renameValue, setRenameValue] = useState('')
  const [currentUserId, setCurrentUserId] = useState<string | null>(null)
  const [topicInfos, setTopicInfos] = useState<TopicInfo[]>([])
  const [loading, setLoading] = useState(true)

  // Topic clicked but mode not chosen yet — shows the Flashcard/Nối Từ/Điền Từ modal.
  // Topic currently open in the detail view (mode cards + full word list, same layout
  // as /textbook's lesson screen). Clicking a topic card opens this instead of a modal.
  const [modeSelectTopicKey, setModeSelectTopicKey] = useState<string | null>(null)
  // Full word list for the open topic (Row 2 of the detail view).
  const [tableWords, setTableWords] = useState<TopicTableWord[]>([])
  const [tableLoading, setTableLoading] = useState(false)
  const [tableSearch, setTableSearch] = useState('')
  const [tablePage, setTablePage] = useState(1)
  // A mode chosen for a topic that already has learned words in that same mode —
  // shows the "học mới" / "Ôn Tập Từ Đã Học" sub-modal for whichever mode this is.
  const [learnStyleTopicKey, setLearnStyleTopicKey] = useState<string | null>(null)
  const [learnStyleMode, setLearnStyleMode] = useState<StudyMode>('flashcard')
  // Mode chosen for the topic currently being set up/studied.
  const [activeMode, setActiveMode] = useState<StudyMode>('flashcard')
  // True when the session is a review draw rather than a new-words stage. Ordinary
  // learned-word reviews don't advance progress; all-word reviews record correct answers.
  const [reviewMode, setReviewMode] = useState(false)
  const [allWordsReviewMode, setAllWordsReviewMode] = useState(false)
  const allWordsReviewIdsRef = useRef<string[]>([])
  // True only for a "Điền Từ Chưa Xong" dead-end retry-review session (words answered
  // incorrectly/left incomplete on a past Điền Từ submit) — distinct from reviewMode's
  // existing "already correctly completed" review, which reviewMode alone already
  // covers for all 3 modes. Always paired with reviewMode=true (same dead-end/no-chain
  // contract) and reset to false at the top of startTopic/startGroupReview, the only
  // other functions that load a fresh session.
  const [fillInUnknownReviewMode, setFillInUnknownReviewMode] = useState(false)
  // True only for a "Học Từ Không Biết" flashcard session — a dead-end draw from the
  // topic's flashcard-row unknown_word_ids. Always paired with reviewMode=true.
  const [unknownReviewMode, setUnknownReviewMode] = useState(false)
  // Whether this session should auto-chain forward (flashcard -> matching -> fill_in).
  // Only true when the user entered via "Flashcard"; direct "Nối Từ"/"Điền Từ" entry
  // only drills that single mode's own backlog.
  const [chainMode, setChainMode] = useState(false)
  // Which progress row is actively being advanced right now (changes as a chained
  // session moves from flashcard -> matching -> fill_in).
  const [currentStageMode, setCurrentStageMode] = useState<StudyMode>('flashcard')

  // Topic+mode picked but not started — shows the stage-size chooser.
  const [pendingTopicKey, setPendingTopicKey] = useState<string | null>(null)
  const [stageSizeChoice, setStageSizeChoice] = useState<number>(DEFAULT_STAGE_SIZE)
  const [customStageSize, setCustomStageSize] = useState('')
  const [stageSize, setStageSize] = useState(DEFAULT_STAGE_SIZE)

  const [step, setStep] = useState<'select' | 'flashcard' | 'matching' | 'fill_in' | 'complete'>('select')
  const [activeTopicKey, setActiveTopicKey] = useState<string | null>(null)
  const [stageWords, setStageWords] = useState<TopicWord[]>([])
  const [stageNumber, setStageNumber] = useState(1)
  const [totalStages, setTotalStages] = useState(1)
  const [topicFullyComplete, setTopicFullyComplete] = useState(false)

  const [flashIdx, setFlashIdx] = useState(0)
  const [isFlipped, setIsFlipped] = useState(false)

  const [matchingRound, setMatchingRound] = useState(0)
  const [matchingType, setMatchingType] = useState<'hanzi_pinyin' | 'hanzi_viet'>('hanzi_pinyin')
  const [roundVocabs, setRoundVocabs] = useState<TopicWord[]>([])

  // Cross-topic "Ôn Tập Nhóm Chủ Đề" — lets a student pick several topics at once and
  // review a random shuffle of words already learned via Flashcard across all of them,
  // in whichever of the 3 study modes they pick. Fully separate from the per-topic flow
  // above: it doesn't advance any Flashcard progress (Nối Từ/Điền Từ results are saved
  // per word's own topic via persistGroupResult), it just reuses reviewMode=true +
  // chainMode=false + the existing stageWords/flashIdx/matchingRound state and the same
  // Flashcard/MatchingExercise/FillInExercise rendering, with `activeTopicKey` set to a
  // sentinel ('__group__') so the existing reviewMode guards (`if (!activeTopicKey)
  // return`) stay satisfied without matching any real topic.
  const [groupPickMode, setGroupPickMode] = useState(false)
  const [selectedGroupTopics, setSelectedGroupTopics] = useState<string[]>([])
  const [groupModeModalOpen, setGroupModeModalOpen] = useState(false)
  const [groupMode, setGroupMode] = useState<StudyMode>('flashcard')
  const [groupAllWordsReviewMode, setGroupAllWordsReviewMode] = useState(false)
  const [groupSizeStep, setGroupSizeStep] = useState(false)
  const [groupStageSizeChoice, setGroupStageSizeChoice] = useState<number>(DEFAULT_STAGE_SIZE)
  const [groupCustomStageSize, setGroupCustomStageSize] = useState('')
  const [groupSessionActive, setGroupSessionActive] = useState(false)
  // wordId -> topic id for the current group session, so Nối Từ/Điền Từ results can
  // be saved back into each word's own topic progress rows (see persistGroupResult).
  const groupWordTopicRef = useRef<Record<string, string>>({})

  const progressAdvancedRef = useRef(false)

  // Live copy of the active topic's mode='fill_in' unknown_word_ids/unknown_resolved_count
  // — populated whenever a fill_in stage or fill-in-unknown-review session starts,
  // mutated and persisted on every Điền Từ submit (see handleFillInSubmit).
  const fillInUnknownIdsRef = useRef<string[]>([])
  const fillInUnknownResolvedRef = useRef<number>(0)
  const [fillInUnknownRemaining, setFillInUnknownRemaining] = useState(0)

  // Live copy of the active topic's mode='flashcard' unknown_word_ids/
  // unknown_resolved_count, mutated + persisted on every Biết/Không Biết tap.
  const unknownIdsRef = useRef<string[]>([])
  const unknownResolvedRef = useRef<number>(0)
  const [unknownRemaining, setUnknownRemaining] = useState(0)

  async function loadTopicInfos() {
    setLoading(true)
    try {
      const { data: { user } } = await supabase.auth.getUser()
      if (!user) return

      await ensureProfile(supabase)
      setCurrentUserId(user.id)

      const { data: topics } = await supabase
        .from('custom_topics')
        .select('id, name, created_at, created_by')
        .order('created_at', { ascending: false })

      const topicIds = (topics || []).map((t) => t.id as string)
      const rows = topicIds.length
        ? await fetchAllRows<{ topic_id: string }>((from, to) =>
            supabase.from('custom_topic_words').select('topic_id').in('topic_id', topicIds).range(from, to)
          )
        : []
      const counts: Record<string, { total: number; label: string; icon: string; createdAt: string; createdBy: string | null }> = {}
      for (const t of topics || []) {
        counts[t.id] = { total: 0, label: t.name, icon: TOPIC_ICON, createdAt: t.created_at, createdBy: t.created_by }
      }
      for (const r of rows) if (counts[r.topic_id]) counts[r.topic_id].total++

      const { data: progressRows } = await supabase
        .from('custom_topic_progress')
        .select('topic_id, mode, current_index, unknown_word_ids, unknown_resolved_count')
        .eq('user_id', user.id)

      const progressByTopicMode: Record<string, Record<string, number>> = {}
      const fillInUnknownByTopic: Record<string, { count: number; resolved: number }> = {}
      const unknownByTopic: Record<string, { count: number; resolved: number }> = {}
      for (const p of progressRows || []) {
        if (!progressByTopicMode[p.topic_id]) progressByTopicMode[p.topic_id] = {}
        progressByTopicMode[p.topic_id][p.mode] = p.current_index
        if (p.mode === 'flashcard') {
          unknownByTopic[p.topic_id] = {
            count: (p.unknown_word_ids || []).length,
            resolved: p.unknown_resolved_count || 0,
          }
        }
        if (p.mode === 'fill_in') {
          fillInUnknownByTopic[p.topic_id] = {
            count: (p.unknown_word_ids || []).length,
            resolved: p.unknown_resolved_count || 0,
          }
        }
      }

      const topicKeys = topicIds
      setTopicInfos(
        topicKeys.map((topicKey) => {
          const total = counts[topicKey].total
          const learnedFlashcard = Math.min(progressByTopicMode[topicKey]?.['flashcard'] || 0, total)
          const unknownCount = Math.min(unknownByTopic[topicKey]?.count || 0, learnedFlashcard)
          const unknownResolvedCount = unknownByTopic[topicKey]?.resolved || 0
          const knownFlashcard = learnedFlashcard - unknownCount
          const learnedMatching = Math.min(progressByTopicMode[topicKey]?.['matching'] || 0, knownFlashcard)
          const learnedFillIn = Math.min(progressByTopicMode[topicKey]?.['fill_in'] || 0, learnedFlashcard)
          const learnedMatchingAllWords = Math.min(progressByTopicMode[topicKey]?.['matching_all_words'] || 0, total)
          const learnedFillInAllWords = Math.min(progressByTopicMode[topicKey]?.['fill_in_all_words'] || 0, total)
          const fillInUnknownCount = Math.min(fillInUnknownByTopic[topicKey]?.count || 0, learnedFillIn)
          const fillInUnknownResolvedCount = fillInUnknownByTopic[topicKey]?.resolved || 0
          return {
            topicKey,
            total,
            label: counts[topicKey].label,
            icon: counts[topicKey].icon,
            createdAt: counts[topicKey].createdAt,
            createdBy: counts[topicKey].createdBy,
            learnedFlashcard,
            knownFlashcard,
            unknownCount,
            unknownResolvedCount,
            learnedMatching,
            learnedFillIn,
            learnedMatchingAllWords,
            learnedFillInAllWords,
            fillInUnknownCount,
            fillInUnknownResolvedCount,
          }
        })
      )
    } catch (err) {
      console.error('Lỗi khi tải danh sách chủ đề:', err)
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    loadTopicInfos()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  async function loadTableForTopic(topicKey: string) {
    setTableLoading(true)
    setTableWords([])
    try {
      const data = await fetchAllRows<TopicTableWord>((from, to) =>
        supabase
          .from('custom_topic_words')
          .select('id, hanzi, pinyin, vietnamese, note, example_hanzi, example_pinyin, example_vietnamese')
          .eq('topic_id', topicKey)
          .order('order_index', { ascending: true })
          .order('id', { ascending: true })
          .range(from, to)
      )
      setTableWords(data)
    } catch (err) {
      console.error('Lỗi khi tải từ vựng:', err)
    } finally {
      setTableLoading(false)
    }
  }

  const openTopicDetail = (topicKey: string) => {
    setModeSelectTopicKey(topicKey)
    setTableSearch('')
    setTablePage(1)
    setRenaming(false)
    loadTableForTopic(topicKey)
  }

  async function handleImport() {
    if (!importFile) return
    setImporting(true)
    setImportMessage(null)
    try {
      const formData = new FormData()
      formData.append('file', importFile)
      formData.append('name', importName.trim() || defaultTopicName())
      const res = await fetch('/api/custom-topics/import', { method: 'POST', body: formData })
      const json = await res.json()
      if (!res.ok) {
        setImportMessage({ type: 'error', text: json.error || 'Import thất bại' })
        return
      }
      const skippedText = json.skipped?.length
        ? ` (bỏ qua ${json.skipped.length} dòng thiếu nghĩa: ${json.skipped.join(', ')})`
        : ''
      setImportMessage({ type: 'success', text: `Đã tạo chủ đề "${json.topic.name}" với ${json.importedCount} từ${skippedText}.` })
      setImportFile(null)
      await loadTopicInfos()
    } catch (err) {
      setImportMessage({ type: 'error', text: err instanceof Error ? err.message : 'Import thất bại' })
    } finally {
      setImporting(false)
    }
  }

  const openImportModal = () => {
    setImportName(defaultTopicName())
    setImportFile(null)
    setImportMessage(null)
    setImportOpen(true)
  }

  async function handleRenameTopic(topicKey: string) {
    const name = renameValue.trim()
    if (!name) return
    const { error } = await supabase.from('custom_topics').update({ name }).eq('id', topicKey)
    if (error) {
      alert(`Không đổi được tên: ${error.message}`)
      return
    }
    setTopicInfos((prev) => prev.map((t) => (t.topicKey === topicKey ? { ...t, label: name } : t)))
    setRenaming(false)
  }

  // Words and progress rows go with it (ON DELETE CASCADE, migration 0024).
  async function handleDeleteTopic(topicKey: string, label: string) {
    if (!confirm(`Xoá chủ đề "${label}" cùng toàn bộ từ vựng và tiến độ học của mọi người? Không thể hoàn tác.`)) return
    const { error } = await supabase.from('custom_topics').delete().eq('id', topicKey)
    if (error) {
      alert(`Không xoá được chủ đề: ${error.message}`)
      return
    }
    setModeSelectTopicKey(null)
    setSelectedGroupTopics((prev) => prev.filter((k) => k !== topicKey))
    setTopicInfos((prev) => prev.filter((t) => t.topicKey !== topicKey))
  }

  async function fetchProgressRow(userId: string, topicKey: string, mode: string): Promise<ProgressRow | null> {
    const { data } = await supabase
      .from('custom_topic_progress')
      .select('word_order, current_index, unknown_word_ids')
      .eq('user_id', userId)
      .eq('topic_id', topicKey)
      .eq('mode', mode)
      .maybeSingle()
    return data
  }

  // Populates unknownIdsRef/unknownResolvedRef/unknownRemaining from the topic's
  // mode='flashcard' row — called whenever any flashcard session starts.
  async function loadFlashcardUnknownState(userId: string, topicKey: string) {
    const { data } = await supabase
      .from('custom_topic_progress')
      .select('unknown_word_ids, unknown_resolved_count')
      .eq('user_id', userId)
      .eq('topic_id', topicKey)
      .eq('mode', 'flashcard')
      .maybeSingle()
    unknownIdsRef.current = data?.unknown_word_ids || []
    unknownResolvedRef.current = data?.unknown_resolved_count || 0
    setUnknownRemaining(unknownIdsRef.current.length)
  }

  // Populates fillInUnknownIdsRef/fillInUnknownResolvedRef/fillInUnknownRemaining from
  // the topic's mode='fill_in' row — called whenever a fill_in session (normal, review,
  // or retry-review) starts, so handleFillInSubmit always has the live pool to merge into.
  async function loadFillInUnknownState(userId: string, topicKey: string) {
    const { data } = await supabase
      .from('custom_topic_progress')
      .select('unknown_word_ids, unknown_resolved_count')
      .eq('user_id', userId)
      .eq('topic_id', topicKey)
      .eq('mode', 'fill_in')
      .maybeSingle()
    fillInUnknownIdsRef.current = data?.unknown_word_ids || []
    fillInUnknownResolvedRef.current = data?.unknown_resolved_count || 0
    setFillInUnknownRemaining(fillInUnknownIdsRef.current.length)
  }

  async function startTopic(topicKey: string, mode: StudyMode, size: number, isReview: boolean = false, isUnknownReview: boolean = false, isAllWordsReview: boolean = false) {
    setLoading(true)
    setStageSize(size)
    setActiveTopicKey(topicKey)
    setActiveMode(mode)
    setReviewMode(isReview || isUnknownReview || isAllWordsReview)
    setAllWordsReviewMode(isAllWordsReview)
    setUnknownReviewMode(isUnknownReview)
    setFillInUnknownReviewMode(false)
    setChainMode(!isReview && !isUnknownReview && mode === 'flashcard')
    try {
      const { data: { user } } = await supabase.auth.getUser()
      if (!user) return
      if (mode === 'fill_in' && !isAllWordsReview) await loadFillInUnknownState(user.id, topicKey)
      if (mode === 'flashcard') await loadFlashcardUnknownState(user.id, topicKey)

      if (isAllWordsReview) {
        const allWords = await fetchAllRows<{ id: string }>((from, to) =>
          supabase
            .from('custom_topic_words')
            .select('id')
            .eq('topic_id', topicKey)
            .order('order_index', { ascending: true })
            .range(from, to)
        )
        const allIds = allWords.map((w) => w.id)
        if (allIds.length === 0) { setLoading(false); return }
        allWordsReviewIdsRef.current = allIds
        await loadStage(topicKey, mode, shuffleArray(allIds), 0, allIds.length, size)
      } else if (isReview || isUnknownReview) {
        const progress = await fetchProgressRow(user.id, topicKey, mode)
        const learnedIds = isUnknownReview ? (progress?.unknown_word_ids || []) : getLearnedIds(progress)
        if (learnedIds.length === 0) { setLoading(false); return }
        // Flashcard reviews keep the topic's sheet order (word_order is order_index-
        // sorted); Matching/Điền Từ reviews stay reshuffled.
        let drawOrder: string[]
        if (mode === 'flashcard') {
          const pos = new Map((progress?.word_order || []).map((id, i) => [id, i]))
          drawOrder = [...learnedIds].sort((a, b) => (pos.get(a) ?? 1e9) - (pos.get(b) ?? 1e9))
        } else {
          drawOrder = shuffleArray(learnedIds)
        }
        await loadStage(topicKey, mode, drawOrder, 0, learnedIds.length, size)
      } else if (mode === 'flashcard') {
        const allWords = await fetchAllRows<{ id: string }>((from, to) =>
          supabase
            .from('custom_topic_words')
            .select('id')
            .eq('topic_id', topicKey)
            .order('order_index', { ascending: true })
            .range(from, to)
        )
        const allIds = allWords.map((w) => w.id)
        if (allIds.length === 0) { setLoading(false); return }

        let progress = await fetchProgressRow(user.id, topicKey, 'flashcard')
        const idsMatch =
          progress && progress.word_order.length === allIds.length &&
          new Set(progress.word_order).size === new Set(allIds).size &&
          [...new Set(progress.word_order)].every((id) => allIds.includes(id))

        // Flashcard follows the sheet's order (order_index), never shuffled. A row whose
        // stored order differs (created before this rule, or words changed) is reset to
        // start from word 1 — same self-healing reset /textbook uses.
        const orderMatches = progress ? progress.word_order.every((id, i) => id === allIds[i]) : false
        if (!progress || !idsMatch || !orderMatches) {
          const { data: upserted } = await supabase
            .from('custom_topic_progress')
            .upsert(
              { user_id: user.id, topic_id: topicKey, mode: 'flashcard', word_order: allIds, current_index: 0, unknown_word_ids: [], unknown_resolved_count: 0, updated_at: new Date().toISOString() },
              { onConflict: 'user_id,topic_id,mode' }
            )
            .select('word_order, current_index, unknown_word_ids')
            .single()
          progress = upserted
          unknownIdsRef.current = []
          unknownResolvedRef.current = 0
          setUnknownRemaining(0)
          setTopicInfos((prev) =>
            prev.map((t) =>
              t.topicKey === topicKey
                ? { ...t, learnedFlashcard: 0, knownFlashcard: 0, unknownCount: 0, unknownResolvedCount: 0 }
                : t
            )
          )
        }
        if (!progress) { setLoading(false); return }
        await loadStage(topicKey, 'flashcard', progress.word_order, progress.current_index, allIds.length, size)
      } else {
        // Matching and Fill-in both draw independently from words already learned via
        // Flashcard — Fill-in is not gated behind completing Matching first. Matching
        // excludes words still flagged "Không Biết" (see getModePoolIds).
        const parentProgress = await fetchProgressRow(user.id, topicKey, 'flashcard')
        const learnedIds = getModePoolIds(parentProgress, mode)
        if (learnedIds.length === 0) { setLoading(false); return }

        const thisProgress = await fetchProgressRow(user.id, topicKey, mode)
        let newWordOrder: string[]
        let newCurrentIndex: number
        if (thisProgress) {
          const completedIds = thisProgress.word_order.slice(0, thisProgress.current_index).filter((id) => learnedIds.includes(id))
          const remainingLearnedIds = learnedIds.filter((id) => !completedIds.includes(id))
          newWordOrder = [...completedIds, ...shuffleArray(remainingLearnedIds)]
          newCurrentIndex = completedIds.length
        } else {
          newWordOrder = shuffleArray(learnedIds)
          newCurrentIndex = 0
        }

        const { data: upserted } = await supabase
          .from('custom_topic_progress')
          .upsert(
            { user_id: user.id, topic_id: topicKey, mode, word_order: newWordOrder, current_index: newCurrentIndex, updated_at: new Date().toISOString() },
            { onConflict: 'user_id,topic_id,mode' }
          )
          .select('word_order, current_index')
          .single()
        if (!upserted) { setLoading(false); return }
        await loadStage(topicKey, mode, upserted.word_order, upserted.current_index, learnedIds.length, size)
      }
    } catch (err) {
      console.error('Lỗi khi bắt đầu học chủ đề:', err)
    } finally {
      setLoading(false)
    }
  }

  async function loadStage(topicKey: string, mode: StudyMode, wordOrder: string[], currentIndex: number, total: number, size: number) {
    const stageIds = wordOrder.slice(currentIndex, currentIndex + size)

    if (stageIds.length === 0) {
      setTopicFullyComplete(true)
      setStep('complete')
      return
    }

    const { data: wordsData } = await supabase
      .from('custom_topic_words')
      .select('id, hanzi, pinyin, vietnamese, example_hanzi, example_pinyin, example_vietnamese')
      .in('id', stageIds)

    const byId: Record<string, TopicWord> = {}
    for (const w of wordsData || []) byId[w.id] = w
    const rawOrdered = stageIds.map((id) => byId[id]).filter(Boolean)
    const ordered = mode === 'flashcard' ? rawOrdered : shuffleArray(rawOrdered)

    setStageWords(ordered)
    setStageNumber(Math.floor(currentIndex / size) + 1)
    setTotalStages(Math.ceil(total / size))
    setTopicFullyComplete(false)
    setFlashIdx(0)
    setIsFlipped(false)
    setCurrentStageMode(mode)
    if (mode === 'matching') {
      // Reset round state from the freshly-fetched `ordered` array, not the
      // `stageWords` state (still stale here — setStageWords above hasn't committed
      // yet) and not via prepareMatchingRound (reads that same stale `stageWords`
      // closure). Without this, any entry into Matching that goes through loadStage
      // directly — i.e. anything other than the Flashcard->Matching chain transition,
      // which sets this up manually in finishFlashcardStage — left `roundVocabs` at
      // its last value (empty on a fresh session), rendering MatchingExercise with no
      // cards at all.
      setMatchingRound(0)
      setMatchingType('hanzi_pinyin')
      setRoundVocabs(ordered.slice(0, ITEMS_PER_ROUND))
    }
    progressAdvancedRef.current = false
    setStep(mode)
  }

  // Dead-end reshuffle draw straight from the topic's fill_in unknown_word_ids pool —
  // same "review, no persistence to word_order/current_index" contract as the
  // isReview branch of startTopic above, but sourced from words answered incorrectly/
  // left incomplete rather than from already-correctly-completed ones.
  async function startFillInUnknownReview(topicKey: string, size: number) {
    setLoading(true)
    setStageSize(size)
    setActiveTopicKey(topicKey)
    setActiveMode('fill_in')
    setReviewMode(true)
    setAllWordsReviewMode(false)
    setFillInUnknownReviewMode(true)
    setChainMode(false)
    try {
      const { data: { user } } = await supabase.auth.getUser()
      if (!user) return
      await loadFillInUnknownState(user.id, topicKey)

      const unknownIds = fillInUnknownIdsRef.current
      if (unknownIds.length === 0) { setLoading(false); return }

      const batch = shuffleArray(unknownIds).slice(0, size)
      const { data: wordsData } = await supabase
        .from('custom_topic_words')
        .select('id, hanzi, pinyin, vietnamese, example_hanzi, example_pinyin, example_vietnamese')
        .in('id', batch)

      const byId: Record<string, TopicWord> = {}
      for (const w of wordsData || []) byId[w.id] = w
      const ordered = shuffleArray(batch.map((id) => byId[id]).filter(Boolean))

      setStageWords(ordered)
      setStageNumber(1)
      setTotalStages(1)
      setTopicFullyComplete(false)
      setCurrentStageMode('fill_in')
      progressAdvancedRef.current = false
      setStep('fill_in')
    } catch (err) {
      console.error('Lỗi khi bắt đầu ôn tập điền từ chưa xong:', err)
    } finally {
      setLoading(false)
    }
  }

  // `doneIds` (Matching/Điền Từ only): the words actually completed this session —
  // every stage word for Matching, only the correctly-filled ones for Điền Từ.
  const persistProgressAdvance = async (mode: StudyMode, topicKey: string, count: number, doneIds?: string[], allWordsPoolIds?: string[]): Promise<boolean> => {
    try {
      const { data: { user } } = await supabase.auth.getUser()
      if (!user) return false

      const progressMode = allWordsPoolIds ? `${mode}_all_words` : mode
      const progress = await fetchProgressRow(user.id, topicKey, progressMode)

      let finalIndex = 0
      let finalOrderLength = 0

      if (mode === 'flashcard') {
        if (!progress) {
          const allWords = await fetchAllRows<{ id: string }>((from, to) =>
            supabase
              .from('custom_topic_words')
              .select('id')
              .eq('topic_id', topicKey)
              .order('order_index', { ascending: true })
              .range(from, to)
          )
          const wordOrder = allWords.map((w) => w.id)
          const { data: upserted } = await supabase
            .from('custom_topic_progress')
            .upsert(
              { user_id: user.id, topic_id: topicKey, mode: 'flashcard', word_order: wordOrder, current_index: count, updated_at: new Date().toISOString() },
              { onConflict: 'user_id,topic_id,mode' }
            )
            .select('word_order, current_index')
            .single()

          if (upserted) {
            finalIndex = upserted.current_index
            finalOrderLength = upserted.word_order.length
          }
        } else {
          const newIndex = Math.min(progress.current_index + count, progress.word_order.length)
          await supabase
            .from('custom_topic_progress')
            .update({ current_index: newIndex, updated_at: new Date().toISOString() })
            .eq('user_id', user.id)
            .eq('topic_id', topicKey)
            .eq('mode', mode)

          finalIndex = newIndex
          finalOrderLength = progress.word_order.length
        }
      } else {
        // Matching/fill_in: reconcile word_order against the live flashcard pool + this
        // stage's own word ids instead of capping current_index+count at whatever
        // word_order already held — a 2nd+ Flashcard->Nối Từ->Điền Từ chain batch's
        // words are never in an older, already-consumed row (same fix as /textbook,
        // see KNOWLEDGE.md "progress silently not saved on the 2nd+ chain batch").
        const parentProgress = allWordsPoolIds ? null : await fetchProgressRow(user.id, topicKey, 'flashcard')
        const poolIds = allWordsPoolIds ?? getModePoolIds(parentProgress, mode)
        const { wordOrder, currentIndex } = mergeCompletedWordOrder(
          progress,
          poolIds,
          doneIds ?? stageWords.map((w) => w.id)
        )

        const { data: upserted } = await supabase
          .from('custom_topic_progress')
          .upsert(
            { user_id: user.id, topic_id: topicKey, mode: progressMode, word_order: wordOrder, current_index: currentIndex, updated_at: new Date().toISOString() },
            { onConflict: 'user_id,topic_id,mode' }
          )
          .select('word_order, current_index')
          .single()

        if (upserted) {
          finalIndex = upserted.current_index
          finalOrderLength = upserted.word_order.length
        }
      }

      setTopicInfos((prev) =>
        prev.map((t) => {
          if (t.topicKey !== topicKey) return t
          if (mode === 'flashcard') return { ...t, learnedFlashcard: finalIndex, knownFlashcard: finalIndex - t.unknownCount }
          if (allWordsPoolIds && mode === 'matching') return { ...t, learnedMatchingAllWords: finalIndex }
          if (allWordsPoolIds && mode === 'fill_in') return { ...t, learnedFillInAllWords: finalIndex }
          if (mode === 'matching') return { ...t, learnedMatching: finalIndex }
          return { ...t, learnedFillIn: finalIndex }
        })
      )

      return finalIndex >= finalOrderLength
    } catch (err) {
      console.error('Lỗi khi lưu tiến độ:', err)
      return false
    }
  }

  // Persists the live unknownIdsRef/unknownResolvedRef to the topic's flashcard row
  // immediately — each Biết/Không Biết tap is a discrete save.
  const persistUnknownState = async (topicKey: string, newIds: string[], newResolved: number) => {
    try {
      const { data: { user } } = await supabase.auth.getUser()
      if (!user) return
      await supabase
        .from('custom_topic_progress')
        .update({ unknown_word_ids: newIds, unknown_resolved_count: newResolved, updated_at: new Date().toISOString() })
        .eq('user_id', user.id)
        .eq('topic_id', topicKey)
        .eq('mode', 'flashcard')

      setTopicInfos((prev) =>
        prev.map((t) =>
          t.topicKey === topicKey
            ? { ...t, unknownCount: newIds.length, unknownResolvedCount: newResolved, knownFlashcard: t.learnedFlashcard - newIds.length }
            : t
        )
      )
    } catch (err) {
      console.error('Lỗi khi lưu trạng thái từ chưa biết:', err)
    }
  }

  const advanceFlash = () => {
    setIsFlipped(false)
    if (flashIdx < stageWords.length - 1) {
      setFlashIdx(flashIdx + 1)
    } else {
      finishFlashcardStage()
    }
  }

  // Group sessions mix several topics under the '__group__' sentinel, so there's no
  // single progress row to write Biết/Không Biết into — they just advance there.
  const canTrackUnknown = !!activeTopicKey && !groupSessionActive

  const handleMarkKnown = () => {
    const word = stageWords[flashIdx]
    if (canTrackUnknown && word && unknownIdsRef.current.includes(word.id)) {
      unknownIdsRef.current = unknownIdsRef.current.filter((id) => id !== word.id)
      unknownResolvedRef.current += 1
      setUnknownRemaining(unknownIdsRef.current.length)
      persistUnknownState(activeTopicKey!, unknownIdsRef.current, unknownResolvedRef.current)
    }
    advanceFlash()
  }

  const handleMarkUnknown = () => {
    const word = stageWords[flashIdx]
    if (canTrackUnknown && word && !unknownReviewMode && !unknownIdsRef.current.includes(word.id)) {
      unknownIdsRef.current = [...unknownIdsRef.current, word.id]
      setUnknownRemaining(unknownIdsRef.current.length)
      persistUnknownState(activeTopicKey!, unknownIdsRef.current, unknownResolvedRef.current)
    }
    advanceFlash()
  }

  const finishFlashcardStage = async () => {
    if (progressAdvancedRef.current || !activeTopicKey) return
    progressAdvancedRef.current = true
    if (reviewMode) {
      setTopicFullyComplete(false)
      setStep('complete')
      progressAdvancedRef.current = false
      return
    }
    await persistProgressAdvance('flashcard', activeTopicKey, stageWords.length)
    // Words just marked "Không Biết" skip the chained Nối Từ/Điền Từ for this batch.
    const knownWords = stageWords.filter((w) => !unknownIdsRef.current.includes(w.id))
    if (knownWords.length === 0) {
      setTopicFullyComplete(false)
      setStep('complete')
    } else {
      setStageWords(knownWords)
      setMatchingRound(0)
      setMatchingType('hanzi_pinyin')
      setRoundVocabs(knownWords.slice(0, ITEMS_PER_ROUND))
      setCurrentStageMode('matching')
      setStep('matching')
    }
    progressAdvancedRef.current = false
  }

  const handleFlashPrev = () => {
    setIsFlipped(false)
    if (flashIdx > 0) setFlashIdx(flashIdx - 1)
  }

  const prepareMatchingRound = (roundIndex: number) => {
    const start = roundIndex * ITEMS_PER_ROUND
    const end = Math.min(start + ITEMS_PER_ROUND, stageWords.length)
    setRoundVocabs(stageWords.slice(start, end))
  }

  const handleMatchingRoundComplete = async () => {
    const totalRounds = Math.ceil(stageWords.length / ITEMS_PER_ROUND)
    confetti({ particleCount: 50, spread: 60, origin: { y: 0.7 } })

    if (matchingRound < totalRounds - 1) {
      const nextRound = matchingRound + 1
      setMatchingRound(nextRound)
      prepareMatchingRound(nextRound)
      return
    }

    if (matchingType === 'hanzi_pinyin') {
      setMatchingType('hanzi_viet')
      setMatchingRound(0)
      prepareMatchingRound(0)
      return
    }

    if (!activeTopicKey || progressAdvancedRef.current) return
    progressAdvancedRef.current = true

    if (reviewMode) {
      if (groupSessionActive) {
        try {
          await persistGroupResult('matching', stageWords.map((w) => w.id), [], allWordsReviewMode)
        } catch (err) {
          console.error('Lỗi khi lưu tiến độ ôn tập nhóm:', err)
        }
      } else if (allWordsReviewMode) {
        await persistProgressAdvance('matching', activeTopicKey, 0, stageWords.map((w) => w.id), allWordsReviewIdsRef.current)
      }
      setTopicFullyComplete(false)
      setStep('complete')
      progressAdvancedRef.current = false
      return
    }

    const fullyComplete = await persistProgressAdvance('matching', activeTopicKey, stageWords.length)

    if (chainMode) {
      const { data: { user } } = await supabase.auth.getUser()
      if (user) await loadFillInUnknownState(user.id, activeTopicKey)
      setCurrentStageMode('fill_in')
      setStep('fill_in')
      progressAdvancedRef.current = false
    } else {
      setTopicFullyComplete(fullyComplete)
      setStep('complete')
      if (fullyComplete) triggerGrandConfetti()
    }
  }

  // Persists this submit's per-word correctness into the topic's fill_in
  // unknown_word_ids pool (migration 0021) — resolving words that were previously
  // "chưa xong" and got right this time, queuing newly-wrong/unfinished ones. Runs
  // for every fill_in submit (normal, "already learned" review, or retry-review):
  // safe to call unconditionally since re-adding an id already in the pool is a no-op.
  const persistFillInUnknownState = async (topicKey: string, newIds: string[], newResolved: number) => {
    try {
      const { data: { user } } = await supabase.auth.getUser()
      if (!user) return
      await supabase
        .from('custom_topic_progress')
        .update({ unknown_word_ids: newIds, unknown_resolved_count: newResolved, updated_at: new Date().toISOString() })
        .eq('user_id', user.id)
        .eq('topic_id', topicKey)
        .eq('mode', 'fill_in')

      setTopicInfos((prev) =>
        prev.map((t) =>
          t.topicKey === topicKey
            ? { ...t, fillInUnknownCount: newIds.length, fillInUnknownResolvedCount: newResolved }
            : t
        )
      )
    } catch (err) {
      console.error('Lỗi khi lưu trạng thái điền từ chưa xong:', err)
    }
  }

  // Group sessions span several topics: split this session's results by each word's
  // own topic and save them into that topic's matching/fill_in progress (+ the fill_in
  // "Điền Từ Chưa Xong" pool), exactly like a single-topic session would.
  const persistGroupResult = async (mode: 'matching' | 'fill_in', correctIds: string[], incorrectIds: string[], allWordsPool = false) => {
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) return
    const wordTopic = groupWordTopicRef.current
    const topics = [...new Set([...correctIds, ...incorrectIds].map((id) => wordTopic[id]).filter(Boolean))]
    for (const topicKey of topics) {
      const correct = correctIds.filter((id) => wordTopic[id] === topicKey)
      const incorrect = incorrectIds.filter((id) => wordTopic[id] === topicKey)
      // Upserts the row (creating it if needed) before the unknown-pool update below.
      const allWordsPoolIds = allWordsPool && correct.length > 0
        ? (await fetchAllRows<{ id: string }>((from, to) =>
            supabase
              .from('custom_topic_words')
              .select('id')
              .eq('topic_id', topicKey)
              .range(from, to)
          )).map((w) => w.id)
        : undefined
      if (correct.length > 0) await persistProgressAdvance(mode, topicKey, 0, correct, allWordsPoolIds)
      if (mode !== 'fill_in' || allWordsPool) continue

      const { data: row } = await supabase
        .from('custom_topic_progress')
        .select('unknown_word_ids, unknown_resolved_count')
        .eq('user_id', user.id)
        .eq('topic_id', topicKey)
        .eq('mode', 'fill_in')
        .maybeSingle()
      let ids: string[] = row?.unknown_word_ids || []
      let resolved = row?.unknown_resolved_count || 0
      for (const id of correct) {
        if (ids.includes(id)) {
          ids = ids.filter((x) => x !== id)
          resolved += 1
        }
      }
      for (const id of incorrect) {
        if (!ids.includes(id)) ids = [...ids, id]
      }
      await persistFillInUnknownState(topicKey, ids, resolved)
    }
  }

  const handleFillInSubmit = async (result: FillInResult) => {
    if (!activeTopicKey) return

    if (groupSessionActive) {
      if (progressAdvancedRef.current) return
      progressAdvancedRef.current = true
      try {
        await persistGroupResult('fill_in', result.correctIds, result.incorrectIds, allWordsReviewMode)
      } catch (err) {
        console.error('Lỗi khi lưu tiến độ ôn tập nhóm:', err)
      }
      setTopicFullyComplete(false)
      setStep('complete')
      progressAdvancedRef.current = false
      return
    }

    if (allWordsReviewMode) {
      if (progressAdvancedRef.current) return
      progressAdvancedRef.current = true
      const fullyComplete = result.correctIds.length > 0
        ? await persistProgressAdvance('fill_in', activeTopicKey, 0, result.correctIds, allWordsReviewIdsRef.current)
        : false
      setTopicFullyComplete(fullyComplete)
      setStep('complete')
      progressAdvancedRef.current = false
      return
    }

    let ids = fillInUnknownIdsRef.current
    let resolved = fillInUnknownResolvedRef.current
    for (const id of result.correctIds) {
      if (ids.includes(id)) {
        ids = ids.filter((x) => x !== id)
        resolved += 1
      }
    }
    for (const id of result.incorrectIds) {
      if (!ids.includes(id)) ids = [...ids, id]
    }
    fillInUnknownIdsRef.current = ids
    fillInUnknownResolvedRef.current = resolved
    setFillInUnknownRemaining(ids.length)
    await persistFillInUnknownState(activeTopicKey, ids, resolved)

    if (progressAdvancedRef.current) return
    progressAdvancedRef.current = true

    if (reviewMode) {
      // Review sessions don't advance stages, but a word filled in correctly here
      // (e.g. an "Điền Từ Chưa Xong" retry) still counts as learned in Điền Từ.
      // Group sessions have no single topic row to write to.
      if (!groupSessionActive && result.correctIds.length > 0) {
        await persistProgressAdvance('fill_in', activeTopicKey, 0, result.correctIds)
      }
      setTopicFullyComplete(false)
      setStep('complete')
      progressAdvancedRef.current = false
      return
    }

    // Only correctly-filled words count as learned; wrong/unanswered ones stay in the
    // remaining pool (and the "Điền Từ Chưa Xong" pool) until answered right.
    const fullyComplete = await persistProgressAdvance('fill_in', activeTopicKey, stageWords.length, result.correctIds)
    setTopicFullyComplete(fullyComplete)
    setStep('complete')
    if (fullyComplete) triggerGrandConfetti()
  }

  const continueNextStage = async () => {
    if (!activeTopicKey) return
    setLoading(true)
    try {
      const { data: { user } } = await supabase.auth.getUser()
      if (!user) return

      if (activeMode !== 'flashcard') {
        const parentProgress = await fetchProgressRow(user.id, activeTopicKey, 'flashcard')
        const learnedIds = getModePoolIds(parentProgress, activeMode)
        const thisProgress = await fetchProgressRow(user.id, activeTopicKey, activeMode)

        if (thisProgress) {
          const completedIds = thisProgress.word_order.slice(0, thisProgress.current_index).filter((id) => learnedIds.includes(id))
          const remainingLearnedIds = learnedIds.filter((id) => !completedIds.includes(id))
          const newWordOrder = [...completedIds, ...shuffleArray(remainingLearnedIds)]
          const newCurrentIndex = completedIds.length

          const { data: upserted } = await supabase
            .from('custom_topic_progress')
            .update({ word_order: newWordOrder, current_index: newCurrentIndex, updated_at: new Date().toISOString() })
            .eq('user_id', user.id)
            .eq('topic_id', activeTopicKey)
            .eq('mode', activeMode)
            .select('word_order, current_index')
            .single()

          if (upserted) {
            await loadStage(activeTopicKey, activeMode, upserted.word_order, upserted.current_index, learnedIds.length, stageSize)
            return
          }
        }
      }

      if (activeMode === 'flashcard') await loadFlashcardUnknownState(user.id, activeTopicKey)
      const { data: progress } = await supabase
        .from('custom_topic_progress')
        .select('word_order, current_index')
        .eq('user_id', user.id)
        .eq('topic_id', activeTopicKey)
        .eq('mode', activeMode)
        .single()
      if (!progress) return
      await loadStage(activeTopicKey, activeMode, progress.word_order, progress.current_index, progress.word_order.length, stageSize)
    } finally {
      setLoading(false)
    }
  }

  const restartMode = async (topicKey: string, mode: StudyMode) => {
    setLoading(true)
    try {
      const { data: { user } } = await supabase.auth.getUser()
      if (!user) return

      let wordOrder: string[] = []
      if (mode === 'flashcard') {
        const allWords = await fetchAllRows<{ id: string }>((from, to) =>
          supabase.from('custom_topic_words').select('id').eq('topic_id', topicKey).order('order_index', { ascending: true }).range(from, to)
        )
        wordOrder = allWords.map((w) => w.id)
      } else {
        const parentProgress = await fetchProgressRow(user.id, topicKey, 'flashcard')
        wordOrder = shuffleArray(getModePoolIds(parentProgress, mode))
      }

      await supabase
        .from('custom_topic_progress')
        .upsert(
          {
            user_id: user.id,
            topic_id: topicKey,
            mode,
            word_order: wordOrder,
            current_index: 0,
            ...(mode === 'fill_in' || mode === 'flashcard' ? { unknown_word_ids: [], unknown_resolved_count: 0 } : {}),
            updated_at: new Date().toISOString(),
          },
          { onConflict: 'user_id,topic_id,mode' }
        )

      if (mode === 'flashcard') {
        unknownIdsRef.current = []
        unknownResolvedRef.current = 0
        setUnknownRemaining(0)
      }
      if (mode === 'fill_in') {
        fillInUnknownIdsRef.current = []
        fillInUnknownResolvedRef.current = 0
        setFillInUnknownRemaining(0)
      }

      setTopicInfos((prev) =>
        prev.map((t) => {
          if (t.topicKey !== topicKey) return t
          if (mode === 'flashcard') return { ...t, learnedFlashcard: 0, knownFlashcard: 0, unknownCount: 0, unknownResolvedCount: 0, learnedMatching: 0, learnedFillIn: 0 }
          if (mode === 'matching') return { ...t, learnedMatching: 0 }
          return { ...t, learnedFillIn: 0, fillInUnknownCount: 0, fillInUnknownResolvedCount: 0 }
        })
      )
      setStep('select')
      setActiveTopicKey(null)
      setPendingTopicKey(null)
    } finally {
      setLoading(false)
    }
  }

  async function startGroupReview(size: number) {
    setLoading(true)
    setGroupSizeStep(false)
    setFillInUnknownReviewMode(false)
    setUnknownReviewMode(false)
    setAllWordsReviewMode(groupAllWordsReviewMode)
    try {
      const { data: { user } } = await supabase.auth.getUser()
      if (!user) return

      const topicsForSession = selectedGroupTopics
      const modeForSession = groupMode

      const allReviewIds = groupAllWordsReviewMode
        ? (await Promise.all(topicsForSession.map((topicKey) =>
            fetchAllRows<{ id: string }>((from, to) =>
              supabase
                .from('custom_topic_words')
                .select('id')
                .eq('topic_id', topicKey)
                .range(from, to)
            )
          ))).flat().map((word) => word.id)
        : (await Promise.all(topicsForSession.map(async (topicKey) =>
            getLearnedIds(await fetchProgressRow(user.id, topicKey, 'flashcard'))
          ))).flat()
      if (allReviewIds.length === 0) { setLoading(false); return }

      const pickedIds = shuffleArray(allReviewIds).slice(0, size)
      const { data: wordsData } = await supabase
        .from('custom_topic_words')
        .select('id, topic_id, hanzi, pinyin, vietnamese, example_hanzi, example_pinyin, example_vietnamese')
        .in('id', pickedIds)

      const byId: Record<string, TopicWord> = {}
      const wordTopic: Record<string, string> = {}
      for (const { topic_id, ...w } of wordsData || []) {
        byId[w.id] = w
        wordTopic[w.id] = topic_id
      }
      groupWordTopicRef.current = wordTopic
      const ordered = shuffleArray(pickedIds.map((id) => byId[id]).filter(Boolean))

      setStageWords(ordered)
      setStageSize(size)
      setStageNumber(1)
      setTotalStages(1)
      setTopicFullyComplete(false)
      setFlashIdx(0)
      setIsFlipped(false)
      setActiveMode(modeForSession)
      setCurrentStageMode(modeForSession)
      setReviewMode(true)
      setChainMode(false)
      setActiveTopicKey('__group__')
      setGroupSessionActive(true)
      if (modeForSession === 'matching') {
        setMatchingRound(0)
        setMatchingType('hanzi_pinyin')
        setRoundVocabs(ordered.slice(0, ITEMS_PER_ROUND))
      }
      progressAdvancedRef.current = false
      setStep(modeForSession)
    } catch (err) {
      console.error('Lỗi khi bắt đầu ôn tập nhóm chủ đề:', err)
    } finally {
      setLoading(false)
    }
  }

  const triggerGrandConfetti = () => {
    const duration = 3 * 1000
    const end = Date.now() + duration
    const frame = () => {
      confetti({ particleCount: 5, angle: 60, spread: 55, origin: { x: 0 } })
      confetti({ particleCount: 5, angle: 120, spread: 55, origin: { x: 1 } })
      if (Date.now() < end) requestAnimationFrame(frame)
    }
    frame()
  }

  const getMatchingTitle = () => {
    if (matchingType === 'hanzi_pinyin') return 'Chữ Hán ↔ Phiên âm'
    return 'Chữ Hán ↔ Nghĩa Việt'
  }

  const info = topicInfos.find((t) => t.topicKey === pendingTopicKey)
  const remaining = !info
    ? 0
    : fillInUnknownReviewMode
    ? info.fillInUnknownCount
    : unknownReviewMode
    ? info.unknownCount
    : allWordsReviewMode && activeMode !== 'flashcard'
    ? info.total
    : reviewMode
    ? modeLearnedCount(info, activeMode)
    : modePoolTotal(info, activeMode) - modeLearnedCount(info, activeMode)

  const modeSelectInfo = topicInfos.find((t) => t.topicKey === modeSelectTopicKey)

  // 1-based position of each word in the topic's word list (Row 2), shown as the
  // "STT N" badge on Flashcard.
  const wordRankMap = useMemo(() => {
    const m: Record<string, number> = {}
    tableWords.forEach((w, i) => { m[w.id] = i + 1 })
    return m
  }, [tableWords])

  const isSearchingTable = tableSearch.trim().length > 0
  const filteredTableWords = useMemo(() => {
    if (!isSearchingTable) return tableWords
    const q = tableSearch.trim().toLowerCase()
    const qToneless = stripTones(q)
    return tableWords.filter(
      (w) =>
        w.hanzi.includes(tableSearch.trim()) ||
        w.vietnamese.toLowerCase().includes(q) ||
        stripTones(w.pinyin).includes(qToneless) ||
        (w.example_vietnamese || '').toLowerCase().includes(q)
    )
  }, [tableWords, tableSearch, isSearchingTable])

  const tableTotalPages = Math.max(1, Math.ceil(filteredTableWords.length / TABLE_PAGE_SIZE))
  const tablePageWords = filteredTableWords.slice((tablePage - 1) * TABLE_PAGE_SIZE, tablePage * TABLE_PAGE_SIZE)
  const learnStyleInfo = topicInfos.find((t) => t.topicKey === learnStyleTopicKey)
  const activeTopicInfo = topicInfos.find((t) => t.topicKey === activeTopicKey)

  // Group review's pool is always words learned via Flashcard, regardless of which of
  // the 3 study modes is picked to review them in — there's no per-topic gating chain
  // (matching/fill_in "parent pool") to reuse once topics are mixed together.
  const groupLearnedTotal = topicInfos
    .filter((t) => selectedGroupTopics.includes(t.topicKey))
    .reduce((sum, t) => sum + (groupAllWordsReviewMode ? t.total : t.learnedFlashcard), 0)

  return (
    <div className="space-y-6">
      <h2 className="text-2xl font-extrabold text-slate-800 flex items-center gap-2">
        <span>📝</span> Tự Học Từ Vựng
        <span className="text-[#1877f2] animate-sparkle">✦</span>
      </h2>

      {step === 'select' ? (
        <div className="space-y-5">
          {groupSizeStep ? (
            <div className="cartoon-card p-6 bg-white space-y-4">
              <button
                onClick={() => setGroupSizeStep(false)}
                className="cursor-pointer text-xs font-bold text-slate-400 hover:text-slate-600 flex items-center gap-1"
              >
                <ArrowLeft className="w-3.5 h-3.5" /> Quay lại chọn chế độ
              </button>

              <div className="flex items-center gap-3">
                <div className="w-11 h-11 rounded-2xl bg-blue-50 border border-blue-100 flex items-center justify-center text-blue-500 shrink-0">
                  {React.createElement(MODE_META[groupMode].icon, { className: 'w-5 h-5' })}
                </div>
                <div>
                  <h4 className="font-black text-slate-800 text-lg flex items-center gap-2">
                    Ôn Tập Nhóm Chủ Đề — Số từ mỗi đợt
                    <span className="text-[10px] font-black px-2 py-0.5 rounded-full bg-blue-50 text-blue-600 whitespace-nowrap">
                      {MODE_META[groupMode].label} · Ôn tập
                    </span>
                  </h4>
                  <p className="text-xs text-slate-500 font-semibold">
                    {groupAllWordsReviewMode
                      ? `Ôn tập ngẫu nhiên toàn bộ từ trong ${selectedGroupTopics.length} chủ đề; tiến độ Nối Từ/Điền Từ tăng theo câu trả lời đúng.`
                      : `Chọn số từ muốn ôn tập ngẫu nhiên trong số các từ đã học bằng Flashcard ở ${selectedGroupTopics.length} chủ đề đã chọn.`}
                  </p>
                </div>
              </div>

              <div className="bg-slate-50 border border-slate-100 rounded-2xl p-4">
                <div className="text-center">
                  <span className="block text-[10px] font-bold text-emerald-500 uppercase leading-normal">
                    {groupAllWordsReviewMode ? 'Tổng số từ trong các chủ đề đã chọn' : 'Tổng từ đã học (Flashcard) ở các chủ đề đã chọn'}
                  </span>
                  <span className="text-sm font-black text-emerald-600">{groupLearnedTotal} từ</span>
                </div>
              </div>

              {groupLearnedTotal === 0 ? (
                <p className="text-xs text-center text-red-500 font-bold py-2">
                  Các chủ đề đã chọn chưa có từ nào học bằng Flashcard. Vui lòng học Flashcard trước.
                </p>
              ) : (
                <>
                  <div className="space-y-1">
                    <span className="text-xs font-bold text-slate-500 block">Chọn số từ đợt này:</span>
                    <div className="flex flex-wrap gap-2">
                      {STAGE_SIZE_PRESETS.filter((n) => n <= groupLearnedTotal).map((n) => {
                        const active = !groupCustomStageSize && groupStageSizeChoice === n
                        return (
                          <button
                            key={n}
                            onClick={() => { setGroupStageSizeChoice(n); setGroupCustomStageSize('') }}
                            className={`cursor-pointer px-4 py-2.5 rounded-2xl font-black text-sm transition-all border-2 ${
                              active
                                ? 'bg-[#1877f2] border-blue-600 text-white shadow-sm'
                                : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50 hover:border-blue-200'
                            }`}
                          >
                            <span className="block">{n} từ</span>
                          </button>
                        )
                      })}
                      {!STAGE_SIZE_PRESETS.includes(groupLearnedTotal) && (
                        <button
                          onClick={() => { setGroupStageSizeChoice(groupLearnedTotal); setGroupCustomStageSize('') }}
                          className={`cursor-pointer px-4 py-2.5 rounded-2xl font-black text-sm transition-all border-2 ${
                            !groupCustomStageSize && groupStageSizeChoice === groupLearnedTotal
                              ? 'bg-[#1877f2] border-blue-600 text-white shadow-sm'
                              : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50 hover:border-blue-200'
                          }`}
                        >
                          <span className="block">{groupLearnedTotal} từ</span>
                          <span className="block text-[10px] font-bold normal-case opacity-80">Tất cả</span>
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="space-y-1">
                    <label className="text-xs font-bold text-slate-500 block">
                      Hoặc nhập số tùy chỉnh (Tối đa {groupLearnedTotal} từ):
                    </label>
                    <input
                      type="number"
                      min={1}
                      max={groupLearnedTotal}
                      value={groupCustomStageSize}
                      onChange={(e) => {
                        const val = e.target.value
                        if (val === '') { setGroupCustomStageSize(''); return }
                        const num = parseInt(val, 10)
                        if (!isNaN(num)) setGroupCustomStageSize(Math.min(groupLearnedTotal, Math.max(1, num)).toString())
                      }}
                      placeholder={`VD: ${Math.min(25, groupLearnedTotal)}`}
                      className="w-36 px-3 py-2 border border-slate-200 rounded-xl focus:outline-none focus:ring-3 focus:ring-blue-100 font-bold text-sm"
                    />
                  </div>

                  <button
                    onClick={() => {
                      const size = groupCustomStageSize
                        ? Math.max(1, Math.min(groupLearnedTotal, parseInt(groupCustomStageSize, 10) || DEFAULT_STAGE_SIZE))
                        : Math.min(groupLearnedTotal, groupStageSizeChoice)
                      startGroupReview(size)
                    }}
                    className="cartoon-btn w-full py-3 text-sm flex items-center justify-center gap-2"
                  >
                    Bắt Đầu Ôn Tập <ArrowRight className="w-4 h-4" />
                  </button>
                </>
              )}
            </div>
          ) : !pendingTopicKey && modeSelectTopicKey && modeSelectInfo ? (
            <div className="space-y-5">
              <button
                onClick={() => setModeSelectTopicKey(null)}
                className="cursor-pointer text-xs font-bold text-slate-400 hover:text-slate-600 flex items-center gap-1"
              >
                <ArrowLeft className="w-3.5 h-3.5" /> Quay lại chọn chủ đề
              </button>

              <div className="flex items-center gap-3">
                <div className="text-4xl leading-none shrink-0">{modeSelectInfo.icon}</div>
                <div className="min-w-0 flex-1">
                  {renaming ? (
                    <div className="flex items-center gap-2 flex-wrap">
                      <input
                        autoFocus
                        value={renameValue}
                        onChange={(e) => setRenameValue(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') handleRenameTopic(modeSelectInfo.topicKey)
                          if (e.key === 'Escape') setRenaming(false)
                        }}
                        className="px-3 py-1.5 border border-slate-200 rounded-xl focus:outline-none focus:ring-3 focus:ring-blue-100 font-bold text-sm flex-1 min-w-0"
                      />
                      <button onClick={() => handleRenameTopic(modeSelectInfo.topicKey)} className="cartoon-btn px-3 py-1.5 text-xs">
                        Lưu
                      </button>
                      <button onClick={() => setRenaming(false)} className="cursor-pointer text-xs font-bold text-slate-400 hover:text-slate-600">
                        Hủy
                      </button>
                    </div>
                  ) : (
                    <h4 className="font-black text-slate-800 text-lg leading-snug break-words">{modeSelectInfo.label}</h4>
                  )}
                  <p className="text-xs text-slate-400 font-bold">
                    {modeSelectInfo.total} từ · Tạo ngày {new Date(modeSelectInfo.createdAt).toLocaleDateString('vi-VN')}
                  </p>
                </div>
                {!renaming && modeSelectInfo.createdBy === currentUserId && (
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      onClick={() => { setRenameValue(modeSelectInfo.label); setRenaming(true) }}
                      className="p-2 rounded-xl text-slate-400 hover:text-blue-600 hover:bg-blue-50 transition-colors"
                      title="Đổi tên chủ đề"
                    >
                      <Pencil className="w-4 h-4" />
                    </button>
                    <button
                      onClick={() => handleDeleteTopic(modeSelectInfo.topicKey, modeSelectInfo.label)}
                      className="p-2 rounded-xl text-slate-400 hover:text-red-500 hover:bg-red-50 transition-colors"
                      title="Xoá chủ đề"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                )}
              </div>

              {/* Row 1: Flashcard / Nối Từ / Điền Từ */}
              <label className="cartoon-card flex items-center gap-3 p-3 bg-white cursor-pointer">
                <input
                  type="checkbox"
                  checked={allWordsReviewMode}
                  onChange={(event) => setAllWordsReviewMode(event.target.checked)}
                  className="h-4 w-4 accent-blue-600"
                />
                <span className="min-w-0">
                  <span className="block font-black text-slate-700 text-sm">Ôn Tập Toàn Bộ</span>
                  <span className="block text-[11px] text-slate-400 font-semibold">
                    Cho phép Nối Từ/Điền Từ dùng toàn bộ từ trong chủ đề, không cần học Flashcard trước. Chỉ từ trả lời đúng mới được tính vào tiến độ tương ứng.
                  </span>
                </span>
              </label>

              <div className="grid grid-cols-3 gap-2 sm:gap-3">
                {(['flashcard', 'matching', 'fill_in'] as StudyMode[]).map((m) => {
                  const meta = MODE_META[m]
                  const Icon = meta.icon
                  const learned = allWordsReviewMode && m === 'matching'
                    ? modeSelectInfo.learnedMatchingAllWords
                    : allWordsReviewMode && m === 'fill_in'
                    ? modeSelectInfo.learnedFillInAllWords
                    : modeLearnedCount(modeSelectInfo, m)
                  const poolTotal = allWordsReviewMode && m !== 'flashcard'
                    ? modeSelectInfo.total
                    : modePoolTotal(modeSelectInfo, m)
                  const pct = poolTotal ? (learned / poolTotal) * 100 : 0
                  return (
                    <button
                      key={m}
                      onClick={() => {
                        if (allWordsReviewMode && m !== 'flashcard') {
                          setActiveMode(m)
                          setReviewMode(true)
                          setFillInUnknownReviewMode(false)
                          setUnknownReviewMode(false)
                          setPendingTopicKey(modeSelectInfo.topicKey)
                          setStageSizeChoice(Math.min(Math.max(modeSelectInfo.total, 1), DEFAULT_STAGE_SIZE))
                          setCustomStageSize('')
                          return
                        }
                        // Any mode on a topic that already has learned words *in that
                        // same mode*: ask "new words" vs "review learned words" first,
                        // instead of assuming new-words-only (see learnStyleTopicKey
                        // modal below) — otherwise a topic fully drilled in this mode
                        // has an empty "new words" pool and nothing to do.
                        if (modeLearnedCount(modeSelectInfo, m) > 0) {
                          setLearnStyleMode(m)
                          setLearnStyleTopicKey(modeSelectInfo.topicKey)
                          return
                        }
                        setActiveMode(m)
                        setReviewMode(false)
                        setFillInUnknownReviewMode(false)
                        setUnknownReviewMode(false)
                        setPendingTopicKey(modeSelectInfo.topicKey)
                        const rem = modePoolTotal(modeSelectInfo, m) - modeLearnedCount(modeSelectInfo, m)
                        setStageSizeChoice(Math.min(Math.max(rem, 1), DEFAULT_STAGE_SIZE))
                        setCustomStageSize('')
                      }}
                      className="cartoon-card cursor-pointer p-2.5 sm:p-4 bg-white text-center space-y-1.5 sm:space-y-2 min-w-0"
                    >
                      <Icon className="w-6 h-6 sm:w-8 sm:h-8 mx-auto text-blue-500" />
                      <p className="font-black text-slate-700 text-xs sm:text-sm">{meta.label}</p>
                      <p className="hidden sm:block text-[11px] text-slate-400 font-semibold leading-snug">{meta.desc}</p>
                      <div className="flex flex-wrap items-center justify-center gap-1 sm:gap-2 pt-1">
                        <ProgressRing percent={pct} />
                        <span className="text-[11px] font-bold text-slate-500">{learned}/{poolTotal}</span>
                      </div>
                    </button>
                  )
                })}
              </div>

                {/* Row 1b: retry pools (same entry points as /review-dictionary's mode modal). */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <button
                    disabled={modeSelectInfo.unknownCount === 0}
                    onClick={() => {
                      setActiveMode('flashcard')
                      setReviewMode(true)
                      setUnknownReviewMode(true)
                      setFillInUnknownReviewMode(false)
                      setPendingTopicKey(modeSelectInfo.topicKey)
                      setStageSizeChoice(Math.min(Math.max(modeSelectInfo.unknownCount, 1), DEFAULT_STAGE_SIZE))
                      setCustomStageSize('')
                    }}
                    className="cartoon-card cursor-pointer p-4 bg-white text-center space-y-1.5 disabled:opacity-40 disabled:cursor-not-allowed"
                  >
                    <AlertTriangle className="w-8 h-8 mx-auto text-amber-500" />
                    <p className="font-black text-slate-700 text-sm">Học Từ Không Biết</p>
                    <p className="text-[11px] text-slate-400 font-semibold leading-snug">
                      {modeSelectInfo.unknownCount > 0
                        ? `Ôn lại ${modeSelectInfo.unknownCount} từ đã đánh dấu "không biết"`
                        : 'Chưa có từ nào bị đánh dấu "không biết"'}
                    </p>
                  </button>
                  <button
                    disabled={modeSelectInfo.fillInUnknownCount === 0}
                    onClick={() => {
                      setActiveMode('fill_in')
                      setReviewMode(true)
                      setUnknownReviewMode(false)
                      setFillInUnknownReviewMode(true)
                      setPendingTopicKey(modeSelectInfo.topicKey)
                      setStageSizeChoice(Math.min(Math.max(modeSelectInfo.fillInUnknownCount, 1), DEFAULT_STAGE_SIZE))
                      setCustomStageSize('')
                    }}
                    className="cartoon-card cursor-pointer p-4 bg-white text-center space-y-1.5 disabled:opacity-40 disabled:cursor-not-allowed"
                  >
                    <Keyboard className="w-8 h-8 mx-auto text-amber-500" />
                    <p className="font-black text-slate-700 text-sm">Điền Từ Chưa Xong</p>
                    <p className="text-[11px] text-slate-400 font-semibold leading-snug">
                      {modeSelectInfo.fillInUnknownCount > 0
                        ? `Ôn lại ${modeSelectInfo.fillInUnknownCount} từ đã điền sai hoặc chưa xong`
                        : 'Chưa có từ nào bị điền sai/chưa xong'}
                    </p>
                  </button>
                </div>

              {/* Row 2: full word list for this topic (same WordCardList as /textbook) */}
              <div className="space-y-3">
                <div className="cartoon-card p-3 bg-white flex items-center gap-2">
                  <Search className="w-5 h-5 text-slate-400 shrink-0" />
                  <input
                    type="text"
                    value={tableSearch}
                    onChange={(e) => { setTableSearch(e.target.value); setTablePage(1) }}
                    placeholder="Tra cứu theo Hán tự, Pinyin hoặc nghĩa tiếng Việt..."
                    className="flex-1 outline-none font-bold text-base bg-transparent"
                  />
                </div>

                <div className="overflow-hidden">
                  {tableLoading ? (
                    <div className="p-12 text-center">
                      <div className="w-12 h-12 border-4 border-blue-500 border-t-transparent rounded-full animate-spin mx-auto mb-4"></div>
                      <p className="font-bold text-slate-500">Đang tải từ vựng...</p>
                    </div>
                  ) : tablePageWords.length === 0 ? (
                    <div className="p-12 text-center space-y-4">
                      <span className="text-6xl animate-float inline-block">📖</span>
                      <h3 className="text-xl font-extrabold text-slate-700">
                        {isSearchingTable ? 'Không tìm thấy từ nào phù hợp' : 'Chưa có dữ liệu từ vựng cho chủ đề này'}
                      </h3>
                    </div>
                  ) : (
                    <WordCardList
                      startIndex={(tablePage - 1) * TABLE_PAGE_SIZE}
                      words={tablePageWords.map((w) => ({
                        id: w.id,
                        hanzi: w.hanzi,
                        pinyin: w.pinyin,
                        vietnamese: w.vietnamese,
                        note: w.note,
                        examples:
                          w.example_hanzi && w.example_vietnamese
                            ? [{ hanzi: w.example_hanzi, pinyin: w.example_pinyin || '', vietnamese: w.example_vietnamese }]
                            : [],
                      }))}
                    />
                  )}
                </div>

                {!tableLoading && filteredTableWords.length > 0 && (
                  <Pagination currentPage={tablePage} totalPages={tableTotalPages} onPageChange={setTablePage} />
                )}
              </div>
            </div>
          ) : !pendingTopicKey ? (
            <>
              {/* Excel import — each import becomes a new topic */}
              <div className="cartoon-card p-4 bg-white flex items-center justify-between gap-3 flex-wrap">
                <div className="flex items-center gap-3 min-w-0">
                  <div className="w-11 h-11 rounded-2xl bg-emerald-50 border border-emerald-100 flex items-center justify-center text-emerald-500 shrink-0">
                    <FileSpreadsheet className="w-5 h-5" />
                  </div>
                  <div className="min-w-0">
                    <p className="font-black text-slate-800 text-sm">Nhập từ vựng từ file Excel</p>
                    <p className="text-xs text-slate-400 font-semibold">Mỗi lần import sẽ tạo một chủ đề mới (dùng chung cho mọi người) để học Flashcard, Nối Từ, Điền Từ.</p>
                  </div>
                </div>
                <div className="flex items-center gap-2 flex-wrap">
                  <a
                    href="/api/custom-topics/template"
                    download
                    className="cartoon-btn cartoon-btn-secondary px-4 py-2.5 text-sm flex items-center gap-2"
                  >
                    <Download className="w-4 h-4" /> Mẫu Excel
                  </a>
                  <button onClick={openImportModal} className="cartoon-btn px-4 py-2.5 text-sm flex items-center gap-2">
                    <Upload className="w-4 h-4" /> Import Excel
                  </button>
                </div>
              </div>

              {/* Group-topic picker toggle */}
              <div className="flex items-center justify-between flex-wrap gap-2 bg-white p-3 rounded-2xl border border-slate-200 shadow-sm">
                <button
                  onClick={() => {
                    setGroupPickMode((v) => !v)
                    setSelectedGroupTopics([])
                  }}
                  className={`cursor-pointer px-3 py-2 rounded-xl font-black text-xs border-2 flex items-center gap-1.5 transition-all ${
                    groupPickMode
                      ? 'bg-blue-50 border-blue-300 text-blue-600'
                      : 'bg-white border-slate-200 text-slate-500 hover:border-blue-200'
                  }`}
                >
                  <Layers className="w-3.5 h-3.5" /> {groupPickMode ? 'Đang Chọn Nhóm Chủ Đề' : 'Chọn Nhóm Chủ Đề'}
                </button>
                {groupPickMode && (
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-bold text-slate-500">Đã chọn {selectedGroupTopics.length} chủ đề</span>
                    <button
                      disabled={selectedGroupTopics.length === 0}
                      onClick={() => setGroupModeModalOpen(true)}
                      className="cartoon-btn px-4 py-2 text-xs flex items-center gap-1.5 disabled:opacity-40 disabled:pointer-events-none"
                    >
                      Bắt Đầu Ôn Tập <ArrowRight className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}
              </div>

              {loading ? (
                <div className="cartoon-card p-8 bg-white text-center">
                  <div className="w-8 h-8 border-3 border-blue-500 border-t-transparent rounded-full animate-spin mx-auto mb-2"></div>
                  <p className="text-xs text-slate-400 font-bold">Đang tải danh sách chủ đề...</p>
                </div>
              ) : topicInfos.length === 0 ? (
                <div className="cartoon-card p-8 bg-white text-center space-y-2">
                  <span className="text-5xl inline-block">📭</span>
                  <p className="text-slate-400 font-semibold">Bạn chưa có chủ đề nào. Nhấn &quot;Import Excel&quot; để tạo chủ đề đầu tiên.</p>
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {topicInfos.map((t) => {
                    const pctFlash = t.total ? (t.learnedFlashcard / t.total) * 100 : 0
                    const pctMatch = t.knownFlashcard ? (t.learnedMatching / t.knownFlashcard) * 100 : 0
                    const pctFillIn = t.learnedFlashcard ? (t.learnedFillIn / t.learnedFlashcard) * 100 : 0
                    const bothDone = t.total > 0 && t.learnedFillIn >= t.total
                    const isSelectedForGroup = selectedGroupTopics.includes(t.topicKey)
                    return (
                      <button
                        key={t.topicKey}
                        onClick={() => {
                          if (groupPickMode) {
                            setSelectedGroupTopics((prev) =>
                              prev.includes(t.topicKey) ? prev.filter((k) => k !== t.topicKey) : [...prev, t.topicKey]
                            )
                            return
                          }
                          openTopicDetail(t.topicKey)
                        }}
                        className={`cartoon-card cursor-pointer p-4 bg-white text-left space-y-3 relative ${
                          groupPickMode && isSelectedForGroup ? 'ring-2 ring-blue-400 border-blue-300' : ''
                        }`}
                      >
                        {groupPickMode && (
                          <div
                            className={`absolute top-2.5 right-2.5 w-5 h-5 rounded-full border-2 flex items-center justify-center ${
                              isSelectedForGroup ? 'bg-blue-500 border-blue-600' : 'bg-white border-slate-300'
                            }`}
                          >
                            {isSelectedForGroup && <CheckCircle className="w-3.5 h-3.5 text-white" />}
                          </div>
                        )}
                        <div className="flex items-center gap-3">
                          <div className="text-3xl leading-none shrink-0">{t.icon}</div>
                          <div className="min-w-0 flex-1">
                            <div className="font-black text-slate-800 text-sm leading-snug flex items-center gap-1.5 flex-wrap">
                              {t.label}
                              {bothDone && (
                                <span className="text-[9px] font-black px-1.5 py-0.5 rounded-full bg-amber-100 text-amber-600 whitespace-nowrap">🎉</span>
                              )}
                            </div>
                            <div className="text-xs text-slate-400 font-bold">
                              {t.total} từ · {new Date(t.createdAt).toLocaleDateString('vi-VN')}
                            </div>
                          </div>
                        </div>
                        <div className="flex items-center justify-around gap-1 pt-1 border-t border-slate-100">
                          <div className="flex flex-col items-center gap-0.5" title={`Flashcard: ${t.learnedFlashcard}/${t.total}`}>
                            <ProgressRing percent={pctFlash} />
                            <BookOpen className="w-3 h-3 text-slate-400" />
                          </div>
                          <div className="flex flex-col items-center gap-0.5" title={`Nối Từ: ${t.learnedMatching}/${t.knownFlashcard}`}>
                            <ProgressRing percent={pctMatch} />
                            <Puzzle className="w-3 h-3 text-slate-400" />
                          </div>
                          <div className="flex flex-col items-center gap-0.5" title={`Điền Từ: ${t.learnedFillIn}/${t.learnedFlashcard}`}>
                            <ProgressRing percent={pctFillIn} />
                            <Keyboard className="w-3 h-3 text-slate-400" />
                          </div>
                        </div>
                        {(t.unknownCount > 0 || t.unknownResolvedCount > 0) && (
                          <p className="text-[10px] font-bold text-amber-600 pt-1 border-t border-slate-100">
                            {t.unknownCount} từ chưa biết
                            <span className="text-slate-400 font-semibold">
                              {' '}· đã ôn lại {t.unknownResolvedCount}/{t.unknownResolvedCount + t.unknownCount}
                            </span>
                          </p>
                        )}
                        {(t.fillInUnknownCount > 0 || t.fillInUnknownResolvedCount > 0) && (
                          <p className="text-[10px] font-bold text-amber-600 pt-1 border-t border-slate-100">
                            {t.fillInUnknownCount} từ điền chưa xong
                            <span className="text-slate-400 font-semibold">
                              {' '}· đã ôn lại {t.fillInUnknownResolvedCount}/{t.fillInUnknownResolvedCount + t.fillInUnknownCount}
                            </span>
                          </p>
                        )}
                      </button>
                    )
                  })}
                </div>
              )}
            </>
          ) : remaining <= 0 ? (
            <div className="cartoon-card p-6 bg-white space-y-4 text-center">
              <button
                onClick={() => setPendingTopicKey(null)}
                className="cursor-pointer text-xs font-bold text-slate-400 hover:text-slate-600 flex items-center gap-1 mx-auto"
              >
                <ArrowLeft className="w-3.5 h-3.5" /> Quay lại
              </button>
              <div className="py-6 space-y-3">
                <span className="text-4xl block">⚠️</span>
                <h4 className="font-black text-slate-800 text-base">Không có từ nào để ôn tập</h4>
                <p className="text-slate-500 text-xs font-semibold max-w-sm mx-auto">
                  {fillInUnknownReviewMode
                    ? 'Bạn không còn từ nào chưa điền đúng trong chủ đề này.'
                    : unknownReviewMode
                    ? 'Bạn không còn từ nào bị đánh dấu "không biết" trong chủ đề này.'
                    : reviewMode
                    ? `Bạn chưa ${MODE_VERB[activeMode]} từ nào để ôn tập.`
                    : activeMode === 'matching'
                    ? (info?.learnedFlashcard ?? 0) === 0
                      ? 'Bạn chưa học từ nào bằng Flashcard. Vui lòng học Flashcard trước.'
                      : 'Bạn đã Nối Từ xong tất cả các từ đã học bằng Flashcard. Hãy học thêm Flashcard mới!'
                    : activeMode === 'fill_in'
                    ? (info?.learnedFlashcard ?? 0) === 0
                      ? 'Bạn chưa học từ nào bằng Flashcard. Vui lòng học Flashcard trước.'
                      : 'Bạn đã Điền Từ xong tất cả các từ đã học bằng Flashcard. Hãy học thêm Flashcard mới!'
                    : 'Bạn đã học hết tất cả các từ trong chủ đề này bằng Flashcard!'}
                </p>
              </div>
            </div>
          ) : (
            <div className="cartoon-card p-6 bg-white space-y-4">
              <button
                onClick={() => setPendingTopicKey(null)}
                className="cursor-pointer text-xs font-bold text-slate-400 hover:text-slate-600 flex items-center gap-1"
              >
                <ArrowLeft className="w-3.5 h-3.5" /> Quay lại
              </button>

              <div className="flex items-center gap-3">
                <div className="w-11 h-11 rounded-2xl bg-blue-50 border border-blue-100 flex items-center justify-center text-blue-500 shrink-0">
                  {React.createElement(unknownReviewMode ? AlertTriangle : reviewMode ? RotateCcw : MODE_META[activeMode].icon, { className: 'w-5 h-5' })}
                </div>
                <div>
                  <h4 className="font-black text-slate-800 text-lg flex items-center gap-2">
                    {info?.icon} {info?.label} — Số từ mỗi đợt
                    <span className="text-[10px] font-black px-2 py-0.5 rounded-full bg-blue-50 text-blue-600 whitespace-nowrap">
                      {fillInUnknownReviewMode ? 'Điền Từ Chưa Xong' : unknownReviewMode ? 'Từ Không Biết' : reviewMode ? `${MODE_META[activeMode].label} · Ôn tập` : MODE_META[activeMode].label}
                    </span>
                  </h4>
                  <p className="text-xs text-slate-500 font-semibold">
                    {fillInUnknownReviewMode
                      ? 'Chọn số từ muốn ôn tập lại trong số các từ bạn đã điền sai hoặc chưa xong.'
                      : unknownReviewMode
                      ? 'Ôn lại các từ bạn đã đánh dấu "Không Biết" — chọn Biết để từ đó không hiện lại nữa.'
                      : allWordsReviewMode
                      ? `Ôn tập toàn bộ ${info?.total ?? 0} từ trong chủ đề này; chỉ từ trả lời đúng mới được tính vào tiến độ.`
                      : reviewMode
                      ? `Chọn số từ muốn ôn tập lại trong số các từ bạn đã ${MODE_VERB[activeMode]} xong.`
                      : activeMode === 'flashcard'
                      ? 'Học xong Flashcard sẽ tự động chuyển sang Nối Từ, rồi Điền Từ.'
                      : `Học xong đợt này sẽ chuyển sang đợt ${MODE_META[activeMode].label.toLowerCase()} tiếp theo.`}
                  </p>
                </div>
              </div>

              <div className="bg-slate-50 border border-slate-100 rounded-2xl p-4">
                <div className="grid grid-cols-2 gap-2 text-center">
                  <div>
                    <span className="block text-[10px] font-bold text-slate-400 uppercase leading-normal">
                      {fillInUnknownReviewMode || unknownReviewMode ? 'Đã ôn lại xong' : reviewMode ? `${MODE_LEARNED_LABEL[activeMode]} (có thể ôn)` : MODE_LEARNED_LABEL[activeMode]}
                    </span>
                    <span className="text-sm font-black text-slate-700">
                      {fillInUnknownReviewMode
                        ? (info?.fillInUnknownResolvedCount ?? 0)
                        : unknownReviewMode
                        ? (info?.unknownResolvedCount ?? 0)
                        : info ? modeLearnedCount(info, activeMode) : 0} từ
                    </span>
                  </div>
                  <div>
                    <span className="block text-[10px] font-bold text-emerald-500 uppercase leading-normal">
                      {fillInUnknownReviewMode ? 'Còn chưa xong' : unknownReviewMode ? 'Còn chưa biết' : reviewMode ? 'Có thể ôn tập' : 'Có thể học'}
                    </span>
                    <span className="text-sm font-black text-emerald-600">{remaining} từ</span>
                  </div>
                </div>
              </div>

              <div className="space-y-1">
                <span className="text-xs font-bold text-slate-500 block">Chọn số từ đợt này:</span>
                <div className="flex flex-wrap gap-2">
                  {STAGE_SIZE_PRESETS.filter((n) => n <= remaining).map((n) => {
                    const stages = Math.ceil(remaining / n)
                    const active = !customStageSize && stageSizeChoice === n
                    return (
                      <button
                        key={n}
                        onClick={() => { setStageSizeChoice(n); setCustomStageSize('') }}
                        className={`cursor-pointer px-4 py-2.5 rounded-2xl font-black text-sm transition-all border-2 ${
                          active
                            ? 'bg-[#1877f2] border-blue-600 text-white shadow-sm'
                            : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50 hover:border-blue-200'
                        }`}
                      >
                        <span className="block">{n} từ</span>
                        <span className={`block text-[10px] font-bold normal-case ${active ? 'text-white/80' : 'text-slate-400'}`}>
                          ≈ {stages} đợt
                        </span>
                      </button>
                    )
                  })}
                  {!STAGE_SIZE_PRESETS.includes(remaining) && (
                    <button
                      onClick={() => { setStageSizeChoice(remaining); setCustomStageSize('') }}
                      className={`cursor-pointer px-4 py-2.5 rounded-2xl font-black text-sm transition-all border-2 ${
                        !customStageSize && stageSizeChoice === remaining
                          ? 'bg-[#1877f2] border-blue-600 text-white shadow-sm'
                          : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50 hover:border-blue-200'
                      }`}
                    >
                      <span className="block">{remaining} từ</span>
                      <span className="block text-[10px] font-bold normal-case opacity-80">Tất cả còn lại</span>
                    </button>
                  )}
                </div>
              </div>

              <div className="space-y-1">
                <label className="text-xs font-bold text-slate-500 block">
                  Hoặc nhập số tùy chỉnh (Tối đa {remaining} từ):
                </label>
                <input
                  type="number"
                  min={1}
                  max={remaining}
                  value={customStageSize}
                  onChange={(e) => {
                    const val = e.target.value
                    if (val === '') { setCustomStageSize(''); return }
                    const num = parseInt(val, 10)
                    if (!isNaN(num)) setCustomStageSize(Math.min(remaining, Math.max(1, num)).toString())
                  }}
                  placeholder={`VD: ${Math.min(25, remaining)}`}
                  className="w-36 px-3 py-2 border border-slate-200 rounded-xl focus:outline-none focus:ring-3 focus:ring-blue-100 font-bold text-sm"
                />
              </div>

              <button
                onClick={() => {
                  const size = customStageSize
                    ? Math.max(1, Math.min(remaining, parseInt(customStageSize, 10) || DEFAULT_STAGE_SIZE))
                    : Math.min(remaining, stageSizeChoice)
                  const topicKey = pendingTopicKey
                  setPendingTopicKey(null)
                  if (fillInUnknownReviewMode) {
                    startFillInUnknownReview(topicKey, size)
                  } else {
                    startTopic(topicKey, activeMode, size, reviewMode && !unknownReviewMode, unknownReviewMode, allWordsReviewMode && activeMode !== 'flashcard')
                  }
                }}
                className="cartoon-btn w-full py-3 text-sm flex items-center justify-center gap-2"
              >
                Bắt Đầu Học <ArrowRight className="w-4 h-4" />
              </button>
            </div>
          )}

          {learnStyleTopicKey && learnStyleInfo && (
            <div
              className="fixed inset-0 bg-black/40 z-[999] flex items-center justify-center p-4"
              onClick={() => setLearnStyleTopicKey(null)}
            >
              <div
                className="cartoon-panel bg-white p-5 sm:p-6 max-w-lg w-full space-y-4 max-h-[calc(100dvh-2rem)] overflow-y-auto"
                onClick={(e) => e.stopPropagation()}
              >
                <h4 className="font-black text-slate-800 text-lg text-center">
                  {learnStyleInfo.icon} {learnStyleInfo.label} — {MODE_META[learnStyleMode].label}
                </h4>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {(() => {
                    const verb = MODE_VERB[learnStyleMode]
                    const learned = modeLearnedCount(learnStyleInfo, learnStyleMode)
                    const poolTotal = modePoolTotal(learnStyleInfo, learnStyleMode)
                    const newRemaining = poolTotal - learned
                    const NewIcon = MODE_META[learnStyleMode].icon
                    return (
                      <button
                        disabled={newRemaining <= 0}
                        onClick={() => {
                          setActiveMode(learnStyleMode)
                          setReviewMode(false)
                          setFillInUnknownReviewMode(false)
                          setUnknownReviewMode(false)
                          setPendingTopicKey(learnStyleInfo.topicKey)
                          setLearnStyleTopicKey(null)
                          setStageSizeChoice(Math.min(Math.max(newRemaining, 1), DEFAULT_STAGE_SIZE))
                          setCustomStageSize('')
                        }}
                        className="cartoon-card cursor-pointer p-4 bg-white text-center space-y-1.5 disabled:opacity-40 disabled:cursor-not-allowed"
                      >
                        <NewIcon className="w-8 h-8 mx-auto text-blue-500" />
                        <p className="font-black text-slate-700 text-sm">{MODE_NEW_LABEL[learnStyleMode]}</p>
                        <p className="text-[11px] text-slate-400 font-semibold leading-snug">
                          {newRemaining > 0 ? `${newRemaining} từ chưa ${verb}` : `Đã ${verb} hết từ mới`}
                        </p>
                      </button>
                    )
                  })()}
                  <button
                    onClick={() => {
                      const learned = modeLearnedCount(learnStyleInfo, learnStyleMode)
                      setActiveMode(learnStyleMode)
                      setReviewMode(true)
                      setFillInUnknownReviewMode(false)
                      setUnknownReviewMode(false)
                      setPendingTopicKey(learnStyleInfo.topicKey)
                      setLearnStyleTopicKey(null)
                      setStageSizeChoice(Math.min(Math.max(learned, 1), DEFAULT_STAGE_SIZE))
                      setCustomStageSize('')
                    }}
                    className="cartoon-card cursor-pointer p-4 bg-white text-center space-y-1.5"
                  >
                    <RotateCcw className="w-8 h-8 mx-auto text-emerald-500" />
                    <p className="font-black text-slate-700 text-sm">Ôn Tập Từ Đã Học</p>
                    <p className="text-[11px] text-slate-400 font-semibold leading-snug">
                      {modeLearnedCount(learnStyleInfo, learnStyleMode)} từ đã {MODE_VERB[learnStyleMode]}
                    </p>
                  </button>
                  {learnStyleMode === 'flashcard' && (
                    <button
                      disabled={learnStyleInfo.unknownCount === 0}
                      onClick={() => {
                        setActiveMode('flashcard')
                        setReviewMode(true)
                        setUnknownReviewMode(true)
                        setFillInUnknownReviewMode(false)
                        setPendingTopicKey(learnStyleInfo.topicKey)
                        setLearnStyleTopicKey(null)
                        setStageSizeChoice(Math.min(Math.max(learnStyleInfo.unknownCount, 1), DEFAULT_STAGE_SIZE))
                        setCustomStageSize('')
                      }}
                      className="cartoon-card cursor-pointer p-4 bg-white text-center space-y-1.5 sm:col-span-2 disabled:opacity-40 disabled:cursor-not-allowed"
                    >
                      <AlertTriangle className="w-8 h-8 mx-auto text-amber-500" />
                      <p className="font-black text-slate-700 text-sm">Học Từ Không Biết</p>
                      <p className="text-[11px] text-slate-400 font-semibold leading-snug">
                        {learnStyleInfo.unknownCount > 0
                          ? `Ôn lại ${learnStyleInfo.unknownCount} từ đã đánh dấu "không biết"`
                          : 'Chưa có từ nào bị đánh dấu "không biết"'}
                      </p>
                    </button>
                  )}
                  {learnStyleMode === 'fill_in' && (
                    <button
                      disabled={(learnStyleInfo.fillInUnknownCount ?? 0) === 0}
                      onClick={() => {
                        const fillInUnknownN = learnStyleInfo.fillInUnknownCount ?? 0
                        setActiveMode('fill_in')
                        setReviewMode(true)
                        setUnknownReviewMode(false)
                        setFillInUnknownReviewMode(true)
                        setPendingTopicKey(learnStyleInfo.topicKey)
                        setLearnStyleTopicKey(null)
                        setStageSizeChoice(Math.min(Math.max(fillInUnknownN, 1), DEFAULT_STAGE_SIZE))
                        setCustomStageSize('')
                      }}
                      className="cartoon-card cursor-pointer p-4 bg-white text-center space-y-1.5 sm:col-span-2 disabled:opacity-40 disabled:cursor-not-allowed"
                    >
                      <Keyboard className="w-8 h-8 mx-auto text-amber-500" />
                      <p className="font-black text-slate-700 text-sm">Điền Từ Chưa Xong</p>
                      <p className="text-[11px] text-slate-400 font-semibold leading-snug">
                        {(learnStyleInfo.fillInUnknownCount ?? 0) > 0
                          ? `Ôn lại ${learnStyleInfo.fillInUnknownCount} từ đã điền sai hoặc chưa xong`
                          : 'Chưa có từ nào bị điền sai/chưa xong'}
                      </p>
                    </button>
                  )}
                </div>
                <button
                  onClick={() => setLearnStyleTopicKey(null)}
                  className="cursor-pointer text-xs font-bold text-slate-400 hover:text-slate-600 block mx-auto"
                >
                  Hủy
                </button>
              </div>
            </div>
          )}

          {importOpen && (
            <div
              className="fixed inset-0 bg-black/40 z-[999] flex items-center justify-center p-4"
              onClick={() => !importing && setImportOpen(false)}
            >
              <div
                className="cartoon-panel bg-white p-5 sm:p-6 max-w-lg w-full space-y-4 max-h-[calc(100dvh-2rem)] overflow-y-auto"
                onClick={(e) => e.stopPropagation()}
              >
                <h4 className="font-black text-slate-800 text-lg text-center flex items-center justify-center gap-2">
                  <FileSpreadsheet className="w-5 h-5 text-emerald-500" /> Import Từ Vựng Từ Excel
                </h4>

                <div className="space-y-1">
                  <label className="text-xs font-bold text-slate-500 block">Tên chủ đề</label>
                  <input
                    value={importName}
                    onChange={(e) => setImportName(e.target.value)}
                    placeholder={defaultTopicName()}
                    className="w-full px-3 py-2 border border-slate-200 rounded-xl focus:outline-none focus:ring-3 focus:ring-blue-100 font-bold text-sm"
                  />
                </div>

                <div className="space-y-1">
                  <label className="text-xs font-bold text-slate-500 block">File Excel (.xlsx, .xls)</label>
                  <input
                    type="file"
                    accept=".xlsx,.xls"
                    onChange={(e) => { setImportFile(e.target.files?.[0] || null); setImportMessage(null) }}
                    className="w-full text-sm font-semibold text-slate-600 file:mr-3 file:px-3 file:py-2 file:rounded-xl file:border-0 file:bg-blue-50 file:text-blue-600 file:font-black file:cursor-pointer"
                  />
                </div>

                <div className="bg-slate-50 border border-slate-100 rounded-2xl p-3 text-[11px] text-slate-500 font-semibold space-y-1">
                  <p className="font-black text-slate-600">Cấu trúc sheet đầu tiên:</p>
                  <p>STT (tuỳ chọn) | Hán tự | Pinyin | Nghĩa tiếng Việt | Ghi chú (tuỳ chọn) | Ví dụ (tuỳ chọn)</p>
                  <p>Ô Ví dụ ghi 3 dòng trong cùng 1 ô (Alt+Enter để xuống dòng): Hán tự, Pinyin, Nghĩa. Không có ví dụ thì lấy từ từ điển nếu có.</p>
                  <p>
                    <a href="/api/custom-topics/template" download className="text-blue-600 font-black underline inline-flex items-center gap-1">
                      <Download className="w-3 h-3" /> Tải file Excel mẫu
                    </a>
                  </p>
                  <p>Dòng thiếu pinyin sẽ tự sinh pinyin; dòng thiếu nghĩa sẽ lấy nghĩa từ từ điển nếu có, nếu không sẽ bị bỏ qua.</p>
                </div>

                {importMessage && (
                  <p
                    className={`text-xs font-bold rounded-xl px-3 py-2 ${
                      importMessage.type === 'error' ? 'bg-red-50 text-red-600' : 'bg-emerald-50 text-emerald-600'
                    }`}
                  >
                    {importMessage.text}
                  </p>
                )}

                <button
                  disabled={!importFile || importing}
                  onClick={handleImport}
                  className="cartoon-btn w-full py-3 text-sm flex items-center justify-center gap-2 disabled:opacity-40 disabled:pointer-events-none"
                >
                  <Upload className="w-4 h-4" /> {importing ? 'Đang import...' : 'Import'}
                </button>
                <button
                  disabled={importing}
                  onClick={() => setImportOpen(false)}
                  className="cursor-pointer text-xs font-bold text-slate-400 hover:text-slate-600 block mx-auto"
                >
                  Đóng
                </button>
              </div>
            </div>
          )}

          {groupModeModalOpen && (
            <div
              className="fixed inset-0 bg-black/40 z-[999] flex items-center justify-center p-4"
              onClick={() => setGroupModeModalOpen(false)}
            >
              <div
                className="cartoon-panel bg-white p-5 sm:p-6 max-w-lg w-full space-y-4 max-h-[calc(100dvh-2rem)] overflow-y-auto"
                onClick={(e) => e.stopPropagation()}
              >
                <h4 className="font-black text-slate-800 text-lg text-center">
                  🗂️ Ôn Tập {selectedGroupTopics.length} Chủ Đề — Chọn Chế Độ
                </h4>
                <p className="text-xs text-slate-500 font-semibold text-center -mt-2">
                  Chọn chế độ ôn cho các chủ đề đã chọn.
                </p>
                <label className="cartoon-card flex items-center gap-3 p-3 bg-white cursor-pointer">
                  <input
                    type="checkbox"
                    checked={groupAllWordsReviewMode}
                    onChange={(event) => setGroupAllWordsReviewMode(event.target.checked)}
                    className="h-4 w-4 accent-blue-600"
                  />
                  <span>
                    <span className="block font-black text-slate-700 text-sm">Ôn Tập Toàn Bộ</span>
                    <span className="block text-[11px] text-slate-400 font-semibold">
                      Dùng mọi từ của chủ đề đã chọn cho Nối Từ/Điền Từ, không cần Flashcard; chỉ từ trả lời đúng mới được tính vào tiến độ tương ứng.
                    </span>
                  </span>
                </label>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  {(['flashcard', 'matching', 'fill_in'] as StudyMode[]).map((m) => {
                    const meta = MODE_META[m]
                    const Icon = meta.icon
                    return (
                      <button
                        key={m}
                        onClick={() => {
                          setGroupMode(m)
                          if (m === 'flashcard') setGroupAllWordsReviewMode(false)
                          setGroupModeModalOpen(false)
                          setGroupSizeStep(true)
                          setGroupStageSizeChoice(Math.min(Math.max(groupLearnedTotal, 1), DEFAULT_STAGE_SIZE))
                          setGroupCustomStageSize('')
                        }}
                        className="cartoon-card cursor-pointer p-4 bg-white text-center space-y-1.5"
                      >
                        <Icon className="w-8 h-8 mx-auto text-blue-500" />
                        <p className="font-black text-slate-700 text-sm">{meta.label}</p>
                      </button>
                    )
                  })}
                </div>
                <button
                  onClick={() => setGroupModeModalOpen(false)}
                  className="cursor-pointer text-xs font-bold text-slate-400 hover:text-slate-600 block mx-auto"
                >
                  Hủy
                </button>
              </div>
            </div>
          )}
        </div>
      ) : step === 'flashcard' ? (
        <div className="space-y-6">
          <div className="flex justify-between items-center bg-white p-3 rounded-2xl border border-slate-200 shadow-sm">
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 rounded-xl bg-blue-50 flex items-center justify-center text-blue-500 shrink-0">
                {unknownReviewMode ? <AlertTriangle className="w-4 h-4" /> : <BookOpen className="w-4 h-4" />}
              </div>
              <span className="font-extrabold text-sm text-slate-500 uppercase">
                {unknownReviewMode
                  ? `${activeTopicInfo?.icon} ${activeTopicInfo?.label} · Ôn Tập Từ Không Biết`
                  : `${groupSessionActive ? `🗂️ Ôn Tập ${selectedGroupTopics.length} Chủ Đề` : `${activeTopicInfo?.icon} ${activeTopicInfo?.label}`} · Đợt ${stageNumber}/${totalStages} · ${reviewMode ? 'Ôn Tập' : 'Flashcard'}`}
              </span>
            </div>
            <button onClick={() => { setStep('select'); setReviewMode(false); setUnknownReviewMode(false); setGroupSessionActive(false) }} className="cursor-pointer font-extrabold text-xs text-red-500 hover:underline">
              Thoát
            </button>
          </div>

          {chainMode && <ChainStepTracker current={currentStageMode} />}

          <div className="space-y-2">
            <div className="flex justify-between text-xs font-black text-slate-500">
              <span>TIẾN ĐỘ: {flashIdx} / {stageWords.length} TỪ</span>
              <span>{Math.round((flashIdx / stageWords.length) * 100)}%</span>
            </div>
            <div className="h-3 w-full bg-slate-100 rounded-full overflow-hidden">
              <div
                className="h-full bg-gradient-to-r from-emerald-400 to-teal-400 rounded-full transition-all duration-300"
                style={{ width: `${(flashIdx / stageWords.length) * 100}%` }}
              />
            </div>
          </div>

          <Flashcard
            hanzi={stageWords[flashIdx].hanzi}
            pinyin={stageWords[flashIdx].pinyin}
            vietnamese={stageWords[flashIdx].vietnamese}
            isFlipped={isFlipped}
            onFlip={() => setIsFlipped(!isFlipped)}
            sttNumber={groupSessionActive ? undefined : wordRankMap[stageWords[flashIdx].id]}
            example={
              stageWords[flashIdx].example_hanzi
                ? {
                    sentence: stageWords[flashIdx].example_hanzi!,
                    pinyin: stageWords[flashIdx].example_pinyin || '',
                    translation: stageWords[flashIdx].example_vietnamese || '',
                  }
                : null
            }
          />

          <div className="flex justify-between items-center gap-4 max-w-lg mx-auto">
            <button
              onClick={handleFlashPrev}
              disabled={flashIdx === 0}
              className="cartoon-btn cartoon-btn-secondary px-4 py-3 text-sm flex items-center gap-2 disabled:opacity-30 disabled:pointer-events-none"
            >
              <ArrowLeft className="w-4 h-4" /> Trước đó
            </button>
            <button onClick={() => setIsFlipped(!isFlipped)} className="cartoon-btn cartoon-btn-secondary px-5 py-3 text-sm">
              Lật Thẻ
            </button>
          </div>
          <div className="flex justify-center items-center gap-3 max-w-lg mx-auto">
            <button
              onClick={handleMarkUnknown}
              className="cartoon-btn cartoon-btn-danger px-5 py-3 text-sm flex items-center gap-2 flex-1 justify-center"
            >
              <XCircle className="w-4 h-4" /> Không Biết
            </button>
            <button
              onClick={handleMarkKnown}
              className="cartoon-btn cartoon-btn-success px-5 py-3 text-sm flex items-center gap-2 flex-1 justify-center"
            >
              <CheckCircle className="w-4 h-4" /> Biết
            </button>
          </div>
        </div>
      ) : step === 'matching' ? (
        <div className="space-y-6">
          <div className="flex justify-between items-center bg-white p-3 rounded-2xl border border-slate-200 shadow-sm">
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 rounded-xl bg-indigo-50 flex items-center justify-center text-indigo-500 shrink-0">
                <Puzzle className="w-4 h-4" />
              </div>
              <div>
                <span className="font-black text-slate-800 block text-sm">{getMatchingTitle()}</span>
                <span className="text-[10px] text-slate-500 font-bold uppercase">
                  {groupSessionActive ? `🗂️ Ôn Tập ${selectedGroupTopics.length} Chủ Đề` : `${activeTopicInfo?.icon} ${activeTopicInfo?.label}`} · Đợt {stageNumber}/{totalStages} · Vòng {matchingRound + 1}/{Math.ceil(stageWords.length / ITEMS_PER_ROUND)}
                  {reviewMode ? ' · Ôn Tập' : ''}
                </span>
              </div>
            </div>
            <button onClick={() => { setStep('select'); setReviewMode(false); setGroupSessionActive(false) }} className="cursor-pointer font-extrabold text-xs text-red-500 hover:underline">
              Thoát
            </button>
          </div>

          {chainMode && <ChainStepTracker current={currentStageMode} />}

          <MatchingExercise vocabs={roundVocabs} matchType={matchingType} onComplete={handleMatchingRoundComplete} />
        </div>
      ) : step === 'fill_in' ? (
        <div className="space-y-6">
          <div className="flex justify-between items-center bg-white p-3 rounded-2xl border border-slate-200 shadow-sm">
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 rounded-xl bg-purple-50 flex items-center justify-center text-purple-500 shrink-0">
                <Keyboard className="w-4 h-4" />
              </div>
              <span className="font-extrabold text-sm text-slate-500 uppercase">
                {fillInUnknownReviewMode
                  ? `${activeTopicInfo?.icon} ${activeTopicInfo?.label} · Ôn Tập Điền Từ Chưa Xong`
                  : `${groupSessionActive ? `🗂️ Ôn Tập ${selectedGroupTopics.length} Chủ Đề` : `${activeTopicInfo?.icon} ${activeTopicInfo?.label}`} · Đợt ${stageNumber}/${totalStages} · ${reviewMode ? 'Ôn Tập' : 'Điền Từ'}`}
              </span>
            </div>
            <button onClick={() => { setStep('select'); setReviewMode(false); setFillInUnknownReviewMode(false); setGroupSessionActive(false) }} className="cursor-pointer font-extrabold text-xs text-red-500 hover:underline">
              Thoát
            </button>
          </div>

          {chainMode && <ChainStepTracker current={currentStageMode} />}

          <FillInExercise words={stageWords} onComplete={handleFillInSubmit} />
        </div>
      ) : (
        <div className="space-y-6">
          <div className="cartoon-card bg-white p-8 text-center space-y-6 animate-float max-w-md mx-auto">
            <div className="w-20 h-20 bg-emerald-100 rounded-full shadow-md flex items-center justify-center text-emerald-500 mx-auto">
              {unknownReviewMode ? <AlertTriangle className="w-12 h-12" /> : reviewMode ? <RotateCcw className="w-12 h-12" /> : topicFullyComplete ? <Trophy className="w-12 h-12" /> : <CheckCircle className="w-12 h-12" />}
            </div>

            <div className="space-y-2">
              <h3 className="text-3xl font-black text-slate-800">
                {reviewMode ? 'Ôn Tập Xong! 🎉' : topicFullyComplete ? 'Hoàn Thành Toàn Bộ! 🎉' : `Xong Đợt ${stageNumber}! 🎉`}
              </h3>
              <p className="text-slate-500 font-bold">
                {fillInUnknownReviewMode
                  ? fillInUnknownRemaining > 0
                    ? `Còn ${fillInUnknownRemaining} từ vẫn chưa điền đúng trong chủ đề ${activeTopicInfo?.label}.`
                    : `Bạn đã điền đúng hết các từ "chưa xong" trong chủ đề ${activeTopicInfo?.label}! 🎉`
                  : unknownReviewMode
                  ? unknownRemaining > 0
                    ? `Còn ${unknownRemaining} từ vẫn chưa biết trong chủ đề ${activeTopicInfo?.label}.`
                    : `Bạn đã học hết các từ "chưa biết" trong chủ đề ${activeTopicInfo?.label}! 🎉`
                  : groupSessionActive
                  ? allWordsReviewMode
                    ? `Bạn đã ôn tập toàn bộ từ trong ${selectedGroupTopics.length} chủ đề đã chọn. Tiến độ học không bị thay đổi.`
                    : `Bạn đã ôn tập lại các từ đã học bằng Flashcard trong ${selectedGroupTopics.length} chủ đề đã chọn.`
                  : reviewMode
                  ? allWordsReviewMode
                    ? `Bạn đã ôn tập toàn bộ từ trong chủ đề ${activeTopicInfo?.label}. Tiến độ học không bị thay đổi.`
                    : `Bạn đã ôn tập lại các từ đã học trong chủ đề ${activeTopicInfo?.label}.`
                  : topicFullyComplete
                  ? `Chúc mừng! Bạn đã ${MODE_META[activeMode].label.toLowerCase()} hết chủ đề ${activeTopicInfo?.label}.`
                  : `Còn ${totalStages - stageNumber} đợt nữa để hoàn thành ${MODE_META[activeMode].label.toLowerCase()} chủ đề này.`}
              </p>
              <span className="inline-block text-xs font-black px-3 py-1 rounded-full bg-blue-50 text-blue-600">
                {reviewMode ? `Đã ôn tập ${stageWords.length} từ` : `+${stageWords.length} từ đã học trong đợt này`}
              </span>
            </div>

            {reviewMode ? (
              <div className="flex flex-col gap-2">
                {(fillInUnknownReviewMode ? fillInUnknownRemaining > 0 : unknownReviewMode ? unknownRemaining > 0 : true) && (
                  <button
                    onClick={() =>
                      groupSessionActive
                        ? startGroupReview(stageSize)
                        : activeTopicKey &&
                          (fillInUnknownReviewMode
                            ? startFillInUnknownReview(activeTopicKey, stageSize)
                            : unknownReviewMode
                            ? startTopic(activeTopicKey, 'flashcard', stageSize, false, true)
                            : startTopic(activeTopicKey, activeMode, stageSize, true, false, allWordsReviewMode))
                    }
                    className="cartoon-btn w-full py-3 text-sm flex items-center justify-center gap-2"
                  >
                    <RotateCcw className="w-4 h-4" /> Ôn Tập Lại
                  </button>
                )}
                <button
                  onClick={() => {
                    setStep('select')
                    setReviewMode(false)
                    setFillInUnknownReviewMode(false)
                    setUnknownReviewMode(false)
                    setGroupSessionActive(false)
                    if (groupSessionActive) {
                      setGroupPickMode(false)
                      setSelectedGroupTopics([])
                    }
                    loadTopicInfos()
                  }}
                  className="cartoon-btn cartoon-btn-secondary w-full py-3 text-sm"
                >
                  {modeSelectTopicKey ? 'Quay Lại Chủ Đề' : 'Quay Lại Chọn Chủ Đề'}
                </button>
              </div>
            ) : topicFullyComplete ? (
              <div className="flex flex-col gap-2">
                <button
                  onClick={() => activeTopicKey && restartMode(activeTopicKey, activeMode)}
                  className="cartoon-btn w-full py-3 text-sm flex items-center justify-center gap-2"
                >
                  <RotateCcw className="w-4 h-4" /> Học Lại Từ Đầu
                </button>
                <button
                  onClick={() => { setStep('select'); loadTopicInfos() }}
                  className="cartoon-btn cartoon-btn-secondary w-full py-3 text-sm"
                >
                  {modeSelectTopicKey ? 'Quay Lại Chủ Đề' : 'Quay Lại Chọn Chủ Đề'}
                </button>
              </div>
            ) : (
              <div className="flex flex-col gap-2">
                <button onClick={continueNextStage} className="cartoon-btn w-full py-3 text-sm flex items-center justify-center gap-2">
                  Học Đợt Tiếp Theo <ArrowRight className="w-4 h-4" />
                </button>
                <button
                  onClick={() => { setStep('select'); loadTopicInfos() }}
                  className="cartoon-btn cartoon-btn-secondary w-full py-3 text-sm"
                >
                  {modeSelectTopicKey ? 'Quay Lại Chủ Đề' : 'Quay Lại Chọn Chủ Đề'}
                </button>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
