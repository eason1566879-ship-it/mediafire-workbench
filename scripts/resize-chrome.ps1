param(
  [int]$Width = 1440,
  [int]$Height = 900
)
Add-Type @"
using System;
using System.Runtime.InteropServices;
using System.Text;
public class WinResize {
  [DllImport("user32.dll")] public static extern bool MoveWindow(IntPtr h, int x, int y, int w, int hh, bool repaint);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int n);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
}
"@

# 优先找标题含 MediaFire 的 Chrome 窗口；找不到则用前台窗口
$target = [IntPtr]::Zero
$procs = Get-Process chrome -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 }
foreach ($p in $procs) {
  if ($p.MainWindowTitle -match "MediaFire|creators") { $target = $p.MainWindowHandle; break }
}
if ($target -eq [IntPtr]::Zero) {
  $target = [WinResize]::GetForegroundWindow()
}
$sb = New-Object System.Text.StringBuilder(300)
[WinResize]::GetWindowText($target, $sb, 300) | Out-Null
Write-Host "目标窗口: $($sb.ToString())"
[WinResize]::ShowWindow($target, 9) | Out-Null
[WinResize]::MoveWindow($target, 0, 0, $Width, $Height, $true) | Out-Null
Write-Host "已调整为 ${Width}x${Height}"
