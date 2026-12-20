#requires -RunAsAdministrator
$ErrorActionPreference = 'Stop'

Write-Host '麦基创作 Windows 构建环境：安装 Microsoft Visual Studio Build Tools (MSVC + Windows SDK)…' -ForegroundColor Cyan
Write-Host '这会下载数 GB 文件，可能需要较长时间。' -ForegroundColor Yellow

winget install --id Microsoft.VisualStudio.2022.BuildTools `
  --exact `
  --accept-source-agreements `
  --accept-package-agreements `
  --override "--wait --quiet --add Microsoft.VisualStudio.Workload.VCTools --includeRecommended"

Write-Host ''
Write-Host '安装完成。请关闭并重新打开终端，然后检查：' -ForegroundColor Green
Write-Host '  rustc --version'
Write-Host '  cargo --version'
Write-Host '  npx tauri info'
Write-Host ''
Write-Host 'Rust 已通过 rustup 安装到当前用户目录：%USERPROFILE%\.cargo\bin'