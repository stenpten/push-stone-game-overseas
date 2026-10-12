import { useEffect, useRef, useState } from 'react'
import { Volume2, VolumeX } from 'lucide-react'

type PlaybackState = 'playing' | 'paused'

export function MusicControl({ inline = false }: { inline?: boolean }) {
  const audioRef = useRef<HTMLAudioElement>(null)
  const [playback, setPlayback] = useState<PlaybackState>('paused')

  useEffect(() => {
    const audio = audioRef.current
    if (!audio) return

    void audio.play().catch(() => {
      if (audio.paused) setPlayback('paused')
    })
  }, [])

  async function play() {
    const audio = audioRef.current
    if (!audio) return

    try {
      await audio.play()
      setPlayback('playing')
    } catch {
      setPlayback('paused')
    }
  }

  function toggle() {
    const audio = audioRef.current
    if (!audio) return

    if (audio.paused) {
      void play()
    } else {
      audio.pause()
    }
  }

  return (
    <>
      <audio
        ref={audioRef}
        src="/music/大壮-上了年纪的男人-1分35至3分40.mp3"
        preload="auto"
        autoPlay
        loop
        onPlay={() => setPlayback('playing')}
        onPause={() => setPlayback('paused')}
      />
      <button
        className={`global-music-toggle ${inline ? 'inline' : ''} ${playback === 'playing' ? 'playing' : ''}`}
        aria-label={playback === 'playing' ? '暂停背景音乐' : '播放背景音乐'}
        title={playback === 'playing' ? '暂停背景音乐' : '播放背景音乐'}
        onClick={toggle}
      >
        {playback === 'playing' ? <Volume2 /> : <VolumeX />}
      </button>
    </>
  )
}
