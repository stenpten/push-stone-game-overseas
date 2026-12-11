import { X } from 'lucide-react'
import { gameLabels, roomRuleSummary } from '../lib/gameModes'
import type { BalanceMode, GameSettings } from '../types'
import { PwaHint } from './FullscreenButton'
import { GameDialog } from './GameDialog'

const zhajinhuaHands = [
  ['豹子', '三张同点。按三条点数比较'],
  ['顺金', '三张同花且连续。按顺子次序比较'],
  ['金花', '三张同花。从最高牌起逐张比较'],
  ['顺子', '三张点数连续。按顺子次序比较'],
  ['对子', '先比对子点数，再比单张'],
  ['散牌', '从最高牌起逐张比较'],
]

const niuniuHands = [
  ['五小牛', '每张小于 5 点且五张合计不超过 10 点', '8×'],
  ['炸弹牛', '四张同点', '6×'],
  ['葫芦牛', '三张同点加两张同点', '5×'],
  ['同花牛', '五张同花', '5×'],
  ['五花牛', '五张均为 J、Q、K', '4×'],
  ['顺子牛', '五张点数连续', '4×'],
  ['牛牛', '有牛且剩余两张之和为 10 或 20', '3×'],
  ['牛九 / 牛八 / 牛七', '剩余两张之和的个位数为 9 / 8 / 7', '2×'],
  ['牛六至牛一', '剩余两张之和的个位数为 6 至 1', '1×'],
  ['无牛', '任取三张都无法凑成 10 的倍数', '1×'],
]

function RuleTable({ headings, rows }: { headings: string[]; rows: string[][] }) {
  return (
    <table className="rules-table">
      <thead><tr>{headings.map(heading => <th key={heading} scope="col">{heading}</th>)}</tr></thead>
      <tbody>{rows.map(([label, ...cells]) => (
        <tr key={label}><th scope="row">{label}</th>{cells.map((cell, index) => <td key={index}>{cell}</td>)}</tr>
      ))}</tbody>
    </table>
  )
}

function PushStoneRules({ balanceMode }: { balanceMode?: BalanceMode }) {
  return (
    <>
      <h3>开局与发牌</h3>
      <p>房主固定坐庄。庄家设置本局接注上限，闲家向天门、出门和末门下注。截止下注后，由有有效下注的闲家抢切牌权，超时由系统切牌。</p>
      <p>用 3 至 10 的四种花色，共 32 张。切牌决定首发门位。普通模式分轮发牌，每门发满四张后庄闲同时拆牌。切到 5 或 9 可打炮，庄家先拿四张并锁牌，其余三门随后发牌。</p>
      <h3>拆牌与比较</h3>
      <p>每门四张拆成两组，较小一组为头、较大一组为尾。有有效下注的闲家可抢对应门的选牌权。普通牌取两张牌点数之和的个位数，同点比最大单牌。两张同点且同颜色组成炸弹，强于任何普通牌，炸弹之间按点数比。</p>
      <RuleTable headings={['头尾比较', '闲家净输赢']} rows={[
        ['两组均严格大于庄家', '+下注额'],
        ['两组均小于或等于庄家', '−下注额'],
        ['仅一组严格大于庄家', '退还本金，净输赢 0'],
      ]} />
      <h3>房间欢乐豆</h3>
      <p>
        {balanceMode === 'global-v1' ? '本桌以账号余额下注，庄家以净输赢记账。'
          : '闲家从 10,000 豆起步，余额归零时可补领 5,000 豆，每房最多两次。庄家以净输赢记账。'}
        旁观者只看流程和结算结果，手牌全程保持背面。
      </p>
    </>
  )
}

function ZhajinhuaRules() {
  return (
    <>
      <h3>入座与轮转</h3>
      <p>2 至 10 人使用一副 52 张牌，每人三张。全员准备后发牌，每人先投入房间底分。每局首家行动席位按座位顺时针轮转，局内也按顺时针行动，30 秒超时自动弃牌。第一轮可看牌或闷牌，第 2 轮起才可主动比牌。</p>
      <h3>牌型由大到小</h3>
      <RuleTable headings={['牌型', '比较方法']} rows={zhajinhuaHands} />
      <p>单张点数 A 最大，2 最小。顺子及顺金中 Q-K-A 最大。开启地龙时 A-2-3 排第二，关闭时排最末。K-A-2 不成顺。开启 235 吃豹子时，非同花的 2-3-5 仅遇豹子时获胜，其余情况按最小散牌比较。</p>
      <h3>下注与比牌费用</h3>
      <p>以当前闷注额为基准，开局等于房间底分。加注后，闷牌以实付额作为新闷注额，明牌以实付额除以二向上取整。设有单注上限时，闷注上限是明注上限的一半。</p>
      <RuleTable headings={['操作', '闷牌', '明牌']} rows={[
        ['跟注', '1× 闷注额', '2× 闷注额'],
        ['主动比牌', '2× 闷注额', '4× 闷注额'],
      ]} />
      <h3>底池与有喜</h3>
      <p>仅剩一人时由该玩家赢得底池，达到设定轮数后由未出局者自动比牌。主动比牌同牌力时发起者负。自动比牌先判定最大牌力，开启 235 吃豹子时，由场上非同花 235 克制最大的豹子。同牌力赢家平分底池，余豆从本局首家起按顺时针逐人发一豆。所有参战者从 0 豆起按净输赢记账。</p>
      <p>喜钱大于 0 时，完成第一轮行动时仍保持闷牌且持顺金或豹子者，结算时亮牌触发有喜。比牌输赢、中途弃牌及其余人全弃牌均照常触发。每位有喜玩家分别向本局其他每位参战者收取喜钱，多人有喜时彼此的支付抵消，整局净额之和为 0。</p>
    </>
  )
}

function NiuniuRules() {
  return (
    <>
      <h3>看牌抢庄</h3>
      <p>2 至 10 人使用一副 52 张牌。全员准备后盲抢庄，可选不抢或 1 倍至房间上限。最高倍数者坐庄，同倍随机选庄。全员不抢时随机选一人以 1 倍坐庄。定庄后闲家继续盖牌押欢乐豆，全员下注完成后一次看齐自己的五张牌，再凑牛亮牌。</p>
      <p>抢庄、下注和亮牌各限时 15 秒。超时依次默认不抢、选最低下注倍数、自动亮牌。</p>
      <h3>牌型由大到小</h3>
      <p>A 计 1 点，J、Q、K 计 10 点，其余按牌面计点。三张点数之和为 10 的倍数即有牛，剩余两张决定牛型。开启特殊牌型时，表中前六种直接判定，免凑 10。顺子含 A-2-3-4-5 和 10-J-Q-K-A，K-A-2-3-4 不成顺，同花顺按已有牌型的优先级判定。</p>
      <RuleTable headings={['牌型', '条件', '倍率']} rows={niuniuHands} />
      <p>炸弹牛先比四条，葫芦牛先比三条。其余同牌型比最大单牌，K 最大、A 最小。同点按黑桃、红桃、梅花、方块顺序比较。</p>
      <h3>庄闲结算</h3>
      <p>庄家逐一与闲家比牌。每对庄闲的赢家收款，输家支付等额豆数。全部参战者从 0 豆起记账，余额允许为负。</p>
      <p className="rules-formula">结算额 = 底分 × 庄家抢庄倍数 × 该闲家下注倍数 × 赢家牌型倍率</p>
    </>
  )
}

export function RulesModal({ settings, onClose }: { settings: GameSettings & { balanceMode?: BalanceMode }; onClose: () => void }) {
  return (
    <GameDialog titleId="table-rules-title" onClose={onClose} className="rules-dialog">
      <section className="bottom-sheet rules-sheet">
        <header className="sheet-head">
          <h2 id="table-rules-title">{gameLabels[settings.gameType]}规则</h2>
          <button type="button" className="glass-circle" aria-label="关闭规则" onClick={onClose}><X /></button>
        </header>
        <ul className="rule-badges" aria-label="本房规则配置">{roomRuleSummary(settings, true).map(rule => <li key={rule}>{rule}</li>)}</ul>
        <div className="rules-body">
          {settings.gameType === 'push_stone' ? <PushStoneRules balanceMode={settings.balanceMode} /> : (
            <>
              {settings.gameType === 'zhajinhua' ? <ZhajinhuaRules /> : <NiuniuRules />}
              <h3>中途入房</h3>
              <p>局中加入且有空位时，先旁观，本局结算后入座，下一局一起准备。旁观时全程看不到任何手牌，只能查看公开流程与最终输赢。</p>
            </>
          )}
        </div>
        <PwaHint />
      </section>
    </GameDialog>
  )
}
