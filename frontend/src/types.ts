export type GateId = 'heaven' | 'exit' | 'end'
export type SeatId = GateId | 'banker'
export type Suit = 'spade' | 'heart' | 'club' | 'diamond'
export type Phase =
  | 'waiting_start' | 'banker_signup' | 'set_limit' | 'betting' | 'cutting' | 'dealing'
  | 'banker_arrange' | 'gate_arrange' | 'revealing' | 'settled' | 'paused'

export interface Card { id: string; rank: number; suit: Suit; hidden?: boolean }
export interface PairView { cards: [Card, Card]; label: string; isBomb?: boolean }
export interface HandView {
  cards: Card[]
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
export interface GameState {
  roomId: string
  round: number
  phase: Phase
  phaseLabel: string
  countdown: number | null
  pausedReason?: string
  players: Player[]
  selfId: string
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
  activity: string[]
  participantStats?: ParticipantStat[]
}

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

export interface AdminRoomListItem {
  roomId: string
  gameId: number
  name: string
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

export interface AdminRoomMember {
  userId: string
  username: string
  role: 'banker' | 'player' | 'spectator'
  online: boolean
  connected: boolean
  left: boolean
  lastSeen: number | null
  balance: number | null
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

export interface AdminRoomDetail extends AdminRoomListItem {
  ownerId: string
  bankerId: string | null
  phaseDeadline: number | null
  paused: boolean
  waitingFor: string[]
  limit: number
  cutOwnerId: string | null
  cutRank: number | null
  firstPosition: string | null
  mode: string | null
  bankerRevealed: boolean
  gateCardsRevealed: Record<string, boolean>
  selectors: Record<string, string>
  players: AdminRoomMember[]
  bets: AdminDebugBet[]
  hands: Record<string, AdminDebugHand>
  activity: string[]
}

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
export interface RoomListItem {
  id: string
  name: string
  status: RoomStatus
  host: RoomHost
  playerCount: number
  spectatorCount: number
  maxUsers: number
  round: number
  createdAt: string
  finishedAt?: string
  phase?: Phase
  phaseLabel?: string
  joined?: boolean
  canJoin?: boolean
}

export interface RoomMembership {
  userId: string
  role: RoomRole
  joinedAt: string
}

export interface RoomDetail extends RoomListItem {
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
