param (
    [Parameter(Mandatory)]
    [string]$Source
)
$ErrorActionPreference='Stop'
$container='infomat-approved-review-archive-mysql'
$role='infomat-approved-review-archive'
$dataVolume='infomat-approved-review-archive-data'
$credentialVolume='infomat-approved-review-archive-credentials'
$schema=(Resolve-Path -LiteralPath (Join-Path $PSScriptRoot 'approved-review-archive.sql')).Path
$identityScript='import { realpath, stat } from "node:fs/promises"; import { createHash } from "node:crypto"; const root=await realpath(process.argv[1]); if (!(await stat(root)).isDirectory()) throw Error("Expected a source directory"); console.log(createHash("sha256").update(process.platform==="win32"?root.toLowerCase():root).digest("hex"));'
$sourceKey=node --input-type=module -e $identityScript $Source
if($LASTEXITCODE -ne 0 -or $sourceKey -notmatch '^[0-9a-f]{64}$'){throw '无法定位第19周原件目录。'}

function Invoke-ArchiveDocker {
    & docker @args
    if($LASTEXITCODE -ne 0){throw "成果库 Docker 操作失败（$($args[0])）。"}
}

$labelFormat='{{index .Labels "infomat.role"}} {{index .Labels "infomat.archive.source"}}'
$expected="$role $sourceKey"
$containerInfo=docker container inspect $container --format '{{index .Config.Labels "infomat.role"}} {{index .Config.Labels "infomat.archive.source"}} {{.HostConfig.NetworkMode}} {{.State.Running}}' 2>$null
$containerExists=$LASTEXITCODE -eq 0
if($containerExists -and $containerInfo -notin @("$expected none true","$expected none false")){
    throw '同名容器的用途、源目录或网络与独立成果库不符。'
}

$credentialInfo=docker volume inspect $credentialVolume --format $labelFormat 2>$null
$credentialsExist=$LASTEXITCODE -eq 0
$dataInfo=docker volume inspect $dataVolume --format $labelFormat 2>$null
$dataExists=$LASTEXITCODE -eq 0
if(($credentialsExist -and $credentialInfo -cne $expected) -or ($dataExists -and $dataInfo -cne $expected)){
    throw '同名数据卷的用途或源目录与独立成果库不符。'
}
if(!$credentialsExist -and ($dataExists -or $containerExists)){
    throw '现有成果库缺少原凭据卷，请先核对恢复材料。'
}

Invoke-ArchiveDocker image inspect mysql:8.4 --format '{{.Id}}' | Out-Null
if(!$credentialsExist){
    Invoke-ArchiveDocker volume create --label "infomat.role=$role" --label "infomat.archive.source=$sourceKey" $credentialVolume | Out-Null
}
if(!$dataExists){
    $initializeCredentials=@'
set -eu
umask 077
if [ -s /run/secrets/root-password ] && [ -s /run/secrets/client.cnf ]; then exit 0; fi
test ! -e /run/secrets/root-password && test ! -e /run/secrets/client.cnf
archive_password=$(od -An -N 32 -tx1 /dev/urandom | tr -d ' \n')
test "$(printf '%s' "$archive_password" | wc -c)" -eq 64
printf '%s' "$archive_password" > /run/secrets/root-password
printf '[client]\nuser=root\npassword=%s\n' "$archive_password" > /run/secrets/client.cnf
'@
    Invoke-ArchiveDocker run --rm --pull never --network none --entrypoint sh --mount "type=volume,source=$credentialVolume,target=/run/secrets" mysql:8.4 -c $initializeCredentials
    Invoke-ArchiveDocker volume create --label "infomat.role=$role" --label "infomat.archive.source=$sourceKey" $dataVolume | Out-Null
}

if($containerExists){
    if($containerInfo.EndsWith(' false')){Invoke-ArchiveDocker start $container | Out-Null}
} else {
    $launch=@('run','--detach','--pull','never','--name',$container,'--network','none','--restart','unless-stopped',
        '--label',"infomat.role=$role",'--label',"infomat.archive.source=$sourceKey",
        '--mount',"type=volume,source=$dataVolume,target=/var/lib/mysql",
        '--mount',"type=volume,source=$credentialVolume,target=/run/secrets,readonly",
        '--mount',"type=bind,source=$schema,target=/docker-entrypoint-initdb.d/010-approved-review-archive.sql,readonly",
        '--env','MYSQL_ROOT_PASSWORD_FILE=/run/secrets/root-password','--env','MYSQL_DATABASE=infomat_approved_reviews','mysql:8.4')
    Invoke-ArchiveDocker @launch | Out-Null
}

$query="SELECT VERSION(), (SELECT COUNT(*) FROM approved_batches), (SELECT COUNT(*) FROM approved_materials), (SELECT COUNT(*) FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA=DATABASE());"
$deadline=(Get-Date).AddSeconds(55)
do {
    $answer=docker exec $container mysql --defaults-extra-file=/run/secrets/client.cnf --protocol=socket --batch --skip-column-names infomat_approved_reviews -e $query 2>$null
    if($LASTEXITCODE -eq 0 -and $answer -match '^\d+\.\d+\.\d+\s+\d+\s+\d+\s+5$'){
        $version,$batches,$materials,$triggers=$answer -split '\s+'
        [ordered]@{container=$container;database='infomat_approved_reviews';mysql=$version;batches=[int]$batches;materials=[int]$materials;immutableRules=[int]$triggers} | ConvertTo-Json -Compress
        exit 0
    }
    Start-Sleep -Milliseconds 450
} while((Get-Date) -lt $deadline)
throw '独立成果库尚未通过初始化检查。'
