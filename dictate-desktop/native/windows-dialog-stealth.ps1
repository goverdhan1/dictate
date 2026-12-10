param(
  [Parameter(Mandatory = $true)][uint32]$ProcessId,
  [switch]$Once
)

# The AI attach button opens a native Windows file dialog. That dialog is a
# separate top-level window, so the overlay's capture exclusion does not cover
# it. Re-apply WDA_EXCLUDEFROMCAPTURE to every window owned by this process.
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;

public static class DictateDialogStealth {
  public delegate void WinEventDelegate(
    IntPtr hWinEventHook, uint eventType, IntPtr hwnd, int idObject, int idChild, uint dwEventThread, uint dwmsEventTime);
  public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

  [DllImport("user32.dll")]
  public static extern bool SetWindowDisplayAffinity(IntPtr hWnd, uint dwAffinity);

  [DllImport("user32.dll")]
  public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);

  [DllImport("user32.dll")]
  public static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);

  [DllImport("user32.dll")]
  public static extern bool EnumChildWindows(IntPtr hWndParent, EnumWindowsProc lpEnumFunc, IntPtr lParam);

  [DllImport("user32.dll")]
  public static extern IntPtr GetWindow(IntPtr hWnd, uint uCmd);

  [DllImport("user32.dll")]
  public static extern IntPtr GetParent(IntPtr hWnd);

  [DllImport("user32.dll")]
  public static extern IntPtr SetWinEventHook(
    uint eventMin, uint eventMax, IntPtr hmodWinEventProc, WinEventDelegate lpfnWinEventProc,
    uint idProcess, uint idThread, uint dwFlags);

  [DllImport("user32.dll")]
  public static extern bool UnhookWinEvent(IntPtr hWinEventHook);

  [DllImport("user32.dll")]
  public static extern IntPtr SetTimer(IntPtr hWnd, IntPtr nIDEvent, uint uElapse, IntPtr lpTimerFunc);

  [DllImport("user32.dll")]
  public static extern int GetMessage(out MSG lpMsg, IntPtr hWnd, uint wMsgFilterMin, uint wMsgFilterMax);

  [DllImport("user32.dll")]
  public static extern bool TranslateMessage(ref MSG lpMsg);

  [DllImport("user32.dll")]
  public static extern IntPtr DispatchMessage(ref MSG lpMsg);

  [DllImport("kernel32.dll")]
  public static extern IntPtr OpenProcess(uint dwDesiredAccess, bool bInheritHandle, uint dwProcessId);

  [DllImport("kernel32.dll")]
  public static extern bool GetExitCodeProcess(IntPtr hProcess, out uint lpExitCode);

  [DllImport("kernel32.dll")]
  public static extern bool CloseHandle(IntPtr hObject);

  [StructLayout(LayoutKind.Sequential)]
  public struct MSG {
    public IntPtr hwnd;
    public uint message;
    public UIntPtr wParam;
    public IntPtr lParam;
    public uint time;
    public int ptX;
    public int ptY;
  }

  const uint WDA_EXCLUDEFROMCAPTURE = 0x11;
  const uint EVENT_OBJECT_SHOW = 0x8002;
  const uint EVENT_SYSTEM_FOREGROUND = 0x0003;
  const uint WINEVENT_OUTOFCONTEXT = 0x0000;
  const uint GW_OWNER = 4;
  const uint WM_TIMER = 0x0113;
  const uint PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
  const uint STILL_ACTIVE = 259;

  static uint targetPid;
  static EnumWindowsProc enumProc;
  static EnumWindowsProc childProc;
  static WinEventDelegate callback;

  static bool OwnedByTarget(IntPtr hwnd) {
    if (hwnd == IntPtr.Zero) return false;
    uint pid;
    GetWindowThreadProcessId(hwnd, out pid);
    if (pid == targetPid) return true;
    IntPtr owner = GetWindow(hwnd, GW_OWNER);
    if (owner == IntPtr.Zero || owner == hwnd) owner = GetParent(hwnd);
    if (owner == IntPtr.Zero || owner == hwnd) return false;
    uint ownerPid;
    GetWindowThreadProcessId(owner, out ownerPid);
    return ownerPid == targetPid;
  }

  static void Protect(IntPtr hwnd) {
    if (hwnd == IntPtr.Zero || !OwnedByTarget(hwnd)) return;
    SetWindowDisplayAffinity(hwnd, WDA_EXCLUDEFROMCAPTURE);
  }

  static bool ProtectChild(IntPtr hwnd, IntPtr lParam) {
    Protect(hwnd);
    return true;
  }

  static bool ProtectTopLevel(IntPtr hwnd, IntPtr lParam) {
    if (!OwnedByTarget(hwnd)) return true;
    Protect(hwnd);
    if (childProc == null) childProc = ProtectChild;
    EnumChildWindows(hwnd, childProc, IntPtr.Zero);
    return true;
  }

  static void Scan() {
    if (enumProc == null) enumProc = ProtectTopLevel;
    EnumWindows(enumProc, IntPtr.Zero);
  }

  static void OnEvent(IntPtr hook, uint eventType, IntPtr hwnd, int idObject, int idChild, uint thread, uint time) {
    if (idObject != 0 || idChild != 0) return;
    ProtectTopLevel(hwnd, IntPtr.Zero);
  }

  static bool ParentAlive() {
    IntPtr handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, targetPid);
    if (handle == IntPtr.Zero) return false;
    uint code;
    bool ok = GetExitCodeProcess(handle, out code);
    CloseHandle(handle);
    return ok && code == STILL_ACTIVE;
  }

  public static void Run(uint pid, bool once) {
    targetPid = pid;
    callback = OnEvent;
    Scan();
    if (once) return;

    IntPtr showHook = SetWinEventHook(EVENT_OBJECT_SHOW, EVENT_OBJECT_SHOW, IntPtr.Zero, callback, 0, 0, WINEVENT_OUTOFCONTEXT);
    IntPtr focusHook = SetWinEventHook(EVENT_SYSTEM_FOREGROUND, EVENT_SYSTEM_FOREGROUND, IntPtr.Zero, callback, 0, 0, WINEVENT_OUTOFCONTEXT);
    SetTimer(IntPtr.Zero, IntPtr.Zero, 30, IntPtr.Zero);

    int ticks = 0;
    MSG msg;
    while (true) {
      int ret = GetMessage(out msg, IntPtr.Zero, 0, 0);
      if (ret == 0 || ret == -1) break;
      if (msg.message == WM_TIMER) {
        ticks++;
        if ((ticks % 40) == 0 && !ParentAlive()) break;
        Scan();
      }
      TranslateMessage(ref msg);
      DispatchMessage(ref msg);
    }

    if (showHook != IntPtr.Zero) UnhookWinEvent(showHook);
    if (focusHook != IntPtr.Zero) UnhookWinEvent(focusHook);
  }
}
"@ -ErrorAction Stop

[DictateDialogStealth]::Run($ProcessId, [bool]$Once)
