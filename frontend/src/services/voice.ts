import type { IAgoraRTC, IAgoraRTCClient, IAgoraRTCRemoteUser, IMicrophoneAudioTrack } from 'agora-rtc-sdk-ng'
import { ApiError, request } from './api'

type VoiceToken = { appId: string; channel: string; uid: number; canSpeak: boolean; token: string }
type VoiceState = {
  status: 'idle' | 'joining' | 'joined' | 'closing'
  canSpeak: boolean
  micOn: boolean
  micBusy: boolean
  deafened: boolean
  audioBlocked: boolean
  reconnecting: boolean
  members: readonly number[]
  speaking: ReadonlySet<string>
}

type Session = {
  abort: AbortController
  sdk?: IAgoraRTC
  client?: IAgoraRTCClient
  joining?: Promise<unknown>
  mic?: IMicrophoneAudioTrack
  onAutoplayFailed?: () => void
  renewing?: boolean
}

const initialState: VoiceState = {
  status: 'idle', canSpeak: false, micOn: false, micBusy: false, deafened: false,
  audioBlocked: false, reconnecting: false, members: [], speaking: new Set<string>(),
}

function fetchToken(roomId: string, signal: AbortSignal) {
  return request<VoiceToken>('/voice/token', { method: 'POST', body: JSON.stringify({ roomId }), signal })
}

function voiceError(error: unknown, fallback: string) {
  if (error instanceof ApiError) return error.message
  const code = typeof error === 'object' && error && 'code' in error ? String(error.code) : ''
  const name = error instanceof Error ? error.name : ''
  if (code === 'PERMISSION_DENIED' || name === 'NotAllowedError') return '麦克风权限被拒，请在浏览器设置中允许访问'
  if (code === 'DEVICE_NOT_FOUND' || name === 'NotFoundError') return '未找到麦克风，请检查设备'
  if (code === 'NOT_READABLE' || name === 'NotReadableError') return '麦克风暂不可用，请检查是否被其他应用占用'
  return fallback
}

export class RoomVoice {
  private session?: Session
  private state = initialState
  private listeners = new Set<() => void>()
  private closing?: Promise<void>
  private closeGeneration = 0

  constructor(private roomId: string, private toast: (message: string) => void) {}

  snapshot = () => this.state

  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  private update(patch: Partial<VoiceState>) {
    this.state = { ...this.state, ...patch }
    for (const listener of this.listeners) listener()
  }

  async joinVoice(roomId = this.roomId) {
    if (this.session || this.closing || roomId !== this.roomId) return
    if (!window.isSecureContext) {
      this.toast('房内语音需要 HTTPS，请通过安全地址打开牌桌')
      return
    }
    const session: Session = { abort: new AbortController() }
    this.session = session
    this.update({ status: 'joining' })
    try {
      const credentials = await fetchToken(roomId, session.abort.signal)
      const { default: sdk } = await import('agora-rtc-sdk-ng')
      if (this.session !== session) return
      session.sdk = sdk
      const client = session.client = sdk.createClient({ mode: 'live', codec: 'vp8' })
      const syncMembers = () => {
        const next = [credentials.uid, ...client.remoteUsers.map(user => Number(user.uid))]
        this.update({ members: next })
      }
      session.onAutoplayFailed = () => {
        if (this.session === session && !this.state.deafened && !this.state.audioBlocked) {
          this.update({ audioBlocked: true })
          this.toast('浏览器暂停了声音，请点击语音按钮恢复播放')
        }
      }
      sdk.on('autoplay-failed', session.onAutoplayFailed)
      client.on('user-joined', syncMembers)
      client.on('user-left', syncMembers)
      client.on('user-published', async (user, mediaType) => {
        if (mediaType !== 'audio' || this.session !== session) return
        try {
          await client.subscribe(user, 'audio')
          if (this.session === session && !this.state.deafened) user.audioTrack?.play()
        } catch {
          if (this.session === session && user.hasAudio) this.toast('语音接收暂时中断，请检查网络')
        }
      })
      client.on('user-unpublished', (user, mediaType) => {
        if (mediaType === 'audio') user.audioTrack?.stop()
      })
      client.on('volume-indicator', levels => {
        const speaking = new Set(levels
          .filter(({ uid, level }) => level >= 6 && (uid !== credentials.uid || this.state.micOn))
          .map(({ uid }) => String(uid)))
        if (speaking.size !== this.state.speaking.size || [...speaking].some(uid => !this.state.speaking.has(uid))) {
          this.update({ speaking })
        }
      })
      client.on('connection-state-change', (next, previous) => {
        if (next === 'RECONNECTING' || next === 'CONNECTED') {
          this.update({ reconnecting: next === 'RECONNECTING', ...(next === 'RECONNECTING' ? { speaking: new Set<string>() } : {}) })
        } else if (next === 'DISCONNECTED' && previous !== 'CONNECTING' && this.state.status === 'joined' && !session.renewing) {
          this.toast('语音连接已断开，请重新加入')
          void this.close()
        }
      })
      client.on('token-privilege-will-expire', () => void this.renew(session, credentials, false))
      client.on('token-privilege-did-expire', () => void this.renew(session, credentials, true))
      await client.setClientRole(credentials.canSpeak ? 'host' : 'audience')
      if (this.session !== session) return
      session.joining = client.join(credentials.appId, credentials.channel, credentials.token, credentials.uid)
      await session.joining
      if (this.session !== session) return
      client.enableAudioVolumeIndicator()
      this.update({ status: 'joined', canSpeak: credentials.canSpeak })
      syncMembers()
    } catch (error) {
      if (this.session !== session) return
      this.toast(voiceError(error, '暂时无法加入房内语音，请检查网络后重试'))
      await this.close()
    }
  }

  private async renew(session: Session, previous: VoiceToken, expired: boolean) {
    const client = session.client
    if (!client || this.session !== session || session.renewing) return
    session.renewing = true
    try {
      const fresh = await fetchToken(this.roomId, session.abort.signal)
      if (this.session !== session) return
      if (fresh.canSpeak !== previous.canSpeak || (expired && client.connectionState === 'DISCONNECTED')) {
        await this.restart()
        return
      }
      await client.renewToken(fresh.token)
    } catch (error) {
      if (this.session !== session) return
      if (expired || (error instanceof ApiError && [401, 403, 404].includes(error.status))) {
        this.toast(voiceError(error, '语音续签失败，请重新加入'))
        await this.close()
      }
    } finally {
      session.renewing = false
    }
  }

  async rejoin(canSpeak: boolean) {
    if (this.state.status !== 'joined' || this.state.canSpeak === canSpeak) return
    await this.restart()
  }

  private async restart() {
    const closed = this.close()
    const generation = this.closeGeneration
    await closed
    if (generation === this.closeGeneration) await this.joinVoice()
  }

  async toggleMic() {
    const session = this.session
    const client = session?.client
    if (!session || !client || !this.state.canSpeak || this.state.status !== 'joined' || this.state.micBusy) return
    this.update({ micBusy: true })
    const micOn = !this.state.micOn
    try {
      if (session.mic) {
        await session.mic.setMuted(!micOn)
      } else {
        const track = await session.sdk!.createMicrophoneAudioTrack({ AEC: true, ANS: true, AGC: true })
        if (this.session !== session) { track.close(); return }
        session.mic = track
        try {
          await client.publish(track)
        } catch (error) {
          track.close()
          session.mic = undefined
          throw error
        }
      }
      if (this.session === session) this.update({ micOn })
    } catch (error) {
      if (this.session === session) this.toast(voiceError(error, '开关麦克风失败，请检查设备后重试'))
    } finally {
      if (this.session === session) this.update({ micBusy: false })
    }
  }

  toggleDeafen() {
    const session = this.session
    if (!session?.client || this.state.status !== 'joined') return
    const deafened = !this.state.deafened
    this.update({ deafened, audioBlocked: false })
    if (!deafened) session.sdk?.resumeAudioContext()
    this.playRemote(session.client.remoteUsers, !deafened)
  }

  resumeAudio() {
    const session = this.session
    if (!session?.client || this.state.deafened) return
    this.update({ audioBlocked: false })
    session.sdk?.resumeAudioContext()
    this.playRemote(session.client.remoteUsers, true)
  }

  private playRemote(users: IAgoraRTCRemoteUser[], play: boolean) {
    for (const user of users) {
      if (play) user.audioTrack?.play()
      else user.audioTrack?.stop()
    }
  }

  close(): Promise<void> {
    this.closeGeneration += 1
    const session = this.session
    if (!session) return this.closing ?? Promise.resolve()
    this.session = undefined
    session.abort.abort()
    session.mic?.close()
    if (session.onAutoplayFailed) session.sdk?.off('autoplay-failed', session.onAutoplayFailed)
    session.client?.removeAllListeners()
    this.playRemote(session.client?.remoteUsers ?? [], false)
    this.update({ ...initialState, status: 'closing' })
    this.closing = (async () => {
      try {
        await session.joining?.catch(() => undefined)
        if (session.client && session.client.connectionState !== 'DISCONNECTED') await session.client.leave()
      } catch {
        // The local track is already closed even if network teardown fails.
      } finally {
        this.closing = undefined
        this.update(initialState)
      }
    })()
    return this.closing
  }
}
