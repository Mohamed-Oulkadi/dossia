/**
 * Browser-side audio utilities for converting recorded microphone Blobs (WebM/MP4/OGG)
 * into clean 16kHz mono PCM Float32Array, trimming silence, detecting dead mics, and
 * encoding 16-bit WAV Blobs for deterministic Speech-to-Text engines.
 */

const TARGET_SAMPLE_RATE = 16000

export interface PreparedPcmAudio {
  pcm: Float32Array
  trimmedPcm: Float32Array
  peak: number
  rms: number
  hasSpeech: boolean
}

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
 * Measures signal energy (peak / RMS) and trims leading/trailing silence so ASR engines
 * do not hallucinate subtitles over blank audio segments.
 */
export function analyzeAndTrimPcm16k(
  samples: Float32Array,
  sampleRate = TARGET_SAMPLE_RATE
): PreparedPcmAudio {
  if (samples.length === 0) {
    return { pcm: samples, trimmedPcm: samples, peak: 0, rms: 0, hasSpeech: false }
  }

  let peak = 0
  let sumSq = 0
  for (let i = 0; i < samples.length; i++) {
    const abs = Math.abs(samples[i])
    if (abs > peak) peak = abs
    sumSq += samples[i] * samples[i]
  }
  const rms = Math.sqrt(sumSq / samples.length)
  const hasSpeech = peak >= 0.006 || rms >= 0.0012

  if (!hasSpeech) {
    return { pcm: samples, trimmedPcm: samples, peak, rms, hasSpeech: false }
  }

  const threshold = Math.max(0.004, peak * 0.03)
  const padSamples = Math.floor(sampleRate * 0.25)

  let startIdx = 0
  while (startIdx < samples.length && Math.abs(samples[startIdx]) < threshold) {
    startIdx += 1
  }

  let endIdx = samples.length - 1
  while (endIdx > startIdx && Math.abs(samples[endIdx]) < threshold) {
    endIdx -= 1
  }

  const paddedStart = Math.max(0, startIdx - padSamples)
  const paddedEnd = Math.min(samples.length, endIdx + padSamples + 1)
  const trimmedPcm = samples.slice(paddedStart, paddedEnd)

  return {
    pcm: samples,
    trimmedPcm: trimmedPcm.length > 0 ? trimmedPcm : samples,
    peak,
    rms,
    hasSpeech: true,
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
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * 2, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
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
