import { useState, useRef, useCallback, useEffect } from 'react'
import { useMutation } from '@tanstack/react-query'
import { apiClient } from '@/lib/api-client'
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
  | 'PROCESSING'
  | 'READY_TO_FILL'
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

export function useVoiceScribe(options?: UseVoiceScribeOptions) {
  const [state, setState] = useState<VoiceScribeState>('IDLE')
  const [recordingSeconds, setRecordingSeconds] = useState(0)
  const [audioLevel, setAudioLevel] = useState(0)
  const [extractedData, setExtractedData] = useState<VoiceConsultationExtract | null>(null)
  const [error, setError] = useState<Error | null>(null)

  const mediaRecorderRef = useRef<MediaRecorder | null>(null)
  const audioChunksRef = useRef<Blob[]>([])
  const streamRef = useRef<MediaStream | null>(null)
  const audioContextRef = useRef<AudioContext | null>(null)
  const analyserRef = useRef<AnalyserNode | null>(null)
  const animFrameRef = useRef<number | null>(null)
  const timerIntervalRef = useRef<number | null>(null)
  const speechRecognitionRef = useRef<any>(null)
  const speechTranscriptRef = useRef<string>('')
  const [liveTranscript, setLiveTranscript] = useState<string>('')

  // Step 1 API Mutation: Transcribe & validate clinical relevance WITHOUT auto-filling the form yet
  const scribeMutation = useMutation<
    VoiceConsultationExtract,
    Error,
    { audioBlob?: Blob; transcript?: string; consultationId?: string }
  >({
    mutationFn: async ({ audioBlob, transcript, consultationId }) => {
      const formData = new FormData()
      if (audioBlob && audioBlob.size > 0) {
        formData.append('audio', audioBlob, 'dictee_medicale.webm')
      }
      if (transcript && transcript.trim() !== '') {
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
    onSuccess: (data) => {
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
          description: 'Aucune information médicale détectée. Corrigez la dictée ou recommencez.',
        })
        return
      }

      setExtractedData(normalizedData)
      setState('READY_TO_FILL')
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
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext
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
      } catch (_) {}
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

  // Start recording
  const startRecording = useCallback(async () => {
    try {
      cleanupMediaResources()
      audioChunksRef.current = []
      speechTranscriptRef.current = ''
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

      startAudioAnalyzer(stream)

      // Start Web Speech API Recognition in French (captures live speech including short words)
      const SpeechRecognition =
        (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition
      if (SpeechRecognition) {
        try {
          const recognition = new SpeechRecognition()
          recognition.continuous = true
          recognition.interimResults = true
          recognition.lang = 'fr-FR'
          recognition.maxAlternatives = 1

          recognition.onresult = (event: any) => {
            let current = ''
            for (let i = 0; i < event.results.length; i++) {
              current += event.results[i][0].transcript + ' '
            }
            const clean = current.trim()
            speechTranscriptRef.current = clean
            setLiveTranscript(clean)
          }

          recognition.onerror = (e: any) => {
            if (e.error !== 'no-speech' && e.error !== 'aborted') {
              console.warn('SpeechRecognition notice:', e.error)
            }
          }

          recognition.start()
          speechRecognitionRef.current = recognition
        } catch (e) {
          console.warn('Web Speech Recognition could not start:', e)
        }
      }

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
      cleanupMediaResources()
      setState('ERROR')
      const message = err instanceof Error ? err.message : 'Accès au microphone refusé'
      setError(new Error(message))
      toast.error('Impossible de démarrer la dictée vocale', {
        description: message,
      })
    }
  }, [cleanupMediaResources])

  // Step 1: Stop recording, flush final speech-to-text, show transcript & validate relevance
  const stopRecording = useCallback(
    (consultationIdArg?: string | unknown) => {
      const safeConsultationId =
        typeof consultationIdArg === 'string' &&
        consultationIdArg !== '[object Object]' &&
        consultationIdArg.trim() !== ''
          ? consultationIdArg.trim()
          : undefined

      const recorder = mediaRecorderRef.current
      if (!recorder || recorder.state === 'inactive') return

      setState('PROCESSING')

      // Flush final Web Speech recognition results before reading speechTranscriptRef
      const flushSpeechRecognition = new Promise<void>((resolve) => {
        const recognition = speechRecognitionRef.current
        if (!recognition) {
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
        const timer = window.setTimeout(finish, 300)
        recognition.onend = () => {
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

        scribeMutation.mutate({
          audioBlob,
          transcript: capturedTranscript,
          consultationId: safeConsultationId,
        })
      }

      recorder.stop()
    },
    [cleanupMediaResources, scribeMutation]
  )

  // Step 2: Apply validated extract into the consultation form
  const applyExtractToForm = useCallback(() => {
    if (!extractedData || !hasClinicalExtractContent(extractedData)) {
      toast.warning('Impossible de remplir le formulaire', {
        description: 'La dictée est hors sujet ou ne contient aucune donnée médicale.',
      })
      return false
    }
    setState('COMPLETED')
    toast.success('Formulaire rempli depuis la dictée !', {
      description: `${extractedData.medications.length} médicament(s) · Données cliniques appliquées`,
    })
    options?.onSuccess?.(extractedData)
    return true
  }, [extractedData, options])

  // Cancel recording without sending
  const cancelRecording = useCallback(() => {
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      mediaRecorderRef.current.onstop = null
      mediaRecorderRef.current.stop()
    }
    cleanupMediaResources()
    audioChunksRef.current = []
    speechTranscriptRef.current = ''
    setLiveTranscript('')
    setState('IDLE')
    setRecordingSeconds(0)
  }, [cleanupMediaResources])

  // Update edited transcript locally (invalidates prior fill readiness until re-analyzed)
  const updateTranscript = useCallback((nextTranscript: string) => {
    speechTranscriptRef.current = nextTranscript
    setLiveTranscript(nextTranscript)
    setExtractedData((prev) => (prev ? { ...prev, rawTranscript: nextTranscript } : prev))
    setState('IDLE')
  }, [])

  // Re-run medical extraction & validation from an edited transcript
  const reprocessTranscript = useCallback(
    (editedTranscript: string, consultationIdArg?: string | unknown) => {
      const clean = editedTranscript.trim()
      if (!clean) {
        toast.warning('Transcription vide', {
          description: 'Saisissez ou dictez du texte avant de vérifier la dictée.',
        })
        return
      }
      const safeConsultationId =
        typeof consultationIdArg === 'string' &&
        consultationIdArg !== '[object Object]' &&
        consultationIdArg.trim() !== ''
          ? consultationIdArg.trim()
          : undefined

      speechTranscriptRef.current = clean
      setLiveTranscript(clean)
      setState('PROCESSING')
      scribeMutation.mutate({
        transcript: clean,
        consultationId: safeConsultationId,
      })
    },
    [scribeMutation]
  )

  // Reset to initial
  const reset = useCallback(() => {
    cancelRecording()
    setExtractedData(null)
    setError(null)
    setLiveTranscript('')
    speechTranscriptRef.current = ''
    setState('IDLE')
  }, [cancelRecording])

  useEffect(() => {
    return () => {
      cleanupMediaResources()
    }
  }, [cleanupMediaResources])

  const canFillForm =
    (state === 'READY_TO_FILL' || state === 'COMPLETED') &&
    hasClinicalExtractContent(extractedData)

  return {
    state,
    isRecording: state === 'RECORDING',
    isProcessing: state === 'PROCESSING',
    isOffTopic: state === 'OFF_TOPIC',
    canFillForm,
    recordingSeconds,
    audioLevel,
    extractedData,
    liveTranscript,
    error,
    startRecording,
    stopRecording,
    applyExtractToForm,
    cancelRecording,
    updateTranscript,
    reprocessTranscript,
    reset,
  }
}
