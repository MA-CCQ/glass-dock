# Loaded only by the existing control worker when the audio panel is requested.
# Session controls use documented Core Audio interfaces. Default endpoint selection
# uses the Windows IPolicyConfig compatibility interface; failures are returned.
if (-not ('DewAudioDevices' -as [type])) {
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
public static class DewAudioDevices {
  [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] class EnumeratorClass {}
  [ComImport, Guid("870AF99C-171D-4F9E-AF0D-E63DF40C2BC9")] class PolicyClass {}
  [ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)] interface Enumerator {
    [PreserveSig] int EnumAudioEndpoints(int flow, uint mask, out Devices devices);
    [PreserveSig] int GetDefaultAudioEndpoint(int flow, int role, out Device device);
  }
  [ComImport, Guid("0BD7A1BE-7A1A-44DB-8397-CC5392387B5E"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)] interface Devices {
    [PreserveSig] int GetCount(out uint count);
    [PreserveSig] int Item(uint index, out Device device);
  }
  [ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)] interface Device {
    [PreserveSig] int Activate(ref Guid iid, int context, IntPtr unused, [MarshalAs(UnmanagedType.IUnknown)] out object value);
    [PreserveSig] int OpenPropertyStore(int access, out Properties store);
    [PreserveSig] int GetId([MarshalAs(UnmanagedType.LPWStr)] out string id);
    [PreserveSig] int GetState(out uint state);
  }
  [StructLayout(LayoutKind.Sequential)] struct Key { public Guid format; public uint id; }
  [StructLayout(LayoutKind.Explicit, Size=24)] struct Variant { [FieldOffset(0)] public ushort type; [FieldOffset(8)] public IntPtr value; }
  [DllImport("ole32.dll")] static extern int PropVariantClear(ref Variant value);
  [ComImport, Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)] interface Properties {
    [PreserveSig] int GetCount(out uint count);
    [PreserveSig] int GetAt(uint index, out Key key);
    [PreserveSig] int GetValue(ref Key key, out Variant value);
  }
  [ComImport, Guid("77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)] interface Manager {
    [PreserveSig] int GetAudioSessionControl(ref Guid id, uint flags, out IntPtr control);
    [PreserveSig] int GetSimpleAudioVolume(ref Guid id, uint flags, out IntPtr volume);
    [PreserveSig] int GetSessionEnumerator(out Sessions sessions);
  }
  [ComImport, Guid("E2F5BB11-0570-40CA-ACDD-3AA01277DEE8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)] interface Sessions {
    [PreserveSig] int GetCount(out int count);
    [PreserveSig] int GetSession(int index, [MarshalAs(UnmanagedType.IUnknown)] out object session);
  }
  [ComImport, Guid("BFB7FF88-7239-4FC9-8FA2-07C950BE9C6D"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)] interface Session {
    [PreserveSig] int GetState(out int state);
    [PreserveSig] int GetDisplayName([MarshalAs(UnmanagedType.LPWStr)] out string name);
    [PreserveSig] int SetDisplayName([MarshalAs(UnmanagedType.LPWStr)] string name, ref Guid context);
    [PreserveSig] int GetIconPath([MarshalAs(UnmanagedType.LPWStr)] out string path);
    [PreserveSig] int SetIconPath([MarshalAs(UnmanagedType.LPWStr)] string path, ref Guid context);
    [PreserveSig] int GetGroupingParam(out Guid id);
    [PreserveSig] int SetGroupingParam(ref Guid id, ref Guid context);
    [PreserveSig] int RegisterAudioSessionNotification(IntPtr notify);
    [PreserveSig] int UnregisterAudioSessionNotification(IntPtr notify);
    [PreserveSig] int GetSessionIdentifier([MarshalAs(UnmanagedType.LPWStr)] out string id);
    [PreserveSig] int GetSessionInstanceIdentifier([MarshalAs(UnmanagedType.LPWStr)] out string id);
    [PreserveSig] int GetProcessId(out uint pid);
    [PreserveSig] int IsSystemSoundsSession();
    [PreserveSig] int SetDuckingPreference([MarshalAs(UnmanagedType.Bool)] bool optOut);
  }
  [ComImport, Guid("87CE5498-68D6-44E5-9215-6DA47EF883D8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)] interface Volume {
    [PreserveSig] int SetMasterVolume(float level, ref Guid context);
    [PreserveSig] int GetMasterVolume(out float level);
    [PreserveSig] int SetMute([MarshalAs(UnmanagedType.Bool)] bool mute, ref Guid context);
    [PreserveSig] int GetMute([MarshalAs(UnmanagedType.Bool)] out bool mute);
  }
  [ComImport, Guid("F8679F50-850A-41CF-9C72-430F290290C8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)] interface Policy {
    [PreserveSig] int GetMixFormat(); [PreserveSig] int GetDeviceFormat(); [PreserveSig] int ResetDeviceFormat();
    [PreserveSig] int SetDeviceFormat(); [PreserveSig] int GetProcessingPeriod(); [PreserveSig] int SetProcessingPeriod();
    [PreserveSig] int GetShareMode(); [PreserveSig] int SetShareMode(); [PreserveSig] int GetPropertyValue(); [PreserveSig] int SetPropertyValue();
    [PreserveSig] int SetDefaultEndpoint([MarshalAs(UnmanagedType.LPWStr)] string id, int role);
  }
  public class Output { public string id; public string name; public bool active; }
  public class AppSession { public string id; public string name; public int volume; }
  public class Result { public bool ok; public Output[] outputs = new Output[0]; public AppSession[] sessions = new AppSession[0]; public string reason = ""; }
  static void Check(int hr) { if (hr < 0) Marshal.ThrowExceptionForHR(hr); }
  static void Release(object obj) { if (obj != null && Marshal.IsComObject(obj)) Marshal.ReleaseComObject(obj); }
  static string Name(Device device, string fallback) {
    Properties store = null; Variant value = new Variant();
    try {
      Check(device.OpenPropertyStore(0, out store));
      Key key = new Key { format = new Guid("A45C254E-DF1C-4EFD-8020-67D146A850E0"), id = 14 };
      Check(store.GetValue(ref key, out value));
      return value.type == 31 ? (Marshal.PtrToStringUni(value.value) ?? fallback) : fallback;
    } catch { return fallback; } finally { PropVariantClear(ref value); Release(store); }
  }
  public static Result Run(string command, string target, int percent) {
    var result = new Result(); var outputs = new List<Output>(); var apps = new List<AppSession>();
    Enumerator enumerator = null; Devices devices = null; Device defaultDevice = null;
    bool matched = command == "list"; string defaultId = "";
    try {
      if (command != "list" && command != "output" && command != "volume") throw new ArgumentException("invalid-command");
      enumerator = (Enumerator)new EnumeratorClass();
      if (enumerator.GetDefaultAudioEndpoint(0, 1, out defaultDevice) >= 0) defaultDevice.GetId(out defaultId);
      Check(enumerator.EnumAudioEndpoints(0, 1, out devices)); uint count; Check(devices.GetCount(out count));
      for (uint i = 0; i < Math.Min(count, 64); i++) {
        Device device = null; object managerObj = null; Sessions sessions = null;
        try {
          Check(devices.Item(i, out device)); string deviceId; Check(device.GetId(out deviceId));
          outputs.Add(new Output { id=deviceId, name=Name(device, deviceId), active=deviceId == defaultId });
          if (command == "output" && deviceId == target) {
            Policy policy = null;
            try { policy = (Policy)new PolicyClass(); for (int role=0; role<3; role++) Check(policy.SetDefaultEndpoint(target, role)); matched=true; }
            finally { Release(policy); }
          }
          Guid iid = typeof(Manager).GUID; Check(device.Activate(ref iid, 23, IntPtr.Zero, out managerObj));
          Check(((Manager)managerObj).GetSessionEnumerator(out sessions)); int sessionCount; Check(sessions.GetCount(out sessionCount));
          for (int j=0; j<Math.Min(sessionCount, 100); j++) {
            object sessionObj = null;
            try {
              Check(sessions.GetSession(j, out sessionObj)); Session session=(Session)sessionObj; int state; Check(session.GetState(out state)); if(state==2) continue;
              string id; Check(session.GetSessionInstanceIdentifier(out id));
              Volume volume = (Volume)session;
              if(command=="volume" && id==target) { Guid context=Guid.Empty; Check(volume.SetMasterVolume(Math.Max(0,Math.Min(100,percent))/100f,ref context)); matched=true; }
              float level; Check(volume.GetMasterVolume(out level)); string name; session.GetDisplayName(out name);
              if(String.IsNullOrWhiteSpace(name) || name.StartsWith("@")) { uint pid; session.GetProcessId(out pid); if(pid==0) name="System sounds"; else try { using(var p=Process.GetProcessById((int)pid)) name=p.ProcessName; } catch { name="Application"; } }
              apps.Add(new AppSession { id=id, name=name, volume=(int)Math.Round(level*100) });
            } catch { } finally { Release(sessionObj); }
          }
        } catch { } finally { Release(sessions); Release(managerObj); Release(device); }
      }
      if(command=="output" && matched) { foreach(var output in outputs) output.active=output.id==target; }
      result.ok=matched; if(!matched) result.reason="not-found-or-unsupported";
    } catch(Exception ex) { result.reason=ex.Message; }
    finally { Release(defaultDevice); Release(devices); Release(enumerator); }
    result.outputs=outputs.ToArray(); result.sessions=apps.ToArray(); return result;
  }
}
'@ -ErrorAction Stop
}
