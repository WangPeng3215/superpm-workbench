# superPM Lite 桌面托盘（Windows PowerShell 5.1）
[CmdletBinding()]
param(
  [string]$InstallRoot = (Join-Path $PSScriptRoot '..\..'),
  [switch]$CreateShortcut,
  [switch]$EnableStartup,
  [switch]$DisableStartup,
  [switch]$NoBrowser,
  [string]$DesktopDirectory,
  [string]$StartupDirectory
)

$ErrorActionPreference = 'Stop'
try { [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false) } catch { }
$script:LogPath = Join-Path ([IO.Path]::GetTempPath()) 'superPM-Lite-desktop.log'
$script:Tray = $null
$script:Job = $null
$script:LastState = $null
$script:ServiceLogPath = $null
$script:PendingOpen = -not $NoBrowser
$script:RequestedStart = $false
$script:NextStatus = [DateTime]::UtcNow
$script:Exiting = $false
$script:Mutex = $null
$script:OwnsMutex = $false
$script:OpenEvent = $null

function Write-DesktopLog([string]$Message) {
  try {
    $parent = Split-Path -Parent $script:LogPath
    [IO.Directory]::CreateDirectory($parent) | Out-Null
    [IO.File]::AppendAllText($script:LogPath, ('{0:o} {1}{2}' -f [DateTime]::Now, $Message, [Environment]::NewLine), (New-Object System.Text.UTF8Encoding($false)))
  } catch { }
}

function ConvertTo-ProcessArgument([string]$Value) {
  # Windows CommandLineToArgvW quoting, including trailing backslashes.
  return '"' + [regex]::Replace([regex]::Replace($Value, '(\\*)"', '$1$1\"'), '(\\+)$', '$1$1') + '"'
}

function Test-LoopbackUrl([string]$Value) {
  $uri = $null
  if (-not [Uri]::TryCreate($Value, [UriKind]::Absolute, [ref]$uri)) { return $false }
  return (($uri.Scheme -eq 'http' -or $uri.Scheme -eq 'https') -and $uri.IsLoopback -and [string]::IsNullOrEmpty($uri.UserInfo) -and $uri.Port -gt 0)
}

function New-LifecycleProcess([string]$Command) {
  $start = New-Object System.Diagnostics.ProcessStartInfo
  $start.FileName = $script:NodePath
  $start.Arguments = (ConvertTo-ProcessArgument $script:RuntimePath) + ' ' + $Command
  $start.WorkingDirectory = $script:InstallPath
  $start.UseShellExecute = $false
  $start.CreateNoWindow = $true
  $start.WindowStyle = [Diagnostics.ProcessWindowStyle]::Hidden
  $start.RedirectStandardOutput = $true
  $start.RedirectStandardError = $true
  $start.EnvironmentVariables['SUPERPM_INSTALL_ROOT'] = $script:InstallPath
  $start.StandardOutputEncoding = New-Object System.Text.UTF8Encoding($false)
  $start.StandardErrorEncoding = New-Object System.Text.UTF8Encoding($false)
  $process = New-Object System.Diagnostics.Process
  $process.StartInfo = $start
  $process.Start() | Out-Null
  return [pscustomobject]@{
    Process = $process
    Output = $process.StandardOutput.ReadToEndAsync()
    ErrorOutput = $process.StandardError.ReadToEndAsync()
    Command = $Command
    Started = [DateTime]::UtcNow
    Warned = $false
  }
}

function Complete-LifecycleProcess($Operation) {
  try {
    $stdout = $Operation.Output.GetAwaiter().GetResult()
    $stderr = $Operation.ErrorOutput.GetAwaiter().GetResult()
    $result = $null
    try { $result = $stdout.Trim() | ConvertFrom-Json } catch { }
    if ($result -and $result.logPath) { $script:ServiceLogPath = [string]$result.logPath }
    if ($Operation.Process.ExitCode -ne 0 -or -not $result -or $result.ok -ne $true) {
      $detail = if ($result -and $result.error) { [string]$result.error } elseif ($stderr.Trim()) { $stderr.Trim() } else { $stdout.Trim() }
      if (-not $detail) { $detail = '生命周期命令没有返回有效结果。' }
      throw $detail
    }
    if ($result.edition -cne 'lite') { throw '此桌面入口仅支持 superPM Lite 安装包。' }
    return $result
  } finally {
    $Operation.Process.Dispose()
  }
}

function Invoke-Lifecycle([string]$Command) {
  $operation = New-LifecycleProcess $Command
  if (-not $operation.Process.WaitForExit(35000)) {
    $operation.Process.Dispose()
    throw '生命周期命令等待超时，请查看桌面日志。服务进程未被强制结束。'
  }
  return Complete-LifecycleProcess $operation
}

function Set-DesktopLogPath($State) {
  if ($State.configDir) { $script:LogPath = Join-Path ([string]$State.configDir) 'logs\desktop.log' }
}

function Get-ShortcutPath([bool]$Startup) {
  $directory = if ($Startup) { $script:StartupPath } else { $script:DesktopPath }
  return Join-Path $directory 'superPM-workbench-lite.lnk'
}

function Write-DesktopShortcut([bool]$Startup) {
  # Callers must validate the installation with the Node info command first.
  $path = Get-ShortcutPath $Startup
  [IO.Directory]::CreateDirectory((Split-Path -Parent $path)) | Out-Null
  $shell = New-Object -ComObject WScript.Shell
  try {
    $shortcut = $shell.CreateShortcut($path)
    $shortcut.TargetPath = $script:PowerShellPath
    $shortcut.Arguments = '-NoProfile -STA -ExecutionPolicy Bypass -WindowStyle Hidden -File ' + (ConvertTo-ProcessArgument $script:EntryPath) + ' -InstallRoot ' + (ConvertTo-ProcessArgument $script:InstallPath)
    if ($Startup) { $shortcut.Arguments += ' -NoBrowser' }
    $shortcut.WorkingDirectory = $script:InstallPath
    $shortcut.Description = '启动 superPM Lite 桌面托盘'
    $shortcut.WindowStyle = 7
    $shortcut.Save()
    [Runtime.InteropServices.Marshal]::FinalReleaseComObject($shortcut) | Out-Null
  } finally {
    [Runtime.InteropServices.Marshal]::FinalReleaseComObject($shell) | Out-Null
  }
}

function Set-StartupShortcut([bool]$Enabled) {
  if ($Enabled) { Write-DesktopShortcut $true } else {
    $path = Get-ShortcutPath $true
    if (Test-Path -LiteralPath $path) { Remove-Item -LiteralPath $path -Force }
  }
}

function Show-DesktopError([string]$Message, [bool]$Notify = $true) {
  Write-DesktopLog $Message
  if ($script:Tray -and $Notify) {
    $script:Tray.BalloonTipTitle = 'superPM Lite'
    $script:Tray.BalloonTipText = $Message.Substring(0, [Math]::Min(240, $Message.Length))
    $script:Tray.BalloonTipIcon = [Windows.Forms.ToolTipIcon]::Error
    $script:Tray.ShowBalloonTip(8000)
  }
}

function Open-Application {
  if ($script:LastState -and $script:LastState.running -eq $true -and (Test-LoopbackUrl ([string]$script:LastState.url))) {
    Start-Process -FilePath ([string]$script:LastState.url) | Out-Null
    $script:PendingOpen = $false
  } else {
    throw '服务尚未就绪，或本地地址无效。请查看日志后重试。'
  }
}

function Request-ApplicationOpen {
  $script:PendingOpen = $true
  if ($script:Job) { $script:RequestedStart = $true }
  else { Start-TrayAction 'start' 'start' }
}

function Update-TrayState($State) {
  $script:LastState = $State
  Set-DesktopLogPath $State
  $script:StatusItem.Text = if ($State.running -eq $true) { '状态：运行中' } else { '状态：已停止' }
  $script:Tray.Text = if ($State.running -eq $true) { 'superPM Lite - 运行中' } else { 'superPM Lite - 已停止' }
  $script:StartupItem.Checked = Test-Path -LiteralPath (Get-ShortcutPath $true)
}

function Set-ActionEnabled([bool]$Enabled) {
  $script:OpenItem.Enabled = $Enabled
  $script:RestartItem.Enabled = $Enabled
  $script:StartupItem.Enabled = $Enabled
  $script:ExitItem.Enabled = $Enabled
}

function Start-TrayAction([string]$Command, [string]$Role) {
  if ($script:Job) { return }
  Set-ActionEnabled $false
  $script:StatusItem.Text = switch ($Role) {
    'exit' { '状态：正在退出…' }
    'restartStop' { '状态：正在重启…' }
    'restartStart' { '状态：正在重启…' }
    'start' { '状态：正在启动…' }
    default { '状态：正在检查…' }
  }
  try {
    $operation = New-LifecycleProcess $Command
    $script:Job = [pscustomobject]@{ Operation = $operation; Role = $Role }
  } catch {
    Set-ActionEnabled $true
    $script:StatusItem.Text = '状态：操作失败'
    Show-DesktopError $_.Exception.Message
  }
}

function Complete-TrayAction {
  if (-not $script:Job) { return }
  $job = $script:Job
  if (-not $job.Operation.Process.HasExited) {
    if (-not $job.Operation.Warned -and ([DateTime]::UtcNow - $job.Operation.Started).TotalSeconds -gt 40) {
      $job.Operation.Warned = $true
      Show-DesktopError '服务操作等待较久，托盘仍在等待结果。请查看日志；服务进程未被强制结束。'
    }
    return
  }
  $script:Job = $null
  Set-ActionEnabled $true
  $script:NextStatus = [DateTime]::UtcNow.AddSeconds(5)
  try {
    $state = Complete-LifecycleProcess $job.Operation
    Update-TrayState $state
    switch ($job.Role) {
      'restartStop' { Start-TrayAction 'start' 'restartStart'; return }
      'exit' {
        if ($state.running -eq $true) { throw '服务仍在运行，退出已取消。请查看日志后重试。' }
        $script:Exiting = $true
        [Windows.Forms.Application]::ExitThread()
        return
      }
      'enableStartup' { Set-StartupShortcut $true; $script:StartupItem.Checked = $true }
      'disableStartup' { Set-StartupShortcut $false; $script:StartupItem.Checked = $false }
    }
    if ($job.Role -eq 'start' -or $job.Role -eq 'restartStart') {
      $script:RequestedStart = $false
      if ($state.running -ne $true) { throw '服务启动后未返回就绪状态。请查看日志。' }
    }
    if ($script:RequestedStart) { return }
    if ($script:PendingOpen -and $state.running -eq $true) { Open-Application }
  } catch {
    $script:LastState = $null
    $script:StatusItem.Text = '状态：操作失败（可重试）'
    Show-DesktopError $_.Exception.Message ($job.Role -ne 'status')
  }
}

try {
  if (([int]$CreateShortcut.IsPresent + [int]$EnableStartup.IsPresent + [int]$DisableStartup.IsPresent) -gt 1) { throw '请每次只指定一种快捷方式操作。' }
  $script:InstallPath = [IO.Path]::GetFullPath($InstallRoot)
  $script:EntryPath = [IO.Path]::GetFullPath($PSCommandPath)
  $script:RuntimePath = Join-Path $PSScriptRoot 'runtime.mjs'
  if (-not (Test-Path -LiteralPath $script:RuntimePath -PathType Leaf)) { throw '桌面生命周期组件缺失，请重新解压完整的 superPM Lite 安装包。' }
  $script:PowerShellPath = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
  $script:NodePath = Join-Path $script:InstallPath 'runtime\node.exe'
  if (-not (Test-Path -LiteralPath $script:NodePath -PathType Leaf)) {
    $script:NodePath = (Get-Command node.exe -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
  }
  $script:DesktopPath = if ($DesktopDirectory) { [IO.Path]::GetFullPath($DesktopDirectory) } else { [Environment]::GetFolderPath('DesktopDirectory') }
  $script:StartupPath = if ($StartupDirectory) { [IO.Path]::GetFullPath($StartupDirectory) } else { [Environment]::GetFolderPath('Startup') }
  $info = Invoke-Lifecycle 'info'
  Set-DesktopLogPath $info
  if ($CreateShortcut) { Write-DesktopShortcut $false; exit 0 }
  if ($EnableStartup) { Set-StartupShortcut $true; exit 0 }
  if ($DisableStartup) { Set-StartupShortcut $false; exit 0 }

  # Per-user, per-install identity; another install can run its own tray.
  $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
  $sha = [Security.Cryptography.SHA256]::Create()
  try { $hash = [BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($script:InstallPath.TrimEnd('\').ToLowerInvariant()))).Replace('-', '') } finally { $sha.Dispose() }
  $identity = 'Local\superPM.Lite.Desktop.' + $sid + '.' + $hash
  $created = $false
  $script:Mutex = New-Object System.Threading.Mutex($true, $identity, [ref]$created)
  $script:OwnsMutex = $created
  if (-not $created) {
    if (-not $NoBrowser) {
      try {
        $existingEvent = [Threading.EventWaitHandle]::OpenExisting($identity + '.Open')
        try { $existingEvent.Set() | Out-Null } finally { $existingEvent.Dispose() }
      } catch { Write-DesktopLog '已有托盘正在初始化，请稍后再次打开。' }
    }
    exit 0
  }
  $script:OpenEvent = New-Object System.Threading.EventWaitHandle($false, [Threading.EventResetMode]::AutoReset, ($identity + '.Open'))
  Add-Type -AssemblyName System.Windows.Forms
  Add-Type -AssemblyName System.Drawing
  [Windows.Forms.Application]::EnableVisualStyles()
  $menu = New-Object Windows.Forms.ContextMenuStrip
  $script:StatusItem = $menu.Items.Add('状态：正在启动…')
  $script:StatusItem.Enabled = $false
  $menu.Items.Add((New-Object Windows.Forms.ToolStripSeparator)) | Out-Null
  $script:OpenItem = $menu.Items.Add('打开 superPM Lite')
  $script:RestartItem = $menu.Items.Add('重启服务')
  $logsItem = $menu.Items.Add('打开日志')
  $script:StartupItem = $menu.Items.Add('登录后自动启动')
  $script:StartupItem.Checked = Test-Path -LiteralPath (Get-ShortcutPath $true)
  $menu.Items.Add((New-Object Windows.Forms.ToolStripSeparator)) | Out-Null
  $script:ExitItem = $menu.Items.Add('退出 superPM Lite')
  $script:Tray = New-Object Windows.Forms.NotifyIcon
  $script:Tray.Icon = [Drawing.SystemIcons]::Application
  $script:Tray.Text = 'superPM Lite - 正在启动'
  $script:Tray.ContextMenuStrip = $menu
  $script:Tray.Visible = $true
  $openHandler = { Request-ApplicationOpen }
  $script:OpenItem.add_Click($openHandler)
  $script:Tray.add_DoubleClick($openHandler)
  $script:RestartItem.add_Click({ Start-TrayAction 'stop' 'restartStop' })
  $script:ExitItem.add_Click({ Start-TrayAction 'stop' 'exit' })
  $script:StartupItem.add_Click({
    $role = if ($script:StartupItem.Checked) { 'disableStartup' } else { 'enableStartup' }
    Start-TrayAction 'info' $role
  })
  $logsItem.add_Click({
    try {
      $path = if ($script:ServiceLogPath) { $script:ServiceLogPath } else { $script:LogPath }
      if (-not (Test-Path -LiteralPath $path)) { $path = Split-Path -Parent $path }
      if (-not (Test-Path -LiteralPath $path)) { $path = Split-Path -Parent $script:LogPath }
      Start-Process -FilePath 'explorer.exe' -ArgumentList (ConvertTo-ProcessArgument $path) | Out-Null
    } catch { Show-DesktopError $_.Exception.Message }
  })
  $timer = New-Object Windows.Forms.Timer
  $timer.Interval = 200
  $timer.add_Tick({
    try {
      if ($script:OpenEvent.WaitOne(0)) {
        Request-ApplicationOpen
      }
      Complete-TrayAction
      if ($script:RequestedStart -and -not $script:Job -and -not $script:Exiting) {
        $script:RequestedStart = $false
        Start-TrayAction 'start' 'start'
      }
      if (-not $script:Job -and -not $script:Exiting -and [DateTime]::UtcNow -ge $script:NextStatus) { Start-TrayAction 'status' 'status' }
    } catch { Show-DesktopError $_.Exception.Message }
  })
  Start-TrayAction 'start' 'start'
  $timer.Start()
  [Windows.Forms.Application]::Run()
} catch {
  $message = $_.Exception.Message
  Write-DesktopLog $message
  Write-Output ('[superPM Lite] ' + $message)
  if (-not $CreateShortcut -and -not $EnableStartup -and -not $DisableStartup -and -not $DesktopDirectory -and -not $StartupDirectory) {
    try {
      Add-Type -AssemblyName System.Windows.Forms
      [Windows.Forms.MessageBox]::Show(($message + [Environment]::NewLine + '日志：' + $script:LogPath), 'superPM Lite', 'OK', 'Error') | Out-Null
    } catch { }
  }
  exit 1
} finally {
  if ($timer) { $timer.Stop(); $timer.Dispose() }
  if ($script:Tray) { $script:Tray.Visible = $false; $script:Tray.Dispose() }
  if ($menu) { $menu.Dispose() }
  if ($script:OpenEvent) { $script:OpenEvent.Dispose() }
  if ($script:Mutex) {
    if ($script:OwnsMutex) { try { $script:Mutex.ReleaseMutex() } catch { } }
    $script:Mutex.Dispose()
  }
}
