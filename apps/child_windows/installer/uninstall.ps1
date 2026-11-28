# Removes the agent (elevated). The guardian will see the computer go offline.
$ErrorActionPreference = 'Continue'
$svc = 'ParentalPlatformAgent'
Stop-Service $svc -Force; sc.exe delete $svc | Out-Null
Get-Process PPAgent -ErrorAction SilentlyContinue | Stop-Process -Force
# Remove the managed hosts block (user entries are kept).
$hosts = "$env:SystemRoot\System32\drivers\etc\hosts"
$text = Get-Content $hosts -Raw
$text = [regex]::Replace($text, '(?s)# BEGIN parental-platform.*?# END parental-platform\r?\n?', '')
Set-Content $hosts $text -NoNewline; ipconfig /flushdns | Out-Null
Remove-Item -Recurse -Force (Join-Path $env:ProgramFiles 'ParentalPlatform'), (Join-Path $env:ProgramData 'ParentalPlatform')
Write-Host 'Removido.'
