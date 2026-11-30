/**
 * 测试替身：实现 PiKernelPort 的假内核。
 *
 * 用法：`const kernel = createFakePiKernel(); const impl = new AwPiAgentImpl(cfg, fakeKernelFactory(kernel))`
 * 然后 `kernel.settle()` 收口当前 prompt、`kernel.emit(event)` 注入内核事件。
 */
import type {
  PiKernelAssistant,
  PiKernelCompaction,
  PiKernelCreateInput,
  PiKernelEvent,
  PiKernelFactory,
  PiKernelPort,
  PiKernelUsage,
} from '../../server/services/workshop/agents/aw-pi-agent/types'

export interface FakePiKernel extends PiKernelPort {
  readonly prompts: string[]
  readonly steers: string[]
  readonly aborts: number
  readonly submittedInputs: PiKernelCreateInput | null
  readonly activeTools: string[]
  /** 工厂注入时回填提交的内核输入 */
  recordInput(input: PiKernelCreateInput): void
  emit(event: PiKernelEvent): void
  settle(): void
  fail(error: unknown): void
  setAssistant(assistant: PiKernelAssistant | null): void
  setUsage(usage: PiKernelUsage | null): void
}

export function createFakePiKernel(opts: {
  streaming?: boolean
  usage?: PiKernelUsage | null
  compactResult?: PiKernelCompaction | null
} = {}): FakePiKernel {
  const listeners = new Set<(event: PiKernelEvent) => void>()
  let resolvePrompt: (() => void) | null = null
  let rejectPrompt: ((err: unknown) => void) | null = null
  let streaming = opts.streaming ?? false
  let assistant: PiKernelAssistant | null = null
  let usage = opts.usage ?? null
  const state = {
    prompts: [] as string[],
    steers: [] as string[],
    aborts: 0,
    activeTools: [] as string[],
    submittedInputs: null as PiKernelCreateInput | null,
    disposed: false,
  }

  return {
    get sessionId() { return 'fake-session' },
    get sessionFile() { return undefined },
    get isStreaming() { return streaming },
    get prompts() { return state.prompts },
    get steers() { return state.steers },
    get aborts() { return state.aborts },
    get submittedInputs() { return state.submittedInputs },
    get activeTools() { return state.activeTools },
    recordInput(input) { state.submittedInputs = input },

    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },

    prompt(text) {
      state.prompts.push(text)
      streaming = true
      return new Promise<void>((resolve, reject) => {
        resolvePrompt = () => {
          streaming = false
          resolve()
        }
        rejectPrompt = (err) => {
          streaming = false
          reject(err)
        }
      })
    },

    steer(text) {
      state.steers.push(text)
      return Promise.resolve('queued')
    },

    abort() {
      state.aborts += 1
      return Promise.resolve()
    },

    setActiveTools(names) {
      state.activeTools.splice(0, state.activeTools.length, ...names)
    },
    getActiveToolNames() { return [...state.activeTools] },
    getContextUsage() { return usage },
    compact() { return Promise.resolve(opts.compactResult ?? null) },
    lastAssistant() { return assistant },
    dispose() { state.disposed = true },

    emit(event) {
      for (const l of listeners) l(event)
    },
    settle() {
      resolvePrompt?.()
      resolvePrompt = null
      rejectPrompt = null
    },
    fail(error) {
      const reject = rejectPrompt
      rejectPrompt = null
      resolvePrompt = null
      reject?.(error)
    },
    setAssistant(next) { assistant = next },
    setUsage(next) { usage = next },
  }
}

/** 把同一替身作为工厂注入；`sink` 可观察适配器实际提交的内核输入 */
export function fakeKernelFactory(kernel: FakePiKernel, sink?: (input: PiKernelCreateInput) => void): PiKernelFactory {
  return async (input) => {
    ;(kernel as unknown as { recordInput(input: PiKernelCreateInput): void }).recordInput(input)
    sink?.(input)
    return kernel
  }
}
