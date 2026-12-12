param(
    [Parameter(Mandatory, Position=0)][ValidateRange(1,65535)][int]$ClientPort,
    [Parameter(Mandatory, Position=1)][ValidateRange(1,65535)][int]$ServerPort
)
$ErrorActionPreference = 'Stop'
try {
    # Resolve the client side of the established IPv4 connection. Pin that process
    # while reading its primary token and recheck ownership before authorizing it.
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Security.Principal;

public static class LoopbackPeer {
    [DllImport("iphlpapi.dll")]
    static extern uint GetExtendedTcpTable(IntPtr table, ref int size, bool sort, int family, int tableClass, uint reserved);
    [DllImport("kernel32.dll")]
    static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
    [DllImport("advapi32.dll")]
    static extern bool OpenProcessToken(IntPtr process, uint access, out IntPtr token);
    [DllImport("kernel32.dll")]
    static extern bool GetExitCodeProcess(IntPtr process, out uint code);
    [DllImport("kernel32.dll")]
    static extern bool CloseHandle(IntPtr handle);

    static int Port(int wire) {
        return ((wire & 255) << 8) | ((wire >> 8) & 255);
    }
    static uint Owner(int client, int server) {
        // MIB_TCPTABLE_OWNER_PID: count followed by rows of six DWORDs.
        const int afInet = 2, ownerConnections = 4, rowSize = 24, loopback = 0x0100007f;
        const uint insufficientBuffer = 122;
        int size = 0;
        uint rc = GetExtendedTcpTable(IntPtr.Zero, ref size, false, afInet, ownerConnections, 0);
        for (int attempt = 0; rc == insufficientBuffer && attempt < 3; attempt++) {
            if (size < 4 || size > 64 * 1024 * 1024) return 0;
            int capacity = size;
            IntPtr buffer = Marshal.AllocHGlobal(capacity);
            try {
                rc = GetExtendedTcpTable(buffer, ref size, false, afInet, ownerConnections, 0);
                if (rc == insufficientBuffer) continue;
                if (rc != 0) return 0;
                int count = Marshal.ReadInt32(buffer);
                if (count < 0 || count > (capacity - 4) / rowSize) return 0;
                uint owner = 0;
                for (int i = 0; i < count; i++) {
                    int offset = 4 + i * rowSize;
                    if (Marshal.ReadInt32(buffer, offset) != 5 ||
                        Marshal.ReadInt32(buffer, offset + 4) != loopback ||
                        Port(Marshal.ReadInt32(buffer, offset + 8)) != client ||
                        Marshal.ReadInt32(buffer, offset + 12) != loopback ||
                        Port(Marshal.ReadInt32(buffer, offset + 16)) != server) continue;
                    if (owner != 0) return 0;
                    owner = unchecked((uint)Marshal.ReadInt32(buffer, offset + 20));
                    if (owner == 0) return 0;
                }
                return owner;
            } finally { Marshal.FreeHGlobal(buffer); }
        }
        return 0;
    }
    public static bool Matches(int client, int server) {
        if (client == server) return false;
        uint pid = Owner(client, server);
        if (pid == 0) return false;
        IntPtr process = OpenProcess(0x1000, false, pid); // PROCESS_QUERY_LIMITED_INFORMATION
        if (process == IntPtr.Zero) return false;
        try {
            IntPtr token;
            if (!OpenProcessToken(process, 8, out token)) return false; // TOKEN_QUERY
            try {
                using (WindowsIdentity peer = new WindowsIdentity(token))
                using (WindowsIdentity self = WindowsIdentity.GetCurrent()) {
                    uint code;
                    return peer.User != null && peer.User.Equals(self.User) && Owner(client, server) == pid &&
                        GetExitCodeProcess(process, out code) && code == 259;
                }
            } finally { CloseHandle(token); }
        } finally { CloseHandle(process); }
    }
}
'@
    if ([LoopbackPeer]::Matches($ClientPort, $ServerPort)) { exit 0 }
} catch {
    # Only the exit code crosses the authentication boundary.
}
exit 1
