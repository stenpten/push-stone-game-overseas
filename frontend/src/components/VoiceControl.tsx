import { useEffect, useMemo, useRef, useSyncExternalStore } from 'react'
import { Headphones, HeadphoneOff, LogOut, Mic, MicOff } from 'lucide-react'
import { setMusicVoiceDucking } from './MusicControl'
import { RoomVoice } from '../services/voice'
import type { Player } from '../types'
import './VoiceControl.css'

export function useRoomVoice(roomId: string, spectator: boolean, toast: (message: string) => void) {
  const toastRef = useRef(toast)
  useEffect(() => { toastRef.current = toast }, [toast])
  const controller = useMemo(() => new RoomVoice(roomId, message => toastRef.current(message)), [roomId])
  const state = useSyncExternalStore(controller.subscribe, controller.snapshot)
  useEffect(() => () => { void controller.close() }, [controller])
  useEffect(() => { void controller.rejoin(!spectator) }, [controller, spectator])
  const level = state.status !== 'joined' ? 1 : state.micOn || state.speaking.size > 0 ? 0.12 : 0.22
  useEffect(() => { setMusicVoiceDucking(level) }, [level])
  useEffect(() => () => setMusicVoiceDucking(1), [])
  return { controller, state }
}

export function VoiceAvatar({ player, speaking, className = '' }: { player: Player; speaking: boolean; className?: string }) {
  return <span className={`voice-avatar ${className}${speaking ? ' is-speaking' : ''}`}
    title={speaking ? `${player.name}正在说话` : player.name} aria-hidden="true">{player.name.slice(0, 1)}</span>
}

export function VoiceControl({ voice, spectator }: { voice: ReturnType<typeof useRoomVoice>; spectator: boolean }) {
  const { controller, state } = voice
  const joined = state.status === 'joined'
  const pending = state.status === 'joining' || state.status === 'closing'
  const listening = joined && !state.deafened && !state.audioBlocked && !state.reconnecting
  const canSpeak = !spectator && (!joined || state.canSpeak)
  const listenLabel = pending ? '正在切换语音频道' : state.audioBlocked ? '恢复语音播放'
    : !joined ? '加入语音并收听' : state.deafened ? '恢复收听' : '静音他人'
  const micLabel = !canSpeak ? '旁观仅可收听' : state.micOn ? '闭麦' : !joined ? '加入语音并开麦' : '开麦'
  const Headset = state.deafened ? HeadphoneOff : Headphones
  const Microphone = state.micOn ? Mic : MicOff

  return (
    <>
      <button type="button" className={`glass-circle voice-listen${state.audioBlocked ? ' audio-blocked' : ''}`}
        aria-label={listenLabel} title={listenLabel} aria-pressed={listening} disabled={pending}
        onClick={() => {
          if (!joined) void controller.joinVoice()
          else if (state.audioBlocked) controller.resumeAudio()
          else controller.toggleDeafen()
        }}>
        <Headset aria-hidden="true" />
        <span className="control-label" aria-hidden="true">{state.audioBlocked ? '恢复' : '听声'}</span>
      </button>
      <button type="button" className="glass-circle voice-mic"
        aria-label={micLabel} title={micLabel} aria-pressed={state.micOn} aria-busy={state.micBusy}
        disabled={pending || !canSpeak || state.micBusy}
        onClick={() => void (joined ? controller.toggleMic() : controller.enableMicAndJoin())}>
        <Microphone aria-hidden="true" />
        <span className="control-label" aria-hidden="true">开麦</span>
      </button>
    </>
  )
}

export function VoiceRoster({ voice, players }: { voice: ReturnType<typeof useRoomVoice>; players: Player[] }) {
  const { controller, state } = voice
  if (state.status !== 'joined') return null

  return (
    <div className="voice-panel">
      <h3>连麦成员 <span>{state.members.length}</span></h3>
      {state.reconnecting && <p role="status">语音正在重连…</p>}
      {state.audioBlocked && <button type="button" className="secondary-capsule voice-resume"
        onClick={() => controller.resumeAudio()}>点击恢复语音播放</button>}
      <ul className="voice-roster" aria-label="连麦成员">
        {state.members.map(uid => {
          const player = players.find(candidate => candidate.id === String(uid))
          if (!player) return <li key={uid}>牌友 {uid}</li>
          return <li key={uid}>
            <VoiceAvatar player={player} speaking={state.speaking.has(player.id)} />
            <span>{player.name}{player.isSelf && '（你）'}</span>
          </li>
        })}
      </ul>
      <button type="button" className="danger-capsule voice-exit" onClick={() => void controller.close()}>
        <LogOut aria-hidden="true" />退出语音频道
      </button>
    </div>
  )
}
