"""Local asset ledger rules. Each mutation runs inside one SQLite transaction."""

import csv
import io
import re
from copy import deepcopy
from datetime import date, datetime, timedelta
from decimal import Decimal

CATEGORIES = ("电脑", "研发设备", "核心模组", "整机样机", "其他")
TEMPORARY = ("租入", "借入", "供应商试用")
OWNERSHIP = ("公司购买", "自制", "待核实", "个人所有", *TEMPORARY)
ARCHIVED = ("退货", "已退还")
MOVE_STATES = {"转交": None, "借出": "借出", "归还": "在用", "送修": "维修",
               "维修返还": "在用", "退货": "退货", "退还原主": "已退还"}
AVAILABLE = ("转交", "借出", "送修")
ALLOWED = {"在用": AVAILABLE, "闲置": AVAILABLE, "借出": ("归还",), "维修": ("维修返还",)}
CSV_HEADERS = ["来源系统", "单据号", "明细行号", "品名", "数量", "行金额", "原币", "单据参考"]
LEAD_FIELDS = ("source", "document", "line", "name", "quantity", "amount", "currency", "evidence")
LEAD_PEOPLE = ("purchaser", "claimant", "receiver")


def empty_ledger():
    return dict(assets=[], leads=[], moves=[], counts=[], reviews=[], issues={}, audit=[])


def now():
    return datetime.now().astimezone().isoformat(timespec="seconds")


def require(ok, message):
    if not ok:
        raise ValueError(message)


def check_date(value, label):
    try:
        if date.fromisoformat(value).isoformat() != value:
            raise ValueError
    except ValueError:
        raise ValueError(label + "必须是有效日期") from None


def clean(value):
    if value is None:
        return ""
    require(type(value) in (str, int, float), "字段格式错误")
    text = str(value).strip()
    require(len(text) <= 1000 and "\0" not in text, "字段超长或格式错误")
    return text


def fields(data, *names):
    return {key: data.get(key, "") for key in names}


def find(rows, key, label):
    for row in rows:
        if row["id"] == key:
            return row
    raise ValueError(label + "不存在")


def add(rows, prefix, **values):
    # Rows are append-only, including returned assets and withdrawn requests.
    row = dict(id=f"{prefix}-{len(rows) + 1:04d}", **values)
    rows.append(row)
    return row


def build_issues(state):
    rows = {}
    current = date.today()
    today = current.isoformat()
    soon = (current + timedelta(days=7)).isoformat()

    def problem(key, ref, kind, detail):
        assigned = state["issues"].get(key, {})
        owner = assigned.get("owner", "")
        rows[key] = dict(id=key, ref=ref, kind=kind, detail=detail, owner=owner,
                         due=assigned.get("due", ""), note=assigned.get("note", ""),
                         state="处理中" if owner else "待处理")

    for asset in state["assets"]:
        if asset["state"] in ARCHIVED:
            continue
        ref, name, due = asset["id"], asset["name"], asset["due"]
        if not asset["owner"]:
            problem("OWNER-" + ref, ref, "缺保管人", name + " 尚无保管人")
        if asset["verify"] == "待核验":
            problem("VERIFY-" + ref, ref, "待核验", name + " 需要补充实物依据")
        if asset["state"] == "借出" and due and due <= soon:
            problem("DUE-" + ref, ref, "借出逾期" if due < today else "即将到期", f"{name} 应于 {due} 归还")
        deadline = asset.get("return_by")
        if asset["ownership"] in TEMPORARY and deadline and deadline <= soon:
            recipient = asset.get("counterparty") or "原主"
            problem("RETURN-" + ref, ref, "权属归还逾期" if deadline < today else "权属即将到期",
                    f"{name} 应于 {deadline} 退还给{recipient}")

    for lead in state["leads"]:
        matched, total = len(lead["links"]), lead["quantity"]
        if matched < total:
            problem("MATCH-" + lead["id"], lead["id"], "待匹配采购线索", f'{lead["name"]} 已匹配 {matched} / {total} 件')
    for count in state["counts"]:
        if count["result"] != "一致" and not count.get("resolution"):
            problem("COUNT-" + count["id"], count["asset"], "盘点差异", count["result"] + "：" + count["evidence"])
    for key, assignment in state["issues"].items():
        if key not in rows:
            rows[key] = dict(assignment, state="已处理")
    return list(rows.values())


def register(state, data):
    asset = fields(data, "name", "category", "model", "serial", "dept", "owner", "location",
                   "state", "ownership", "track", "parent", "evidence", "counterparty", "return_by")
    require(asset["name"] and asset["dept"] and asset["location"], "名称、部门和位置必填")
    require(asset["category"] in CATEGORIES and asset["state"] in ("在用", "闲置")
            and asset["ownership"] in OWNERSHIP and asset["track"] in ("存量清查", "新增登记"), "登记选项无效")
    if asset["counterparty"] or asset["return_by"]:
        require(asset["ownership"] in TEMPORARY, "仅租入、借入和供应商试用物品填写原主与归还期限")
    if asset["return_by"]:
        check_date(asset["return_by"], "归还期限")
    if asset["serial"]:
        serial = asset["serial"].casefold()
        require(not any(a["serial"].casefold() == serial for a in state["assets"]), "序列号已存在，请核对原资产")
    if asset["parent"]:
        parent = find(state["assets"], asset["parent"], "所属整机")
        require(parent["category"] == "整机样机" and parent["state"] not in ARCHIVED, "请选择在册整机")
    return add(state["assets"], "A", verify="待核验", due="", **asset)


def lead_key(row):
    return tuple(row[k].casefold() for k in ("source", "document", "line"))


def validate_lead(data):
    row = fields(data, *LEAD_FIELDS, *LEAD_PEOPLE)
    require(all(row[k] for k in ("source", "document", "line", "name")), "来源、单号、行号、品名必填")
    require(re.fullmatch(r"[1-9][0-9]{0,3}", row["quantity"]), "数量应为 1 至 9999 的整数")
    require(row["currency"] in ("CNY", "USD", "EUR", "HKD", "JPY"), "请选择原币")
    amount = row["amount"]
    require(not amount or re.fullmatch(r"[0-9]{1,12}(\.[0-9]{1,2})?", amount), "金额应为非负数，最多两位小数")
    row.update(quantity=int(row["quantity"]), amount=amount or None)
    return row


def lead_content(row):
    amount = Decimal(row["amount"]) if row["amount"] is not None else None
    return row["name"], row["quantity"], amount, row["currency"], row["evidence"]


def import_csv(state, text):
    require(isinstance(text, str) and text.strip(), "请选择 UTF-8 CSV 文件")
    reader = csv.reader(io.StringIO(text.lstrip("\ufeff"), newline=""), strict=True)
    known = {lead_key(lead): lead for lead in state["leads"]}
    pending = []
    skipped = 0
    try:
        header = [cell.strip() for cell in next(reader, [])]
        require(header in (CSV_HEADERS, CSV_HEADERS[:-1]), "表头应为 " + ",".join(CSV_HEADERS))
        for cells in reader:
            if not cells:
                continue
            require(len(pending) + skipped < 1000, "一次最多导入 1000 条明细")
            require(len(cells) == len(header) or len(cells) == 7, "列数与表头不符")
            row = validate_lead(dict(zip(LEAD_FIELDS, map(clean, cells))))
            key = lead_key(row)
            if key in known:
                require(lead_content(known[key]) == lead_content(row), "同一单据明细内容冲突，请核对后重试")
                skipped += 1
            else:
                known[key] = row
                pending.append(row)
    except (ValueError, csv.Error) as exc:
        raise ValueError(f"CSV 第 {max(1, reader.line_num)} 行：{exc}。本批未写入。") from None
    require(pending or skipped, "CSV 缺少数据行")
    ids = [add(state["leads"], "L", links=[], **row)["id"] for row in pending]
    return dict(id=f'I-{len(state["audit"]) + 1:04d}', created=len(ids), skipped=skipped, leads=ids)


def can_move(asset, kind):
    if kind in ("退还原主", "退货"):
        retirement = "退还原主" if asset["ownership"] in TEMPORARY else "退货"
        return kind == retirement and asset["state"] in ("在用", "闲置")
    return kind in ALLOWED.get(asset["state"], ())


def request_move(state, data):
    asset = find(state["assets"], data.get("asset"), "资产")
    move = fields(data, "kind", "owner", "location", "due", "evidence")
    require(can_move(asset, move["kind"]), "当前实物状态或权属不支持这种流转")
    require(move["owner"] and move["location"] and move["evidence"], "请填写交接责任人、目标位置和依据")
    require(data["actor"] != move["owner"], "发起人与接收人必须不同")
    if move["kind"] == "借出":
        check_date(move["due"], "归还日期")
    else:
        move["due"] = ""
    require(not any(m["asset"] == asset["id"] and m["state"] == "待确认"
                    for m in state["moves"]), "此资产已有待确认流转")
    return add(state["moves"], "M", asset=asset["id"], state="待确认",
               issued=data["actor"], at=now(), **move)


def handle_move(state, move, actor, confirm):
    require(move["state"] == "待确认", "此申请已处理")
    if confirm:
        require(actor == move["owner"] and actor != move["issued"], "只有目标责任人可以确认接收，且不能是发起人")
        asset = find(state["assets"], move["asset"], "资产")
        require(can_move(asset, move["kind"]), "实物状态已变化，请撤回后重新发起")
        move["previous"] = deepcopy(asset)
        asset.update(owner=move["owner"], location=move["location"], due=move["due"], lastMove=move["id"],
                     state=MOVE_STATES[move["kind"]] or asset["state"])
        move["result"] = deepcopy(asset)
        if move["kind"] == "借出":
            # Each loan has its own deadline and follow-up, even for the same device.
            state["issues"].pop("DUE-" + asset["id"], None)
    else:
        require(actor == move["issued"], "只能由发起人撤回")
    move.update(state="已确认" if confirm else "已撤回", handled=actor, handledAt=now())


def physical(asset):
    # A round trip still invalidates a count, even if the original custodian and location match.
    return fields(asset, "owner", "location", "state", "due", "lastMove")


def record_count(state, data):
    asset = find(state["assets"], data.get("asset"), "资产")
    require(asset["state"] not in ARCHIVED, "已退货或退还的资产不纳入盘点")
    row = fields(data, "batch", "result", "evidence")
    require(row["batch"] and row["evidence"] and row["result"] in ("一致", "位置或责任不符", "未找到", "待复核"),
            "请填写批次、结果和依据")
    previous = next((c for c in reversed(state["counts"])
                     if c["asset"] == asset["id"] and c["batch"] == row["batch"]), None)
    if previous:
        require(physical(previous["snapshot"]) != physical(asset), "该批次已登记此资产")
        require(previous["result"] == "一致" or previous.get("resolution"), "请先复核该批次已有的盘点差异")
    return add(state["counts"], "C", asset=asset["id"], snapshot=deepcopy(asset),
               by=data["actor"], at=now(), **row)


def review_scope(state, dept, issues):
    assets = {a["id"]: {**physical(a), "verify": a["verify"]} for a in state["assets"]
              if a["dept"] == dept and a["state"] not in ARCHIVED}
    outstanding = {i["id"]: fields(i, "kind", "owner", "due") for i in issues
                   if i["ref"] in assets and i["state"] != "已处理"}
    return dict(assets=assets, issues=outstanding)


def refresh_reviews(state, issues):
    """Keep the original decisions and evidence when a later change invalidates a check."""
    snapshots = {}
    for row in state["reviews"]:
        if row["blockers"]:
            continue
        dept = row["dept"]
        if dept not in snapshots:
            snapshots[dept] = review_scope(state, dept, issues)
        if row.get("snapshot") != snapshots[dept]:
            reason = "范围、实物状态或异常已变化，请重新核对" if "snapshot" in row else "旧版自查缺少范围快照，请重新核对"
            row.update(originalStatus=row["status"], status="需重新复核", blockers=[reason])


def review(state, data):
    row = fields(data, "dept", "batch", "scope", "evidence")
    require(all(row.values()), "请填写批次、部门、覆盖范围和依据")
    dept, batch = row["dept"], row["batch"]
    require(not any(r["batch"] == batch and r["dept"] == dept and not r["blockers"]
                    for r in state["reviews"]), "该部门在此批次已有自查")
    covers = [k for k in ("public", "external", "unclaimed") if data.get(k) == "yes"]
    scope = review_scope(state, dept, build_issues(state))
    require(scope["assets"], "该部门无在册资产，请检查部门名")
    latest = {c["asset"]: c for c in state["counts"] if c["batch"] == batch}
    missing = []
    for ref, asset in scope["assets"].items():
        check = latest.get(ref)
        if (not check or physical(check["snapshot"]) != physical(asset)
                or (check["result"] != "一致" and not check.get("resolution"))):
            missing.append(ref)
    unassigned = [key for key, issue in scope["issues"].items() if not issue["owner"] or not issue["due"]]
    blockers = []
    if len(covers) != 3:
        blockers.append("覆盖项未齐")
    if missing:
        blockers.append("盘点未核实：" + "、".join(missing))
    if unassigned:
        blockers.append("异常未分派：" + "、".join(unassigned))
    status = "已提交（含待办）" if scope["issues"] else "已提交（演示，非实名签署）"
    return add(state["reviews"], "R", by=data["actor"], at=now(), covers=covers, blockers=blockers,
               status="待核验" if blockers else status, snapshot=scope, **row)


def apply(state, op, payload):
    data = {key: clean(value) for key, value in payload.items() if key != "csv"}
    actor = data.get("actor")
    require(actor, "请填写操作人（演示姓名）")
    evidence = data.get("evidence", "")
    before = None
    if op == "asset":
        row = register(state, data)
    elif op == "verify":
        row = find(state["assets"], data.get("asset"), "资产")
        require(row["state"] not in ARCHIVED and evidence, "在册资产需填写实物核验依据")
        require(row["verify"] == "待核验", "该资产已核验")
        before = deepcopy(row)
        row.update(verify="已核验", evidence=evidence)
    elif op == "lead":
        lead = validate_lead(data)
        require(not any(lead_key(existing) == lead_key(lead) for existing in state["leads"]), "这条单据明细已经登记")
        row = add(state["leads"], "L", links=[], **lead)
    elif op == "import":
        row = import_csv(state, payload.get("csv"))
    elif op == "match":
        row = find(state["leads"], data.get("lead"), "采购线索")
        asset = find(state["assets"], data.get("asset"), "资产")
        require(asset["state"] not in ARCHIVED and asset["verify"] == "已核验", "请匹配已核验的在册实物")
        require(asset["id"] not in row["links"] and len(row["links"]) < row["quantity"], "已匹配此资产，或该行数量已满")
        require(evidence, "请填写匹配依据")
        before = deepcopy(row)
        row["links"].append(asset["id"])
    elif op == "move":
        row = request_move(state, data)
    elif op in ("confirm", "cancel"):
        row = find(state["moves"], data.get("move"), "流转单")
        before = deepcopy(row)
        handle_move(state, row, actor, op == "confirm")
        evidence = row["evidence"]
    elif op == "count":
        row = record_count(state, data)
    elif op == "resolve":
        row = find(state["counts"], data.get("count"), "盘点记录")
        require(row["result"] != "一致" and not row.get("resolution") and actor != row["by"] and evidence,
                "待复核差异需由不同复核人填写处理依据")
        before = deepcopy(row)
        row.update(resolution=evidence, reviewer=actor, reviewed=now())
    elif op == "issue":
        before = find(build_issues(state), data.get("issue"), "异常")
        require(before["state"] != "已处理" and data.get("owner"), "请填写在办异常的处理人")
        check_date(data.get("due", ""), "截止日期")
        row = dict(before, **fields(data, "owner", "due", "note"), state="处理中")
        state["issues"][row["id"]] = row
    elif op == "review":
        row = review(state, data)
    else:
        raise ValueError("未知操作")
    state["audit"].append(dict(at=now(), actor=actor, operation=op, ref=row["id"],
                               before=before, after=deepcopy(row), evidence=evidence))
    return row
