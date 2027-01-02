import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import * as updater from '../desktop/install-update.mjs'

// Exercise the exact routine embedded in both update phases with real Windows .lnk files.
test('updating Windows shortcuts repairs the target and icon independently', { skip: process.platform !== 'win32' }, () => {
  const temp = mkdtempSync(join(tmpdir(), 'aw-shortcut-'))
  try {
    const script = join(temp, 'check.vbs')
    const desktop = join(temp, 'Desktop')
    const programs = join(temp, 'Programs')
    const nested = join(programs, 'AgentWorkShop')
    const main = join(temp, 'AgentWorkShop')
    const stage = `${main}-staged`
    const stageExe = join(stage, 'AgentWorkShop.exe')
    const mainExe = join(main, 'AgentWorkShop.exe')
    const customIcon = join(temp, 'My, icon.ico')
    for (const folder of [desktop, nested, main, stage]) mkdirSync(folder, { recursive: true })
    for (const file of [mainExe, stageExe, customIcon]) writeFileSync(file, '')

    const vb = value => `"${value.replaceAll('"', '""')}"`
    const cases = [
      [join(desktop, 'Old shortcut.lnk'), mainExe, `${stageExe},0`, mainExe, `${mainExe},0`],
      [join(nested, 'Staged target.lnk'), stageExe, `${customIcon},-2`, mainExe, `${customIcon},-2`],
      [join(nested, 'Unrelated target.lnk'), join(temp, 'other.exe'), `${stageExe},0`, join(temp, 'other.exe'), `${stageExe},0`],
      [join(desktop, 'Same prefix.lnk'), `${stage}-elsewhere\\AgentWorkShop.exe`, `${stageExe},0`, `${stage}-elsewhere\\AgentWorkShop.exe`, `${stageExe},0`],
    ]
    const call = (name, [file, target, icon]) => `Call ${name}(${[file, target, icon].map(vb).join(', ')})`
    const testCode = [
      'Set sh = CreateObject("WScript.Shell")',
      ...cases.map(row => call('CreateFixture', row)),
      `Call RepairAwShortcuts(${[desktop, main, stage, 'False'].map((v, i) => i === 3 ? v : vb(v)).join(', ')})`,
      `Call RepairAwShortcuts(${[programs, main, stage].map(vb).join(', ')}, True)`,
      ...cases.map(([file, , , target, icon]) => call('CheckFixture', [file, target, icon])),
      'Sub CreateFixture(file, target, icon)',
      '  Set fixture = sh.CreateShortcut(file)',
      '  fixture.TargetPath = target',
      '  fixture.IconLocation = icon',
      '  fixture.Description = "Keep me"',
      '  fixture.Save',
      'End Sub',
      'Sub CheckFixture(file, target, icon)',
      '  Set fixture = sh.CreateShortcut(file)',
      '  If StrComp(fixture.TargetPath, target, vbTextCompare) <> 0 Then Err.Raise 5, , "Wrong target: " & file',
      '  If StrComp(fixture.IconLocation, icon, vbTextCompare) <> 0 Then Err.Raise 5, , "Wrong icon: " & file',
      '  If fixture.Description <> "Keep me" Then Err.Raise 5, , "Wrong description: " & file',
      'End Sub',
    ]
    const repair = updater.SHORTCUT_REPAIR_SCRIPT
    assert(repair)
    // cscript can report a VBScript runtime error without a nonzero exit code.
    testCode.splice(5 + cases.length, 0, 'WScript.Echo "shortcut checks passed"')
    writeFileSync(script, `\uFEFF${[...testCode, repair].join('\r\n')}`, 'utf16le')
    const output = execFileSync(join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'cscript.exe'), ['//Nologo', script], { encoding: 'utf8' })
    assert.match(output, /shortcut checks passed/)
    assert(updater.STAGE_HELPER_SCRIPT.includes(repair))
    assert(updater.APPLY_HELPER_SCRIPT.includes(repair))
  }
  finally {
    rmSync(temp, { recursive: true, force: true })
  }
})
