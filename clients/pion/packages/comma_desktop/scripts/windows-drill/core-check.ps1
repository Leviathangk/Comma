# What the Electron app keeps outside its settings, in the two-hop drill (dot-sourced by twohop.ps1): its account's
# database (rows still in the `-wal`), the devices it paired, its local file snapshots and Blender's files, written at T4
# by the Electron app's own stores (core-seed.ts). After the takeover the inheriting build must hold every one of them
# (core-check.py; the devices, sealed, are opened here), and the Electron app's files must be as they were, byte for byte.
# Uses twohop.ps1's names ($ElectronData, $PionData, $InstallRoot, $ExeName, $Logs, $Work, $Summary, $Canary, Verdict,
# Say, Run-Bounded, Read-SharedBytes) and settings-check.ps1's Log-NewLines.

$script:CoreSeen = $null
# (whether this drill looked at what a build took; whether it gave this app data of its own before hop 2)
$script:CoreJudged = $false
$script:CoreOwn = $false

# Every file of those the import reads, by its path from $Root: digest, time and size.
function Core-Files([string]$Root) {
  $seen = [ordered]@{}
  foreach ($part in @("core", "blender", "local-file-index", "compute-node-intent.json.accounts", "local-compute-disposals", "mac-apps")) {
    $folder = Join-Path $Root $part
    if (-not (Test-Path -LiteralPath $folder)) { continue }
    foreach ($f in Get-ChildItem -LiteralPath $folder -Recurse -File -Force -ErrorAction Stop | Sort-Object FullName) {
      $bytes = Read-SharedBytes $f.FullName
      $name = [System.IO.Path]::GetRelativePath($Root, $f.FullName) -replace "\\", "/"
      $seen[$name] = "$([System.Convert]::ToHexString([System.Security.Cryptography.SHA256]::HashData([byte[]]$bytes))) $($f.LastWriteTimeUtc.ToString('o')) $($bytes.Length)"
    }
  }
  $seen
}

# What differs between two listings: a file gone, a new one, one with other bytes or another time.
function Core-FilesDiffer($Before, $After) {
  @(
    foreach ($k in $Before.Keys) {
      if (-not $After.Contains($k)) { "$k is gone" } elseif ($After[$k] -cne $Before[$k]) { "$k was '$($Before[$k])', is '$($After[$k])'" }
    }
    foreach ($k in $After.Keys) { if (-not $Before.Contains($k)) { "$k is new" } }
  )
}

# Each device of the seed that $Records (the opened secret, parsed) does not hold as it was; its token is never said.
function Core-DevicesDiffer($Records, $Devices, [string]$TokenStart) {
  @(foreach ($d in $Devices) {
    $r = @($Records | Where-Object { $_ -and "$($_.deviceId)" -ceq $d.deviceId })
    if ($r.Count -ne 1) { "$($d.deviceId): $($r.Count) records"; continue }
    foreach ($k in @("name", "voiceKeyId", "createdAt", "confirmed")) { if ("$($r[0].$k)" -cne "$($d.$k)") { "$($d.deviceId): another $k" } }
    if ("$($r[0].connectorToken)" -cne "$TokenStart$($d.deviceId)") { "$($d.deviceId): another connector token" }
  })
}

# Whether core-check.py's rows are an answer at all: at least one, each with something to look for.
function Core-RowsRead($Rows) {
  $list = @($Rows)
  $list.Count -gt 0 -and @($list | Where-Object { -not $_ -or -not ($_.of -gt 0) }).Count -eq 0
}

function Core-Rows([string]$Side, [string]$Data) {
  $r = Run-Bounded "core-check-$Side" "python" @("-I", (Join-Path $PSScriptRoot "core-check.py"), $Side, (Join-Path $Work "drill-core-seed.json"), $Data) 30
  if ($r.Code -ne 0) { return [ordered]@{ error = "python exit $($r.Code): $($r.Err.Trim())"; rows = @() } }
  try { $rows = @($r.Out.Trim() | ConvertFrom-Json) } catch { return [ordered]@{ error = "not JSON: $($r.Out.Trim())"; rows = @() } }
  if (-not (Core-RowsRead $rows)) { return [ordered]@{ error = "nothing was looked for"; rows = @() } }
  [ordered]@{ error = ""; rows = $rows }
}

function Core-Missing($Answer) { @(foreach ($r in $Answer.rows) { foreach ($m in $r.missing) { "$($r.check): $m" } }) }

function Core-Count($Answer) { $n = 0; foreach ($r in $Answer.rows) { $n += $r.of }; $n }

function Core-WalBytes() {
  $n = [long]0
  foreach ($f in Get-ChildItem -LiteralPath (Join-Path $ElectronData "core") -Filter "account-*.sqlite-wal" -File -ErrorAction SilentlyContinue) { $n += $f.Length }
  $n
}

# T4, after the seed: its data is there, its newest rows in the `-wal` alone.
function Core-Record([string]$Step) {
  $answer = Core-Rows "electron" $ElectronData
  $missing = @(Core-Missing $answer)
  $wal = Core-WalBytes
  $of = Core-Count $answer
  Verdict $Step "the Electron app's own stores hold the drill's drafts, messages, marks, files and Blender's; the account database's rows still in its -wal" (-not $answer.error -and $missing.Count -eq 0 -and $wal -gt 0) "$(if ($answer.error) { $answer.error } else { "$($of - $missing.Count) of $of" }); -wal $wal bytes; $($missing -join '; ')"
  $script:CoreSeen = Core-Files $ElectronData
  $Summary["electron_core"] = $script:CoreSeen
}

# T5, the old app ended and the inheriting build not yet started: the files as the released Electron app left them, those
# the import reads and must leave as they are. (It opens and may rewrite them as it runs; what they hold is the seed's.)
function Core-Rebase([string]$Step) {
  if (-not $script:CoreSeen) { return }
  $was = $script:CoreSeen
  $answer = Core-Rows "electron" $ElectronData
  $missing = @(Core-Missing $answer)
  $script:CoreSeen = Core-Files $ElectronData
  $Summary["electron_core_at_hop1"] = $script:CoreSeen
  $rewritten = @(Core-FilesDiffer $was $script:CoreSeen).Count
  $of = Core-Count $answer
  Verdict $Step "before hop 1's restart, the Electron app's stores (as the released app left them) still hold the drill's drafts, messages, marks, files and Blender's" (-not $answer.error -and $missing.Count -eq 0) "$(if ($answer.error) { $answer.error } else { "$($of - $missing.Count) of $of" }); $rewritten files changed since T4, -wal $(Core-WalBytes) bytes; $($missing -join '; ')"
}

# The paired devices as this app keeps them: comma_net's FileSecretStore, its file named by the key's start and SHA-256
# (the key holds what Windows refuses in a file's name).
function Core-Devices($Seed) {
  $key = "comma-paired-devices:" + (ConvertTo-Json -Compress -InputObject @($Seed.audience, $Seed.account, $Seed.workspace))
  $digest = [System.Convert]::ToHexString([System.Security.Cryptography.SHA256]::HashData([System.Text.Encoding]::UTF8.GetBytes($key))).ToLowerInvariant()
  $file = Join-Path $PionData "comma-paired-devices-$digest.secret"
  if (-not (Test-Path -LiteralPath $file)) { return @("no $(Split-Path -Leaf $file)") }
  try {
    Add-Type -AssemblyName System.Security
    $text = [System.Text.Encoding]::UTF8.GetString([System.Security.Cryptography.ProtectedData]::Unprotect((Read-SharedBytes $file), [System.Text.Encoding]::ASCII.GetBytes("surf.comma.desktop.secret.v1"), [System.Security.Cryptography.DataProtectionScope]::CurrentUser))
    $records = $text | ConvertFrom-Json
  } catch { return @("$(Split-Path -Leaf $file) does not open or read ($($_.Exception.GetType().Name))") }
  Core-DevicesDiffer $records $Seed.devices "ctok-$Canary-drill-"
}

# Hop 2, the app ended and not yet started again: it is given data of its own where the Electron app has other data, as a
# person who used it between the hops leaves it (core-check.py's OWN_ROWS, OWN_DESKTOP). What it takes then goes around it.
function Core-Own([string]$Step) {
  if (-not $script:CoreSeen) { return }
  $prefs = Join-Path $PionData "desktop-prefs.json"
  $Summary["desktop_prefs_before_hop2"] = $(if (Test-Path -LiteralPath $prefs) { [System.Text.Encoding]::UTF8.GetString((Read-SharedBytes $prefs)) } else { "no file" })
  Say "$($Step): desktop-prefs.json before hop 2's restart: $($Summary['desktop_prefs_before_hop2'])"
  $answer = Core-Rows "plant" $PionData
  $missing = @(Core-Missing $answer)
  $script:CoreOwn = $true
  Verdict $Step "before hop 2's restart, this app holds a draft, a location choice and a desktop choice of its own, each other than the Electron app's" (-not $answer.error -and $missing.Count -eq 0) $(if ($answer.error) { $answer.error } else { "$((Core-Count $answer) - $missing.Count) of $(Core-Count $answer); $($missing -join '; ')" })
}

# Whether $Exe takes the Electron app's account data; $null where it cannot be read.
function Core-Takes([string]$Exe) {
  try { [System.Text.Encoding]::ASCII.GetString([System.IO.File]::ReadAllBytes($Exe)).Contains("comma-legacy-core-") } catch { $null }
}

# What the drill's outcome does not show, where no build of it was looked at.
function Core-NotShown() {
  if ($script:CoreSeen -and -not $script:CoreJudged) { "what the Electron app keeps outside its settings (drafts, messages, marks, files, paired devices, the desktop's choices) taken by this app: no build that takes it was looked at" }
}

# After the takeover (T6) or an update (T7): the Electron app's files as they were, and all they held in this build's.
function Check-Core([string]$Step) {
  if (-not $script:CoreSeen) { Verdict $Step "the Electron app's files were listed before hop 1's restart" $false "no listing"; return }
  $has = Core-Takes (Join-Path $InstallRoot "current\$ExeName")
  if ($null -eq $has) { Verdict $Step "this build's program reads, to tell whether it takes the Electron app's data" $false $ExeName }
  # (hop 1's build may be one released before this import: the final one takes the data then. T7 is judged whatever its
  # build says; a drill that ends before T7 says that it did not look: Core-NotShown)
  if (-not $has -and $Step -cne "T7") {
    $Summary["core_import_$Step"] = "not in this build"
    if ($null -ne $has) { Verdict $Step "NOT LOOKED AT: this build does not take the Electron app's account data" $true "no 'comma-legacy-core-' in $ExeName; the build after hop 2 is judged at T7" }
    return
  }
  $script:CoreJudged = $true
  $seed = Get-Content -Raw -LiteralPath (Join-Path $Work "drill-core-seed.json") | ConvertFrom-Json
  # (read until all is there, up to 60 s: the rows are kept as the account opens, the files copied a few a tick)
  $d = (Get-Date).AddSeconds(60)
  while ($true) {
    $answer = Core-Rows "pion" $PionData
    $devices = @(Core-Devices $seed)
    if ((-not $answer.error -and @(Core-Missing $answer).Count -eq 0 -and $devices.Count -eq 0) -or (Get-Date) -ge $d) { break }
    Start-Sleep -Seconds 2
  }
  $lines = @(Log-NewLines $Step | Where-Object { $_ -match "config import: " })
  $Summary["core_import_$Step"] = [ordered]@{ error = $answer.error; rows = $answer.rows; devices = $devices; log = $lines; complete = (-not $answer.error -and @(Core-Missing $answer).Count -eq 0 -and $devices.Count -eq 0) }
  if ($answer.error) { Verdict $Step "this build holds the Electron app's data" $false $answer.error }
  $of = 0; $held = 0
  foreach ($r in $answer.rows) {
    $n = $r.of - @($r.missing).Count
    # (judged, but no sign of the import: core-check.py says why)
    $shown = -not "$($r.check)".StartsWith("NOT SHOWN TAKEN")
    if ($shown) { $of += $r.of; $held += $n }
    Verdict $Step "$(if ($shown) { 'taken from the Electron app: ' })$($r.check)" (@($r.missing).Count -eq 0) "$n of $($r.of)$(if (@($r.missing).Count) { '; not: ' + (@($r.missing) -join ', ') })"
  }
  $nd = @($seed.devices).Count
  Verdict $Step "taken from the Electron app: paired devices, name, keys and token" ($nd -gt 0 -and $devices.Count -eq 0) $(if ($devices.Count) { $devices -join "; " } else { "$nd of $nd" })
  if ($script:CoreOwn) {
    $own = Core-Rows "own" $PionData
    $lost = @(Core-Missing $own)
    Verdict $Step "this app's own draft, location choice and desktop choice, made before hop 2, are not written over by the Electron app's" (-not $own.error -and $lost.Count -eq 0) $(if ($own.error) { $own.error } else { "$((Core-Count $own) - $lost.Count) of $(Core-Count $own); $($lost -join '; ')" })
  }
  Say "$($Step): $held of $of taken, and $(if ($devices.Count) { 'not all' } else { 'all' }) of $nd paired devices; $(($lines | Select-Object -First 12) -join ' || ')"
  # (only where hop 1's build took all of it: what it left is rightly taken now)
  if ($Step -ceq "T7" -and $Summary["core_import_T6"] -is [System.Collections.IDictionary] -and $Summary["core_import_T6"].complete) {
    Verdict $Step "taken once: this launch's log says no import again" ($lines.Count -eq 0) (($lines | Select-Object -First 3) -join " || ")
  }
  $now = Core-Files $ElectronData
  $differ = @(Core-FilesDiffer $script:CoreSeen $now)
  Verdict $Step "the Electron app's account database, devices, file snapshots and Blender's files are as they were: same files, same SHA-256, same modification time" ($script:CoreSeen.Count -gt 0 -and $differ.Count -eq 0) $(if ($differ.Count) { ($differ | Select-Object -First 6) -join "; " } else { "$($now.Count) files" })
}
