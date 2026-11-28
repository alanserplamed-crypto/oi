# parental-platform — Windows supervised agent installer.
# Run from an ELEVATED PowerShell in the folder containing PPService.exe and PPAgent.exe:
#   powershell -ExecutionPolicy Bypass -File .\install.ps1 [-Server https://seu-servidor] [-Code ABCD-EFGH]
# The supervised child should use a STANDARD (non-administrator) Windows account,
# otherwise they can stop the service. This is documented, not hidden.
param([string]$Server, [string]$Code)
$ErrorActionPreference = 'Stop'

$principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { throw 'Execute como Administrador.' }

$dest = Join-Path $env:ProgramFiles 'ParentalPlatform'
$svc = 'ParentalPlatformAgent'
if (Get-Service $svc -ErrorAction SilentlyContinue) { Stop-Service $svc -Force -ErrorAction SilentlyContinue; Get-Process PPAgent -ErrorAction SilentlyContinue | Stop-Process -Force }
New-Item -ItemType Directory -Force -Path $dest | Out-Null
Copy-Item -Force (Join-Path $PSScriptRoot 'PPService.exe'), (Join-Path $PSScriptRoot 'PPAgent.exe') $dest

if (-not (Get-Service $svc -ErrorAction SilentlyContinue)) {
  New-Service -Name $svc -BinaryPathName "`"$dest\PPService.exe`"" -DisplayName 'parental-platform (supervisão parental)' `
    -Description 'Aplica as regras de controle parental definidas pelos responsáveis. Visível na área de notificação.' -StartupType Automatic | Out-Null
}
# Restart automatically if the service crashes or is killed.
sc.exe failure $svc reset= 86400 actions= restart/5000/restart/5000/restart/30000 | Out-Null

if ($Server -and $Code) {
  & "$dest\PPService.exe" pair $Server $Code
  if ($LASTEXITCODE -ne 0) { Write-Warning 'Vinculação falhou; é possível vincular depois pelo ícone na área de notificação.' }
}
Start-Service $svc
Write-Host "Instalado em $dest. O ícone de escudo aparecerá na área de notificação em até 10 segundos."
