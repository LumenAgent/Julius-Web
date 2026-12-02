'use client'

import { useEffect, useRef, useState } from 'react'
import * as I from './icons'

export function CameraModal({
  onCapture,
  onNativeFallback,
  onClose,
}: {
  onCapture: (dataUrl: string, name: string) => void
  onNativeFallback: () => void
  onClose: () => void
}) {
  const videoRef = useRef<HTMLVideoElement>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const [facingMode, setFacingMode] = useState<'environment' | 'user'>('environment')
  const [flashOn, setFlashOn] = useState(false)
  const [torchSupported, setTorchSupported] = useState(false)
  const [error, setError] = useState('')
  const [flashingScreen, setFlashingScreen] = useState(false)

  useEffect(() => {
    let active = true
    async function startCamera() {
      setError('')
      setFlashOn(false)
      streamRef.current?.getTracks().forEach((t) => t.stop())

      if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
        setError('Live camera requires HTTPS or localhost. Use Native Camera below.')
        return
      }
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: facingMode }, width: { ideal: 1920 }, height: { ideal: 1080 } },
          audio: false,
        })
        if (!active) {
          stream.getTracks().forEach((t) => t.stop())
          return
        }
        streamRef.current = stream
        if (videoRef.current) {
          videoRef.current.srcObject = stream
        }
        const track = stream.getVideoTracks()[0]
        const caps = track?.getCapabilities?.() as { torch?: boolean } | undefined
        setTorchSupported(Boolean(caps?.torch))
      } catch {
        if (active) {
          setError('Camera permission unavailable in browser. Use Native Camera below.')
        }
      }
    }
    void startCamera()
    return () => {
      active = false
      streamRef.current?.getTracks().forEach((t) => t.stop())
      streamRef.current = null
    }
  }, [facingMode])

  const toggleFlash = async () => {
    const next = !flashOn
    setFlashOn(next)
    const track = streamRef.current?.getVideoTracks()[0]
    if (track && torchSupported) {
      try {
        await track.applyConstraints({
          advanced: [{ torch: next } as MediaTrackConstraintSet],
        })
      } catch {
        // Screen flash fallback stays active
      }
    }
  }

  const snap = () => {
    const video = videoRef.current
    if (!video || !video.videoWidth) return
    if (flashOn && !torchSupported) {
      setFlashingScreen(true)
      setTimeout(() => setFlashingScreen(false), 180)
    }
    const canvas = document.createElement('canvas')
    canvas.width = video.videoWidth
    canvas.height = video.videoHeight
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height)
    const dataUrl = canvas.toDataURL('image/jpeg', 0.9)
    onCapture(dataUrl, `photo-${Date.now()}.jpg`)
  }

  return (
    <div
      className="fixed inset-0 z-50 flex flex-col bg-black/95 text-white"
      onClick={onClose}
    >
      {flashingScreen && <div className="pointer-events-none fixed inset-0 z-50 bg-white/90" />}
      <div
        className="flex items-center justify-between px-4 pb-3 pt-[max(1rem,env(safe-area-inset-top))]"
        onClick={(e) => e.stopPropagation()}
      >
        <button
          type="button"
          onClick={() => void toggleFlash()}
          aria-label="Toggle flash"
          className={`inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-bold transition ${
            flashOn ? 'bg-gold text-[#18181b]' : 'bg-white/12 text-white hover:bg-white/20'
          }`}
        >
          <I.FlashIcon size={15} />
          <span>{flashOn ? 'Flash On' : 'Flash Off'}</span>
        </button>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setFacingMode((m) => (m === 'environment' ? 'user' : 'environment'))}
            className="rounded-full bg-white/12 px-3 py-1.5 text-xs font-medium text-white hover:bg-white/20"
          >
            Flip
          </button>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close camera"
            className="grid size-8 place-items-center rounded-full bg-white/12 text-white hover:bg-white/20"
          >
            <I.CloseIcon size={16} />
          </button>
        </div>
      </div>

      <div
        className="relative flex flex-1 items-center justify-center overflow-hidden px-3"
        onClick={(e) => e.stopPropagation()}
      >
        {error ? (
          <div className="max-w-xs space-y-4 text-center">
            <p className="text-sm text-white/80">{error}</p>
            <button
              type="button"
              onClick={() => {
                onClose()
                onNativeFallback()
              }}
              className="rounded-xl bg-gold px-5 py-2.5 text-sm font-bold text-[#18181b]"
            >
              Open Device Camera
            </button>
          </div>
        ) : (
          <video
            ref={videoRef}
            autoPlay
            playsInline
            muted
            className="max-h-full w-full max-w-2xl rounded-2xl object-contain"
          />
        )}
      </div>

      {!error && (
        <div
          className="flex items-center justify-center pb-[max(1.5rem,env(safe-area-inset-bottom))] pt-4"
          onClick={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            onClick={snap}
            aria-label="Capture photo"
            className="grid size-16 place-items-center rounded-full border-4 border-white bg-white/20 transition active:scale-95"
          >
            <span className="size-12 rounded-full bg-white" />
          </button>
        </div>
      )}
    </div>
  )
}
