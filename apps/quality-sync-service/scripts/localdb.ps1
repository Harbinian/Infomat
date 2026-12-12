param([ValidateSet('Start','Test','Prepare')][string]$Action='Start')
$ErrorActionPreference='Stop'
Set-Location (Split-Path -Parent $PSScriptRoot)
$instance='QualitySyncLabLocalDb'
$dir=Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'Infomat/quality-sync-localdb'
[void][IO.Directory]::CreateDirectory($dir)
$file=Join-Path $dir 'lab-account.xml'
$relay=Join-Path $PSScriptRoot 'localdb-relay.cjs'
SqlLocalDB info $instance 2>$null | Out-Null
if ($LASTEXITCODE -ne 0) {
    if (Test-Path -LiteralPath $file) {throw '专用 LocalDB 实例缺失，但测试凭据仍存在，请核对实例。'}
    SqlLocalDB create $instance -s | Out-Null
} else {
    SqlLocalDB start $instance | Out-Null
}
if ($LASTEXITCODE -ne 0) {throw '未能启动专用 LocalDB 实例。'}

# Only the dedicated instance receives the private login and test databases.
$admin=[System.Data.SqlClient.SqlConnection]::new("Server=(localdb)\$instance;Database=master;Integrated Security=true;Connect Timeout=5")
$admin.Open()
try {
    $cmd=$admin.CreateCommand()
    $cmd.CommandText="SELECT SUSER_ID(N'quality_sync_local_test')"
    $loginId=$cmd.ExecuteScalar()
    if (Test-Path -LiteralPath $file) {
        $credential=Import-Clixml -LiteralPath $file
        if ($credential.UserName -ne 'quality_sync_local_test' -or $loginId -is [DBNull]) {throw '测试凭据与专用实例不一致。'}
    } else {
        if ($loginId -isnot [DBNull]) {throw '专用测试登录已存在，缺少原测试凭据。'}
        $bytes=[byte[]]::new(32)
        [Security.Cryptography.RandomNumberGenerator]::Fill($bytes)
        $generated='Tq1!'+[Convert]::ToBase64String($bytes)
        $credential=[PSCredential]::new('quality_sync_local_test',(ConvertTo-SecureString $generated -AsPlainText -Force))
        $cmd.CommandText="CREATE LOGIN [quality_sync_local_test] WITH PASSWORD=N'"+$generated+"', CHECK_POLICY=OFF"
        [void]$cmd.ExecuteNonQuery()
        $credential | Export-Clixml -LiteralPath $file
    }
    foreach ($group in '', 'Joint', 'Desk') {
        foreach ($domain in 'U8', 'KFU', 'Qinzhe') {
            $db='QualitySyncTest_'+$group+$domain
            $cmd.CommandText="IF DB_ID(N'$db') IS NULL CREATE DATABASE [$db] COLLATE Chinese_PRC_CI_AS"
            [void]$cmd.ExecuteNonQuery()
            $cmd.CommandText="USE [$db]; IF USER_ID(N'quality_sync_local_test') IS NULL BEGIN CREATE USER [quality_sync_local_test] FOR LOGIN [quality_sync_local_test]; ALTER ROLE db_owner ADD MEMBER [quality_sync_local_test]; END; USE master"
            [void]$cmd.ExecuteNonQuery()
        }
    }
} finally {$admin.Dispose()}

# LocalDB provides a local named pipe. The deskside and test mssql driver use TCP.
$listener=@(Get-NetTCPConnection -State Listen -LocalPort 17323 -ErrorAction SilentlyContinue)
if ($listener.Count) {
    $owner=Get-CimInstance Win32_Process -Filter ("ProcessId="+$listener[0].OwningProcess)
    if ($listener.Count -ne 1 -or $listener[0].LocalAddress -ne '127.0.0.1' -or $owner.Name -ne 'node.exe' -or !$owner.CommandLine.Contains($relay)) {
        throw '本地 17323 由其他程序占用。'
    }
} else {
    Start-Process -FilePath node -ArgumentList ('"'+$relay+'"') -WindowStyle Hidden
}
$env:QUALITY_SYNC_TEST_SERVER='127.0.0.1'
$env:QUALITY_SYNC_TEST_PORT='17323'
$env:QUALITY_SYNC_TEST_USER=$credential.UserName
$env:QUALITY_SYNC_TEST_PASSWORD=$credential.GetNetworkCredential().Password
$env:QUALITY_SYNC_MODE='isolated'
$env:QUALITY_SYNC_WRITE_ENABLED='true'
$env:QUALITY_SYNC_PORT='17321'
$env:QUALITY_SYNC_DATA_DIR=Join-Path $dir 'desk-journal'
foreach ($domain in 'U8','KFU','Qinzhe') {
    $prefix='QUALITY_SYNC_'+$domain.ToUpperInvariant()+'_'
    foreach ($setting in @{SERVER='127.0.0.1';PORT='17323';DATABASE=('QualitySyncTest_Desk'+$domain);USER=$credential.UserName;PASSWORD=$env:QUALITY_SYNC_TEST_PASSWORD;TRUST_SERVER_CERTIFICATE='true'}.GetEnumerator()) {
        [Environment]::SetEnvironmentVariable($prefix+$setting.Key,$setting.Value,'Process')
    }
}
node scripts/prepare-isolated.mjs
if ($LASTEXITCODE -ne 0) {exit $LASTEXITCODE}
if ($Action -eq 'Start') {node server.mjs; exit $LASTEXITCODE}
if ($Action -eq 'Test') {node --test tests/*.test.mjs; exit $LASTEXITCODE}
