param([switch]$Desktop)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$exe = Join-Path $root 'dist\SpaceExplorer.exe'
$icon = Join-Path $root 'web\assets\icon.ico'
$ws = New-Object -ComObject WScript.Shell

function New-SpaceShortcut([string]$Path) {
    $sc = $ws.CreateShortcut($Path)
    if (Test-Path $exe) {
        $sc.TargetPath = $exe
        $sc.Arguments = ''
        $sc.WorkingDirectory = Split-Path -Parent $exe
    } else {
        $pyw = Get-Command pythonw.exe -ErrorAction SilentlyContinue
        if ($null -eq $pyw) { $pyw = Get-Command python.exe -ErrorAction Stop }
        $sc.TargetPath = $pyw.Source
        $sc.Arguments = '"' + (Join-Path $root 'app.py') + '"'
        $sc.WorkingDirectory = $root
    }
    if (Test-Path $icon) { $sc.IconLocation = $icon + ',0' }
    $sc.Description = 'Space Explorer — 3D-проводник по файлам'
    $sc.Save()
}

$projectLink = Join-Path $root 'Space Explorer.lnk'
New-SpaceShortcut $projectLink
Write-Host "Shortcut created: $projectLink"

if ($Desktop) {
    $deskPath = [Environment]::GetFolderPath('Desktop')
    $deskLink = Join-Path $deskPath 'Space Explorer.lnk'
    New-SpaceShortcut $deskLink
    Write-Host "Desktop shortcut created: $deskLink"
}
