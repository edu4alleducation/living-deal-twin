"""The five procurement projects provisioned in the presentation workspace."""

from dataclasses import dataclass


@dataclass(frozen=True)
class Project:
    reference: str
    buyer: str
    country: str
    jurisdiction: str
    site: str
    title: str
    items: tuple[tuple[str, int, str], ...]
    specification: str
    commercial_terms: str
    next_step: str
    stage: str
    requirement: str


PROJECTS = (
    Project(
        "MW-26041",
        "Maaskade Werktuigbouw B.V.",
        "Netherlands",
        "NL",
        "Rotterdam",
        "鹿特丹码头循环水泵更新",
        (("P100", 4, "Horizontal clean-water circulation pump"),),
        "Supply four P100 pumps. The equipment schedule lists 96 m3/h at 29 m head.",
        "The duty schedule lists three duty pumps and one standby. Confirm whether the 96 m3/h value is per pump or for the operating bank before pricing.",
        "审核单泵流量并确认三用一备",
        "evaluating",
        "P100 · 核对单泵流量及运行组合",
    ),
    Project(
        "NK-26118",
        "Nordvik Kjøleteknikk AS",
        "Norway",
        "NO",
        "Bergen",
        "卑尔根冷库二期制冷循环泵",
        (("DT-96", 2, "Industrial pump for the secondary cooling-water loop"),),
        "DT-96 must deliver water flow of at least 105 m3/h at 30 m head.",
        "Acceptance is based on the dressed impeller and the signed witness sheet for the released build.",
        "复核两份流量报告与叶轮配置",
        "evaluating",
        "DT-96 · 30 m 扬程下流量 ≥ 105 m³/h",
    ),
    Project(
        "TC-26-087",
        "Tembusu Controls Pte. Ltd.",
        "Singapore",
        "SG",
        "Singapore",
        "裕廊厂房消防控制柜改造",
        (("HL-C90", 6, "Electric fire pump control panel"),),
        "Each HL-C90 control panel must provide a volt-free common alarm contact for the building management system.",
        "Quote delivery in two releases of three panels. The integrator will confirm the first installation window and required delivery date.",
        "向集成商确认首批交付日期",
        "preparing_quote",
        "HL-C90 · 确认首批三台的交付日期",
    ),
    Project(
        "RA-26-204",
        "Rheinkai Anlagenbau GmbH",
        "Germany",
        "DE",
        "Duisburg",
        "杜伊斯堡仓储园消防泵组",
        (
            ("HL-F160", 2, "Electric vertical turbine fire pump"),
            ("HL-J25", 2, "Jockey pump for pressure maintenance"),
        ),
        "Provide two main pumps and two pressure-maintenance pumps. Main pumps require water flow of at least 250 gpm at 100 psi net pressure.",
        "The buyer will nominate an onsite witness. The shipment delivery deadline is 4 December, 17:00 China Standard Time.",
        "与买方确认现场验收新时段",
        "won",
        "HL-F160 · 100 psi 净压力下流量 ≥ 250 gpm",
    ),
    Project(
        "LP-26-063",
        "Rheinkai Anlagenbau GmbH",
        "France",
        "DE",
        "Le Havre",
        "勒阿弗尔罐区柴油消防泵交付",
        (("HL-F160D", 1, "Diesel vertical turbine fire pump"),),
        "HL-F160D must deliver water flow of at least 265 gpm at 110 psi net pressure.",
        "Rheinkai is purchasing for the Le Havre terminal expansion. The inspection release must list the engine serial number, run duration and controller alarm checks.",
        "准备柴油泵验收记录及发运交接",
        "won",
        "HL-F160D · 110 psi 净压力下流量 ≥ 265 gpm",
    ),
)
