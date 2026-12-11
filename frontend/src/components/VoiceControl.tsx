import { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { Headphones, LogOut, Mic, MicOff, Volume2, VolumeX, X } from 'lucide-react'
import { RoomVoice } from '../services/voice'
import type { Player } from '../types'
import { GameDialog } from './GameDialog'
import './VoiceControl.css'

export function useRoomVoice(roomId: string, spectator: boolean, toast: (message: string) => void) {
  const toastRef = useRef(toast)
  useEffect(() => { toastRef.current = toast }, [toast])
  const controller = useMemo(() => new RoomVoice(roomId, message => toastRef.current(message)), [roomId])
  const state = useSyncExternalStore(controller.subscribe, controller.snapshot)
  useEffect(() => () => { void controller.close() }, [controller])
  useEffect(() => { void controller.rejoin(!spectator) }, [controller, spectator])
  return { controller, state }
}

export function VoiceAvatar({ player, speaking, className = '' }: { player: Player; speaking: boolean; className?: string }) {
  return <span className={`voice-avatar ${className}${speaking ? ' is-speaking' : ''}`}
    title={speaking ? `${player.name}正在说话` : player.name} aria-hidden="true">{player.name.slice(0, 1)}</span>
}

export function VoiceControl({ voice, players }: { voice: ReturnType<typeof useRoomVoice>; players: Player[] }) {
  const { controller, state } = voice
  const [open, setOpen] = useState(false)
  const titleId = useId()
  const joined = state.status === 'joined'
  const label = joined ? state.reconnecting ? '语音重连中' : state.micOn ? '语音已开麦' : '语音收听中'
    : state.status === 'joining' ? '正在加入语音' : '加入房内语音'
  const Icon = !joined ? Headphones : !state.canSpeak ? state.deafened ? VolumeX : Headphones : state.micOn ? Mic : MicOff
  return <>
    <button type="button" className={`glass-circle voice-toggle${joined ? ' is-joined' : ''}`}
      aria-label={label} title={label} aria-haspopup={joined ? 'dialog' : undefined}
      disabled={state.status === 'joining' || state.status === 'closing'} onClick={() => {
        if (joined) {
          if (state.audioBlocked) controller.resumeAudio()
          setOpen(true)
        } else void controller.joinVoice()
      }}>
      <Icon />
      {state.audioBlocked && <i aria-hidden="true" />}
    </button>
    {open && joined && <GameDialog titleId={titleId} className="voice-dialog" onClose={() => setOpen(false)}>
      <section className="bottom-sheet">
        <header className="sheet-head">
          <h2 id={titleId}>房内语音</h2>
          <button type="button" className="glass-circle" aria-label="关闭语音菜单" onClick={() => setOpen(false)}><X /></button>
        </header>
        {state.reconnecting && <p role="status">语音正在重连…</p>}
        {state.audioBlocked && <button type="button" className="primary-capsule" onClick={() => controller.resumeAudio()}>点击恢复语音播放</button>}
        <div className="voice-actions">
          <button type="button" className="secondary-capsule" disabled={!state.canSpeak || state.micBusy}
            onClick={() => void controller.toggleMic()}>
            {state.micOn ? <Mic /> : <MicOff />}
            {state.canSpeak ? state.micOn ? '闭麦' : '开麦' : '旁观仅可收听'}
          </button>
          <button type="button" className="secondary-capsule" onClick={() => controller.toggleDeafen()}>
            {state.deafened ? <VolumeX /> : <Volume2 />}{state.deafened ? '恢复收听' : '静音他人'}
          </button>
        </div>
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
        <button type="button" className="danger-capsule voice-exit" onClick={() => {
          setOpen(false)
          void controller.close()
        }}><LogOut />退出语音</button>
      </section>
    </GameDialog>}
  </>
}
