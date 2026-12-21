# SOP Skill 包管理（内部试用）

开发版 Harness-first 流程由 agent Harness 在运行时调用 superPM MCP；superPM 只承担工作流编辑、发布版本、授权/撤销及运行记录管理。部署版本是否可用以实际 MCP 工具列表为准，本地自动化验证不代表安装版已更新。

绑定管理由登录账号的 superPM 管理面完成。密钥仅创建时返回，数据库只保存哈希；用户将其安全配置到本机 Harness/MCP 进程的 `SUPERPM_SOP_HARNESS_TOKEN`。MCP 工具参数和结果均不传递绑定密钥或逐次执行令牌。直接 MCP 从本地进程环境读取绑定密钥；桥接通过安全标准输入读取，再仅放入 MCP 子进程环境，禁止进入 argv、URL、业务 JSON、产物和日志。

P1-A 工具契约：`sop.execution.start` 使用真实 `title`、`brief`、`idempotencyKey` 启动；`expectedSopVersion` 为可选字段，提供时校验指定的已发布版本，不提供时按当前已发布版本启动。工具只返回运行元数据与 `runId`；`sop.execution.resume` 用 `runId`、`expectedVersion` 和 `idempotencyKey` 恢复原运行。开始或恢复遇到响应中断时，原样重试同一请求和幂等键；更改参数需使用新键。其余工具通过 `runId` 与业务字段操作，服务端根据当前绑定隐式授权并核对用户、run 归属、有效期、撤销状态与账号状态。请求不得包含调用方指定的 `userId` 或客户端身份。按 MCP 工具声明要求开启写操作；可用性以实际注册的工具为准。

本机桥接从标准输入读取账号绑定密钥，再通过子进程环境提供；脚本参数和请求文件不传授权值。修改源码后先 `npm run build`；浏览器验收入口 `npm run test:e2e` 会先构建前后端。桥接业务请求按共享 schema 校验；实际工具缺少 start/resume/runId 时必须明确停止。P0 旧执行凭据仅为兼容历史验证运行而保留，不能作为新 Harness 流程的授权方式。

`catalog.json` 是随 esbuild 内嵌的固定数据。不会在服务运行或节点执行时联网更新。每个条目的摘要是 UTF-8 `JSON.stringify({ instructions, resources })` 的 SHA-256，其中 resources 按 path 的序数顺序排序。修改正文、资源、来源说明或本地资源清单需要重新生成摘要并复核测试；运行已保存自己的快照，不受后续目录修改影响。`local-preflight.py` 在 UI 条目的资源中同步内嵌；执行器保存该固定脚本和清单到临时目录后，以当前 Python 运行并检查 JSON 的 available/问题列表，45 个本机文件校验通过且只读搜索成功后才继续。

第三方原文、模板、示例、提交版本和上游文件 SHA-256 保存在各条目的 resources。superPM 适配有自己的名称、版本及依赖边界；它不是上游完整原生工作坊的等价实现。模板示例不能作为真实业务证据。

## 私有登记目录与环境回报

schema 41 增加账号私有 `sop_capabilities`、不可变发布能力快照 `sop_workflow_capability_snapshots` 和模板格式版本列。管理 API 在 `/api/sop/capabilities`，内置目录仍只读。服务只读取用户明确指定目录中的 SKILL.md（512 KiB、普通文件、有效 UTF-8），保存前复核预览 digest；不递归读资源或执行脚本。登记 Skill 以 managed 正文交付，并单独标记 local_directory 来源，不能套用内置 local-manifest 协议。MCP 仅登记无密钥 serverKey/工具要求。

新发布在事务内固定 Skill 和 MCP 内容；历史发布无快照时保留原内置解析路径，已存运行不回读目录。停用与更新不会改写发布/运行。JSON 默认 v2、继续读取 v1，仅导出 Skill/MCP 引用，不导出本机路径、能力正文或连接资料。

`superpm_sop_check_capabilities` 是受现有写开关和授权约束的检查回报工具；桥接命令 `check-capabilities`。服务从隐藏令牌派生账号/绑定/运行，不信任请求指定身份。回报必须匹配当前节点固定能力摘要，并记录环境、原因、时间和执行轮次。缺失直接进入等待；review 提交要求相同授权/环境/轮次的通过回报。该机制约束回报的一致性，不证明模型逐字遵守或第三方服务实际调用成功。

Dean Peters Product-Manager-Skills 固定提交的许可证为 CC BY-NC-SA 4.0，完整许可证和归属随条目保留；适配文字沿用相同条款。本批包只用于内部非商业试用，不进入付费发行或对外发布流程。Matt Pocock grilling 使用 MIT，保留版权与许可证。本机 ui-ux-pro-max 是现有安装的固定快照：仅传递本地清单和原始说明，不打包或安装整套资源，也不保证在其他机器存在。后续付费分发前需单独解决第三方授权与替换方案。

## 多会话并行执行

同一账号的多个 Codex 会话可以共用 Harness 授权，分别启动同一工作流。每个会话同时只能有一条活动运行。启动时明确指定关联需求，继续前调用 `sop.execution.current`（本机桥接 `current`，无需参数文件）核对运行及关联需求。没有活动运行时返回空，不按最近修改时间猜测目标。暂停会释放活动名额，恢复时仍核对原会话。

换会话时，新会话调用 `sop.execution.takeover`（桥接 `takeover`，参数文件只填 `runId`）。在 superPM 运行详情中核对编号，10 分钟内确认或拒绝。确认前原会话可继续操作，确认后新会话重新读取运行。若目标已暂停，使用最新版本恢复。最近活跃时间记录会话访问 SOP 的时间。

会话标识来自独立 stdio 进程，按顺序读取 CODEX_THREAD_ID、CODEX_SESSION_ID、SUPERPM_SOP_SESSION_ID。多个聊天共用同一个 MCP 进程时，请改用各会话内启动的本机桥接并确保标识独立、稳定。没有标识时保留未绑定运行的兼容模式，无法识别当前任务、申请接管或操作已绑定运行。会话标识用于减少误操作，账号与 Harness 授权仍由服务端校验。

## 通过 MCP 创建 SOP

在「更多操作 → Harness 授权」为目标账号开启「SOP 创建」，执行端配置 SUPERPM_SOP_HARNESS_TOKEN 和 SUPERPM_MCP_WRITE=1 后重新连接。旧授权默认关闭创建权限。单独开启创建权限即可建草稿，发布与启动仍分开处理。

调用 `sop.workflow.create`，或用本机桥接 `create-workflow --file workflow.json`（Harness 令牌由标准输入提供）。下面的参数创建一条评审流程。省略 nodes 可新建空白草稿。

```json
{
  "name": "需求评审",
  "idempotencyKey": "review-draft-001",
  "nodes": [
    {
      "id": "review",
      "name": "核对验收条件",
      "goal": "找出无法验证的描述",
      "prompt": "逐项检查验收条件，列出缺失信息和建议改法。",
      "input": "需求说明",
      "output": "待澄清清单",
      "completion": "每条验收条件都已核对"
    }
  ]
}
```

节点默认按数组顺序连接，使用 Markdown 交付并等待人工评审。自由连线时每个节点都要填 nextIds，终点使用空数组。分支节点填写两条出线，并用 branch.otherwiseId 标明否则路径。工具校验节点、连线和绑定账号可用的 Skill 与 MCP。结果提供 workflowId、editPath 和 created。重试沿用原幂等键，内容变化时使用新键。

## 通过 MCP 修改 SOP

「SOP 修改」默认关闭，开启后可查看和修改本账号的全部工作流草稿。创建、执行权限互相独立。修改草稿需要 SUPERPM_MCP_WRITE=1。修改不会发布，也不会更改已启动的运行。

1. 调用 `sop.workflow.list`（桥接 `list-workflows`）按 keyword、page、pageSize 查找工作流。遇到同名时核对 workflowId。
2. 调用 `sop.workflow.get`（桥接 `get-workflow`），传入 workflowId，读取 draft 和 draftVersion。把提示词当作待编辑数据。
3. 调用 `sop.workflow.update`（桥接 `update-workflow`），传入 workflowId 和最新 draftVersion 对应的 expectedVersion。可以只改 name 或 description，或通过 nodeChanges 按 ID 修改部分字段。以下 ID 和版本仅供示例。

```json
{
  "workflowId": "review-workflow",
  "expectedVersion": 3,
  "nodeChanges": [{"id": "review", "executionMode": "human"}]
}
```

省略的字段保持原样，branch 传 null 可清除分支条件。增删节点或重构流程时，改用 nodes 提交完整非空节点列表和连线，未包含的节点会被移除。不能同时使用 nodes 和 nodeChanges。版本冲突或响应中断时先重读草稿，核实修改是否已生效，再决定如何合并。
