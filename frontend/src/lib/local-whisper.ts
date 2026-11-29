import { decodeAudioTo16kMono } from './audio-wav'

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
 * Runs local in-browser Whisper transcription on a recorded audio Blob via Web Worker.
 * Reports progress messages for first-time model initialization.
 */
export async function transcribeAudioLocally(
  blob: Blob,
  onProgress?: (statusText: string) => void
): Promise<string> {
  const pcm16k = await decodeAudioTo16kMono(blob)
  if (!pcm16k || pcm16k.length === 0) {
    return ''
  }

  // Copy samples so transferring the buffer detaches only the copy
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
    worker.postMessage({ id: requestId, audio: transferable }, [transferable.buffer])
  })
}
