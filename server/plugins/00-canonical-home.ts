/**
 * 配置根路径规范化(nitro 最早装载,文件名 00- 前缀保证排序第一)。
 *
 * 必须先于一切读取 `process.env.AW_HOME` / `AW_DATA_DIR` 的插件与服务:把 8.3 短路径
 * (如 os.tmpdir() 返回的 C:\Users\ADMINI~1\...)就地展开为长路径,使配置根、数据根、
 * 单写者锁与子进程(Agent 引擎 / AML Python)拿到的都是同一种路径形态。
 *
 * 为什么必须做:Node 24 的 libuv 对含短名分量的被监听目录 fs.watch,会在首个事件上
 * abort 整个进程(详见 shared/config/home.mjs 顶部说明);而 system-config 与插件宿主
 * 都会对配置根下的目录建监听。
 *
 * 00 插件只做环境底座:不创建 SystemConfigService 单例,不读业务配置。
 */
import { canonicalHomeEnv } from '@/shared/config/home.mjs'

export default defineNitroPlugin(() => {
  canonicalHomeEnv()
})
