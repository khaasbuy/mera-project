<#
  US PRINTINGS ERP - Portable Windows x64 Build Script
  Compatible with Windows PowerShell 5.1 and PowerShell 7+ (pure 7-bit ASCII).
  Requires Windows 10/11 (64-bit) with Node.js 22+ installed on the build PC.

  Outputs:
    ..\US_PRINTINGS_ERP_PORTABLE\US_PRINTINGS_ERP.exe   (portable)
    ..\US_PRINTINGS_ERP_PORTABLE.zip                    (portable)
    ..\US_PRINTINGS_ERP_INSTALLER\*Setup*.exe           (installer)

  Usage:
    .\desktop\build-portable-win.ps1                    (portable folder + zip)
    .\desktop\build-portable-win.ps1 -Target installer  (single Setup EXE)
    .\desktop\build-portable-win.ps1 -Target both       (portable + Setup EXE)
    .\desktop\build-portable-win.ps1 -CleanDb           (ship fresh empty DB)
    .\desktop\build-portable-win.ps1 -UseLocalNode      (skip download, bundle local node.exe)
#>

param(
  [ValidateSet("portable", "installer", "both")]
  [string]$Target = "portable",
  [switch]$CleanDb,
  [switch]$UseLocalNode
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

# Enable TLS 1.2 for Windows PowerShell 5.1 downloads
try {
  [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
} catch {
  # Ignore on PowerShell 7+ where modern TLS defaults are active
}

function Write-Utf8NoBom {
  param(
    [Parameter(Mandatory = $true)][string]$Path,
    [Parameter(Mandatory = $true)][string]$Content
  )
  $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
  [System.IO.File]::WriteAllText($Path, $Content, $utf8NoBom)
}

function Invoke-Checked {
  param(
    [Parameter(Mandatory = $true)][string]$Label,
    [Parameter(Mandatory = $true)][scriptblock]$Command
  )
  $global:LASTEXITCODE = 0
  & $Command
  if ($LASTEXITCODE -ne 0) {
    throw "$Label failed with exit code $LASTEXITCODE."
  }
}

$DesktopDir     = Split-Path -Parent $MyInvocation.MyCommand.Path
$RepoRoot       = (Resolve-Path (Join-Path $DesktopDir "..")).Path
$StageDir       = Join-Path $DesktopDir "stage"
$RuntimeDir     = Join-Path $StageDir "runtime"
$ServerDir      = Join-Path $StageDir "app-server"
$SeedDbDir      = Join-Path $StageDir "seed-db"
$SnapshotScript = Join-Path $DesktopDir "scripts\snapshot-db.mjs"
$BuildOut       = Join-Path $RepoRoot "US_PRINTINGS_ERP_PORTABLE_BUILD"
$PortableOut    = Join-Path $RepoRoot "US_PRINTINGS_ERP_PORTABLE"
$PortableZip    = Join-Path $RepoRoot "US_PRINTINGS_ERP_PORTABLE.zip"
$InstallerOut   = Join-Path $RepoRoot "US_PRINTINGS_ERP_INSTALLER"

$NodeVersion  = "v22.24.0"
$NodeZipName  = "node-$NodeVersion-win-x64.zip"
$NodeZipUrl   = "https://nodejs.org/dist/$NodeVersion/$NodeZipName"
$NodeCacheDir = Join-Path $DesktopDir ".cache"
$NodeZipPath  = Join-Path $NodeCacheDir $NodeZipName
$TempExtract  = Join-Path $NodeCacheDir "extract"
$DownloadTmp  = "$NodeZipPath.downloading"

Write-Host "==========================================================" -ForegroundColor Cyan
Write-Host "  US PRINTINGS ERP - Portable Windows x64 Build Pipeline" -ForegroundColor Cyan
Write-Host "==========================================================" -ForegroundColor Cyan

if ($env:OS -ne "Windows_NT") {
  throw "This build script must be run on Windows 10 or Windows 11 (64-bit)."
}
if (-not [Environment]::Is64BitOperatingSystem) {
  throw "64-bit Windows is required to build US_PRINTINGS_ERP.exe."
}
if (-not (Test-Path $SnapshotScript)) {
  throw "Required snapshot helper script not found: $SnapshotScript"
}
foreach ($BrandAsset in @("assets\icon.ico", "assets\icon.png", "assets\logo-white.png", "splash.html", "scripts\create-desktop-shortcut.ps1")) {
  $AssetFull = Join-Path $DesktopDir $BrandAsset
  if (-not (Test-Path $AssetFull)) {
    throw "Required desktop branding/startup asset not found: $AssetFull"
  }
}

try {
  # 1. Verify build-machine Node.js 22+
  $nodeExeCmd = Get-Command node -ErrorAction Stop
  $nodeVerRaw = (& $nodeExeCmd.Source -v 2>&1) | Out-String
  $nodeVer = $nodeVerRaw.Trim()
  Write-Host "[1/7] Build host Node.js: $nodeVer"
  if ($nodeVer -notmatch '^v(\d+)\.') {
    throw "Unable to parse Node.js version string: $nodeVer"
  }
  $nodeMajor = [int]$Matches[1]
  if ($nodeMajor -lt 22) {
    throw "Node.js 22 or newer is required on the build machine. Found $nodeVer."
  }

  # 2. Build fresh frontend (dist/) and backend (server.js)
  Write-Host "[2/7] Building production frontend (dist/) and backend (server.js)..."
  Push-Location $RepoRoot
  try {
    if (
      -not (Test-Path "node_modules\vite") -or
      -not (Test-Path "node_modules\esbuild") -or
      -not (Test-Path "node_modules\tsx") -or
      -not (Test-Path "node_modules\express") -or
      -not (Test-Path "node_modules\dotenv") -or
      -not (Test-Path "node_modules\zod")
    ) {
      Invoke-Checked "npm install (root)" { & npm install --prefer-offline }
    }
    Invoke-Checked "npm run build" { & npm run build }
  } finally {
    Pop-Location
  }

  if (-not (Test-Path (Join-Path $RepoRoot "server.js"))) {
    throw "Missing compiled backend after build: server.js"
  }
  if (-not (Test-Path (Join-Path $RepoRoot "dist\index.html"))) {
    throw "Missing production frontend after build: dist\index.html"
  }

  # 3. Prepare clean staging directories
  Write-Host "[3/7] Preparing staging directories..."
  if (Test-Path $StageDir) {
    Remove-Item -Path $StageDir -Recurse -Force
  }
  New-Item -ItemType Directory -Force -Path $RuntimeDir, $ServerDir, $SeedDbDir, $NodeCacheDir | Out-Null

  # 4. Prepare bundled Node.js 22+ win-x64 portable runtime (with automatic offline fallback)
  Write-Host "[4/7] Preparing bundled Node.js win-x64 runtime..."
  $BundledNode = Join-Path $RuntimeDir "node.exe"
  $UseDownloadedRuntime = $false

  if (-not $UseLocalNode) {
    if (Test-Path $NodeZipPath) {
      Write-Host "  Using cached archive: $NodeZipPath"
      $UseDownloadedRuntime = $true
    } else {
      Write-Host "  Downloading $NodeZipUrl ..."
      if (Test-Path $DownloadTmp) {
        Remove-Item -Path $DownloadTmp -Force -ErrorAction SilentlyContinue
      }
      $prevProgress = $ProgressPreference
      $ProgressPreference = "SilentlyContinue"
      try {
        Invoke-WebRequest -Uri $NodeZipUrl -OutFile $DownloadTmp -UseBasicParsing -TimeoutSec 20
        Move-Item -Path $DownloadTmp -Destination $NodeZipPath -Force
        $UseDownloadedRuntime = $true
      } catch {
        if (Test-Path $DownloadTmp) {
          Remove-Item -Path $DownloadTmp -Force -ErrorAction SilentlyContinue
        }
        Write-Host "  [WARN] Could not download Node.js $NodeVersion from nodejs.org: $($_.Exception.Message)" -ForegroundColor Yellow
        Write-Host "  [WARN] Falling back to build host Node.js ($nodeVer)..." -ForegroundColor Yellow
      } finally {
        $ProgressPreference = $prevProgress
      }
    }
  } else {
    Write-Host "  -UseLocalNode specified: bundling build host Node.js ($nodeVer)."
  }

  if ($UseDownloadedRuntime) {
    if (Test-Path $TempExtract) {
      Remove-Item -Path $TempExtract -Recurse -Force
    }
    try {
      Expand-Archive -Path $NodeZipPath -DestinationPath $TempExtract -Force
      $ExtractedNode = Join-Path $TempExtract "node-$NodeVersion-win-x64\node.exe"
      if (-not (Test-Path $ExtractedNode)) {
        throw "Could not find node.exe inside extracted archive $NodeZipName."
      }
      Copy-Item -Path $ExtractedNode -Destination $BundledNode -Force
      Remove-Item -Path $TempExtract -Recurse -Force
    } catch {
      if (Test-Path $TempExtract) {
        Remove-Item -Path $TempExtract -Recurse -Force -ErrorAction SilentlyContinue
      }
      if (Test-Path $NodeZipPath) {
        Remove-Item -Path $NodeZipPath -Force -ErrorAction SilentlyContinue
      }
      Write-Host "  [WARN] Cached archive extraction failed; falling back to build host Node.js ($nodeVer)..." -ForegroundColor Yellow
      Copy-Item -Path $nodeExeCmd.Source -Destination $BundledNode -Force
    }
  } else {
    if (-not (Test-Path $nodeExeCmd.Source)) {
      throw "Local node.exe could not be found at: $($nodeExeCmd.Source)"
    }
    Copy-Item -Path $nodeExeCmd.Source -Destination $BundledNode -Force
    Write-Host "  Bundled local Node.js from: $($nodeExeCmd.Source)"
  }

  $bundledVer = ((& $BundledNode -v 2>&1) | Out-String).Trim()
  Write-Host "  Verified bundled sidecar runtime: $bundledVer"

  $global:LASTEXITCODE = 0
  & $BundledNode -e "import('node:sqlite').then(()=>process.exit(0)).catch((e)=>{console.error(e.message);process.exit(1);})" | Out-Null
  if ($LASTEXITCODE -ne 0) {
    throw "Bundled Node.js runtime ($bundledVer) does not support built-in node:sqlite. Install Node.js 22 LTS or newer and try again."
  }

  # 5. Stage server.js, dist/, minimal production dependencies, and verified seed database snapshot
  Write-Host "[5/7] Staging backend, frontend, dependencies, and seed database..."
  Copy-Item -Path (Join-Path $RepoRoot "server.js") -Destination (Join-Path $ServerDir "server.js") -Force
  Copy-Item -Path (Join-Path $RepoRoot "dist") -Destination (Join-Path $ServerDir "dist") -Recurse -Force

  # Read exact dependency versions from root package.json (dotenv, express, zod)
  $RootPkgJson = Get-Content -Path (Join-Path $RepoRoot "package.json") -Raw -Encoding UTF8 | ConvertFrom-Json
  $dotenvVer  = if ($RootPkgJson.dependencies.dotenv)  { [string]$RootPkgJson.dependencies.dotenv }  else { "^17.2.3" }
  $expressVer = if ($RootPkgJson.dependencies.express) { [string]$RootPkgJson.dependencies.express } else { "^4.21.2" }
  $zodVer     = if ($RootPkgJson.dependencies.zod)     { [string]$RootPkgJson.dependencies.zod }     else { "^4.6.7" }

  $ServerPkg = [ordered]@{
    name         = "us-printings-erp-server"
    private      = $true
    type         = "module"
    dependencies = [ordered]@{
      dotenv  = $dotenvVer
      express = $expressVer
      zod     = $zodVer
    }
  } | ConvertTo-Json -Depth 4

  Write-Utf8NoBom -Path (Join-Path $ServerDir "package.json") -Content $ServerPkg

  $ServerDepsInstalled = $false
  Push-Location $ServerDir
  try {
    $global:LASTEXITCODE = 0
    & npm install --omit=dev --no-audit --no-fund --prefer-offline
    if ($LASTEXITCODE -eq 0 -and (Test-Path (Join-Path $ServerDir "node_modules\express\package.json"))) {
      $ServerDepsInstalled = $true
    }
  } catch {
    $ServerDepsInstalled = $false
  } finally {
    Pop-Location
  }

  if (-not $ServerDepsInstalled) {
    Write-Host "  [WARN] npm install in staging failed (offline/network?). Copying server deps from root node_modules..." -ForegroundColor Yellow
    $RootModules = Join-Path $RepoRoot "node_modules"
    $StageModules = Join-Path $ServerDir "node_modules"
    $CopyDepsJs = @'
import fs from 'node:fs';
import path from 'node:path';
const [rootNm, dstNm] = process.argv.slice(2);
const seen = new Set();
const queue = ['dotenv', 'express', 'zod'];
fs.mkdirSync(dstNm, { recursive: true });
while (queue.length > 0) {
  const name = queue.shift();
  if (!name || seen.has(name)) continue;
  const srcDir = path.join(rootNm, name);
  const pkgPath = path.join(srcDir, 'package.json');
  if (!fs.existsSync(pkgPath)) continue;
  seen.add(name);
  const dstDir = path.join(dstNm, name);
  fs.mkdirSync(path.dirname(dstDir), { recursive: true });
  fs.cpSync(srcDir, dstDir, { recursive: true, force: true });
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  for (const dep of Object.keys(pkg.dependencies || {})) {
    if (!seen.has(dep)) queue.push(dep);
  }
}
console.log('[copy-deps] Copied ' + seen.size + ' packages to staging node_modules.');
'@
    $CopyDepsScript = Join-Path $StageDir "copy-deps.mjs"
    Write-Utf8NoBom -Path $CopyDepsScript -Content $CopyDepsJs
    Invoke-Checked "Offline copy of server production deps" { & $BundledNode $CopyDepsScript $RootModules $StageModules }
    Remove-Item -Path $CopyDepsScript -Force -ErrorAction SilentlyContinue
  }

  if (-not (Test-Path (Join-Path $ServerDir "node_modules\express\package.json"))) {
    throw "Server production dependency install incomplete: missing express in $ServerDir\node_modules."
  }

  # Snapshot existing database.db strictly read-only using the bundled Node.js 22 sidecar.
  # If building from an exported ZIP without a .db file, initialize a fresh clean seed DB
  # inside the staging folder (never touches or overwrites any existing database file).
  $SourceDb = Join-Path $RepoRoot "database.db"
  $FallbackDb = Join-Path $RepoRoot "data\usprintings.sqlite"
  $SeedDbTarget = Join-Path $SeedDbDir "database.db"
  $TempInitDb = $null

  if (-not $CleanDb -and (Test-Path $SourceDb)) {
    Write-Host "  Using existing live database: $SourceDb"
    Invoke-Checked "Verify and snapshot database.db" { & $BundledNode $SnapshotScript $SourceDb $SeedDbTarget }
  } elseif (-not $CleanDb -and (Test-Path $FallbackDb)) {
    Write-Host "  Root database.db not found; using existing database: $FallbackDb"
    Invoke-Checked "Verify and snapshot data/usprintings.sqlite" { & $BundledNode $SnapshotScript $FallbackDb $SeedDbTarget }
  } else {
    if ($CleanDb) {
      Write-Host "  -CleanDb specified: shipping fresh empty schema database."
    } else {
      Write-Host "  No existing database file found in project folder."
    }
    Write-Host "  Initializing clean schema seed database for first-run Admin Setup..."
    $TempInitDb = Join-Path $StageDir "init-seed-temp.db"
    $prevDbPath = $env:DB_PATH
    $env:DB_PATH = $TempInitDb
    Push-Location $RepoRoot
    try {
      Invoke-Checked "Initialize clean seed database (scripts/init-db.ts)" { & npx --no-install tsx scripts/init-db.ts }
    } finally {
      Pop-Location
      if ($null -eq $prevDbPath) {
        Remove-Item Env:DB_PATH -ErrorAction SilentlyContinue
      } else {
        $env:DB_PATH = $prevDbPath
      }
    }
    Invoke-Checked "Verify and snapshot clean seed database" { & $BundledNode $SnapshotScript $TempInitDb $SeedDbTarget }
    foreach ($suffix in @("", "-wal", "-shm")) {
      $tmpFile = "$TempInitDb$suffix"
      if (Test-Path $tmpFile) {
        Remove-Item -Path $tmpFile -Force -ErrorAction SilentlyContinue
      }
    }
  }

  # 6. Install Electron and package Windows x64 target(s)
  Write-Host "[6/7] Installing Electron dependencies and packaging target: $Target ..."
  $BuildPortable  = ($Target -eq "portable" -or $Target -eq "both")
  $BuildInstaller = ($Target -eq "installer" -or $Target -eq "both")
  $prevCscDiscovery = $env:CSC_IDENTITY_AUTO_DISCOVERY
  $env:CSC_IDENTITY_AUTO_DISCOVERY = "false"
  Push-Location $DesktopDir
  try {
    if (
      -not (Test-Path "node_modules\electron\package.json") -or
      -not (Test-Path "node_modules\electron-builder\package.json")
    ) {
      Invoke-Checked "npm install (desktop Electron)" { & npm install --no-audit --no-fund --prefer-offline }
    }
    if ($BuildPortable) {
      Invoke-Checked "electron-builder win-x64 dir" { & npm run dist:win-dir }
    }
    if ($BuildInstaller) {
      Invoke-Checked "electron-builder win-x64 nsis installer" { & npm run dist:win-nsis }
    }
  } finally {
    Pop-Location
    if ($null -eq $prevCscDiscovery) {
      Remove-Item Env:CSC_IDENTITY_AUTO_DISCOVERY -ErrorAction SilentlyContinue
    } else {
      $env:CSC_IDENTITY_AUTO_DISCOVERY = $prevCscDiscovery
    }
  }

  # 7. Assemble final outputs
  Write-Host "[7/7] Assembling final Windows x64 outputs..."
  Write-Host ""
  Write-Host "BUILD COMPLETE!" -ForegroundColor Green

  if ($BuildPortable) {
    $UnpackedDir = Join-Path $BuildOut "win-unpacked"
    $BuiltExe    = Join-Path $UnpackedDir "US_PRINTINGS_ERP.exe"
    if (-not (Test-Path $BuiltExe)) {
      throw "Expected portable executable missing after packaging: $BuiltExe"
    }

    $VersionInfo = (Get-Item $BuiltExe).VersionInfo
    Write-Host "  EXE Metadata -> ProductName: $($VersionInfo.ProductName) | FileDescription: $($VersionInfo.FileDescription) | Version: $($VersionInfo.FileVersion)"

    if (Test-Path $PortableOut) {
      Remove-Item -Path $PortableOut -Recurse -Force
    }
    if (Test-Path $PortableZip) {
      Remove-Item -Path $PortableZip -Force
    }

    Copy-Item -Path $UnpackedDir -Destination $PortableOut -Recurse -Force
    Copy-Item -Path (Join-Path $DesktopDir "README.txt") -Destination (Join-Path $PortableOut "README.txt") -Force
    Copy-Item -Path (Join-Path $DesktopDir "Create Desktop Shortcut.bat") -Destination (Join-Path $PortableOut "Create Desktop Shortcut.bat") -Force

    $ZipItems = Get-ChildItem -Path $PortableOut -Force | Select-Object -ExpandProperty FullName
    $ZipDone = $false
    for ($ZipAttempt = 1; $ZipAttempt -le 3; $ZipAttempt++) {
      try {
        if (Test-Path $PortableZip) {
          Remove-Item -Path $PortableZip -Force -ErrorAction SilentlyContinue
        }
        Compress-Archive -Path $ZipItems -DestinationPath $PortableZip -CompressionLevel Optimal -Force
        $ZipDone = $true
        break
      } catch {
        if ($ZipAttempt -eq 3) { throw }
        Write-Host "  Retrying ZIP creation (attempt $($ZipAttempt + 1)/3) after transient file lock..." -ForegroundColor Yellow
        Start-Sleep -Seconds 2
      }
    }
    if (-not $ZipDone) {
      throw "Failed to create portable ZIP archive: $PortableZip"
    }

    Write-Host "  Portable folder : $PortableOut"
    Write-Host "  Executable      : $(Join-Path $PortableOut 'US_PRINTINGS_ERP.exe')"
    Write-Host "  Portable ZIP    : $PortableZip"
  }

  if ($BuildInstaller) {
    $SetupExes = @(Get-ChildItem -Path $BuildOut -Filter "*.exe" -File)
    if ($SetupExes.Count -eq 0) {
      throw "Expected NSIS Setup .exe missing after packaging in: $BuildOut"
    }
    if (Test-Path $InstallerOut) {
      Remove-Item -Path $InstallerOut -Recurse -Force
    }
    New-Item -ItemType Directory -Force -Path $InstallerOut | Out-Null
    foreach ($SetupExe in $SetupExes) {
      $DestExe = Join-Path $InstallerOut $SetupExe.Name
      Copy-Item -Path $SetupExe.FullName -Destination $DestExe -Force
      Write-Host "  Setup Installer : $DestExe"
    }
  }

  Write-Host ""
  Write-Host "IMPORTANT: Test the generated EXE on a clean Windows 10/11 PC without Node.js installed." -ForegroundColor Yellow
} finally {
  # Clean temporary extraction and staging folders safely (never touches database.db or final outputs)
  if (Test-Path $TempExtract) {
    Remove-Item -Path $TempExtract -Recurse -Force -ErrorAction SilentlyContinue
  }
  if (Test-Path $DownloadTmp) {
    Remove-Item -Path $DownloadTmp -Force -ErrorAction SilentlyContinue
  }
  if (Test-Path $StageDir) {
    Remove-Item -Path $StageDir -Recurse -Force -ErrorAction SilentlyContinue
  }
  if (Test-Path $BuildOut) {
    Remove-Item -Path $BuildOut -Recurse -Force -ErrorAction SilentlyContinue
  }
}
