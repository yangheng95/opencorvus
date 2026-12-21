"""Independent disposable examiner. No model process is given the examiner directory."""
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile

# These extra observations are compared in the parent process. Both the historical contract
# and these functional observations must pass. No script text or source digest is scored.
OBSERVATIONS = {
    "inline-base64": """
    const input = "猫🙂 data:text/plain;base64,Yg== next data:text/plain,bravo";
    const events = [];
    const output = api.redactInlinePayloads(input, (...args) => events.push(args));
    return {events,output,plain:api.redactInlinePayloads(input)};
    """,
    "unicode-search": """
    return ['LiveΣςΩ', 'aΣaÄJ', '𐐀🙂ΕΧAMPLE','ÁñÊ42'].map(api.unicodeFuzzySearchKey);
    """,
    "text-mime": """
    return [['application/octet-stream','raw.NdJsOn'], ['application/x-ndjson; charset=UTF-8','raw'],
      ['application/jsonl','raw'], ['image/png','raw.jsonl'], ['application/octet-stream','raw.dat']]
      .map(([m,f]) => api.isDecodableText(m,f));
    """,
    "text-decoding": """
    return [[[],undefined],[[65],'text/plain; charset=windows-1252'],
      [[255,254,97,0],'text/plain; charset=utf-8'], [[254,255,0,104],'text/plain; charset=utf-8']]
      .map(([xs,mime])=>api.textEncoding(Uint8Array.from(xs),mime));
    """,
    "candlestick-series": """
    const top = 8640000000000;
    return [api.CANDLESTICK_MAX_TIME, ...[[20,top,7],[4,top+1,4],[2,2,top+1],[top,top]]
       .map(xs=>{const src=xs.map(time=>({time}));return [api.projectCandlestickSeries(src),src]})];
    """,
    "error": """
    const z = (await import('zod')).default;
    const E = api.NamedError.create('LedgerObservation',z.unknown());
    const value = Object.create(null); value.payload=value;
    const instance = new E(value);
    return [instance.message,...[null,undefined,5,{},instance,instance.toObject()].map(x=>E.isInstance(x))];
    """,
    "changelog": """
    const input=['## 0.7.4 - 2026-10-06','','### zh-CN','','#### 新增','','~~~sql','~~~info',
      '#### literal','~~~~','','### en-US','','#### Changes','','\u0060\u0060\u0060hi\u0060\u0060\u0060 here'].join('\\n');
    const e=api.parseChangelog(input)[0];
    return [api.standaloneReleaseNotes(e,'zh-CN'),api.standaloneReleaseNotes(e,'en-US')];
    """,
    "node-runtime": """
    return ['D:\\\\repo\\\\BuN.ExE','/opt/bin/BUN','D:\\\\bun.exe\\\\node.exe',
        'C:/x\\\\bun','/usr/lib/bun-x'].map(x=>api.isBunExecutable(x));
    """,
}


def isolated(root, directory, cmd):
    command = ["bwrap", "--unshare-all", "--die-with-parent", "--new-session", "--clearenv",
               "--setenv", "PATH", "/usr/bin:/bin", "--setenv", "HOME", "/tmp",
               "--tmpfs", "/tmp", "--proc", "/proc", "--dev", "/dev"]
    for name in ("/usr", "/bin", "/lib", "/lib64"):
        if Path(name).exists():
            command += ["--ro-bind", name, name]
    command += ["--ro-bind", str(directory), "/case", "--chdir", "/case",
                "--ro-bind", str((root / "bin/bun").resolve()), "/bun"]
    for name in ("zod", "content-type"):
        dep = root / "app/packages/util/node_modules" / name
        command += ["--ro-bind", str(dep.resolve(strict=True)), "/case/node_modules/" + name]
    # The surrounding shell, data directory and model credentials are outside these mounts.
    return subprocess.run(command + ["/bun", *cmd], capture_output=True, timeout=30, env={"PATH": os.environ["PATH"]})


def run_checker(root, case, submission):
    family = case["family"]
    origin = root / "cases" / family
    with tempfile.TemporaryDirectory(dir=root, prefix="exam-") as tmp:
        workspace = Path(tmp)
        shutil.copytree(origin / "initial", workspace, dirs_exist_ok=True)
        (workspace / case["src"]).write_bytes(submission)
        (workspace / "node_modules").mkdir()
        for lib in ("zod", "content-type"):
            (workspace / "node_modules" / lib).mkdir()
        probe = ("import * as api from './" + case["src"] + "';\nasync function sample(){\n" +
                 OBSERVATIONS[family] + "\n}\nconsole.log(JSON.stringify(await sample()))")
        (workspace / "observe.ts").write_text(probe, encoding="utf8")
        observed = isolated(root, workspace, ["./observe.ts"])
        try:
            value = json.loads(observed.stdout) if observed.returncode == 0 else None
        except (ValueError, UnicodeError):
            value = None
        (workspace / "observe.ts").unlink()
        shutil.copytree(origin / "judge", workspace, dirs_exist_ok=True)
        result = isolated(root, workspace, ["test", "./" + case["test"]])
        stderr = result.stderr.decode(errors="replace")
        if stderr.startswith("bwrap:"):
            raise RuntimeError(stderr[:150])
        totals = dict((label, int(n)) for n, label in re.findall(r"^\s*(\d+) (pass|fail|skip)\s*$", stderr, re.M))
        return dict(code=result.returncode, passed=totals.get("pass", 0), failed=totals.get("fail", 0),
                    skipped=totals.get("skip", 0), observed=value)


def grade(actual, reference):
    contract = (actual["code"] == 0 and actual["passed"] == reference["passed"]
                and actual["failed"] == 0 and actual["skipped"] == 0)
    # JSON types are part of the contract, in particular true and 1 differ.
    behavior = json.dumps(actual["observed"], sort_keys=True) == json.dumps(reference["observed"], sort_keys=True)
    return dict(contract=contract, behavior=behavior, passedChecks=actual["passed"],
                failedChecks=actual["failed"], success=int(contract and behavior))


def calibrate(root, cases):
    calibration = {}
    for case in cases:
        family = case["family"]
        repo = root / "cases" / family
        old = run_checker(root, case, (repo / "initial" / case["src"]).read_bytes())
        fixed = run_checker(root, case, (repo / "answer" / case["src"]).read_bytes())
        if fixed["code"] or not fixed["passed"] or fixed["failed"] or fixed["skipped"] or fixed["observed"] is None:
            raise ValueError(f"Unverified reference for {family}: {fixed!r}")
        parent = grade(old, fixed)
        if parent["success"]:
            raise ValueError("Uninformative examiner: " + family)
        calibration[family] = dict(reference=fixed, parent=parent)
        print(family, fixed["passed"], parent)
    return calibration


if __name__ == "__main__":
    base = Path.cwd()
    data = calibrate(base, json.loads((base / "cases/manifest.json").read_text()))
    (base / "reference.json").write_text(json.dumps(data, indent=2))
