Add-Type @'
using System; using System.Text; using System.Runtime.InteropServices;
public static class FsWin {
  delegate bool Each(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(Each f, IntPtr l);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
  public static string Title = "";
  // The app's own top window: the visible one of its process whose title ends with its name.
  public static IntPtr Find(uint pid) {
    IntPtr found = IntPtr.Zero; Title = "";
    EnumWindows((h, l) => {
      uint p; GetWindowThreadProcessId(h, out p);
      if (p != pid) return true;   // not IsWindowVisible: over SSH the window is never 'visible'
      var sb = new StringBuilder(300); GetWindowText(h, sb, 300);
      if (sb.ToString().EndsWith("FusionStems")) { found = h; Title = sb.ToString(); return false; }
      return true;
    }, IntPtr.Zero);
    return found;
  }
}
'@
$env:FSTEMS_DEBUG_PORT = '9340'
$env:FSTEMS_TEST_DATA = 'C:\FSTest\data'
$env:FSTEMS_TEST_FOLDER = 'C:\FSTest\out'
$env:FSTEMS_TEST_PICK = 'C:\FSTest\music\Club clip.mp3'
if (Test-Path C:\FSTest\titles.log) { Remove-Item C:\FSTest\titles.log }
$last = $null
$a = Start-Process C:\FSTest\app\FusionStems.exe -PassThru
"fusionstems pid $($a.Id)"
while (-not $a.HasExited) {
  $h = [FsWin]::Find([uint32]$a.Id)
  $t = [FsWin]::Title
  if ($h -ne [IntPtr]::Zero -and $t -ne $last) { $last = $t; Add-Content C:\FSTest\titles.log $t }
  if (Test-Path C:\FSTest\cmd-close.txt) { Remove-Item C:\FSTest\cmd-close.txt; "close $h " + [FsWin]::PostMessage($h, 0x10, [IntPtr]::Zero, [IntPtr]::Zero) }
  Start-Sleep -Milliseconds 150
}
"exited $($a.ExitCode)"
