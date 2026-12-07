# Build Chat for Windows and install it for the current user, with a Start
# menu shortcut. Run from the repository: .\scripts\install-windows.ps1
#
# Needs: Rust (rustup, MSVC toolchain), Git, and Visual Studio Build Tools with
# "Desktop development with C++" (the C compiler and the Windows SDK, whose
# fxc.exe compiles GPUI's shaders). Agents also need Node.js for npx.
$ErrorActionPreference = "Stop"
Set-Location (Split-Path -Parent $PSScriptRoot)

function Need($command, $hint) {
    if (-not (Get-Command $command -ErrorAction SilentlyContinue)) {
        Write-Error "$command isn't on PATH. $hint"
    }
}
Need cargo "Install Rust from https://rustup.rs (the default MSVC toolchain)."
Need git "Install Git from https://git-scm.com/download/win."
if (-not (Get-Command npx -ErrorAction SilentlyContinue)) {
    Write-Warning "npx isn't on PATH: Chat starts agents with it. Install Node.js from https://nodejs.org."
}

cargo build --release
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

$dir = if ($env:CHAT_INSTALL_DIR) { $env:CHAT_INSTALL_DIR } else { Join-Path $env:LOCALAPPDATA "Programs\Chat" }
New-Item -ItemType Directory -Force -Path $dir | Out-Null
Get-Process chat -ErrorAction SilentlyContinue | Where-Object { $_.Path -like "$dir*" } | Stop-Process
Copy-Item -Force "target\release\chat.exe" (Join-Path $dir "chat.exe")

$shortcut = Join-Path ([Environment]::GetFolderPath("Programs")) "Chat.lnk"
$link = (New-Object -ComObject WScript.Shell).CreateShortcut($shortcut)
$link.TargetPath = Join-Path $dir "chat.exe"
$link.WorkingDirectory = $env:USERPROFILE
$link.Save()

Write-Host "Installed to $dir. Start it from the Start menu: Chat."
