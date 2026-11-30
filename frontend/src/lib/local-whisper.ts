import { analyzeAndTrimPcm16k, decodeAudioTo16kMono } from './audio-wav'

let workerInstance: Worker | null = null
let requestSeq = 0

function getWhisperWorker(): Worker {
  if (!workerInstance) {
    workerInstance = new Worker(new URL('../workers/whisper.worker.ts', import.meta.url), {
      type: 'module',
    })
  }
  return workerInstance
}

/**
 * Quietly pre-warms the local Whisper worker while the user speaks if Web Speech API
 * is unavailable or errored, minimizing wait time on "1. Terminer".
 */
export function warmUpLocalWhisper(): void {
  if (typeof window === 'undefined' || typeof Worker === 'undefined') {
    return
  }
  try {
    const worker = getWhisperWorker()
    const requestId = ++requestSeq
    worker.postMessage({ id: requestId, action: 'preload' })
  } catch {
    // Non-fatal pre-warm attempt
  }
}

/**
 * Transcribes 16kHz mono PCM Float32Array samples locally inside the Whisper Web Worker.
 */
export async function transcribePcmLocally(
  pcm16k: Float32Array,
  onProgress?: (statusText: string) => void
): Promise<string> {
  if (!pcm16k || pcm16k.length === 0) {
    return ''
  }

  const transferable = new Float32Array(pcm16k)
  const worker = getWhisperWorker()
  const requestId = ++requestSeq

  return new Promise<string>((resolve, reject) => {
    const handleMessage = (
      event: MessageEvent<{
        id: number
        type: 'status' | 'progress' | 'result' | 'error'
        text?: string
        message?: string
        progress?: number
      }>
    ) => {
      const payload = event.data
      if (!payload || payload.id !== requestId) return

      if (payload.type === 'status' && payload.message) {
        onProgress?.(payload.message)
      } else if (payload.type === 'progress' && typeof payload.progress === 'number') {
        onProgress?.(`Chargement du modèle vocal local… ${payload.progress}%`)
      } else if (payload.type === 'result') {
        cleanup()
        resolve((payload.text ?? '').trim())
      } else if (payload.type === 'error') {
        cleanup()
        reject(new Error(payload.message || 'Échec de la transcription locale'))
      }
    }

    const handleError = (err: ErrorEvent) => {
      cleanup()
      reject(new Error(err.message || 'Erreur Web Worker de transcription'))
    }

    const cleanup = () => {
      worker.removeEventListener('message', handleMessage)
      worker.removeEventListener('error', handleError)
    }

    worker.addEventListener('message', handleMessage)
    worker.addEventListener('error', handleError)
    worker.postMessage({ id: requestId, action: 'transcribe', audio: transferable }, [
      transferable.buffer,
    ])
  })
}

/**
 * Decodes, trims silence, and runs local in-browser Whisper transcription on a Blob.
 */
export async function transcribeAudioLocally(
  blob: Blob,
  onProgress?: (statusText: string) => void
): Promise<string> {
  const pcm16k = await decodeAudioTo16kMono(blob)
  if (!pcm16k) {
    return ''
  }
  const analyzed = analyzeAndTrimPcm16k(pcm16k, 16000)
  if (!analyzed.hasSpeech) {
    return ''
  }
  return transcribePcmLocally(analyzed.trimmedPcm, onProgress)
}
