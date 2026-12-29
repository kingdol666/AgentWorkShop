/**
 * DaqControllerRuntimeControl —— 后端与运行时总控(启停/暂停/配置)
 * (拆分层,承 DaqControllerFrames;方法体与原文件逐行一致)
 */
import { DaqControllerFrames } from './frames'
import type { AepDaqControllerState } from '../../../../../shared/daq-protocol'
import { DAQ_DRIVERS } from '../../../../../shared/daq-protocol'
import { getQueueBackend } from './helpers'
import { getObjectStore } from '../objectstore'
import { getTsdb } from '../storage'
import { listPluginDrivers } from '../drivers'
import { startAlarmEscalator } from '../alarm-notify'
import { AppError } from '../../../../utils/errors'

export abstract class DaqControllerRuntimeControl extends DaqControllerFrames {
  /** 后端能力自描述(meta 用) */
  backends(): { tsdb: string, queue: string, objectstore: string, pluginDrivers: string[], drivers: typeof DAQ_DRIVERS } {
    return { tsdb: getTsdb().backend, queue: getQueueBackend(), objectstore: getObjectStore().backend, pluginDrivers: listPluginDrivers(), drivers: DAQ_DRIVERS }
  }

  // ---------- 控制器全局 ----------

  startAll(): AepDaqControllerState {
    // S10:后端明确降级时禁止开采(手动 resume 也不能绕过启动屏障)
    // embedded 模式的后端是内置实现(SQLite/进程内/磁盘),不是"占位降级",放行。
    const infra = (globalThis as unknown as { __daqInfraStatus?: () => { degraded: boolean, warning?: string, mode?: string } }).__daqInfraStatus?.()
    if (infra?.degraded && infra.mode !== 'embedded') {
      throw new AppError(409, 'DAQ_INFRA_DEGRADED', `数采基础设施降级,禁止启动采集:${infra.warning ?? '后端不可用'}。请先修复后端或调用 /api/workshop/daq/infra/reconnect。`)
    }
    this.running = true
    this.ensureLoop()
    startAlarmEscalator() // S5:升级通知扫描器(懒启动,进程内单例)
    this.emitController()
    return this.controllerState()
  }

  stopAll(): AepDaqControllerState {
    this.running = false
    for (const rt of this.runtimes.values()) rt.rearm()
    // 网关停止 = 采集停止:被动订阅一并回收(否则 MQTT 节点在"暂停"期间仍会收报文入库)
    void this.stopAllPushBindings()
    for (const n of this.repo.all()) {
      if (n.enabled) n.state = 'offline'
    }
    this.emitController()
    return this.controllerState()
  }

  /**
   * 暂停全部采集 → 网关停止;恢复全部采集 → 网关启动。
   * 节点启停与网关暂停完全独立:enabled 标志是唯一采集资格,暂停期间节点
   * 的 enabled 不被改动,恢复后只有 enabled=true(即暂停时刻在采集的那批)
   * 的节点恢复采样;暂停前/暂停期间手动停用的节点保持停用,不会被自动拉起。
   */
  pauseAll(): AepDaqControllerState {
    return this.stopAll()
  }

  resumeAll(): AepDaqControllerState {
    return this.startAll()
  }

  configure(opts: { defaultIntervalMs?: number, defaultPublishIntervalMs?: number }): AepDaqControllerState {
    let changed = false
    if (typeof opts.defaultIntervalMs === 'number' && opts.defaultIntervalMs >= this.minIntervalMs) {
      this.defaultIntervalMs = Math.min(60_000, Math.round(opts.defaultIntervalMs))
      changed = true
    }
    if (typeof opts.defaultPublishIntervalMs === 'number' && opts.defaultPublishIntervalMs >= this.minPublishIntervalMs) {
      this.defaultPublishIntervalMs = Math.min(60_000, Math.round(opts.defaultPublishIntervalMs))
      changed = true
    }
    if (changed) {
      // 网关缺省变更即刻生效:全部运行时重置节拍(元数据 null 的节点跟随新缺省)
      for (const rt of this.runtimes.values()) rt.rearm()
    }
    this.emitController()
    return this.controllerState()
  }

  // ---------- 节点 CRUD(单点控制入口)----------
}
