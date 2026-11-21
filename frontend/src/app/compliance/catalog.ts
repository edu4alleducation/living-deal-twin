import type { Market } from "./markets";

export const industries = {
  machinery: { label: "工业机械与泵", lookup: "按整机用途、驱动方式及是否为独立销售的部件查询。液体泵可从 HS 8413 查起。" },
  electrical: { label: "电气设备", lookup: "按额定电压、用途、供电方式及无线功能查询。铭牌和规格书有助于确定适用范围。" },
  textiles: { label: "纺织品", lookup: "按纤维成分、织造方式和成品用途查询，并区别面料、服装及特定用途制品。" },
} as const;

export type Industry = keyof typeof industries;
type Source = readonly [name: string, url: string];
type Entry = {
  title: string;
  scope: string;
  responsibility: string;
  detail: string;
  documents: string[];
  source: Source;
  alternate?: Source;
  kind?: "guide" | "customs";
};
type Collection = Partial<Record<Industry | "customs", Entry[]>>;

const euTrade: Source = ["欧盟委员会 · Access2Markets", "https://trade.ec.europa.eu/access-to-markets/en/content/guide-import-goods"];
const cefta: Source = ["CEFTA 贸易门户", "https://transparency.cefta.int/TradePortal"];
const asean: Source = ["东盟国家贸易资料库", "https://atr.asean.org/read/national-trade-repositories-asean-member-countries/60"];
const aseanEee: Source = ["东盟秘书处 · 电气电子设备", "https://asean.org/our-communities/economic-community/standards-technical-regulations-and-conformity-assessment-procedures/"];
const globalTrade: Source = ["国际贸易中心 · Global Trade Helpdesk", "https://globaltradehelpdesk.org/"];
const eea: Source = ["欧洲自由贸易联盟 · 商品规则", "https://www.efta.int/eea/policy-areas/goods"];
const cbp: Source = ["美国海关与边境保护局", "https://www.help.cbp.gov/s/article/Article-1175?language=en_US"];
const chinaCustoms: Source = ["海关总署令第 277 号 · 商务部法规库", "https://policy.mofcom.gov.cn/claw/clawContent.shtml?id=103077"];
const cccCatalogue: Source = ["国家认监委 · 强制性产品认证", "https://www.cnca.gov.cn/hlwfw/ywzl/qzxcprz/"];
const hkCustoms: Source = ["香港海关", "https://www.customs.gov.hk/en/service-enforcement-information/cargo-clearance/import-export-declaration/index.html"];
const moCustoms: Source = ["澳门经济及科技发展局", "https://www.dsedt.gov.mo/edi/en_US/"];
const sgCustoms: Source = ["新加坡海关 · TradeNet", "https://www.customs.gov.sg/doing-business/import-operations/import-procedures/obtain-a-customs-import-permit/"];
const tlCustoms: Source = ["东帝汶海关", "https://customs.gov.tl/doing-business/importing-exporting-goods/"];
const ukCustoms: Source = ["英国税务海关总署", "https://www.gov.uk/guidance/making-a-full-import-declaration"];
const ukTariff: Source = ["英国贸易税则", "https://www.trade-tariff.service.gov.uk/"];
const swissProducts: Source = ["瑞士经济事务秘书处", "https://www.seco.admin.ch/en/industrial-products"];

function rule(title: string, scope: string, responsibility: string, detail: string, documents: string[], source: Source): Entry {
  return { title, scope, responsibility, detail, documents, source };
}

const eu: Collection = {
  machinery: [
    rule("机械产品符合性", "投放欧盟市场且属于机械法规范围的设备", "制造商",
      "按首次投放市场的日期判断适用制度。一般产品要求在 2027 年 1 月 20 日起转入 (EU) 2023/1230。在此之前，按 2006/42/EC 核对。部分完成机械适用单独的文件和程序。",
      ["符合性声明", "技术文件及风险评估", "适用时加贴 CE 标志"],
      ["EUR-Lex · (EU) 2023/1230", "https://eur-lex.europa.eu/legal-content/EN/LSU/?uri=CELEX%3A32023R1230"]),
    rule("现行机械指令及声明", "在一般转换日期前投放市场且受机械指令约束的整机", "制造商",
      "按产品类别选择所需的符合性评估程序，并准备声明、使用说明和技术文件。经销商或进口商可向制造商索取相关资料。",
      ["EC 符合性声明", "技术文件", "使用说明"],
      ["EUR-Lex · 2006/42/EC", "https://eur-lex.europa.eu/eli/dir/2006/42/oj"]),
  ],
  electrical: [
    rule("低电压电气设备", "在指令范围内且额定电压为交流 50–1,000 V 或直流 75–1,500 V 的设备", "制造商 · 进口商",
      "核对排除项及设备适用的其他规定。制造商应编制技术文件和欧盟符合性声明，并在适用时标注 CE。",
      ["欧盟符合性声明", "技术文件", "设备铭牌及说明书"], ["EUR-Lex · 2014/35/EU", "https://eur-lex.europa.eu/eli/dir/2014/35/oj"]),
    rule("电磁兼容性", "属于电磁兼容指令范围的设备", "制造商 · 进口商",
      "按设备类别核对发射和抗扰度。带无线功能的设备需要单独核对适用制度。",
      ["技术文件", "适用的符合性评估及声明"], ["EUR-Lex · 2014/30/EU", "https://eur-lex.europa.eu/eli/dir/2014/30/oj"]),
  ],
  textiles: [
    rule("纤维成分与纺织品标签", "落入纺织纤维名称及标签法规范围的产品", "制造商 · 进口商",
      "用法规认可的纤维名称标注成分。查看当地语言要求、适用豁免及含动物源非纺织部分时的额外说明。",
      ["纤维成分标签", "适用时的商业单证和支持资料"], ["EUR-Lex · (EU) 1007/2011", "https://eur-lex.europa.eu/eli/reg/2011/1007/oj/eng"]),
  ],
  customs: [
    rule("进口申报与 EORI", "需办理欧盟海关手续的经营者", "进口申报主体",
      "确认实际进口申报主体及其 EORI。按商品编码、原产地和路线核对申报所需单证和可能适用的措施。",
      ["EORI", "海关申报资料", "商业发票"], ["欧盟委员会 · EORI", "https://taxation-customs.ec.europa.eu/customs/customs-procedures-import-and-export/customs-operation/economic-operators-registration-and-identification-number-eori_en"]),
  ],
};

const ch: Collection = {
  customs: [rule("瑞士商业货物进口", "企业向瑞士进口商业货物", "进口商 · 申报代理",
    "按瑞士海关清单核对关税归类、原产地及潜在进口限制，并备齐申报用商业和运输资料。",
    ["海关申报", "商业及运输单据", "适用时的原产地证明"], ["瑞士联邦海关 · 企业进口清单", "https://www.bazg.admin.ch/en/importation-checklist-companies"])],
  machinery: [rule("瑞士机械产品安全", "在瑞士投放市场的适用机械", "制造商 · 进口商",
    "按瑞士机械要求核对安全义务和符合性评估。瑞士的产品法规与欧盟存在协调机制，具体产品仍须核对瑞士要求。",
    ["符合性声明", "技术资料", "产品说明"], ["瑞士经济事务秘书处 · 机械", "https://www.seco.admin.ch/de/maschinen"])],
  electrical: [rule("瑞士电气产品要求", "在瑞士销售或投放市场的电气设备", "制造商 · 进口商",
    "按产品电压、用途与适用法规查对应主管机构，核对低电压及电磁兼容要求。",
    ["规格书", "适用的符合性资料"], swissProducts)],
};

const country: Record<string, Collection> = {
  CN: {
    customs: [rule("进出口货物申报", "按规定办理中国海关货物申报", "出口发货人 · 进口收货人",
      "由收发货人或受托报关企业按实际货物申报。根据监管要求准备随附单证和许可证件。",
      ["报关单", "商业及运输单证", "适用的许可证件"], chinaCustoms)],
    machinery: [rule("机械设备目录与监管核对", "在中国销售、进口或用于经营活动的目录内产品", "生产商 · 进口商",
      "按整机和部件的目录描述核对是否涉及强制性产品认证。普通工业泵整机应按具体型号、用途及特殊场景另行判断。",
      ["型号和规格书", "适用时的 CCC 证书"], cccCatalogue)],
    electrical: [rule("中国强制性产品认证（CCC）", "属于有效 CCC 目录且无适用豁免的电气设备", "生产商 · 进口商",
      "按目录和实施规则核对产品是否需要认证。适用时准备认证和标志资料，进口时按海关要求核验。",
      ["型号和技术规格", "适用时的 CCC 证书与标志"], cccCatalogue)],
    textiles: [rule("纺织产品基本安全要求", "在中国市场销售且落入 GB 18401 范围的纺织品", "生产商 · 进口商",
      "按产品用途核对基本安全类别及适用的技术要求。婴幼儿和儿童产品另查相应标准。",
      ["安全类别及产品标识", "适用的检验资料"], ["国家标准全文公开系统 · GB 18401", "https://openstd.samr.gov.cn/bzgk/std/std_list?p.p2=18401"])],
  },
  US: {
    customs: [rule("美国进口申报与商业发票", "商业货物进口美国", "进口记录人 · 出口方",
      "进口记录人或代理提交入境资料，供应方提供能说明品名、数量、价值及交易方的商业发票。正式入境另按适用要求准备申报摘要及担保。",
      ["商业发票", "适用的 CBP Form 7501 与担保"], cbp)],
    machinery: [rule("工作场所机械安全", "美国工作场所使用的适用机械", "使用方 · 雇主",
      "核对 OSHA 对旋转部件及其他危险部位的防护要求。供应商可提供设备防护配置及安全使用资料供买方核对。",
      ["设备防护说明", "安全操作资料"], ["美国职业安全与健康管理局 · 1910.212", "https://www.osha.gov/laws-regs/regulations/standardnumber/1910/1910.212"])],
    electrical: [rule("工作场所电气设备批准", "OSHA 规定需批准的设备及安装场景", "使用方 · 制造商",
      "确认设备及使用场景是否要求由认可测试实验室提供批准依据。需批准的产品及验收条件按具体标准判断。",
      ["适用的测试或认证资料", "型号及额定值"], ["OSHA · 需批准的产品", "https://www.osha.gov/nationally-recognized-testing-laboratory-program/products-requiring-approval"])],
    textiles: [rule("纺织品标识", "适用美国纺织或羊毛标签规则的产品", "制造商 · 进口商",
      "按适用规则标注纤维成分、原产地及责任企业。再按产品类型核对服装洗护标签或其他专项要求。",
      ["纤维成分及原产地标签", "责任企业名称或符合条件的识别号"], ["美国联邦法规 · 16 CFR 303", "https://www.govinfo.gov/content/pkg/CFR-2026-title16-vol1/xhtml/CFR-2026-title16-vol1-part303.html"])],
  },
  GB: {
    customs: [rule("英国进口申报", "按完整申报方式进口大不列颠的货物", "进口商 · 申报代理",
      "确认申报主体、商品编码和申报方式，并准备估价、来源及交易资料。北爱尔兰适用的安排需单独核对。",
      ["进口申报资料", "贸易单据", "适用的 EORI"], ukCustoms)],
    machinery: [rule("大不列颠机械安全", "供应至英格兰、苏格兰或威尔士且受机械法规约束的机械", "制造商 · 进口商",
      "核对机械分类、评估程序和适用标志。英国政府指南分别说明大不列颠与北爱尔兰的市场路径。",
      ["符合性声明", "技术文件", "使用说明"], ["英国商业与贸易部 · 机械安全", "https://www.gov.uk/government/publications/supply-of-machinery-safety-regulations-2008"])],
    electrical: [rule("大不列颠电气设备安全", "落入英国电气设备安全法规范围的产品", "制造商 · 进口商",
      "核对产品适用范围、风险、责任人标签及市场接受的符合性标志。北爱尔兰使用单独的指南。",
      ["符合性声明", "技术文件", "适用的产品标志"], ["英国商业与贸易部", "https://www.gov.uk/government/publications/electrical-equipment-safety-regulations-2016/electrical-equipment-safety-regulations-2016-great-britain"])],
    textiles: [rule("纺织品成分标签", "适用英国标签规定的纺织品", "制造商 · 进口商",
      "按规定标记纤维成分，并核对不同部件、豁免和经营者责任。",
      ["纺织纤维成分标签"], ["英国政府 · 纺织品标签", "https://www.gov.uk/guidance/textile-labelling"])],
  },
  HK: {
    customs: [rule("进出口报关", "进出口非豁免物品", "进口商 · 出口商",
      "按香港海关规定在进口或出口后 14 天内递交准确完整的报关资料。进口食品与非食品、出口及转口按相应表格办理。",
      ["进口或出口报关资料", "货物分类及贸易资料"], hkCustoms)],
    machinery: [rule("工业机械的危险部位防护", "在适用工厂及工业经营场所使用的机械", "雇主 · 设备使用方",
      "按香港劳工处指引检查传动装置、危险部位与防护设施。买方可向供应商索取设备防护设计及操作资料。",
      ["设备防护说明", "操作及维护资料"], ["香港劳工处 · 机械防护", "https://www.labour.gov.hk/tc/public/pdf/os/A/GOM.pdf"])],
    electrical: [rule("家用电气产品安全", "在香港供应且落入规例范围的家用电气产品", "供应商",
      "核对产品是否为订明产品，并取得可接受的安全规格证明书。工业用途设备按其用途与适用规定另行核对。",
      ["安全规格证明书", "型号和额定值"], ["香港机电工程署", "https://www.emsd.gov.hk/en/electricity_safety/frequently_asked_questions/related_to_electrical_products/index.html"])],
    textiles: [rule("纺织品商品说明", "在香港商业活动中提供的货品说明", "贸易商 · 零售商",
      "核对标签、包装及销售材料中的成分、产地等陈述，避免虚假商品说明。保留能支撑这些陈述的商业资料。",
      ["商品标签", "成分和原产地支持资料"], ["香港海关 · 商品说明条例", "https://www.customs.gov.hk/en/service-enforcement-information/consumer-protection/trade-desc/index.html"])],
  },
  MO: {
    customs: [rule("外贸申报与受管制货物准照", "澳门进口或出口，适用申报或准照制度时", "进口商 · 出口商",
      "先按适用的进口或出口表核对是否需要准照。申请准照和向澳门海关申报可经官方电子服务办理。",
      ["申报单", "适用时的进口或出口准照"], moCustoms)],
    electrical: [rule("受管制无线电通信器材", "列入澳门准照管理清单的无线电通信器材", "进口商",
      "按设备型号和无线功能向邮电局核对是否属于受管制器材，并按电子报关指南核对许可证件。",
      ["技术规格", "适用时的进口准照"], ["澳门邮电局", "https://telecommunications.ctt.gov.mo/en/Services/FAQ"])],
  },
  CH: ch,
  LI: { customs: [rule("列支敦士登与瑞士关税区", "货物通过瑞士关税区进口至列支敦士登", "进口商",
    "从瑞士联邦海关官方查询入口核对货物归类及申报路径。产品市场规则另按适用法律核对。",
    ["商品编码", "商业单据", "申报资料"], ["瑞士联邦海关 · 企业进口清单", "https://www.bazg.admin.ch/en/importation-checklist-companies"])] },
  NO: { customs: [rule("挪威货物进口", "企业把货物进口至挪威", "进口商 · 申报代理",
    "在挪威海关核对商品编码、适用税费、限制及申报程序。随附资料按商品及申报方式确定。",
    ["商业发票", "商品编码", "适用时的许可或限制文件"], ["挪威海关 · 企业进口指南", "https://www.toll.no/en/corporate/import/import-guide-for-beginners"])] },
  TR: { customs: [rule("土耳其进口监管与申报", "货物进口至土耳其", "进口商 · 申报代理",
    "依商品归类核对进口制度、税则及商品特定措施。符合性检查要依据适用的技术法规及当年进口检查公告。",
    ["商品归类", "海关申报资料", "适用时的符合性资料"], ["土耳其贸易部 · 进口制度", "https://www.trade.gov.tr/customs-formalities/frequently-asked-questions/import-regime"])] },
  SG: {
    customs: [rule("TradeNet 进口许可证", "进口货物至新加坡并需办理许可证时", "进口商 · 申报代理",
      "经 TradeNet 提交进口许可申请，并按受控货物分类确定是否需要主管机构批准。",
      ["TradeNet 进口许可证", "贸易单据", "适用的机构批准"], sgCustoms)],
    electrical: [rule("受管制家用产品与 SAFETY Mark", "属于新加坡受管制清单的家用电气等产品", "供应商",
      "核对产品是否属于受管制类别，并根据风险等级核对测试、注册及 SAFETY Mark 要求。",
      ["适用的符合性资料", "产品注册资料", "SAFETY Mark"], ["新加坡消费品安全办公室", "https://www.consumerproductsafety.gov.sg/suppliers/cpsr/overview-of-cpsr/"])],
  },
  MY: {
    customs: [rule("马来西亚进口申报", "向马来西亚进口商业货物", "进口商 · 海关代理",
      "核对进口申报、运输资料和商业文件。按货物归类确认是否需要特定主管部门的批准。",
      ["商业发票", "装箱资料", "提单或空运单"], ["马来西亚皇家海关 · 进口流程", "https://www.customs.gov.my/images/03-import/import/panduan_ringkas_prosedur_import_2023.pdf"])],
    electrical: [rule("马来西亚受管制电气设备", "落入马来西亚受管范围的电气电子设备", "进口商 · 供应商",
      "查马来西亚提交的产品分类和负责机构，按具体产品核对批准证书、测试及标志要求。",
      ["规格书", "适用的测试报告与批准证书"], ["东盟资料库 · 马来西亚电气监管文件", "https://asean.org/wp-content/uploads/2026/03/REGULATORY-REGIME-OF-MALAYSIA-UpdateList_January-2026.pdf"])],
  },
  ID: { electrical: [rule("印度尼西亚电气产品认证范围", "属于印度尼西亚强制监管清单的电气电子产品", "生产商 · 进口商",
    "按产品范围和技术标准确定是否涉及强制 SNI 或其他主管机构的要求，再查具体的合格评定路径。",
    ["产品规格", "适用的 SNI 或其他合格评定资料"], ["东盟资料库 · 印度尼西亚电气监管文件", "https://asean.org/wp-content/uploads/2025/02/Update-Reg-regime-of-Indonesia-ao-17022025.pdf"])], },
  PH: { electrical: [rule("菲律宾强制产品认证", "菲律宾标准主管机构列入强制产品认证范围的产品", "制造商 · 进口商",
    "按产品清单核对适用的 PS 许可或进口商品清关认证（ICC）路径及对应标志。",
    ["适用的 PS 许可或 ICC 文件", "产品标签"], ["菲律宾产品标准局", "https://bps.dti.gov.ph/product-certification/product-certification-schemes"])], },
  VN: { machinery: [rule("二手机械进口条件", "向越南进口受相关决定约束的二手机械、设备或生产线", "进口商",
    "核对所列设备范围、年限和技术条件，并在官方资料库查看决定的修订及适用的检验证明。",
    ["设备型号与制造年份", "适用的检验证明"], ["越南工贸部 · 第 18/2019/QD-TTg 号决定", "https://vntr.moit.gov.vn/legal-documents?doc_code=18%2F2019%2FQD-TTg"])], },
  TL: {
    customs: [rule("商业货物进口申报", "进口商业货物至东帝汶", "进口商 · 海关代理",
      "按东帝汶海关的货物进出口流程准备资料，核对 ASYCUDA World 申报和适用许可。",
      ["商业发票", "运输资料", "海关申报"], tlCustoms)],
  },
};

const localPortals: Record<string, Source> = {
  CN: chinaCustoms, HK: hkCustoms, MO: moCustoms, US: cbp, GB: ukTariff, CH: swissProducts,
  SG: sgCustoms, TL: tlCustoms,
  NO: ["挪威海关", "https://www.toll.no/en/corporate/import"],
  IS: ["冰岛税务与海关", "https://www.skatturinn.is/english/companies/customs-matters/"],
  AD: ["安道尔政府 · 海关分类", "https://www.govern.ad/en/tematiques/impostos-taxes-i-duana/duana/nomenclatura/informacio-d-interes"],
  AL: ["CEFTA · 阿尔巴尼亚", "https://transparency.cefta.int/TradePortal?lid=5&pid=2"],
  BA: ["CEFTA · 波斯尼亚和黑塞哥维那", "https://transparency.cefta.int/TradePortal?lid=3&pid=3"],
  MK: ["CEFTA · 北马其顿", "https://transparency.cefta.int/TradePortal?lid=2&pid=4"],
  MD: ["CEFTA · 摩尔多瓦", "https://transparency.cefta.int/TradePortal?lid=7&pid=5"],
  RS: ["CEFTA · 塞尔维亚", "https://transparency.cefta.int/TradePortal?lid=6&pid=7"],
  XK: ["CEFTA · 科索沃", "https://transparency.cefta.int/TradePortal?lid=5&pid=8"],
  AZ: ["阿塞拜疆国家海关委员会", "https://customs.gov.az/en/sahibkarlar-ucun/gomruk-odenisleri"],
  GE: ["格鲁吉亚税务局 · 商品编码", "https://www.rs.ge/CommodityCodes-en"],
  MC: ["欧盟委员会 · 海关及税收地域范围", "https://taxation-customs.ec.europa.eu/taxation/vat/vat-directive/how-does-vat-work/territorial-scope_en"],
  SM: ["欧盟委员会 · 圣马力诺关税同盟", "https://trade.ec.europa.eu/access-to-markets/es/content/union-aduanera-ue-san-marino"],
  TR: ["土耳其贸易部 · 技术法规", "https://www.trade.gov.tr/legislation/product-safety-and-technical-regulation"],
  UA: ["乌克兰国家海关署", "https://customs.gov.ua/en/mitni-platezhi"],
  BN: ["文莱国家贸易资料库", "https://www.bdntr.gov.bn/"],
  KH: ["柬埔寨国家贸易资料库", "https://www.cambodiantr.gov.kh/"],
  ID: ["印度尼西亚国家单一窗口", "https://www.insw.go.id/intr"],
  LA: ["老挝贸易门户", "https://www.laotradeportal.gov.la/"],
  MY: ["马来西亚国家贸易资料库", "https://mytraderepository.customs.gov.my/"],
  MM: ["缅甸国家贸易门户", "https://www.myanmartradeportal.gov.mm/"],
  PH: ["菲律宾国家贸易资料库", "https://pntr.gov.ph/"],
  TH: ["泰国国家贸易资料库", "https://www.thailandntr.com/"],
  VN: ["越南工贸部 · 贸易资料库", "https://vntr.moit.gov.vn/guide-to-trade"],
};

function portalFor(market: Market): Source {
  return localPortals[market.code] ?? ({
    eu: euTrade, eea, cefta, europe: globalTrade, asean, asia: globalTrade, america: globalTrade,
  }[market.group]);
}

export function entriesFor(market: Market, industry: Industry): Entry[] {
  const local = country[market.code];
  const inherited = market.group === "eu" ? eu : undefined;
  const customs = local?.customs ?? inherited?.customs ?? [];
  const entries: Entry[] = [...(local?.[industry] ?? inherited?.[industry] ?? []),
    ...customs.map((entry): Entry => ({ ...entry, kind: "customs" }))];
  if (market.group === "eea") {
    entries.push({
      ...rule("欧洲经济区产品规则", "拟在欧洲经济区的欧洲自由贸易联盟成员市场投放商品", "制造商 · 进口商",
        "核对相关产品法规是否纳入欧洲经济区协定及适用调整，再向当地主管机构确认。海关申报另按当地规定。",
        ["产品归类和规格", "适用时的评估与标识资料"], eea),
      kind: "guide",
    });
  }
  if (market.group === "asean" && industry === "electrical" && market.code !== "TL") {
    entries.push({
      ...rule("东盟电气电子产品规则查询", "拟在东盟成员市场销售的适用电气和电子设备", "制造商 · 进口商",
        "区域框架可用于定位各市场的监管制度。按目的国和具体设备核对强制范围、认可的评估结果及本地注册。",
        ["电气规格书", "适用时的测试报告或合格评定资料"], aseanEee),
      kind: "guide",
    });
  }
  if (["AM", "BY", "KZ", "RU"].includes(market.code)) {
    entries.push({
      ...rule("欧亚经济联盟技术法规查询", "进入欧亚经济联盟成员市场的产品", "制造商 · 进口商",
        "按产品和商品编码查询联盟技术法规、适用过渡期及成员国的办理要求。另按交易路线和货物核对进出口限制。",
        ["商品编码", "规格书", "适用的合格评定文件"], ["欧亚经济委员会 · 贸易法规指南", "https://eec.eaeunion.org/upload/medialibrary/750/Guidance-on-the-Eurasian-Economic-Union-Trade-Regulation-2020.pdf"]),
      kind: "guide",
    });
  }
  const lookup = {
    machinery: "机械与泵准入查询", electrical: "电气设备准入查询", textiles: "纺织品准入查询",
  }[industry];
  entries.push({
    title: lookup,
    scope: "按具体商品和交易情况核对",
    responsibility: "出口方 · 进口方",
    detail: industries[industry].lookup + ` 在所列入口选择${market.name}，查找适用规定、限制及单证。涉及国内产品规定时，以当地主管机构公布的适用范围为准。`,
    documents: ["商品编码及规格", "原产地、交易主体及目的地"],
    source: portalFor(market),
    alternate: market.group === "asean" && market.code !== "TL" ? asean : undefined,
    kind: "guide",
  });
  return entries;
}

export const reviewedOn = "2026-11-22";
