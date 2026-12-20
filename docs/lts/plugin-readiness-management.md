# 插件管理：配置、手动账号与就绪检查

## 产品规则

沿用 /plugins、现有 ConfigFields 编辑器、/auth-files 上传；不为单个供应商另建管理系统，不自动发模型或额度请求。Core 提供能力和事实，Panel 只保留未保存草稿及本次查询结果。

- Core /plugins 的 supports_auth、auth_provider、supports_readiness、executor_provider 都是可选增量字段。旧 Core 缺字段则隐藏就绪操作，不能推断支持。
- auth-only 插件显示“手动账号导入”，不显示 OAuth；跳转已有账号页面上传引用文件，不读取或存储原始凭据。
- “检查就绪”打开 Sheet，加载账号列表但不自动 probe。可选该 provider 的已启用账号；点击按钮调用 GET /plugins/:id/readiness?auth_index=...。
- 展示五层状态、版本和安全消息，明确已注册≠本地就绪≠远端请求/计费已验证。总 Ready 仅取后端布尔值，未知状态不能当成功。
- 不自动轮询；关闭、换插件或切换连接时旧响应不得更新当前 UI。语言切换只更新文案，不废弃当前诊断或使检查按钮永久停在 loading。无账号时可查 provider 范围，但不得声称账号已配置。
- 配置保存前重新读取插件节点，合并改动并保留未知字段，使用带 `If-Match` 的 PUT 写回该节点。布尔字段区分未设置（继承）、true、false。布尔和 enum 清除为继承时，从节点中移除对应的键。私有文件路径是服务端路径，不是浏览器上传内容。

## Coding Plan 手动账号与设备标识

API key 支持用户手工填写，不要求安装或登录官方客户端，也不自动查找凭据。设备标识可手填已有 deviceMid；编辑时留空保留已保存的值，新账号留空时生成一次 UUID v4 并随账号文件保存。手填值优先，不能因保存或请求重新轮换设备标识。用户主动导出的本地账号文件可经现有上传入口导入；浏览器和 Core 不扫描客户端目录。生成值表示新的持久化标识，不是已导入的官方设备，也不证明上游接受或折扣。

验收覆盖手填覆盖旧值、留空保留旧值、生成后重复编辑稳定、输入对象不变，以及四语言提示明确手填、生成/保留和计费边界。

## 所有者

```mermaid
sequenceDiagram
    participant UI as Panel draft/status
    participant C as Core config/auth
    participant P as Plugin runtime
    UI->>C: GET plugin config, PUT merged node with If-Match
    C->>P: generation-ordered reconfigure
    UI->>C: user-triggered readiness(auth_index)
    C->>P: validated scoped probe
    P-->>UI: safe snapshot through Core
```

## 验收

单测覆盖增量字段解析、旧宿主兼容、账号筛选、ready/unknown、不展开凭据、布尔与枚举继承清除；复用 API client 已有连接 generation 测试。四语言文案同步，保留完整 usage 与 capability gate。

实际本地 Core + synthetic Go 插件验收覆盖：手动账号标签、打开不自动诊断、provider-only 不就绪、选账号本地就绪、关闭、配置保存及回读。桌面 1280×720 已截图检查；手机 390×844 的真实 DOM/交互与横向边界已检查，截图工具超时，不冒充完成手机视觉验收。文件选择上传受当前浏览器能力限制未执行，复用现有 Auth Files 上传路径；旧宿主隐藏和跨连接延迟响应由单测/既有 API generation 测试及挂载边界检查覆盖，不声称已执行对应独立浏览器场景。

“配置已保存”表示插件配置节点已写入，不证明异步 reconfigure 已成功。查看 Registered/Effective，并手动诊断后再使用；插件拒绝重配置时宿主仍采用既有 reload 语义，Panel 不增加第二份运行态或自动推理请求。未部署生产。

## 宿主协议和会话绑定

插件管理页从 `GET /v8/management/plugins` 读取宿主支持的 `plugin_abi_versions`，旧宿主回退到 `plugin_abi_version`。宿主的 `plugin_schema_version` 是上限，已注册插件的 `schema_version` 可以更低。只显示插件实际声明的会话绑定建议、结果观察和恢复能力。Core 决定是否采用建议或恢复绑定。已注册插件返回 `fused: true` 时显示故障熔断，保留配置开关，暂停依赖运行实例的操作。

## 账号读取与插件实例

Copilot 登录信息和 CodeBuddy、Qoder 账号摘要只读取已知 GET 路由。先从宿主清单核对插件 ID 或注册名称、激活状态和路径，确认唯一所有者。正式库名可能带 `cpa-provider-` 前缀，路由中的供应商名仍用短名。调用 `/v8/management/plugin-routes/{实例 ID}/plugins/{供应商}/{操作}` 时带上实例代次及宿主提供的文件摘要。实例已更换时重新发起操作。只有旧宿主完全缺少实例描述时才使用原 v0 路由。
