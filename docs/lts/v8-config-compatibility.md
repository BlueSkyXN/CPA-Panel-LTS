# v8 配置契约（V8-only）

自 2026-10-05 起，Panel 只配套 CPA-Core-LTS v8 版本线。用户按 v8 教程重新配置 Core；Panel 不再兼容 v7/v0 配置、不检测 legacy/mixed 布局、不通过 `/v0/management` 写任何配置。此前 2026-10-03/04 的“按布局分流”方案已被本文件取代（历史见 git 记录与 [2026-10-03 intake](upstream-intake-20261003-v8.md)）。

端点归属见 [v8 endpoint map](v8-endpoint-map.md)。

## 连接与客户端

- `apiClient` 固定访问 `/v8/management`；`ltsExtensionClient` 只承载 Core 没有 v8 等价路由的 LTS 扩展（完整 usage、usage query、Flow、插件 readiness 与插件自有路由、单凭证模型刷新、Home `/nodes`），访问 `/v0/management`。两者共享同一 transport：base URL、management key、connection generation、session write freeze、能力响应头与 401 处理。
- 登录、恢复会话和连接测试以 `GET /v8/management/config.yaml` 的合法 V8 文档及 ETag 验证连接，不依赖插件私有配置能否转成 JSON。只有该 V8 路由返回 404 且同一凭据能读到 `/v0/management/config` 时才诊断旧后端（`LegacyBackendError`）；v0 响应绝不作为数据或登录回退。
- 结构化配置保留 `/config` JSON 快路径。仅 `422 config_not_json_compatible` 启用所需配置子节点读取；所有响应（含缺失节点的 404）必须与原读取具有相同 ETag，且连接代际未变化。投影视图不带 `raw`，不能作为完整配置回写。其他错误仍由配置 store 保留并显示。

## 查找和编辑 Core 设置

配置面板可按中文名称、英文名称或完整路径查找设置，例如 `observability.usage.usage-detail-max-records`、`upstream.codex.model-fallback.mappings` 和 `server.response-compression.enabled`。点击搜索结果可定位到表单控件。切换到源码时，编辑器会定位所选字段；键不存在时只提示位置，不会自动创建配置。源码搜索也支持完整路径。

新增的可选开关可选「沿用默认值」「开启」「关闭」。恢复默认值会移除该键，显式关闭保留 `false`。数值 `0` 与空白输入分别处理。字符串列表每行一项，`[]` 表示明确配置空列表。模型回退按来源逐条配置，在每条规则内按目标模型的行序尝试。用量明细上限为 `0` 时不限制记录数；调低上限后，重载会使最早的明细退出查询和导出范围。

`access.resource-allowlists`、`oauth.settings`、`oauth.request-scoped-errors` 和 `oauth.providers.codex.live-media-relay.ice-servers` 通过设置搜索或源码的配置段菜单定位。带有注释的列表、使用锚点或别名的节点，以及包含未知属性的回退规则，请在源码中编辑。修改后仍需检查差异并确认保存。配置项受 Core 版本和运行模式限制，Home 下发的并发策略优先于本地设置。

### Claude Code 原生客户端最低版本

在可视化编辑器中搜索 `upstream.claude.header-defaults.min-native-version`，填写与 Claude User-Agent 主、次版本相同的完整版本号，例如 `2.1.325`。达到该版本才满足原生客户端的版本条件，其他识别条件仍然生效。此设置不改变出站 User-Agent。清空后移除该键，版本线不匹配时由 Core 按默认规则处理。连接尚未支持此字段的 Core 时，请保持原配置。

## 配置写入：ETag + If-Match

Core 对 `/v8/management/config*` 的每个 PUT/PATCH/DELETE 都要求恰好一个强 `If-Match`，值等于当前持久化文件的 sha256 ETag；缺失返回 `428 config_revision_required`，过期返回 `412 config_revision_conflict`。写成功后响应 ETag 为空。Panel 的规则：

- 由读取数据推导出的写入（provider 分组、client API keys、OAuth excluded/alias map、Ampcode 节点、插件配置、YAML 编辑器）必须携带**同一次读取**响应里的 ETag。
- 独立标量（请求日志开关、插件 enabled）写入前读取当前 revision（`GET /config.yaml`）再提交。
- 412/428 以冲突形式交给调用方（`isConfigRevisionConflict`），不盲目重试、不降级到 v0。
- 每次写入后都重新读取；ETag 不跨写入复用。
- `GET /v8/management/config` 及子路径在 404 时同样返回 ETag，缺失字段也有版本。

## Provider（Workbench）

在支持 `account-id` 的 Core 上，可在「高级运行策略」中填写组默认账号标识，也可为单个 Key 指定覆盖值。清空单个 Key 的覆盖值后，它会继承组设置。该标识会出现在请求明细和导出的 CSV、JSON 中，请勿填写密钥或其他敏感信息。未携带 `account_id` 的旧明细仍按原字段展示。

- 读：页面使用结构化配置视图；写操作直接读 `GET /v8/management/config/api-keys/{family}`，sponsor 快照读 `/config/api-keys`。Core 在子节点 JSON 视图同样注入 `auth_index`（官方拼写为 `auth-index`，两者都读），不再合并独立运行时列表；插件非 JSON YAML 不阻断 provider 管理。
- 写：`PUT /v8/management/config/api-keys/{family}`，按官方原生层（ee79a794）以持久化组快照（`ProviderSource`）和 `sourceIndex` 定位目标，只写变化字段，保留组名、共享策略、显式 null 继承、未知字段与模型元数据；模型改名按 `sourceIndex` 保留 force-mapping 等元数据（F23）。写前剥离 `auth_index`/`auth-index`。
- 目标已被他人修改时，基于旧快照的更新/删除在写请求前拒绝；读取与 PUT 之间的并发写由 Core 412 拒绝（F22）。
- 凭据编辑不能修改组级 `base-url`；从详情/编辑页的「编辑配置分组」入口修改组名、共享地址和重试/冷却/错误规则默认策略。提交前确认影响数量，写前核对整个组及成员快照，写后读回核对。分组重排可按唯一快照定位；成员变化、重复快照和 412 均拒绝继续。key 的已有覆盖值与未知字段保留，不自动拆组。OpenAI 原有整组编辑保持不变，sponsor 的非 OpenAI key 走相同组级边界。
- 分组运行策略遵循 provider 能力：Vertex 可编辑重试和冷却，但不提供 `request-scoped-errors` 控件；表单校验、字段构造与 API 序列化均关闭该能力。Codex 等支持错误规则的分组仍可保存空覆盖或具体规则。
- 不再存在布局分类代码与 legacy 反向适配器（F21，`npm run check:lts` 守护）。

## 配置编辑器

- 源码与可视编辑统一使用 `GET`/`PUT /v8/management/config.yaml`；保存前复读并比较内容，确认无变化后以该次读取的 ETag 提交，成功后复读。
- 保存被拒绝时，确认窗口保留草稿并显示原因。Panel 按 Core 返回的 `code`、`field` 和 `expected` 解释问题，在提交的 YAML 中核对字段后标出位置。点击「定位到配置项」返回对应控件或源码。仅有内部解码错误时，不把内部行号当成源码位置。
- 写入结果未知时，「重新读取」只刷新差异，需要再次确认才能提交。Core 已确认写入但回读失败时，「重新读取」只获取最新配置，不重复写入。
- `/config.yaml` 总是返回 canonical v8 树。可视编辑器仍以历史字段名组织界面，`src/utils/v8VisualProjection.ts` 把 canonical 节点投影到这些字段，并把改动映射回 canonical 路径；不再判断或接受其他布局。client keys 只映射到 `access.api-keys`，provider `api-keys` map 不参与；未知 YAML、插件 opaque 配置、payload AST 与注释保留。

新增 Codex 出站策略和 ZCode 上下文计数分别映射到 `upstream.codex.outbound`、`upstream.codex.zcode-context-usage`，与 Core 共享作用域保持一致。可视化编辑保留未知字段，并拒绝改写 alias 或不支持的父节点。

渠道模型策略位于 `oauth.model-policy`。编辑器读取 `/config.yaml` 返回的 YAML 和版本，只修改指定渠道的策略节点，再以原始 ETag 单次条件 PUT 保存；Panel 保留收到的其他字段、注释、anchor 和插件 opaque 节点。Core 既有的 canonical 化会展开普通 OAuth anchor；插件内部 anchor 在没有引用外部 anchor 时保留。缺失或显式 null 的策略 map 可初始化，alias 或不支持的目标节点会拒绝写入。非空的账号旧排除表覆盖渠道旧排除表。将渠道旧规则并入 denylist 时，启用的渠道黑名单也会约束原先使用独立旧排除表的账号。新策略和旧规则删除在同一次保存中完成。`/v0/management/oauth-model-policy` 仅用于能力探测，预览仍走 LTS 只读路由。

Core 在 Management 响应中以 `X-CPA-AUTO-MODEL: 1` 声明支持全局代选。Panel 在「网络与路由 → 账号选择」提供 `routing.auto-model.enabled` 和有序的 `routing.auto-model.candidates`。缺少能力声明时这两项只读。

## LTS 能力保留

完整 usage（导入/导出、事件、定价）、Flow V3、插件能力门控与 readiness、PAT 账号、Codex quota/reset credits/remote cloud、Ampcode（`/ai-providers/ampcode`，单次 `PUT /config/ampcode`）、赞助商 code0/infistar/fennoAI/qiniuCloud（及仅按配置识别、无推广链接的 Kimi）、provider 状态条（Workbench 中以完整 usage 的 auth-index 归因为主，recent requests 仅在 usage 关闭时回退）、主题/导航与多实例连接均保留。

## 已知边界

- 连接不提供 `/v8/management` 的 Home 控制面无法使用本 Panel。
- 插件配置的非字符串 map key 返回 `422 config_not_json_compatible`；普通结构化页面读取所需子节点，插件 JSON 表单提示转到 YAML 源码编辑。YAML 保存保留原有节点语义，未将插件配置转成 JSON 后回写。
- `configPatch.applyConfigPatch` 的多步计划只把第一步绑定调用方 revision，后续步骤复读 revision；需要原子性时使用单次 PUT。
- 多协议 sponsor 操作不是整体事务，部分成功走既有恢复流程。
- Core v8 对 provider/model/thinking 配置做严格 schema 解码：未知字段（如 `x-*` 扩展字段）会被 `400 invalid_config` 拒绝。Panel 的“保留未知字段”只对 Core 接受的字段有意义；高级 thinking JSON 中的自定义字段会在表单中显示 Core 的拒绝信息，不会落盘。
- 整文档 YAML PUT 丢文档尾注释的问题已由 Core `4ce50920` 修复；仍由真实 Core smoke 保留回归覆盖。

## 验证

- `npm run test:api-client` / `test:providers`：client 共享状态与 scope、v8-only `config.yaml` 修订写入、合成 v8 Core 下的 If-Match 同源、412/428 不重试、写后重读、F22/F23/F24、运行时策略继承意图、configPatch 修订绑定、Workbench 完整 usage 状态条。
- `npm run test:config`：canonical v8 可视投影、payload AST、cache affinity、敏感词等。
- `npm run validate:lts`、`npm run check:lts`。
- `npm run smoke:lts`：mock v8 Core（强制 If-Match、412/428、`auth_index` 注入、v0 仅限扩展路由）下的浏览器全流程。
- `npm run smoke:lts:core -- --core-dir <CPA-Core-LTS v8>`：真实 Core（临时目录构建、纯 v8 临时配置）下的登录、配置页 If-Match 保存回读、Workbench 继承/覆盖策略与磁盘 YAML/`auth_index` 回读、完整 usage 状态条、usage/Flow/插件页面；Core 缺陷会单独列出并使 smoke 失败。
- 本地 smoke 不代表部署、发布或线上验收。

## Codex 上下文压缩

在配置面板的 Codex 页搜索 `client.codex.compaction`。配套 Core 在 v8 配置读取响应中提供 `X-CPA-Codex-Compaction: 1`。没有该声明时表单只读，源码编辑器保存前也会检查当前快照，阻止更改该节点。与其他设置相同，保存需审阅差异并使用当前 ETag 作为 If-Match。

`prompt-profile` 默认选用 `codex` 结构化交接模板，可切回 `legacy`。多行 `summary-prompt` 和 `summary-prefix` 分别覆盖生成与回放文案，留空使用模板。恢复默认后保存，未管理的同级字段和其他设置继续保留。此设置作用于 CPA 本地摘要，客户端是否请求远程压缩由 Codex 自己的 `remote_compaction` 控制。

## Codex 视频与原始配置下载

在配置面板搜索 `multimedia.codex-video`，或打开「兼容性」下的「图像与视频」。实验性视频理解默认关闭。启用后，已鉴权的客户端能将单个不超过 32 MiB 的 MP4 暂存到当前实例，并通过有权限的本地 Codex OAuth 账号向上游提交视频。仅支持非流式 Responses 的画面分析。Home、插件路由和音频不在支持范围内。版本与权限限制见配套 Core 的 [视频使用说明](https://github.com/BlueSkyXN/CPA-Core-LTS/blob/main/docs/codex-video.md)。

- `GET /v8/management/config.yaml` 返回 `X-CPA-Codex-Video: 1` 时允许编辑开关。保存时依据当前修订重新核对，未声明支持时，源码与可视化编辑都不会写入该字段的改动。修改其他配置不会主动添加视频开关。
- 后端声明 `X-CPA-Config-Raw: 1` 时，源代码编辑器的下载按钮可通过 `?raw=true` 下载服务器当前保存的文件。下载前请确认连接与文件保存位置，文件可能包含密钥。原始数据按字节下载，与尚未保存的草稿分开，连接切换时放弃本次下载。若已连接的 Core 返回配置解析错误并仍声明原文读取能力，源代码编辑器保留下载入口，供用户取回原文件。
- 可视化编辑与源代码编辑仍读取 V8 配置视图。提交前保留差异审阅、同一连接和强 ETag 的 `If-Match` 检查。原始下载不会更新用于保存的配置版本。
