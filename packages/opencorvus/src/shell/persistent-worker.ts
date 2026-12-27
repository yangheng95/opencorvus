export function posixShellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`
}

export function powerShellSingleQuote(value: string): string {
  return `'${value.replace(/'/g, "''")}'`
}

/**
 * Pure-POSIX persistent command worker loop:
 * - Duplicates the host control pipe onto FD 3 and redirects command stdin (FD 0)
 *   to `/dev/null` so child processes never block on or steal bytes from the control stream;
 * - Enables alias expansion on Bash (`shopt -s expand_aliases`) while prefixing loop
 *   primitives with `\` so user aliases cannot shadow `read` or `printf`;
 * - Emits dual-stream completion sentinels on both stdout (FD 1, carrying `$?` and `$PWD`)
 *   and stderr (FD 2) so both kernel pipes drain deterministically in FIFO order without
 *   merging stdout and stderr. A NUL terminates the path so embedded newlines survive.
 */
export const WINDOWS_POSIX_UTF8 = "chcp.com 65001 >/dev/null 2>&1 || true"

export function buildPersistentPosixWorkerScript(): string {
  return [
    `exec 3<&0 </dev/null`,
    `if [ -n "\${BASH_VERSION:-}" ]; then shopt -s expand_aliases 2>/dev/null || true; fi`,
    `if [ -n "\${MSYSTEM:-}" ] || [ "\${OSTYPE:-}" = "msys" ] || [ "\${OSTYPE:-}" = "cygwin" ]; then ${WINDOWS_POSIX_UTF8}; fi`,
    `__oc_nl='`,
    `'`,
    `__oc_had_u=0`,
    `while IFS=' ' \\read -r __oc_tag __oc_tok __oc_lines <&3; do`,
    `  [ "$__oc_tag" = "__OC_BEGIN__" ] || continue`,
    `  __oc_cmd=""`,
    `  __oc_i=0`,
    `  while [ "$__oc_i" -lt "$__oc_lines" ]; do`,
    `    IFS= \\read -r __oc_line <&3 || break 2`,
    `    if [ "$__oc_i" -eq 0 ]; then`,
    `      __oc_cmd="$__oc_line"`,
    `    else`,
    `      __oc_cmd="\${__oc_cmd}\${__oc_nl}\${__oc_line}"`,
    `    fi`,
    `    __oc_i=$((__oc_i + 1))`,
    `  done`,
    `  [ "$__oc_had_u" = 1 ] && set -u`,
    `  { eval "$__oc_cmd"; } 3<&-`,
    `  __oc_ec=$?`,
    `  case "$-" in *u*) __oc_had_u=1; set +u ;; *) __oc_had_u=0 ;; esac`,
    `  __oc_pwd="$PWD"`,
    `  if [ -n "\${MSYSTEM:-}" ] || [ "\${OSTYPE:-}" = "msys" ] || [ "\${OSTYPE:-}" = "cygwin" ]; then`,
    `    __oc_win_pwd=$(builtin pwd -W 2>/dev/null) && [ -n "$__oc_win_pwd" ] && __oc_pwd="$__oc_win_pwd"`,
    `  fi`,
    `  \\printf '\\n__OC_OUT_%s__:%d:%s\\000' "$__oc_tok" "$__oc_ec" "$__oc_pwd"`,
    `  \\printf '\\n__OC_ERR_%s__\\n' "$__oc_tok" >&2`,
    `done`,
  ].join("\n")
}

export const POWERSHELL_UTF8 =
  "[Console]::InputEncoding = [Console]::OutputEncoding = $OutputEncoding = [System.Text.UTF8Encoding]::new($false)"

/**
 * Native PowerShell (`pwsh` 7+ and Windows PowerShell 5.1) persistent command worker loop:
 * - Forces UTF-8 without BOM across Console input, output, and native pipeline `$OutputEncoding`;
 * - Dot-sources each framed command block (`. ([scriptblock]::Create($__oc_cmd)) | Out-Default`)
 *   inside the persistent session scope so `$env:*`, local variables, functions, aliases,
 *   virtual environments, and `Set-Location` working directories survive across turns;
 * - Emits the identical dual-stream `__OC_OUT_<token>__:<exitCode>:<pwd>` and `__OC_ERR_<token>__`
 *   completion sentinels as the POSIX worker.
 */
export function buildPersistentPowerShellWorkerScript(): string {
  return [
    POWERSHELL_UTF8,
    `$ErrorActionPreference = 'Continue'`,
    `$__oc_in = [System.IO.StreamReader]::new([Console]::OpenStandardInput(), [Console]::InputEncoding)`,
    `while ($true) {`,
    `  $__oc_hdr = $__oc_in.ReadLine()`,
    `  if ($null -eq $__oc_hdr) { break }`,
    `  if ($__oc_hdr -notmatch '^__OC_BEGIN__ ([A-Za-z0-9]+) (\\d+)$') { continue }`,
    `  $__oc_tok = $Matches[1]`,
    `  $__oc_n = [int]$Matches[2]`,
    `  $__oc_buf = [System.Collections.Generic.List[string]]::new($__oc_n)`,
    `  $__oc_eof = $false`,
    `  for ($__oc_i = 0; $__oc_i -lt $__oc_n; $__oc_i++) {`,
    `    $__oc_ln = $__oc_in.ReadLine()`,
    `    if ($null -eq $__oc_ln) { $__oc_eof = $true; break }`,
    `    $__oc_buf.Add($__oc_ln)`,
    `  }`,
    `  if ($__oc_eof) { break }`,
    `  $__oc_cmd = [string]::Join("` + "`n" + `", $__oc_buf)`,
    `  $__oc_err0 = $global:Error.Count`,
    `  $__oc_top0 = if ($__oc_err0 -gt 0) { $global:Error[0] } else { $null }`,
    `  $global:LASTEXITCODE = $null`,
    `  $__oc_threw = $false`,
    `  $__oc_ok = $true`,
    `  try {`,
    `    . ([scriptblock]::Create($__oc_cmd)) | Out-Default`,
    `    $__oc_ok = $?`,
    `  } catch {`,
    `    [Console]::Error.WriteLine(($_ | Out-String).TrimEnd())`,
    `    $__oc_threw = $true`,
    `  }`,
    `  if ($__oc_threw) {`,
    `    $__oc_ec = if ($null -ne $global:LASTEXITCODE -and [int]$global:LASTEXITCODE -ne 0) { [int]$global:LASTEXITCODE } else { 1 }`,
    `  } elseif ($null -ne $global:LASTEXITCODE -and [int]$global:LASTEXITCODE -ne 0) {`,
    `    $__oc_ec = [int]$global:LASTEXITCODE`,
    `  } elseif (-not $__oc_ok -or $global:Error.Count -gt $__oc_err0 -or ($global:Error.Count -gt 0 -and -not [object]::ReferenceEquals($global:Error[0], $__oc_top0))) {`,
    `    $__oc_ec = 1`,
    `  } else {`,
    `    $__oc_ec = 0`,
    `  }`,
    `  $__oc_loc = Get-Location`,
    `  $__oc_pwd = if ($__oc_loc.ProviderPath) { $__oc_loc.ProviderPath } else { $__oc_loc.Path }`,
    `  [Console]::Out.Flush()`,
    `  [Console]::Out.Write("` + "`n__OC_OUT_${__oc_tok}__:${__oc_ec}:${__oc_pwd}$([char]0)" + `")`,
    `  [Console]::Out.Flush()`,
    `  [Console]::Error.Flush()`,
    `  [Console]::Error.Write("` + "`n__OC_ERR_${__oc_tok}__`n" + `")`,
    `  [Console]::Error.Flush()`,
    `}`,
  ].join("\n")
}
