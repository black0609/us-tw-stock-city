param(
  [string]$TaskName = 'StockCityHourlySync',
  [switch]$Unregister,
  [switch]$WhatIf
)

$ErrorActionPreference = 'Stop'
$ScriptPath = Join-Path $PSScriptRoot 'hourly-sync.ps1'

if ($Unregister) {
  if ($WhatIf) {
    Write-Output "[WhatIf] Would unregister scheduled task '$TaskName'."
    exit 0
  }
  if (Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue) {
    Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
    Write-Output "Unregistered scheduled task '$TaskName'."
  } else {
    Write-Output "Scheduled task '$TaskName' does not exist."
  }
  exit 0
}

# Align trigger to the top of the next hour in Taipei Standard Time (0 * * * * Asia/Taipei)
$TaipeiNow = [System.TimeZoneInfo]::ConvertTimeBySystemTimeZoneId(
  [DateTimeOffset]::UtcNow,
  'Taipei Standard Time'
)
$NextTopOfHourTaipei = New-Object DateTimeOffset(
  $TaipeiNow.Year,
  $TaipeiNow.Month,
  $TaipeiNow.Day,
  $TaipeiNow.Hour,
  0,
  0,
  $TaipeiNow.Offset
)
$NextTopOfHourTaipei = $NextTopOfHourTaipei.AddHours(1)
$StartLocal = $NextTopOfHourTaipei.LocalDateTime

$ActionArgs = "-NoProfile -NonInteractive -ExecutionPolicy Bypass -File `"$ScriptPath`""

if ($WhatIf) {
  Write-Output "[WhatIf] TaskName: $TaskName"
  Write-Output "[WhatIf] Next top-of-hour (Taipei): $($NextTopOfHourTaipei.ToString('yyyy-MM-dd HH:mm:ss zzz'))"
  Write-Output "[WhatIf] Action: powershell.exe $ActionArgs"
  Write-Output "[WhatIf] Repetition: Every 1 hour (0 * * * * Asia/Taipei)"
  exit 0
}

$Action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument $ActionArgs
$Trigger = New-ScheduledTaskTrigger -Once -At $StartLocal -RepetitionInterval (New-TimeSpan -Hours 1)
$Settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries

Register-ScheduledTask -TaskName $TaskName -Action $Action -Trigger $Trigger -Settings $Settings -Force | Out-Null
Write-Output "Registered scheduled task '$TaskName' starting $($NextTopOfHourTaipei.ToString('yyyy-MM-dd HH:mm:ss zzz')) every 1 hour."
