param(
  [int]$Port = 4318,
  [switch]$Open
)

$ErrorActionPreference = "Stop"
$projectRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$env:PORT = [string]$Port

function Resolve-StudioNode {
  if ($env:STUDIO_NODE -and (Test-Path -LiteralPath $env:STUDIO_NODE)) {
    return $env:STUDIO_NODE
  }
  $command = Get-Command node -ErrorAction SilentlyContinue
  if ($command) {
    return $command.Source
  }
  $runtimeRoots = @()
  if ($env:ProgramFiles) {
    $runtimeRoots += Get-ChildItem -Path (Join-Path $env:ProgramFiles "WindowsApps\OpenAI.CodexPrimaryRuntime.*") -Directory -ErrorAction SilentlyContinue
  }
  foreach ($runtime in $runtimeRoots) {
    $candidate = Join-Path $runtime.FullName "dependencies\node\bin\node.exe"
    if (Test-Path -LiteralPath $candidate) {
      return $candidate
    }
  }
  throw "Node.js was not found. Install Node.js 20+ or set STUDIO_NODE to node.exe."
}

$nodePath = Resolve-StudioNode
$nodeHome = Split-Path -Parent (Split-Path -Parent $nodePath)
$bundledModules = Join-Path $nodeHome "node_modules"
$localModules = Join-Path $projectRoot "node_modules"
if (-not (Test-Path -LiteralPath $localModules) -and (Test-Path -LiteralPath $bundledModules)) {
  $env:NODE_PATH = $bundledModules
}

Write-Host "Blink Portrait Studio: http://127.0.0.1:$Port" -ForegroundColor Green
if ($Open) {
  Start-Process "http://127.0.0.1:$Port"
}
& $nodePath (Join-Path $projectRoot "server.cjs")
