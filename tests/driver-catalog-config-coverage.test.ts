/**
 * 驱动目录必须暴露驱动实现实际支持的连接/回读配置键：
 * 界面表单完全由 configFields 生成，目录漏键会让用户在 UI 里无法配置
 * MQTT 状态回读 / HTTP 独立回读 / TLS 等真实生产参数（表现为「后端支持但界面没有入口」）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DCW_DRIVERS } from '../shared/dcw-protocol'
import { DAQ_DRIVERS } from '../shared/daq-protocol'
import { parseMqttConfigBool } from '../server/services/workshop/daq/drivers/mqtt'

const keysOf = (drivers: Array<{ kind: string, configFields: Array<{ key: string }> }>, kind: string) =>
  (drivers.find(d => d.kind === kind)?.configFields ?? []).map(f => f.key)

test('DCW MQTT 目录暴露状态回读与 TLS 配置键', () => {
  const keys = keysOf(DCW_DRIVERS, 'mqtt')
  for (const k of ['readTopic', 'readJsonPath', 'secure', 'caFile', 'rejectUnauthorized'])
    assert.ok(keys.includes(k), `DCW mqtt 目录缺少 ${k}`)
})

test('DCW HTTP 目录暴露独立回读与写回显解析键', () => {
  const keys = keysOf(DCW_DRIVERS, 'http')
  for (const k of ['jsonPath', 'readUrl', 'readJsonPath'])
    assert.ok(keys.includes(k), `DCW http 目录缺少 ${k}`)
})

test('DCW OPC UA 目录暴露证书/私钥配置键', () => {
  const keys = keysOf(DCW_DRIVERS, 'opcua')
  for (const k of ['certificateFile', 'privateKeyFile'])
    assert.ok(keys.includes(k), `DCW opcua 目录缺少 ${k}`)
})

test('DAQ MQTT 目录暴露 TLS 配置键（白名单已支持）', () => {
  const keys = keysOf(DAQ_DRIVERS, 'mqtt')
  for (const k of ['secure', 'caFile', 'rejectUnauthorized'])
    assert.ok(keys.includes(k), `DAQ mqtt 目录缺少 ${k}`)
})

test('MQTT 布尔配置：表单字符串 false 不得被当成真值', () => {
  assert.equal(parseMqttConfigBool('false', true), false)
  assert.equal(parseMqttConfigBool('true', false), true)
  assert.equal(parseMqttConfigBool(false, true), false)
  assert.equal(parseMqttConfigBool(true, false), true)
  assert.equal(parseMqttConfigBool(undefined, true), true)
  assert.equal(parseMqttConfigBool('', false), false)
  assert.equal(parseMqttConfigBool('0', true), false)
  assert.equal(parseMqttConfigBool('1', false), true)
})
