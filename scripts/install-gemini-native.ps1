param([switch]$BuildOnly)
$ErrorActionPreference = 'Stop'
$repo = Split-Path $PSScriptRoot -Parent
$dir = Join-Path $repo 'dist\gemini-native'
$null = New-Item -ItemType Directory -Path $dir -Force
$exe = Join-Path $dir 'GeminiPipe.exe'
$source = Join-Path $repo 'native\gemini\GeminiPipe.cs'
$compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (!(Test-Path -LiteralPath $compiler)) { $compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework\v4.0.30319\csc.exe' }
if (!(Test-Path -LiteralPath $exe) -or (Get-Item -LiteralPath $source).LastWriteTimeUtc -gt (Get-Item -LiteralPath $exe).LastWriteTimeUtc) {
    & $compiler /nologo /optimize+ "/out:$exe" $source
    if ($LASTEXITCODE) { throw 'Could not build GeminiPipe.exe' }
}
$manifest = Join-Path $dir 'com.acbridge.gemini.json'
$json = [ordered]@{
    name = 'com.acbridge.gemini'
    description = 'ACBridge Gemini conversation'
    path = $exe
    type = 'stdio'
    allowed_origins = @('chrome-extension://ijkpkjedecjhhlcgmaghlmfkfoekchpa/')
} | ConvertTo-Json
[IO.File]::WriteAllText($manifest, $json, [Text.UTF8Encoding]::new($false))
if (!$BuildOnly) {
    $key = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey('Software\Google\Chrome\NativeMessagingHosts\com.acbridge.gemini')
    try { $key.SetValue('', $manifest, [Microsoft.Win32.RegistryValueKind]::String) } finally { $key.Dispose() }
}
Write-Output $manifest
