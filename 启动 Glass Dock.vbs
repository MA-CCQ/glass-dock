' Launch Glass Dock without a console window
Dim sh, fso, dir, rc
Set sh = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
dir = fso.GetParentFolderName(WScript.ScriptFullName)
rc = sh.Run("schtasks /Query /TN ""GlassDock""", 0, True)
If rc = 0 Then
  sh.Run "schtasks /Run /TN ""GlassDock""", 0, False
Else
  sh.Run """" & dir & "\node_modules\electron\dist\electron.exe"" """ & dir & """ --show", 0, False
End If
