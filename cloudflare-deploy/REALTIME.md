# 实时牌桌协议

## 入桌和连接

1. 用登录返回的会话调用 `POST /api/rooms` 建房，或用 `POST /api/game/join` 入桌。建房请求体为 `{ name?, gameType?, config? }`，入桌为 `{ roomId, role?: "player" | "spectator" }`。
2. 建房返回 HTTP 201 和 `{ room, ...frame }`。入桌返回 `{ role, ...frame }`，以实际返回的身份为准。已有成员可直接重连。
3. 连接同源 `wss://<host>/api/game/ws?roomId=<roomId>`。优先使用 HttpOnly 的 `push_stone_session` Cookie。也支持 Bearer 或 URL 编码的 `token` 参数。避免记录带 token 的 URL。
4. 建连后服务器立即发当前用户的完整视图。客户端不需要发订阅消息。建议每 20 秒发一次 ping，45 秒是成员在线判定窗口。断线后可用 HTTP 获取状态并重试连接。

## 服务器帧

本文的 `frame` 表示同一层的四个字段。下列 TypeScript 仅描述线路格式。`TableState` 沿用三种玩法已有的个人投影。

```ts
type Frame = {
  roomVersion: number
  serverNow: number
  phaseDeadline: number | null
  state: TableState | null
}
type FromServer =
  | ({ type: 'state' } & Frame)
  | ({ type: 'ack', requestId: string, ok: true } & Frame)
  | ({ type: 'ack', requestId: string, ok: false, status: number, error: string } & Frame)
  | { type: 'pong', clientTs: number, serverNow: number }
type ToServer =
  | { type: 'ping', clientTs: number }
  | { type: 'action', requestId: string, actionType: string, payload?: object }
```

- 使用 JSON 文本帧。每个操作生成一个不超过 128 个字符的非空 requestId，建议用 UUID。重传或切换到 HTTP 时沿用同一个 ID。每房保留最近 200 个成功请求，按玩家区分。
- 发起连接从 ACK 更新自己的视图，其他连接收到各自的 state。处理 ACK 时先按 requestId 结束等待，再按当前房间的 roomVersion 决定是否渲染。旧版本不能覆盖较新的视图。重连后允许相同版本刷新时钟和完整视图。
- 400、403、409、410 业务错误会返回失败 ACK。已生效的超时推进不会回滚。主动离桌后若失去成员权限，state 为 null。离桌成功后关闭该用户的房间连接。房间解散时看 state.dissolved。
- 时间均为 Unix 毫秒。用 pong 的 `serverNow - (clientTs + 收到时本机时间) / 2` 估计时差。倒计时以 phaseDeadline 减去估算的服务器当前时间为准。null 表示无阶段倒计时。到零后由服务端推进。
- 炸金花按 `(roomId, state.round, actionId)` 去重。state.actions 只保留最近 20 条，重连时先渲染完整牌桌。推大十用 players[].left 区别主动离开和临时断线。

## HTTP 回退

| 接口 | 请求与返回 |
| --- | --- |
| GET /api/rooms | 返回 `{ rooms }`，摘要异步同步，不能用于覆盖实时牌桌 |
| GET /api/game/state?roomId=… | 返回 frame |
| POST /api/game/action | 发送 `{ roomId, requestId, type, payload }`，type 对应 WS 的 actionType。成功返回 `{ ok: true, ...frame }`。房间内业务错误使用对应 HTTP 状态码，并在有权查看时附最新视图 |
| POST /api/voice/token | 发送 `{ roomId }`。按实际成员身份签发，按返回的 expiresAt 续签，单位为 Unix 毫秒 |

## 阶段时间

- 牛牛抢庄、下注、亮牌各 15 秒。炸金花每个行动回合 30 秒。
- 推大十首笔下注后 60 秒自动截止，庄家可以提前封盘。抢切和抢到后的切牌各 15 秒。自动切牌用牌堆首张点数确定切牌位置。发牌选择 20 秒，打炮时庄家拆牌 30 秒，进入 gate_arrange 后 30 秒。超时保留已锁定的组合，其余按发牌顺序前两张与后两张分组，再由规则引擎判定头尾。
- 房间空置满 30 分钟清理。可用 GET /api/rooms 刷新大厅。
