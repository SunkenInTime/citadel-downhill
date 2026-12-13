# Pin the two command-line tools used by the local Studio tests. Installs
# only into ignored build output. No PATH, Studio or plugin settings change.
[CmdletBinding()]
param()

$ErrorActionPreference='Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$tools = Join-Path $root 'artifacts\roblox\tools'
[void](New-Item -ItemType Directory -Path $tools -Force)

function Install-CitadelCli {
  param([string]$Name, [string]$Repository, [string]$Asset, [string]$Digest)
  $zip = Join-Path $tools "$Name.zip"
  $directory = Join-Path $tools $Name
  if (!(Test-Path -LiteralPath $zip -PathType Leaf)) {
    $headers = @{ Accept = 'application/octet-stream' }
    Invoke-WebRequest -Uri "https://api.github.com/repos/$Repository/releases/assets/$Asset" `
      -Headers $headers -OutFile $zip -UseBasicParsing
  }
  if ((Get-FileHash -Algorithm SHA256 -LiteralPath $zip).Hash -ne $Digest) {
    throw "Wrong SHA256 for $zip. Check the download before running setup again."
  }
  Expand-Archive -LiteralPath $zip -DestinationPath $directory -Force
  $program = Join-Path $directory "$Name.exe"
  if (!(Test-Path -LiteralPath $program -PathType Leaf)) { throw "$program is missing" }
  Write-Output "Verified $program"
}

# Official Windows x64 releases. See roblox/README.md for other platforms.
Install-CitadelCli 'rojo' 'rojo-rbx/rojo' '604959014' 'd4dfa3493a1613a43fc87312d6dac660d7c8bf38e6a99aa5dcd0d26154ba0b82'
Install-CitadelCli 'luau' 'luau-lang/luau' '867319153' '9b89613725cf6c665020f0bdb3feee5c9dbc7884aec78db92a38b7bc3419dba4'
