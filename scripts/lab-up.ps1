# Sobe o laboratório no Windows e expõe com HTTPS gratuito (Cloudflare Quick Tunnel).
# Requisitos: Docker Desktop  e  cloudflared  (winget install --id Cloudflare.cloudflared)
# Uso (PowerShell, na pasta do projeto):  powershell -ExecutionPolicy Bypass -File .\scripts\lab-up.ps1
$ErrorActionPreference = 'Stop'
Set-Location (Join-Path $PSScriptRoot '..')

function Rand([int]$n) { $b = New-Object byte[] $n; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b); [Convert]::ToBase64String($b) }
function Hex([int]$n) { $b = New-Object byte[] $n; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b); ($b | ForEach-Object { $_.ToString('x2') }) -join '' }

if (-not (Test-Path .env)) {
  $adminPass = Hex 8
  @"
POSTGRES_PASSWORD=$(Hex 24)
JWT_SECRET=$(Rand 48)
FILES_MASTER_KEY=$(Rand 32)
BOOTSTRAP_ADMIN_EMAIL=admin@lab.local
BOOTSTRAP_ADMIN_PASSWORD=$adminPass
TURN_SECRET=$(Hex 24)
TURN_URLS=
TRUST_PROXY=1
"@ | Set-Content -Encoding ascii .env
  Write-Host 'Criado .env com segredos aleatórios (guarde-o; não envie a ninguém).'
}

docker compose up -d --build
Write-Host -NoNewline 'Aguardando a API'
$ok = $false
for ($i = 0; $i -lt 60; $i++) { try { Invoke-RestMethod http://localhost:8080/health | Out-Null; $ok = $true; break } catch { Write-Host -NoNewline '.'; Start-Sleep 2 } }
Write-Host ''
if (-not $ok) { Write-Host 'API não respondeu — veja: docker compose logs api'; exit 1 }

$envs = Get-Content .env | ConvertFrom-StringData
Write-Host "Login do superadmin:  $($envs.BOOTSTRAP_ADMIN_EMAIL)  /  $($envs.BOOTSTRAP_ADMIN_PASSWORD)"
Write-Host 'Local: http://localhost:8080'
if (-not (Get-Command cloudflared -ErrorAction SilentlyContinue)) { Write-Host 'Instale o cloudflared:  winget install --id Cloudflare.cloudflared   e rode:  cloudflared tunnel --url http://localhost:8080'; exit 0 }
Write-Host 'Abrindo túnel HTTPS (a URL https://...trycloudflare.com aparece abaixo; Ctrl+C encerra)...'
cloudflared tunnel --url http://localhost:8080
