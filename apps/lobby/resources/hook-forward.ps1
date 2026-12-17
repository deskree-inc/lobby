# Lobby's hook forwarder for Windows, the twin of hook-forward.sh. It sends the hook's standard input, as bytes, to
# the address in ingest-<harness>.conf beside it, with no proxy and a 1 second limit, and always exits 0.
param([string]$Harness)
try {
  if ($Harness -cnotmatch '^[a-z0-9-]+$') { exit 0 }
  $conf = Join-Path $PSScriptRoot "ingest-$Harness.conf"
  if (-not (Test-Path -LiteralPath $conf -PathType Leaf)) { exit 0 }
  $line = [System.IO.File]::ReadAllLines($conf)[0]
  if ($line -cnotmatch '^url = "(http://127\.0\.0\.1:[0-9]{1,5}/[A-Za-z0-9/_-]+)"$') { exit 0 }
  $url = $Matches[1]
  $body = New-Object System.IO.MemoryStream
  [Console]::OpenStandardInput().CopyTo($body)
  $bytes = $body.ToArray()
  $request = [System.Net.HttpWebRequest]::Create($url)
  $request.Method = 'POST'
  $request.ContentType = 'application/json'
  $request.Proxy = $null
  $request.Timeout = 1000
  $request.ReadWriteTimeout = 1000
  $request.ContentLength = $bytes.Length
  $stream = $request.GetRequestStream()
  $stream.Write($bytes, 0, $bytes.Length)
  $stream.Close()
  $request.GetResponse().Close()
} catch {
}
exit 0
