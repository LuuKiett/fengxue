const PREFERRED_TAIWAN_VOICE_NAMES = [
  'Mei-Jia',
  'Hanhan',
  'Zhiwei',
  'Yating',
  '國語（臺灣）',
]

const VOICE_LOAD_TIMEOUT_MS = 1500

let voicesPromise: Promise<SpeechSynthesisVoice[]> | null = null
let latestRequestId = 0

function isTaiwanMandarin(voice: SpeechSynthesisVoice) {
  const lang = voice.lang.replace(/_/g, '-')
  return /^zh-(?:hant-)?tw(?:-|$)/i.test(lang)
}

function pickVoice(voices: SpeechSynthesisVoice[]) {
  const chineseVoices = voices.filter((voice) => voice.lang.toLowerCase().startsWith('zh'))
  const taiwanVoices = chineseVoices.filter(isTaiwanMandarin)

  for (const name of PREFERRED_TAIWAN_VOICE_NAMES) {
    const match = taiwanVoices.find((voice) => voice.name.includes(name))
    if (match) return match
  }

  return (
    taiwanVoices.find((voice) => voice.default) ??
    taiwanVoices[0] ??
    chineseVoices.find((voice) => voice.default) ??
    chineseVoices[0] ??
    null
  )
}

function loadVoices(synthesis: SpeechSynthesis): Promise<SpeechSynthesisVoice[]> {
  const availableVoices = synthesis.getVoices()
  if (availableVoices.length > 0) return Promise.resolve(availableVoices)
  if (voicesPromise) return voicesPromise

  const promise = new Promise<SpeechSynthesisVoice[]>((resolve) => {
    let timeoutId: number | null = null

    const finish = (voices: SpeechSynthesisVoice[]) => {
      if (timeoutId !== null) window.clearTimeout(timeoutId)
      synthesis.removeEventListener('voiceschanged', onVoicesChanged)
      resolve(voices)
    }

    const onVoicesChanged = () => {
      const voices = synthesis.getVoices()
      if (voices.length > 0) finish(voices)
    }

    synthesis.addEventListener('voiceschanged', onVoicesChanged)
    timeoutId = window.setTimeout(
      () => finish(synthesis.getVoices()),
      VOICE_LOAD_TIMEOUT_MS,
    )
    onVoicesChanged()
  })

  voicesPromise = promise
  void promise.then(() => {
    if (voicesPromise === promise) voicesPromise = null
  })

  return promise
}

export interface SpeakOptions {
  rate?: number
  pitch?: number
}

/** Speaks Chinese using a Taiwan-Mandarin voice when the device provides one. */
export function speak(text: string, options: SpeakOptions = {}) {
  if (typeof window === 'undefined') return
  if (!text.trim()) return

  if (!('speechSynthesis' in window) || typeof SpeechSynthesisUtterance === 'undefined') {
    console.error('Speech synthesis is not supported by this browser.')
    return
  }

  const synthesis = window.speechSynthesis
  const requestId = ++latestRequestId

  if (synthesis.paused) synthesis.resume()

  const utterance = new SpeechSynthesisUtterance(text)
  utterance.lang = 'zh-TW'
  utterance.rate = options.rate ?? 0.85
  if (options.pitch !== undefined) utterance.pitch = options.pitch
  utterance.onerror = (event) => {
    if (event.error !== 'canceled' && event.error !== 'interrupted') {
      console.error('Chinese speech synthesis failed:', event.error)
    }
  }

  const play = (voices: SpeechSynthesisVoice[]) => {
    if (requestId !== latestRequestId) return

    const voice = pickVoice(voices)
    if (voice) {
      utterance.voice = voice
      if (!isTaiwanMandarin(voice)) {
        console.warn(
          `No Taiwan-Mandarin voice is available; using ${voice.lang} voice "${voice.name}".`,
        )
      }
    } else {
      console.error('No Chinese speech voice is available on this device.')
      return
    }

    if (synthesis.speaking || synthesis.pending) {
      synthesis.cancel()
      window.setTimeout(() => {
        if (requestId === latestRequestId) synthesis.speak(utterance)
      }, 120)
      return
    }

    synthesis.speak(utterance)
  }

  void loadVoices(synthesis).then(play)
}
