# Install one immutable version for the approved Windows principal only.
# No changes to the existing Docker service, snapshot ACL, or other users.
#Requires -Version 7.0
[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidatePattern('^S-1-5-[0-9-]+$')][string]$ApprovedSid,
    [Parameter(Mandatory)][ValidatePattern('^[a-f0-9]{64}$')][string]$ContainerId,
    [Parameter(Mandatory)][ValidatePattern('^sha256:[a-f0-9]{64}$')][string]$ImageId,
    [Parameter(Mandatory)][ValidatePattern('^[a-f0-9]{64}$')][string]$MountHash,
    [Parameter(Mandatory)][ValidatePattern('^[a-z0-9][a-z0-9-]{0,48}$')][string]$Release
)
$ErrorActionPreference = 'Stop'
$identity = [System.Security.Principal.WindowsIdentity]::GetCurrent().User
if ($identity.Value -cne $ApprovedSid) { throw 'Account is not approved' }
$base = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'Infomat/CodeMap'
$security = Get-Acl -LiteralPath $base
if (!$security.AreAccessRulesProtected -or $security.GetOwner([System.Security.Principal.SecurityIdentifier]) -ne $identity) {
    throw 'An owner-controlled deployment directory is required'
}
foreach ($rule in $security.GetAccessRules($true,$true,[System.Security.Principal.SecurityIdentifier])) {
    if ($rule.AccessControlType -ne 'Allow' -or $rule.IdentityReference.Value -notin @($ApprovedSid,'S-1-5-18')) {
        throw 'Unexpected deployment directory permissions'
    }
}
$target = Join-Path $base $Release
if (Test-Path -LiteralPath $target) { throw 'Release already exists' }
$portal = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$node = (Get-Command node.exe -CommandType Application | Select-Object -First 1).Source
$playwright = (Resolve-Path -LiteralPath (Join-Path ([Environment]::GetFolderPath('ApplicationData')) 'npm/node_modules/@playwright/cli/node_modules/playwright')).Path
$runtime = (New-Item -ItemType Directory -Path (Join-Path $target 'runtime')).FullName
foreach ($file in @('ingress.mjs','private-transport.mjs','app-assets.mjs','map-links.mjs','lan-entry.mjs','portal-session.mjs','shared-kernel.mjs','scripts/prepare-code-map-socket.mjs','scripts/code-map-local/gateway.mjs')) {
    Copy-Item -LiteralPath (Join-Path $portal $file) -Destination $runtime
}
foreach ($file in @('open.mjs','check-access.ps1')) {
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot $file) -Destination $target
}
$policy = [ordered]@{sid=$ApprovedSid; image=$ImageId; source=$ContainerId; mountHash=$MountHash; playwright=$playwright}
$policy | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $runtime 'policy.json') -Encoding utf8
$launch = @(
    '@echo off'
    'setlocal'
    'set "NODE_OPTIONS="'
    'set "NODE_PATH="'
    'set "NODE_EXTRA_CA_CERTS="'
    ('"' + $node + '" "%~dp0open.mjs" %*')
    'exit /b %errorlevel%'
)
$command = Join-Path $target 'Open-CodeMap.cmd'
$launch | Set-Content -LiteralPath $command -Encoding utf8
& $command --verify
if ($LASTEXITCODE -ne 0) { throw 'Verification failed. Keep the active shortcut unchanged.' }
Write-Output $command
