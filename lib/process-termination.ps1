param([Parameter(Mandatory=$true)][string]$Request)
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
try {
  $req = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($Request)) | ConvertFrom-Json
  Add-Type -TypeDefinition @'
using System;
using System.IO;
using System.Text;
using System.Runtime.InteropServices;
public static class DewProcessHandle {
  [DllImport("kernel32.dll", SetLastError=true)] static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool CloseHandle(IntPtr handle);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool GetProcessTimes(IntPtr handle, out long created, out long exited, out long kernel, out long user);
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)] static extern bool QueryFullProcessImageName(IntPtr handle, uint flags, StringBuilder path, ref int size);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool IsProcessCritical(IntPtr handle, out bool critical);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool TerminateProcess(IntPtr handle, uint code);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool GetExitCodeProcess(IntPtr handle, out uint code);
  public class Result { public bool ok; public string reason=""; public uint pid; public string name; public string path; public string started; public bool critical; }
  static bool Protected(string name) { return System.Text.RegularExpressions.Regex.IsMatch(name ?? "", @"^(system|idle|smss|csrss|wininit|winlogon|services|lsass|svchost|dwm|explorer|fontdrvhost|electron|glass dock|dewdock|dew dock)$", System.Text.RegularExpressions.RegexOptions.IgnoreCase); }
  static string Error() { int code=Marshal.GetLastWin32Error(); return code==5 ? "access-denied" : code==87 ? "exited" : "win32-"+code; }
  public static Result Run(uint pid, bool terminate, string expectedName, string expectedStarted, string expectedPath, uint self) {
    Result result = new Result { pid=pid }; IntPtr handle=IntPtr.Zero;
    try {
      if(pid<=4 || pid==self) { result.reason="protected"; return result; }
      handle=OpenProcess(0x1000u | (terminate ? 1u : 0u),false,pid);
      if(handle==IntPtr.Zero) { result.reason=Error(); return result; }
      long created,exited,kernel,user; if(!GetProcessTimes(handle,out created,out exited,out kernel,out user)) { result.reason=Error(); return result; }
      uint exitCode; if(!GetExitCodeProcess(handle,out exitCode) || exitCode!=259) { result.reason="exited"; return result; }
      var image=new StringBuilder(32768); int length=image.Capacity;
      if(!QueryFullProcessImageName(handle,0,image,ref length)) { result.reason=Error(); return result; }
      result.path=image.ToString(); result.name=Path.GetFileNameWithoutExtension(result.path); result.started=DateTime.FromFileTimeUtc(created).Ticks.ToString();
      bool critical; if(!IsProcessCritical(handle,out critical)) { result.reason="cannot-check-protection"; return result; } result.critical=critical;
      if(critical || Protected(result.name)) { result.reason="protected"; return result; }
      if(!String.IsNullOrEmpty(expectedName) && !String.Equals(result.name,Path.GetFileNameWithoutExtension(expectedName),StringComparison.OrdinalIgnoreCase)) { result.reason="identity-changed"; return result; }
      if(!String.IsNullOrEmpty(expectedStarted) && result.started!=expectedStarted) { result.reason="identity-changed"; return result; }
      if(!String.IsNullOrEmpty(expectedPath) && !String.Equals(result.path,expectedPath,StringComparison.OrdinalIgnoreCase)) { result.reason="identity-changed"; return result; }
      if(terminate && (String.IsNullOrEmpty(expectedStarted) || String.IsNullOrEmpty(expectedName))) { result.reason="identity-missing"; return result; }
      if(terminate && !TerminateProcess(handle,1)) { result.reason=Error(); return result; }
      result.ok=true; return result;
    } catch(Exception e) { result.reason=e.Message; return result; } finally { if(handle!=IntPtr.Zero) CloseHandle(handle); }
  }
}
'@ -ErrorAction Stop
  [DewProcessHandle]::Run([uint32]$req.pid, [bool]$req.terminate, [string]$req.name, [string]$req.started, [string]$req.path, [uint32]$req.self) | ConvertTo-Json -Compress
} catch { @{ok=$false;reason='inspection-failed'} | ConvertTo-Json -Compress }
