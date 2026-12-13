# Optional manual audit; not used by the Worker. Windows PowerShell 5.1+.
param([Parameter(Mandatory=$true)][ValidatePattern('^[0-9a-fA-F]{32}$')][string]$AccountId)
$ErrorActionPreference = 'Stop'
$secure = Read-Host 'Cloudflare Pages read-only API token' -AsSecureString
$token = ([System.Management.Automation.PSCredential]::new('token',$secure)).GetNetworkCredential().Password
$headers = @{ Authorization = "Bearer $token" }
$base = "https://api.cloudflare.com/client/v4/accounts/$AccountId/pages"
$now = [DateTime]::UtcNow
$start = [DateTime]::new($now.Year,$now.Month,1,0,0,0,[DateTimeKind]::Utc)
$end = $start.AddMonths(1)
function Get-PagesItems([string]$Path,[int]$Size) {
    $page = 1
    do {
        $response = Invoke-RestMethod -Uri "${base}${Path}?page=$page&per_page=$Size" -Headers $headers -Method Get
        if (-not $response.success -or $null -eq $response.result_info.total_pages) { throw 'Incomplete Cloudflare response' }
        $totalPages = [int]$response.result_info.total_pages
        if ($totalPages -lt 0 -or $totalPages -gt 1000) { throw 'Unexpected pagination' }
        foreach ($item in $response.result) { if ($null -ne $item) { $item } }
        $page++
    } while ($page -le $totalPages)
}
try {
    $projects = @(Get-PagesItems '/projects' 10)
    $report = foreach ($project in $projects) {
        $name = [string]$project.name
        if (-not $name) { throw 'Invalid project name' }
        $seen = @{}; $production = 0; $preview = 0; $other = 0; $skipped = 0
        foreach ($d in (Get-PagesItems ('/projects/'+[Uri]::EscapeDataString($name)+'/deployments') 25)) {
            if (-not $d.id -or -not $d.created_on) { throw 'Invalid deployment record' }
            if ($seen.ContainsKey([string]$d.id)) { continue }; $seen[[string]$d.id] = $true
            $created = ([DateTimeOffset]::Parse([string]$d.created_on)).UtcDateTime
            if ($created -lt $start -or $created -ge $end) { continue }
            if ($d.is_skipped -eq $true -or $d.latest_stage.status -eq 'skipped') { $skipped++; continue }
            switch ($d.environment) { 'production' {$production++} 'preview' {$preview++} default {$other++} }
        }
        [PSCustomObject]@{ Project=$name; Production=$production; Preview=$preview; Other=$other; Skipped=$skipped; EstimatedBuilds=($production+$preview+$other) }
    }
    $report | Format-Table -AutoSize
    $total = ($report | Measure-Object -Property EstimatedBuilds -Sum).Sum
    Write-Host ('UTC month {0:yyyy-MM}: {1} visible estimated builds; not an authoritative quota counter.' -f $start,$total)
} finally { Remove-Variable token,headers,secure -ErrorAction SilentlyContinue }
