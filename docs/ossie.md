# ChatBI 的业务本体与 Apache Ossie

## 按地区分析销售额

在「全渠道零售」数据源中输入“2026 年 11 月按地区看营收”。「营收」是销售额的别名，口径是汇总订单实付金额。地区来自客户表，订单通过买家编号关联客户编号。发布模型时会扫描主键和外键，拒绝一张订单连接到重复客户的情况，避免销售额翻倍。

打开「业务本体」查看数据定义。选择客户实体可找到地区字段，选择「指标口径」可检查销售额的来源、聚合方式和单位。需要按其他字段统计时，可以通过「关联维度表」引入另一张表的当前快照。后续源表修改不会自动同步到此快照。

示例由 `server/seed.ts` 按固定序列生成。2024 年 12 月 1 日至 2026 年 11 月 30 日包含 13,035 笔模拟订单、1,600 位模拟客户、24 个商品，无真实交易或顾客资料。销售额按优惠后实付统计，未扣除后续退款。客单价按订单求平均值。跨分组的下单客户数要在汇总范围内重新去重。

## 交换口径

在「业务本体 → Apache Ossie」下载已发布版本。将下列文件保持原名并存放在同一目录。

| 文件 | 用途 | ChatBI 支持 |
| --- | --- | --- |
| `model.yaml` | 数据表、字段、指标、自然语言别名、主键与关联 | 导入 YAML 或 JSON，导出 YAML |
| `ontology.yaml` | 实体类型、属性、标识和多对一关系 | 从已发布模型生成并导出 |
| `mapping.yaml` | 用物理字段填充实体标识与关系，引用另外两份文档 | 每个表都有主键时可生成并导出 |

三份文件均只描述模型，不含数据行。表名、字段名、别名、说明和指标逻辑可能涉及内部信息，请按数据治理要求处理。

编辑语义模型后，先点「验证模型」。校验通过后检查实体、关系和指标，再确认发布。只有工作区中有写权限的成员可以发布。更改前请下载当前模型，必要时可重新导入旧口径作为新版本。语义模型不能直接用于添加或删除物理表。

例如，在示例的 `metrics` 列表增加以下定义，发布后即可提问“本月最大单笔实收是多少”。

```yaml
- name: max_paid
  display_name: 最大单笔实收
  expression:
    sql: MAX(orders.amount)
  ai_context:
    synonyms: [最高订单金额]
  nonportable_extensions:
    - vendor_name: CHATBI
      data:
        unit: 元
```

## 当前边界

ChatBI 使用 [Apache Ossie (incubating) 核心规范](https://github.com/apache/ossie/blob/10cddf674c3dcebd5803c5e8ae25780b6b9b6046/core-spec/spec.md) 与[本体规范](https://github.com/apache/ossie/blob/10cddf674c3dcebd5803c5e8ae25780b6b9b6046/ontology/ontology.md)的 **0.3.0.dev0 草案**。此版本实现一个受限的可执行子集。三份 JSON Schema 来自同一上游提交，在 `server/vendor/ossie` 保留原件、许可证、NOTICE 和 DISCLAIMER。本地 Ajv 校验无需联网。上游仍在演进，不保证与其他草案版本兼容。

- 一个文档对应一个模型。仅绑定当前数据集中同名表和同名列。数据源可写为表名或单段 `kind: table` 标识。上传后的物理列为 `c1`、`c2` 等，可在实体详情中查看。YAML 需展开别名，禁止重复键。
- 主键使用单列，逐行验证非空与唯一性。多对一关联要求来源列类型与目标主键一致，允许来源值为空，非空值必须有匹配记录。拒绝同一方向重复关联和自关联。查询需要唯一的关联路径。
- 支持 `SUM`、`AVG`、`MIN`、`MAX`、`COUNT`、`COUNT(DISTINCT …)`。计数忽略空值，其余聚合要求数值列。模型级表达式引用 `表.字段`，表级表达式引用单个字段名，导出时统一为模型级。导入只提取白名单内的聚合类型和列标识，查询引擎另行生成参数化 SQL。
- 数据类型包括 String、Date 与 Float。整型列可声明 Integer，导出时统一为 Float。金额采用浮点数汇总，不适用于要求精确十进制的会计结算。
- 自然语言别名取自字段或指标的 `ai_context.synonyms`。单位使用可选的 `CHATBI` 扩展，仅影响显示。导入后重新导出会规范化关系名、类型和表级指标，注释、排版和未建模的描述性元数据不保留。其他厂商扩展、非便携表达式和计算列会被拒绝。
- 暂不支持独立本体或映射文件导入、规则推理、完整的 OSSIE_SQL_2026 表达式语言或通用 Ossie 查询协议。

## 复核方法

在 ChatBI 仓库根目录运行 `cd tests && bun test ossie.test.ts`。测试覆盖 YAML 和 JSON 往返、引入新别名和聚合后的真实问数结果、非法源表绑定、错误关联基数、悬空外键、重复主键与不支持的表达式。

另可用独立的 [Apache 校验器](https://github.com/apache/ossie/tree/10cddf674c3dcebd5803c5e8ae25780b6b9b6046/validation) 检查导出的三份文档。以下命令在上游仓库相应提交的目录执行，将 `EXPORTS` 设为下载目录的绝对路径。

```sh
uv run --no-project validation/validate.py "$EXPORTS/model.yaml" --report
uv run --no-project validation/validate.py --schema ontology/ontology.json "$EXPORTS/ontology.yaml"
uv run --no-project validation/validate.py --schema ontology/mapping.json "$EXPORTS/mapping.yaml"
```

在上述提交上，全渠道零售与一份含唯一编号、销售额和日期的两行表格各自导出的三份文档均已通过上游校验。全渠道零售的 17 个字段和 6 个指标均含标准 SQL 表达式。此结果只覆盖这些样本。
