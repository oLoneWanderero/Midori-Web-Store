#Requires -Version 5.1
<#
.SYNOPSIS
Starts PostgreSQL, migrations, the API and Vite for local development.
.DESCRIPTION
Requires Docker Desktop (Linux containers), Node.js and npm. Creates a local
.env with random secrets if absent. Uses the real API unless -MockApi is
specified. Ctrl+C stops Vite and the Compose project, keeping database data.
#>
[CmdletBinding()]
param(
    [switch]$RealApi,
    [switch]$MockApi,
    [ValidateRange(1, 65535)]
    [int]$FrontendPort = 5173,
    [string]$EnvFile = '',
    [ValidatePattern('^[a-z0-9][a-z0-9_-]*$')]
    [string]$ProjectName = 'midori-local'
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$repository = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$frontend = Join-Path $repository 'frontend'
$composeStarted = $false
$originalEnvironment = @{}
$exitCode = 0

function Require-Command([string]$Name) {
    $command = Get-Command $Name -CommandType Application -ErrorAction SilentlyContinue |
        Select-Object -First 1
    if ($null -eq $command) {
        throw "Required command '$Name' was not found. Install it and reopen the terminal."
    }
    return $command.Source
}

function New-LocalSecret {
    $bytes = New-Object byte[] 32
    $generator = [System.Security.Cryptography.RandomNumberGenerator]::Create()
    try {
        $generator.GetBytes($bytes)
        return [Convert]::ToBase64String($bytes).TrimEnd('=').Replace('+', '-').Replace('/', '_')
    }
    finally {
        $generator.Dispose()
    }
}

function Initialize-Environment([string]$Path) {
    if (Test-Path -LiteralPath $Path -PathType Leaf) {
        return
    }
    $template = [System.IO.File]::ReadAllText((Join-Path $repository '.env.example'))
    $template = $template -replace '(?m)^POSTGRES_PASSWORD=\r?$', ('POSTGRES_PASSWORD=' + (New-LocalSecret))
    $template = $template -replace '(?m)^CSRF_SECRET_KEY=\r?$', ('CSRF_SECRET_KEY=' + (New-LocalSecret))
    # CreateNew prevents accidentally replacing another process's configuration.
    $file = [System.IO.File]::Open($Path, [System.IO.FileMode]::CreateNew)
    try {
        $bytes = [System.Text.UTF8Encoding]::new($false).GetBytes($template)
        $file.Write($bytes, 0, $bytes.Length)
    }
    finally {
        $file.Dispose()
    }
    Write-Host "Created local configuration: $Path (secrets are not printed)."
}

function Assert-FrontendPortAvailable {
    $listener = [System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Loopback, $FrontendPort)
    try {
        $listener.Start()
    }
    catch {
        throw "Frontend port $FrontendPort is occupied. Stop the existing Vite server or use -FrontendPort."
    }
    finally {
        $listener.Stop()
    }
}

function Set-FrontendEnvironment([string]$Name, [string]$Value) {
    $originalEnvironment[$Name] = [Environment]::GetEnvironmentVariable($Name, 'Process')
    [Environment]::SetEnvironmentVariable($Name, $Value, 'Process')
}

try {
    if ($RealApi -and $MockApi) {
        throw 'Choose either -RealApi or -MockApi, not both.'
    }
    $docker = Require-Command 'docker.exe'
    $node = Require-Command 'node.exe'
    $npm = Require-Command 'npm.cmd'
    $nodeVersion = & $node --version
    if ($LASTEXITCODE -ne 0 -or $nodeVersion -notmatch '^v24\.' -or
        [version]$nodeVersion.TrimStart('v') -lt [version]'24.19.0') {
        throw 'Node.js >=24.19.0 and <25 is required; see frontend/.node-version.'
    }
    $npmVersion = & $npm --version
    if ($LASTEXITCODE -ne 0 -or [version]$npmVersion -lt [version]'12.0.2' -or
        [version]$npmVersion -ge [version]'13.0.0') {
        throw 'npm >=12.0.2 and <13 is required; see frontend/package.json.'
    }
    Assert-FrontendPortAvailable

    $dockerPlatform = & $docker info --format '{{.OSType}}'
    if ($LASTEXITCODE -ne 0) {
        throw 'Start Docker Desktop with Linux containers and try again.'
    }
    if ($dockerPlatform -ne 'linux') {
        throw 'Switch Docker Desktop to Linux containers and try again.'
    }

    if ([string]::IsNullOrWhiteSpace($EnvFile)) {
        $EnvFile = Join-Path $repository '.env'
    }
    $EnvFile = [System.IO.Path]::GetFullPath($EnvFile)
    Initialize-Environment $EnvFile
    $composeArguments = @(
        '--ansi', 'never', '--progress', 'plain',
        '--file', (Join-Path $repository 'compose.yaml'),
        '--project-name', $ProjectName,
        '--env-file', $EnvFile
    )
    $configurationJson = & $docker compose @composeArguments config --format json
    if ($LASTEXITCODE -ne 0) {
        throw 'Compose configuration is invalid. Check POSTGRES_PASSWORD and CSRF_SECRET_KEY in the environment file.'
    }
    $configuration = ($configurationJson -join "`n") | ConvertFrom-Json
    $apiPort = [int]$configuration.services.backend.ports[0].published
    $csrfCookieName = [string]$configuration.services.backend.environment.CSRF_COOKIE_NAME
    # Do not retain the resolved Compose configuration, which includes secrets.
    $configuration = $null
    $configurationJson = $null

    $vite = Join-Path $frontend 'node_modules/vite/bin/vite.js'
    if (-not (Test-Path -LiteralPath $vite -PathType Leaf)) {
        Write-Host 'Installing frontend dependencies...'
        Push-Location $frontend
        try {
            & $npm ci
            if ($LASTEXITCODE -ne 0) {
                throw 'Frontend dependency installation failed.'
            }
        }
        finally {
            Pop-Location
        }
    }

    Write-Host 'Starting database, migrations, backend and reservation expiration...'
    $composeStarted = $true
    & $docker compose @composeArguments up --build --wait --wait-timeout 120 backend order-expiration
    if ($LASTEXITCODE -ne 0) {
        throw 'Backend startup failed. Inspect docker compose logs backend order-expiration migrate.'
    }

    Set-FrontendEnvironment 'API_PROXY_TARGET' "http://127.0.0.1:$apiPort"
    Set-FrontendEnvironment 'VITE_API_BASE_URL' '/api/v1'
    Set-FrontendEnvironment 'VITE_CSRF_COOKIE_NAME' $csrfCookieName
    Set-FrontendEnvironment 'VITE_USE_MOCK_API' $(if ($MockApi) { 'true' } else { 'false' })
    Write-Host "Site: http://127.0.0.1:$FrontendPort"
    Write-Host "API docs: http://127.0.0.1:$apiPort/docs"
    if (-not $MockApi) {
        Write-Host 'Frontend uses the real API.'
    }
    else {
        Write-Host 'Frontend uses test data (-MockApi). Accounts and orders are not saved to PostgreSQL.'
    }
    Write-Host 'Press Ctrl+C to stop the project. Database data will be kept.'
    Push-Location $frontend
    try {
        # Run Node directly so Ctrl+C does not prompt to terminate an npm.cmd batch job.
        & $node $vite --host 127.0.0.1 --port $FrontendPort
        $exitCode = $LASTEXITCODE
    }
    finally {
        Pop-Location
    }
}
catch {
    Write-Host $_.Exception.Message -ForegroundColor Red
    $exitCode = 1
}
finally {
    foreach ($name in $originalEnvironment.Keys) {
        [Environment]::SetEnvironmentVariable($name, $originalEnvironment[$name], 'Process')
    }
    if ($composeStarted) {
        Write-Host 'Stopping local containers (database data is kept)...'
        & $docker compose @composeArguments down
        if ($LASTEXITCODE -ne 0) {
            Write-Warning 'Containers could not be stopped. Run docker compose down from the repository root.'
            $exitCode = 1
        }
    }
}
exit $exitCode
