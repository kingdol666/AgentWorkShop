import { test } from 'node:test'
import assert from 'node:assert/strict'
import { linkSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { openWorkshopDb } from '../server/services/workshop/db/database'
import { createTaskRepo } from '../server/services/workshop/db/task.repo'
import { createMessageRepo } from '../server/services/workshop/db/message.repo'
import { TaskEngine } from '../server/services/workshop/runtime/task-engine'
import { encodeTaskMode, extractTaskMode } from '../server/services/workshop/runtime/execution-mode'
import { submitTaskSchema } from '../server/utils/task-submit-schema'
import { verifyDelivery } from '../server/services/workshop/verify/file-delivery'
import { AgentRuntime } from '../server/services/workshop/runtime/agent-runtime/facade'
import { Mailbox } from '../server/services/workshop/runtime/mailbox'
import { fenceToMetadata } from '../server/services/workshop/runtime/task-engine/lease'
import type { AgentInterface } from '../server/services/workshop/agents/agent-interface'
import type { A2AMessage } from '../server/services/workshop/types/a2a'

class DeliveryRuntime extends AgentRuntime {
  async deliver(msg: A2AMessage) {
    this.deps.mailbox.enqueue(msg)
    const token = this.deps.mailbox.claim(msg.messageId)
    assert.ok(token)
    await this.processMessage(msg, token)
  }
}

test('隐式文本交付缺件时留下失败原因，既不登记假交付也不遗留执行中的孤儿任务', async (t) => {
  const db = openWorkshopDb(':memory:')
  t.after(() => db.close())
  db.prepare('INSERT INTO channels (id,name,created_at,updated_at) VALUES (?,?,?,?)').run('ch', 'demo', 't', 't')
  const repos = { tasks: createTaskRepo(db), messages: createMessageRepo(db) }
  const engine = new TaskEngine(repos, { deliveryRoot: () => process.cwd() })
  const task = engine.create({
    channelId: 'ch', sessionId: 's1', creatorId: 'user', assigneeId: 'dev', title: 'root',
    description: encodeTaskMode('goal', { deliveryFiles: ['missing-file.cjs'] }, 'work'),
  })
  engine.transition(task.id, 'WORKING', 'dev')
  const mailbox = new Mailbox(repos.messages, 'ch', 'dev', () => {})
  const rt = new DeliveryRuntime({ id: 'dev', name: 'dev', role: 'worker', channelId: 'ch', harness: 'codex', config: {} }, {
    async* run() {
      yield { kind: 'artifact', artifact: { artifactId: 'out', name: 'output', parts: [{ text: 'All implemented, including the revised version.' }] } }
      yield { kind: 'done' }
    },
  } as AgentInterface, {
    mailbox, taskEngine: engine, bus: { notifyAgent() {}, emit() {} }, workspace: {}, trustedSessionId: 's1',
  } as unknown as ConstructorParameters<typeof AgentRuntime>[2])
  await rt.deliver({
    contextId: 'ch', taskId: task.id, messageId: 'm1', role: 'ROLE_USER', parts: [{ text: 'create missing-file.cjs' }],
    metadata: { 'x-aw-task-kind': 'assign', 'x-aw-task-id': task.id, 'x-aw-target-agent': 'dev', 'x-aw-session-id': 's1', ...fenceToMetadata(task) },
  })
  const done = engine.get(task.id)!
  assert.equal(done.state, 'FAILED')
  assert.equal(done.artifacts.some(a => a.name === 'deliverable'), false)
  assert.match(JSON.stringify(done.history), /DELIVERY_FILE_INVALID/)
})

const files = ['index.html', 'data[1].json']
test('文件交付声明经提交和持久化往返，路径与敏感文件在入场即拒绝', () => {
  const config = { deliveryFiles: files, requiredWorkerIds: ['qa'], requireHandoffAck: true }
  const input = submitTaskSchema.parse({ title: '演示', mode: 'goal', modeConfig: config })
  assert.deepEqual(input.modeConfig, config)
  const description = encodeTaskMode('goal', config, 'test')
  assert.deepEqual(extractTaskMode({ description })?.config.deliveryFiles, files)
  assert.equal(extractTaskMode({ description })?.config.requireHandoffAck, true)
  for (const bad of [[], ['out', 'out'], ['../other'], ['secrets.txt'], ['.env'], ['C:/private'], ['/tmp/file'], ['a\\b']]) {
    assert.equal(submitTaskSchema.safeParse({ title: 'x', modeConfig: { deliveryFiles: bad } }).success, false)
  }
})

test('统一完成门拒绝缺件、空件、硬链接、损坏 JSON 和伪证，重复完成不重算，能识别结案后修改', (t) => {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'aw-delivery-')))
  const db = openWorkshopDb(':memory:')
  t.after(() => {
    db.close()
    rmSync(root, { recursive: true, force: true })
  })
  db.prepare('INSERT INTO channels (id,name,created_at,updated_at) VALUES (?,?,?,?)').run('c', 'demo', 't', 't')
  const engine = new TaskEngine({ tasks: createTaskRepo(db), messages: createMessageRepo(db) }, {
    deliveryRoot: task => task.sessionId === 's' ? root : undefined,
  })
  const description = encodeTaskMode('goal', { deliveryFiles: files }, 'demo')
  const task = engine.create({ channelId: 'c', creatorId: 'user', assigneeId: 'lead', title: '验收', sessionId: 's', description })
  assert.throws(() => engine.updateTask(task.id, { description: 'skip' }, 'lead'), { code: 'TASK_MODE_LOCKED' })
  engine.transition(task.id, 'WORKING', 'lead')
  const receipt = { artifactId: 'a', name: 'deliverable', parts: [{ text: '已实现' }] }
  const finish = () => engine.complete(task.id, [receipt])
  assert.throws(() => engine.dispatch(task, { title: 'inject', assigneeId: 'worker', description: task.description }),
    { code: 'INVALID_DELIVERY_SCOPE' })
  engine.applyEvent(task.id, { kind: 'artifact', artifact: { ...receipt, name: 'file-delivery' } })
  assert.equal(engine.get(task.id)?.artifacts.some(a => a.name === 'file-delivery'), false)
  assert.throws(finish, { code: 'DELIVERY_FILE_INVALID' })
  writeFileSync(join(root, files[0]!), '   ')
  writeFileSync(join(root, files[1]!), '{}')
  assert.throws(finish, { code: 'DELIVERY_FILE_INVALID' })
  writeFileSync(join(root, files[0]!), 'content')
  linkSync(join(root, files[0]!), join(root, 'other'))
  assert.throws(finish, { code: 'DELIVERY_FILE_INVALID' })
  rmSync(join(root, 'other'))
  writeFileSync(join(root, files[1]!), '{')
  assert.throws(finish, { code: 'DELIVERY_FILE_INVALID' })
  assert.equal(engine.get(task.id)?.state, 'WORKING')
  writeFileSync(join(root, files[1]!), '{}')
  assert.throws(() => engine.complete(task.id, [{ ...receipt, name: 'file-delivery' }]))
  const done = finish()
  const manifest = done.artifacts.find(a => a.name === 'file-delivery')
  assert.ok(manifest)
  assert.ok(JSON.stringify(manifest).includes(createHash('sha256').update('content').digest('hex')))
  assert.throws(() => verifyDelivery(root, done, ['other']), { code: 'DELIVERY_NOT_RECORDED' })
  assert.equal(verifyDelivery(root, done, files).matches, true)
  assert.throws(() => verifyDelivery(root, { ...done, closeReason: 'HUMAN_COMPLETE' }, files), { code: 'DELIVERY_NOT_RECORDED' })
  writeFileSync(join(root, files[0]!), 'new')
  rmSync(join(root, files[1]!))
  const checked = verifyDelivery(root, finish(), files)
  assert.deepEqual(checked.changed, files)
  assert.equal(checked.matches, false)
})
