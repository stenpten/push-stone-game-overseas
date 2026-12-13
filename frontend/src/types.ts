export type GateId = 'heaven' | 'exit' | 'end'
export type SeatId = GateId | 'banker'
export type Suit = 'spade' | 'heart' | 'club' | 'diamond'
export type GameType = 'push_stone' | 'zhajinhua' | 'niuniu'
export type BalanceMode = 'global-v1' | 'room-v2' | 'ledger-zero'
export interface ZhajinhuaConfig {
  baseScore: number
  maxSingleBet: number | null
  maxRounds: number | null
  enableDiLong: boolean
  special235BeatsLeopard: boolean
  bonusAmount: number
}
export type BetMultipliers = [1, 2, 3, 5] | [1, 2, 4, 8]
export interface NiuniuConfig {
  baseScore: number
  maxGrabMultiplier: 2 | 3 | 4
  betMultipliers: BetMultipliers
  enableSpecialHands: boolean
}
export type GameSettings =
  | { gameType: 'push_stone'; config: Record<string, never> }
  | { gameType: 'zhajinhua'; config: ZhajinhuaConfig }
  | { gameType: 'niuniu'; config: NiuniuConfig }

export type Phase =
  | 'waiting_start' | 'banker_signup' | 'set_limit' | 'betting' | 'cutting' | 'dealing'
  | 'banker_arrange' | 'gate_arrange' | 'revealing' | 'settled' | 'paused'

export interface Card { id: string; rank: number; suit: Suit; hidden?: boolean }
export interface HiddenCard { hidden: true; id?: never; rank?: never; suit?: never }
export type CardView = Card | HiddenCard
export interface PairView { cards: [Card, Card]; label: string; isBomb?: boolean }
export interface HandView {
  cards: CardView[]
  dealtCount: number
  locked?: boolean
  hidden?: boolean
  head?: PairView
  tail?: PairView
}
export interface Bet { playerId: string; playerName: string; gate: GateId; amount: number }
export interface Player {
  id: string
  name: string
  beans: number
  online: boolean
  isBanker?: boolean
  isSelf?: boolean
  role?: RoomRole
  pendingSeat?: boolean
  left?: boolean
}
export interface GateState {
  id: GateId
  hand: HandView
  bets: Bet[]
  pickerId?: string
  headResult?: 'win' | 'lose'
  tailResult?: 'win' | 'lose'
  result?: 'win' | 'draw' | 'lose'
}
export interface FrameTiming {
  roomVersion?: number
  serverNow?: number
  phaseDeadline?: number | null
}
export type GameFrame = FrameTiming & { state: GameState | null }
export type GameAck = GameFrame & { ok: boolean; status?: number; error?: string }
export type ServerMessage =
  | (GameFrame & { type: 'state' })
  | (GameAck & { type: 'ack'; requestId: string })
  | { type: 'pong'; clientTs: number; serverNow: number }

interface SharedGameState extends FrameTiming {
  roomId: string
  roomName?: string
  ownerId?: string
  round: number
  phaseLabel: string
  countdown: number | null
  players: Player[]
  selfId: string
  maxPlayers: number
  balanceMode: BalanceMode
  dissolved?: boolean
  activity: string[]
  participantStats?: ParticipantStat[]
  roundResults?: Array<{ userId: string; net: number }>
}

export interface PushStoneState extends SharedGameState {
  gameType: 'push_stone'
  config: Record<string, never>
  phase: Phase
  pausedReason?: string
  bankerId?: string
  bankerCandidates: string[]
  limit: number
  accepted: number
  bankerNet: number
  refillCount: number
  totalPrincipal: number
  canRefill: boolean
  cutOwnerId?: string
  cutRank?: number
  firstSeat?: SeatId
  dealMode?: 'normal' | 'cannon'
  remainingPerSeat: number
  bankerHand: HandView
  gates: Record<GateId, GateState>
}

export interface ZhajinhuaState extends SharedGameState {
  gameType: 'zhajinhua'
  config: ZhajinhuaConfig
  phase: 'waiting' | 'betting_turn' | 'settled' | 'dissolved'
  turnPlayerId?: string
  firstPlayerId?: string
  bettingRound?: number
  turnNumber?: number
  remainingMs: number | null
  pot: number
  currentUnit: number
  seats: ZhajinhuaSeat[]
  actions: ZhajinhuaAction[]
  endReason?: 'last_player' | 'showdown'
  winnerIds?: string[]
  bonusIds?: string[]
  roundResults?: ZhajinhuaResult[]
  completedRounds: number
  summary?: RoomResultSummary
}

export interface ZhajinhuaSeat {
  playerId: string
  cards: Card[] | HiddenCard
  ready: boolean
  hasLooked: boolean
  inRound: boolean
  status?: 'active' | 'folded' | 'compared_out'
  handType?: 'high_card' | 'pair' | 'straight' | 'flush' | 'straight_flush' | 'leopard'
}

export interface ZhajinhuaAction {
  actionId: number
  type: 'look' | 'call' | 'raise' | 'compare' | 'fold' | 'timeout' | 'leave'
  playerId: string
  amount?: number
  targetId?: string
  loserId?: string
}

export interface ZhajinhuaResult {
  userId: string
  net: number
  contribution: number
  potAward: number
  bonusReceived: number
  bonusPaid: number
  bonusNet: number
}

export interface NiuniuState extends SharedGameState {
  gameType: 'niuniu'
  config: NiuniuConfig
  phase: 'waiting' | 'grab_banker' | 'player_bet' | 'show_cards' | 'settled' | 'dissolved'
  bankerId?: string
  bankerMultiplier?: number
  bankerCandidates?: string[]
  remainingMs: number | null
  seats: NiuniuSeat[]
  pairResults?: Array<{ playerId: string; winnerId: string; amount: number }>
  completedRounds: number
  summary?: RoomResultSummary
}

export interface NiuniuSeat {
  playerId: string
  cards: CardView[] | HiddenCard
  ready: boolean
  inRound: boolean
  shown: boolean
  grabMultiplier?: number
  betMultiplier?: BetMultipliers[number]
  hand?: { type: string; level: number; multiplier: number; niuIndices?: [number, number, number] }
}

export type GameState = PushStoneState | ZhajinhuaState | NiuniuState

export interface ParticipantStat {
  userId: string
  name: string
  role: 'banker' | RoomRole
  net: number
  balance: number
  finalBalance: number
  totalPrincipal: number
  refillCount: number
  totalBet: number
  roundsPlayed: number
}
export type ActionType =
  | 'START_GAME' | 'SIGN_UP_BANKER' | 'CHOOSE_BANKER' | 'SET_LIMIT' | 'PLACE_BET' | 'REFILL_BEANS' | 'CLOSE_BETTING'
  | 'CLAIM_CUT' | 'EXECUTE_CUT' | 'DEAL_ROUND' | 'SELECT_CANNON'
  | 'CLAIM_GATE_PICK' | 'ARRANGE_HAND' | 'LEAVE_ROOM' | 'DISSOLVE_ROOM'
  | 'NEXT_ROUND'
  | 'PLAYER_READY' | 'ZJH_LOOK' | 'ZJH_CALL' | 'ZJH_RAISE' | 'ZJH_COMPARE' | 'ZJH_FOLD'
  | 'NN_GRAB_BANKER' | 'NN_BET' | 'NN_SHOW'
export interface GameAction { type: ActionType; payload?: Record<string, unknown>; requestId: string }
export interface AuthUser { id: string; name: string; beans: number }
export interface AuthResponse { token?: string; user: AuthUser }

export interface AdminLoginResponse {
  token: string
  expiresAt: number
}

export interface AdminUser {
  id: string
  username: string
  createdAt: string
  password?: string | null
}

export interface AdminUsersResponse {
  users: AdminUser[]
  count: number
  inviteCode?: string
}

interface AdminRoomSummary {
  roomId: string
  gameId: number
  name: string
  gameLabel: string
  configSummary: string[]
  maxPlayers: number
  balanceMode: BalanceMode | 'room-v1'
  round: number
  phase: string
  phaseLabel: string
  status: 'waiting' | 'playing' | 'settled' | 'dissolved'
  onlineCount: number
  memberCount: number
  playerCount: number
  spectatorCount: number
  bettorCount: number
  totalBet: number
  createdAt: number
  updatedAt: number
}

export type AdminRoomListItem = AdminRoomSummary & GameSettings

export interface AdminRoomMember {
  userId: string
  username: string
  role: 'banker' | 'player' | 'spectator'
  online: boolean
  connected: boolean
  left: boolean
  lastSeen: number | null
  balance: number | null
  ready: boolean
}

export interface AdminDebugCard {
  id: string
  rank: number
  suit: string
}

export interface AdminDebugPair {
  cards: AdminDebugCard[]
  label: string
  isBomb?: boolean
}

export interface AdminDebugHand {
  position: string
  positionLabel: string
  cards: AdminDebugCard[]
  locked: boolean
  lockedByUserId: string | null
  combination: { head: AdminDebugPair; tail: AdminDebugPair } | null
}

export interface AdminDebugBet {
  userId: string
  username: string
  gate: string
  gateLabel: string
  amount: number
  settled: boolean
}

interface AdminLedgerEntry {
  userId: string
  name: string
  net: number
  balance: number
  roundNet: number | null
  refillCount: number
  totalPrincipal: number
  roundsPlayed: number
}

export interface AdminLedger {
  entries: AdminLedgerEntry[]
  escrow: number
  netTotal: number
  zeroSum: boolean
  roundNetTotal: number | null
}

export interface AdminLedgerTransaction {
  userId: string
  type: string
  amount: number
  balanceAfter: number
  createdAt: string
  gateLabel: string | null
}

interface AdminRoomDebug extends AdminRoomSummary {
  ownerId: string
  bankerId: string | null
  phaseDeadline: number | null
  paused: boolean
  players: AdminRoomMember[]
  activity: string[]
  ledger: AdminLedger
}

type AdminDebugMode<T extends GameType> = AdminRoomDebug & Extract<GameSettings, { gameType: T }>

export interface AdminPushStoneRoom extends AdminDebugMode<'push_stone'> {
  waitingFor: string[]
  limit: number
  cutOwnerId: string | null
  cutRank: number | null
  firstPosition: string | null
  mode: string | null
  bankerRevealed: boolean
  gateCardsRevealed: Record<string, boolean>
  selectors: Record<string, string>
  bets: AdminDebugBet[]
  hands: Record<string, AdminDebugHand>
  ledger: AdminLedger & { transactions: AdminLedgerTransaction[] }
}

interface AdminDebugHandType {
  type: string
  label: string
  level: number
}

export interface AdminZhajinhuaRoom extends AdminDebugMode<'zhajinhua'> {
  zhajinhua: {
    pot: number
    currentUnit: number
    bettingRound: number
    maxRounds: number | null
    turnPlayerId: string | null
    winnerIds: string[]
    bonusIds: string[]
    bonusDetails: { userId: string; received: number; paid: number; net: number }[]
    seats: {
      userId: string
      cards: AdminDebugCard[]
      hand: AdminDebugHandType
      hasLooked: boolean
      firstRoundBlind: boolean | null
      status: 'active' | 'folded' | 'compared_out'
      contribution: number
    }[]
  }
}

export interface AdminNiuniuRoom extends AdminDebugMode<'niuniu'> {
  niuniu: {
    visibilityNote?: string
    bankerMultiplier: number | null
    bankerCandidates: string[]
    seats: {
      userId: string
      cards: AdminDebugCard[]
      fifthDealt: boolean
      hand: (AdminDebugHandType & { multiplier: number }) | null
      grabMultiplier: number | null
      bankerCandidate: boolean
      isBanker: boolean
      betMultiplier: number | null
      shown: boolean
    }[]
  }
}

export type AdminRoomDetail = AdminPushStoneRoom | AdminZhajinhuaRoom | AdminNiuniuRoom

export interface AdminRoomsResponse {
  rooms: AdminRoomListItem[]
  total: number
  stateVersion: number
  syncedAt: number
}

export interface AdminRoomDetailResponse {
  room: AdminRoomDetail
  stateVersion: number
  syncedAt: number
}

export type RoomStatus = 'open' | 'playing' | 'finished'
export type RoomRole = 'player' | 'spectator'

export interface RoomHost {
  id: string
  name: string
}

/** Lightweight lobby projection. It intentionally contains no card-table state. */
export type RoomListItem = GameSettings & {
  id: string
  ownerId: string
  name: string
  status: RoomStatus
  host: RoomHost
  playerCount: number
  spectatorCount: number
  maxPlayers: number
  balanceMode: BalanceMode
  round: number
  createdAt: string
  finishedAt?: string
  phase?: GameState['phase']
  phaseLabel?: string
  joined?: boolean
  canJoin?: boolean
  canSpectate?: boolean
}

export interface RoomMembership {
  userId: string
  role: RoomRole
  joinedAt: string
}

export type RoomDetail = RoomListItem & {
  membership?: RoomMembership
}

export interface RoomResultEntry {
  userId: string
  userName: string
  role: RoomRole
  roundsPlayed: number
  totalBet: number
  net: number
  finalBalance: number
  totalPrincipal: number
  refillCount: number
}

export interface RoomResultSummary {
  roomId: string
  roomName: string
  rounds: number
  finishedAt: string
  balanceMode?: BalanceMode
  entries: RoomResultEntry[]
  frozen?: boolean
  totalNet: number
}

export interface RoomListResponse { rooms: RoomListItem[] }
export interface RoomMutationResponse {
  room: RoomDetail
  role?: RoomRole
  state?: GameState
  summary?: RoomResultSummary
}
