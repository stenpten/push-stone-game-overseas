import { useState } from 'react'
import { betMultiplierOptions, niuniuDefaults, zhajinhuaDefaults } from '../lib/gameModes'
import type { GameSettings, GameType, NiuniuConfig } from '../types'

function NumberField({ name, label, defaultValue, min = 1, disabled = false }: {
  name: string; label: string; defaultValue: number; min?: number; disabled?: boolean
}) {
  return (
    <label className="field mode-number">
      <span>{label}</span>
      <input type="number" name={name} defaultValue={defaultValue} min={min} max={Number.MAX_SAFE_INTEGER} step={1} required disabled={disabled} />
    </label>
  )
}

function Toggle({ name, label, defaultChecked, onChange }: {
  name: string; label: string; defaultChecked: boolean; onChange?: (checked: boolean) => void
}) {
  return (
    <label className="mode-toggle">
      <input name={name} type="checkbox" defaultChecked={defaultChecked} onChange={event => onChange?.(event.target.checked)} />
      <span>{label}</span>
    </label>
  )
}

function LimitField({ name, label, defaultValue }: { name: string; label: string; defaultValue: number }) {
  const [unlimited, setUnlimited] = useState(true)
  return (
    <div className="mode-limit">
      <NumberField name={name} label={label} defaultValue={defaultValue} disabled={unlimited} />
      <Toggle name={`${name}Unlimited`} label="不设上限" defaultChecked onChange={setUnlimited} />
    </div>
  )
}

export function RoomRuleFields({ gameType }: { gameType: GameType }) {
  if (gameType === 'push_stone') return null
  if (gameType === 'zhajinhua') {
    return (
      <div className="mode-fields">
        <NumberField name="baseScore" label="底分" defaultValue={zhajinhuaDefaults.baseScore} />
        <LimitField name="maxSingleBet" label="明牌单注上限" defaultValue={20} />
        <LimitField name="maxRounds" label="最大下注轮数" defaultValue={10} />
        <NumberField name="bonusAmount" label="有喜喜钱（0 为关闭）" defaultValue={zhajinhuaDefaults.bonusAmount} min={0} />
        <Toggle name="enableDiLong" label="开启地龙" defaultChecked={zhajinhuaDefaults.enableDiLong} />
        <Toggle name="special235BeatsLeopard" label="235 吃豹子" defaultChecked={zhajinhuaDefaults.special235BeatsLeopard} />
      </div>
    )
  }
  return (
    <div className="mode-fields">
      <NumberField name="baseScore" label="底分" defaultValue={niuniuDefaults.baseScore} />
      <label className="field mode-number">
        <span>最大抢庄倍数</span>
        <select name="maxGrabMultiplier" defaultValue={niuniuDefaults.maxGrabMultiplier}>
          {[2, 3, 4].map(value => <option key={value} value={value}>{value}×</option>)}
        </select>
      </label>
      <fieldset className="mode-bet-options">
        <legend>闲家下注倍数</legend>
        {betMultiplierOptions.map((values, index) => (
          <label key={index}><input type="radio" name="betMultipliers" value={index} defaultChecked={index === 0} />{values.join(' / ')} 倍</label>
        ))}
      </fieldset>
      <Toggle name="enableSpecialHands" label="启用特殊牌型" defaultChecked={niuniuDefaults.enableSpecialHands} />
    </div>
  )
}

export function readRoomSettings(gameType: GameType, form: HTMLFormElement): GameSettings {
  const data = new FormData(form)
  const integer = (name: string) => Number(data.get(name))
  switch (gameType) {
    case 'push_stone': return { gameType, config: {} }
    case 'zhajinhua': return {
      gameType,
      config: {
        baseScore: integer('baseScore'),
        maxSingleBet: data.has('maxSingleBetUnlimited') ? null : integer('maxSingleBet'),
        maxRounds: data.has('maxRoundsUnlimited') ? null : integer('maxRounds'),
        bonusAmount: integer('bonusAmount'),
        enableDiLong: data.has('enableDiLong'),
        special235BeatsLeopard: data.has('special235BeatsLeopard'),
      },
    }
    case 'niuniu': return {
      gameType,
      config: {
        baseScore: integer('baseScore'),
        maxGrabMultiplier: integer('maxGrabMultiplier') as NiuniuConfig['maxGrabMultiplier'],
        betMultipliers: betMultiplierOptions[data.get('betMultipliers') === '1' ? 1 : 0],
        enableSpecialHands: data.has('enableSpecialHands'),
      },
    }
  }
}
