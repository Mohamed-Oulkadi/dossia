/**
 * VoiceScribeBar — 2-Step Medical Voice Dictation Bar & Real-Time Modal
 * Step 1: Terminer — stops mic and displays literal spoken text (Web Speech API, Whisper /audio/transcriptions, or local Whisper), with Edit & Copy.
 * Step 2: Remplir  — runs clinical validation & extraction; fills the form if medical, or warns "Hors sujet" if not.
 * Strict CNDP Loi 09-08 compliance (Zero-PII audio streaming).
 */
import { useCallback, useEffect, useState } from 'react'
import {
  Mic,
  MicOff,
  Sparkles,
  Loader2,
  X,
  FileText,
  Copy,
  Check,
  Pencil,
  Maximize2,
  Square,
  AlertTriangle,
  CheckCircle2,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { toast } from 'sonner'
import type { VoiceConsultationExtract, VoiceScribeState } from '@/hooks/use-voice-scribe'

interface VoiceScribeBarProps {
  state: VoiceScribeState
  isRecording: boolean
  isTranscribing?: boolean
  isProcessing: boolean
  isOffTopic: boolean
  isSpeechApiActive?: boolean
  silenceDetected?: boolean
  hasRecordedAudio: boolean
  transcriptionStatus?: string
  recordingSeconds: number
  audioLevel: number
  extractedData: VoiceConsultationExtract | null
  liveTranscript?: string
  onStartRecording: () => void
  onStopRecording: () => void
  onFillFromTranscript: (
    transcriptOverride?: string,
    consultationId?: unknown,
    onFilled?: () => void
  ) => void
  onCancelRecording: () => void
  onUpdateTranscript?: (text: string) => void
  onReset: () => void
}

export function VoiceScribeBar({
  state,
  isRecording,
  isTranscribing = false,
  isProcessing,
  isOffTopic,
  isSpeechApiActive = false,
  silenceDetected = false,
  hasRecordedAudio,
  transcriptionStatus = '',
  recordingSeconds,
  audioLevel,
  extractedData,
  liveTranscript = '',
  onStartRecording,
  onStopRecording,
  onFillFromTranscript,
  onCancelRecording,
  onUpdateTranscript,
  onReset,
}: VoiceScribeBarProps) {
  const activeTranscript = (
    isRecording ? liveTranscript : liveTranscript || extractedData?.rawTranscript || ''
  ).trim()

  const [isModalOpen, setIsModalOpen] = useState(false)
  const [isEditing, setIsEditing] = useState(false)
  const [draftTranscript, setDraftTranscript] = useState('')
  const [hasCopiedTranscript, setHasCopiedTranscript] = useState(false)

  const isBusy = isTranscribing || isProcessing

  const handleOpenAndStart = useCallback(() => {
    setIsEditing(false)
    setDraftTranscript('')
    setIsModalOpen(true)
    onStartRecording()
  }, [onStartRecording])

  const handleCancelFromModal = useCallback(() => {
    setIsEditing(false)
    onCancelRecording()
    setIsModalOpen(false)
  }, [onCancelRecording])

  // Alt + R Keyboard shortcut
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.altKey && (e.key === 'r' || e.key === 'R')) {
        e.preventDefault()
        if (isRecording) {
          onStopRecording()
        } else if (!isBusy) {
          handleOpenAndStart()
        }
      }
    }

    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [isRecording, isBusy, handleOpenAndStart, onStopRecording])

  const formatTimer = (seconds: number) => {
    const mins = Math.floor(seconds / 60)
    const secs = seconds % 60
    return `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`
  }

  const handleCopyTranscript = async () => {
    const textToCopy = (isEditing ? draftTranscript : activeTranscript).trim()
    if (!textToCopy) return

    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(textToCopy)
      } else {
        const textarea = document.createElement('textarea')
        textarea.value = textToCopy
        textarea.style.position = 'fixed'
        textarea.style.opacity = '0'
        document.body.appendChild(textarea)
        textarea.select()
        document.execCommand('copy')
        document.body.removeChild(textarea)
      }
      setHasCopiedTranscript(true)
      toast.success('Dictée copiée dans le presse-papier')
      setTimeout(() => setHasCopiedTranscript(false), 2000)
    } catch {
      toast.error('Impossible de copier le texte')
    }
  }

  const handleStartEditing = () => {
    setDraftTranscript(activeTranscript)
    setIsEditing(true)
  }

  const handleSaveEdit = () => {
    const cleaned = draftTranscript.trim()
    onUpdateTranscript?.(cleaned)
    setIsEditing(false)
    toast.success('Dictée modifiée')
  }

  const handleCancelEdit = () => {
    setDraftTranscript(activeTranscript)
    setIsEditing(false)
  }

  const handleFillClick = () => {
    const closeOnFilled = () => setIsModalOpen(false)
    if (isEditing) {
      const cleaned = draftTranscript.trim()
      if (!cleaned) return
      onUpdateTranscript?.(cleaned)
      setIsEditing(false)
      onFillFromTranscript(cleaned, undefined, closeOnFilled)
    } else {
      onFillFromTranscript(undefined, undefined, closeOnFilled)
    }
  }

  const hasTranscript = activeTranscript.length > 0
  const canClickFill =
    !isBusy && (isEditing ? draftTranscript.trim().length > 0 : hasTranscript || (hasRecordedAudio && !silenceDetected))

  return (
    <div className="w-full bg-white dark:bg-zinc-950 border-b border-zinc-200 dark:border-zinc-800 transition-colors">
      <div className="px-4 py-2 flex flex-wrap items-center justify-between gap-3">
        {/* ── Left: Scribe Actions & Waveform ── */}
        <div className="flex flex-wrap items-center gap-3 min-w-0">
          {!isRecording && !isBusy && (
            <div className="flex items-center gap-2.5">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={handleOpenAndStart}
                className="h-8 gap-1.5 text-xs font-semibold border-emerald-500/40 text-emerald-700 dark:text-emerald-400 bg-emerald-50/50 dark:bg-emerald-950/30 hover:bg-emerald-100/60 dark:hover:bg-emerald-900/40 shadow-2xs cursor-pointer group"
                title="Démarrer la dictée vocale (Alt + R)"
              >
                <Mic className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 group-hover:scale-110 transition-transform" />
                <span>Dictée Vocale (FR)</span>
                <kbd className="hidden sm:inline-block ml-1 font-mono text-[9px] uppercase px-1.5 py-0.5 rounded bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-700 text-zinc-500">
                  Alt + R
                </kbd>
              </Button>

              <span className="hidden md:inline-block text-[11px] text-zinc-500 dark:text-zinc-400">
                Dictez : <strong className="text-zinc-700 dark:text-zinc-300">Motif</strong>,{' '}
                <strong className="text-zinc-700 dark:text-zinc-300">Constantes (TA, Poids, FC)</strong>,{' '}
                <strong className="text-zinc-700 dark:text-zinc-300">Examen</strong>,{' '}
                <strong className="text-zinc-700 dark:text-zinc-300">Diagnostic</strong> et{' '}
                <strong className="text-zinc-700 dark:text-zinc-300">Ordonnance</strong>.
              </span>
            </div>
          )}

          {isRecording && (
            <div className="flex flex-wrap items-center gap-2.5">
              <div className="flex items-center gap-2 px-2.5 py-1 rounded-md bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-900/50 text-rose-700 dark:text-rose-400">
                <span className="relative flex h-2.5 w-2.5">
                  <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-rose-400 opacity-75"></span>
                  <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-rose-600"></span>
                </span>
                <span className="text-xs font-semibold">Enregistrement en cours</span>
                <span className="font-mono text-xs tabular-nums font-bold ml-1">
                  {formatTimer(recordingSeconds)}
                </span>
              </div>

              <div className="flex items-center gap-1 h-5 px-2 bg-slate-100 dark:bg-zinc-900 rounded border border-zinc-200 dark:border-zinc-800">
                {[0.4, 0.8, 1.0, 0.7, 0.5].map((multiplier, i) => {
                  const barHeight = Math.max(
                    4,
                    Math.min(20, Math.round(audioLevel * 20 * multiplier) + 4)
                  )
                  return (
                    <div
                      key={i}
                      style={{ height: `${barHeight}px` }}
                      className="w-1 bg-emerald-500 dark:bg-emerald-400 rounded-full transition-all duration-75"
                    />
                  )
                })}
              </div>

              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setIsModalOpen(true)}
                className="h-8 gap-1.5 text-xs border-zinc-300 dark:border-zinc-700 cursor-pointer"
              >
                <Maximize2 className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                <span>Afficher la dictée</span>
              </Button>

              <Button
                type="button"
                size="sm"
                onClick={onStopRecording}
                className="h-8 gap-1.5 text-xs bg-zinc-900 hover:bg-zinc-800 dark:bg-zinc-100 dark:hover:bg-zinc-200 text-white dark:text-zinc-900 font-medium cursor-pointer shadow-2xs"
              >
                <Square className="w-3 h-3 fill-current" />
                <span>1. Terminer</span>
              </Button>

              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={handleCancelFromModal}
                className="h-8 px-2 text-xs text-zinc-500 hover:text-rose-600 cursor-pointer"
                title="Annuler l'enregistrement"
              >
                <X className="w-3.5 h-3.5 mr-1" />
                <span>Annuler</span>
              </Button>
            </div>
          )}

          {isTranscribing && (
            <div className="flex items-center gap-2.5 px-3 py-1.5 rounded-md bg-zinc-100 dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 text-zinc-700 dark:text-zinc-300">
              <Loader2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 animate-spin" />
              <span className="text-xs font-medium animate-pulse">
                {transcriptionStatus || 'Transcription littérale en cours…'}
              </span>
            </div>
          )}

          {isProcessing && (
            <div className="flex items-center gap-2.5 px-3 py-1.5 rounded-md bg-zinc-100 dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 text-zinc-700 dark:text-zinc-300">
              <Loader2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 animate-spin" />
              <span className="text-xs font-medium animate-pulse">
                Vérification &amp; remplissage du formulaire en cours…
              </span>
            </div>
          )}
        </div>

        {/* ── Right: Status & Modal Trigger ── */}
        <div className="flex items-center gap-2">
          {state === 'COMPLETED' && extractedData && (
            <Badge
              variant="outline"
              className="text-[10px] font-mono text-emerald-700 dark:text-emerald-400 border-emerald-300 dark:border-emerald-800 bg-emerald-50/50 dark:bg-emerald-950/30"
            >
              Auto-rempli ({extractedData.medications.length} Rx)
            </Badge>
          )}

          {isOffTopic && (
            <Badge
              variant="outline"
              className="text-[10px] font-mono text-amber-700 dark:text-amber-400 border-amber-300 dark:border-amber-800 bg-amber-50/60 dark:bg-amber-950/30"
            >
              Hors sujet
            </Badge>
          )}

          {(hasTranscript || hasRecordedAudio || isRecording || isBusy) && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setIsModalOpen(true)}
              className="h-7 px-2 gap-1 text-[11px] text-zinc-600 dark:text-zinc-300 hover:text-zinc-900 dark:hover:text-zinc-100 border border-zinc-200 dark:border-zinc-800 cursor-pointer"
            >
              <FileText className="w-3 h-3 text-emerald-600 dark:text-emerald-400" />
              <span>{isRecording ? 'Voir en direct' : 'Dictée vocale'}</span>
            </Button>
          )}

          {(hasTranscript || hasRecordedAudio) && !isRecording && !isBusy && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => {
                setIsEditing(false)
                setIsModalOpen(false)
                onReset()
              }}
              className="h-7 px-2 text-[11px] text-zinc-400 hover:text-zinc-600 dark:hover:text-zinc-200 cursor-pointer"
              title="Réinitialiser la dictée"
            >
              <MicOff className="w-3 h-3" />
            </Button>
          )}

          <Badge variant="outline" className="font-mono text-[9px] text-zinc-400">
            CNDP 09-08 Zero-PII
          </Badge>
        </div>
      </div>

      {/* ── Real-Time 2-Step Voice Dictation Modal ── */}
      <Dialog
        open={isModalOpen}
        onOpenChange={(open) => {
          if (!open && isRecording) {
            setIsModalOpen(false)
            return
          }
          setIsModalOpen(open)
          if (!open) setIsEditing(false)
        }}
      >
        <DialogContent className="max-w-2xl bg-white dark:bg-zinc-950 border-zinc-200 dark:border-zinc-800">
          <DialogHeader>
            <div className="flex flex-wrap items-center justify-between gap-2 pr-6">
              <DialogTitle className="flex items-center gap-2 text-sm font-semibold">
                <Mic className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                <span>Dictée Vocale Clinique (FR)</span>
              </DialogTitle>

              <div className="flex items-center gap-2">
                {isRecording && (
                  <div className="flex items-center gap-2 px-2 py-0.5 rounded bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-900/60 text-rose-700 dark:text-rose-400">
                    <span className="relative flex h-2 w-2">
                      <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-rose-400 opacity-75"></span>
                      <span className="relative inline-flex rounded-full h-2 w-2 bg-rose-600"></span>
                    </span>
                    <span className="text-[11px] font-semibold">
                      {isSpeechApiActive ? 'En direct' : 'Capture audio'}
                    </span>
                    <span className="font-mono text-[11px] tabular-nums font-bold">
                      {formatTimer(recordingSeconds)}
                    </span>
                  </div>
                )}

                {isTranscribing && (
                  <Badge variant="outline" className="gap-1 text-[10px] font-mono text-zinc-600 dark:text-zinc-300">
                    <Loader2 className="w-3 h-3 animate-spin text-emerald-600" />
                    Transcription…
                  </Badge>
                )}

                {isProcessing && (
                  <Badge variant="outline" className="gap-1 text-[10px] font-mono text-zinc-600 dark:text-zinc-300">
                    <Loader2 className="w-3 h-3 animate-spin text-emerald-600" />
                    Analyse &amp; extraction…
                  </Badge>
                )}

                {!isRecording && !isBusy && state === 'COMPLETED' && (
                  <Badge
                    variant="outline"
                    className="gap-1 text-[10px] font-mono text-emerald-700 dark:text-emerald-400 border-emerald-300 dark:border-emerald-800 bg-emerald-50/60 dark:bg-emerald-950/30"
                  >
                    <CheckCircle2 className="w-3 h-3" />
                    Formulaire rempli ({extractedData?.medications.length ?? 0} Rx)
                  </Badge>
                )}

                {!isRecording && !isBusy && isOffTopic && (
                  <Badge
                    variant="outline"
                    className="gap-1 text-[10px] font-mono text-amber-700 dark:text-amber-400 border-amber-300 dark:border-amber-800 bg-amber-50/60 dark:bg-amber-950/30"
                  >
                    <AlertTriangle className="w-3 h-3" />
                    Hors sujet
                  </Badge>
                )}
              </div>
            </div>
            <DialogDescription>
              {isRecording
                ? isSpeechApiActive
                  ? 'Votre dictée s’affiche en temps réel. Cliquez sur « 1. Terminer » lorsque vous avez fini de parler.'
                  : 'Parlez dans votre microphone. Cliquez sur « 1. Terminer » pour afficher exactement ce que vous avez dit.'
                : isTranscribing
                  ? 'Transcription littérale de votre voix en cours (aucune analyse médicale avant « 2. Remplir »)…'
                  : 'Vérifiez, éditez ou copiez le texte ci-dessous, puis cliquez sur « 2. Remplir » pour analyser et remplir le formulaire.'}
            </DialogDescription>
          </DialogHeader>

          {/* Waveform strip during live recording */}
          {isRecording && (
            <div className="flex items-center justify-between px-3 py-2 rounded-md bg-zinc-50 dark:bg-zinc-900/70 border border-zinc-200 dark:border-zinc-800">
              <span className="text-[11px] font-mono text-zinc-500 uppercase tracking-wider">
                Signal audio micro
              </span>
              <div className="flex items-center gap-1 h-5">
                {[0.3, 0.6, 0.9, 1.0, 0.85, 0.65, 0.45, 0.75, 0.5, 0.35].map((multiplier, i) => {
                  const barHeight = Math.max(
                    4,
                    Math.min(20, Math.round(audioLevel * 20 * multiplier) + 4)
                  )
                  return (
                    <div
                      key={i}
                      style={{ height: `${barHeight}px` }}
                      className="w-1 bg-emerald-500 dark:bg-emerald-400 rounded-full transition-all duration-75"
                    />
                  )
                })}
              </div>
            </div>
          )}

          {/* Off-topic alert — shown ONLY after clicking Step 2 (2. Remplir) */}
          {!isRecording && !isBusy && isOffTopic && (
            <div className="flex items-start gap-2.5 p-3 rounded-lg bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/60 text-xs text-amber-900 dark:text-amber-200">
              <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
              <div className="space-y-0.5">
                <p className="font-semibold">Dictée hors sujet — le formulaire n’a pas été rempli</p>
                <p className="text-[11px] text-amber-800/90 dark:text-amber-300/90">
                  Aucune information clinique (motif, constantes, examen, diagnostic ou médicament) n’a été détectée dans ce texte. Éditez la dictée puis cliquez à nouveau sur « 2. Remplir », ou lancez une nouvelle dictée.
                </p>
              </div>
            </div>
          )}

          {!isRecording && !isBusy && state === 'COMPLETED' && extractedData && (
            <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-lg bg-emerald-50/70 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900/60 text-[11px] text-emerald-900 dark:text-emerald-200">
              <span className="font-medium flex items-center gap-1.5">
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                Formulaire complété :
                <span className="font-mono">
                  {[
                    extractedData.motif ? 'Motif' : null,
                    extractedData.bloodPressure ? `TA ${extractedData.bloodPressure}` : null,
                    extractedData.weightKg != null ? `${extractedData.weightKg} kg` : null,
                    extractedData.heartRateBpm != null ? `${extractedData.heartRateBpm} bpm` : null,
                    extractedData.diagnosis ? 'Diagnostic' : null,
                    extractedData.medications.length > 0
                      ? `${extractedData.medications.length} Rx`
                      : null,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
              </span>
            </div>
          )}

          {/* Transcript stage: Live / Read / Edit */}
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[11px] font-mono font-semibold uppercase tracking-wider text-zinc-500 flex items-center gap-1.5">
                <FileText className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                {isRecording ? 'Transcription en temps réel' : 'Texte de la dictée'}
              </span>

              {!isRecording && !isBusy && (
                <div className="flex items-center gap-1.5">
                  {!isEditing ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={handleStartEditing}
                      className="h-7 px-2.5 text-[11px] gap-1 cursor-pointer"
                    >
                      <Pencil className="w-3 h-3 text-emerald-600 dark:text-emerald-400" />
                      <span>Éditer</span>
                    </Button>
                  ) : (
                    <>
                      <Button
                        type="button"
                        size="sm"
                        onClick={handleSaveEdit}
                        className="h-7 px-2.5 text-[11px] gap-1 bg-zinc-900 hover:bg-zinc-800 dark:bg-zinc-100 dark:hover:bg-zinc-200 text-white dark:text-zinc-900 cursor-pointer"
                      >
                        <Check className="w-3 h-3" />
                        <span>Enregistrer</span>
                      </Button>

                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={handleCancelEdit}
                        className="h-7 px-2 text-[11px] text-zinc-500 cursor-pointer"
                      >
                        Annuler
                      </Button>
                    </>
                  )}

                  {hasTranscript && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={handleCopyTranscript}
                      className="h-7 px-2.5 text-[11px] gap-1 cursor-pointer"
                    >
                      {hasCopiedTranscript ? (
                        <>
                          <Check className="w-3 h-3 text-emerald-600" />
                          <span>Copié</span>
                        </>
                      ) : (
                        <>
                          <Copy className="w-3 h-3" />
                          <span>Copier</span>
                        </>
                      )}
                    </Button>
                  )}
                </div>
              )}
            </div>

            {isEditing && !isRecording ? (
              <textarea
                value={draftTranscript}
                onChange={(e) => setDraftTranscript(e.target.value)}
                rows={6}
                className="w-full p-3 rounded-lg bg-zinc-50 dark:bg-zinc-900 border border-emerald-500/60 focus:outline-none focus:ring-2 focus:ring-emerald-500/30 font-mono text-xs leading-relaxed text-zinc-900 dark:text-zinc-100 resize-y"
                placeholder="Modifiez ou saisissez le texte de la dictée vocale…"
                autoFocus
              />
            ) : (
              <div className="min-h-[150px] max-h-[280px] overflow-y-auto p-3.5 rounded-lg bg-zinc-50 dark:bg-zinc-900/70 border border-zinc-200 dark:border-zinc-800 font-mono text-xs leading-relaxed text-zinc-900 dark:text-zinc-100 select-text whitespace-pre-wrap">
                {hasTranscript ? (
                  <>
                    {activeTranscript}
                    {isRecording && (
                      <span className="inline-block w-1.5 h-3.5 ml-1 align-middle bg-emerald-500 animate-pulse" />
                    )}
                  </>
                ) : isTranscribing ? (
                  <span className="flex items-center gap-2 text-zinc-600 dark:text-zinc-300">
                    <Loader2 className="w-3.5 h-3.5 animate-spin text-emerald-600 shrink-0" />
                    <span>{transcriptionStatus || 'Transcription littérale de votre voix en cours…'}</span>
                  </span>
                ) : (
                  <span className="text-zinc-400 italic">
                    {isRecording
                      ? isSpeechApiActive
                        ? 'En écoute… Parlez distinctement (ex: « hello » ou vos observations cliniques).'
                        : 'Enregistrement audio actif — cliquez sur « 1. Terminer » pour afficher votre texte.'
                      : isProcessing
                        ? 'Analyse médicale et extraction en cours…'
                        : silenceDetected
                          ? 'Aucun signal vocal détecté (microphone silencieux ou coupé). Vérifiez votre micro ou cliquez sur « Éditer ».'
                          : hasRecordedAudio
                            ? 'Aucune parole détectée automatiquement. Cliquez sur « Éditer » pour saisir votre texte, ou sur « Nouvelle dictée ».'
                            : 'Aucun texte dicté pour le moment.'}
                  </span>
                )}
              </div>
            )}
          </div>

          <DialogFooter className="flex-wrap gap-2 pt-2 border-t border-zinc-200 dark:border-zinc-800">
            {isRecording ? (
              <>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={handleCancelFromModal}
                  className="text-xs text-zinc-600 hover:text-rose-600 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5 mr-1" />
                  Annuler
                </Button>
                <Button
                  type="button"
                  size="sm"
                  onClick={onStopRecording}
                  className="gap-1.5 text-xs bg-zinc-900 hover:bg-zinc-800 dark:bg-zinc-100 dark:hover:bg-zinc-200 text-white dark:text-zinc-900 font-semibold cursor-pointer"
                >
                  <Square className="w-3 h-3 fill-current" />
                  1. Terminer (Alt + R)
                </Button>
              </>
            ) : (
              <>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={handleOpenAndStart}
                  disabled={isBusy}
                  className="gap-1.5 text-xs cursor-pointer"
                >
                  <Mic className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                  Nouvelle dictée
                </Button>

                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    if (isTranscribing) {
                      handleCancelFromModal()
                    } else {
                      setIsEditing(false)
                      setIsModalOpen(false)
                    }
                  }}
                  className="text-xs cursor-pointer"
                >
                  {isTranscribing ? 'Annuler' : 'Fermer'}
                </Button>

                {/* Step 2: Remplir — validates medical relevance & fills consultation form */}
                <Button
                  type="button"
                  size="sm"
                  onClick={handleFillClick}
                  disabled={!canClickFill}
                  className="gap-1.5 text-xs bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 disabled:pointer-events-none text-white font-semibold cursor-pointer"
                >
                  {isProcessing ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Sparkles className="w-3.5 h-3.5" />
                  )}
                  2. Remplir
                </Button>
              </>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
