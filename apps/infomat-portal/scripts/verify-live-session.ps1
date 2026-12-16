#requires -Version 7.2
# Run in a fresh pwsh -NoProfile -STA process. Input is accepted only by the local dialog.
using namespace System.Net.Http
using namespace System.Text
using namespace System.Text.Json
using namespace System.Windows.Forms
using namespace System.Drawing

$ErrorActionPreference = 'Stop'
$result = [ordered]@{
    cancelled = $false
    login = 0
    session = 0
    catalog = 0
    ordinaryEntries = $false
    noMdm = $false
    directoryRedirect = 0
    continuation = 0
    accept = 0
    directorySession = 0
    directoryAuthorized = $false
    nameMatches = $false
    logout = 0
    oldPortal = 0
    oldDirectory = 0
    passed = $false
}

function Read-PortalLoginBody {
    Add-Type -AssemblyName System.Windows.Forms
    [Application]::EnableVisualStyles()
    $dialog = [Form]::new()
    $account = [TextBox]::new()
    $password = [TextBox]::new()
    $buffer = [IO.MemoryStream]::new()
    $writer = [Utf8JsonWriter]::new($buffer)
    try {
        $dialog.Text = 'Infomat 工作门户 · 本机登录验证'
        $dialog.Font = [Font]::new('Microsoft YaHei UI', 10)
        $dialog.FormBorderStyle = 'FixedDialog'
        $dialog.StartPosition = 'CenterScreen'
        $dialog.ClientSize = [Size]::new(492, 260)
        $dialog.MinimizeBox = $dialog.MaximizeBox = $false
        $dialog.TopMost = $true
        $note = [Label]::new()
        $note.SetBounds(22, 18, 450, 54)
        $note.Text = "仅向本机 8080 提交一次登录。验证门户及员工目录登录状态后自动退出，不读取员工清单。"
        $accountLabel = [Label]::new()
        $accountLabel.Text = '工号或登录名'
        $accountLabel.SetBounds(22, 83, 119, 28)
        $account.SetBounds(145, 80, 320, 30)
        $account.MaxLength = 128
        $account.TabIndex = 0
        $passwordLabel = [Label]::new()
        $passwordLabel.Text = '密码'
        $passwordLabel.SetBounds(22, 135, 119, 28)
        $password.SetBounds(145, 132, 320, 30)
        $password.MaxLength = 256
        $password.TabIndex = 1
        $password.UseSystemPasswordChar = $true
        $password.ImeMode = 'Disable'
        foreach ($field in @($account, $password)) {
            $field.ShortcutsEnabled = $false
            $field.ContextMenuStrip = [ContextMenuStrip]::new()
            $field.ContextMenuStrip.add_Opening({ param($sender, $eventArgs) $eventArgs.Cancel = $true })
        }
        $submit = [Button]::new()
        $submit.Text = '登录并验证'
        $submit.SetBounds(222, 197, 126, 38)
        $submit.TabIndex = 2
        $submit.Enabled = $false
        $submit.DialogResult = 'OK'
        $validate = { $submit.Enabled = $account.Text.Trim().Length -gt 0 -and $password.TextLength -gt 0 }
        $account.add_TextChanged($validate)
        $password.add_TextChanged($validate)
        $cancel = [Button]::new()
        $cancel.Text = '取消'
        $cancel.SetBounds(360, 197, 105, 38)
        $cancel.TabIndex = 3
        $cancel.DialogResult = 'Cancel'
        $dialog.Controls.AddRange(@($note, $accountLabel, $account, $passwordLabel, $password, $submit, $cancel))
        $dialog.AcceptButton = $submit
        $dialog.CancelButton = $cancel
        $dialog.ActiveControl = $account
        if ($dialog.ShowDialog() -ne [DialogResult]::OK) { return }
        $writer.WriteStartObject()
        $writer.WriteString('loginName', $account.Text.Trim())
        $writer.WriteString('password', $password.Text)
        $writer.WriteEndObject()
        $writer.Flush()
        return ,$buffer.ToArray()
    } finally {
        $account.Clear()
        $password.Clear()
        $account.ClearUndo()
        $password.ClearUndo()
        $dialog.Dispose()
        $writer.Dispose()
        [Array]::Clear($buffer.GetBuffer(), 0, $buffer.Capacity)
        $buffer.Dispose()
    }
}

function Invoke-PortalCheck([HttpClient]$client, [byte[]]$loginBody, $result) {
    $portal = 'portal.localhost:8080'
    $directory = 'organization-directory.localhost:8080'
    $continuePath = '/_portal/continue?target=' + [Uri]::EscapeDataString("http://$directory/")
    $portalCookie = $directoryCookie = $null

    # The transport never resolves a supplied host or follows a returned Location.
    function Send-PortalRequest($step, $path, $cookie, [byte[]]$payload, [switch]$app, [switch]$document) {
        $method = if ($null -eq $payload) { [HttpMethod]::Get } else { [HttpMethod]::Post }
        $request = [HttpRequestMessage]::new($method, "http://127.0.0.1:8080$path")
        $response = $null
        try {
            $request.Headers.Host = if ($app) { $directory } else { $portal }
            if ($document) { $request.Headers.Add('Sec-Fetch-Dest', 'document') }
            if ($cookie) { $request.Headers.Add('Cookie', $cookie) }
            if ($null -ne $payload) {
                $request.Headers.Add('Origin', "http://$portal")
                $request.Content = [ByteArrayContent]::new($payload)
                $type = if ($app) { 'application/x-www-form-urlencoded' } else { 'application/json' }
                $request.Content.Headers.ContentType = [Headers.MediaTypeHeaderValue]::new($type)
            }
            $response = $client.SendAsync($request).GetAwaiter().GetResult()
            $result[$step] = [int]$response.StatusCode
            $handle = $null
            if ($response.Headers.Contains('Set-Cookie')) {
                foreach ($header in $response.Headers.GetValues('Set-Cookie')) {
                    $match = [regex]::Match($header, '^(infomat\.portal=[\w-]{43});')
                    if ($match.Success) { $handle = $match.Groups[1].Value }
                }
            }
            return @{
                Cookie = $handle
                Location = $response.Headers.Location.OriginalString
                Text = $response.Content.ReadAsStringAsync().GetAwaiter().GetResult()
            }
        } finally {
            if ($null -ne $payload) { [Array]::Clear($payload, 0, $payload.Length) }
            if ($response) { $response.Dispose() }
            $request.Dispose()
        }
    }

    try {
        $login = Send-PortalRequest login '/api/session/login' $null $loginBody
        $portalCookie = $login.Cookie
        if ($result.login -ne 200 -or !$portalCookie) { return }
        $session = Send-PortalRequest session '/api/session' $portalCookie
        if ($result.session -ne 200) { return }
        $profile = [JsonDocument]::Parse($session.Text)
        try { $name = $profile.RootElement.GetProperty('name').GetString() } finally { $profile.Dispose() }
        if ([string]::IsNullOrWhiteSpace($name)) { return }
        $catalog = Send-PortalRequest catalog '/api/catalog' $portalCookie
        if ($result.catalog -ne 200) { return }
        $data = [JsonDocument]::Parse($catalog.Text)
        try {
            $entries = $data.RootElement.GetProperty('entries')
            $result.ordinaryEntries = $entries.GetArrayLength() -eq 11
            $result.noMdm = $true
            foreach ($entry in $entries.EnumerateArray()) {
                if ($entry.GetProperty('port').GetInt32() -eq 3000 -or
                    $entry.GetProperty('legacy_id').GetString() -eq 'mdm' -or
                    $entry.GetProperty('id').GetString() -eq 'mdm-platform') { $result.noMdm = $false }
            }
        } finally { $data.Dispose() }
        if (!$result.ordinaryEntries -or !$result.noMdm) { return }

        $redirect = Send-PortalRequest directoryRedirect '/' -app -document
        if ($result.directoryRedirect -ne 303 -or $redirect.Location -cne "http://$portal$continuePath") { return }
        $form = Send-PortalRequest continuation $continuePath $portalCookie
        if ($result.continuation -ne 200 -or !$form.Text.Contains('action="http://' + $directory + '/_portal/accept"')) { return }
        $code = [regex]::Match($form.Text, 'name="code" value="([A-Za-z0-9_-]{43})"')
        if (!$code.Success) { return }
        $payload = [Encoding]::ASCII.GetBytes('code=' + $code.Groups[1].Value)
        $accept = Send-PortalRequest accept '/_portal/accept' $null $payload -app
        $directoryCookie = $accept.Cookie
        if ($result.accept -ne 303 -or $accept.Location -cne "http://$directory/" -or !$directoryCookie -or
            $directoryCookie -ceq $portalCookie) { return }
        $access = Send-PortalRequest directorySession '/api/session' $directoryCookie -app
        if ($result.directorySession -ne 200) { return }
        $user = [JsonDocument]::Parse($access.Text)
        try {
            $result.directoryAuthorized = $true
            $result.nameMatches = $user.RootElement.GetProperty('user').GetProperty('name').GetString().Trim() -ceq $name.Trim()
        } finally { $user.Dispose() }
    } finally {
        if ($portalCookie) {
            try { $null = Send-PortalRequest logout '/api/session/logout' $portalCookie ([Encoding]::UTF8.GetBytes('{}')) } catch {}
            try { $null = Send-PortalRequest oldPortal '/api/session' $portalCookie } catch {}
        }
        if ($directoryCookie) {
            try { $null = Send-PortalRequest oldDirectory '/api/session' $directoryCookie -app } catch {}
        }
    }
    $result.passed = $result.nameMatches -and $result.logout -eq 204 -and
        $result.oldPortal -eq 401 -and $result.oldDirectory -eq 401
}

$client = $body = $null
try {
    $body = Read-PortalLoginBody
    if ($null -eq $body) {
        $result.cancelled = $true
    } else {
        $handler = [HttpClientHandler]::new()
        $handler.UseProxy = $false
        $handler.AllowAutoRedirect = $false
        $handler.UseCookies = $false
        $client = [HttpClient]::new($handler)
        $client.Timeout = [TimeSpan]::FromSeconds(25)
        $client.MaxResponseContentBufferSize = 1048576
        Invoke-PortalCheck $client $body $result
    }
} catch {
    $result.passed = $false
} finally {
    if ($body) { [Array]::Clear($body, 0, $body.Length) }
    if ($client) { $client.Dispose() }
}
$result | ConvertTo-Json -Compress
if ($result.cancelled) { exit 2 }
if (!$result.passed) { exit 1 }
