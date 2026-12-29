import assert from 'node:assert/strict'
import { test } from 'node:test'
import { modbusKey, modbusPool, modbusTcpDriver, type ModbusConn } from '../server/services/workshop/daq/drivers/modbus-tcp'

test('Modbus 测试连接只消除提示中的浮点尾差，保留原始采样数值', async (t) => {
  const cfg = { host: '127.0.0.1', port: 15394, register: 40142, dataType: 'int16', scale: 0.1 }
  const key = modbusKey(cfg)
  modbusPool.set(key, {
    client: { isOpen: true, readHoldingRegisters: async () => ({ data: [1946] }) },
    lastUsed: Date.now(), tail: Promise.resolve(), pending: 0, errors: 0,
  } as unknown as ModbusConn)
  t.after(() => {
    modbusPool.delete(key)
  })

  const result = await modbusTcpDriver.test(cfg)
  assert.equal(result.ok, true)
  assert.equal(result.message, '连接成功,读取 40142 = 194.6')
  assert.equal(result.sampleValue, 1946 * cfg.scale)
  assert.notEqual(result.sampleValue, 194.6)
})
