/**
 * Harness Registry —— 执行引擎注册表(单一事实源)。
 *
 * harness 的全部派生点从此处取:factory 装配、manager 白名单校验、
 * GET /api/workshop/harnesses(前端下拉/能力徽标)。新增引擎 = 注册一项 + 实现一个
 * AgentInterface,上层与前端零改动(下拉动态拉取)。
 */
import { AppError } from '../../../utils/errors'
import { DEFAULT_HARNESS_ID } from '../../../../shared/harness-defaults'
import type { AgentInfo, AgentInterface } from './agent-interface'
import { harnessSettings } from '../settings'
import { MockAgentImpl } from './mock-agent'
import { OmpRpcAgentImpl } from './omp-agent'
import { ClaudeSdkAgentImpl } from './claude-agent'
import { OpenCodeAgentImpl } from './opencode-agent'
import { CodexAgentImpl } from './codex-agent'
import { DshAgentImpl } from './dsh-agent'
import { GeminiAgentImpl } from './gemini-agent'
import { CopilotAgentImpl } from './copilot-agent'
import { CursorAgentImpl } from './cursor-agent'
import { CrushAgentImpl } from './crush-agent'
import { GooseAgentImpl } from './goose-agent'
import { QwenAgentImpl } from './qwen-agent'
import { PiAgentImpl } from './pi-agent'
import { HermesAgentImpl } from './hermes-agent'
import { AwPiAgentImpl } from './aw-pi-agent'

/** 引擎能力面(如实声明;前端徽标与上层降级依据) */
export interface HarnessCapabilities {
  /** 同轮 steer 注入(false = 恒 deferred,消息走信箱) */
  steer: boolean
  /** lead 调度回合(prompt 驱动,全引擎可实现) */
  supervise: boolean
  /** 程序化 HITL(权限/审批可经 API 应答) */
  hitl: boolean
  /** /monitor 原始终端镜像 */
  terminal: boolean
  /** 上下文用量快照(getContextStats) */
  contextStats: boolean
  /** 平台可主动触发压缩(onTurnSettled 门控) */
  compact: boolean
  /**
   * 工具面刷新能力(C14):
   *  - native      —— 支持服务端直接热更(omp set_host_tools);
   *  - list_changed —— MCP bridge 轮询 + 客户端重列举(支持者 ≤15s);
   *  - per_turn    —— 下一回合装配(pi 工具文件)。
   */
  toolRefresh?: 'native' | 'list_changed' | 'per_turn'
  /**
   * 回合最终文本兜底收口：仅用于 MCP 桥未稳定就绪、无法保证调用 complete_task 的 harness
   * （codex/dsh）。工具面可靠的引擎（aw-pi/omp 等）必须显式调用 complete_task，否则
   * 中间状态说明会被误当交付物隐式收口（R63-3 实机缺陷）。
   */
  implicitCompletionFallback?: boolean
}

/**
 * Harness 连续性能力(设计文档 §6.3)。
 *  - `persistent`:同一 Runtime 内跨回合复用同一进程/会话(OMP RPC client、opencode serve、
 *    codex app-server、进程内 SDK 会话…)。平台据此承诺「队列未空闲前不重启 Harness」。
 *  - `per_turn`:一次性 CLI(每回合 spawn → 收口进程退出),**不承诺**进程级复用;
 *    任务控制、队列与记忆语义完全一致,只是不做虚假承诺。
 */
export type HarnessContinuityMode = 'persistent' | 'per_turn'

export interface HarnessDef {
  id: string
  label: string
  description: string
  /** 官网/安装入口(前端「未安装」态跳转用;空 = 无外部页面) */
  homepage: string
  capabilities: HarnessCapabilities
  /** 连续性能力声明(§6.3;registry 是唯一事实源) */
  continuityMode: HarnessContinuityMode
  create(config: Record<string, unknown>, agent: AgentInfo): AgentInterface
  /** 可用性探测面(harness-availability.ts 消费;缺省 = 进程内引擎,恒可用) */
  probe?: HarnessProbe
}

/** 引擎环境探测声明:进程内引擎无外部依赖;进程型引擎声明将拉起的命令(与真实 spawn 同源) */
export interface HarnessProbe {
  /** 进程内引擎(mock/claude SDK 骨架):无外部 CLI,恒可用 */
  inprocess?: boolean
  /** 解析将拉起的可执行命令(实例 config.command 覆盖 → 运行时设置缺省 → 内置默认) */
  command?: (config?: Record<string, unknown>) => string
}

const mockCaps: HarnessCapabilities = {
  // mock 有 supervise 剧本(mock-agent.supervise,模式感知)且被 lead 调度循环真实消费 ——
  // 必须声明 true,否则前端能力徽标对 mock lead 失真(2026-11-11 H6 与实现对齐)。
  steer: false, supervise: true, hitl: false, terminal: false, contextStats: false, compact: false,
}
const ompCaps: HarnessCapabilities = {
  steer: true, supervise: true, hitl: true, terminal: true, contextStats: true, compact: true,
}
const opencodeCaps: HarnessCapabilities = {
  steer: true, supervise: true, hitl: true, terminal: false, contextStats: true, compact: true,
}
const codexCaps: HarnessCapabilities = {
  steer: true, supervise: true, hitl: true, terminal: false, contextStats: true, compact: true,
  implicitCompletionFallback: true,
}
const dshCaps: HarnessCapabilities = {
  steer: false, supervise: true, hitl: true, terminal: false, contextStats: true, compact: false,
  implicitCompletionFallback: true,
}
const claudeCaps: HarnessCapabilities = {
  // claude 没有 onTurnSettled(SDK 控制面只有 interrupt/setModel 等,无 compact API),
  // 平台主动压缩不触发;SDK 原生 auto-compact 仍在跑,但摘要不入平台记忆。
  // 如实声明 false:能力徽标不能承诺平台做不到的事。
  steer: true, supervise: true, hitl: true, terminal: false, contextStats: true, compact: false,
}
const geminiCaps: HarnessCapabilities = {
  steer: false, supervise: true, hitl: false, terminal: false, contextStats: true, compact: false,
}
const copilotCaps: HarnessCapabilities = {
  // copilot 走一次性 CLI 基座,基座从 stream 事件聚合 usage 并上报(getContextStats)
  steer: false, supervise: true, hitl: false, terminal: false, contextStats: true, compact: false,
}
const cursorCaps: HarnessCapabilities = {
  steer: false, supervise: true, hitl: false, terminal: false, contextStats: false, compact: false,
}
const crushCaps: HarnessCapabilities = {
  steer: false, supervise: true, hitl: false, terminal: false, contextStats: true, compact: false,
}
const gooseCaps: HarnessCapabilities = {
  steer: false, supervise: true, hitl: false, terminal: false, contextStats: true, compact: false,
}
const qwenCaps: HarnessCapabilities = {
  steer: false, supervise: true, hitl: true, terminal: false, contextStats: false, compact: false,
}
const piCaps: HarnessCapabilities = {
  steer: false, supervise: true, hitl: false, terminal: false, contextStats: true, compact: false,
}
const hermesCaps: HarnessCapabilities = {
  steer: false, supervise: true, hitl: true, terminal: false, contextStats: true, compact: false,
}
// 原生工具无需 HITL（工作区内直放行、无审批通道）：hitl 如实声明 false（接线见 permission.ts）
const awPiCaps: HarnessCapabilities = {
  steer: true, supervise: true, hitl: false, terminal: false, contextStats: true, compact: true,
}

export { DEFAULT_HARNESS_ID }

/** 实例 config.command 覆盖提取(与各 impl 的 `config.command ?? 缺省` 同规则;空串回缺省) */
const cmdFrom = (config: Record<string, unknown> | undefined): string =>
  typeof config?.command === 'string' && config.command.trim() !== '' ? config.command.trim() : ''

export const HARNESS_REGISTRY: Record<string, HarnessDef> = {
  'mock': {
    id: 'mock',
    label: 'mock(测试)',
    description: '进程内模拟引擎:联调/测试,无 LLM 调用',
    homepage: '',
    capabilities: mockCaps,
    continuityMode: 'persistent',
    probe: { inprocess: true },
    create: (config, agent) => new MockAgentImpl({ ...config, agentId: agent.id, name: agent.name, role: agent.role, sessionRole: agent.sessionRole ?? null, channelId: agent.channelId, token: agent.token }),
  },
  'omp': {
    id: 'omp',
    label: 'omp(真实 LLM)',
    description: 'omp 子进程(RPC 模式),外部兼容引擎',
    homepage: 'https://github.com/can1357/oh-my-pi',
    capabilities: ompCaps,
    continuityMode: 'persistent',
    probe: { command: c => cmdFrom(c) || 'omp' },
    create: (config, agent) => new OmpRpcAgentImpl({ ...config, agentId: agent.id, name: agent.name, role: agent.role, sessionRole: agent.sessionRole ?? null, channelId: agent.channelId, token: agent.token }),
  },
  'opencode': {
    id: 'opencode',
    label: 'opencode',
    description: 'OpenCode 引擎(serve 进程 + HTTP/SSE),权限审批走 HITL',
    homepage: 'https://opencode.ai',
    capabilities: opencodeCaps,
    continuityMode: 'persistent',
    probe: { command: c => cmdFrom(c) || harnessSettings().opencode_command },
    create: (config, agent) => new OpenCodeAgentImpl({ ...config, agentId: agent.id, name: agent.name, role: agent.role, sessionRole: agent.sessionRole ?? null, channelId: agent.channelId, token: agent.token }),
  },
  'codex': {
    id: 'codex',
    label: 'codex',
    description: 'OpenAI Codex CLI(app-server JSON-RPC),命令审批走 HITL',
    homepage: 'https://github.com/openai/codex',
    capabilities: codexCaps,
    continuityMode: 'persistent',
    probe: { command: c => cmdFrom(c) || harnessSettings().codex_command },
    create: (config, agent) => new CodexAgentImpl({ ...config, agentId: agent.id, name: agent.name, role: agent.role, sessionRole: agent.sessionRole ?? null, channelId: agent.channelId, token: agent.token }),
  },
  'dsh': {
    id: 'dsh',
    label: 'dsh(DeepSeek)',
    description: 'DeepSeek Harness(ACP 协议);无同轮 steer,审批走 HITL',
    homepage: 'https://github.com/deepseek-ai/DeepSeek-Harness',
    capabilities: dshCaps,
    continuityMode: 'persistent',
    probe: { command: c => cmdFrom(c) || harnessSettings().dsh_command },
    create: (config, agent) => new DshAgentImpl({ ...config, agentId: agent.id, name: agent.name, role: agent.role, sessionRole: agent.sessionRole ?? null, channelId: agent.channelId, token: agent.token }),
  },
  'claude': {
    id: 'claude',
    label: 'claude',
    description: 'Claude Agent SDK(进程内常驻会话),canUseTool 审批走 HITL,支持同轮 steer',
    homepage: 'https://code.claude.com',
    capabilities: claudeCaps,
    continuityMode: 'persistent',
    probe: { inprocess: true },
    create: (config, agent) => new ClaudeSdkAgentImpl({ ...config, agentId: agent.id, name: agent.name, role: agent.role, sessionRole: agent.sessionRole ?? null, channelId: agent.channelId, token: agent.token }),
  },
  'gemini': {
    id: 'gemini',
    label: 'gemini',
    description: 'Google Gemini CLI(stream-json 无头);无同轮 steer/程序化审批,AW 工具走 MCP 白名单',
    homepage: 'https://github.com/google-gemini/gemini-cli',
    capabilities: geminiCaps,
    continuityMode: 'per_turn',
    probe: { command: c => cmdFrom(c) || harnessSettings().gemini_command },
    create: (config, agent) => new GeminiAgentImpl({ ...config, agentId: agent.id, name: agent.name, role: agent.role, sessionRole: agent.sessionRole ?? null, channelId: agent.channelId, token: agent.token }),
  },
  'copilot': {
    id: 'copilot',
    label: 'copilot',
    description: 'GitHub Copilot CLI(JSONL 无头);--allow-tool 白名单制(默认仅 AW 桥)',
    homepage: 'https://docs.github.com/en/copilot/how-tos/copilot-cli',
    capabilities: copilotCaps,
    continuityMode: 'per_turn',
    probe: { command: c => cmdFrom(c) || harnessSettings().copilot_command },
    create: (config, agent) => new CopilotAgentImpl({ ...config, agentId: agent.id, name: agent.name, role: agent.role, sessionRole: agent.sessionRole ?? null, channelId: agent.channelId, token: agent.token }),
  },
  'cursor': {
    id: 'cursor',
    label: 'cursor',
    description: 'Cursor CLI(stream-json 无头);默认无 --force(文件变更只提案)',
    homepage: 'https://cursor.com/cli',
    capabilities: cursorCaps,
    continuityMode: 'per_turn',
    probe: { command: c => cmdFrom(c) || harnessSettings().cursor_command },
    create: (config, agent) => new CursorAgentImpl({ ...config, agentId: agent.id, name: agent.name, role: agent.role, sessionRole: agent.sessionRole ?? null, channelId: agent.channelId, token: agent.token }),
  },
  'crush': {
    id: 'crush',
    label: 'crush',
    description: 'Charm Crush(run 非交互模式);provider 走 crushrc(智谱 openai-compat)',
    homepage: 'https://github.com/charmbracelet/crush',
    capabilities: crushCaps,
    continuityMode: 'per_turn',
    probe: { command: c => cmdFrom(c) || harnessSettings().crush_command },
    create: (config, agent) => new CrushAgentImpl({ ...config, agentId: agent.id, name: agent.name, role: agent.role, sessionRole: agent.sessionRole ?? null, channelId: agent.channelId, token: agent.token }),
  },
  'goose': {
    id: 'goose',
    label: 'goose',
    description: 'Block Goose(run stream-json 无头);per-agent 命名会话可 --resume',
    homepage: 'https://blockgoose.io',
    capabilities: gooseCaps,
    continuityMode: 'per_turn',
    probe: { command: c => cmdFrom(c) || harnessSettings().goose_command },
    create: (config, agent) => new GooseAgentImpl({ ...config, agentId: agent.id, name: agent.name, role: agent.role, sessionRole: agent.sessionRole ?? null, channelId: agent.channelId, token: agent.token }),
  },
  'qwen': {
    id: 'qwen',
    label: 'qwen',
    description: 'Qwen Code(experimental-acp);工具确认走 HITL,OpenAI 兼容网关鉴权',
    homepage: 'https://github.com/QwenLM/qwen-code',
    capabilities: qwenCaps,
    continuityMode: 'persistent',
    probe: { command: c => cmdFrom(c) || harnessSettings().qwen_command },
    create: (config, agent) => new QwenAgentImpl({ ...config, agentId: agent.id, name: agent.name, role: agent.role, sessionRole: agent.sessionRole ?? null, channelId: agent.channelId, token: agent.token }),
  },
  'pi': {
    id: 'pi',
    label: 'pi',
    description: 'pi coding agent(-p --mode json);AW 工具经扩展注册,自定义 provider 走 models.json',
    homepage: 'https://github.com/badlogic/pi-mono',
    capabilities: piCaps,
    continuityMode: 'per_turn',
    probe: { command: c => cmdFrom(c) || harnessSettings().pi_command },
    create: (config, agent) => new PiAgentImpl({ ...config, agentId: agent.id, name: agent.name, role: agent.role, sessionRole: agent.sessionRole ?? null, channelId: agent.channelId, token: agent.token }),
  },
  'hermes': {
    id: 'hermes',
    label: 'hermes',
    description: 'Hermes Agent(NousResearch,acp 模式);权限确认走 HITL,zai provider 接 GLM',
    homepage: 'https://github.com/NousResearch/hermes-agent',
    capabilities: hermesCaps,
    continuityMode: 'persistent',
    probe: { command: c => cmdFrom(c) || harnessSettings().hermes_command },
    create: (config, agent) => new HermesAgentImpl({ ...config, agentId: agent.id, name: agent.name, role: agent.role, sessionRole: agent.sessionRole ?? null, channelId: agent.channelId, token: agent.token }),
  },
  'aw-pi': {
    id: 'aw-pi',
    label: 'aw-pi(内置默认内核)',
    description: `AgentWorkShop 原生默认内核:pi SDK 进程内运行(锁版 1.7.0),平台工具直调,原生读写/编辑/检索/bash 与 Skills,MCP 走平台治理工具面,session 可恢复`,
    homepage: 'https://github.com/earendil-works/pi',
    capabilities: awPiCaps,
    continuityMode: 'persistent',
    probe: { inprocess: true },
    create: (config, agent) => new AwPiAgentImpl({ ...config, agentId: agent.id, name: agent.name, role: agent.role, sessionRole: agent.sessionRole ?? null, channelId: agent.channelId, token: agent.token }),
  },
}

/** 默认执行 harness（与 UI 表单/项目创建共用单一常量） */
export function defaultHarnessId(): string {
  return DEFAULT_HARNESS_ID
}

export function knownHarnesses(): string[] {
  return Object.keys(HARNESS_REGISTRY)
}

export function isKnownHarness(harness: string): boolean {
  return harness in HARNESS_REGISTRY
}

/**
 * 工具面接入方式(审计 D5;2026-11-11 对齐自动装配事实):
 *   - bridge:平台自动挂 aw 桥(MCP 配置/in-process 注册),开箱有工具;
 *     crush 属此类 —— ensureCrushConfig 在 .crushrc 缺失时自动整份写入(幂等,删后重建);
 *   - manual:依赖仓库外/用户级手工配置(dsh 的 profile patch、hermes 的
 *     `hermes mcp add aw`),平台不做校验时 Agent 会"没有工具也不知情";
 *   - none:进程内测试引擎(无工具面)。
 */
export type HarnessToolSurface = 'bridge' | 'manual' | 'none' | 'native'

const TOOL_SURFACE: Record<string, HarnessToolSurface> = {
  'mock': 'none',
  'dsh': 'manual',
  'hermes': 'manual',
  'aw-pi': 'native',
}

export function harnessToolSurface(harness: string): HarnessToolSurface {
  return TOOL_SURFACE[harness] ?? 'bridge'
}

/** registry 元信息(前端下拉/能力徽标;不含实现) */
export function harnessMetas(): Array<{ id: string, label: string, description: string, capabilities: HarnessCapabilities, continuityMode: HarnessContinuityMode, toolSurface: HarnessToolSurface, homepage: string }> {
  return Object.values(HARNESS_REGISTRY).map(({ id, label, description, capabilities, continuityMode, homepage }) => ({
    id, label, description, continuityMode, homepage,
    capabilities: { ...capabilities, toolRefresh: toolRefreshOf(id) },
    toolSurface: harnessToolSurface(id),
  }))
}

/**
 * 工具面刷新策略(C14):omp/mock 支持服务端热更;pi 每回合装配;
 * 其余持久会话走 MCP bridge 的 list_changed(客户端支持时重列举)。
 */
export function toolRefreshOf(harness: string): 'native' | 'list_changed' | 'per_turn' {
  if (harness === 'omp' || harness === 'mock' || harness === 'aw-pi') return 'native'
  if (harness === 'pi') return 'per_turn'
  return 'list_changed'
}

/** 某 harness 的连续性能力(§6.3;未知 harness 按 per_turn 最保守处理,不虚假承诺复用) */
export function harnessContinuityMode(harness: string): HarnessContinuityMode {
  return HARNESS_REGISTRY[harness]?.continuityMode ?? 'per_turn'
}

/** 回合最终文本兜底收口能力(仅 codex/dsh 等桥不稳引擎开启;未知 harness 保守关闭) */
export function harnessImplicitCompletionFallback(harness: string): boolean {
  return HARNESS_REGISTRY[harness]?.capabilities.implicitCompletionFallback === true
}

/** 按 harness 装配 AgentInterface(未知 harness 抛 UNKNOWN_HARNESS) */
export function createAgentImplByHarness(agent: AgentInfo): AgentInterface {
  const def = HARNESS_REGISTRY[agent.harness]
  if (!def) {
    throw new AppError(400, 'UNKNOWN_HARNESS', `未知 harness: ${agent.harness}(可选 ${knownHarnesses().join('/')})`)
  }
  return def.create(agent.config ?? {}, agent)
}
