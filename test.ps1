$ErrorActionPreference = "Stop"
$projectRoot = Split-Path -Parent $MyInvocation.MyCommand.Path

if ($env:STUDIO_NODE -and (Test-Path -LiteralPath $env:STUDIO_NODE)) {
  $nodePath = $env:STUDIO_NODE
} else {
  $command = Get-Command node -ErrorAction SilentlyContinue
  if ($command) {
    $nodePath = $command.Source
  } else {
    $runtime = Get-ChildItem -Path (Join-Path $env:ProgramFiles "WindowsApps\OpenAI.CodexPrimaryRuntime.*") -Directory -ErrorAction SilentlyContinue |
      Sort-Object Name -Descending |
      Select-Object -First 1
    if (-not $runtime) {
      throw "Node.js was not found. Install Node.js 20+ or set STUDIO_NODE to node.exe."
    }
    $nodePath = Join-Path $runtime.FullName "dependencies\node\bin\node.exe"
  }
}

$nodeHome = Split-Path -Parent (Split-Path -Parent $nodePath)
$bundledModules = Join-Path $nodeHome "node_modules"
$localModules = Join-Path $projectRoot "node_modules"
if (-not (Test-Path -LiteralPath $localModules) -and (Test-Path -LiteralPath $bundledModules)) {
  $env:NODE_PATH = $bundledModules
}

& $nodePath (Join-Path $projectRoot "tests\smoke.cjs")
exit $LASTEXITCODE
