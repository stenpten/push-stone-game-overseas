import { useEffect, useState } from 'react'
import { Volume2, VolumeX } from 'lucide-react'

type PlaybackState = 'playing' | 'paused'

const MUSIC_SRC = '/music/大壮-上了年纪的男人-1分35至3分40.mp3'

/** 音频元素放在模块级，页面切换（登录 → 大厅 → 牌桌）时不会中断或重播。 */
let audio: HTMLAudioElement | null = null
let autoStartTried = false
const listeners = new Set<(state: PlaybackState) => void>()

function notify(state: PlaybackState) {
  listeners.forEach(listener => listener(state))
}

function ensureAudio(): HTMLAudioElement {
  if (audio) return audio
  const element = new Audio(MUSIC_SRC)
  element.preload = 'auto'
  element.loop = true
  element.addEventListener('play', () => notify('playing'))
  element.addEventListener('pause', () => notify('paused'))
  audio = element
  return element
}

export function MusicToggle({ className = '' }: { className?: string }) {
  const [playback, setPlayback] = useState<PlaybackState>('paused')

  useEffect(() => {
    const element = ensureAudio()
    if (!autoStartTried) {
      autoStartTried = true
      void element.play().catch(() => undefined)
    }
    listeners.add(setPlayback)
    setPlayback(element.paused ? 'paused' : 'playing')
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
      className={`glass-circle music-toggle ${playing ? 'playing' : ''} ${className}`}
      aria-label={playing ? '暂停背景音乐' : '播放背景音乐'}
      aria-pressed={playing}
      onClick={toggle}
    >
      {playing ? <Volume2 /> : <VolumeX />}
    </button>
  )
}
