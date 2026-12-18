"""Create and verify one local SQLite backup. Keep the newest three valid copies."""
import datetime
import os
from pathlib import Path
import sqlite3
import sys

os.umask(0o077)
db = Path(sys.argv[1] if len(sys.argv)>1 else "/var/lib/chatbi/chatbi.sqlite")
folder = db.parent / "backups"
folder.mkdir(exist_ok=True,mode=0o700)
name = datetime.datetime.now(datetime.timezone.utc).strftime("chatbi-%Y%m%dT%H%M%S%fZ")
partial = folder / (name+".partial")
with sqlite3.connect(db.as_uri()+"?mode=ro",uri=True) as source, sqlite3.connect(partial) as output:
    source.backup(output,pages=256)
    if output.execute("PRAGMA integrity_check").fetchall()!=[("ok",)]:
        raise ValueError("Snapshot integrity check failed")
    if output.execute("PRAGMA foreign_key_check").fetchone():
        raise ValueError("Snapshot foreign keys invalid")
output.close()
source.close()
partial.replace(folder/(name+".sqlite"))
for old in sorted(folder.glob("chatbi-*.sqlite"),reverse=True)[3:]:
    old.unlink()
print("Verified",name)
