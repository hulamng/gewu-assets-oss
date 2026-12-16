"""Fictional records used only when creating a new demo database."""

from datetime import date, timedelta

from ledger import add, apply, empty_ledger


def demo_ledger():
    state = empty_ledger()
    today = date.today()

    def day(offset):
        return (today + timedelta(days=offset)).isoformat()

    def asset(name, model, category, serial, dept, owner, location, status="在用",
              ownership="公司购买", *, parent="", due="", checked=True, new=False, counterparty="", return_by=""):
        add(state["assets"], "A", name=name, category=category, model=model, serial="DEMO-" + serial,
            dept=dept, owner=owner, location=location, state=status, ownership=ownership, parent=parent,
            track="新增登记" if new else "存量清查", due=due, counterparty=counterparty, return_by=return_by,
            evidence="模拟铭牌 " + serial if checked else "", verify="已核验" if checked else "待核验")

    asset("工业相机", "MV-1200", "核心模组", "CAM-01", "感知研发", "演示保管人", "实验室 A")
    asset("六轴机械臂", "R6-850", "研发设备", "ARM-02", "机器人研发", "", "测试区", "闲置", "待核实", checked=False)
    asset("测试工作站", "Z8 G5", "电脑", "PC-03", "工程", "演示保管人", "合作实验室（演示）", "借出", due=day(-3), new=True)
    asset("双臂协作样机", "Atlas D2", "整机样机", "BOT-04", "机器人研发", "沈淮", "实验室 B", ownership="自制")
    asset("五指灵巧手", "Hand S5", "核心模组", "MOD-05", "机器人研发", "沈淮", "实验室 B", parent="A-0004")
    asset("开发笔记本", "MacBook Pro 14", "电脑", "PC-06", "算法研发", "林沐", "研发楼 A03", new=True)
    asset("矢量信号分析仪", "VSA-300", "研发设备", "LAB-07", "工程", "陈嘉", "供应商维修中心", "维修")
    asset("激光雷达", "L-128", "核心模组", "MOD-08", "机器人研发", "周棠", "标定间",
          ownership="借入", counterparty="星浦光学（模拟）", return_by=day(18))
    asset("会议投影仪", "P-4000", "其他", "OFF-09", "行政运营", "方宁", "一号会议室")
    asset("移动底盘样机", "Rover M1", "整机样机", "BOT-10", "机器人研发", "周棠", "联调区", ownership="自制")
    asset("图形工作站", "Z6 G5", "电脑", "PC-11", "算法研发", "陈嘉", "研发楼 B02")
    asset("深度相机", "D455", "核心模组", "CAM-12", "机器人研发", "周棠", "联调区", parent="A-0010")
    asset("示波器", "MSO 54", "研发设备", "LAB-13", "工程", "沈淮", "外部测试站", "借出", due=day(3))
    asset("会议平板", "Board 65", "其他", "OFF-14", "行政运营", "方宁", "二号会议室", new=True)
    asset("力矩传感器", "FT-60", "核心模组", "MOD-15", "工程", "唐澄", "备件柜 B", "闲置", checked=False, new=True)
    asset("训练服务器", "GPU 4U", "电脑", "PC-16", "算法研发", "林沐", "机房 01",
          ownership="租入", counterparty="清禾算力（模拟）", return_by=day(60))
    asset("桌面打印机", "Laser M3", "其他", "OFF-17", "行政运营", "许言", "公共工位", "闲置")
    asset("四足展示样机", "Paw Q3", "整机样机", "BOT-18", "机器人研发", "乔宇", "展示区", ownership="自制", new=True)

    def lead(document, name, quantity, amount, links):
        add(state["leads"], "L", source="模拟报销", document=document, line="1", name=name,
            quantity=quantity, amount=amount, currency="CNY", evidence="模拟采购线索", links=links)

    lead("DEMO-001", "工业相机套件", 2, None, [])
    lead("DEMO-002", "开发笔记本", 2, "32800.00", ["A-0006"])
    lead("DEMO-003", "力矩传感器", 1, "4800.00", [])
    lead("DEMO-004", "会议平板", 1, "6800.00", ["A-0014"])
    state["leads"][1].update(purchaser="许言", claimant="方宁", receiver="陈嘉")

    for ref, result, evidence in [
        ("A-0004", "一致", "实验室 B 铭牌一致"),
        ("A-0005", "一致", "模组仍安装在双臂样机上"),
        ("A-0017", "位置或责任不符", "在资料室发现，需核查挪动记录"),
    ]:
        apply(state, "count", dict(asset=ref, batch="月度抽盘", actor="方宁", result=result, evidence=evidence))
    apply(state, "issue", dict(actor="方宁", issue="COUNT-C-0003", owner="许言", due=day(2), note="查验领用记录"))
    apply(state, "move", dict(asset="A-0006", actor="林沐", owner="陈嘉", kind="转交",
                              location="研发楼 B02", evidence="开发设备交接单"))
    apply(state, "move", dict(asset="A-0010", actor="周棠", owner="乔宇", kind="借出",
                              location="外部测试站", due=day(14), evidence="外场演示申请单"))
    return state
