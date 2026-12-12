<#
.SYNOPSIS
按零件编号查询三域记录，或核对指定勤哲合格证的客户端导出。
.DESCRIPTION
复用 order-reconciliation-service/bridge.ps1 已配置的业务查询身份和固定来源。
用友范围为 333 账套 UFDATA_333_2025，KFU 使用 KFU8QZ，勤哲使用 CXSYSYS。
Windows ODBC 对已核对的固定来源使用加密连接，逐连接信任服务器证书，并以只读意向查询。
默认执行一次查询。-Desk 启动仅供本机当前 Windows 账号访问的正式只读工作台。
.PARAMETER Part
完整的勤哲零件编号，格式为大写 SC 加数字。
.PARAMETER CertificateInstance
与导出目录一同提供时，仅连接勤哲，核对这张证的数据库现值和客户端导出图片。
.PARAMETER ExportDirectory
本次客户端导出的 PNG 所在的本机绝对目录。
.PARAMETER AllowPartSelection
在只读页面上允许输入其他完整 SC 编号。-Part 指定页面初次打开时查询的零件。
.EXAMPLE
.\lookup-existing-readonly.ps1 -Part SC90000000012
#>
[CmdletBinding(DefaultParameterSetName = 'PartLookup')]
param(
    [Parameter(Mandatory = $true, Position = 0, ParameterSetName = 'PartLookup')]
    [Parameter(Mandatory = $true, Position = 0, ParameterSetName = 'Certificate')]
    [Parameter(Mandatory = $true, Position = 0, ParameterSetName = 'Desk')]
    [ValidatePattern('\A(?-i:SC)[0-9]{1,126}\z')]
    [string]$Part,
    [Parameter(Mandatory = $true, ParameterSetName = 'Certificate')]
    [ValidatePattern('\Arc[0-9]{1,64}\z')]
    [string]$CertificateInstance,
    [Parameter(Mandatory = $true, ParameterSetName = 'Certificate')]
    [string]$ExportDirectory,
    [Parameter(Mandatory = $true, ParameterSetName = 'Desk')]
    [switch]$Desk,
    [Parameter(ParameterSetName = 'Desk')]
    [switch]$AllowPartSelection,
    [Parameter(ParameterSetName = 'Desk')]
    [ValidateRange(1,65535)]
    [int]$Port = 17324
)

$ErrorActionPreference = 'Stop'
$singleCertificate = $PSCmdlet.ParameterSetName -eq 'Certificate'
$scriptName = 'lookup-part.mjs'
$queryArguments = $Part
if ($Desk) {
    $scriptName = 'start-lookup-desk.mjs'
    $queryArguments = "$Part $Port"
    if ($AllowPartSelection) { $queryArguments += ' --allow-part-selection' }
} elseif ($singleCertificate) {
    $scriptName = 'check-current-certificate-export.mjs'
    $directory = $ExportDirectory.TrimEnd('\','/')
    if ($directory -notmatch '\A[A-Za-z]:[\\/][^:"\x00-\x1f]+\z' -or
        $directory -match '(?:\A|[\\/])\.\.(?:[\\/]|\z)' -or
        [IO.Path]::GetPathRoot($directory) -eq $directory) {
        throw '请指定本次导出图片所在的本机绝对目录。'
    }
    # Quotes are excluded above; removing trailing separators preserves the closing quote on Windows.
    $queryArguments = $Part + ' ' + $CertificateInstance + ' "' + $directory + '"'
}
$clientScript = Join-Path $PSScriptRoot $scriptName
if (-not (Test-Path -LiteralPath $clientScript -PathType Leaf)) {
    throw "缺少本机查询程序 $scriptName。"
}
$node = Get-Command 'node.exe' -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
if (-not $node) { throw '未找到 Node.js，请核对本服务的运行环境。' }

function Read-FactorySetting([string]$Name, [EnvironmentVariableTarget]$Scope) {
    $value = [Environment]::GetEnvironmentVariable($Name, $Scope)
    if ([string]::IsNullOrEmpty($value)) { throw "缺少既有业务查询配置 $Name（$Scope）。" }
    return $value
}

$mesServer = Read-FactorySetting 'CESOFT_DB_SERVER' 'Machine'
$mesDatabase = Read-FactorySetting 'CESOFT_DB_DATABASE' 'Machine'
if ($mesDatabase -cne 'CXSYSYS') { throw '勤哲数据库与既有只读查询来源不符。' }
# node-mssql accepts server\instance directly and takes an explicit TCP port separately.
$mesPort = 1433
if ($mesServer -cmatch '\A192\.0\.2\.20,([0-9]{1,5})\z') {
    $mesPort = [int]$Matches[1]
    if ($mesPort -lt 1 -or $mesPort -gt 65535) { throw '勤哲已配置的 SQL Server 端口无效。' }
    $mesServer = '192.0.2.20'
} elseif ($mesServer -cnotmatch '\A192\.0\.2\.20(?:\\[\p{L}\p{Nd}_$-]+)?\z') {
    throw '勤哲 SQL Server 目标与既有来源不符，或未能分辨配置的实例名和端口。'
}

$launch = [Diagnostics.ProcessStartInfo]::new()
$launch.UseShellExecute = $false
$launch.FileName = $node.Source
$launch.WorkingDirectory = $PSScriptRoot
$launch.Arguments = $scriptName + ' ' + $queryArguments
# Start with a clean environment so inherited Node options and service write/TLS flags cannot override this entry point.
$launch.EnvironmentVariables.Clear()
foreach ($name in @('SystemRoot','SystemDrive','TEMP','TMP','USERPROFILE','LOCALAPPDATA')) {
    $value = [Environment]::GetEnvironmentVariable($name, 'Process')
    if (-not [string]::IsNullOrEmpty($value)) { $launch.EnvironmentVariables[$name] = $value }
}
$launch.EnvironmentVariables['QUALITY_SYNC_MODE'] = 'sqlserver'
$launch.EnvironmentVariables['QUALITY_SYNC_SQL_DRIVER'] = 'windows-odbc'
$launch.EnvironmentVariables['QUALITY_SYNC_WRITE_ENABLED'] = 'false'

function Set-ChildConnection([string]$Domain, [string]$Server, [int]$Port, [string]$Database, [string]$UserName, [string]$Password) {
    $prefix = 'QUALITY_SYNC_' + $Domain + '_'
    $launch.EnvironmentVariables[$prefix + 'SERVER'] = $Server
    $launch.EnvironmentVariables[$prefix + 'PORT'] = [string]$Port
    $launch.EnvironmentVariables[$prefix + 'DATABASE'] = $Database
    $launch.EnvironmentVariables[$prefix + 'USER'] = $UserName
    $launch.EnvironmentVariables[$prefix + 'PASSWORD'] = $Password
    # The fixed factory endpoints use the same per-connection certificate policy in bridge.ps1.
    $launch.EnvironmentVariables[$prefix + 'TRUST_SERVER_CERTIFICATE'] = 'true'
}

$child = $null
try {
    if (-not $singleCertificate) {
        $accountServer = Read-FactorySetting 'SQLSERVER_HOST' 'User'
        if ($accountServer -cne '192.0.2.10') { throw '用友和 KFU 的已配置目标与既有只读查询来源不符。' }
        $accountPassword = Read-FactorySetting 'SQLSERVER_PASSWORD' 'User'
        Set-ChildConnection 'U8' $accountServer 1433 'UFDATA_333_2025' 'va2' $accountPassword
        Set-ChildConnection 'KFU' $accountServer 1433 'KFU8QZ' 'va2' $accountPassword
    }
    $mesUser = Read-FactorySetting 'CESOFT_DB_USERNAME' 'Machine'
    $mesPassword = Read-FactorySetting 'CESOFT_DB_PASSWORD' 'Machine'
    Set-ChildConnection 'QINZHE' $mesServer $mesPort $mesDatabase $mesUser $mesPassword
    $child = [Diagnostics.Process]::Start($launch)
    $child.WaitForExit()
    $code = $child.ExitCode
} finally {
    $launch.EnvironmentVariables.Clear()
    if ($null -ne $child) { $child.Dispose() }
}
exit $code
