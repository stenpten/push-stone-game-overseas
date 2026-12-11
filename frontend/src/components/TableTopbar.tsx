import type { ReactNode } from 'react'
import { ChevronLeft, CircleHelp } from 'lucide-react'
import { MusicToggle } from './MusicControl'
import { ThemeToggle, type Theme } from './ThemeToggle'
import { VoiceControl, type useRoomVoice } from './VoiceControl'
import './table-shell.css'

interface Props {
  title: string
  summary: ReactNode
  summaryTitle?: string
  theme: Theme
  voice: ReturnType<typeof useRoomVoice>
  spectator: boolean
  onBack: () => void
  onRules: () => void
  onToggleTheme: () => void
  children: ReactNode
}

export function TableTopbar({ title, summary, summaryTitle, theme, voice, spectator, onBack, onRules, onToggleTheme, children }: Props) {
  return (
    <header className="table-topbar">
      <button type="button" className="glass-circle table-back" aria-label="返回大厅" onClick={onBack}>
        <ChevronLeft aria-hidden="true" />
      </button>
      <div className="table-heading">
        <h1 title={title}>{title}</h1>
        <p title={summaryTitle}>{summary}</p>
      </div>
      <div className="table-tools" role="group" aria-label="牌桌选项">
        <button type="button" className="glass-circle" aria-label="规则" title="规则" onClick={onRules}>
          <CircleHelp aria-hidden="true" />
          <span className="control-label" aria-hidden="true">规则</span>
        </button>
        <MusicToggle showLabel />
        <VoiceControl voice={voice} spectator={spectator} />
        <ThemeToggle theme={theme} onToggle={onToggleTheme} showLabel />
      </div>
      <div className="table-topbar-end">{children}</div>
    </header>
  )
}
