/**
 * 诊断用：在平台事件循环被占住期间抓取主线程调用栈（找出热函数）。
 * 用法：node tools/stack-probe.mjs <pid>
 * 做法：process._debugProcess(pid) 打开目标进程的 inspector（127.0.0.1:9229），
 *       连续暂停 6 次、每次记录调用栈顶部帧后恢复。只读诊断，不修改平台进程的任何状态。
 */
const pid = Number(process.argv[2])
if (!Number.isInteger(pid) || pid <= 0) throw new Error('用法: node tools/stack-probe.mjs <pid>')
const sleep = ms => new Promise(r => setTimeout(r, ms))

process._debugProcess(pid)
await sleep(1500)
const list = await (await fetch('http://127.0.0.1:9229/json/list')).json()
const target = list.find(t => t.webSocketDebuggerUrl)
if (!target) throw new Error('inspector 未开放')
const ws = new WebSocket(target.webSocketDebuggerUrl)
let seq = 0
const pending = new Map()
const send = (method, params = {}) => new Promise((resolve) => {
  const id = ++seq
  pending.set(id, resolve)
  ws.send(JSON.stringify({ id, method, params }))
})
const fmtFrame = f => `${f.functionName || '(anonymous)'} @ ${(f.url || '').split(/[\\/]/).slice(-2).join('/')}:${f.location.lineNumber + 1}`
let pauses = 0
ws.onmessage = (ev) => {
  const m = JSON.parse(ev.data)
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m.result ?? m.error); pending.delete(m.id); return }
  if (m.method === 'Debugger.paused') {
    pauses++
    const frames = m.params.callFrames.slice(0, 9).map(fmtFrame)
    console.log(JSON.stringify({ pause: pauses, at: new Date().toISOString(), frames }))
    send('Debugger.resume').catch(() => {})
  }
}
await new Promise(r => (ws.onopen = r))
await send('Debugger.enable')
for (let k = 0; k < 6; k++) {
  send('Debugger.pause').catch(() => {})
  await sleep(1500)
}
await sleep(500)
await send('Debugger.disable').catch(() => {})
ws.close()
console.log(JSON.stringify({ done: true, pauses }))
process.exit(0)
