#Requires -Version 5.1
[CmdletBinding()]
param(
  [ValidateSet("Enable", "Disable", "Status")]
  [string]$Action = "Status",
  [ValidatePattern("^[A-Za-z0-9 _.-]{1,100}$")]
  [string]$RegistrationName = "superPM Workbench",
  [switch]$NoStart
)

$ErrorActionPreference = "Stop"
$installRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot "..\.."))
$helper = Join-Path $PSScriptRoot "SuperPM-Silent.exe"
$runKey = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Run"
$expected = [string]::Concat([char]34, $helper, [char]34)

try {
  $current = $null
  if (Test-Path -LiteralPath $runKey) {
    $current = (Get-ItemProperty -LiteralPath $runKey -Name $RegistrationName -ErrorAction SilentlyContinue).$RegistrationName
  }

  if ($Action -eq "Enable") {
    foreach ($required in @($helper, (Join-Path $PSScriptRoot "launcher.mjs"), (Join-Path $installRoot "runtime\node.exe"), (Join-Path $installRoot "app\package.json"), (Join-Path $installRoot "install.json"))) {
      if (-not (Test-Path -LiteralPath $required -PathType Leaf)) { throw "Incomplete installation: $required" }
    }
    if ($current -and $current -ne $expected) {
      throw "Autostart name already belongs to another installation. Disable it there first, or choose another RegistrationName."
    }
    if (-not (Test-Path -LiteralPath $runKey)) { $null = New-Item -Path $runKey -Force }
    $null = New-ItemProperty -LiteralPath $runKey -Name $RegistrationName -PropertyType String -Value $expected -Force
    Write-Host "Autostart enabled for the current Windows user."
    if (-not $NoStart) {
      $process = Start-Process -FilePath $helper -WorkingDirectory $installRoot -WindowStyle Hidden -PassThru -Wait
      if ($process.ExitCode -ne 0) { throw "Background startup failed. Check the data-root logs and autostart-bootstrap.log under %SUPERPM_HOME%\logs (default: %LOCALAPPDATA%\superPM\logs)." }
      Write-Host "Backend is ready. Open its usual local web address when needed."
    }
  } elseif ($Action -eq "Disable") {
    if ($current -and $current -ne $expected) { throw "This autostart entry belongs to another installation; it was not removed." }
    if ($current) { Remove-ItemProperty -LiteralPath $runKey -Name $RegistrationName }
    Write-Host "Autostart disabled. A running backend is stopped with Stop.cmd."
  } else {
    [pscustomobject]@{ enabled = ($current -eq $expected); installation = $installRoot; registrationName = $RegistrationName } | ConvertTo-Json -Compress
  }
} catch {
  Write-Error $_
  exit 1
}
