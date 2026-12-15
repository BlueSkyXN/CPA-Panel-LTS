# 2026-12-14 上游 v1.29.7 受保护选择性吸收（Selective-Port）

本批从 LTS `main` `4616c6364f909efb52827b71edc15c2f4e0ffa33`（`v1-lts-0.2.12`）出发，先集成并复核在途 PR（`#164` 登录短窗与多实例补测、`#177` Ollama Cloud 账号与配额），再对上游 `e5eb4fe63ad8a2a20d13022e13e6dc4d386ac07b..2f5ab0eda009a91b7658c065f18a9c310cd5c192`（`v1.29.0..v1.29.7`，共 108 个唯一提交、93 个第一父链提交）完成逐项分类与受保护选择性吸收。配套 Core 候选已同步至上游 `v8.1.25`（`4481f79016da72643d06e06989b570cef92de95e`）并集成 `#402` 及专项修复。

## 分类汇总（108 项）

| 分类 | 数量 | 说明 |
| --- | ---: | --- |
| `adapt-port` | 30 | 围绕连接安全、全仓禁存储降级、强 ETag 与完整多文档 YAML 读写链路、Core `v8.1.17..v8.1.25` 配置项、Vertex/Claude/OpenAI-compatible 保真、Google AI Ultra (SIWG)、SystemPage 模型搜索复制、以及凭据删传下安全与草稿退出守卫逐项适配到 LTS 架构 |
| `already-equivalent` | 36 | 已由 LTS 既有 `ManagementTransport` 连接代际、强 ETag `If-Match`、`readConfigBoolean`、SIWC 状态、Copilot 插件化配额、Codex 手动重置额度 sidecar 及既有 PR（`#159`、`#173`、`#176`、`#178`）覆盖 |
| `reject` | 19 | 与 LTS 受保护契约冲突：上游合作商推广目录（违反商业中立）、全局主题配色改版（冲突三套受保护主题）、`ProvidersWorkbenchPage` 与 `SystemPage` 破坏性视觉重写、上游 vitest/开发文档、已撤回提交 |
| `defer` | 23 | 经逐条源码核实，仅保留依赖上游独立 Routing Board 页面（`features/routing/` 在 LTS 不存在）、`ExcludedModelsPicker`/`OAuthErrorRulesEditor`/`features/quota` 等 LTS 未引入组件树，或约 1400 行独立 `CredentialRecoveryDialog` 新弹窗流程的项；每条均在本地 `UPSTREAM.tsv` 给出具体源码依据 |

## 本批集成与适配提交

| 主题 | LTS 候选提交 / 来源 | 对应上游提交 / PR | 核心行为 |
| --- | --- | --- | --- |
| 登录短窗与多实例测试 | `cca5d5cd`、`b756e0a7`、`3884cfc1` | Panel `#164`、`7ff4702e` | 1440×480 短窗登录页滚动与已保存连接补测；多实例 smoke 对齐 `/v8/management/config.yaml` 与 `/analytics/flow` |
| Ollama Cloud 账号与配额 | `c5dbc139`、`de036600`、`bdad33c5` + `PatAccountModal` 修复 | Panel `#177` + 补缺 | Ollama Cloud 账号表单、LobeHub 图标、`TYPE_COLORS` 配色、插件配额渲染；修复 `PatAccountModal` 下载失败时 `account_load_failed` 被 `plugin_unavailable` 覆盖的既有缺陷，并补齐 Chrome `smoke:pat-accounts` 覆盖 |
| 安全加固、导航与元数据 | `e765b40e` | `1b317ef4`、`0184d99c`、`2720e6e8`、`4233bfb9`、`571ddc5b`、`137dbaa6`、`7d5544a2` | 浏览器禁用 `localStorage`/`sessionStorage` 时优雅降级允许手动登录；登出清空通知与确认框；插件删除与 Codex 额度重置确认绑定弹窗打开前连接代际；`PageTransition` 图层键含 `pathname` 修复外部 hash 导航（`#595`）；`compareVersions` 支持 prerelease 与忽略 `+build`；OAuth 模型别名保留 `display-name`/`openapi` |
| Provider 写保护与 Vertex 规则 | `52a205f9` | `f1f90b0f`、`5c81b07a`、`e98c945d` | Vertex 分组与凭据表单启用 `request-scoped-errors`；Claude `cloak` 保留不透明后端字段与显式 `false` `cache-user-id`；编辑 OpenAI-compatible 密钥列表时原位保留无 `api-key` 的 keyless 成员 |
| 多文档 YAML 与 Core v8.1.17–v8.1.25 配置项 | `738f01f4` | `ef9c3e9a`、`5419a6f6`、`5c2f57db`、`d8e1ad49`、`2412ac54`、`d4c948e9` | `v8VisualProjection` 与 `configFile` 接入 `splitConfigStream`/`validateConfigStream` 保留多文档尾段；新增 `server.max-request-body-bytes`、`requests.tls-handshake-timeout-seconds`、`requests.streaming.send-keepalive-before-ft`、`routing.session-affinity-subagents`、`routing.session-affinity-rebind-on`、`routing.session-affinity-rebind-on-models`、`models.{catalog,codex-catalog,devin-catalog}` 及四语配置导航 |
| Google AI Ultra (SIWG) | `760fe51f` | `ddcdf7ca`、`34951f81` | `oauth.providers.google-ultra.{client-id,client-secret,client-version}` 可视化配置与版本字段规范化、OAuth 登录卡片（带配置缺失前置拦截）、AuthFile 图标/颜色、内置 Quota 解析与展示（含 proto3 省略 0% 处理）及四语翻译 |
| SystemPage 模型搜索与复制 | `e1d3ce39` | `2f5ab0ed` | 在保留 LTS 卡片结构与受保护契约前提下，为可用模型区新增按模型名/别名/描述过滤与点击一键复制模型 ID（含四语） |
| 多文档 YAML 全链路与配置草稿修复 | `20372d4d` | `ef9c3e9a`（补齐）、`dc68269e`、`6e387713` | `configListConflict`、`ConfigPage`、`FlowControlPage`、`configDraftYaml`、`configPatch`、`authFiles` 全部接入多文档流解析与尾段保留；源码模式支持编辑/修复编辑器草稿与无法可视化投影的合法 YAML（注：磁盘已语法损坏的服务端配置文件仍由 Core `/v8/management/config.yaml` 与 `configFileApi` 严格拦截，尚未实现服务端坏文件在线恢复）；切语言不重拉覆盖配置草稿 |
| 全仓禁用浏览器存储兼容 | `1f4adfd3`、`affa0498` | `1b317ef4`（补齐） | `PanelShell`、`ConfigPage`、`connectionProfiles`、3 个 Zustand persist store、`Usage`/`SystemPage`/`RequestEventsDetailsCard`、`uiState`/`language`/`pricing` 全部统一经 `optionalStorage` 捕获（含跨 realm `SecurityError` 与 `window` 优先解析），并加静态守护单测 |
| 凭据、导航、OAuth、Provider 与 CSS 安全修复 | `8ba9003e`、`18ffcaa6`、`49df3ae5` | `57dcc78e`、`965c97b9`、`3c7a11a7`、`afd65840`、`293b6f24`、`b0184e90`、`a223ad70`、`1be0b8b1`、`d68a779f`、`b8a94c66` | 严格校验凭据上传/删除回执（状态、请求文件名双射、去重、成功/失败零交叉，保留单文件 `{status:"ok"}` 简略回执，异常回执禁止假成功并重新同步服务端状态）与列表响应；批量/全量删除只提交确认快照文件名；单/批下载与 CRUD 全程绑定连接代际；脏草稿补 `beforeunload` 退出确认；Vertex 拒绝非 JSON 时清空旧选文件；OpenAI-compatible 空白行不按位置复活已删 key；Providers 默认打开首个已连接品牌；修复 4 处未定义 CSS 自定义属性并加全仓守护测试；同步更新 `scripts/smoke-auth-files.py` 适配 `/v8/management/credentials`、5 项菜单与异常回执 Chrome 回归并纳入 `validate:lts` 与 CI |

## 受保护契约核对

- 完整 `/usage` 页面、请求明细、缓存率分档着色、独立定价目录、导入导出、Flow V3、Cache Diagnostics、Codex 额度/远程云连接 sidecar、Pure White / Aurora Nebula / Aurora Dawn 三套主题、Tower 工作区布局与商业中立契约全部保持不变。
- 所有活跃语言包（`en`、`zh-CN`、`zh-TW`、`ru`）与 `*.lts.json` 覆盖层保持键结构完整对齐。
- 原生 v8 配置写入继续强制绑定当前连接最新强 ETag（`If-Match`），LTS `/v0/management/*` 扩展继续共享连接代际围栏。

## 验证

- `npm run validate:lts`（全部单元 suites、`check:lts` 特征与 LTS 契约守卫、`type-check`、`lint`、`build`、`guard-provider-switch.py`、`guard-config-replacements.py`、`smoke-cache-diagnostics.py`、`smoke-auth-files.py`）通过。
- `npm run test:quota`（57/57）通过。
- 真实 Chrome Playwright 冒烟：`smoke:lts`、`smoke:connections`（HTTP + `file://`）、`smoke:pat-accounts`（含 Ollama Cloud 与 `PatAccountModal` 加载失败重试修复）全部通过。
- 三向真实 Core × Panel Chrome 兼容矩阵（候选 Panel × 候选 Core、候选 Panel × 已发布 Core `13a4a4ced`、已发布 Panel `4616c636` × 候选 Core）按验收清单单独执行并留存结果。
