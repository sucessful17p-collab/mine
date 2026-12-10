$root = Split-Path -Parent $PSScriptRoot
$assetsDir = Join-Path $PSScriptRoot "app\src\main\assets"
New-Item -ItemType Directory -Force -Path $assetsDir | Out-Null

$files = @(
  "index.html", "styles.css", "wakelock.js", "pwa.js", "sessionEngine.js",
  "mediaResource.js", "accountability.js", "checkpoints.js", "androidBridge.js",
  "analytics.js", "security.js", "app.js", "manifest.webmanifest", "sw.js",
  "icon.svg", "icon-192.png", "icon-512.png"
)

foreach ($f in $files) {
  Copy-Item -Force (Join-Path $root $f) (Join-Path $assetsDir $f)
}
Write-Host "Synced $($files.Count) Warden PWA assets into $assetsDir"
