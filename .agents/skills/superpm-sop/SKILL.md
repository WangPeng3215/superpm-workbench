---
name: superpm-sop
description: Use when a user asks an agent Harness to execute a pinned superPM SOP, or asks Codex to continue a run through the superPM SOP MCP tools.
---

# superPM SOP Harness 执行入口

Harness 在 agent harness 中负责启动和执行 SOP；superPM 管理多个自定义线性工作流、发布版本、Harness 授权与运行记录。用户可通过 Harness 或已登录的管理操作确认成果；通过 Harness 明确确认后无需再次网页确认。

开始前先检查当前连接的 MCP 工具列表。只有绑定授权与 Harness 的 start/resume、runId 操作工具实际可用时才能执行；工具未提供或本机 Harness 未配置授权时，明确说明不可用并停止，不声称尚未发生的工具调用成功。

## 授权与启动

Harness 绑定密钥是本机 MCP 进程的身份凭据，不是对话内容或 SOP 工具参数。它由 superPM 的授权管理创建并仅显示一次，应安全配置在本机 Harness/MCP 进程环境。使用桥接时按桥接说明通过安全标准输入传入，并只传给本机 MCP 子进程环境；不得放入 shell 命令、argv、URL、请求 JSON、产物或日志。

调用 `sop.execution.start` 时提交用户选定的 `workflowId`、真实需求的 `title`、`brief` 和 `idempotencyKey`。`expectedSopVersion` 可选，提供时须等于该工作流当前发布版本；省略时使用当前发布版。历史版本须先恢复为草稿并发布。可选 `startNodeId` 指定起点，之前节点保持 `not_started`，没有已确认产物可复用。停用或未发布的工作流不能启动。开始工具返回工作流身份、运行元数据及 `runId`；相同请求重试复用幂等键，改变工作流、起点或版本须用新键。调用 `sop.execution.resume` 时提交 `runId`、当前 `expectedVersion` 和 `idempotencyKey`；暂停运行使用原快照恢复，即使工作流后来停用也可继续。不得传入 `userId`、Harness 客户端名或任何令牌参数来指定身份。

## 获取固定执行包

使用 `sop.execution.get({ runId })` 读取当前节点。仅在授权绑定有效且该运行归属于该账号时继续；运行不存在、无权访问、已结束、暂停、取消或没有当前节点时停止并如实说明。

以返回节点的 `goal`、`prompt`、`input`、`output`、`deliveryFormat`、`completion`、`questions` 和 `executionMode` 为合同，按运行快照顺序处理动态节点。交付格式是提示元数据，提交仍使用文本，不代表文件上传。使用本次运行冻结的 Skill 正文、资源与版本；Skill 列表可为空，此时回执为 `[]`。对每个已配置 Skill，先读 `instructions`，再读其要求的资源，尤其 `superpm-adapter.md`、来源和依赖映射。不得用同名全局 Skill、上游在线新版本或记忆替换已固定内容。把已实际读取的每个 Skill 的 `{ id, digest }` 保留为提交回执；未读正文不能声称使用。

本地交付 Skill 必须按 `local-manifest.json` 做执行前检查：定位明确的本机目录，检查 Python 与列出的脚本/数据文件并核对 SHA-256。缺失、摘要不同或工具不可用时列明实际差异并提交 `waiting_external`，不能下载、安装或静默改用同名新版本，也不能声称完成原型。

## 登记能力与执行环境检查

能力中心登记的本地 Skill 使用 `delivery: managed` 交付入口正文快照，`origin: local_directory` 标记来源；它和上述带清单的 `delivery: local` 是不同交付方式。登记只冻结 SKILL.md，不代表相对资源、脚本、依赖或原目录在当前 Harness 主机可用。按包中的 sourceDirectory 和正文要求实际检查本机依赖；不能只因收到正文或登记存在就回报可用，也不能擅自安装、更新或调用未授权脚本。新发布固定 Skill/MCP 快照，后续目录修改不会替换本次执行内容。

执行包含 `capabilityRequirements` 时，先检查当前节点全部要求：本地 Skill 的正文和依赖可用；MCP 的 serverKey 对应当前 Harness 已连接的服务，全部 toolNames 实际存在并可使用。使用 `superpm_sop_check_capabilities` 回报 runId、nodeId、最新 expectedVersion、environmentId 和完整 results。environmentId 是本机环境的稳定标签，不含账号凭据；results 每项为 kind、id、包内 digest、status（available/unavailable）和实际检查 reason。不得自行指定 userId、bindingId 或 authorizationId。检查回报只说明当前绑定环境最近的实际观察，不等于第三方调用或业务工作已成功。

依赖不可用时直接用检查工具记录 unavailable 和原因，节点等待外部条件；无需伪造尚未读过的 Skill 回执。处理后重新读取执行包，再完整检查和回报。全部可用后，提交 review 时传入相同 environmentId 和最新 expectedVersion，Skill 已读回执仍按原合同提供。每次新节点、退回重做或恢复获得新执行授权后重新检查；旧绑定、旧环境、旧轮次的通过记录不能沿用。工具不可用时说明当前 MCP 尚未更新，停止该节点执行。

## 执行与提交

复用已有材料，不重复询问已回答的问题。每轮最多三个对当前判断有决定影响的问题；允许带标签的假设进入草案。把来源可追溯的事实、推断、假设与未知项分开，示例/模板不能作为本项目证据。实际访谈、实验、开发、测试、上线和指标数据没有发生时，如实等待用户或外部材料，不能把方案写成已执行。

只在当前节点范围内形成产物。读取仓库材料时遵守其项目规则；原型任务必须先读取原型根规则和目标 `requirement.json`，归属不明时停下补齐。规划、代码、测试和部署权限仍取决于当前对话授权；Harness 绑定不会授权提交、推送、发布或自动批准。

通过 `sop.execution.submit` 提交 `runId`、`nodeId`、`expectedVersion`、`content`、`status`、`skillReceipts` 和 `idempotencyKey`。`content` 是完整 Markdown 产物，包含结论、来源/证据、假设、缺口与下一步；不得含任何授权凭据。`status`：缺少用户必要信息用 `waiting_input`；等待真实访谈、实验、开发、测试、上线或本地依赖用 `waiting_external`；足以让用户评审用 `review`。`skillReceipts` 精确列出当前节点要求且已读取的 `{ id, digest }`，使用包内摘要，不自行伪造。相同内容的网络重试复用原幂等键；内容改变就生成新值。

版本冲突时重新获取执行包，检查新增输入、当前节点和修订后再处理，不盲目覆盖。提交本身不推进流程，`waiting_input` 与 `waiting_external` 不能当作完成。按已发布节点模式推进：

- `ai_auto`：按节点合同执行并自评；符合完成条件后提交 `review`，再调用 `sop.execution.confirm`。确认来源记录为工作流配置的自动推进，不能冒称用户验收；superPM 不解释自然语言完成条件。
- `ai_review`：提交 `review` 后等待当前对话中的用户明确确认；调用 `sop.execution.confirm` 时转交非空的用户确认理由。
- `human`：先等待 `waiting_external`，Harness 不代替用户完成工作；收到用户实际结果后通过非空 `resultSource` 保留其来源并提交 `review`，再等待用户明确确认，转交非空 `reason`。不能把 AI 生成内容标成用户实际结果。

补充资料调用 `sop.execution.input`；仅可选节点调用 `sop.execution.skip`；需要返工时调用 `sop.execution.return`，只能退回已开始的节点；暂停或取消调用 `sop.execution.lifecycle`。退回会使目标和后续已确认产物失效，旧提交仍保留。暂停后旧子执行授权失效，Harness 可通过同一绑定授权恢复原运行。旧版运行按 `ai_review` 执行，不能静默改为自动确认。

## 本机桥接

当前桥接是否已支持 Harness-first，以桥接帮助及实际 MCP 工具为准。若未提供 start/resume 与 runId 操作，停止并说明尚不可用；不得回退到旧的逐次执行令牌流程或网页确认。桥接可用后，遵循其本地使用说明，通过标准输入安全提供本机绑定授权；业务 JSON 只含工具要求的普通字段，不包含密钥。以结构化响应确认结果；MCP 与桥接均不可用时保留当前产物供用户恢复，并明确说明未提交。

能力检查的桥接命令是 `check-capabilities --file <request.json>`，映射到 `superpm_sop_check_capabilities`。凭据继续从安全标准输入提供，不进入请求文件。
