import { preferences } from './storage'
const storageKey = 'starry_chip_sfx'
let preference: boolean | undefined
let context: AudioContext | undefined
let noise: AudioBuffer | undefined
let output: GainNode | undefined
let voiceActive = false

export function chipSoundEnabled() {
  if (preference !== undefined) return preference
  try {
    return typeof window === 'undefined' || preferences.getItem(storageKey) !== 'off'
  } catch {
    return true
  }
}

export function setChipSoundEnabled(enabled: boolean) {
  preference = enabled
  try {
    if (typeof window !== 'undefined') preferences.setItem(storageKey, enabled ? 'on' : 'off')
  } catch {
    // Keep the preference for the current session if storage is unavailable.
  }
  updateVolume()
}

function updateVolume() {
  if (context && output) {
    output.gain.setTargetAtTime(chipSoundEnabled() ? voiceActive ? .58 : 1 : 0, context.currentTime, .018)
  }
}

export function setChipAudioVoiceActive(active: boolean) {
  voiceActive = active
  updateVolume()
}

export function unlockChipAudio() {
  if (typeof window === 'undefined' || !chipSoundEnabled()) return
  const Audio = window.AudioContext ?? (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
  if (!Audio) return
  try {
    if (!context || context.state === 'closed') {
      context = new Audio()
      output = context.createGain()
      output.connect(context.destination)
      output.gain.value = voiceActive ? .58 : 1
      noise = context.createBuffer(1, Math.ceil(context.sampleRate * .08), context.sampleRate)
      const samples = noise.getChannelData(0)
      for (let i = 0; i < samples.length; i++) samples[i] = Math.random() * 2 - 1
    }
    if (context.state !== 'running') void context.resume().catch(() => {})
  } catch {
    // Retry on the next trusted gesture if the browser blocks audio.
  }
}

function contact(audio: AudioContext, buffer: AudioBuffer, destination: GainNode, time: number, index: number, strength: number) {
  const duration = .044 + (index % 3) * .008
  const envelope = audio.createGain()
  envelope.gain.setValueAtTime(.0001, time)
  envelope.gain.exponentialRampToValueAtTime(strength, time + .003)
  envelope.gain.exponentialRampToValueAtTime(.0001, time + duration)
  envelope.connect(destination)

  const click = audio.createBufferSource()
  click.buffer = buffer
  const filter = audio.createBiquadFilter()
  filter.type = 'bandpass'
  filter.frequency.value = 2900 + (index % 3) * 170
  filter.Q.value = 1.5
  click.connect(filter).connect(envelope)
  click.start(time)
  click.stop(time + duration)
  click.onended = () => {
    click.disconnect()
    filter.disconnect()
  }

  for (const [frequency, gain] of [[2500, .18], [4200, .08]]) {
    const tone = audio.createOscillator()
    const overtone = audio.createGain()
    tone.frequency.value = frequency * (1 - (index % 4) * .012)
    overtone.gain.value = gain
    tone.connect(overtone).connect(envelope)
    tone.start(time)
    tone.stop(time + duration)
    tone.onended = () => {
      tone.disconnect()
      overtone.disconnect()
      if (frequency === 4200) envelope.disconnect()
    }
  }
}

function play(count: number, delay: number, sweep: boolean) {
  if (!context || !noise || !output || context.state !== 'running' || !chipSoundEnabled()) return
  const start = context.currentTime + Math.max(.005, delay)
  for (let i = 0; i < count; i++) {
    const spacing = sweep ? .033 : .04
    contact(context, noise, output, start + i * spacing + (i % 2) * .005, i, (sweep ? .095 : .13) / (1 + i * .18))
  }
}

export function playChipToss(count = 1, delay = 0) {
  play(Math.max(0, Math.min(5, Math.trunc(count))), delay, false)
}

export function playChipSweep() {
  play(5, .045, true)
}
