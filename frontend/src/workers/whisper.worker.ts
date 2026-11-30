/**
 * Dedicated Web Worker for local in-browser acoustic Whisper Speech-to-Text.
 * Pure acoustic ASR (zero conversational answering): literally transcribes spoken audio.
 */

type TranscriberFn = (
  audio: Float32Array,
  options?: Record<string, unknown>
) => Promise<{ text?: string } | Array<{ text?: string }>>

let transcriberPromise: Promise<TranscriberFn> | null = null

const TRANSFORMERS_CDN_URL =
  'https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.5.1/dist/transformers.min.js'

// Verified ONNX int8 weights (encoder_model_int8.onnx + decoder_model_merged_int8.onnx)
const WHISPER_MODEL_ID = 'onnx-community/whisper-tiny'

interface WorkerProgressEvent {
  status?: string
  progress?: number
  file?: string
}

interface WorkerRequestPayload {
  id: number
  action: 'preload' | 'transcribe'
  audio?: Float32Array
}

function cleanWhisperTranscript(raw: string): string {
  let cleaned = raw
    .replace(/\[(?:BLANK_AUDIO|SILENCE|MUSIC|NOISE|INAUDIBLE|APPLAUSE|LAUGHTER|BRUIT|MUSIQUE|SILENCE)[^\]]*\]/gi, ' ')
    .replace(/\((?:music|musique|applause|applaudissements|silence|bruit|inaudible|sous-titr[^)]*)\)/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim()

  const lower = cleaned.toLowerCase().replace(/[.!?…]+$/g, '').trim()
  if (
    lower === 'sous-titres réalisés par la communauté d\'amara.org' ||
    lower === 'sous-titres par amara.org' ||
    lower === 'thanks for watching' ||
    lower === 'thank you for watching' ||
    lower === 'you'
  ) {
    return ''
  }

  return cleaned
}

async function getTranscriber(onProgress?: (info: WorkerProgressEvent) => void): Promise<TranscriberFn> {
  if (!transcriberPromise) {
    transcriberPromise = (async () => {
      const mod = (await import(/* @vite-ignore */ TRANSFORMERS_CDN_URL)) as {
        env: {
          allowLocalModels: boolean
          useBrowserCache: boolean
          backends?: {
            onnx?: {
              wasm?: {
                numThreads?: number
              }
            }
          }
        }
        pipeline: (
          task: string,
          model: string,
          options?: Record<string, unknown>
        ) => Promise<TranscriberFn>
      }

      mod.env.allowLocalModels = false
      mod.env.useBrowserCache = true
      if (mod.env.backends?.onnx?.wasm) {
        mod.env.backends.onnx.wasm.numThreads = 1
      }

      return await mod.pipeline('automatic-speech-recognition', WHISPER_MODEL_ID, {
        dtype: 'q8',
        device: 'wasm',
        progress_callback: (evt: WorkerProgressEvent) => {
          onProgress?.(evt)
        },
      })
    })().catch((err) => {
      transcriberPromise = null
      throw err
    })
  }
  return transcriberPromise
}

self.addEventListener('message', async (event: MessageEvent<WorkerRequestPayload>) => {
  const { id, action, audio } = event.data

  if (action === 'preload') {
    try {
      await getTranscriber()
      self.postMessage({ id, type: 'preloaded' })
    } catch {
      self.postMessage({ id, type: 'preload-ignored' })
    }
    return
  }

  if (!audio || audio.length === 0) {
    self.postMessage({ id, type: 'result', text: '' })
    return
  }

  try {
    self.postMessage({ id, type: 'status', message: 'Chargement du moteur vocal local…' })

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

    self.postMessage({ id, type: 'status', message: 'Transcription littérale en cours…' })

    const result = await transcriber(audio, {
      task: 'transcribe',
      temperature: 0,
      do_sample: false,
      condition_on_previous_text: false,
      no_repeat_ngram_size: 3,
      chunk_length_s: 30,
      stride_length_s: 5,
    })

    const rawText = Array.isArray(result)
      ? result.map((chunk) => chunk?.text ?? '').join(' ')
      : (result?.text ?? '')

    const cleanedText = cleanWhisperTranscript(rawText)
    self.postMessage({ id, type: 'result', text: cleanedText })
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Erreur lors de la transcription locale.'
    self.postMessage({ id, type: 'error', message })
  }
})
