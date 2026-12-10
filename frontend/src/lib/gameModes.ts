import type { BetMultipliers, GameSettings, GameType, NiuniuConfig, ZhajinhuaConfig } from '../types'

export const gameLabels: Record<GameType, string> = {
  push_stone: '推大十',
  zhajinhua: '炸金花',
  niuniu: '抢庄牛牛',
}

export const gameTypes = ['push_stone', 'zhajinhua', 'niuniu'] as const
export const betMultiplierOptions: [BetMultipliers, BetMultipliers] = [[1, 2, 3, 5], [1, 2, 4, 8]]

export const zhajinhuaDefaults: ZhajinhuaConfig = {
  baseScore: 2, maxSingleBet: null, maxRounds: null, enableDiLong: false, special235BeatsLeopard: true, bonusAmount: 10,
}

export const niuniuDefaults: NiuniuConfig = {
  baseScore: 10, maxGrabMultiplier: 4, betMultipliers: betMultiplierOptions[0], enableSpecialHands: true,
}

export function roomRuleSummary(settings: GameSettings, full = false): string[] {
  switch (settings.gameType) {
    case 'push_stone': return ['房主坐庄', '四门牌桌', '1:1 结算']
    case 'zhajinhua': {
      const config = settings.config
      return [
        `底分 ${config.baseScore}`,
        config.maxSingleBet === null ? '明注不限' : `明注上限 ${config.maxSingleBet}`,
        ...(full || config.maxRounds !== null ? [config.maxRounds === null ? '轮数不限' : `最多 ${config.maxRounds} 轮`] : []),
        ...(full || config.enableDiLong ? [config.enableDiLong ? '地龙开启' : '地龙关闭'] : []),
        ...(full ? [config.special235BeatsLeopard ? '235 吃豹子' : '235 吃豹子关闭'] : []),
        config.bonusAmount > 0 ? `有喜 ${config.bonusAmount} 豆` : '有喜关闭',
      ]
    }
    case 'niuniu': return [
      `底分 ${settings.config.baseScore}`, `最高抢庄 ${settings.config.maxGrabMultiplier}×`,
      `下注 ${settings.config.betMultipliers.join(' / ')}×`,
      settings.config.enableSpecialHands ? '特殊牌型开启' : '特殊牌型关闭',
    ]
  }
}
