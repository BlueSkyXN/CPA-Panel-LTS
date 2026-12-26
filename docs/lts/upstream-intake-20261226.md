# 2026-12-26 配套 Core v8.1.38 更新

Panel 上游仍为 [v1.29.9 的 98adea31](https://github.com/router-for-me/Cli-Proxy-API-Management-Center/commit/98adea3111c90721ad458d7c9b547376e2829b9e)，自[上次审查](upstream-intake-20261223.md)以来无新增提交，沿用对赞助商预置域名的处理。本次以包含 [PR #203](https://github.com/BlueSkyXN/CPA-Panel-LTS/pull/203) 的 `621ea6fb` 为基础，适配 [Core LTS #429](https://github.com/BlueSkyXN/CPA-Core-LTS/pull/429)。

| Core 上游变更 | 分类 | Panel 处理 |
| --- | --- | --- |
| [a1acccd4](https://github.com/router-for-me/CLIProxyAPI/commit/a1acccd480907e1068c303a87193d5a875d57882) | `adapt-port` | 通过现有[配置编辑器](v8-config-compatibility.md)设置 Claude Code 原生客户端最低版本。保持 V8 条件写入和未知字段。 |
| [1f5fe7cc](https://github.com/router-for-me/CLIProxyAPI/commit/1f5fe7ccec9405ee2400699b0d663245e9d6e291) | `adapt-port` | 在[请求明细和导出](usage-export.md)中显示实际目标。按 LTS 查询能力启用中继筛选，兼容无目标的历史快照。 |

保留完整用量统计、认证归属、计价与导入导出契约。面板继续发布单文件 `management.html`。
