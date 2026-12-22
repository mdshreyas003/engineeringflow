# Run from the product checkout so Git selects the project and local record.
$flow = Join-Path $PSScriptRoot 'tools/flow/flow.mjs'
$ado = Join-Path $PSScriptRoot 'tools/ado/ado.mjs'
if ($args.Count -eq 0) {
    Write-Output 'Run from your product repo. Use bugs, start ID, show ID, status or --help.'
    exit 0
}
if ($args[0] -eq 'bugs') {
    $json = & node $ado mine --top 200
    if ($LASTEXITCODE) { exit $LASTEXITCODE }
    $items = ConvertFrom-Json -InputObject ($json -join "`n") -ErrorAction Stop
    $bugs = @($items | Where-Object type -eq 'Bug')
    if (!$bugs.Count) { Write-Output 'No bugs among the first 200 open items assigned to you in this project.' }
    else { $bugs | Select-Object id, state, title }
    exit 0
}
& node $flow @args
exit $LASTEXITCODE
