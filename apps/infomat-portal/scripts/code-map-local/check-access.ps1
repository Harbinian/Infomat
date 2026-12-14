# Check both trees before starting a session. Never read a snapshot file.
[CmdletBinding()]
param([Parameter(Mandatory)][string]$DataDirectory)
$ErrorActionPreference = 'Stop'
$who = [System.Security.Principal.WindowsIdentity]::GetCurrent().User
$type = [System.Security.Principal.SecurityIdentifier]
foreach ($root in @($DataDirectory, $PSScriptRoot)) {
    $queue = [System.Collections.Generic.Queue[System.IO.FileSystemInfo]]::new()
    $queue.Enqueue([System.IO.DirectoryInfo]::new($root))
    while ($queue.Count) {
        $item = $queue.Dequeue()
        if ($item.Attributes -band [System.IO.FileAttributes]::ReparsePoint) { throw 'Unexpected link' }
        $acl = if ($PSVersionTable.PSEdition -eq 'Desktop') {
            $item.GetAccessControl()
        } else {
            [System.IO.FileSystemAclExtensions]::GetAccessControl($item)
        }
        if ($acl.GetOwner($type) -ne $who) { throw 'Unexpected owner' }
        $allowed = $false
        foreach ($rule in $acl.GetAccessRules($true, $true, $type)) {
            if ($rule.AccessControlType -ne 'Allow') { throw 'Unexpected access rule' }
            if ($rule.IdentityReference -eq $who) { $allowed = $true }
            elseif ($rule.IdentityReference.Value -ne 'S-1-5-18') { throw 'Shared access' }
        }
        if (!$allowed) { throw 'Missing Windows access' }
        if ($item -is [System.IO.DirectoryInfo]) {
            foreach ($child in $item.EnumerateFileSystemInfos()) {
                $queue.Enqueue($child)
            }
        }
    }
}
if ([System.Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners().Port -contains 18080) {
    throw 'The old code map port is in use'
}
