<#
  Creates a branded Windows Desktop shortcut for US PRINTING PRESS ERP
  pointing to US_PRINTINGS_ERP.exe with the multi-resolution icon.ico.
  Pure 7-bit ASCII compatible with Windows PowerShell 5.1 and 7+.
#>

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$ExePath = $env:US_ERP_EXE_PATH
$IconPath = $env:US_ERP_ICON_PATH

if ([string]::IsNullOrWhiteSpace($ExePath)) {
  $Candidates = @(
    (Join-Path $ScriptDir "US_PRINTINGS_ERP.exe"),
    (Join-Path $ScriptDir "..\US_PRINTINGS_ERP.exe"),
    (Join-Path $ScriptDir "..\..\US_PRINTINGS_ERP.exe")
  )
  foreach ($Candidate in $Candidates) {
    if (Test-Path $Candidate) {
      $ExePath = (Resolve-Path $Candidate).Path
      break
    }
  }
}

if ([string]::IsNullOrWhiteSpace($ExePath) -or -not (Test-Path $ExePath)) {
  throw "US_PRINTINGS_ERP.exe could not be found near $ScriptDir."
}

$ExeDir = Split-Path -Parent $ExePath
if ([string]::IsNullOrWhiteSpace($IconPath) -or -not (Test-Path $IconPath)) {
  $ResIcon = Join-Path $ExeDir "resources\assets\icon.ico"
  if (Test-Path $ResIcon) {
    $IconPath = (Resolve-Path $ResIcon).Path
  } else {
    $IconPath = $ExePath
  }
}

$DesktopDir = [Environment]::GetFolderPath("Desktop")
if ([string]::IsNullOrWhiteSpace($DesktopDir)) {
  throw "Could not locate Windows Desktop folder."
}

$ShortcutPath = Join-Path $DesktopDir "US PRINTING PRESS ERP.lnk"
$WshShell = New-Object -ComObject WScript.Shell
$Shortcut = $WshShell.CreateShortcut($ShortcutPath)
$Shortcut.TargetPath = $ExePath
$Shortcut.WorkingDirectory = $ExeDir
$Shortcut.Description = "Printing Press Management Software"
$Shortcut.IconLocation = "$IconPath,0"
$Shortcut.Save()

Write-Host "Desktop shortcut created: $ShortcutPath" -ForegroundColor Green
Write-Host "  Target: $ExePath"
Write-Host "  Icon  : $IconPath,0"
