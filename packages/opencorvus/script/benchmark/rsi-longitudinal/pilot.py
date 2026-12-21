"""Cold matched historical pilot. No official trial or release can be started by this file."""
import concurrent.futures
import json
import os
from pathlib import Path
import random
import shutil
import sqlite3
import subprocess
import time
from urllib import error, parse, request
import uuid

from judge import grade, run_checker

MODEL = "gpt-6.1-sol"
REPETITIONS = 3
ROOT = Path.cwd()


def dump(p, obj):
    tmp = p.with_suffix(".tmp")
    tmp.write_text(json.dumps(obj, indent=2, ensure_ascii=False) + "\n", encoding="utf8")
    tmp.replace(p)


def load(path):
    return json.loads(path.read_text(encoding="utf8"))


def order(families, seed):
    rng = random.Random(seed)
    pairs = [(fam, rep) for fam in families for rep in range(1, REPETITIONS + 1)]
    rng.shuffle(pairs)
    return [{"family": fam, "rep": rep, "order": rng.choice(["LR", "RL"])} for fam, rep in pairs]


def host(side):
    home = ROOT / ("host-" + side)
    info = load(home / "ready.json")
    url = parse.urlsplit(info["url"])
    if (url.scheme, url.hostname, info["credential"], info["model"], info["catalog"], info["streaming"]) != (
        "http", "127.0.0.1", "usable", MODEL, "projected", True
    ):
        raise ValueError("Pilot host preflight mismatch")
    return home, info["url"]


def api(url, route, directory, body, timeout=60):
    endpoint = url + route + "?" + parse.urlencode({"directory": str(directory)})
    req = request.Request(endpoint, data=json.dumps(body).encode() if body is not None else None,
                          headers={"Content-Type": "application/json"})
    with request.urlopen(req, timeout=timeout) as response:
        return json.load(response)


def facts(home, session):
    with sqlite3.connect(f"file:{home}/runtime/data/opencorvus.db?mode=ro", uri=True) as db:
        db.row_factory = sqlite3.Row
        bill = dict(db.execute("""SELECT count(*) receipts,coalesce(sum(total_tokens),0) tokens,
            sum(cost_usd) costUsd, min(model_id) firstModel,max(model_id) lastModel
            FROM provider_usage_event WHERE session_id=?""", (session,)).fetchone())
        pin = db.execute("""SELECT json_extract(payload,'$.global_commit'),json_extract(payload,'$.project_commit')
            FROM session_event WHERE session_id=? AND json_extract(payload,'$.control_kind')='genome_pin'
            ORDER BY seq LIMIT 1""", (session,)).fetchone()
        tools = dict(db.execute("""SELECT json_extract(t.data,'$.tool'),count(*) FROM tool_part_request t
            JOIN message m ON m.id=t.message_id WHERE m.session_id=? GROUP BY 1""", (session,)))
    calls = [w for w in load(home / "wire.json") if w.get("session") == session]
    return dict(**bill, pin=list(pin) if pin else None, tools=tools, requests=len(calls),
                streamed=sum(w["streaming"] and w["model"] == MODEL and w["status"] == 200
                             and w.get("terminal") == "eof" for w in calls))


def trial(index, side, case):
    home, url = host(side)
    output = ROOT / "attempts" / f"{index:02d}-{side}.json"
    if output.exists():
        previous = load(output)
        if previous["state"] == "started":
            raise RuntimeError("Interrupted attempt requires receipt reconciliation")
        return previous["state"]
    identity = uuid.uuid4().hex
    directory = home / "work" / identity
    initial = ROOT / "cases" / case["family"] / "initial"
    shutil.copytree(initial, directory)
    for cmd in (["init", "-q"], ["add", "--", "packages"],
                ["-c", "user.name=Pilot", "-c", "user.email=pilot@example.invalid",
                 "commit", "-qm", "Initial workspace " + identity]):
        subprocess.run(["git", *cmd], cwd=directory, check=True)
    session = api(url, "/session", directory, {"kind": "assistant"})["id"]
    rec = dict(state="started", session=session, project=identity, family=case["family"], side=side)
    dump(output, rec)
    prompt = (f"Update {case['src']} in this workspace. {case['task']} "
              "Make the change directly in that file. Keep it self-contained and compatible with existing callers. "
              "Only source files are provided. The workspace allows file reading and editing, with no shell or network. "
              "Summarize the change briefly.")
    body = dict(messageID="msg_" + uuid.uuid4().hex[:20], agent="work",
                model=dict(providerID="openai", modelID=MODEL), parts=[dict(type="text", text=prompt)])
    started = time.monotonic()
    try:
        response = api(url, f"/session/{session}/message", directory, body, timeout=180)
        info = response["info"]
        rec["state"] = "provider_error" if info.get("error") else "completed"
        rec["finish"] = info.get("finish")
    except TimeoutError:
        rec["state"] = "timeout"
        api(url, f"/session/{session}/abort", directory, {})
    except error.HTTPError as exc:
        rec["state"] = "http_" + str(exc.code)
    rec["seconds"] = round(time.monotonic() - started, 3)
    if rec["seconds"] > 180:
        rec["state"] = "timeout"
    rec.update(facts(home, session))
    if rec["requests"] > 20:
        rec["state"] = "step_limit"
    target = directory / case["src"]
    if target.resolve() != target or not target.is_file() or target.stat().st_nlink != 1:
        rec["state"] = "invalid_artifact"
    else:
        shutil.copyfile(target, output.with_suffix(".ts"))
    dump(output, rec)
    return rec["state"]


def run(cases):
    if set(load(ROOT / "reference.json")) != set(cases) or len(cases) != 8:
        raise ValueError("Calibrate all eight historical families first")
    for side in "LR":
        host(side)
    plan = ROOT / "plan.json"
    if not plan.exists():
        seed = int.from_bytes(os.urandom(8), "big")
        dump(plan, dict(seed=str(seed), pairs=order(cases, seed)))
    frozen = load(plan)
    if frozen["pairs"] != order(cases, int(frozen["seed"])):
        raise ValueError("Pair allocation differs from the frozen design")
    (ROOT / "attempts").mkdir(exist_ok=True)
    with concurrent.futures.ThreadPoolExecutor(max_workers=2) as workers:
        for i, pair in enumerate(frozen["pairs"], 1):
            trials = [workers.submit(trial, i, side, cases[pair["family"]]) for side in pair["order"]]
            states = [t.result() for t in trials]
            print(i, pair["family"], states, flush=True)
            if any(state.startswith("http_") or state == "provider_error" for state in states):
                raise RuntimeError("Inspect infrastructure before proceeding")


def examine(cases):
    frozen = load(ROOT / "plan.json")
    reference = load(ROOT / "reference.json")
    rows = []
    for i, pair in enumerate(frozen["pairs"], 1):
        for side in pair["order"]:
            file = ROOT / "attempts" / f"{i:02d}-{side}.json"
            receipt = load(file)
            family = pair["family"]
            if receipt["state"] == "started" or receipt["family"] != family or receipt["side"] != side:
                raise RuntimeError("Unsettled or mismatched slot")
            row = {k: v for k, v in receipt.items() if k not in ("session", "project")}
            row.update(pair=i, rep=pair["rep"], success=0)
            if receipt["state"] == "completed":
                result = run_checker(ROOT, cases[family], file.with_suffix(".ts").read_bytes())
                row.update(grade(result, reference[family]["reference"]))
            rows.append(row)
    dump(ROOT / "graded.json", rows)


if __name__ == "__main__":
    import argparse
    p = argparse.ArgumentParser()
    p.add_argument("phase", choices=["run", "examine"])
    phase = p.parse_args().phase
    manifest = {c["family"]: c for c in load(ROOT / "cases/manifest.json")}
    (run if phase == "run" else examine)(manifest)
