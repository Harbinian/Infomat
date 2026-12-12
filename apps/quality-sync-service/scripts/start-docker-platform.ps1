#Requires -Version 7
param([switch]$PrepareOnly, [switch]$ContainersOnly, [switch]$EnableWrites)
$ErrorActionPreference = 'Stop'
$private = Join-Path $env:LOCALAPPDATA 'Infomat/quality-platform/private'
$exportRoot = Join-Path $env:LOCALAPPDATA 'Infomat/quality-platform/exports'
$appRoot = Split-Path $PSScriptRoot -Parent
$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User
[void][IO.Directory]::CreateDirectory($private)
[void][IO.Directory]::CreateDirectory($exportRoot)
if ((Get-Item -LiteralPath $private).Attributes.HasFlag([IO.FileAttributes]::ReparsePoint)) { throw '中台凭据目录不能是重解析点。' }
if ((Get-Item -LiteralPath $exportRoot).Attributes.HasFlag([IO.FileAttributes]::ReparsePoint)) { throw '合格证导出目录不能是重解析点。' }
$acl = [Security.AccessControl.DirectorySecurity]::new()
$acl.SetAccessRuleProtection($true,$false)
foreach ($identity in @($sid,[Security.Principal.SecurityIdentifier]::new('S-1-5-18'))) {
    $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($identity,'FullControl','ContainerInherit,ObjectInherit','None','Allow'))
}
$directory = [IO.DirectoryInfo]::new($private)
$access = [Security.AccessControl.AccessControlSections]::Access
$current = [IO.FileSystemAclExtensions]::GetAccessControl($directory,$access)
if ($current.GetSecurityDescriptorSddlForm($access) -cne $acl.GetSecurityDescriptorSddlForm($access)) {
    [IO.FileSystemAclExtensions]::SetAccessControl($directory,$acl)
}
$encoding = [Text.UTF8Encoding]::new($false)
$dataVolume = docker volume ls --filter 'name=^infomat-quality-platform_platform_data$' --format '{{.Name}}'
if ($LASTEXITCODE) { throw '无法确认 Docker 专用数据卷。' }
foreach ($name in @('mysql-root','mysql-password','gateway-token')) {
    $path = Join-Path $private $name
    if (-not [IO.File]::Exists($path)) {
        if ($dataVolume -and $name -ne 'gateway-token') { throw '已有中台数据卷，请先恢复该卷的原 MySQL 凭据。' }
        $bytes = [Security.Cryptography.RandomNumberGenerator]::GetBytes(32)
        [IO.File]::WriteAllText($path,[Convert]::ToHexString($bytes).ToLowerInvariant(),$encoding)
    }
}
function Read-Setting([string]$Name, [EnvironmentVariableTarget]$Scope) {
    $value = [Environment]::GetEnvironmentVariable($Name,$Scope)
    if ([string]::IsNullOrEmpty($value)) { throw "缺少现场配置 $Name。" }
    return $value
}
if ((Read-Setting SQLSERVER_HOST User) -cne '192.0.2.10' -or (Read-Setting CESOFT_DB_DATABASE Machine) -cne 'CXSYSYS') { throw '数据源目标与现有查询入口不符。' }
$mesHost = Read-Setting CESOFT_DB_SERVER Machine
$mesPort = 1433
if ($mesHost -cmatch '\A192\.0\.2\.20,([0-9]{1,5})\z') {
    $mesPort = [int]$Matches[1]
    if ($mesPort -notin 1..65535) { throw '勤哲端口无效。' }
    $mesHost = '192.0.2.20'
} elseif ($mesHost -cnotmatch '\A192\.0\.2\.20(?:\\[\p{L}\p{Nd}_$-]+)?\z') { throw '勤哲数据源与现有入口不符。' }
$settings = @{mesServer=$mesHost; mesPort=$mesPort; actor=$sid.Value}
[IO.File]::WriteAllText((Join-Path $private 'source-settings.json'),($settings | ConvertTo-Json -Compress),$encoding)
if ($PrepareOnly) { return }
$env:QUALITY_PLATFORM_PRIVATE_DIR = $private
$env:QUALITY_PLATFORM_EXPORT_DIR = $exportRoot
$env:QUALITY_PLATFORM_WRITE_ENABLED = ([bool]$EnableWrites).ToString().ToLowerInvariant()
docker compose --project-directory $appRoot up -d --build --wait --wait-timeout 180
if ($LASTEXITCODE) { throw 'Docker 中台未通过健康检查，请核对本中台容器状态。' }
if ($ContainersOnly) { return }
$entry = 'http://127.0.0.1:3009'
$listener = Get-NetTCPConnection -LocalAddress '127.0.0.1' -LocalPort 3009 -State Listen -ErrorAction SilentlyContinue
if ($listener) {
    try { $state = Invoke-RestMethod "$entry/api/status" -TimeoutSec 12 } catch { $state = $null }
    if ($state.authRequired -ne $true -or $state.authenticated -ne $false) { throw '3009 已有其他入口，请先核对并停止对应服务。' }
} else {
    $node = (Get-Command node.exe -CommandType Application | Select-Object -First 1).Source
    Start-Process -FilePath $node -ArgumentList 'scripts/platform-gateway.mjs' -WorkingDirectory $appRoot -WindowStyle Hidden
}
$ready = $false
for ($attempt = 0; $attempt -lt 12; $attempt++) {
    try {
        $state = Invoke-RestMethod "$entry/api/status" -TimeoutSec 6
        $health = Invoke-RestMethod "$entry/api/health" -TimeoutSec 6
        $ready = $state.authRequired -eq $true -and $state.authenticated -eq $false -and $health.ready -eq $true -and $health.engine -eq 'mysql'
    } catch { }
    if ($ready) { break }
    Start-Sleep -Milliseconds 500
}
if (-not $ready) { throw 'Windows 账号入口未通过中台状态与 MySQL 回读检查。' }
Write-Output "中台业务账号登录入口 $entry/"
