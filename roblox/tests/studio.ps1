# Studio's local RunScript task requires a Windows desktop with Studio signed in.
# Build a private throwaway copy. Never stop or attach to any open Studio window.
[CmdletBinding()]
param(
  [ValidateSet('benchmark','descent','endurance','heist','multiplayer','park','smoke')][string]$Test = 'benchmark',
  [string]$Studio = $env:ROBLOX_STUDIO,
  [int]$TimeoutSeconds = 360
)

$ErrorActionPreference = 'Stop'
$project = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$output = (Resolve-Path (Join-Path $project '..\artifacts\roblox')).Path
if (!$Studio) {
  $Studio = Get-ChildItem -Path "$env:LOCALAPPDATA\Roblox\Versions\*\RobloxStudioBeta.exe" |
    Sort-Object LastWriteTime -Descending | Select-Object -First 1 -ExpandProperty FullName
}
if (!$Studio -or !(Test-Path -LiteralPath $Studio)) { throw 'Set ROBLOX_STUDIO to the path to RobloxStudioBeta.exe' }
$rojo = if ($env:ROJO) { $env:ROJO } else { Join-Path $output 'tools\rojo\rojo.exe' }
$longRide = $Test -in 'descent','endurance'
$entry = if ($longRide) { 'benchmark' } else { $Test }
$scriptFile = (Resolve-Path (Join-Path $PSScriptRoot "$entry.luau")).Path
$stem = "Citadel-$Test-$PID"
$place = Join-Path $output "$stem.rbxl"
$report = Join-Path $output "$stem.log"
$trial = Join-Path $output "$stem.luau"
try {
  if ($longRide) {
    # Only the throwaway client receives this attribute. The same frame
    # instrumentation covers the opening, the full run and the ring buffer.
    $prefix = "game:GetService('StarterPlayer').StarterPlayerScripts.Citadel:SetAttribute('Trial','$Test')"
    $source = $prefix + [Environment]::NewLine + [IO.File]::ReadAllText($scriptFile)
    [IO.File]::WriteAllText($trial, $source, [Text.UTF8Encoding]::new($false))
    $scriptFile = $trial
  }
  $started = (Get-Date).AddSeconds(-2)
  $source = if ($Test -in 'park','heist') { 'park\park.project.json' } else { 'default.project.json' }
  & $rojo build (Join-Path $project $source) -o $place
  if ($LASTEXITCODE) { throw 'Build failed. Run npm --prefix roblox run build first.' }
  $arguments = @('--task','RunScript','--runScriptFile',('"{0}"' -f $scriptFile),
    '--outputFile',('"{0}"' -f $report),'--localPlaceFile',('"{0}"' -f $place),'--quitAfterExecution')
  $child = Start-Process -FilePath $Studio -ArgumentList $arguments -PassThru -WindowStyle Hidden -WorkingDirectory $output
  Write-Output "Launched $Test in Studio process $($child.Id)"
  if (!$child.WaitForExit($TimeoutSeconds*1000)) {
    $child.Kill()
    $child.WaitForExit()
    throw "Local test timed out after $TimeoutSeconds seconds"
  }

  # Some Studio versions return only the execution status via --outputFile.
  # Locate this run by the unique temporary filename. Only read test-specific messages.
  $log = Get-ChildItem -Path "$env:LOCALAPPDATA\Roblox\logs" -Filter '*Studio*.log' |
    Where-Object { $_.LastWriteTime -ge $started } |
    Sort-Object CreationTime |
    Where-Object { Select-String -SimpleMatch -LiteralPath $_.FullName -Pattern "$stem.rbxl" -Quiet } |
    Select-Object -First 1
  if (!$log) { throw "Studio log missing for $stem" }
  # Studio can temporarily throttle an unfocused window to 15 fps. Keep
  # those frames in the report, and flag the overlap with the measured ride
  # separately from startup, reset and shutdown.
  $seconds = 0.0
  $riding = $false
  $throttled = $false
  $previous = 0.0
  $markers = Select-String -LiteralPath $log.FullName -Pattern 'CitadelBench ride (begin|end)|RenderSchedulerState\] (Pushing|Popping) throttle render state'
  foreach ($event in $markers) {
    if ($event.Line -notmatch 'Z,([\d.]+),.*\] (.+)$') { continue }
    $stamp = [double]::Parse($Matches[1], [Globalization.CultureInfo]::InvariantCulture)
    $message = $Matches[2]
    if ($riding -and $throttled) { $seconds += [math]::Max(0.0, $stamp - $previous) }
    $previous = $stamp
    if ($message -like 'CitadelBench ride *') { $riding = $message -like '*begin*' }
    else { $throttled = $message -notlike '*(count 0)*' }
  }
  if ($seconds -gt 0.05) {
    Write-Warning ("Studio throttled rendering for {0:N2} s during this ride. These frames are included." -f $seconds)
  }
  $events = Select-String -LiteralPath $log.FullName -Pattern 'FLog::Creator(?:Output|Warning|Error)\] (?:Warning: )?(CitadelBench .*|\[Citadel\].*|.*(editable memory|memory budget limits).*)' |
    ForEach-Object { $_.Matches[0].Groups[1].Value }
  $events | Write-Output
  if ($events | Where-Object { $_ -match '^\[Citadel\]|editable memory|memory budget limits' }) {
    throw "$Test reported a client or mesh error"
  }
  $success = $events | Where-Object { $_ -like 'CitadelBench report {*' }
  # These two print a report and then judge it.
  if ($Test -in 'park','heist' -and !($events -contains 'CitadelBench PASS')) { $success = $null }
  if (!$success) {
    $reason = Select-String -LiteralPath $log.FullName -Pattern 'FLog::CreatorError\] (.*)' |
      ForEach-Object { $_.Matches[0].Groups[1].Value } |
      Where-Object { $_ -notmatch 'Unable to load plugin icon' } |
      Select-Object -Last 6
    if ($reason) { $reason | Write-Output }
    throw "Studio did not return a passing $Test result. See $($log.FullName)"
  }
  if ($Test -eq 'smoke') {
    $expected = Get-Content -LiteralPath (Join-Path $output 'fields.json') -Raw | ConvertFrom-Json
    $line = $success | Select-Object -Last 1
    $fields = ($line.Substring('CitadelBench report '.Length) | ConvertFrom-Json).fields
    foreach ($name in 'Descenth','Descentmap','Descentceil','Parkh','Parkmap','Parkceil') {
      if (!$fields.$name -or $fields.$name -cne $expected.$name) {
        throw "The Studio $name field differs from the web course"
      }
    }
    Write-Output 'All six terrain fields matched the web generator byte for byte.'
  }
} finally {
  foreach ($file in @($place, $report, $trial)) {
    if (Test-Path -LiteralPath $file) { Remove-Item -LiteralPath $file }
  }
}
