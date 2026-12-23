#!/usr/bin/env python3
"""Compares the speed of two release builds of the server under a fixed load.

  script/measure-load.py <today's server> <the other server>

Temporary, for a branch that is never merged. It seeds one workspace, then
runs six rounds. Each round starts three servers one after another, each on
a fresh copy of the seeded database: today's build, the other build, and a
copy of today's build as the control. The six rounds use the six possible
orders. The control's ratios to today's build show the noise of the machine.

Needs ab, psql, curl and jq, and Postgres at 127.0.0.1:5432 with the user and
password "aquamarine". Exits 1 when any request is not answered with 2xx.
"""
import atexit
import csv
import hashlib
import itertools
import json
import os
import re
import secrets
import shutil
import statistics
import subprocess
import sys
import tempfile
import time
import urllib.request

PORT = 3971
URL = f"http://127.0.0.1:{PORT}"
SEEDED = "load_seeded"
RUN = "load_run"
TICKS = os.sysconf("SC_CLK_TCK")
WORK = tempfile.mkdtemp(prefix="measure-load-")
ENV = {
    "PATH": os.environ["PATH"],
    "HOME": WORK,
    "AQUAMARINE_ENV": "development",
    "AQUAMARINE_BIND": f"127.0.0.1:{PORT}",
    "AQUAMARINE_LOG": "warn",
    "AQUAMARINE_MAIL_DIR": os.path.join(WORK, "mail"),
    "AQUAMARINE_WEB_DIST": os.path.abspath("clients/app/dist"),
    "AQUAMARINE_ENCRYPTION_PRIMARY_KEY": secrets.token_hex(32),
    "AQUAMARINE_ENCRYPTION_KEY_DERIVATION_SALT": secrets.token_hex(32),
}


def psql(database, *statements):
    command = ["psql", "-h", "127.0.0.1", "-U", "aquamarine", "-d", database, "-v", "ON_ERROR_STOP=1", "-qtA"]
    for statement in statements:
        command += ["-c", statement]
    env = {**os.environ, "PGPASSWORD": "aquamarine"}
    return subprocess.run(command, check=True, text=True, stdout=subprocess.PIPE, env=env).stdout.strip()


def start(binary, database):
    log = open(os.path.join(WORK, "server.log"), "a")
    env = {**ENV, "DATABASE_URL": f"postgres://aquamarine:aquamarine@127.0.0.1:5432/{database}"}
    server = subprocess.Popen([binary], env=env, stdout=log, stderr=log)
    atexit.register(server.kill)
    for _ in range(300):
        if server.poll() is not None:
            break
        try:
            urllib.request.urlopen(f"{URL}/up", timeout=2)
            return server
        except OSError:
            time.sleep(0.2)
    server.kill()
    print(open(log.name).read(), file=sys.stderr)
    sys.exit(f"{binary} did not answer /up")


def stop(server):
    server.terminate()
    try:
        server.wait(20)
    except subprocess.TimeoutExpired:
        server.kill()
        server.wait()


def cpu_seconds(pid):
    with open(f"/proc/{pid}/stat") as stat:
        fields = stat.read().rsplit(")", 1)[1].split()
    return (int(fields[11]) + int(fields[12])) / TICKS


def seed(binary):
    psql("postgres", f"DROP DATABASE IF EXISTS {SEEDED} WITH (FORCE)", f"CREATE DATABASE {SEEDED}")
    server = start(binary, SEEDED)
    token = secrets.token_hex(18)
    digest = hashlib.sha256(token.encode()).hexdigest()
    account = psql(SEEDED, f"""
        WITH identity AS (
          INSERT INTO identities (email_address, created_at, updated_at) VALUES ('load@example.com', now(), now()) RETURNING id
        ), person AS (
          INSERT INTO users (identity_id, name, timezone, created_at, updated_at) SELECT id, 'Kim', 'UTC', now(), now() FROM identity RETURNING id
        ), workspace AS (
          INSERT INTO accounts (name, preferences, onboarded_at, created_at, updated_at) VALUES ('Load', '{{"timezone": "UTC"}}', now(), now(), now()) RETURNING id
        ), member AS (
          INSERT INTO memberships (user_id, account_id, role, created_at, updated_at) SELECT person.id, workspace.id, 2, now(), now() FROM person, workspace
        ), session AS (
          INSERT INTO sessions (identity_id, token, kind, name, interactive, created_at, updated_at) SELECT id, '{digest}', 'device', 'Load', true, now(), now() FROM identity
        )
        SELECT id FROM workspace""")
    subprocess.run(["bash", "script/perf-baseline.sh", "fixtures", URL, token, account], check=True)
    note = psql(SEEDED, "SELECT id FROM pages WHERE title = 'Perf long note'")
    if not note:
        sys.exit("the long note was not created")
    stop(server)
    psql(SEEDED, "VACUUM ANALYZE")
    return token, account, note


def load(server, headers, name, path, requests, clients, body=None):
    times = os.path.join(WORK, "times.csv")
    command = ["ab", "-q", "-l", "-k", "-n", str(requests), "-c", str(clients), "-e", times, *headers]
    if body:
        command += ["-T", "application/json", "-p", body]
    before = cpu_seconds(server.pid)
    out = subprocess.run([*command, f"{URL}/api/v1{path}"], check=True, text=True, stdout=subprocess.PIPE).stdout
    cpu = max(cpu_seconds(server.pid) - before, 1 / TICKS)
    complete = re.search(r"^Complete requests:\s+(\d+)", out, re.M)
    if "Non-2xx responses" in out or not complete or int(complete[1]) != requests:
        with open(os.path.join(WORK, "server.log")) as log:
            print(log.read()[-5000:], file=sys.stderr)
        sys.exit(f"{name}: not every request was answered with 2xx\n{out}")
    with open(times) as rows:
        served = {row[0]: float(row[1]) for row in list(csv.reader(rows))[1:]}
    return {"cpu": 1000 * cpu / requests, "p50": served["50"], "p95": served["95"]}


def main():
    today, other = map(os.path.abspath, sys.argv[1:3])
    control = os.path.join(WORK, "control-server")
    shutil.copy2(today, control)
    binaries = {"today": today, "other": other, "control": control}
    token, account, note = seed(today)
    headers = ["-H", f"Authorization: Bearer {token}", "-H", f"X-Aquamarine-Account: {account}", "-H", "Accept: application/json"]
    bodies = {}
    for kind, fields in {
        "note": {"title": "Load note", "body": "## Heading\n\nA paragraph with **bold**, a [[Perf short note]] link and #tag.\n\n- [ ] A checkbox\n\n" * 40},
        "task": {"title": "Load task", "duration_minutes": 30, "priority": 2},
    }.items():
        bodies[kind] = os.path.join(WORK, f"{kind}.json")
        with open(bodies[kind], "w") as file:
            json.dump(fields, file)
    # Writes come last and one at a time: they change what the reads return.
    endpoints = [
        ("GET /me", "/me", 4000, 2, None),
        ("GET /today", "/today", 1500, 2, None),
        ("GET /tasks", "/tasks", 300, 2, None),
        ("GET /pages", "/pages", 2000, 2, None),
        ("GET /pages/:id", f"/pages/{note}", 1500, 2, None),
        ("GET /search", "/search?q=typical", 600, 2, None),
        ("POST /tasks", "/tasks", 500, 1, bodies["task"]),
        ("POST /pages", "/pages", 300, 1, bodies["note"]),
    ]

    rounds = []
    for number, order in enumerate(itertools.permutations(binaries), 1):
        results = {}
        for which in order:
            psql("postgres", f"DROP DATABASE IF EXISTS {RUN} WITH (FORCE)",
                 f"CREATE DATABASE {RUN} TEMPLATE {SEEDED}", "CHECKPOINT")
            server = start(binaries[which], RUN)
            for name, path, requests, clients, body in endpoints:
                if not body:
                    load(server, headers, name, path, max(requests // 10, 20), clients)
            results[which] = {}
            for name, path, requests, clients, body in endpoints:
                got = load(server, headers, name, path, requests, clients, body)
                results[which][name] = got
                print(f"RESULT round {number}, {which}, {name}: cpu {got['cpu']:.3f} ms, "
                      f"p50 {got['p50']:.3f} ms, p95 {got['p95']:.3f} ms", flush=True)
            stop(server)
        rounds.append(results)

    names = [endpoint[0] for endpoint in endpoints]
    lines = ["Change against today's build, median of six rounds (lowest to highest). The control is today's build again.", "",
             "| Endpoint | Measure | Today | Other build | Control |", "|---|---|---|---|---|"]

    def row(name, label, value, unit=" ms"):
        cells = []
        for which in ("other", "control"):
            changes = [100 * (value(r[which]) / value(r["today"]) - 1) for r in rounds]
            cells.append(f"{statistics.median(changes):+.1f}% ({min(changes):+.1f} to {max(changes):+.1f})")
        middle = statistics.median(value(r["today"]) for r in rounds)
        lines.append(f"| {name} | {label} | {middle:.3f}{unit} | {cells[0]} | {cells[1]} |")

    for name in names:
        for key, label in (("cpu", "server CPU"), ("p50", "median time"), ("p95", "95th percentile")):
            row(name, label, lambda run: run[name][key])
    # The mean of the endpoints' ratios to the first round, so that no slow
    # endpoint outweighs the others.
    base = rounds[0]["today"]
    for key, label in (("cpu", "server CPU"), ("p50", "median time"), ("p95", "95th percentile")):
        row("All, equal weight", label, lambda run: statistics.mean(run[n][key] / base[n][key] for n in names), "")
    print("\n".join(lines))
    if summary := os.environ.get("GITHUB_STEP_SUMMARY"):
        with open(summary, "a") as file:
            file.write("\n".join(lines) + "\n")


main()
