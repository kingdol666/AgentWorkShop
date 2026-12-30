// AgentWorkShop production bootstrap
// 仅在 post-build 时复制到 .output/server/index.mjs。Nitro 的插件不等待异步初始化，
// 所以必须在加载 Nitro 本身之前完成预热，否则恢复的采集定时器仍会被同步读盘阻塞。
import { createRequire } from 'node:module'

async function preload(name, load) {
  const start = performance.now()
  try {
    await load()
    console.info(`[aw-preload] ${name} ready ${Math.round(performance.now() - start)}ms`)
  }
  catch (error) {
    // 缺包或损坏时仍由运行时驱动/内核的正常探测、回退及报错逻辑处理，不打印路径或配置。
    const missing = error?.code === 'ERR_MODULE_NOT_FOUND' || error?.code === 'MODULE_NOT_FOUND'
    console.warn(`[aw-preload] ${name} ${missing ? 'missing' : 'load-failed'} ${Math.round(performance.now() - start)}ms`)
  }
}

if (process.env.AW_PRELOAD_MODULES !== '0') {
  // 只加载模块，不创建模型会话、读取模型配置、连接设备或下发命令。
  // 与运行时相同，PI 走 ESM，协议包走 CJS。诊断用自定义内核仍由内核加载器按需解析。
  const req = createRequire(import.meta.url)
  if (!process.env.AW_PI_KERNEL_MODULE) {
    await preload('aw-pi', () => import('@earendil-works/pi-coding-agent'))
    // PI 入口只注册惰性适配器。预载实际模块，避免首个兼容请求同步读取 OpenAI SDK。
    await preload('openai-completions', () => import('@earendil-works/pi-ai/api/openai-completions'))
  }
  for (const name of ['node-opcua', 'modbus-serial', 'mqtt']) {
    await preload(name, () => req(name))
  }
}

// 静态 import / re-export 会提前执行 Nitro 的副作用，破坏启动屏障。
export default (await import('./aw-nitro.mjs')).default
