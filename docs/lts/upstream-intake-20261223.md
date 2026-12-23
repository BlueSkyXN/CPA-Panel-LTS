# 2026-12-23 上游 v1.29.9 增量审查

本轮从 Panel LTS `f72e5b17` 出发，接续 [v1.29.8 审查](upstream-intake-20261216.md)。上游 `dab02725b6e834b3a4a7235e40255c24fffc3550..98adea3111c90721ad458d7c9b547376e2829b9e` 只有一项变更。

| 上游提交 | 分类 | 处理依据 |
| --- | --- | --- |
| [98adea31](https://github.com/router-for-me/Cli-Proxy-API-Management-Center/commit/98adea3111c90721ad458d7c9b547376e2829b9e) | `reject` | 只更新 APIKEY.FUN 预置域名、配套文案及测试。按[商业中立约定](panel-protected-deltas.yaml)跳过，保留通用的自定义地址配置。 |

## 配套 Core 更新

按 Core 上游 [31461bdd](https://github.com/router-for-me/CLIProxyAPI/commit/31461bdd145d67acce71f6f7c3a51ac1be6f3af8) 的配置语义适配 [Provider 工作台](v8-config-compatibility.md)。组与单个 Key 都能设置 `account-id`，单个 Key 清空后恢复继承。沿用 v8 配置的 ETag 条件写入，编辑其他字段时保留原有覆盖值和未知配置。

LTS 请求明细接收可选的 `account_id`，在展开行和 CSV、JSON 导出中提供该字段。旧明细可继续查看和导入，认证索引、费用计算和聚合维度保持原有规则。发布资产仍为 `management.html`。
