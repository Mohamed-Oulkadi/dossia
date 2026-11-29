/**
 * Dedicated Web Worker for local in-browser Whisper Speech-to-Text fallback.
 * Only loaded dynamically when browser Web Speech API and backend STT are unavailable.
 */

type TranscriberFn = (
  audio: Float32Array,
  options?: Record<string, unknown>
) => Promise<{ text?: string } | Array<{ text?: string }>>

let transcriberPromise: Promise<TranscriberFn> | null = null

const TRANSFORMERS_CDN_URL =
  'https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.5.1/dist/transformers.min.js'
const WHISPER_MODEL_ID = 'Xenova/whisper-tiny'

interface WorkerProgressEvent {
  status?: string
  progress?: number
  file?: string
}

async function getTranscriber(onProgress: (info: WorkerProgressEvent) => void): Promise<TranscriberFn> {
  if (!transcriberPromise) {
    transcriberPromise = (async () => {
      const mod = (await import(/* @vite-ignore */ TRANSFORMERS_CDN_URL)) as {
        env: {
          allowLocalModels: boolean
          useBrowserCache: boolean
        }
        pipeline: (
          task: string,
          model: string,
          options?: Record<string, unknown>
        ) => Promise<TranscriberFn>
      }

      mod.env.allowLocalModels = false
      mod.env.useBrowserCache = true

      return await mod.pipeline('automatic-speech-recognition', WHISPER_MODEL_ID, {
        dtype: 'q8',
        progress_callback: (evt: WorkerProgressEvent) => {
          onProgress(evt)
        },
      })
    })().catch((err) => {
      transcriberPromise = null
      throw err
    })
  }
  return transcriberPromise
}

self.addEventListener('message', async (event: MessageEvent<{ id: number; audio: Float32Array }>) => {
  const { id, audio } = event.data
  try {
    self.postMessage({ id, type: 'status', message: 'Chargement du moteur de transcription local…' })

    const transcriber = await getTranscriber((info) => {
      if (typeof info.progress === 'number') {
        self.postMessage({
          id,
          type: 'progress',
          progress: Math.round(info.progress),
          file: info.file,
        })
      }
    })

    self.postMessage({ id, type: 'status', message: 'Transcription de la dictée en cours…' })
    const result = await transcriber(audio, {
      task: 'transcribe',
      chunk_length_s: 30,
      stride_length_s: 5,
    })

    const text = Array.isArray(result)
      ? result.map((chunk) => chunk?.text ?? '').join(' ').trim()
      : (result?.text ?? '').trim()

    self.postMessage({ id, type: 'result', text })
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Erreur lors de la transcription locale.'
    self.postMessage({ id, type: 'error', message })
  }
})
