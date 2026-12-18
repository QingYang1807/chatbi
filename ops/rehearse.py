"""Verify the candidate binary's migrations against a disposable local snapshot."""
import os
from pathlib import Path
import shutil
import sqlite3
import subprocess
import sys
from tempfile import TemporaryDirectory

os.umask(0o077)
source = Path(sys.argv[1]).resolve()
binary = Path(sys.argv[2]).resolve()
if not source.is_file() or not binary.is_file():
    raise RuntimeError("Need a closed SQLite backup and ChatBI binary")

def check(path):
    with sqlite3.connect(path.as_uri()+"?mode=ro", uri=True) as db:
        if db.execute("PRAGMA quick_check").fetchall() != [("ok",)] or db.execute("PRAGMA foreign_key_check").fetchone():
            raise RuntimeError("SQLite integrity check failed")
        counts = {name: db.execute("SELECT count(*) FROM "+name).fetchone()[0] for name in
                  ("auth_users", "auth_members", "auth_sessions", "spaces", "sources", "pins", "threads", "entries")}
    db.close()
    return counts

with TemporaryDirectory(prefix="chatbi-check-") as folder:
    copy = Path(folder)/"check.sqlite"
    shutil.copyfile(source, copy)
    before = check(copy)
    for attempt in range(2):
        subprocess.run([str(binary), "--check-migration"], cwd=folder, timeout=90,
                       env={"CHATBI_DB": str(copy), "CHATBI_DB_LIMIT_MB": "1024", "PATH": os.environ["PATH"]},
                       check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        if check(copy) != before:
            raise RuntimeError("Unexpected change in existing records")
    print("Migration rehearsal passed twice. SQLite integrity, foreign keys and existing record counts verified.")
