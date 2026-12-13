/**
 * 资料解析回归：MD/CSV/HTML/DOCX/XLSX/PPTX/PDF 结构抽取、分块窗口、
 * 以及 pipeline 端到端（blob → parse → FTS/向量 → ready）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { zipSync, strToU8 } from 'fflate'
import ExcelJS from 'exceljs'
import { openWorkshopDb } from '../server/services/workshop/db/database/open'
import { createUserRepo } from '../server/services/workshop/db/user.repo'
import { createSpacesRepo } from '../server/services/workshop/spaces/repo'
import { chunkSections, parseDocument } from '../server/services/workshop/spaces/parse'
import { parseMarkdown, parseCsv } from '../server/services/workshop/spaces/parse/text'
import { parseHtml } from '../server/services/workshop/spaces/parse/html'
import { ParseError } from '../server/services/workshop/spaces/parse/types'
import { createSpacesPipeline } from '../server/services/workshop/spaces/pipeline'
import { storeSpaceBlob } from '../server/services/workshop/spaces/storage'
import { createHashEmbeddingProvider } from '../server/services/workshop/runtime/embedding-provider'

const encoder = new TextEncoder()

function buildPdf(text: string): Uint8Array {
  const escaped = text.replace(/([\\()])/g, '\\$1')
  const content = text ? `BT /F1 18 Tf 72 720 Td (${escaped}) Tj ET` : ''
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${Buffer.byteLength(content)} >>\nstream\n${content}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ]
  let pdf = '%PDF-1.4\n'
  const offsets: number[] = []
  objects.forEach((body, i) => {
    offsets.push(Buffer.byteLength(pdf))
    pdf += `${i + 1} 0 obj\n${body}\nendobj\n`
  })
  const xrefOffset = Buffer.byteLength(pdf)
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
  for (const offset of offsets) pdf += `${String(offset).padStart(10, '0')} 00000 n \n`
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`
  return encoder.encode(pdf)
}

function buildDocx(text: string): Uint8Array {
  return zipSync({
    '[Content_Types].xml': strToU8('<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'),
    '_rels/.rels': strToU8('<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'),
    'word/document.xml': strToU8(`<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:body></w:document>`),
  })
}

function buildPptx(lines: string[]): Uint8Array {
  const slide = (text: string): string => `<?xml version="1.0" encoding="UTF-8"?><p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree>${text}</p:spTree></p:cSld></p:sld>`
  return zipSync({
    'ppt/slides/slide1.xml': strToU8(slide(`<p:sp><p:txBody><a:p><a:r><a:t>${lines[0]}</a:t></a:r></a:p></p:txBody></p:sp>`)),
    'ppt/slides/slide2.xml': strToU8(slide(`<p:sp><p:txBody><a:p><a:r><a:t>${lines[1]}</a:t></a:r></a:p></p:txBody></p:sp>`)),
  })
}

test('markdown headings build a structural path and sections', () => {
  const doc = parseMarkdown(strToU8('# 合同\n违约金比例为 5%。\n\n## 付款\n分三期支付。'))
  assert.equal(doc.sections.length, 2)
  assert.deepEqual(doc.sections[0]!.headingPath, ['合同'])
  assert.deepEqual(doc.sections[1]!.headingPath, ['合同', '付款'])
  assert.match(doc.sections[0]!.text, /违约金比例/)
})

test('csv quotes, delimiter detection, and header repetition', () => {
  const rows = ['名称,金额,备注']
  for (let i = 1; i <= 60; i++) rows.push(`项目${i},${i}0,"含,逗号"`)
  const doc = parseCsv(encoder.encode(rows.join('\n')))
  assert.equal(doc.sections.length, 2)
  assert.match(doc.sections[0]!.text, /^名称 \| 金额 \| 备注/)
  assert.match(doc.sections[1]!.text, /^名称 \| 金额 \| 备注/) // 第二组重复表头
  assert.match(doc.sections[1]!.text, /含,逗号/)
})

test('html headings and paragraphs ignore script/style', () => {
  const doc = parseHtml(encoder.encode('<h1>设备</h1><p>冷却水温度</p><script>alert(1)</script><h2>参数</h2><p>设定值 25</p>'))
  assert.equal(doc.sections.length, 2)
  assert.deepEqual(doc.sections[0]!.headingPath, ['设备'])
  assert.deepEqual(doc.sections[1]!.headingPath, ['设备', '参数'])
  assert.doesNotMatch(doc.sections.map(s => s.text).join('\n'), /alert/)
})

test('docx and pptx text extraction', async () => {
  const docx = await parseDocument('docx', buildDocx('合同违约金比例为 5%'))
  assert.match(docx.sections.map(s => s.text).join('\n'), /违约金比例为 5%/)
  const pptx = await parseDocument('pptx', buildPptx(['第一页 概览', '第二页 参数']))
  assert.equal(pptx.pageCount, 2)
  assert.match(pptx.sections[1]!.text, /第二页 参数/)
})

test('xlsx sheets keep headers per row group', async () => {
  const workbook = new ExcelJS.Workbook()
  const sheet = workbook.addWorksheet('数据')
  sheet.addRow(['工位', '温度'])
  for (let i = 1; i <= 55; i++) sheet.addRow([`W${i}`, 20 + i])
  const bytes = new Uint8Array(await workbook.xlsx.writeBuffer() as ArrayBuffer)
  const doc = await parseDocument('xlsx', bytes)
  assert.ok(doc.sections.length >= 2)
  assert.deepEqual(doc.sections[0]!.headingPath, ['数据'])
  assert.match(doc.sections[1]!.text, /^工位 \| 温度/)
})

test('pdf extracts a text layer; text-less pdf fails as NO_TEXT_LAYER', async () => {
  const doc = await parseDocument('pdf', buildPdf('Contract penalty 5 percent'))
  assert.equal(doc.pageCount, 1)
  assert.match(doc.sections[0]!.text, /Contract penalty/)
  await assert.rejects(
    () => parseDocument('pdf', buildPdf('')),
    (err: unknown) => err instanceof ParseError && err.code === 'NO_TEXT_LAYER',
  )
})

test('chunking windows long sections with overlap and keeps heading path', () => {
  const text = `${'冷却水温度异常需要检查阀门。'.repeat(120)}尾部`
  const chunks = chunkSections([{ headingPath: ['设备', '故障'], pageFrom: 2, pageTo: 2, text }], '手册')
  assert.ok(chunks.length >= 3)
  assert.ok(chunks.every(c => c.headingPath === '设备 > 故障'))
  assert.ok(chunks.every(c => c.content.length <= 900))
  assert.ok(chunks.slice(1).some(c => c.charStart < chunks[0]!.charEnd)) // 窗口重叠
  assert.ok(chunks.every(c => c.tokenCount <= 1600))
})

test('pipeline ingests a text file to ready with FTS and vector hits', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'aw-spaces-pipe-'))
  const db = openWorkshopDb(':memory:')
  const users = createUserRepo(db)
  const ws = users.createWorkspace('u1', 'W')
  const repo = createSpacesRepo(db)
  const space = repo.createSpace({ ownerUserId: 'u1', workspaceId: ws.id, name: 'S' })
  const bytes = encoder.encode('cooling water temperature control valve inspection procedure')
  const blob = storeSpaceBlob({ workspaceId: ws.id, spaceId: space.id, documentId: 'doc1', version: 1, ext: 'txt', bytes, dataDir })
  const doc = repo.insertDocument({
    spaceId: space.id, ownerUserId: 'u1', workspaceId: ws.id, name: 'manual.txt', mime: 'text/plain',
    ext: 'txt', sizeBytes: bytes.byteLength, contentSha256: blob.sha256, blobPath: blob.path, status: 'parsing',
  })
  const job = repo.enqueueJob({ documentId: doc.id, spaceId: space.id, ownerUserId: 'u1', workspaceId: ws.id })
  const pipeline = createSpacesPipeline({ repo, dataDir, embedder: createHashEmbeddingProvider(8), timeoutMs: 10_000 })
  const outcome = await pipeline.processQueued(doc, job)
  assert.equal(outcome.ok, true)
  const ready = repo.requireDocument(doc.id, 'u1')
  assert.equal(ready.status, 'ready')
  assert.ok(ready.chunkCount >= 1)
  assert.equal(repo.getJob(job.id)?.status, 'done')
  const hits = repo.searchFts([space.id], '"cooling" OR "water"', 10)
  assert.ok(hits.length >= 1)
  const vector = createHashEmbeddingProvider(8)
  const [query] = await vector.embed(['cooling water'])
  const knn = repo.vecSearch(space.id, query!, 5)
  assert.ok(knn.length >= 1)
})

test('pdf stored through blob storage reaches ready (Buffer boundary regression)', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'aw-spaces-pdf-'))
  const db = openWorkshopDb(':memory:')
  const users = createUserRepo(db)
  const ws = users.createWorkspace('u1', 'W')
  const repo = createSpacesRepo(db)
  const space = repo.createSpace({ ownerUserId: 'u1', workspaceId: ws.id, name: 'S' })
  const bytes = buildPdf('Contract penalty 5 percent')
  const blob = storeSpaceBlob({ workspaceId: ws.id, spaceId: space.id, documentId: 'pdf1', version: 1, ext: 'pdf', bytes, dataDir })
  const doc = repo.insertDocument({
    spaceId: space.id, ownerUserId: 'u1', workspaceId: ws.id, name: 'contract.pdf', mime: 'application/pdf',
    ext: 'pdf', sizeBytes: bytes.byteLength, contentSha256: blob.sha256, blobPath: blob.path, status: 'parsing',
  })
  const job = repo.enqueueJob({ documentId: doc.id, spaceId: space.id, ownerUserId: 'u1', workspaceId: ws.id })
  const pipeline = createSpacesPipeline({ repo, dataDir, embedder: null })
  const outcome = await pipeline.processQueued(doc, job)
  assert.equal(outcome.ok, true, outcome.code)
  const ready = repo.requireDocument(doc.id, 'u1')
  assert.equal(ready.status, 'ready')
  assert.ok(ready.chunkCount >= 1)
})

test('pipeline marks unsupported files as failed with a visible code', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'aw-spaces-pipe2-'))
  const db = openWorkshopDb(':memory:')
  const users = createUserRepo(db)
  const ws = users.createWorkspace('u1', 'W')
  const repo = createSpacesRepo(db)
  const space = repo.createSpace({ ownerUserId: 'u1', workspaceId: ws.id, name: 'S' })
  const bytes = encoder.encode('MZ')
  const blob = storeSpaceBlob({ workspaceId: ws.id, spaceId: space.id, documentId: 'doc2', version: 1, ext: 'exe', bytes, dataDir })
  const doc = repo.insertDocument({
    spaceId: space.id, ownerUserId: 'u1', workspaceId: ws.id, name: 'bad.exe', mime: 'application/octet-stream',
    ext: 'exe', sizeBytes: 2, contentSha256: blob.sha256, blobPath: blob.path, status: 'parsing',
  })
  const job = repo.enqueueJob({ documentId: doc.id, spaceId: space.id, ownerUserId: 'u1', workspaceId: ws.id })
  const pipeline = createSpacesPipeline({ repo, dataDir, embedder: null })
  const outcome = await pipeline.processQueued(doc, job)
  assert.equal(outcome.ok, false)
  assert.equal(outcome.code, 'UNSUPPORTED_TYPE')
  const failed = repo.requireDocument(doc.id, 'u1')
  assert.equal(failed.status, 'failed')
  assert.equal(failed.errorCode, 'UNSUPPORTED_TYPE')
  assert.equal(repo.searchFts([space.id], '"MZ"', 10).length, 0)
})

test('html div-only content is extracted (generic block walk)', () => {
  const doc = parseHtml(encoder.encode('<div class="clause">合同违约金比例为百分之五</div><section><div>第二段内容</div></section>'))
  assert.equal(doc.sections.length, 1)
  assert.match(doc.sections[0]!.text, /违约金比例/)
  assert.match(doc.sections[0]!.text, /第二段内容/)
})

test('failed reparse keeps the previous working index', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'aw-spaces-reparse-'))
  const db = openWorkshopDb(':memory:')
  const ws = createUserRepo(db).createWorkspace('u1', 'W')
  const repo = createSpacesRepo(db)
  const space = repo.createSpace({ ownerUserId: 'u1', workspaceId: ws.id, name: 'S' })
  const bytes = buildPdf('Contract penalty 5 percent')
  const blob = storeSpaceBlob({ workspaceId: ws.id, spaceId: space.id, documentId: 'rep1', version: 1, ext: 'pdf', bytes, dataDir })
  const doc = repo.insertDocument({
    spaceId: space.id, ownerUserId: 'u1', workspaceId: ws.id, name: 'c.pdf', mime: 'application/pdf',
    ext: 'pdf', sizeBytes: bytes.byteLength, contentSha256: blob.sha256, blobPath: blob.path, status: 'parsing',
  })
  const job = repo.enqueueJob({ documentId: doc.id, spaceId: space.id, ownerUserId: 'u1', workspaceId: ws.id })
  const pipeline = createSpacesPipeline({ repo, dataDir, embedder: null })
  assert.equal((await pipeline.processQueued(doc, job)).ok, true)
  const before = repo.requireDocument(doc.id, 'u1')
  assert.ok(before.chunkCount >= 1)
  // 破坏 blob 后重解析：旧索引必须保留，状态回到 ready 并记录错误
  const { writeFileSync } = await import('node:fs')
  writeFileSync(blob.path, 'not a pdf')
  const again = await pipeline.processDocument(doc.id, 'u1')
  assert.equal(again.ok, false)
  const after = repo.requireDocument(doc.id, 'u1')
  assert.equal(after.status, 'ready')
  assert.equal(after.chunkCount, before.chunkCount)
  assert.equal(after.errorCode, 'PARSE_FAILED')
  assert.ok(repo.searchFts([space.id], '"Contract" OR "penalty"', 10).length >= 1)
})

test('one kick drains the queued jobs instead of stranding later uploads', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'aw-spaces-drain-'))
  const db = openWorkshopDb(':memory:')
  const ws = createUserRepo(db).createWorkspace('u1', 'W')
  const repo = createSpacesRepo(db)
  const space = repo.createSpace({ ownerUserId: 'u1', workspaceId: ws.id, name: 'S' })
  const pipeline = createSpacesPipeline({ repo, dataDir, embedder: null })
  const ids: string[] = []
  for (let i = 0; i < 3; i++) {
    const bytes = encoder.encode(`document number ${i} cooling water`)
    const blob = storeSpaceBlob({ workspaceId: ws.id, spaceId: space.id, documentId: `d${i}`, version: 1, ext: 'txt', bytes, dataDir })
    const doc = repo.insertDocument({
      spaceId: space.id, ownerUserId: 'u1', workspaceId: ws.id, name: `d${i}.txt`, mime: 'text/plain',
      ext: 'txt', sizeBytes: bytes.byteLength, contentSha256: blob.sha256, blobPath: blob.path, status: 'parsing',
    })
    repo.enqueueJob({ documentId: doc.id, spaceId: space.id, ownerUserId: 'u1', workspaceId: ws.id })
    ids.push(doc.id)
  }
  pipeline.kick()
  const deadline = Date.now() + 10_000
  while (Date.now() < deadline) {
    if (ids.every(id => repo.requireDocument(id, 'u1').status === 'ready')) break
    await new Promise(resolve => setTimeout(resolve, 50))
  }
  assert.ok(ids.every(id => repo.requireDocument(id, 'u1').status === 'ready'), 'kick 必须把队列跑空')
})
