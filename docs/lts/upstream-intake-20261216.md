# 2026-12-16 上游 v1.29.8 增量审查

本轮从 Panel LTS `9ac6d1d6c6529bd21f58c7e9a17b2406836b61ca` 出发，沿用 [v1.29.7 的审查范围](upstream-intake-20261214.md)。上游 `2f5ab0eda009a91b7658c065f18a9c310cd5c192..dab02725b6e834b3a4a7235e40255c24fffc3550` 共三个提交，按 [同步手册](sync-runbook.md) 逐项处理。

| 上游提交 | 分类 | LTS 依据 | 处理及验证 |
| --- | --- | --- | --- |
| `46cffde41254c60f69f6cabec6aaa9a5ff88ca1e` | `adapt-port` | `d3c34724` | 只在决定额度组件时将 `kimi-ai` 归到 `kimi`。保留两个凭据标签、各自的请求域名，以及全部列表、紧凑卡片、运行时凭据的现有行为。覆盖列表排序、卡片渲染与请求地址。 |
| `3567e52475eea8da4f804312a46bbaa56a03364c` | `reject` | [PR #13](https://github.com/BlueSkyXN/CPA-Panel-LTS/pull/13) 与 [商业中立约定](panel-protected-deltas.yaml) | 不加入品牌首推或赞助入口。保留现有通用兼容提供商配置，沿用提供商与 LTS 契约检查。 |
| `dab02725b6e834b3a4a7235e40255c24fffc3550` | `adapt-port` | `9dc97071` | 对齐 Core 上游 `v8.1.28` 的 Google AI Ultra 月度共享额度。通过管理代理按凭据请求一次，保留版本头、连接与凭据代际校验。覆盖四语显示、空值、越界、时间格式和过期响应。 |

## 额度与兼容边界

- Google AI Ultra 调用 `GET /v1alpha:getUsagePerUserQuota`，使用顶层剩余百分比和重置时间。合法的零值可直接显示。若接口省略百分比，只有有效重置时间才能确认零余额。无法解析的响应显示错误。
- 额度查询继续经由 Core 的 `/v8/management/requests/api-call`。不再查询模型目录或逐模型计算月度余额。完整 Usage 数据、统计页面、配置写入与插件配额优先级维持原有契约。

## 验证

- `npm run test:quota` 通过 58 项，`npm run validate:lts` 与 `scripts/smoke-lts-panel.py` 通过。
- 在 Chrome 和模拟管理接口中分别打开 Kimi 国际版、国内版及 Google AI Ultra 凭据卡片，核对三个凭据各发一次额度请求，两个 Kimi 域名彼此独立，Google AI Ultra 显示共享月度余额与重置日期。未连接真实供应商。

## 配套 Core 更新

在合入 [Panel #180](https://github.com/BlueSkyXN/CPA-Panel-LTS/pull/180) 后，另行适配 Core 上游 `88bc4f757` 对应的 [视频设置和原始 YAML 下载](v8-config-compatibility.md) 及 [插件协议显示](plugin-readiness-management.md)。视频开关保持默认关闭。完整 Usage 继续读取 Core 实际记录，界面不根据模型名虚构视频次数或费用。

优先验证同批次发行的 Core、Panel 和插件。旧版过渡检查覆盖能力缺失时的读写保护、配置保留和历史数据导入，不要求旧版支持新增功能。
