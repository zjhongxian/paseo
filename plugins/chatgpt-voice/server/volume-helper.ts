/**
 * The Windows program that lowers other apps, one volume mixer session at a time. Node has no
 * access to Core Audio, and Windows PowerShell can compile this without shipping a binary.
 *
 * It reads `duck <percent>` and `restore` lines. When its input closes, also because the daemon
 * died, it restores and exits. Windows remembers the volume of each app, so original volumes are
 * saved before they change: after a crash the next start puts them back.
 *
 * Keep it in ASCII and C# 5, the newest version that Windows PowerShell compiles.
 */
export const VOLUME_HELPER = String.raw`param([string]$StateFile, [string]$OwnProcess)
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;

namespace PaseoVolume {
  [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")]
  class DeviceEnumerator { }

  [ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IMMDeviceEnumerator {
    void EnumAudioEndpoints(int flow, int states, out IMMDeviceCollection devices);
  }

  [ComImport, Guid("0BD7A1BE-7A1A-44DB-8397-CC5392387B5E"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IMMDeviceCollection {
    void GetCount(out int count);
    void Item(int index, out IMMDevice device);
  }

  [ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IMMDevice {
    void Activate(ref Guid iid, int context, IntPtr parameters, [MarshalAs(UnmanagedType.IUnknown)] out object result);
  }

  [ComImport, Guid("77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IAudioSessionManager2 {
    void GetAudioSessionControl(IntPtr session, int flags, out IntPtr control);
    void GetSimpleAudioVolume(IntPtr session, int flags, out IntPtr volume);
    void GetSessionEnumerator(out IAudioSessionEnumerator sessions);
  }

  [ComImport, Guid("E2F5BB11-0570-40CA-ACDD-3AA01277DEE8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IAudioSessionEnumerator {
    void GetCount(out int count);
    void GetSession(int index, [MarshalAs(UnmanagedType.IUnknown)] out object session);
  }

  [ComImport, Guid("BFB7FF88-7239-4FC9-8FA2-07C950BE9C6D"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IAudioSessionControl2 {
    void GetState(out int state);
    void GetDisplayName(out IntPtr name);
    void SetDisplayName(IntPtr name, IntPtr context);
    void GetIconPath(out IntPtr path);
    void SetIconPath(IntPtr path, IntPtr context);
    void GetGroupingParam(out Guid group);
    void SetGroupingParam(IntPtr group, IntPtr context);
    void RegisterAudioSessionNotification(IntPtr events);
    void UnregisterAudioSessionNotification(IntPtr events);
    void GetSessionIdentifier([MarshalAs(UnmanagedType.LPWStr)] out string id);
    void GetSessionInstanceIdentifier([MarshalAs(UnmanagedType.LPWStr)] out string id);
    [PreserveSig] int GetProcessId(out int processId);
  }

  [ComImport, Guid("87CE5498-68D6-44E5-9215-6DA47EF883D8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface ISimpleAudioVolume {
    void SetMasterVolume(float level, IntPtr context);
    void GetMasterVolume(out float level);
  }

  class Session {
    const int Active = 1;
    const int Expired = 2;
    readonly IAudioSessionControl2 control;
    readonly ISimpleAudioVolume volume;
    // Shared by every run of one app on one device; Windows remembers the volume under it.
    public readonly string Id;
    public readonly string Instance;

    public Session(object session) {
      control = (IAudioSessionControl2)session;
      volume = (ISimpleAudioVolume)session;
      control.GetSessionIdentifier(out Id);
      control.GetSessionInstanceIdentifier(out Instance);
    }

    public bool IsPlaying { get { return State() == Active; } }
    public bool IsExpired { get { return State() == Expired; } }
    public float Volume {
      get { float level; volume.GetMasterVolume(out level); return level; }
      set { volume.SetMasterVolume(value, IntPtr.Zero); }
    }
    int State() { int state; control.GetState(out state); return state; }

    public bool BelongsTo(string processName) {
      int id;
      control.GetProcessId(out id);
      try {
        using (Process process = Process.GetProcessById(id))
          return string.Equals(process.ProcessName, processName, StringComparison.OrdinalIgnoreCase);
      } catch (ArgumentException) { return false; }
    }

    public static List<Session> All() {
      var found = new List<Session>();
      IMMDeviceCollection devices;
      int deviceCount;
      ((IMMDeviceEnumerator)new DeviceEnumerator()).EnumAudioEndpoints(0, 1, out devices);
      devices.GetCount(out deviceCount);
      for (int d = 0; d < deviceCount; d++) {
        try {
          IMMDevice device;
          object manager;
          IAudioSessionEnumerator sessions;
          int count;
          Guid iid = typeof(IAudioSessionManager2).GUID;
          devices.Item(d, out device);
          device.Activate(ref iid, 23, IntPtr.Zero, out manager);
          ((IAudioSessionManager2)manager).GetSessionEnumerator(out sessions);
          sessions.GetCount(out count);
          for (int s = 0; s < count; s++) {
            object session;
            sessions.GetSession(s, out session);
            try { found.Add(new Session(session)); } catch (COMException) { }
          }
        } catch (COMException) { } // The device was unplugged meanwhile.
      }
      return found;
    }
  }

  class Change {
    public float Original;
    public float Lowered;
    // Anything else was set by the user since, and stays.
    public bool IsStillAt(float level) { return Math.Abs(level - Lowered) < 0.005f; }
  }

  class Ducker {
    readonly string stateFile;
    readonly string ownProcess;
    readonly Dictionary<string, Change> saved = new Dictionary<string, Change>();
    readonly Dictionary<string, KeyValuePair<Session, Change>> lowered = new Dictionary<string, KeyValuePair<Session, Change>>();

    public Ducker(string stateFile, string ownProcess) {
      this.stateFile = stateFile;
      this.ownProcess = ownProcess;
      if (!File.Exists(stateFile)) return;
      foreach (string line in File.ReadAllLines(stateFile)) {
        string[] parts = line.Split('\t');
        float original, level;
        if (parts.Length == 3 && Parse(parts[1], out original) && Parse(parts[2], out level))
          saved[parts[0]] = new Change { Original = original, Lowered = level };
      }
    }

    public bool HasSaved { get { return saved.Count > 0; } }

    static bool Parse(string text, out float value) {
      return float.TryParse(text, NumberStyles.Float, CultureInfo.InvariantCulture, out value)
        && value >= 0 && value <= 1;
    }

    void Save() {
      if (saved.Count == 0) { File.Delete(stateFile); return; }
      var lines = new List<string>();
      foreach (var entry in saved)
        lines.Add(string.Join("\t", entry.Key,
          entry.Value.Original.ToString("R", CultureInfo.InvariantCulture),
          entry.Value.Lowered.ToString("R", CultureInfo.InvariantCulture)));
      string next = stateFile + ".new";
      File.WriteAllLines(next, lines.ToArray());
      if (File.Exists(stateFile)) File.Replace(next, stateFile, null);
      else File.Move(next, stateFile);
    }

    // Runs repeatedly while ducked, to catch apps that start playing late.
    public void Duck(float factor) {
      foreach (Session session in Session.All()) {
        try {
          if (lowered.ContainsKey(session.Instance) || !session.IsPlaying) continue;
          if (session.BelongsTo(ownProcess)) continue;
          float level = session.Volume;
          Change before;
          // An app that quit while lowered comes back at the lowered volume.
          float original = saved.TryGetValue(session.Id, out before) && before.IsStillAt(level) ? before.Original : level;
          var change = new Change { Original = original, Lowered = original * factor };
          saved[session.Id] = change;
          Save();
          lowered[session.Instance] = new KeyValuePair<Session, Change>(session, change);
          session.Volume = change.Lowered;
        } catch (COMException) { }
      }
    }

    public void Restore() {
      foreach (var entry in lowered.Values) {
        try {
          bool expired = entry.Key.IsExpired;
          if (entry.Value.IsStillAt(entry.Key.Volume)) entry.Key.Volume = entry.Value.Original;
          // A volume set on a session that ended may be lost, so RestoreSaved checks it later.
          if (!expired) saved.Remove(entry.Key.Id);
        } catch (COMException) { }
      }
      lowered.Clear();
      Save();
    }

    // Puts back apps that quit, or a device that went away, before Restore could.
    public void RestoreSaved() {
      if (saved.Count == 0) return;
      var done = new List<string>();
      foreach (Session session in Session.All()) {
        try {
          Change change;
          if (!saved.TryGetValue(session.Id, out change) || session.IsExpired) continue;
          if (change.IsStillAt(session.Volume)) session.Volume = change.Original;
          done.Add(session.Id);
        } catch (COMException) { }
      }
      foreach (string id in done) saved.Remove(id);
      if (done.Count > 0) Save();
    }
  }

  public static class Program {
    const int WatchMs = 250;
    const int RetrySavedMs = 5000;

    public static void Run(string stateFile, string ownProcess) {
      var commands = new BlockingCollection<string>();
      var reader = new Thread(delegate() {
        string line;
        while ((line = Console.In.ReadLine()) != null) commands.Add(line);
        commands.Add("exit");
      });
      reader.IsBackground = true;
      reader.Start();

      var ducker = new Ducker(stateFile, ownProcess);
      float factor = -1;
      Attempt(ducker.RestoreSaved);
      Console.Out.WriteLine("ready");
      while (true) {
        string command;
        int wait = factor >= 0 ? WatchMs : ducker.HasSaved ? RetrySavedMs : Timeout.Infinite;
        if (commands.TryTake(out command, wait)) {
          if (command.StartsWith("duck ")) {
            factor = int.Parse(command.Substring(5), CultureInfo.InvariantCulture) / 100f;
          } else {
            factor = -1;
            Attempt(ducker.Restore);
          }
        }
        if (factor >= 0) Attempt(delegate() { ducker.Duck(factor); });
        else Attempt(ducker.RestoreSaved);
        if (command == "exit") return;
        if (command != null) Console.Out.WriteLine("done " + command);
      }
    }

    static void Attempt(Action action) {
      try { action(); } catch (Exception error) { Console.Error.WriteLine(error.Message); }
    }
  }
}
'@
[PaseoVolume.Program]::Run($StateFile, $OwnProcess)
`;
