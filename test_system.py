"""Exercise the local HTTP server with a fresh, disposable database per test."""

import json
import socket
import sqlite3
import subprocess
import sys
import tempfile
import time
import unittest
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from datetime import date, timedelta
from pathlib import Path
from threading import Barrier
from urllib.error import HTTPError
from urllib.request import Request, urlopen

ROOT = Path(__file__).resolve().parent
HEADERS = "来源系统,单据号,明细行号,品名,数量,行金额,原币,单据参考\r\n"
ASSET = dict(actor="甲", name="相机2", dept="研发", location="机房", category="核心模组",
             serial="NEW-01", state="在用", ownership="待核实", track="新增登记")
LEAD = dict(actor="甲", source="演示导出", document="X1", line="1", name="相机",
            quantity="1", currency="CNY")
MOVE = dict(actor="管理员", asset="A-0001", kind="转交", owner="新保管人",
            location="实验室 B", evidence="模拟交接记录")
COUNT = dict(actor="盘点人", asset="A-0001", batch="年末", result="一致", evidence="模拟检查记录")
REVIEW = dict(actor="部门负责人", dept="感知研发", batch="年末", scope="实验室 A",
              evidence="模拟现场记录", public="yes", external="yes", unclaimed="yes")


class SystemTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.db = Path(tmp.name) / "test.sqlite3"
        self.addCleanup(self.stop)
        self.start()

    def start(self, *flags):
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            port = sock.getsockname()[1]
        self.url = f"http://127.0.0.1:{port}"
        self.p = subprocess.Popen(
            [sys.executable, str(ROOT / "server.py"), "--port", str(port),
             "--db", str(self.db), "--no-open", *flags],
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
        )
        for _ in range(100):
            if self.p.poll() is not None:
                self.fail(f"测试服务提前退出，状态码 {self.p.returncode}")
            try:
                self.token = self.state()["token"]
                return
            except OSError:
                time.sleep(.05)
        self.fail("服务未启动")

    def stop(self):
        if hasattr(self, "p") and self.p.poll() is None:
            self.p.terminate()
            self.p.wait(timeout=5)

    def state(self):
        with urlopen(self.url + "/api/state", timeout=5) as res:
            return json.load(res)

    def row(self, table, key):
        return next(x for x in self.state()[table] if x["id"] == key)

    def request(self, op, data, token=None):
        headers = {"Content-Type": "application/json"}
        if token:
            headers["X-Asset-Token"] = token
        req = Request(self.url + "/api/" + op, json.dumps(data).encode(), headers)
        try:
            with urlopen(req, timeout=10) as res:
                return res.status, json.load(res)
        except HTTPError as exc:
            with exc:
                return exc.code, json.load(exc)

    def post(self, op, data, code=200):
        status, body = self.request(op, data, self.token)
        self.assertEqual(status, code, body)
        if code >= 400:
            self.assertTrue(body["error"])
        return body

    def move(self, kind, **fields):
        data = dict(MOVE, kind=kind, **fields)
        key = self.post("move", data)["id"]
        self.post("confirm", dict(actor=data["owner"], move=key))
        return self.row("assets", data["asset"])

    def test_entry_and_guards(self):
        for route, key in (("/", "资产工作台"), ("/app.js", "/api/state"), ("/style.css", ".metrics")):
            with urlopen(self.url + route, timeout=5) as res:
                self.assertIn(key, res.read().decode())
        before = self.state()
        self.assertEqual(self.request("asset", ASSET)[0], 403)
        self.assertEqual(self.request("asset", ASSET, "invalid")[0], 403)
        self.post("asset", {"actor": "甲", "name": "测试"}, 400)
        self.post("asset", dict(ASSET, actor="   "), 400)
        self.post("asset", dict(ASSET, name=["相机"]), 400)
        self.assertEqual(self.state(), before)

    def test_empty_database_and_restart(self):
        self.stop()
        self.db = self.db.with_name("empty.sqlite3")
        self.start("--empty")
        for table in ("assets", "leads", "moves", "counts", "reviews", "issue_view", "audit"):
            self.assertFalse(self.state()[table], table)
        key = self.post("asset", ASSET)["id"]
        old_token = self.token
        self.stop()
        self.start()
        self.assertEqual([x["id"] for x in self.state()["assets"]], [key])
        self.assertEqual(self.request("lead", LEAD, old_token)[0], 403)

    def test_existing_ledger_without_model_survives_upgrade(self):
        self.stop()
        # The previous local release saved a single JSON object without model or review snapshots.
        with closing(sqlite3.connect(self.db)) as db, db:
            data = json.loads(db.execute("SELECT data FROM app WHERE id=1").fetchone()[0])
            asset = data["assets"][0]
            asset.pop("model", None)
            asset["name"] = "原有设备"
            data = dict(assets=[asset], leads=[], moves=[], counts=[], issues={}, audit=[],
                        reviews=[dict(id="R-0001", dept=asset["dept"], batch="上月",
                                      status="已提交（演示，非实名签署）", blockers=[])])
            db.execute("UPDATE app SET data=? WHERE id=1", (json.dumps(data),))
        self.start("--empty")
        state = self.state()
        self.assertEqual([a["name"] for a in state["assets"]], ["原有设备"])
        self.assertEqual(state["assets"][0]["model"], "")
        self.assertEqual(state["reviews"][0]["status"], "需重新复核")
        self.post("asset", ASSET)
        self.assertEqual(self.row("assets", asset["id"])["name"], "原有设备")

    def test_register_and_trace(self):
        key = self.post("asset", dict(ASSET, model="V2"))["id"]
        self.post("asset", dict(ASSET, serial="new-01"), 400)
        second = self.post("asset", dict(ASSET, model="V2", serial="NEW-02"))["id"]
        self.assertNotEqual(key, second)
        self.assertEqual(self.row("assets", key)["model"], "V2")
        self.assertIn("OWNER-" + key, [x["id"] for x in self.state()["issue_view"]])
        self.post("issue", dict(actor="甲", issue="VERIFY-" + key, owner="乙", due="2027-01-10"))
        self.post("verify", dict(actor="乙", asset=key, evidence="  "), 400)
        self.post("verify", dict(actor="乙", asset=key, evidence="独立检查了模拟铭牌"))
        self.assertEqual(self.row("issue_view", "VERIFY-" + key)["state"], "已处理")
        self.assertNotEqual(self.row("issue_view", "OWNER-" + key)["state"], "已处理")
        lead = self.post("lead", LEAD)["id"]
        self.post("lead", LEAD, 400)
        match = dict(actor="甲", lead=lead, asset=key, evidence="模拟收货明细")
        self.post("match", match)
        self.post("match", dict(match, asset="A-0001"), 400)
        self.assertIsNone(self.row("leads", lead)["amount"])
        self.stop()
        self.start()
        self.assertEqual(self.row("leads", lead)["links"], [key])
        self.assertEqual(self.state()["audit"][-1]["ref"], lead)

    def test_parent_requires_registered_machine(self):
        self.post("asset", dict(ASSET, parent="A-0001"), 400)
        self.post("asset", dict(ASSET, parent="A-9999"), 400)
        machine = self.post("asset", dict(ASSET, name="样机", category="整机样机", serial="BOT"))["id"]
        part = self.post("asset", dict(ASSET, parent=machine, ownership="借入"))["id"]
        self.assertEqual(self.row("assets", part)["parent"], machine)
        self.assertEqual(self.row("assets", part)["ownership"], "借入")

    def test_one_invoice_multiple_items(self):
        for amount in ("-1", "1.234", "Infinity", "12e5"):
            self.post("lead", dict(LEAD, amount=amount), 400)
        lead = self.post("lead", dict(LEAD, quantity="2", amount="30000.00"))["id"]
        key = self.post("asset", ASSET)["id"]
        match = dict(actor="财务", lead=lead, asset=key, evidence="逐一核对铭牌")
        self.post("match", match, 400)
        self.post("verify", dict(actor="乙", asset=key, evidence="在场确认"))
        self.post("match", match)
        self.post("match", match, 400)
        self.post("match", dict(match, asset="A-0001"))
        row = self.row("leads", lead)
        self.assertEqual(row["links"], [key, "A-0001"])
        self.assertEqual(row["amount"], "30000.00")
        for asset in row["links"]:
            self.assertNotIn("amount", self.row("assets", asset))

    def test_invoice_roles_are_independent_of_custody(self):
        people = dict(purchaser="采购员", claimant="报销员", receiver="前台")
        ref = self.post("lead", dict(LEAD, **people))["id"]
        self.post("match", dict(actor="财务", lead=ref, asset="A-0001", evidence="已核对收货记录"))
        csv = HEADERS + "演示导出,X1,1,相机,1,,CNY,\n演示导出,X2,1,相机,1,,CNY,"
        result = self.post("import", dict(actor="财务", csv=csv))
        self.assertEqual((result["skipped"], result["created"]), (1, 1))
        self.assertEqual(self.row("assets", "A-0001")["owner"], "演示保管人")
        lead = self.row("leads", ref)
        for field, expected in people.items():
            self.assertEqual(lead[field], expected)
            self.assertEqual(self.state()["leads"][-1][field], "")

    def test_csv_import_idempotent(self):
        before = self.state()
        csv = ('\ufeff' + HEADERS + '采购,PO-1,1,"相机,支架",2,,USD,附件一\r\n'
               '采购,PO-1,2,电源,1,0,CNY,\r\n采购,PO-1,2,电源,1,0,CNY,\r\n')
        data = dict(actor="财务", csv=csv)
        result = self.post("import", data)
        self.assertEqual((result["created"], result["skipped"]), (2, 1))
        again = self.post("import", data)
        self.assertEqual((again["created"], again["skipped"]), (0, 3))
        after = self.state()
        self.assertEqual(after["assets"], before["assets"])
        self.assertEqual(len(after["leads"]), len(before["leads"]) + 2)
        first, second = after["leads"][-2:]
        self.assertEqual(first["name"], "相机,支架")
        self.assertIsNone(first["amount"])
        self.assertEqual(first["currency"], "USD")
        self.assertEqual(second["amount"], "0")

    def test_csv_invalid_or_conflicting_row_is_atomic(self):
        self.post("lead", LEAD)
        before = self.state()
        csv = HEADERS + "采购,PO-1,1,相机,1,800,CNY,\n"
        for line in ("采购,PO-1,2,相机,0,900,CNY,",
                     "采购,PO-1,1,相机,1,900,CNY,",
                     "演示导出,x1,1,相机,1,100,CNY,"):
            with self.subTest(line=line):
                error = self.post("import", dict(actor="财务", csv=csv + line), 400)["error"]
                self.assertIn("3", error)
                self.assertEqual(self.state(), before)
        for bad in ("wrong,headers\n1,2", HEADERS):
            self.post("import", dict(actor="财务", csv=bad), 400)
        self.assertEqual(self.state(), before)

    def test_csv_optional_reference_and_row_limit(self):
        header = HEADERS.replace(",单据参考", "")
        line = "采购,PO-2,1,电源,1,8.88,CNY\n"
        before = self.state()
        self.post("import", dict(actor="甲", csv=header + line * 1001), 400)
        self.assertEqual(self.state(), before)
        result = self.post("import", dict(actor="甲", csv=header + line))
        self.assertEqual(result["created"], 1)
        self.assertEqual(self.state()["leads"][-1]["evidence"], "")

    def test_handoff_and_return(self):
        before = self.row("assets", "A-0001")
        self.assertEqual(before["owner"], "演示保管人")
        key = self.post("move", MOVE)["id"]
        self.post("move", MOVE, 400)
        self.post("confirm", dict(actor="错误姓名", move=key), 400)
        self.assertEqual(self.row("assets", "A-0001"), before)
        confirm = dict(actor="新保管人", move=key)
        self.post("confirm", confirm)
        self.post("confirm", confirm, 400)
        asset = self.row("assets", "A-0001")
        self.assertEqual((asset["owner"], asset["location"]), ("新保管人", "实验室 B"))
        self.assertEqual(self.row("moves", key)["previous"], before)
        self.assertEqual(self.move("退货")["state"], "退货")
        self.post("count", COUNT, 400)
        self.post("move", MOVE, 400)

    def test_cancel_and_self_approval(self):
        before = self.row("assets", "A-0001")
        self.post("move", dict(MOVE, actor=MOVE["owner"]), 400)
        key = self.post("move", MOVE)["id"]
        self.post("cancel", dict(actor=MOVE["owner"], move=key), 400)
        self.post("cancel", dict(actor=MOVE["actor"], move=key))
        self.post("confirm", dict(actor=MOVE["owner"], move=key), 400)
        self.assertEqual(self.row("assets", "A-0001"), before)
        self.assertEqual(self.row("moves", key)["state"], "已撤回")
        self.post("move", MOVE)

    def test_concurrent_handoffs_only_one_wins(self):
        def race(op, records):
            ready = Barrier(2, timeout=5)

            def submit(data):
                ready.wait()
                return self.request(op, data, self.token)[0]

            with ThreadPoolExecutor(max_workers=2) as pool:
                self.assertEqual(sorted(pool.map(submit, records)), [200, 400])

        race("move", [MOVE, dict(MOVE, owner="另一个人")])
        pending = [m for m in self.state()["moves"]
                   if m["asset"] == "A-0001" and m["state"] == "待确认"]
        self.assertEqual(len(pending), 1)
        move = pending[0]
        race("confirm", [dict(actor=move["owner"], move=move["id"])] * 2)
        self.assertEqual(self.row("assets", "A-0001")["owner"], move["owner"])
        events = [e for e in self.state()["audit"]
                  if e["ref"] == move["id"] and e["operation"] == "confirm"]
        self.assertEqual(len(events), 1)

    def test_failed_confirmation_rolls_back_and_can_be_retried(self):
        key = self.post("move", MOVE)["id"]
        confirm = dict(actor=MOVE["owner"], move=key)
        before = self.state()
        with closing(sqlite3.connect(self.db)) as db:
            db.execute("""CREATE TRIGGER reject_write BEFORE UPDATE ON app
                          BEGIN SELECT RAISE(ABORT, 'test write failure'); END""")
            self.post("confirm", confirm, 503)
            self.assertEqual(self.state(), before)
            db.execute("DROP TRIGGER reject_write")
        self.post("confirm", confirm)
        self.assertEqual(self.row("assets", "A-0001")["owner"], MOVE["owner"])
        self.assertEqual(self.row("moves", key)["state"], "已确认")

    def test_loan_and_repair_lifecycle(self):
        self.post("move", dict(MOVE, kind="归还"), 400)
        self.post("move", dict(MOVE, kind="借出", due="2027-02-29"), 400)
        due = (date.today() + timedelta(days=5)).isoformat()
        self.assertEqual(self.move("借出", due=due)["state"], "借出")
        self.assertEqual(self.row("issue_view", "DUE-A-0001")["kind"], "即将到期")
        self.post("move", dict(MOVE, kind="送修"), 400)
        returned = self.move("归还", owner="原保管人")
        self.assertEqual((returned["state"], returned["due"]), ("在用", ""))
        self.assertFalse(any(i["id"] == "DUE-A-0001" and i["state"] != "已处理"
                             for i in self.state()["issue_view"]))
        self.assertEqual(self.move("送修")["state"], "维修")
        self.post("move", dict(MOVE, kind="借出", due=due), 400)
        self.assertEqual(self.move("维修返还", owner="原保管人")["state"], "在用")

    def test_loan_deadline_and_title_return_are_separate(self):
        overdue = (date.today() - timedelta(days=1)).isoformat()
        later = (date.today() + timedelta(days=7)).isoformat()
        record = dict(ASSET, ownership="借入", counterparty="模拟实验室", return_by=overdue, owner="甲")
        self.post("asset", dict(record, return_by="2027-02-29"), 400)
        self.post("asset", dict(record, ownership="公司购买"), 400)
        self.post("move", dict(MOVE, kind="退还原主"), 400)
        key = self.post("asset", record)["id"]
        self.assertEqual(self.row("assets", key)["counterparty"], "模拟实验室")
        self.post("move", dict(MOVE, asset=key, kind="退货"), 400)
        self.move("借出", asset=key, due=later)
        self.post("move", dict(MOVE, asset=key, kind="退还原主"), 400)
        self.assertEqual(self.row("issue_view", "RETURN-" + key)["kind"], "权属归还逾期")
        self.assertEqual(self.row("issue_view", "DUE-" + key)["kind"], "即将到期")
        self.move("归还", asset=key, owner="甲")
        self.assertEqual(self.row("assets", key)["return_by"], overdue)
        self.post("issue", dict(actor="甲", issue="RETURN-" + key, owner="乙", due=later))
        move = self.post("move", dict(MOVE, asset=key, kind="退还原主"))["id"]
        self.assertEqual(self.row("assets", key)["state"], "在用")
        self.assertEqual(self.row("issue_view", "RETURN-" + key)["state"], "处理中")
        self.post("confirm", dict(actor=MOVE["owner"], move=move))
        self.assertEqual(self.row("assets", key)["state"], "已退还")
        self.assertEqual(self.row("issue_view", "RETURN-" + key)["state"], "已处理")
        self.assertFalse(any(i["ref"] == key and i["state"] != "已处理" for i in self.state()["issue_view"]))
        self.post("count", dict(COUNT, asset=key), 400)
        self.post("verify", dict(actor="乙", asset=key, evidence="现场检查"), 400)
        self.post("move", dict(MOVE, asset=key), 400)

    def test_temporary_ownership_retires_from_inventory(self):
        for ownership in ("租入", "供应商试用"):
            with self.subTest(ownership=ownership):
                data = dict(ASSET, ownership=ownership, serial=ownership, state="闲置", category="整机样机",
                            return_by=date.today().isoformat(), dept=ownership, owner="甲")
                key = self.post("asset", data)["id"]
                self.post("verify", dict(actor="乙", asset=key, evidence="铭牌"))
                self.assertEqual(self.row("issue_view", "RETURN-" + key)["kind"], "权属即将到期")
                self.post("move", dict(MOVE, asset=key, kind="退货"), 400)
                self.assertEqual(self.move("退还原主", asset=key)["state"], "已退还")
                self.assertFalse(any(i["ref"] == key for i in self.state()["issue_view"]))
                self.post("match", dict(actor="财务", lead="L-0001", asset=key, evidence="单据"), 400)
                self.post("asset", dict(ASSET, parent=key), 400)
                self.post("review", dict(REVIEW, dept=ownership), 400)

    def test_inventory_review(self):
        count = dict(COUNT, result="位置或责任不符", evidence="模拟地点不符")
        key = self.post("count", count)["id"]
        self.post("count", count, 400)
        self.post("review", REVIEW)
        self.assertTrue(self.state()["reviews"][-1]["blockers"])
        resolve = dict(actor="复核人", count=key, evidence="模拟发现设备")
        self.post("resolve", dict(resolve, actor="盘点人"), 400)
        self.post("resolve", resolve)
        self.post("resolve", resolve, 400)
        self.post("review", dict(REVIEW, external=""))
        self.assertTrue(self.state()["reviews"][-1]["blockers"])
        self.post("review", REVIEW)
        self.assertEqual(self.state()["reviews"][-1]["blockers"], [])
        self.assertEqual(self.row("assets", "A-0001")["location"], "实验室 A")

    def test_not_found_preserves_snapshot(self):
        before = self.row("assets", "A-0001")
        key = self.post("count", dict(COUNT, result="未找到"))["id"]
        self.assertEqual(self.row("assets", "A-0001"), before)
        self.assertEqual(self.row("issue_view", "COUNT-" + key)["kind"], "盘点差异")
        self.move("转交")
        self.assertEqual(self.row("counts", key)["snapshot"], before)

    def test_new_asset_invalidates_department_review(self):
        self.post("count", COUNT)
        review_id = self.post("review", REVIEW)["id"]
        self.assertFalse(self.row("reviews", review_id)["blockers"])
        self.post("review", REVIEW, 400)
        key = self.post("asset", dict(ASSET, dept="感知研发", owner="甲"))["id"]
        previous = self.row("reviews", review_id)
        self.assertEqual(previous["status"], "需重新复核")
        self.assertTrue(previous["blockers"])
        self.post("verify", dict(actor="乙", asset=key, evidence="现场确认"))
        self.post("count", dict(COUNT, asset=key))
        new_id = self.post("review", REVIEW)["id"]
        self.assertNotEqual(new_id, review_id)
        self.assertFalse(self.row("reviews", new_id)["blockers"])
        self.assertEqual(self.row("reviews", review_id)["status"], "需重新复核")

    def test_transfer_requires_fresh_inventory_before_resubmission(self):
        first = self.post("count", COUNT)["id"]
        review = self.post("review", REVIEW)["id"]
        self.move("转交")
        self.assertEqual(self.row("reviews", review)["status"], "需重新复核")
        self.post("review", REVIEW)
        self.assertTrue(self.state()["reviews"][-1]["blockers"])
        second = self.post("count", COUNT)["id"]
        self.assertEqual(self.row("counts", first)["snapshot"]["location"], "实验室 A")
        self.assertEqual(self.row("counts", second)["snapshot"]["location"], "实验室 B")
        self.post("count", COUNT, 400)
        self.post("review", dict(REVIEW, scope="实验室 B"))
        self.assertFalse(self.state()["reviews"][-1]["blockers"])

    def test_unclaimed_asset_remains_an_open_issue_after_review(self):
        key = self.post("asset", dict(ASSET, dept="测试部门"))["id"]
        self.post("count", dict(COUNT, asset=key))
        review = dict(REVIEW, dept="测试部门")
        blocked = self.post("review", review)["id"]
        self.assertTrue(self.row("reviews", blocked)["blockers"])
        for prefix in ("OWNER-", "VERIFY-"):
            self.post("issue", dict(actor="甲", issue=prefix + key, owner="乙",
                                    due=(date.today() + timedelta(days=3)).isoformat()))
        submitted = self.post("review", review)["id"]
        self.assertEqual(self.row("reviews", submitted)["status"], "已提交（含待办）")
        self.assertEqual(self.row("assets", key)["owner"], "")
        self.assertEqual(self.row("issue_view", "OWNER-" + key)["state"], "处理中")


if __name__ == "__main__":
    unittest.main(verbosity=2)
