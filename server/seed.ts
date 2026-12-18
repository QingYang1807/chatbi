import type { Model } from "../shared/model"

const regions = {
  华东: ["上海", "杭州", "苏州", "南京", "宁波", "济南", "厦门", "合肥", "青岛"],
  华南: ["深圳", "广州", "珠海", "佛山", "南宁", "海口"],
  华北: ["北京", "天津", "石家庄", "太原", "呼和浩特"],
  西南: ["成都", "重庆", "昆明", "贵阳"],
  华中: ["武汉", "长沙", "郑州"],
  西北: ["西安", "兰州"],
  东北: ["大连", "哈尔滨"],
}

const catalog = {
  数码电子: { 降噪耳机: 699, 机械键盘: 389, 运动相机: 1999, 智能手表: 1299 },
  生活家电: { 咖啡机: 899, 扫地机器人: 2480, 空气炸锅: 329, 除湿机: 999 },
  家居日用: { 保温杯: 109, 乳胶枕: 189, 护眼台灯: 249, 收纳箱: 65 },
  运动户外: { 露营帐篷: 790, 骑行头盔: 219, 徒步背包: 529, 瑜伽垫: 155 },
  美妆个护: { 电动牙刷: 399, 保湿面霜: 258, 防晒乳: 110, 洁面凝露: 89 },
  食品饮料: { 挂耳咖啡: 59, 每日坚果: 128, 乌龙茶: 89, 燕麦奶: 76 },
}

export function seed(): Model {
  // A fixed sequence keeps the example reproducible across workspaces and restarts.
  let state = 20261130
  const draw = () => {
    state = (state * 16807) % 2147483647
    return state / 2147483647
  }
  const pick = <T>(items: T[]) => items[Math.floor(draw() * items.length)]
  const places = Object.entries(regions).flatMap(([region, cities]) => cities.map((city) => ({ region, city })))
  const customers = Array.from({ length: 1600 }, (_, index) => ({
    id: `C${10001 + index}`,
    customer: `顾客 ${10001 + index}`,
    segment: pick(["普通会员", "普通会员", "普通会员", "银卡会员", "银卡会员", "金卡会员", "企业客户"]),
    ...pick(places),
  }))
  const products = Object.entries(catalog)
    .flatMap(([category, prices]) =>
      Object.entries(prices).map(([product, price]) => ({ category, product, price })),
    )
    .map((item, index) => ({ ...item, id: `P${101 + index}` }))
  const orders = Array.from({ length: 730 }, (_, day) => {
    const date = new Date(Date.UTC(2024, 11, day + 1))
    const month = date.getUTCMonth()
    const seasonal = [0.97, 0.78, 1.09, 1, 1.04, 1.29, 1.02, 1.09, 1.2, 1.13, 1.47, 1.15][month]
    const promotion = (month === 5 && date.getUTCDate() === 18) || (month === 10 && date.getUTCDate() === 11)
    const count = (12 + day / 95) * seasonal * (promotion ? 3.5 : 0.7 + draw() * 0.6)
    return Array.from({ length: Math.round(count) }, (_, index) => {
      const customer = pick(customers)
      const item = pick(products)
      const channel = pick([
        "天猫",
        "天猫",
        "天猫",
        "京东",
        "京东",
        "抖音",
        "微信小程序",
        "线下门店",
        day > 364 ? "抖音" : "京东",
      ])
      const quantity = customer.segment === "企业客户" ? 3 + Math.floor(draw() * 5) : draw() > 0.84 ? 2 : 1
      const amount = item.price * quantity * (promotion ? 0.79 : 0.84 + draw() * 0.16)
      return {
        id: `S${date.toISOString().slice(0, 10).replaceAll("-", "")}${String(index + 1).padStart(3, "0")}`,
        date: date.toISOString().slice(0, 10),
        channel,
        customer_id: customer.id,
        product_id: item.id,
        amount: Number(amount.toFixed(2)),
        profit: Number((amount - item.price * quantity * (0.54 + draw() * 0.18)).toFixed(2)),
        quantity,
      }
    })
  }).flat()

  return {
    name: "全渠道零售",
    tables: [
      {
        id: "orders",
        label: "订单",
        key: "id",
        fields: [
          { id: "id", label: "订单编号", type: "text" },
          { id: "date", label: "订单日期", type: "date", aliases: ["日期", "下单时间"] },
          { id: "channel", label: "渠道", type: "text", aliases: ["销售渠道", "平台", "来源"] },
          { id: "customer_id", label: "买家编号", type: "text" },
          { id: "product_id", label: "货品编号", type: "text" },
          { id: "amount", label: "实付金额", type: "number" },
          { id: "profit", label: "订单毛利", type: "number" },
          { id: "quantity", label: "购买数量", type: "number" },
        ],
        rows: orders,
      },
      {
        id: "customers",
        label: "客户",
        key: "id",
        fields: [
          { id: "id", label: "客户编号", type: "text" },
          { id: "region", label: "地区", type: "text", aliases: ["区域", "大区", "地域"] },
          { id: "city", label: "城市", type: "text", aliases: ["地市"] },
          { id: "segment", label: "客户类型", type: "text", aliases: ["客群", "客户分群", "客户群体"] },
          { id: "customer", label: "客户", type: "text", aliases: ["用户", "客户名称", "买家"] },
        ],
        rows: customers,
      },
      {
        id: "products",
        label: "商品",
        key: "id",
        fields: [
          { id: "id", label: "商品编号", type: "text" },
          {
            id: "category",
            label: "品类",
            type: "text",
            aliases: ["商品类别", "类目", "类别", "商品品类", "产品类别", "产品品类"],
          },
          { id: "product", label: "商品", type: "text", aliases: ["产品", "商品名称", "单品"] },
          { id: "price", label: "标价", type: "number" },
        ],
        rows: products,
      },
    ],
    relations: [
      { from: "orders", field: "customer_id", to: "customers", key: "id" },
      { from: "orders", field: "product_id", to: "products", key: "id" },
    ],
    metrics: [
      {
        id: "revenue",
        label: "销售额",
        table: "orders",
        field: "amount",
        agg: "sum",
        unit: "元",
        aliases: ["营收", "收入", "销售收入", "成交金额", "GMV", "销售金额", "流水"],
        description: "已支付订单实付金额之和，已扣除优惠，未扣除后续退款。",
      },
      {
        id: "orders_count",
        label: "订单量",
        table: "orders",
        field: "id",
        agg: "count",
        unit: "单",
        aliases: ["订单数", "订单总数", "成交单数", "单量"],
        description: "按已支付订单编号计数，每笔订单一行。",
      },
      {
        id: "profit_total",
        label: "毛利润",
        table: "orders",
        field: "profit",
        agg: "sum",
        unit: "元",
        aliases: ["利润", "毛利", "利润额"],
        description: "实付金额减去商品成本后汇总，未扣除运营费用。",
      },
      {
        id: "avg_order",
        label: "客单价",
        table: "orders",
        field: "amount",
        agg: "avg",
        unit: "元",
        aliases: ["订单均价", "平均订单金额", "笔单价"],
        description: "按订单计算实付金额的算术平均值。",
      },
      {
        id: "buyers",
        label: "下单客户数",
        table: "orders",
        field: "customer_id",
        agg: "distinct",
        unit: "人",
        aliases: ["客户数", "买家数", "购买人数", "用户数"],
        description: "所选范围内下单的买家编号去重计数，各分组人数不可直接相加。",
      },
      {
        id: "units",
        label: "销量",
        table: "orders",
        field: "quantity",
        agg: "sum",
        unit: "件",
        aliases: ["销售量", "销售件数", "商品件数"],
        description: "已支付订单的购买数量之和。",
      },
    ],
  }
}
