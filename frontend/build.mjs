import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import process from 'node:process'
import { build as viteBuild } from 'vite'

const frontendRoot = fileURLToPath(new URL('.', import.meta.url))
const configFile = path.join(frontendRoot, 'vite.config.ts')
const tscBin = path.join(frontendRoot, 'node_modules', 'typescript', 'bin', 'tsc')

process.chdir(frontendRoot)

await run(process.execPath, [tscBin, '--noEmit', '--project', path.join(frontendRoot, 'tsconfig.app.json')])
await viteBuild({
  root: frontendRoot,
  configFile,
  build: {
    outDir: path.join(frontendRoot, 'dist'),
    // WorkBuddy's safe-delete shim can reject emptyOutDir on Windows; Vite still overwrites named assets.
    emptyOutDir: false,
  },
})

function run(command, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: frontendRoot,
      env: process.env,
      stdio: 'inherit',
      windowsHide: true,
    })
    child.once('error', reject)
    child.once('exit', (code, signal) => {
      if (code === 0) resolve()
      else reject(new Error(signal ? `TypeScript 检查被信号 ${signal} 终止` : `TypeScript 检查失败，退出码 ${code ?? '未知'}`))
    })
  })
}
