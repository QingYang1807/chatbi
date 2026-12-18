import { expect, test } from "bun:test"
import { SQL } from "bun"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { postgres } from "../server/connectors/postgres"
import { fromSheet } from "../server/import"
import { execute } from "../server/query"
import { commitSnapshot } from "../server/snapshots"

const installed = Bun.which("initdb") && Bun.which("pg_ctl") && process.getuid?.() !== 0
test.skipIf(!installed)(
  "临时 PostgreSQL 隔离 schema、只读查询、实际取消与刷新",
  async () => {
    const folder = await mkdtemp(join(tmpdir(), "chatbi-pg-"))
    const dir = join(folder, "data")
    const password = crypto.randomUUID()
    const listener = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } })
    const port = listener.port
    listener.stop()
    const base = `postgresql://chatbi:${password}@127.0.0.1:${port}/postgres`
    const run = (cmd: string[]) => {
      const result = Bun.spawnSync(cmd, { env: { PATH: process.env.PATH, LANG: "C", LC_ALL: "C" } })
      if (!result.success) throw new Error(result.stderr.toString())
    }
    try {
      await Bun.write(join(folder, "pw"), password, { mode: 0o600 })
      run([
        "initdb",
        "-D",
        dir,
        "-U",
        "chatbi",
        `--pwfile=${join(folder, "pw")}`,
        "--auth=scram-sha-256",
        "--no-sync",
        "--encoding=UTF8",
        "--locale=C",
      ])
      run([
        "pg_ctl",
        "-D",
        dir,
        "-l",
        join(folder, "pg.log"),
        "-o",
        `-F -k /tmp -h 127.0.0.1 -p ${port}`,
        "-w",
        "start",
      ])
      const admin = new SQL(base)
      const connector = postgres({ url: base.replace("chatbi:", "analyst:"), schema: "biz" })
      try {
        await admin`CREATE SCHEMA biz`
        await admin`CREATE TABLE biz.freight ("编号" text PRIMARY KEY, "日期" date, "运费" numeric)`
        await admin`CREATE TABLE public.private_data (id integer)`
        await admin`INSERT INTO biz.freight VALUES ('001','2026-01-02',12.50),('002','2026-01-03',30)`
        await admin.unsafe(`CREATE ROLE analyst LOGIN PASSWORD '${password}'`)
        await admin`GRANT USAGE ON SCHEMA biz TO analyst`
        await admin`GRANT SELECT ON biz.freight,public.private_data TO analyst`
        expect(await connector.listTables()).toEqual(["freight"])
        expect((await connector.describe("freight")).map((f) => f.name)).toEqual(["编号", "日期", "运费"])
        await expect(connector.readOnlyQuery("public.private_data")).rejects.toThrow("表")
        await expect(connector.readOnlyQuery("DELETE FROM biz.freight")).rejects.toThrow("表")
        const model = fromSheet(await connector.readOnlyQuery("freight"))
        expect(model.tables[0].rows[0]).toEqual({ c1: "001", c2: "2026-01-02", c3: 12.5 })
        expect(execute(model, { metric: "sum_c3", filters: [] }).total).toBe(42.5)
        await admin.begin(async (tx) => {
          await tx`LOCK TABLE biz.freight IN ACCESS EXCLUSIVE MODE`
          const pending = connector.readOnlyQuery("freight")
          let waiting = false
          for (let i = 0; i < 100; i++) {
            const rows = await tx`SELECT 1 FROM pg_locks WHERE granted=false AND relation='biz.freight'::regclass`
            if (rows.length) {
              waiting = true
              break
            }
            await Bun.sleep(10)
          }
          connector.cancel()
          await expect(pending).rejects.toThrow("取消")
          expect(waiting).toBeTrue()
        })
        await admin`INSERT INTO biz.freight VALUES('003','2026-01-04',8)`
        const staged = await connector.refresh({
          id: "test",
          version: 1,
          model: { ...model, source: model.source && { ...model.source, postgres: "freight" } },
        })
        expect(execute(commitSnapshot(staged, 1), { metric: "sum_c3", filters: [] }).total).toBe(50.5)
        const test = Bun.spawnSync(
          [process.execPath, "--no-env-file", join(import.meta.dir, "postgres-roundtrip.ts")],
          {
            env: {
              PATH: process.env.PATH,
              CHATBI_PG_SCHEMA: "biz",
              CHATBI_PG_URL: base.replace("chatbi:", "analyst:"),
              CHATBI_TEST_PG_ADMIN: base,
            },
          },
        )
        expect(test.success, test.stderr.toString().replaceAll(password, "[redacted]")).toBeTrue()
      } finally {
        await connector.close()
        await admin.close()
      }
    } finally {
      if (await Bun.file(join(dir, "postmaster.pid")).exists())
        run(["pg_ctl", "-D", dir, "-m", "immediate", "-w", "stop"])
      await rm(folder, { recursive: true, force: true })
    }
  },
  20000,
)
