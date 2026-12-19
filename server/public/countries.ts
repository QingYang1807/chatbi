// ISO3 + ISO2 pairs for World Bank economies (v2/country), mapped to localized names by ICU.
const codes = `ABWAW AFGAF AGOAO ALBAL ANDAD AREAE ARGAR ARMAM ASMAS ATGAG AUSAU AUTAT AZEAZ BDIBI BELBE
BENBJ BFABF BGDBD BGRBG BHRBH BHSBS BIHBA BLRBY BLZBZ BMUBM BOLBO BRABR BRBBB BRNBN BTNBT
BWABW CAFCF CANCA CHECH CHIJG CHLCL CHNCN CIVCI CMRCM CODCD COGCG COLCO COMKM CPVCV CRICR
CUBCU CUWCW CYMKY CYPCY CZECZ DEUDE DJIDJ DMADM DNKDK DOMDO DZADZ ECUEC EGYEG ERIER ESPES
ESTEE ETHET FINFI FJIFJ FRAFR FROFO FSMFM GABGA GBRGB GEOGE GHAGH GIBGI GINGN GMBGM GNBGW
GNQGQ GRCGR GRDGD GRLGL GTMGT GUMGU GUYGY HKGHK HNDHN HRVHR HTIHT HUNHU IDNID IMNIM INDIN
IRLIE IRNIR IRQIQ ISLIS ISRIL ITAIT JAMJM JORJO JPNJP KAZKZ KENKE KGZKG KHMKH KIRKI KNAKN
KORKR KWTKW LAOLA LBNLB LBRLR LBYLY LCALC LIELI LKALK LSOLS LTULT LUXLU LVALV MACMO MAFMF
MARMA MCOMC MDAMD MDGMG MDVMV MEXMX MHLMH MKDMK MLIML MLTMT MMRMM MNEME MNGMN MNPMP MOZMZ
MRTMR MUSMU MWIMW MYSMY NAMNA NCLNC NERNE NGANG NICNI NLDNL NORNO NPLNP NRUNR NZLNZ OMNOM
PAKPK PANPA PERPE PHLPH PLWPW PNGPG POLPL PRIPR PRKKP PRTPT PRYPY PSEPS PYFPF QATQA ROURO
RUSRU RWARW SAUSA SDNSD SENSN SGPSG SLBSB SLESL SLVSV SMRSM SOMSO SRBRS SSDSS STPST SURSR
SVKSK SVNSI SWESE SWZSZ SXMSX SYCSC SYRSY TCATC TCDTD TGOTG THATH TJKTJ TKMTM TLSTL TONTO
TTOTT TUNTN TURTR TUVTV TZATZ UGAUG UKRUA URYUY USAUS UZBUZ VCTVC VENVE VGBVG VIRVI VNMVN
VUTVU WSMWS XKXXK YEMYE ZAFZA ZMBZM ZWEZW`.split(/\s+/)
const zh = new Intl.DisplayNames("zh-CN", { type: "region" })
const en = new Intl.DisplayNames("en", { type: "region" })
const aliases: Record<string, string[]> = {
  CHN: ["中国", "中国大陆", "我国", "中华人民共和国", "中国内地", "China"],
  HKG: ["中国香港", "香港"],
  MAC: ["中国澳门", "澳门"],
  CHI: ["海峡群岛"],
  USA: ["美国", "美利坚合众国", "US"],
  GBR: ["英国", "UK"],
  IDN: ["印度尼西亚", "印尼"],
  AUS: ["澳大利亚", "澳洲"],
  ARE: ["阿联酋"],
  SAU: ["沙特阿拉伯", "沙特"],
  KOR: ["韩国", "南韩"],
  RUS: ["俄罗斯", "俄国"],
  SGP: ["新加坡", "狮城"],
  WLD: ["全球", "世界", "全世界", "world", "global"],
  EUU: ["欧盟", "欧洲联盟", "EU"],
  EMU: ["欧元区"],
  HIC: ["高收入国家"],
  LIC: ["低收入国家"],
  OED: ["经合组织成员", "OECD"],
}
const names = new Map<string, string>()
const lookup = new Map<string, string>()
for (const pair of [...codes, "WLD", "EUU", "EMU", "HIC", "LIC", "OED"]) {
  const id = pair.slice(0, 3)
  const localized = pair.length === 5 && id !== "CHI" ? [zh.of(pair.slice(3)), en.of(pair.slice(3))] : []
  const entries = [...(aliases[id] ?? []), ...localized, id]
  names.set(id, entries[0] ?? id)
  for (const alias of entries) if (alias) lookup.set(alias.toLowerCase(), id)
}

export function countryLabel(code: string) {
  const name = names.get(code)
  if (!name) throw new Error("该国家或地区不在世界银行经济体名单中。")
  return name
}

// Match longer names first so that 印度尼西亚 and 南苏丹 count only once.
const countries = new RegExp(
  Array.from(lookup.keys())
    .sort((a, b) => b.length - a.length)
    .map((name) => {
      const exact = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
      return /[a-z]/i.test(name) ? `(?<![a-z.])${exact}(?![a-z.])` : exact
    })
    .join("|"),
  "giu",
)
const abbreviations: Record<string, string> = {
  中美日: "中国美国日本",
  中日韩: "中国日本韩国",
  中美欧: "中国美国欧盟",
  中美: "中国美国",
  美中: "美国中国",
  中日: "中国日本",
  中英: "中国英国",
  中印: "中国印度",
  中韩: "中国韩国",
  中德: "中国德国",
  中俄: "中国俄罗斯",
  美日: "美国日本",
  日美: "日本美国",
  英美: "英国美国",
}
export function economies(q: string) {
  const entities = new Set<string>()
  const rest = q
    .replace(/世界银行|世界发展指标|world bank|world development indicators|中国(?=台湾)/gi, "")
    .replace(
      /中美日|中日韩|中美欧|中美(?!洲|国)|美中(?!国)|中日(?!本)|中英(?!国)|中印(?!度)|中韩(?!国)|中德(?!国)|中俄(?!罗)|美日(?!本)|日美(?!国)|英美(?!国)/g,
      (s) => abbreviations[s],
    )
    .replace(countries, (name) => {
      const id = lookup.get(name.toLowerCase())
      if (!id || ((name.toUpperCase() === id || /^(us|uk|eu)$/i.test(name)) && name !== name.toUpperCase()))
        return name
      entities.add(id)
      return " "
    })
  return { entities: [...entities], rest }
}

export function publicCountries(q: string) {
  return economies(q).entities
}

export function requireCoverage(q: string, entities: string[]) {
  const rest = economies(q).rest
  if (
    /按国家|分国家|各国|各个国家|全球排名|世界排名|世界前|全球前|全球最(?!新)|最多的国家|排名前|top\s*\d/i.test(q)
  )
    throw new Error("请指定要对比的国家或地区，全球汇总不能代表各国排名。")
  if (
    /全国各|各省|各市|地级市|城市排名|分省|分市|省份|直辖市|地区生产总值|城市群|(?:省|市|县|区)(?:的|$)|北京|上海|广州|深圳|浙江|江苏|广东|台湾|东京|纽约|加州|伦敦|巴黎|香港岛|东南亚|东亚|中东|北欧|南亚|大洋洲|南美洲|北美洲|美洲|欧洲|非洲|亚洲/.test(
      rest,
    )
  )
    throw new Error("无法核对指定区域，仅支持已收录的经济体，不能用国家数值代替省市数据。")
  // Remove compound names before counting comparators, e.g. 波斯尼亚和黑塞哥维那.
  const other = rest.replace(
    /货物和服务|总和生育率|goods and services|(?:和|与|跟|、)\s*(?:(?:19|20)\d{2}年?|今年|去年|前年|上年|往年|同比|增速|趋势|走势)/gi,
    "",
  )
  const links = other.match(/(?:和|与|跟|、|\bvs\.?|\band\b)/gi)
  if (links && links.length >= entities.length)
    throw new Error("未能识别全部比较对象，请一次查询一个指标，写全国家或地区名称。")
}
