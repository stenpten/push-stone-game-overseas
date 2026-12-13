import { useEffect, useState } from 'react'
import { Music } from 'lucide-react'

type PlaybackState = 'playing' | 'paused'

const MUSIC_SRC = '/music/大壮-上了年纪的男人-1分35至3分40.mp3'

/**
 * 音频元素放在模块级，页面切换（登录 → 大厅 → 牌桌）时不会中断或重播。
 * 首次点击前完全不创建元素：preload='none'，避免首屏拉取 5 MB MP3 抢占登录与接口带宽。
 */
let audio: HTMLAudioElement | null = null
let volume = 1
let fade: number | undefined

export function setMusicVoiceDucking(level: number) {
  volume = Math.max(0, Math.min(1, level))
  if (fade !== undefined) window.cancelAnimationFrame(fade)
  const element = audio
  if (!element) return
  const start = performance.now()
  const from = element.volume
  function step(now: number) {
    const progress = Math.min(1, Math.max(0, (now - start) / 240))
    element!.volume = from + (volume - from) * progress
    if (progress < 1) fade = window.requestAnimationFrame(step)
  }
  fade = window.requestAnimationFrame(step)
}

const listeners = new Set<(state: PlaybackState) => void>()

function notify(state: PlaybackState) {
  listeners.forEach(listener => listener(state))
}

function ensureAudio(): HTMLAudioElement {
  if (audio) return audio
  const element = new Audio(MUSIC_SRC)
  element.preload = 'none'
  element.loop = true
  element.volume = volume
  element.addEventListener('play', () => notify('playing'))
  element.addEventListener('pause', () => notify('paused'))
  audio = element
  return element
}

export function MusicToggle({ className = '', showLabel = false }: { className?: string; showLabel?: boolean }) {
  const [playback, setPlayback] = useState<PlaybackState>('paused')

  useEffect(() => {
    listeners.add(setPlayback)
    setPlayback(audio && !audio.paused ? 'playing' : 'paused')
    return () => {
      listeners.delete(setPlayback)
    }
  }, [])

  function toggle() {
    const element = ensureAudio()
    if (element.paused) void element.play().catch(() => undefined)
    else element.pause()
  }

  const playing = playback === 'playing'

  return (
    <button
      type="button"
      className={`glass-circle music-toggle${playing ? ' playing' : ''}${showLabel ? ' has-label' : ''} ${className}`}
      aria-label={playing ? '暂停背景音乐' : '播放背景音乐'}
      title={playing ? '暂停背景音乐' : '播放背景音乐'}
      aria-pressed={playing}
      onClick={toggle}
    >
      <Music aria-hidden="true" />
      {showLabel && <span className="control-label" aria-hidden="true">音乐</span>}
    </button>
  )
}
