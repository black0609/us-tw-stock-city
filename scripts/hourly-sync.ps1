param(
  [switch]$NoDeploy,
  [switch]$DryRun,
  [switch]$RequireDeploy,
  [string]$LogDir = ''
)

$ErrorActionPreference = 'Stop'
$ProjectRoot = Split-Path -Parent $PSScriptRoot
if ([string]::IsNullOrWhiteSpace($LogDir)) {
  $LogDir = if ($env:LOCALAPPDATA) {
    Join-Path $env:LOCALAPPDATA 'StockCity'
  } else {
    Join-Path ([System.IO.Path]::GetTempPath()) 'StockCity'
  }
}
try {
  if (-not (Test-Path $LogDir)) {
    New-Item -ItemType Directory -Path $LogDir -Force -ErrorAction Stop | Out-Null
  }
  $ProbeFile = Join-Path $LogDir '.write-probe'
  Set-Content -Path $ProbeFile -Value 'ok' -ErrorAction Stop
  Remove-Item -Path $ProbeFile -Force -ErrorAction SilentlyContinue
}
catch {
  $LogDir = Join-Path ([System.IO.Path]::GetTempPath()) 'StockCity'
  if (-not (Test-Path $LogDir)) {
    New-Item -ItemType Directory -Path $LogDir -Force | Out-Null
  }
}
$LogFile = Join-Path $LogDir 'hourly-sync.log'

$Timestamp = [System.TimeZoneInfo]::ConvertTimeBySystemTimeZoneId(
  [DateTimeOffset]::UtcNow,
  'Taipei Standard Time'
).ToString('yyyy-MM-dd HH:mm:ss zzz')

Add-Content -Path $LogFile -Value "[$Timestamp] Starting hourly stock sync (DryRun=$DryRun, NoDeploy=$NoDeploy, RequireDeploy=$RequireDeploy)"

function Invoke-NativeLogged {
  param(
    [string]$Executable,
    [string[]]$Arguments
  )

  # PowerShell 5.1 turns redirected native stderr into terminating ErrorRecords under $ErrorActionPreference='Stop'
  $PrevErrorAction = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try {
    $RawOutput = & $Executable @Arguments 2>&1
    $ExitCode = $LASTEXITCODE
  }
  finally {
    $ErrorActionPreference = $PrevErrorAction
  }

  $Lines = New-Object 'System.Collections.Generic.List[string]'
  foreach ($Item in @($RawOutput)) {
    if ($null -eq $Item) { continue }
    $Line = if ($Item -is [System.Management.Automation.ErrorRecord]) {
      $Item.ToString()
    } else {
      "$Item"
    }
    $Lines.Add($Line)
    Add-Content -Path $LogFile -Value "  $Line"
  }

  return @{
    ExitCode = $ExitCode
    Lines = $Lines.ToArray()
  }
}

Push-Location $ProjectRoot
try {
  $NodeArgs = @('scripts/update-prices.mjs')
  if ($DryRun) {
    $NodeArgs += '--dry-run'
  } elseif (-not $NoDeploy) {
    $NodeArgs += '--deploy'
    if ($RequireDeploy) {
      $NodeArgs += '--require-deploy'
    }
  }

  $UpdateRes = Invoke-NativeLogged -Executable 'node' -Arguments $NodeArgs
  foreach ($Line in $UpdateRes.Lines) {
    Write-Output $Line
  }
  if ($UpdateRes.ExitCode -ne 0) {
    throw "update-prices.mjs failed with exit code $($UpdateRes.ExitCode)"
  }

  $CheckRes = Invoke-NativeLogged -Executable 'node' -Arguments @('--check', 'js/data.js')
  foreach ($Line in $CheckRes.Lines) {
    Write-Output $Line
  }
  if ($CheckRes.ExitCode -ne 0) {
    throw "node --check js/data.js failed with exit code $($CheckRes.ExitCode)"
  }

  Add-Content -Path $LogFile -Value "[$Timestamp] Completed hourly stock sync successfully."
}
catch {
  Add-Content -Path $LogFile -Value "[$Timestamp] ERROR: $($_.Exception.Message)"
  throw
}
finally {
  Pop-Location
}
