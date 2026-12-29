/**
 * OmpRpcClientStart —— 启动子进程与握手
 */
import { OmpRpcClientUsage } from './usage'
import type { AgentSessionEvent } from './types'
import { STDERR_CAP } from './helpers'
import { spawn } from 'node:child_process'
import { scrubPlatformSecrets } from '../line-spawn'

// 冷启动只放宽 ready 握手，后续 RPC 与回合期限不变。
const READY_TIMEOUT_MS = 30_000

export abstract class OmpRpcClientStart extends OmpRpcClientUsage {
  private startup?: Promise<void>
  protected cancelStart?: (error: Error) => void

  /** 每个客户端只持有一个进程；退出后由调用方创建新客户端。 */
  start(signal?: AbortSignal): Promise<void> {
    if (this.disposed) return Promise.reject(new Error('omp RPC 客户端已 dispose'))
    if (this.exited) return Promise.reject(new Error('omp 子进程已退出'))
    if (signal?.aborted) return Promise.reject(signal.reason)
    return this.startup ??= this.spawnAndWait(signal)
  }

  protected spawnChild() {
    const command = this.options.command ?? 'omp'
    const mode = this.options.mode ?? 'rpc'
    const args = ['--mode', mode, ...(this.options.args ?? [])]

    return spawn(command, args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      cwd: this.options.cwd ?? process.cwd(),
      // 平台会话/管理员凭据不得泄入引擎子进程(与 spawnLineProcess 同一清洗函数,
      // 避免"其余 harness 清洗、omp 全量继承"的双标)。omp 自身需要的 provider key
      // 由引擎配置文件/显式 options.env 提供;显式 env 在清洗之后合并,不会被误剥。
      env: { ...scrubPlatformSecrets(process.env), ...this.options.env },
      windowsHide: true,
    })
  }

  private async spawnAndWait(signal?: AbortSignal): Promise<void> {
    const child = this.spawnChild()
    this.child = child
    return new Promise<void>((resolve, reject) => {
      const cleanup = () => {
        clearTimeout(readyTimer)
        signal?.removeEventListener('abort', onAbort)
        this.eventListeners.delete(onReady)
        this.cancelStart = undefined
      }
      const fail = (error: Error, terminate = true) => {
        if (!this.cancelStart) return
        cleanup()
        this.exited = true
        this.child = null
        child.stdout?.off('data', onStdout)
        child.stderr?.off('data', onStderr)
        child.off('exit', onExit)
        if (terminate && child.pid && !child.killed) {
          try {
            child.kill('SIGKILL')
          }
          catch { /* 已退出 */ }
        }
        reject(error)
      }
      const onAbort = () => fail(signal?.reason instanceof Error ? signal.reason : new Error('omp RPC 启动已取消'))
      const onReady = (frame: AgentSessionEvent) => {
        if (frame.type !== 'ready') return
        cleanup()
        this.ready = true
        resolve()
      }
      const onStdout = (data: string) => this.onStdout(data)
      const onStderr = (data: string) => {
        this.stderrBuf += data
        if (this.stderrBuf.length > STDERR_CAP) {
          this.stderrTruncated += this.stderrBuf.length - STDERR_CAP
          this.stderrBuf = this.stderrBuf.slice(-STDERR_CAP)
        }
      }
      const onExit = (code: number | null) => {
        if (this.ready) this.handleExit(code)
        else fail(new Error(`omp 子进程在 ready 前退出(code=${code})${this.stderrBuf ? `\nstderr: ${this.stderrBuf.slice(-500)}` : ''}`), false)
      }

      this.cancelStart = fail
      const readyTimer = setTimeout(() => fail(new Error(`omp RPC ready 超时(${READY_TIMEOUT_MS / 1000}s)`)), READY_TIMEOUT_MS)
      this.eventListeners.add(onReady)
      signal?.addEventListener('abort', onAbort, { once: true })
      // EMFILE / ENFILE 时 spawn 可能没有 pid 和 stdio，原始错误在 nextTick 上报。
      child.on('error', (err) => {
        if (this.ready) this.notifyError(err)
        else fail(err)
      })
      child.stdout?.setEncoding('utf-8')
      child.stderr?.setEncoding('utf-8')
      // stdio 流级 error 兜底监听:进程被强杀(terminate/进程树 kill)后写 stdin 会
      // 触发流 'error'(EPIPE);无监听者会升级为 uncaughtException。真实失败语义
      // 由 send 回调 / exit 事件传导,这里仅吞流级噪声。
      child.stdin?.on('error', () => {})
      child.stdout?.on('error', () => {})
      child.stderr?.on('error', () => {})
      child.stdout?.on('data', onStdout)
      child.stderr?.on('data', onStderr)
      child.once('exit', onExit)
    })
  }
}
