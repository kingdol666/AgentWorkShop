' Repair legacy shortcuts left by the staged updater. Used by NSIS and both update phases.
Sub RepairAwShortcuts(folderPath, mainDir, stageDir, recurse)
  On Error Resume Next
  If mainDir = "" Or stageDir = "" Then Exit Sub
  Dim fileSystem, shell, folder, f, subFolder, mainExe, stageExe
  Set fileSystem = CreateObject("Scripting.FileSystemObject")
  Set shell = CreateObject("WScript.Shell")
  mainExe = fileSystem.BuildPath(mainDir, "AgentWorkShop.exe")
  stageExe = fileSystem.BuildPath(stageDir, "AgentWorkShop.exe")
  If Not fileSystem.FileExists(mainExe) Then Exit Sub
  Set folder = fileSystem.GetFolder(folderPath)
  If Err.Number <> 0 Then Exit Sub
  For Each f In folder.Files
    If LCase(fileSystem.GetExtensionName(f.Name)) = "lnk" Then
      RepairAwShortcut shell, f.Path, mainExe, stageExe, mainDir, stageDir
    End If
  Next
  If recurse Then
    For Each subFolder In folder.SubFolders
      ' Skip directory junctions and symlinks.
      If (subFolder.Attributes And 1024) = 0 Then
        RepairAwShortcuts subFolder.Path, mainDir, stageDir, True
      End If
    Next
  End If
End Sub

Sub RepairAwShortcut(shell, linkPath, mainExe, stageExe, mainDir, stageDir)
  On Error Resume Next
  Dim lnk, stagedTarget, icon, separator, iconPath, changed
  Set lnk = shell.CreateShortcut(linkPath)
  If Err.Number <> 0 Then Exit Sub
  stagedTarget = StrComp(lnk.TargetPath, stageExe, vbTextCompare) = 0
  If Not stagedTarget And StrComp(lnk.TargetPath, mainExe, vbTextCompare) <> 0 Then Exit Sub
  changed = stagedTarget
  If stagedTarget Then lnk.TargetPath = mainExe
  icon = Trim(lnk.IconLocation)
  separator = InStrRev(icon, ",")
  If separator > 0 Then
    iconPath = Trim(Left(icon, separator - 1))
    If StrComp(iconPath, stageExe, vbTextCompare) = 0 Then
      lnk.IconLocation = mainExe & Mid(icon, separator)
      changed = True
    End If
  End If
  If StrComp(lnk.WorkingDirectory, stageDir, vbTextCompare) = 0 Then
    lnk.WorkingDirectory = mainDir
    changed = True
  End If
  If changed Then lnk.Save
End Sub

' The standalone NSIS call passes only the final install directory.
' The staged updater embeds the same routines and invokes them explicitly.
If WScript.Arguments.Count = 1 Then
  Dim installDir, installShell
  installDir = WScript.Arguments(0)
  Set installShell = CreateObject("WScript.Shell")
  RepairAwShortcuts installShell.SpecialFolders("Desktop"), installDir, installDir & "-staged", False
  RepairAwShortcuts installShell.SpecialFolders("StartMenu") & "\Programs", installDir, installDir & "-staged", True
End If
