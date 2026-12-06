# Installs the voight launcher on Windows:
#
#   irm https://voight.xyz/install.ps1 | iex
#
# Downloads voight.exe from the GitHub releases of github.com/Voightxyz/cli,
# checks it against the release's SHA256SUMS, puts it in %USERPROFILE%\.local\bin
# and adds that folder to your user PATH (and says so). No administrator rights.
#
# Options (environment variables):
#   VOIGHT_VERSION          a specific version, e.g. 0.1.0 (default: the latest)
#   VOIGHT_INSTALL_DIR      where to put voight.exe (default: %USERPROFILE%\.local\bin)
#   VOIGHT_NO_MODIFY_PATH   set to 1 to leave PATH alone and only print the folder
#
# Uninstall: delete voight.exe from that folder, remove the folder from PATH
# (Settings > System > About > Advanced system settings > Environment Variables),
# and delete %APPDATA%\voight.

& {
  $ErrorActionPreference = 'Stop'
  $ProgressPreference = 'SilentlyContinue'
  # Windows PowerShell 5.1 may default to older TLS; GitHub needs 1.2.
  try { [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12 } catch {}

  $Repo = 'Voightxyz/cli'
  $InstallDir = if ($env:VOIGHT_INSTALL_DIR) { $env:VOIGHT_INSTALL_DIR } else { Join-Path $env:USERPROFILE '.local\bin' }
  $DownloadUrl = if ($env:VOIGHT_DOWNLOAD_URL) { $env:VOIGHT_DOWNLOAD_URL.TrimEnd('/') } else { "https://github.com/$Repo/releases/download" }
  $ReleasesApi = if ($env:VOIGHT_RELEASES_API) { $env:VOIGHT_RELEASES_API } else { "https://api.github.com/repos/$Repo/releases?per_page=30" }

  function Fail([string]$Message) {
    # Never `exit` here: under `irm | iex` it would close the user's window.
    Write-Host "voight install: $Message" -ForegroundColor Red
    throw "voight install: $Message"
  }

  # x64 build for x64 and ARM64 (Windows on ARM runs x64 programs).
  $cpu = if ($env:PROCESSOR_ARCHITEW6432) { $env:PROCESSOR_ARCHITEW6432 } else { $env:PROCESSOR_ARCHITECTURE }
  if ($cpu -ne 'AMD64' -and $cpu -ne 'ARM64') { Fail "unsupported processor: $cpu (64-bit Windows is required)" }
  $asset = 'voight-windows-x64.zip'

  $version = $env:VOIGHT_VERSION
  if (-not $version) {
    try {
      $releases = Invoke-RestMethod -Uri $ReleasesApi -Headers @{ Accept = 'application/vnd.github+json' } -UseBasicParsing
    } catch {
      Fail 'could not reach GitHub to find the latest version (set VOIGHT_VERSION to choose one)'
    }
    $found = @($releases | Where-Object { $_.tag_name -like 'v*' -and -not $_.draft -and -not $_.prerelease } |
      ForEach-Object { $_.tag_name.Substring(1) } |
      Where-Object { $_ -match '^\d+\.\d+\.\d+$' } |
      Sort-Object { [version]$_ } -Descending)
    if ($found.Count -eq 0) { Fail 'no voight release found' }
    $version = $found[0]
  }
  $version = $version.TrimStart('v')
  $base = "$DownloadUrl/v$version"

  $tmp = Join-Path ([IO.Path]::GetTempPath()) ("voight-install-" + [Guid]::NewGuid().ToString('N'))
  New-Item -ItemType Directory -Path $tmp | Out-Null
  try {
    Write-Host "Installing voight $version for windows-x64"
    $zip = Join-Path $tmp $asset
    $sums = Join-Path $tmp 'SHA256SUMS'
    try { Invoke-WebRequest -Uri "$base/$asset" -OutFile $zip -UseBasicParsing } catch { Fail "download failed: $base/$asset" }
    try { Invoke-WebRequest -Uri "$base/SHA256SUMS" -OutFile $sums -UseBasicParsing } catch { Fail "download failed: $base/SHA256SUMS" }

    $expected = $null
    foreach ($line in Get-Content $sums) {
      if ($line -match '^([a-fA-F0-9]{64})\s+\*?(.+)$' -and $Matches[2].Trim() -eq $asset) { $expected = $Matches[1].ToLower() }
    }
    if (-not $expected) { Fail "no checksum published for $asset" }
    # .NET directly: Get-FileHash and Expand-Archive are script functions that Windows PowerShell 5.1
    # may fail to load when it inherits PowerShell 7's module path.
    $stream = [IO.File]::OpenRead($zip)
    try { $actual = ([BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash($stream))).Replace('-', '').ToLower() } finally { $stream.Dispose() }
    if ($actual -ne $expected) { Fail 'checksum mismatch: the download is not the published file' }

    $unpacked = Join-Path $tmp 'unpacked'
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    [IO.Compression.ZipFile]::ExtractToDirectory($zip, $unpacked)
    $exe = Join-Path $unpacked 'voight.exe'
    if (-not (Test-Path $exe -PathType Leaf)) { Fail 'the archive does not hold voight.exe' }

    New-Item -ItemType Directory -Path $InstallDir -Force | Out-Null
    $target = Join-Path $InstallDir 'voight.exe'
    if (Test-Path $target) {
      # A running voight.exe cannot be overwritten, but it can be renamed (removed by voight on its next run).
      $old = "$target.old"
      Remove-Item $old -Force -ErrorAction SilentlyContinue
      try { Move-Item $exe $target -Force } catch { Move-Item $target $old -Force; Move-Item $exe $target -Force }
    } else {
      Move-Item $exe $target -Force
    }
    Write-Host "Installed $target"
  } finally {
    Remove-Item $tmp -Recurse -Force -ErrorAction SilentlyContinue
  }

  $norm = { param($p) $p.Trim().TrimEnd('\').ToLowerInvariant() }
  $dirKey = & $norm $InstallDir
  $key = Get-Item -Path 'HKCU:\Environment'
  # Read PATH as stored (keeping %VARIABLES% unexpanded), so writing it back loses nothing.
  $userPath = [string]$key.GetValue('Path', '', 'DoNotExpandEnvironmentNames')
  $onPath = @($userPath -split ';' | Where-Object { $_ } | ForEach-Object { & $norm ([Environment]::ExpandEnvironmentVariables($_)) }) -contains $dirKey

  Write-Host ''
  if ($onPath) {
    Write-Host 'Run: voight run'
  } elseif ($env:VOIGHT_NO_MODIFY_PATH -eq '1') {
    Write-Host "$InstallDir is not on your PATH. Add it, then open a new terminal and run: voight run"
    Write-Host "Or run it now: & '$InstallDir\voight.exe' run"
  } else {
    $newPath = if ($userPath.Trim()) { $userPath.TrimEnd(';') + ';' + $InstallDir } else { $InstallDir }
    Set-ItemProperty -Path 'HKCU:\Environment' -Name 'Path' -Value $newPath -Type ExpandString
    # Tell open programs (Explorer, new terminals) that the environment changed.
    [Environment]::SetEnvironmentVariable('VOIGHT_PATH_REFRESH', '1', 'User')
    [Environment]::SetEnvironmentVariable('VOIGHT_PATH_REFRESH', $null, 'User')
    $env:Path = "$env:Path;$InstallDir"
    Write-Host "Added $InstallDir to your user PATH."
    Write-Host 'Run: voight run   (in this window, or any new terminal)'
  }
}
