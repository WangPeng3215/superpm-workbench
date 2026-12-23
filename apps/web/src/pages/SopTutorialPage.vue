<script setup lang="ts">
import { computed, ref } from "vue";
import { useRoute, useRouter } from "vue-router";
import WorkflowIcon from "../components/icons/WorkflowIcon.vue";
import { ElMessage } from "element-plus";
const route = useRoute(),
  router = useRouter();
function back() {
  if (route.query.from === "canvas" && window.history.length === 1) {
    window.close();
    return;
  }
  void router.replace("/sop");
}
function jump(index: number) {
  document.getElementById("part-" + index)?.scrollIntoView();
}
const chapters = [
  "搭建画布",
  "填写节点",
  "设置条件分支",
  "发布与运行",
  "复用与排查",
];
const passed = ref(true);
const examples = [
  {
    name: "需求评审",
    goal: "判断需求是否足够明确，可以进入排期。",
    input: "任务描述中的用户、场景和验收标准。",
    prompt:
      "检查目标用户、使用场景和可验证的验收标准。三项齐全只输出「通过」，否则只输出「需补充」。不要输出引号、标点或解释。",
    output: "通过 或 需补充",
    done: "结论与原始资料一致，全文只有一个结论。",
  },
  {
    name: "制定计划",
    goal: "给出可以执行的开发计划。",
    input: "原始需求和已确认的评审结论。",
    prompt:
      "把需求拆成开发任务，逐项列出依赖和验收方法。未确定的负责人和日期写待定。",
    output: "任务、依赖、验收方法清单。",
    done: "每项验收标准都有对应任务。",
  },
  {
    name: "补充资料",
    goal: "明确哪些信息需要用户补充。",
    input: "原始需求和已确认的评审结论。",
    prompt:
      "对照目标用户、使用场景、验收标准，列出缺失信息。仅针对缺失项提出具体问题，最多三条。",
    output: "待补充问题清单。",
    done: "每个问题都指向一项缺失信息。",
  },
  {
    name: "记录结论",
    goal: "留下本次评审的决定和下一步。",
    input: "评审结论和实际执行路径上的已确认产物。",
    prompt:
      "汇总本次结论。通过时附任务计划，需补充时附待答问题。不要为未执行的路径补写结果。",
    output: "评审纪要。",
    done: "纪要包含原始需求、评审结论和下一步。",
  },
];
const selected = ref(0);
const current = computed(() => examples[selected.value]!);
const launch =
  "请使用 superpm-sop 启动已发布的「需求评审」工作流。任务是让项目经理在需求列表按负责人筛选，验收标准是选中后只显示该负责人的需求，清空后恢复全部。请按节点要求执行，需要我确认时暂停。";
async function copy(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    ElMessage.success("已复制");
  } catch {
    ElMessage.warning("请选中文字手动复制");
  }
}
</script>
<template>
  <div class="guide">
    <header>
      <div>
        <WorkflowIcon /><b>SOP 实用教程</b
        ><el-button plain size="small" @click="back">返回画布</el-button>
      </div>
    </header>
    <div class="layout">
      <nav aria-label="教程目录">
        <a
          v-for="(title, i) in chapters"
          :key="title"
          :href="'#part-' + i"
          @click.prevent="jump(i)"
          ><span>0{{ i + 1 }}</span
          >{{ title }}</a
        >
      </nav>
      <main>
        <h1>从一条需求到一份评审纪要</h1>
        <p>
          用四个节点搭建「需求评审」工作流。资料完整时制定计划，缺少信息时列出问题，最后把实际结果汇总成纪要。
        </p>
        <figure>
          <div class="controls">
            <strong>选择评审结果</strong>
            <div>
              <button
                v-for="v in [true, false]"
                :key="String(v)"
                :aria-pressed="passed === v"
                @click="passed = v"
              >
                {{ v ? "通过" : "需补充" }}
              </button>
            </div>
          </div>
          <div class="diagram">
            <b>需求评审</b>
            <svg
              viewBox="0 0 60 120"
              preserveAspectRatio="none"
              aria-hidden="true"
            >
              <path :class="{ on: passed }" d="M0 60 C30 60 30 24 60 24" />
              <path :class="{ on: !passed }" d="M0 60 C30 60 30 96 60 96" />
            </svg>
            <div>
              <b :class="{ off: !passed }">制定计划</b
              ><b :class="{ off: passed }">补充资料</b>
            </div>
            <svg
              viewBox="0 0 60 120"
              preserveAspectRatio="none"
              aria-hidden="true"
            >
              <path :class="{ on: passed }" d="M0 24 C30 24 30 60 60 60" />
              <path :class="{ on: !passed }" d="M0 96 C30 96 30 60 60 60" />
            </svg>
            <b>记录结论</b>
          </div>
          <figcaption aria-live="polite">
            {{
              passed
                ? "通过 → 制定计划 → 记录结论"
                : "需补充 → 补充资料 → 记录结论"
            }}。这里只演示路径，不会启动工作流。
          </figcaption>
        </figure>
        <section id="part-0">
          <h2>01　搭建画布</h2>
          <ol>
            <li>
              点工作流名称右侧的「新建空白工作流」，在「更多操作 →
              工作流设置」中命名为「需求评审」。
            </li>
            <li>
              点顶部「添加节点」，把第一个节点命名为「需求评审」。选中它，点卡片右侧的
              ＋ 创建「制定计划」。<strong>重新选中「需求评审」</strong>，再点
              ＋ 创建「补充资料」。
            </li>
            <li>
              从「制定计划」点 ＋
              创建「记录结论」。按住「补充资料」右侧的圆点，拖到已有的「记录结论」上松开。两条路径共用一个汇合节点。
            </li>
            <li>
              点左下角「自动排列节点」，对照上图检查四条连线。连错时点击线条，再点断开图标。也可以在右侧「后续节点」里增删连接。
            </li>
          </ol>
          <p class="note">
            顶部「添加节点」创建独立节点。卡片 ＋
            只从当前节点连出一条新线，保留原有连线。滚轮缩放，右键拖动画布，左键拖动卡片只改变位置。左下角可切换专注模式。
          </p>
        </section>
        <section id="part-1">
          <h2>02　填写节点</h2>
          <p>
            点击画布上的节点，在右侧填写配置。第一次建议选「AI
            执行后人工确认」，逐步核对结果。下面可以切换查看每个节点的示例。
          </p>
          <div class="choices">
            <button
              v-for="(item, i) in examples"
              :key="item.name"
              :aria-pressed="selected === i"
              @click="selected = i"
            >
              {{ item.name }}
            </button>
          </div>
          <dl>
            <dt>节点目标</dt>
            <dd>{{ current.goal }}</dd>
            <dt>节点提示词</dt>
            <dd>
              {{ current.prompt }}
              <el-button link type="primary" @click="copy(current.prompt)"
                >复制提示词</el-button
              >
            </dd>
            <dt>所需输入</dt>
            <dd>{{ current.input }}</dd>
            <dt>预期输出</dt>
            <dd>{{ current.output }}</dd>
            <dt>完成条件</dt>
            <dd>{{ current.done }}</dd>
          </dl>
          <p>
            选择「AI
            自动执行」时，执行端自检通过后可确认并推进。选择「人工执行」时，需要你完成工作并在执行端提交实际结果。需要特定
            Skill 或 MCP 工具时，先在「更多操作 →
            能力中心」检查可用性，再绑定到节点。
          </p>
        </section>
        <section id="part-2">
          <h2>03　设置条件分支</h2>
          <p>
            选中「需求评审」，确认「后续节点」里只有「制定计划」和「补充资料」，再打开「条件分支」。
          </p>
          <dl>
            <dt>判断依据</dt>
            <dd>已确认产物</dd>
            <dt>判断方式</dt>
            <dd>等于</dd>
            <dt>判断值</dt>
            <dd>通过</dd>
            <dt>否则进入</dt>
            <dd>补充资料</dd>
          </dl>
          <p>
            检查画布上的「成立」指向「制定计划」，「否则」指向「补充资料」。普通节点的多条出线会依次执行，开启条件后只走命中的一路。汇合节点只执行一次。
          </p>
          <p class="note">
            这里要选「等于」。如果选「包含」，「未通过」也含有「通过」。选择「已确认产物」时，缺少确认结果会走「否则」。如果要按启动时的原始需求分流，把判断依据改为「任务描述」。
          </p>
        </section>
        <section id="part-3">
          <h2>04　发布与运行</h2>
          <details>
            <summary>怎样让 Codex 修改现有 SOP？</summary>
            <p>
              先保存画布上的改动。在「更多操作 → Harness
              授权」点击对应授权的「管理」，打开「SOP
              修改」并保存。此开关允许查看和编辑当前账号全部工作流草稿。执行端需要开启
              MCP 写入。
            </p>
            <p>
              例如「找到需求评审
              SOP，把初审改成人工执行，其他节点和连线保持原样。保存草稿后给我编辑链接。」如果同名，请指定工作流
              ID。
            </p>
            <p>
              Codex 先查找工作流并读取最新草稿，再按节点 ID
              保存修改。版本冲突时需要重新核对改动。刷新画布查看结果，确认后再发布。已有运行继续使用启动时的版本。
            </p>
          </details>
          <details>
            <summary>怎样让 Codex 通过 MCP 创建 SOP？</summary>
            <p>
              在「更多操作 → Harness 授权」点击对应授权的「管理」，打开「SOP
              创建」并保存。仅创建草稿无需开启「SOP
              执行」。请确保执行端已配置此授权并开启 MCP 写入，更新后重新连接
              MCP。
            </p>
            <p>
              可以直接对 Codex 说「用 sop.workflow.create 创建需求评审
              SOP。先梳理需求，再人工评审。通过后输出排期，否则生成补充清单。为每步写好输入、产物和完成条件，并返回编辑链接。」
            </p>
            <p>
              从返回的链接或顶部工作流列表打开草稿，检查连线和节点配置后手动发布。需要空白工作流时只需说明名称。
            </p>
          </details>
          <ol>
            <li>
              点左下角的圆形勾选图标「校验配置」。点击错误可定位到节点。修正后依次点顶部的「保存」和「发布」。草稿可以保留未连线的节点，发布时需要唯一入口，连线不能成环。
            </li>
            <li>
              准备执行端。这里的 Harness 指已接入 superPM 的执行环境，例如配置过
              superPM MCP 和 superpm-sop Skill 的
              Codex。首次使用时，在「更多操作 → Harness
              授权」点「新建授权」，填写名称，开启「SOP
              执行」，点击「签发授权」。将仅显示一次的配置行存入该环境的本机安全配置，勿粘贴到聊天中。
            </li>
            <li>
              在已授权的执行端发送下面的启动指令。工作流名称和任务描述可按实际情况替换。
            </li>
          </ol>
          <div class="launch">
            <p>{{ launch }}</p>
            <el-button plain size="small" @click="copy(launch)"
              >复制启动指令</el-button
            >
          </div>
          <p>
            发布后，在执行端启动工作流。点画布左下角的「运行记录」，在抽屉里搜索并选择任务。画布会切换到启动时的版本，高亮当前节点。点节点查看产物和修订历史，点「返回编辑」回到原草稿。
          </p>
          <p>
            节点处于「待确认」时，核对最新产物后点「确认产物」继续。若要返工，选择待确认或已确认的节点，点「退回修改」并填写原因。该节点和后续步骤的确认状态会重置，历史产物仍可查看。更换对话时，点「复制
            Harness 续接说明」，发给已授权的执行端继续同一次运行。
          </p>
        </section>
        <section id="part-4">
          <h2>05　复用与排查</h2>
          <details open>
            <summary>怎样复用这套工作流？</summary>
            <p>
              用「保存」右侧的下拉菜单选择「保存为工作流模板」，再从「更多操作 →
              模板库」创建新工作流。单节点模板仅保留节点配置。跨环境迁移可用「导出当前配置」和「导入配置」，导入后检查
              Skill 和 MCP 是否可用。
            </p>
          </details>
          <details>
            <summary>为什么修改后，正在运行的任务没有变化？</summary>
            <p>
              每次运行保留启动时的版本。修改后保存、重新发布，再从执行端发起新运行。在「更多操作
              →
              版本历史」选择历史版本，与当前发布版或已保存草稿对比。默认只显示有变化的节点。先保存画布上的修改，再按需恢复为草稿，核对后重新发布。
            </p>
            <p>
              在「更多操作 →
              干预反馈」查看记录，展开上下文或跳转到关联运行。点击「新增反馈」补记原因和上下文。筛选后点「应用筛选」，「复制证据」只使用已应用的条件。
            </p>
          </details>
          <details>
            <summary>多个 Codex 会话怎么同时处理不同需求？</summary>
            <p>
              可以在两个会话里分别用同一条工作流启动需求 A 和
              B。启动时指定关联需求。每个有独立标识的会话同时推进一条运行，暂停后可切换任务。继续时让
              Codex 调用 sop.execution.current 核对运行和需求。
            </p>
            <p>
              换会话时，让新会话用运行编号调用
              sop.execution.takeover。在「运行记录」打开对应运行，核对申请会话编号，10
              分钟内确认或拒绝。确认前原会话仍可操作，确认后新会话接手。已暂停的运行需再恢复。
            </p>
            <p>
              最近活跃时间来自该会话最近一次访问
              SOP，不代表在线状态。没有独立标识的执行端无法自动识别会话。
            </p>
          </details>
          <details>
            <summary>为什么没有运行记录，或任务停在某个节点？</summary>
            <p>
              确认选中了正确的工作流、已发布版本，并且执行端确实发起了运行。已有记录时，打开详情点「刷新运行」，查看是否等待补充资料、人工确认或环境检查。暂停的运行需要在执行端恢复。
            </p>
          </details>
        </section>
      </main>
    </div>
  </div>
</template>
<style scoped>
.guide {
  min-height: 100dvh;
  background: var(--bg-page);
  color: var(--text-body);
  font-size: 15px;
  line-height: 1.85;
}
header {
  background: var(--bg-surface);
  border-bottom: 1px solid var(--border-base);
  position: sticky;
  top: 0;
  z-index: 2;
}
header div,
.layout {
  max-width: 1040px;
  margin: auto;
  padding: 0 24px;
  display: flex;
  gap: 12px;
  align-items: center;
}
header div {
  height: 60px;
  font-size: 17px;
  color: var(--text-heading);
}
header svg {
  font-size: 24px;
  color: var(--brand);
}
header b {
  margin-right: auto;
}
.layout {
  align-items: flex-start;
  gap: 36px;
  padding-block: 36px;
}
nav {
  position: sticky;
  top: 100px;
  width: 166px;
  flex: none;
}
nav a {
  display: block;
  padding: 8px;
  color: var(--text-secondary);
  text-decoration: none;
  font-size: 14px;
  border-radius: 8px;
}
nav span {
  margin-right: 10px;
  color: var(--brand);
  font-size: 12px;
  font-weight: 600;
}
nav a:hover {
  color: var(--brand-strong);
  background: var(--bg-brand-soft);
}
main {
  flex: 1;
  min-width: 0;
  padding: clamp(18px, 4vw, 44px);
  border: 1px solid var(--border-base);
  border-radius: 16px;
  background: var(--bg-surface);
  overflow-wrap: anywhere;
}
h1,
h2 {
  line-height: 1.4;
  color: var(--text-heading);
  margin: 0 0 14px;
}
h1 {
  font-size: clamp(22px, 3vw, 30px);
}
h2 {
  font-size: 21px;
}
p,
ol {
  margin: 10px 0;
}
ol {
  padding-left: 22px;
}
li {
  padding-left: 5px;
  margin-bottom: 10px;
}
li::marker {
  font-weight: bold;
  color: var(--brand);
}
section {
  scroll-margin-top: 86px;
  margin-top: 32px;
  border-top: 1px solid var(--border-base);
  padding-top: 28px;
}
figure,
dl,
.launch {
  border: 1px solid var(--border-base);
  border-radius: 12px;
  padding: 16px;
  margin: 18px 0;
  background: var(--bg-subtle);
}
.controls,
.choices {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.controls {
  justify-content: space-between;
}
button[aria-pressed] {
  padding: 6px 10px;
  cursor: pointer;
  border: 1px solid var(--border-base);
  font: inherit;
  font-size: 13px;
  line-height: 1.4;
  color: var(--text-body);
  border-radius: 7px;
  background: var(--bg-surface);
}
button[aria-pressed="true"] {
  color: var(--brand-strong);
  background: var(--bg-brand-soft);
  border-color: var(--brand);
}
.diagram {
  display: grid;
  grid-template-columns: 1fr 0.55fr 1fr 0.55fr 1fr;
  align-items: center;
  margin: 20px 0;
}
.diagram b {
  display: grid;
  place-items: center;
  height: 48px;
  color: var(--brand-strong);
  border: 1px solid var(--brand);
  border-radius: 9px;
  background: var(--bg-surface);
  font-size: clamp(12px, 1.6vw, 15px);
}
.diagram div {
  display: grid;
  gap: 24px;
}
.diagram .off {
  color: var(--text-muted);
  border-color: var(--border-line);
}
.diagram svg {
  width: 100%;
  height: 120px;
  fill: none;
  stroke: var(--border-line);
  stroke-width: 2;
}
.diagram .on {
  stroke: var(--brand);
}
figcaption,
.note {
  color: var(--text-secondary);
  font-size: 14px;
}
.note {
  border-left: 3px solid var(--brand);
  padding: 10px 15px;
  background: var(--bg-subtle);
}
dl {
  display: grid;
  grid-template-columns: 90px 1fr;
  gap: 10px;
  font-size: 14px;
}
dt {
  color: var(--text-secondary);
}
dd {
  margin: 0;
}
details {
  padding: 12px 0;
  border-bottom: 1px solid var(--border-base);
}
summary {
  cursor: pointer;
  font-weight: 600;
}
@media (max-width: 760px) {
  .layout {
    display: block;
    padding: 12px;
  }
  nav {
    position: static;
    width: auto;
    display: flex;
    flex-wrap: wrap;
    margin-bottom: 12px;
  }
  nav a {
    font-size: 13px;
    padding: 4px 8px;
  }
  figure,
  dl {
    padding: 10px;
  }
  dl {
    grid-template-columns: 72px 1fr;
  }
  header div {
    padding: 0 16px;
  }
}
</style>
