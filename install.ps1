$ErrorActionPreference = "Stop"

$PluginName = "antigravity-project-sidebar"
$Repo = "xiguaooo/antigravity-project-sidebar"
$TargetDir = Join-Path $env:USERPROFILE ".gemini\config\plugins\$PluginName"
$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path

Write-Host "Installing $PluginName -> $TargetDir" -ForegroundColor Cyan

if ((Test-Path (Join-Path $ScriptDir "plugin.json")) -and (Test-Path (Join-Path $ScriptDir "client")) -and (Test-Path (Join-Path $ScriptDir "sidecars"))) {
    New-Item -ItemType Directory -Force -Path $TargetDir | Out-Null
    foreach ($item in @("plugin.json", "package.json", "README.md", "LICENSE", "assets", "client", "sidecars")) {
        $src = Join-Path $ScriptDir $item
        $dst = Join-Path $TargetDir $item
        if (Test-Path $src) {
            if (Test-Path $dst) { Remove-Item -Recurse -Force $dst }
            Copy-Item -Recurse -Force $src $dst
        }
    }
} else {
    $TmpDir = Join-Path ([System.IO.Path]::GetTempPath()) ("ag-ps-" + [System.Guid]::NewGuid().ToString("N"))
    New-Item -ItemType Directory -Force -Path $TmpDir | Out-Null
    try {
        $ZipPath = Join-Path $TmpDir "plugin.zip"
        $Downloaded = $false
        if (Get-Command gh -ErrorAction SilentlyContinue) {
            try {
                gh release download -R $Repo -p "*.zip" -D $TmpDir | Out-Null
                $Found = Get-ChildItem -Path $TmpDir -Filter "*.zip" | Select-Object -First 1
                if ($Found) {
                    $ZipPath = $Found.FullName
                    $Downloaded = $true
                }
            } catch {}
        }
        if (-not $Downloaded) {
            $Url = "https://github.com/$Repo/releases/latest/download/$PluginName-v1.0.0.zip"
            Invoke-WebRequest -Uri $Url -OutFile $ZipPath
        }
        $ExtractDir = Join-Path $TmpDir "unzipped"
        Expand-Archive -Path $ZipPath -DestinationPath $ExtractDir -Force
        $Manifest = Get-ChildItem -Path $ExtractDir -Filter "plugin.json" -Recurse | Select-Object -First 1
        if (-not $Manifest) { throw "plugin.json not found in archive." }
        $SrcDir = $Manifest.DirectoryName
        New-Item -ItemType Directory -Force -Path $TargetDir | Out-Null
        Copy-Item -Recurse -Force (Join-Path $SrcDir "*") $TargetDir
    } finally {
        if (Test-Path $TmpDir) { Remove-Item -Recurse -Force $TmpDir }
    }
}

Write-Host ""
Write-Host "Installed $PluginName successfully!" -ForegroundColor Green
Write-Host "Path: $TargetDir"
Write-Host "Please enable 'Project Sidebar' in Antigravity Plugins and restart Antigravity."
