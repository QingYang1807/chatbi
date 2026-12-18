"""Run ChatBI's actual backup, permission checks and a corrupt-copy drill in a disposable directory."""
import argparse
import datetime
import json
import os
from pathlib import Path
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import time

ROOT = Path(__file__).resolve().parent.parent
# A fresh process opens each database. Requests go directly to the local API handler.
# No live cookies, environment model settings, HTTP listener or production path are involved.
PROBE = r"""
import assert from "node:assert/strict"
import { Database } from "bun:sqlite"
import { api } from "./server/api"
const db = new Database(Bun.env.PROBE_DB, {create:true, strict:true})
const route = api(db)
const create = Bun.env.PROBE_STEP === "create"

async function account(name) {
  let cookie = ""
  async function call(path, body, expected = 200) {
    const response = await route(new Request("http://127.0.0.1/api/"+path, {
      method: body===undefined?"GET":"POST",
      headers: {cookie,"Content-Type":"application/json"},
      body: JSON.stringify(body)
    }))
    assert.equal(response.status,expected,path)
    const token=response.headers.get("Set-Cookie")
    if(token) cookie=token.split(";")[0]
    return response.json()
  }
  await call("auth/session")
  const profile=await call(create?"auth/register":"auth/login", {
    name,email:name+"@example.test",password:"local-fixture-password"
  })
  if(!create) await call("spaces/switch",{id:profile.spaces.find(s=>s.kind==="team").id})
  return call
}

const owner=await account("manager")
const reader=await account("reader")
if(create){
  await owner("spaces/create",{name:"恢复演练"})
  const upload=async(name)=>{
    const sample=await Bun.file("docs/prompts/fixtures/"+name+".csv").text()
    const matrix=sample.trim().split(/\r?\n/).map(line=>line.split(","))
    return owner("import",{name,columns:matrix[0],rows:matrix.slice(1)})
  }
  const orders=await upload("订单")
  const customers=await upload("客户")
  const linked=await owner("link", {id:orders.id,version:orders.version,source:customers.id,field:"c3",key:"c1"})
  const invite=await owner("access/invite",{
    dataset:linked.id,version:linked.version,filter:{field:"dim_2.c2",value:"华南"},hidden:["data.c7"]
  })
  await reader("spaces/join",{code:invite.code})
}
const workspace=await reader("workspace")
assert.equal(workspace.sources.length,1)
const source=workspace.sources[0]
const target={id:source.id,version:source.version,question:"2026年销售额"}
const ownerTotal=(await owner("ask",target)).item.answer.total
const viewerTotal=(await reader("ask",target)).item.answer.total
assert.equal(ownerTotal,450)
assert.equal(viewerTotal,50)
const catalog=JSON.stringify(await reader("dataset?id="+source.id))
assert.doesNotMatch(catalog,/毛利润|华东/)
await reader("dataset/delete",target,403)
const history=(await reader("workspace")).threads.length
assert.equal(history,create?1:2)
db.close()
console.log(JSON.stringify({ownerTotal,viewerTotal,history}))
"""


def verify_copy(file):
    with sqlite3.connect(file.as_uri() + "?mode=ro&immutable=1", uri=True) as db:
        if db.execute("PRAGMA integrity_check").fetchall() != [("ok",)]:
            raise ValueError("SQLite integrity check failed")
        if db.execute("PRAGMA foreign_key_check").fetchone():
            raise ValueError("Foreign key check failed")
        tables = {row[0] for row in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        if not {"auth_members", "sources", "threads", "entries", "spaces"}.issubset(tables):
            raise ValueError("Expected ChatBI backup schema")
    db.close()


def probe(file, step):
    result = subprocess.run(
        ["bun", "--no-env-file", "--eval", PROBE],
        cwd=ROOT, env={"PATH": os.environ["PATH"], "PROBE_DB": str(file), "PROBE_STEP": step},
        check=True, capture_output=True, text=True, timeout=60,
    )
    return json.loads(result.stdout)


def rehearse(folder, candidate):
    if candidate:
        # Never execute the API on an externally supplied copy.
        verify_copy(Path(shutil.copyfile(candidate, folder / "candidate.sqlite")))
    source = folder / "source.sqlite"
    before = probe(source, "create")
    subprocess.run([sys.executable, str(ROOT / "ops/backup.py"), str(source)],
                   check=True, stdout=subprocess.DEVNULL, timeout=60)
    snapshot = next((folder / "backups").glob("chatbi-*.sqlite"))
    point = datetime.datetime.fromtimestamp(snapshot.stat().st_mtime, datetime.timezone.utc)
    start = time.monotonic()
    restored = folder / "restored.sqlite"
    shutil.copyfile(snapshot, restored)
    verify_copy(restored)
    after = probe(restored, "recover")
    elapsed = time.monotonic() - start
    if (before["ownerTotal"], before["viewerTotal"]) != (after["ownerTotal"], after["viewerTotal"]):
        raise ValueError("Post-restore totals differ")

    damaged = folder / "damaged.sqlite"
    shutil.copyfile(snapshot, damaged)
    with damaged.open("r+b") as file:
        file.write(b"INVALID HEADER!!")
    try:
        verify_copy(damaged)
    except sqlite3.DatabaseError:
        pass
    else:
        raise ValueError("Corrupt copy was accepted")

    return {
        "sample": "isolated-synthetic", "snapshotUTC": point.isoformat(),
        "copiedBackupChecked": bool(candidate), "recoveryMs": round(elapsed * 1000),
        "scheduledIntervalSeconds": 86400, "guaranteedMaximumLossSeconds": None,
        "before": before, "after": after, "unauthorizedDeleteDenied": True,
        "hiddenColumnAbsent": True, "damagedHeaderRejected": True,
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--verify-copy", type=Path, help="Also check an explicit, standalone SQLite backup copy")
    args = parser.parse_args()
    os.umask(0o077)
    with tempfile.TemporaryDirectory(prefix="chatbi-recovery-") as temp:
        print(json.dumps(rehearse(Path(temp), args.verify_copy), indent=2))
