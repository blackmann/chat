# Build Chat for Windows and install it for the current user, with a Start
# menu shortcut. Run from anywhere: .\scripts\install-windows.ps1
#
#   -Restart   Quit the installed Chat and start the new build. Leave it off
#              when running this from inside Chat: it would close the window
#              doing the install. Without it, a running Chat keeps going and
#              the update takes effect the next time Chat starts.
#   -SkipBuild Install target\release\chat.exe as it is.
#
# Needs: Rust (rustup, MSVC toolchain), Git, and Visual Studio Build Tools with
# "Desktop development with C++" (the C compiler and the Windows SDK, whose
# fxc.exe compiles GPUI's shaders). Agents also need Node.js for npx.
# CHAT_INSTALL_DIR overrides where it goes (default %LOCALAPPDATA%\Programs\Chat).
param(
    [switch]$Restart,
    [switch]$SkipBuild
)
$ErrorActionPreference = "Stop"
Set-Location (Split-Path -Parent $PSScriptRoot)

function Need($command, $hint) {
    if (-not (Get-Command $command -ErrorAction SilentlyContinue)) {
        Write-Error "$command isn't on PATH. $hint"
    }
}

if (-not $SkipBuild) {
    Need cargo "Install Rust from https://rustup.rs (the default MSVC toolchain)."
    Need git "Install Git from https://git-scm.com/download/win."
    $vswhere = Join-Path ${env:ProgramFiles(x86)} "Microsoft Visual Studio\Installer\vswhere.exe"
    if ((Test-Path $vswhere) -and -not (& $vswhere -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath)) {
        Write-Error "Visual Studio Build Tools has no C++ tools. Add the ""Desktop development with C++"" workload in the Visual Studio Installer."
    }
    Write-Host "Building Chat (release)..."
    cargo build --release
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}
if (-not (Get-Command npx -ErrorAction SilentlyContinue)) {
    Write-Warning "npx isn't on PATH: Chat starts agents with it. Install Node.js from https://nodejs.org."
}

$built = Resolve-Path "target\release\chat.exe"
$dir = if ($env:CHAT_INSTALL_DIR) { $env:CHAT_INSTALL_DIR } else { Join-Path $env:LOCALAPPDATA "Programs\Chat" }
$exe = Join-Path $dir "chat.exe"
New-Item -ItemType Directory -Force -Path $dir | Out-Null

$running = @(Get-Process chat -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $exe })
if ($Restart -and $running) {
    Write-Host "Quitting Chat..."
    $running | Stop-Process -Force
    $running | Wait-Process -Timeout 15 -ErrorAction SilentlyContinue
    $running = @()
}

# Earlier builds set aside while they were running: gone once nothing uses them.
Get-ChildItem $dir -Filter "chat.old-*.exe" -ErrorAction SilentlyContinue | ForEach-Object {
    try { Remove-Item $_.FullName -Force -ErrorAction Stop } catch {}
}
# A running exe can't be overwritten but can be renamed: set it aside, so a
# Chat that's open keeps running and the next start gets the new build.
if (Test-Path $exe) {
    Rename-Item $exe "chat.old-$(Get-Date -Format yyyyMMdd-HHmmss).exe"
}
Copy-Item -Force $built $exe

$shortcut = Join-Path ([Environment]::GetFolderPath("Programs")) "Chat.lnk"
$link = (New-Object -ComObject WScript.Shell).CreateShortcut($shortcut)
$link.TargetPath = $exe
$link.WorkingDirectory = $env:USERPROFILE
$link.IconLocation = "$exe,0"
$link.Save()
# Explorer caches icons by path; have it pick up the new one.
ie4uinit.exe -show 2>$null

Write-Host "Installed to $dir."
if ($running) {
    Write-Host "Chat is open: quit it and start it again from the Start menu to use the new build."
} elseif ($Restart) {
    Start-Process $exe -WorkingDirectory $env:USERPROFILE
    Write-Host "Started Chat."
} else {
    Write-Host "Start it from the Start menu: Chat."
}
