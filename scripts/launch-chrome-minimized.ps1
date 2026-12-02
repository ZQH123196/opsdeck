param(
  [string]$ExecutablePath,
  [string]$ArgumentListJson,
  [int]$CdpPort,
  [int]$WaitSeconds = 40,
  [int]$RestoreLeft = 160,
  [int]$RestoreTop = 90,
  [int]$RestoreWidth = 1280,
  [int]$RestoreHeight = 900
)

# 启动本账号专用 Chrome。窗口从创建到关闭都对用户不可见。
#
# 做法与原因：
# 1. Chrome 没有「启动即最小化」的命令行参数。窗口的初始显示状态来自
#    STARTUPINFO.wShowWindow，而 Chrome 建好主窗口后会自己 Activate 一次，
#    把最小化状态顶掉 —— 实测 23ms 内就会以普通状态露出来。
# 2. 因此启动参数里带 --window-position=-32000,-32000：窗口创建在屏幕外的位置。
#    用户在屏幕上看不到它，形态是普通窗口而不是最小化。
# 3. CDP 就绪后用 SetWindowPlacement 一次性设置
#    「showCmd = SW_SHOWMINIMIZED + rcNormalPosition = 屏幕内位置」。
#    这一步是原子的：做完之后窗口在任务栏里是最小化状态，
#    用户点任务栏打开时落在屏幕内的位置。
#
# 安全边界：只处理本次启动的进程树。不枚举其他 Chrome 进程，不碰用户自己的浏览器。

Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;

public static class WindowSetup
{
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    public struct STARTUPINFO
    {
        public int cb;
        public string lpReserved;
        public string lpDesktop;
        public string lpTitle;
        public int dwX;
        public int dwY;
        public int dwXSize;
        public int dwYSize;
        public int dwXCountChars;
        public int dwYCountChars;
        public int dwFillAttribute;
        public int dwFlags;
        public short wShowWindow;
        public short cbReserved2;
        public IntPtr lpReserved2;
        public IntPtr hStdInput;
        public IntPtr hStdOutput;
        public IntPtr hStdError;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct PROCESS_INFORMATION
    {
        public IntPtr hProcess;
        public IntPtr hThread;
        public int dwProcessId;
        public int dwThreadId;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct RECT
    {
        public int Left;
        public int Top;
        public int Right;
        public int Bottom;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct POINT
    {
        public int X;
        public int Y;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct WINDOWPLACEMENT
    {
        public int length;
        public int flags;
        public int showCmd;
        public POINT ptMinPosition;
        public POINT ptMaxPosition;
        public RECT rcNormalPosition;
    }

    public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    public static extern bool CreateProcess(
        string lpApplicationName, string lpCommandLine,
        IntPtr lpProcessAttributes, IntPtr lpThreadAttributes,
        bool bInheritHandles, int dwCreationFlags, IntPtr lpEnvironment,
        string lpCurrentDirectory, ref STARTUPINFO lpStartupInfo,
        out PROCESS_INFORMATION lpProcessInformation);

    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern bool CloseHandle(IntPtr handle);

    [DllImport("user32.dll", SetLastError = true)]
    public static extern bool IsWindowVisible(IntPtr hWnd);

    [DllImport("user32.dll", SetLastError = true)]
    public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);

    [DllImport("user32.dll", SetLastError = true)]
    public static extern bool EnumWindows(EnumWindowsProc callback, IntPtr lParam);

    [DllImport("user32.dll", SetLastError = true)]
    public static extern bool SetWindowPlacement(IntPtr hWnd, ref WINDOWPLACEMENT placement);

    [DllImport("user32.dll", SetLastError = true)]
    public static extern bool GetWindowPlacement(IntPtr hWnd, ref WINDOWPLACEMENT placement);

    public static List<IntPtr> VisibleWindows(HashSet<int> pids)
    {
        var found = new List<IntPtr>();
        EnumWindows(delegate (IntPtr hWnd, IntPtr lParam)
        {
            uint owner;
            GetWindowThreadProcessId(hWnd, out owner);
            if (pids.Contains((int)owner) && IsWindowVisible(hWnd)) found.Add(hWnd);
            return true;
        }, IntPtr.Zero);
        return found;
    }

    public static int MinimizeWithRestorePosition(IntPtr hWnd, int left, int top, int width, int height)
    {
        var placement = new WINDOWPLACEMENT();
        placement.length = Marshal.SizeOf(typeof(WINDOWPLACEMENT));
        placement.flags = 0;
        placement.showCmd = 2; // SW_SHOWMINIMIZED
        placement.ptMinPosition = new POINT { X = 0, Y = 0 };
        placement.ptMaxPosition = new POINT { X = -1, Y = -1 };
        placement.rcNormalPosition = new RECT
        {
            Left = left,
            Top = top,
            Right = left + width,
            Bottom = top + height,
        };
        bool applied = SetWindowPlacement(hWnd, ref placement);
        return applied ? 0 : Marshal.GetLastWin32Error();
    }

    public static int Launch(string exe, string args, short showWindow, string workingDirectory)
    {
        var info = new STARTUPINFO();
        info.cb = Marshal.SizeOf(typeof(STARTUPINFO));
        info.dwFlags = 0x1; // STARTF_USESHOWWINDOW
        info.wShowWindow = showWindow;
        PROCESS_INFORMATION process;
        bool ok = CreateProcess(exe, "\"" + exe + "\" " + args, IntPtr.Zero, IntPtr.Zero, false,
            0x08000000 /* CREATE_NO_WINDOW */, IntPtr.Zero, workingDirectory, ref info, out process);
        if (!ok) return -Marshal.GetLastWin32Error();
        CloseHandle(process.hThread);
        CloseHandle(process.hProcess);
        return process.dwProcessId;
    }
}
'@

# 本次启动的进程树。Chrome 是多进程架构，主窗口可能挂在子进程上。
# 用 PowerShell 侧枚举，避免 Add-Type 依赖 System.Management 程序集。
function Get-ProcessTree([int]$RootPid) {
  $all = @(Get-CimInstance Win32_Process -Filter "Name='chrome.exe'" -ErrorAction SilentlyContinue)
  $byParent = @{}
  foreach ($item in $all) {
    $parentKey = [int]$item.ParentProcessId
    if (-not $byParent.ContainsKey($parentKey)) { $byParent[$parentKey] = @() }
    $byParent[$parentKey] += [int]$item.ProcessId
  }
  $result = New-Object System.Collections.Generic.HashSet[int]
  [void]$result.Add($RootPid)
  $queue = New-Object System.Collections.Generic.Queue[int]
  $queue.Enqueue($RootPid)
  while ($queue.Count -gt 0) {
    $current = $queue.Dequeue()
    if (-not $byParent.ContainsKey($current)) { continue }
    foreach ($child in $byParent[$current]) {
      if ($result.Add($child)) { $queue.Enqueue($child) }
    }
  }
  return $result
}

$arguments = $ArgumentListJson | ConvertFrom-Json
$launchArguments = ($arguments | ForEach-Object { if ($_ -match '\s') { '"' + $_ + '"' } else { $_ } }) -join ' '

# SW_SHOWMINNOACTIVE：最小化且不抢焦点。窗口本来就在屏幕外，这里只是不让它抢焦点。
$rootPid = [WindowSetup]::Launch($ExecutablePath, $launchArguments, 7, 'C:\')
if ($rootPid -le 0) {
  Write-Output ("launch-failed error=" + (-$rootPid))
  exit 1
}

function Test-CdpReady {
  if ($CdpPort -le 0) { return $false }
  try {
    $response = Invoke-WebRequest -Uri ("http://127.0.0.1:" + $CdpPort + "/json/version") -UseBasicParsing -TimeoutSec 1
    return $response.StatusCode -eq 200
  } catch {
    return $false
  }
}

$stopwatch = [System.Diagnostics.Stopwatch]::StartNew()
while ($stopwatch.ElapsedMilliseconds -lt ($WaitSeconds * 1000)) {
  if (Test-CdpReady) { break }
  Start-Sleep -Milliseconds 50
}

if (-not (Test-CdpReady)) {
  Write-Output ("cdp-timeout pid=" + $rootPid)
  exit 1
}

# 到这里窗口已经存在但还在屏幕外。先收进任务栏，用户永远不会看到它露出来。
$placed = 0
$tree = Get-ProcessTree -RootPid $rootPid
foreach ($handle in [WindowSetup]::VisibleWindows($tree)) {
  $code = [WindowSetup]::MinimizeWithRestorePosition($handle, $RestoreLeft, $RestoreTop, $RestoreWidth, $RestoreHeight)
  if ($code -eq 0) { $placed += 1 }
}
Write-Output ("cdp-ready pid=" + $rootPid + " minimized=" + $placed)
exit 0
