import { useState, useRef, useCallback, useEffect } from 'react'
import { useMutation } from '@tanstack/react-query'
import { apiClient } from '@/lib/api-client'
import {
  analyzeAndTrimPcm16k,
  decodeAudioTo16kMono,
  encodePcm16WavBlob,
} from '@/lib/audio-wav'
import {
  transcribeAudioLocally,
  transcribePcmLocally,
  warmUpLocalWhisper,
} from '@/lib/local-whisper'
import { toast } from 'sonner'

export interface ExtractedMedication {
  matchedCatalogId?: string | null
  medicationName: string
  dosage: string
  duration: string
  instructions?: string
  matchedInMoroccanCatalog: boolean
}

export interface VoiceConsultationExtract {
  rawTranscript: string
  motif: string
  clinicalNotes: string
  diagnosis: string
  bloodPressure: string | null
  weightKg: number | null
  heartRateBpm: number | null
  medications: ExtractedMedication[]
  suggestedBilans: string[]
}

export type VoiceScribeState =
  | 'IDLE'
  | 'RECORDING'
  | 'TRANSCRIBING'
  | 'REVIEW'
  | 'PROCESSING'
  | 'OFF_TOPIC'
  | 'COMPLETED'
  | 'ERROR'

export interface UseVoiceScribeOptions {
  onSuccess?: (data: VoiceConsultationExtract) => void
  onError?: (error: Error) => void
}

export function hasClinicalExtractContent(data: VoiceConsultationExtract | null): boolean {
  if (!data) return false
  return Boolean(
    data.motif?.trim() ||
    data.clinicalNotes?.trim() ||
    data.diagnosis?.trim() ||
    data.bloodPressure?.trim() ||
    (data.weightKg !== null && data.weightKg !== undefined) ||
    (data.heartRateBpm !== null && data.heartRateBpm !== undefined) ||
    (data.medications && data.medications.length > 0) ||
    (data.suggestedBilans && data.suggestedBilans.length > 0)
  )
}

type SpeechRecognitionCtor = new () => {
  continuous: boolean
  interimResults: boolean
  lang: string
  maxAlternatives: number
  onresult: ((event: { results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal?: boolean }> }) => void) | null
  onerror: ((event: { error: string }) => void) | null
  onend: (() => void) | null
  start: () => void
  stop: () => void
  abort: () => void
}

export function useVoiceScribe(options?: UseVoiceScribeOptions) {
  const [state, setState] = useState<VoiceScribeState>('IDLE')
  const [recordingSeconds, setRecordingSeconds] = useState(0)
  const [audioLevel, setAudioLevel] = useState(0)
  const [extractedData, setExtractedData] = useState<VoiceConsultationExtract | null>(null)
  const [error, setError] = useState<Error | null>(null)
  const [transcriptionStatus, setTranscriptionStatus] = useState('')
  const [isSpeechApiActive, setIsSpeechApiActive] = useState(false)
  const [silenceDetected, setSilenceDetected] = useState(false)

  const mediaRecorderRef = useRef<MediaRecorder | null>(null)
  const audioChunksRef = useRef<Blob[]>([])
  const lastAudioBlobRef = useRef<Blob | null>(null)
  const [hasRecordedAudio, setHasRecordedAudio] = useState(false)
  const streamRef = useRef<MediaStream | null>(null)
  const audioContextRef = useRef<AudioContext | null>(null)
  const analyserRef = useRef<AnalyserNode | null>(null)
  const animFrameRef = useRef<number | null>(null)
  const timerIntervalRef = useRef<number | null>(null)

  const speechRecognitionRef = useRef<InstanceType<SpeechRecognitionCtor> | null>(null)
  const committedTranscriptRef = useRef<string>('')
  const sessionTranscriptRef = useRef<string>('')
  const speechTranscriptRef = useRef<string>('')
  const recognitionErrorRef = useRef<string | null>(null)
  const isRecordingActiveRef = useRef<boolean>(false)
  const isStoppingRef = useRef<boolean>(false)
  const transcriptionRunIdRef = useRef<number>(0)
  const [liveTranscript, setLiveTranscript] = useState<string>('')

  // Step 2 API Mutation: Validate medical content & extract structured fields when user clicks "2. Remplir"
  const scribeMutation = useMutation<
    VoiceConsultationExtract,
    Error,
    { audioBlob?: Blob | null; transcript?: string; consultationId?: string; onFilled?: () => void }
  >({
    mutationFn: async ({ audioBlob, transcript, consultationId }) => {
      const formData = new FormData()
      // Only send audio binary if we do NOT already have a clean reviewed transcript (avoids redundant upload)
      const hasCleanTranscript = Boolean(transcript && transcript.trim() !== '')
      if (!hasCleanTranscript && audioBlob && audioBlob.size > 0) {
        const ext = audioBlob.type.includes('wav') ? 'wav' : 'webm'
        formData.append('audio', audioBlob, `dictee_medicale.${ext}`)
      }
      if (hasCleanTranscript && transcript) {
        formData.append('transcript', transcript.trim())
      }
      if (
        consultationId &&
        typeof consultationId === 'string' &&
        consultationId.trim() !== '' &&
        consultationId !== '[object Object]' &&
        consultationId !== 'undefined' &&
        consultationId !== 'null'
      ) {
        formData.append('consultationId', consultationId.trim())
      }

      const response = await apiClient.post<VoiceConsultationExtract>(
        '/consultations/voice-scribe/fr',
        formData,
        {
          headers: {
            'Content-Type': 'multipart/form-data',
          },
          timeout: 75000,
        }
      )
      return response.data
    },
    onSuccess: (data, variables) => {
      const preservedTranscript = (data.rawTranscript || speechTranscriptRef.current || '').trim()
      if (preservedTranscript) {
        speechTranscriptRef.current = preservedTranscript
        setLiveTranscript(preservedTranscript)
      }

      const normalizedData: VoiceConsultationExtract = {
        ...data,
        rawTranscript: preservedTranscript,
      }

      if (!hasClinicalExtractContent(normalizedData)) {
        setExtractedData(normalizedData)
        setState('OFF_TOPIC')
        toast.warning('Dictée hors sujet', {
          description: 'Aucune information clinique détectée. Le formulaire n’a pas été modifié.',
        })
        return
      }

      setExtractedData(normalizedData)
      setState('COMPLETED')
      toast.success('Formulaire rempli depuis la dictée !', {
        description: `${normalizedData.medications.length} médicament(s) identifié(s) · Constantes extraites`,
      })
      options?.onSuccess?.(normalizedData)
      variables.onFilled?.()
    },
    onError: (err) => {
      setState('ERROR')
      setError(err)
      toast.error('Erreur lors de l’analyse de la dictée vocale', {
        description: err.message || 'Veuillez vérifier votre micro et réessayer.',
      })
      options?.onError?.(err)
    },
  })

  // Audio level analyzer loop
  const startAudioAnalyzer = (stream: MediaStream) => {
    try {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext
      const audioCtx = new AudioCtx()
      audioContextRef.current = audioCtx

      const analyser = audioCtx.createAnalyser()
      analyser.fftSize = 64
      analyserRef.current = analyser

      const source = audioCtx.createMediaStreamSource(stream)
      source.connect(analyser)

      const bufferLength = analyser.frequencyBinCount
      const dataArray = new Uint8Array(bufferLength)

      const updateLevel = () => {
        if (!analyserRef.current) return
        analyserRef.current.getByteFrequencyData(dataArray)
        let sum = 0
        for (let i = 0; i < bufferLength; i++) {
          sum += dataArray[i]
        }
        const avg = sum / bufferLength
        setAudioLevel(Math.min(1, avg / 128))
        animFrameRef.current = requestAnimationFrame(updateLevel)
      }

      updateLevel()
    } catch (e) {
      console.warn('AudioContext not available for waveform visualizer', e)
    }
  }

  // Cleanup helper
  const cleanupMediaResources = useCallback(() => {
    if (animFrameRef.current) {
      cancelAnimationFrame(animFrameRef.current)
      animFrameRef.current = null
    }
    if (timerIntervalRef.current) {
      clearInterval(timerIntervalRef.current)
      timerIntervalRef.current = null
    }
    if (speechRecognitionRef.current) {
      try {
        speechRecognitionRef.current.onend = null
        speechRecognitionRef.current.abort()
      } catch {
        // Ignore abort cleanup error
      }
      speechRecognitionRef.current = null
    }
    if (audioContextRef.current && audioContextRef.current.state !== 'closed') {
      audioContextRef.current.close().catch(() => {})
      audioContextRef.current = null
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop())
      streamRef.current = null
    }
    setAudioLevel(0)
  }, [])

  const launchSpeechRecognitionSession = useCallback(() => {
    const win = window as unknown as {
      SpeechRecognition?: SpeechRecognitionCtor
      webkitSpeechRecognition?: SpeechRecognitionCtor
    }
    const SpeechRecognition = win.SpeechRecognition || win.webkitSpeechRecognition
    if (!SpeechRecognition) {
      setIsSpeechApiActive(false)
      warmUpLocalWhisper()
      return
    }

    const startSession = () => {
      if (!isRecordingActiveRef.current || recognitionErrorRef.current) {
        return
      }
      try {
        const recognition = new SpeechRecognition()
        recognition.continuous = true
        recognition.interimResults = true
        recognition.lang = 'fr-FR'
        recognition.maxAlternatives = 1

        recognition.onresult = (event) => {
          let finalPart = ''
          let interimPart = ''
          for (let i = 0; i < event.results.length; i++) {
            const segment = event.results[i][0]?.transcript ?? ''
            if (event.results[i].isFinal) {
              finalPart += segment + ' '
            } else {
              interimPart += segment + ' '
            }
          }
          const sessionClean = `${finalPart} ${interimPart}`.replace(/\s+/g, ' ').trim()
          sessionTranscriptRef.current = sessionClean
          const combined = `${committedTranscriptRef.current} ${sessionClean}`.replace(/\s+/g, ' ').trim()
          speechTranscriptRef.current = combined
          setLiveTranscript(combined)
        }

        recognition.onerror = (e) => {
          if (e.error === 'no-speech' || e.error === 'aborted') {
            return
          }
          recognitionErrorRef.current = e.error
          setIsSpeechApiActive(false)
          // Pre-warm local Whisper right away in background while user keeps speaking
          warmUpLocalWhisper()
          console.warn('SpeechRecognition fallback triggered:', e.error)
        }

        recognition.onend = () => {
          if (sessionTranscriptRef.current) {
            committedTranscriptRef.current = `${committedTranscriptRef.current} ${sessionTranscriptRef.current}`
              .replace(/\s+/g, ' ')
              .trim()
            sessionTranscriptRef.current = ''
            speechTranscriptRef.current = committedTranscriptRef.current
            setLiveTranscript(committedTranscriptRef.current)
          }

          if (isRecordingActiveRef.current && !isStoppingRef.current && !recognitionErrorRef.current) {
            window.setTimeout(startSession, 80)
          }
        }

        recognition.start()
        speechRecognitionRef.current = recognition
        setIsSpeechApiActive(true)
      } catch (e) {
        recognitionErrorRef.current = 'start-failed'
        setIsSpeechApiActive(false)
        warmUpLocalWhisper()
        console.warn('Web Speech Recognition could not start:', e)
      }
    }

    startSession()
  }, [])

  // Step 1 Acoustic Speech-to-Text (Tier 2: true Whisper /audio/transcriptions -> Tier 3: Local Whisper Web Worker)
  const transcribeAudioFallback = useCallback(async (rawBlob: Blob, runId: number) => {
    try {
      setTranscriptionStatus('Analyse du signal audio…')
      const pcm = await decodeAudioTo16kMono(rawBlob)
      if (transcriptionRunIdRef.current !== runId) return

      let preparedPcm: Float32Array | null = null
      let uploadBlob: Blob = rawBlob

      if (pcm) {
        const analyzed = analyzeAndTrimPcm16k(pcm, 16000)
        if (!analyzed.hasSpeech) {
          setSilenceDetected(true)
          setTranscriptionStatus('')
          setState('REVIEW')
          return
        }
        preparedPcm = analyzed.trimmedPcm
        uploadBlob = encodePcm16WavBlob(preparedPcm, 16000)
        lastAudioBlobRef.current = uploadBlob
      }

      if (transcriptionRunIdRef.current !== runId) return

      // Tier 2: Backend dedicated Whisper /audio/transcriptions (zero chat LLM answering)
      setTranscriptionStatus('Transcription littérale en cours…')
      try {
        const formData = new FormData()
        const ext = uploadBlob.type.includes('wav') ? 'wav' : 'webm'
        formData.append('audio', uploadBlob, `dictee_step1.${ext}`)
        const res = await apiClient.post<{ transcript?: string }>(
          '/consultations/voice-scribe/transcribe',
          formData,
          {
            headers: { 'Content-Type': 'multipart/form-data' },
            timeout: 20000,
          }
        )
        if (transcriptionRunIdRef.current !== runId) return
        const serverTranscript = (res.data?.transcript ?? '').trim()
        if (serverTranscript) {
          committedTranscriptRef.current = serverTranscript
          speechTranscriptRef.current = serverTranscript
          setLiveTranscript(serverTranscript)
          setTranscriptionStatus('')
          setState('REVIEW')
          return
        }
      } catch {
        // Backend has no dedicated Whisper endpoint — seamlessly fall back to local Whisper
      }

      if (transcriptionRunIdRef.current !== runId) return

      // Tier 3: Pure acoustic Whisper running locally in browser Web Worker (onnx-community/whisper-tiny q8)
      setTranscriptionStatus('Chargement du moteur vocal local…')
      try {
        const updateStatus = (statusMsg: string) => {
          if (transcriptionRunIdRef.current === runId) {
            setTranscriptionStatus(statusMsg)
          }
        }
        const localText = preparedPcm
          ? await transcribePcmLocally(preparedPcm, updateStatus)
          : await transcribeAudioLocally(rawBlob, updateStatus)

        if (transcriptionRunIdRef.current !== runId) return
        if (localText) {
          committedTranscriptRef.current = localText
          speechTranscriptRef.current = localText
          setLiveTranscript(localText)
          setTranscriptionStatus('')
          setState('REVIEW')
          return
        }
      } catch (localErr) {
        console.warn('Local browser Whisper fallback unavailable:', localErr)
      }

      if (transcriptionRunIdRef.current !== runId) return
      setTranscriptionStatus('')
      setState('REVIEW')
    } catch {
      if (transcriptionRunIdRef.current !== runId) return
      setTranscriptionStatus('')
      setState('REVIEW')
    }
  }, [])

  // Start recording
  const startRecording = useCallback(async () => {
    try {
      transcriptionRunIdRef.current += 1
      cleanupMediaResources()
      audioChunksRef.current = []
      lastAudioBlobRef.current = null
      setHasRecordedAudio(false)
      setSilenceDetected(false)
      setIsSpeechApiActive(false)
      committedTranscriptRef.current = ''
      sessionTranscriptRef.current = ''
      speechTranscriptRef.current = ''
      recognitionErrorRef.current = null
      isRecordingActiveRef.current = false
      isStoppingRef.current = false
      setTranscriptionStatus('')
      setLiveTranscript('')
      setExtractedData(null)
      setRecordingSeconds(0)
      setError(null)

      if (!window.isSecureContext) {
        throw new Error("L'accès au microphone nécessite une connexion sécurisée (HTTPS).")
      }

      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        throw new Error("L'accès au microphone n'est pas supporté par ce navigateur.")
      }

      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      })
      streamRef.current = stream
      isRecordingActiveRef.current = true

      startAudioAnalyzer(stream)
      launchSpeechRecognitionSession()

      const mimeTypes = [
        'audio/webm;codecs=opus',
        'audio/webm',
        'audio/mp4',
        'audio/ogg',
      ]
      let selectedMimeType = ''
      for (const mt of mimeTypes) {
        if (MediaRecorder.isTypeSupported(mt)) {
          selectedMimeType = mt
          break
        }
      }

      const recorder = selectedMimeType
        ? new MediaRecorder(stream, { mimeType: selectedMimeType })
        : new MediaRecorder(stream)

      recorder.ondataavailable = (event) => {
        if (event.data && event.data.size > 0) {
          audioChunksRef.current.push(event.data)
        }
      }

      mediaRecorderRef.current = recorder
      recorder.start(250)
      setState('RECORDING')

      timerIntervalRef.current = window.setInterval(() => {
        setRecordingSeconds((prev) => prev + 1)
      }, 1000)
    } catch (err) {
      isRecordingActiveRef.current = false
      cleanupMediaResources()
      setState('ERROR')
      const message = err instanceof Error ? err.message : 'Accès au microphone refusé'
      setError(new Error(message))
      toast.error('Impossible de démarrer la dictée vocale', {
        description: message,
      })
    }
  }, [cleanupMediaResources, launchSpeechRecognitionSession])

  // Step 1: Stop recording & return exact literal spoken words (NO off-topic check yet)
  const stopRecording = useCallback(() => {
    const recorder = mediaRecorderRef.current
    if (!recorder || recorder.state === 'inactive') return

    isRecordingActiveRef.current = false
    isStoppingRef.current = true

    const flushSpeechRecognition = new Promise<void>((resolve) => {
      const recognition = speechRecognitionRef.current
      if (!recognition || recognitionErrorRef.current) {
        resolve()
        return
      }
      let settled = false
      const finish = () => {
        if (!settled) {
          settled = true
          resolve()
        }
      }
      const timer = window.setTimeout(finish, 1500)
      recognition.onend = () => {
        if (sessionTranscriptRef.current) {
          committedTranscriptRef.current = `${committedTranscriptRef.current} ${sessionTranscriptRef.current}`
            .replace(/\s+/g, ' ')
            .trim()
          sessionTranscriptRef.current = ''
          speechTranscriptRef.current = committedTranscriptRef.current
          setLiveTranscript(committedTranscriptRef.current)
        }
        window.clearTimeout(timer)
        finish()
      }
      try {
        recognition.stop()
      } catch {
        window.clearTimeout(timer)
        finish()
      }
    })

    recorder.onstop = async () => {
      await flushSpeechRecognition
      const mime = recorder.mimeType || 'audio/webm'
      const audioBlob = new Blob(audioChunksRef.current, { type: mime })
      const capturedTranscript = speechTranscriptRef.current.trim()
      cleanupMediaResources()

      if (audioBlob.size === 0 && !capturedTranscript) {
        setState('ERROR')
        toast.error('Aucun son enregistré', {
          description: 'Veuillez parler distinctement dans le micro.',
        })
        return
      }

      lastAudioBlobRef.current = audioBlob.size > 0 ? audioBlob : null
      setHasRecordedAudio(audioBlob.size > 0)

      if (capturedTranscript) {
        setLiveTranscript(capturedTranscript)
        setState('REVIEW')
        return
      }

      const runId = ++transcriptionRunIdRef.current
      setState('TRANSCRIBING')
      void transcribeAudioFallback(audioBlob, runId)
    }

    recorder.stop()
  }, [cleanupMediaResources, transcribeAudioFallback])

  // Step 2: Validate medical relevance & populate consultation form on "2. Remplir"
  const fillFromTranscript = useCallback(
    (transcriptOverride?: string, consultationIdArg?: string | unknown, onFilled?: () => void) => {
      const text = (transcriptOverride ?? speechTranscriptRef.current).trim()
      const audioBlob = text ? null : lastAudioBlobRef.current

      if (!text && (!audioBlob || audioBlob.size === 0)) {
        toast.warning('Transcription vide', {
          description: 'Saisissez ou dictez du texte avant de remplir le formulaire.',
        })
        return
      }

      const safeConsultationId =
        typeof consultationIdArg === 'string' &&
        consultationIdArg !== '[object Object]' &&
        consultationIdArg.trim() !== ''
          ? consultationIdArg.trim()
          : undefined

      if (text) {
        committedTranscriptRef.current = text
        speechTranscriptRef.current = text
        setLiveTranscript(text)
      }

      setState('PROCESSING')
      scribeMutation.mutate({
        audioBlob,
        transcript: text,
        consultationId: safeConsultationId,
        onFilled,
      })
    },
    [scribeMutation]
  )

  // Cancel recording or transcription without keeping anything
  const cancelRecording = useCallback(() => {
    transcriptionRunIdRef.current += 1
    isRecordingActiveRef.current = false
    isStoppingRef.current = false
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      mediaRecorderRef.current.onstop = null
      mediaRecorderRef.current.stop()
    }
    cleanupMediaResources()
    audioChunksRef.current = []
    lastAudioBlobRef.current = null
    setHasRecordedAudio(false)
    setSilenceDetected(false)
    setIsSpeechApiActive(false)
    committedTranscriptRef.current = ''
    sessionTranscriptRef.current = ''
    speechTranscriptRef.current = ''
    setTranscriptionStatus('')
    setLiveTranscript('')
    setState('IDLE')
    setRecordingSeconds(0)
  }, [cleanupMediaResources])

  // Update edited transcript locally (resets OFF_TOPIC state back to REVIEW so user can click Remplir again)
  const updateTranscript = useCallback((nextTranscript: string) => {
    committedTranscriptRef.current = nextTranscript
    sessionTranscriptRef.current = ''
    speechTranscriptRef.current = nextTranscript
    setSilenceDetected(false)
    setLiveTranscript(nextTranscript)
    setExtractedData((prev) => (prev ? { ...prev, rawTranscript: nextTranscript } : prev))
    setState((prev) => (prev === 'OFF_TOPIC' || prev === 'ERROR' ? 'REVIEW' : prev))
  }, [])

  // Reset to initial
  const reset = useCallback(() => {
    cancelRecording()
    setExtractedData(null)
    setError(null)
    setLiveTranscript('')
    committedTranscriptRef.current = ''
    sessionTranscriptRef.current = ''
    speechTranscriptRef.current = ''
    setState('IDLE')
  }, [cancelRecording])

  useEffect(() => {
    return () => {
      transcriptionRunIdRef.current += 1
      isRecordingActiveRef.current = false
      cleanupMediaResources()
    }
  }, [cleanupMediaResources])

  return {
    state,
    isRecording: state === 'RECORDING',
    isTranscribing: state === 'TRANSCRIBING',
    isReviewing: state === 'REVIEW',
    isProcessing: state === 'PROCESSING',
    isOffTopic: state === 'OFF_TOPIC',
    isSpeechApiActive,
    silenceDetected,
    hasRecordedAudio,
    transcriptionStatus,
    recordingSeconds,
    audioLevel,
    extractedData,
    liveTranscript,
    error,
    startRecording,
    stopRecording,
    fillFromTranscript,
    cancelRecording,
    updateTranscript,
    reset,
  }
}
