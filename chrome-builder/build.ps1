$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$repo = 'https://github.com/ekoaipro/NovaFlow'
$archive = 'https://github.com/ekoaipro/NovaFlow/archive/refs/heads/master.zip'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$workspace = Join-Path $root 'workspace'
$sourceZip = Join-Path $workspace 'NovaFlow-source.zip'
$sourceDir = Join-Path $workspace 'NovaFlow-master'
$outZip = Join-Path $root 'NovaFlow-Chrome-Extension-v1.0.0.zip'
$outFolder = Join-Path $root 'NovaFlow-unpacked'
function Check-ExitCode([string]$Step) {
  if ($LASTEXITCODE -ne 0) { throw "$Step failed with exit code $LASTEXITCODE" }
}
Write-Host '=== NovaFlow Chrome Extension Builder ===' -ForegroundColor Green
if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  throw 'Node.js not installed. Install Node.js LTS from https://nodejs.org/'
}
if (-not (Get-Command npm.cmd -ErrorAction SilentlyContinue)) {
  throw 'npm not available. Install Node.js LTS from https://nodejs.org/'
}
New-Item -ItemType Directory -Force -Path $workspace | Out-Null
if (Test-Path $sourceDir) { Remove-Item -Recurse -Force $sourceDir }
if (Test-Path $sourceZip) { Remove-Item -Force $sourceZip }
Write-Host "Downloading $repo ..."
Invoke-WebRequest -UseBasicParsing -Uri $archive -OutFile $sourceZip
Expand-Archive -LiteralPath $sourceZip -DestinationPath $workspace -Force
if (-not (Test-Path (Join-Path $sourceDir 'package-lock.json'))) {
  throw 'Download completed but expected project files are missing.'
}
Push-Location $sourceDir
try {
  Write-Host 'Installing exact locked dependencies ...'
  & npm.cmd ci
  Check-ExitCode 'npm ci'
  Write-Host 'Building Manifest V3 extension ...'
  & npm.cmd run build
  Check-ExitCode 'npm run build'
} finally { Pop-Location }
$dist = Join-Path $sourceDir 'dist'
$manifestPath = Join-Path $dist 'manifest.json'
if (-not (Test-Path $manifestPath)) { throw 'Build finished without manifest.json.' }
$manifest = Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json
if ($manifest.manifest_version -ne 3) { throw 'Expected Chrome Manifest V3.' }
if (Test-Path $outFolder) { Remove-Item -Recurse -Force $outFolder }
New-Item -ItemType Directory -Force -Path $outFolder | Out-Null
Copy-Item -Path (Join-Path $dist '*') -Destination $outFolder -Recurse -Force
if (Test-Path $outZip) { Remove-Item -Force $outZip }
Compress-Archive -Path (Join-Path $outFolder '*') -DestinationPath $outZip -CompressionLevel Optimal
Write-Host "`nSUCCESS: Chrome extension is ready." -ForegroundColor Green
Write-Host "Load unpacked folder: $outFolder"
Write-Host "ZIP for Chrome Web Store: $outZip"
Write-Host 'Open chrome://extensions, enable Developer mode, click Load unpacked.'
