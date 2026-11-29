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

export function useVoiceScribe(options?: UseVoiceScribeOptions) {
  const [state, setState] = useState<VoiceScribeState>('IDLE')
  const [recordingSeconds, setRecordingSeconds] = useState(0)
  const [audioLevel, setAudioLevel] = useState(0)
  const [extractedData, setExtractedData] = useState<VoiceConsultationExtract | null>(null)
  const [error, setError] = useState<Error | null>(null)

  const mediaRecorderRef = useRef<MediaRecorder | null>(null)
  const audioChunksRef = useRef<Blob[]>([])
  const lastAudioBlobRef = useRef<Blob | null>(null)
  const [hasRecordedAudio, setHasRecordedAudio] = useState(false)
  const streamRef = useRef<MediaStream | null>(null)
  const audioContextRef = useRef<AudioContext | null>(null)
  const analyserRef = useRef<AnalyserNode | null>(null)
  const animFrameRef = useRef<number | null>(null)
  const timerIntervalRef = useRef<number | null>(null)
  const speechRecognitionRef = useRef<any>(null)
  const speechTranscriptRef = useRef<string>('')
  const [liveTranscript, setLiveTranscript] = useState<string>('')

  // Step 2 API Mutation: Validate medical content & extract fields when user clicks "Remplir"
  const scribeMutation = useMutation<
    VoiceConsultationExtract,
    Error,
    { audioBlob?: Blob | null; transcript?: string; consultationId?: string; onFilled?: () => void }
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
      lastAudioBlobRef.current = null
      setHasRecordedAudio(false)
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

  // Step 1: Stop recording & simply show what was said (NO off-topic check yet)
  const stopRecording = useCallback(() => {
    const recorder = mediaRecorderRef.current
    if (!recorder || recorder.state === 'inactive') return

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

      lastAudioBlobRef.current = audioBlob.size > 0 ? audioBlob : null
      setHasRecordedAudio(audioBlob.size > 0)
      setLiveTranscript(capturedTranscript)
      setState('REVIEW')
    }

    recorder.stop()
  }, [cleanupMediaResources])

  // Step 2: Validate medical relevance & fill consultation form on "Remplir"
  const fillFromTranscript = useCallback(
    (transcriptOverride?: string, consultationIdArg?: string | unknown, onFilled?: () => void) => {
      const text = (transcriptOverride ?? speechTranscriptRef.current).trim()
      const audioBlob = transcriptOverride !== undefined ? null : lastAudioBlobRef.current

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

  // Cancel recording without keeping anything
  const cancelRecording = useCallback(() => {
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      mediaRecorderRef.current.onstop = null
      mediaRecorderRef.current.stop()
    }
    cleanupMediaResources()
    audioChunksRef.current = []
    lastAudioBlobRef.current = null
    setHasRecordedAudio(false)
    speechTranscriptRef.current = ''
    setLiveTranscript('')
    setState('IDLE')
    setRecordingSeconds(0)
  }, [cleanupMediaResources])

  // Update edited transcript locally (resets OFF_TOPIC state back to REVIEW so user can click Remplir again)
  const updateTranscript = useCallback((nextTranscript: string) => {
    speechTranscriptRef.current = nextTranscript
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
    speechTranscriptRef.current = ''
    setState('IDLE')
  }, [cancelRecording])

  useEffect(() => {
    return () => {
      cleanupMediaResources()
    }
  }, [cleanupMediaResources])

  return {
    state,
    isRecording: state === 'RECORDING',
    isReviewing: state === 'REVIEW',
    isProcessing: state === 'PROCESSING',
    isOffTopic: state === 'OFF_TOPIC',
    hasRecordedAudio,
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
