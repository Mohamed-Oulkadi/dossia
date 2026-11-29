/**
 * Browser-side audio utilities for converting recorded microphone Blobs (WebM/MP4/OGG)
 * into clean 16kHz mono PCM Float32Array and 16-bit WAV Blobs for Speech-to-Text engines.
 */

const TARGET_SAMPLE_RATE = 16000

/**
 * Decodes a recorded media Blob and resamples it to 16kHz mono Float32 PCM samples.
 * Returns null if Web Audio decoding fails or the audio is empty.
 */
export async function decodeAudioTo16kMono(blob: Blob): Promise<Float32Array | null> {
  if (!blob || blob.size === 0 || typeof window === 'undefined') {
    return null
  }

  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
  if (!AudioCtx) {
    return null
  }

  const audioCtx = new AudioCtx()
  try {
    const arrayBuffer = await blob.arrayBuffer()
    const decoded = await audioCtx.decodeAudioData(arrayBuffer.slice(0))
    if (!decoded || decoded.length === 0) {
      return null
    }

    const targetLength = Math.max(1, Math.ceil(decoded.duration * TARGET_SAMPLE_RATE))

    if (typeof OfflineAudioContext !== 'undefined') {
      const offlineCtx = new OfflineAudioContext(1, targetLength, TARGET_SAMPLE_RATE)
      const source = offlineCtx.createBufferSource()
      source.buffer = decoded
      source.connect(offlineCtx.destination)
      source.start(0)
      const rendered = await offlineCtx.startRendering()
      return rendered.getChannelData(0)
    }

    // Manual linear downsampling fallback if OfflineAudioContext is unavailable
    const channelData = decoded.getChannelData(0)
    const ratio = decoded.sampleRate / TARGET_SAMPLE_RATE
    const out = new Float32Array(targetLength)
    for (let i = 0; i < targetLength; i++) {
      const srcIdx = Math.min(channelData.length - 1, Math.floor(i * ratio))
      out[i] = channelData[srcIdx]
    }
    return out
  } catch {
    return null
  } finally {
    audioCtx.close().catch(() => {})
  }
}

/**
 * Encodes 16kHz mono Float32 PCM samples into a standard RIFF WAVE (PCM 16-bit) Blob.
 */
export function encodePcm16WavBlob(samples: Float32Array, sampleRate = TARGET_SAMPLE_RATE): Blob {
  const buffer = new ArrayBuffer(44 + samples.length * 2)
  const view = new DataView(buffer)

  const writeString = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i++) {
      view.setUint8(offset + i, text.charCodeAt(i))
    }
  }

  writeString(0, 'RIFF')
  view.setUint32(4, 36 + samples.length * 2, true)
  writeString(8, 'WAVE')
  writeString(12, 'fmt ')
  view.setUint32(16, 16, true) // PCM chunk size
  view.setUint16(20, 1, true) // AudioFormat = 1 (PCM)
  view.setUint16(22, 1, true) // NumChannels = 1 (mono)
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * 2, true) // ByteRate = sampleRate * 1 * 16/8
  view.setUint16(32, 2, true) // BlockAlign = 2
  view.setUint16(34, 16, true) // BitsPerSample = 16
  writeString(36, 'data')
  view.setUint32(40, samples.length * 2, true)

  let offset = 44
  for (let i = 0; i < samples.length; i++) {
    const clamped = Math.max(-1, Math.min(1, samples[i]))
    view.setInt16(offset, clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff, true)
    offset += 2
  }

  return new Blob([view], { type: 'audio/wav' })
}
