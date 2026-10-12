# 推大十 · 海外版

好友线上房间与牌桌。玩家可以注册登录、进入大厅、加入房间，并在天、初、末三门与庄家对局。

## 技术栈

- 服务端：Node.js 22、Express、Socket.IO、SQLite
- 前端：React 18、TypeScript、Vite
- 海外部署：腾讯云 EdgeOne Pages

## 目录

```text
src/                              本地服务端与牌局规则
frontend/                        玩家端与管理端界面
tests/                           服务端测试
cloud-deploy-release-v32-admin/  当前海外版部署配置
```

`node_modules`、构建产物、本地数据库和历史部署副本不进入仓库。

## 本地运行

需要 Node.js 22 或更高版本。

```bash
npm install
cp .env.example .env
npm run dev
```

另开一个终端启动前端：

```bash
cd frontend
npm install
npm run dev
```

前端默认运行在 `http://127.0.0.1:5173`，并把 `/api` 和 `/socket.io` 代理到 `http://127.0.0.1:3000`。

首次启动时，如果没有设置 `INVITE_CODE`，服务端会生成邀请码并打印到终端。邀请码会保存在本地数据库中，重启后保持不变。

## 环境变量

参考 `.env.example`。常用配置：

| 变量 | 作用 | 默认值 |
| --- | --- | --- |
| `PORT` | 服务端口 | `3000` |
| `HOST` | 监听地址 | `0.0.0.0` |
| `DB_PATH` | SQLite 文件路径 | `./data/push-stone.sqlite` |
| `FRONTEND_DIST` | 前端构建目录 | `./frontend/build-landscape-v3` |
| `INVITE_CODE` | 初始邀请码 | 首次启动自动生成 |
| `COOKIE_SECURE` | 是否使用安全 Cookie | `false` |

海外版管理员登录不把密码写入代码，部署时另设：

```text
ADMIN_USERNAME
ADMIN_PASSWORD_HASH
```

`ADMIN_PASSWORD_HASH` 使用服务端 `hashPassword()` 生成的 scrypt 哈希。未配置时管理员登录不可用。

## 常用命令

```bash
npm test          # 运行服务端测试
npm run build     # 构建本地服务端
npm start         # 启动构建后的服务端

cd frontend
npm run build     # 类型检查并构建前端
npm run preview   # 预览前端构建结果
```

## 海外部署

当前部署目录是 `cloud-deploy-release-v32-admin`。

1. 在 `frontend` 执行 `npm run build`。
2. 将 `frontend/dist/index.html` 及其引用的资源复制到 `cloud-deploy-release-v32-admin/frontend/dist-v21`。
3. 在部署目录执行 `node build.mjs`，生成 `publish-dist-v21`。
4. 在部署目录执行 `edgeone makers deploy --json`。

构建产物和 `.edgeone` 缓存不提交到仓库。管理员凭据与玩家种子数据只放在部署环境中，不放在 Git 历史里。
