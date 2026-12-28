param(
    [switch]$SkipFrontend,
    [switch]$SkipInstaller
)

$ErrorActionPreference = "Stop"
$Root = Resolve-Path (Join-Path $PSScriptRoot "..")
Set-Location $Root

$Python = Join-Path $Root ".venv\Scripts\python.exe"
if (-not (Test-Path $Python)) {
    throw "仮想環境が見つかりません: $Python"
}

if (-not $SkipFrontend) {
    if (Get-Command npm -ErrorAction SilentlyContinue) {
        Write-Host "[1/3] フロントエンドをビルドしています..." -ForegroundColor Cyan
        Push-Location (Join-Path $Root "frontend")
        try {
            npm run build
            if ($LASTEXITCODE -ne 0) { throw "frontend build failed" }
        } finally {
            Pop-Location
        }
    } else {
        Write-Warning "npm が見つからないため、既存の frontend/dist をそのまま使用します。"
    }
}

Write-Host "[2/3] PyInstaller でパッケージをビルドしています..." -ForegroundColor Cyan
& $Python -m PyInstaller --noconfirm --clean (Join-Path $Root "Sight-Correction.spec")
if ($LASTEXITCODE -ne 0) { throw "PyInstaller build failed" }

Write-Host "ビルド完了: $(Join-Path $Root 'dist\Sight-Correction')" -ForegroundColor Green

if (-not $SkipInstaller) {
    $IsccCandidates = @(
        (Get-Command iscc -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Source -ErrorAction SilentlyContinue),
        "$env:LOCALAPPDATA\Programs\Inno Setup 7\ISCC.exe",
        "C:\Program Files (x86)\Inno Setup 7\ISCC.exe",
        "C:\Program Files\Inno Setup 7\ISCC.exe",
        "$env:LOCALAPPDATA\Programs\Inno Setup 6\ISCC.exe",
        "C:\Program Files (x86)\Inno Setup 6\ISCC.exe",
        "C:\Program Files\Inno Setup 6\ISCC.exe"
    ) | Where-Object { $_ -and (Test-Path $_) }

    $Iscc = $IsccCandidates | Select-Object -First 1
    if ($Iscc) {
        Write-Host "[3/3] Inno Setup でインストーラーを作成しています..." -ForegroundColor Cyan
        & $Iscc (Join-Path $Root "installer.iss")
        if ($LASTEXITCODE -ne 0) { throw "Inno Setup build failed" }
        Write-Host "インストーラー作成完了: $(Join-Path $Root 'installer_dist\Sight-Correction-Setup.exe')" -ForegroundColor Green
    } else {
        Write-Warning "Inno Setup (ISCC.exe) が見つからないため、Setup.exe の生成はスキップしました。"
        Write-Host "Inno Setup 6 をインストール後、次を実行してください:" -ForegroundColor Yellow
        Write-Host '  & "C:\Program Files (x86)\Inno Setup 6\ISCC.exe" .\installer.iss' -ForegroundColor Yellow
    }
}
