/**
 * P2-12 剩余：driverConfig 未知键白名单。
 *
 * - 创建严格拒绝（拼错 host/寄存器键不再静默保存）；
 * - PATCH 只拒绝新增未知键，存量历史未知键可继续保存（不破坏旧配置）；
 * - 插件/未知驱动不做平台白名单（插件自定义键由插件负责）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  allowedDriverConfigKeys,
  driverConfigKeyError,
  unknownDriverConfigKeys,
} from '../server/services/workshop/daq/driver-config-keys'
import { DAQ_DRIVERS } from '../shared/daq-protocol'

test('modbus：host/port/unitId/register 合法，拼写错误被识别', () => {
  assert.deepEqual(unknownDriverConfigKeys('modbus-tcp', { host: '10.0.0.1', port: 502, unitId: 1, register: 100 }), [])
  assert.deepEqual(unknownDriverConfigKeys('modbus-tcp', { hoost: '10.0.0.1', register: 100 }), ['hoost'])
})

test('mqtt/http/opcua：驱动私有键 + 通用解码键均放行', () => {
  assert.deepEqual(unknownDriverConfigKeys('mqtt', {
    host: 'broker', topic: 'line/1', qos: 1, username: 'u', password: 'p', staleMs: 30000, jsonPath: 'v',
  }), [])
  assert.deepEqual(unknownDriverConfigKeys('http', {
    url: 'https://example.com/data', method: 'GET', headersJSON: '{}', jsonPath: 'value', timeoutMs: 5000,
  }), [])
  assert.deepEqual(unknownDriverConfigKeys('opcua', {
    endpoint: 'opc.tcp://plc:4840', nodeId: 'ns=2;s=S1', securityMode: 'None',
  }), [])
  assert.deepEqual(unknownDriverConfigKeys('http', { endpoint: 'opc.tcp://wrong' }), ['endpoint'])
})

test('PATCH 兼容：已存在的历史未知键允许携带，新增未知键仍拒绝', () => {
  assert.deepEqual(unknownDriverConfigKeys('modbus-tcp', { legacyFoo: 1, host: 'h' }, ['legacyFoo']), [])
  assert.deepEqual(unknownDriverConfigKeys('modbus-tcp', { legacyFoo: 1, brandNew: 2 }, ['legacyFoo']), ['brandNew'])
})

test('插件/未知驱动：不做平台白名单', () => {
  assert.equal(allowedDriverConfigKeys('acme-plugin-driver'), null)
  assert.deepEqual(unknownDriverConfigKeys('acme-plugin-driver', { anything: 1 }), [])
})

test('错误文案列出未知键与允许键', () => {
  const text = driverConfigKeyError('modbus-tcp', ['hoost'])
  assert.match(text, /未知键: hoost/)
  assert.match(text, /允许: .*host/)
})

test('CRUD 接线：创建与 PATCH 都校验', () => {
  const src = readFileSync(new URL('../server/services/workshop/daq/daq-controller/crud.ts', import.meta.url), 'utf8')
  assert.match(src, /unknownDriverConfigKeys\(node\.driver, input\.driverConfig\)/)
  assert.match(src, /unknownDriverConfigKeys\(\s*patch\.driver \?\? node\.driver,\s*patch\.driverConfig,\s*Object\.keys\(node\.driverConfig\)/)
})

test('白名单与驱动目录对齐（2026-11-30 评审：imageFormat 曾漏 → 界面建 MQTT 节点必 400）', () => {
  // 平台内置驱动目录里声明的每个 configField 键,都必须在白名单内 ——
  // 界面向导会把 schema 默认值全部塞进 driverConfig,漏一个键创建即 400。
  for (const driver of DAQ_DRIVERS) {
    const allowed = allowedDriverConfigKeys(driver.kind)
    if (!allowed) continue // 插件/未知驱动不做白名单
    const declared = (driver.configFields ?? []).map(f => f.key)
    const missing = declared.filter(k => !allowed.includes(k))
    assert.deepEqual(missing, [], `驱动 ${driver.kind} 目录键未入白名单: ${missing.join(', ')}`)
  }
  // 驱动实现读取的图像载荷别名(mqtt-decode)也要放行
  assert.deepEqual(unknownDriverConfigKeys('mqtt', { imageFormat: 'json', payloadFormat: 'json', mime: 'image/png' }), [])
  // mock 波形参数(mock.ts 实际读取)
  assert.deepEqual(unknownDriverConfigKeys('mock', { base: 2, amp: 0.5, min: 1, max: 3 }), [])
})
