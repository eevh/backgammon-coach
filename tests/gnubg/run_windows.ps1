<#
Runs the GNU Backgammon strength checks (score.py) on Windows.

The Windows build of GNU Backgammon cannot run score.py from the project folder directly:
  - it garbles non-ASCII characters in paths (such as the e-acute in "Prive"), so it cannot open the files;
  - it switches to its own install folder and does not set __file__, so score.py cannot find the positions.
This script copies score.py and the positions_*.json files to an ASCII-only temporary folder and starts
score.py there through a small wrapper that sets __file__.

Usage (from the project folder):
  powershell -File tests\gnubg\run_windows.ps1                          # score every positions_*.json
  powershell -File tests\gnubg\run_windows.ps1 -Category race           # score one category
  powershell -File tests\gnubg\run_windows.ps1 -Generate                # first make 40 positions per category
  powershell -File tests\gnubg\run_windows.ps1 -Generate -Count 80 -Category midgame
#>
param(
    [string]$Category = '',
    [switch]$Generate,
    [int]$Count = 40,
    [string]$Script = 'score.py'   # or oracle.py (rates every play at 2-ply) or score_cube.py (cube decisions in
                                   # cube_*.json); their *oracle_*.json results are copied back here
)
$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$root = Split-Path -Parent (Split-Path -Parent $here)
$all = 'bearoff', 'race', 'midgame', 'bearoff_contact', 'gammon_win', 'gammon_save'

# Find gnubg-cli.exe: PATH first, then the usual install folders.
$cli = Get-Command gnubg-cli.exe -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty Source
if (-not $cli) {
    $cli = @("$env:LOCALAPPDATA\gnubg\gnubg-cli.exe", "$env:ProgramFiles\gnubg\gnubg-cli.exe",
             "${env:ProgramFiles(x86)}\gnubg\gnubg-cli.exe") | Where-Object { Test-Path $_ } | Select-Object -First 1
}
if (-not $cli) { throw 'gnubg-cli.exe not found. Install it with: winget install --id GNU.gnubg -e' }

if ($Generate) {
    Push-Location $root
    try {
        node tools/extract.mjs
        if ($LASTEXITCODE) { throw 'tools/extract.mjs failed' }
        foreach ($c in $(if ($Category) { @($Category) } else { $all })) {
            node tests/gnubg/make_positions.cjs $c $Count
            if ($LASTEXITCODE) { throw "make_positions.cjs $c failed" }
        }
    } finally { Pop-Location }
}

$files = @(if ($Category) { Join-Path $here "positions_$Category.json" } else { Get-ChildItem $here -Filter 'positions_*.json' | ForEach-Object FullName })
if ($files.Count -eq 0 -or @($files | Where-Object { -not (Test-Path $_) }).Count) {
    throw 'No positions found. Run with -Generate, or: node tools/extract.mjs; node tests/gnubg/make_positions.cjs <category> 40'
}

# ASCII-only working folder.
$work = Join-Path ([IO.Path]::GetTempPath()) 'bgcoach-gnubg'
if ($work -match '[^\x20-\x7E]') { throw "Temporary folder '$work' contains non-ASCII characters; set TEMP to an ASCII path." }
if (Test-Path $work) { Remove-Item -Recurse -Force $work }
New-Item -ItemType Directory -Force $work | Out-Null
Copy-Item (Join-Path $here $Script) $work
Copy-Item $files $work
Get-ChildItem $here -Filter 'cube_*.json' | Copy-Item -Destination $work
Get-ChildItem $here -Filter '*oracle_*.json' | Copy-Item -Destination $work   # skipped: what is already rated

$score = Join-Path $work $Script
$wrapper = Join-Path $work 'run.py'
$lines = @()
if ($Category) { $lines += "import os; os.environ['BG_CAT'] = '$Category'" }
$lines += "p = r'$score'"
$lines += "exec(compile(open(p).read(), p, 'exec'), {'__file__': p, '__name__': '__main__'})"
Set-Content -Path $wrapper -Value $lines -Encoding Ascii

$out = & $cli -t -q -p $wrapper
# Drop GNU Backgammon's start-up banner.
$out | Where-Object { $_ -notmatch '^(GNU Backgammon \d|Copyright \(C\)|This program comes with|This is free software)' } |
    ForEach-Object { $_ }
Get-ChildItem $work -Filter '*oracle_*.json' | Copy-Item -Destination $here
if (@($out | Where-Object { $_ -cmatch '^Traceback|^\w+Error: ' }).Count) { exit 1 }
