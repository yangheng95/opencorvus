import { expect, test } from "bun:test"
import { Database } from "bun:sqlite"
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { NodeProcess } from "../packages/util/src/process-node"

const deployment = path.resolve(import.meta.dir, "../deploy/racknerd")
const bash = process.platform === "win32"
  ? process.env.OPENCORVUS_GIT_BASH_PATH ?? path.join(process.env.ProgramFiles!, "Git/bin/bash.exe")
  : "bash"

async function exercise(root: string, program: string) {
  await writeFile(path.join(root, "exercise.sh"), "set -euo pipefail\n" + program)
  const result = await NodeProcess.run({
    cwd: root,
    command: { executable: bash, args: ["exercise.sh"] },
    env: { ...process.env, MSYS: "winsymlinks:nativestrict" },
    nothrow: true,
    windowsHide: true,
    deadlineAt: Date.now() + 120_000,
    maxOutputBytes: 1024 * 1024,
  })
  const stderr = Buffer.from(result.stderr).toString()
  expect(result.receipt.exitCode, stderr).toBe(0)
  return { lines: Buffer.from(result.stdout).toString().trim().split(/\r?\n/), stderr }
}

function seed(root: string, file: string, value: string) {
  const db = new Database(path.join(root, file))
  try {
    db.run("CREATE TABLE publication (identity TEXT)")
    db.run("INSERT INTO publication VALUES (?)", [value])
  } finally {
    db.close()
  }
}

test("weekly publication recovers at each boundary and retains seven daily and four weekly restorations", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "oc-backup-"))
  try {
    seed(root, "registry.sqlite3", "verified publication")
    await writeFile(path.join(root, "backup.sh"), await readFile(path.join(deployment, "opencorvus-registry-backup"), "utf8"))
    const result = await exercise(root, String.raw`
      export OPENCORVUS_STATE_ROOT="$PWD" OPENCORVUS_REGISTRY_CONTROL="$PWD/control"
      mkdir -p blobs/sha256/ab
      echo archive > blobs/sha256/ab/object.zip
      cat > control <<'SH'
#!/usr/bin/env bash
set -eu
test "$1" = backup
bun -e 'import { Database } from "bun:sqlite"; const db=new Database(process.argv[1]); db.run("VACUUM INTO ?",[process.argv[2]]); db.close()' "$3" "$7"
SH
      chmod +x control
      # Git Bash lacks flock and POSIX directory modes. Exercise the real commands on Linux.
      case "$OSTYPE" in
        msys*)
          flock() { test "$3" = 9; }
          install() { test "$1" = -d && mkdir -p -- "$4"; }
          export -f flock install
          ;;
      esac
      export OPENCORVUS_BACKUP_WEEK=2026-W08 OPENCORVUS_BACKUP_STAMP=2026-01-08T000000Z
      weekly=backups/weekly-2026-W08.sqlite3
      for boundary in blobs.sha256 sha256 database; do
        export boundary
        mv() {
          command mv "$@"
          local destination
          for destination in "$@"; do :; done
          case "$boundary:$destination" in
            blobs.sha256:*/weekly-*.sqlite3.blobs.sha256|sha256:*/weekly-*.sqlite3.sha256|database:*/weekly-*.sqlite3) exit 73 ;;
          esac
        }
        export -f mv
        rm -f -- "$weekly" "$weekly.sha256" "$weekly.blobs.sha256"
        outcome=0
        bash backup.sh || outcome=$?
        echo "$boundary $outcome"
        unset -f mv
        bash backup.sh
        (cd backups && sha256sum --check --status weekly-2026-W08.sqlite3.sha256)
        sha256sum --check --status "$weekly.blobs.sha256"
      done
      # Legacy database-first publication, then a repeated invocation in the same week.
      rm -f -- "$weekly.blobs.sha256"
      bash backup.sh
      for n in 01 02 03 04 05 06 07; do
        daily=$(printf 'daily-2026-01-%sT000000Z.sqlite3' "$n")
        week="weekly-2026-W$n.sqlite3"
        for file in "$daily" "$week"; do
          cp "$weekly" "backups/$file"
          cp "$weekly.blobs.sha256" "backups/$file.blobs.sha256"
          (cd backups && sha256sum "$file" > "$file.sha256")
        done
      done
      echo partial > backups/daily-2026-01-09T000000Z.sqlite3
      echo partial > backups/weekly-2026-W09.sqlite3
      bash backup.sh
    `)
    expect(result.lines).toEqual(["blobs.sha256 73", "sha256 73", "database 73"])
    const backups = path.join(root, "backups")
    const retained = (await readdir(backups)).filter(file => file.endsWith(".sqlite3.sha256")).sort()
    expect(retained).toEqual([
      ...["02", "03", "04", "05", "06", "07", "08"].map(n => `daily-2026-01-${n}T000000Z.sqlite3.sha256`),
      ...["05", "06", "07", "08"].map(n => `weekly-2026-W${n}.sqlite3.sha256`),
    ])
    for (const name of retained) {
      const file = path.join(backups, name.slice(0, -7))
      const db = new Database(file, { readonly: true })
      try {
        expect(db.query("SELECT identity FROM publication").get()).toEqual({ identity: "verified publication" })
        expect(await readFile(file + ".blobs.sha256", "utf8")).toMatch(/^[a-f0-9]{64} [ *]blobs\/sha256\/ab\/object\.zip\n$/)
      } finally {
        db.close()
      }
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}, 150_000)

test("consecutive rollbacks restore current, previous, runnable payload and the matching database", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "oc-rollback-"))
  try {
    const activator = await readFile(path.join(deployment, "opencorvus-activate-release"), "utf8")
    const functions = activator.slice(activator.indexOf("service_stop() {"), activator.indexOf('if [ "$#" -eq 2 ]'))
    await writeFile(path.join(root, "activation.sh"), functions)
    for (const id of ["a", "b", "c"]) seed(root, id + ".db", id)
    const result = await exercise(root, String.raw`
      source ./activation.sh
      ROOT=$PWD RELEASES=$PWD/releases ROLLBACKS=$PWD/evidence
      CURRENT=$PWD/current PREVIOUS=$PWD/previous DATABASE=$PWD/registry.sqlite3
      CADDY_CONFIG=$PWD/Caddyfile SYSTEMD_UNIT=$PWD/unit ACTIVATOR_INSTALL=$PWD/installed
      SERVICE_USER="" SYSTEMCTL=service_event SERVICE=web BACKUP_TIMER=timer
      mkdir releases evidence
      service_event() {
        echo "$*" >> events
        if [ "$1" = restart ]; then node "$CURRENT/server/opencorvus-web.mjs" > running; fi
      }
      check() {
        local active=$1 previous=$2 prior=none
        test "$(readlink "$CURRENT")" = "releases/$active"
        if [ -L "$PREVIOUS" ]; then prior=$(readlink "$PREVIOUS"); prior=$(basename "$prior"); fi
        test "$prior" = "$previous"
        local label
        label=$(printf '%.1s' "$active")
        cmp "$DATABASE" "$label.db"
        printf '%s %.1s %s\n' "$label" "$prior" "$(tr -d '\r\n' < running)"
      }
      a=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-aaaaaaaaaaaaaaaa
      b=bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb-bbbbbbbbbbbbbbbb
      c=cccccccccccccccccccccccccccccccccccccccc-cccccccccccccccc
      for id in "$a" "$b" "$c"; do
        label=$(printf '%.1s' "$id")
        old=$(readlink "$CURRENT" || true)
        saved="$ROLLBACKS/pre-$id"
        save_predecessor "$id" "$old"
        echo disabled > "$saved.service-enabled"
        echo disabled > "$saved.backup-timer-enabled"
        touch "$saved.Caddyfile" "$saved.opencorvus-activate-release" "$saved.opencorvus-web.service"
        if [ -n "$old" ]; then
          cp "$DATABASE" "$saved.sqlite3"
          sha256sum "$saved.sqlite3" > "$saved.sqlite3.sha256"
        else
          touch "$saved.database-absent"
        fi
        mkdir -p "releases/$id/server"
        echo "console.log('$label')" > "releases/$id/server/opencorvus-web.mjs"
        cp "$label.db" "$DATABASE"
        restore_pointer "$CURRENT" "releases/$id" "$ROOT/new"
        restore_pointer "$PREVIOUS" "$old" "$ROOT/prior"
        service_start
        if [ -n "$old" ]; then check "$id" "$(basename "$old")"; else check "$id" none; fi
      done
      restore_pointer "$PREVIOUS" "releases/$c" "$ROOT/bad"
      if rollback_release "$c" "$(readlink "$PREVIOUS")"; then exit 91; else echo "rejected $?"; fi
      check "$c" "$c"
      restore_pointer "$PREVIOUS" "releases/$b" "$ROOT/good"
      rollback_release "$c" "$(readlink "$PREVIOUS")"
      check "$b" "$a"
      rollback_release "$b" "$(readlink "$PREVIOUS")"
      check "$a" none
      mv "$ROLLBACKS/pre-$a.predecessor" first.saved
      if rollback_release "$a" ""; then exit 92; else echo "missing evidence $?"; fi
      check "$a" none
      mv first.saved "$ROLLBACKS/pre-$a.predecessor"
      rollback_release "$a" ""
      echo "first release reverted"
    `)
    expect(result.stderr).toContain("inconsistent rollback predecessor evidence")
    expect(result.stderr).toContain("missing rollback predecessor evidence")
    expect(result.lines).toEqual(["a n a", "b a b", "c b c", "rejected 1", "c c c", "b a b", "a n a", "missing evidence 1", "a n a", "first release reverted"])
    expect((await readFile(path.join(root, "events"), "utf8")).split("\n").filter(row => row === "stop web")).toHaveLength(3)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}, 150_000)
