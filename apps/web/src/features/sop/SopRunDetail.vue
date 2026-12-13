<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { ElMessage } from "element-plus";
import {
  sopStepStatusLabels,
  type SopNode,
  type SopRun,
} from "@superpm/shared";
import { renderTodoMarkdown } from "../personal-lists/renderTodoMarkdown";
import { executionPrompt, formatSopDate, runStatusLabels } from "./model";
import "./sop-capabilities.css";

const props = defineProps<{ run: SopRun }>();
const emit = defineEmits<{ refresh: [] }>();
const selectedNodeId = ref<SopNode["id"]>(
  props.run.currentNodeId ?? props.run.definition.nodes.at(-1)!.id,
);
const selectedRevision = ref(0);
const copying = ref(false);
const error = ref("");
const currentNode = computed(() =>
  props.run.definition.nodes.find(
    (node) => node.id === props.run.currentNodeId,
  ),
);
const selectedNode = computed(() =>
  props.run.definition.nodes.find((node) => node.id === selectedNodeId.value)!,
);
const selectedStep = computed(() =>
  props.run.steps.find((step) => step.nodeId === selectedNodeId.value),
);
const submissions = computed(() =>
  [...(selectedStep.value?.submissions ?? [])].sort(
    (a, b) => b.revision - a.revision,
  ),
);
const submission = computed(() =>
  selectedRevision.value
    ? submissions.value.find((item) => item.revision === selectedRevision.value)
    : submissions.value[0],
);
const artifactHtml = computed(() =>
  renderTodoMarkdown(submission.value?.content ?? ""),
);
const pinnedSkills = computed(() =>
  props.run.skills.filter((skill) =>
    selectedNode.value.skillIds.includes(skill.id),
  ),
);
const pinnedMcps = computed(() =>
  (props.run.mcps ?? []).filter((mcp) =>
    (selectedNode.value.mcpIds ?? []).includes(mcp.id),
  ),
);
const selectedChecks = computed(() =>
  [...(props.run.capabilityChecks ?? [])]
    .filter((check) => check.nodeId === selectedNodeId.value)
    .reverse(),
);
const requiresCheck = computed(
  () =>
    pinnedMcps.value.length > 0 ||
    pinnedSkills.value.some((skill) => skill.origin === "local_directory"),
);
const isCurrent = computed(
  () => selectedNodeId.value === props.run.currentNodeId,
);
const canContinue = computed(
  () => props.run.status === "active" || props.run.status === "paused",
);
const modeGuidance = computed(() => {
  const mode = selectedNode.value.executionMode ?? "ai_review";
  if (mode === "human")
    return "人工执行：等待用户提供实际结果，Harness 保留结果来源；提交后等待用户明确确认，无需再次网页确认。";
  if (mode === "ai_auto")
    return "AI 自动执行：Harness 按已发布配置完成自评后提交并确认，自动推进。";
  return "AI 执行后人工确认：提交后等待用户明确确认，Harness 记录确认原因，无需再次网页确认。";
});
const progress = computed(
  () =>
    props.run.steps.filter(
      (step) => step.status === "approved" || step.status === "skipped",
    ).length,
);
const stepStatus = (id: string) =>
  props.run.steps.find((step) => step.nodeId === id)?.status ?? "pending";
const eventLabel: Record<string, string> = {
  started: "开始试跑",
  input_added: "补充资料",
  input: "补充资料",
  submitted: "提交产物",
  approved: "Harness 确认通过",
  returned: "Harness 退回修改",
  skipped: "Harness 跳过节点",
  paused: "Harness 暂停试跑",
  pause: "Harness 暂停试跑",
  resumed: "Harness 恢复试跑",
  resume: "Harness 恢复试跑",
  cancelled: "Harness 取消试跑",
  cancel: "Harness 取消试跑",
  completed: "完成试跑",
  executor_granted: "授权执行",
  executor_revoked: "撤销执行授权",
  capabilities_checked: "Harness 检查能力",
  capability_checked: "Harness 检查能力",
};

watch(
  () => props.run.id,
  () => {
    error.value = "";
  },
);
watch(
  () => [props.run.id, props.run.currentNodeId],
  () => {
    selectedNodeId.value =
      props.run.currentNodeId ?? props.run.definition.nodes.at(-1)!.id;
    selectedRevision.value = 0;
  },
);
function selectStep(id: SopNode["id"]) {
  selectedNodeId.value = id;
  selectedRevision.value = 0;
}
async function copyHarnessInstructions() {
  if (copying.value || !canContinue.value) return;
  if (!navigator.clipboard?.writeText) {
    error.value = "浏览器无法使用剪贴板，请检查本机权限后重试。";
    return;
  }
  copying.value = true;
  error.value = "";
  try {
    await navigator.clipboard.writeText(
      executionPrompt(props.run.id, currentNode.value?.name),
    );
    ElMessage.success("Harness 续接说明已复制");
  } catch {
    error.value = "续接说明未能复制，请检查本机剪贴板权限后重试。";
  } finally {
    copying.value = false;
  }
}
</script>
<template>
  <section class="sop-run-detail" aria-label="试跑详情">
    <div class="sop-panel sop-run-header">
      <div>
        <div class="sop-tags">
          <span class="sop-eyebrow">试跑 #{{ run.id }}</span
          ><el-tag effect="plain">{{ runStatusLabels[run.status] }}</el-tag
          ><el-tag type="info" effect="plain"
            >SOP v{{ run.sopVersion }} · 数据 v{{ run.version }}</el-tag
          >
        </div>
        <h2>{{ run.title }}</h2>
        <p class="sop-muted">
          {{ run.workflowName ?? run.definition.name }} · SOP v{{
            run.sopVersion
          }}
        </p>
        <p class="sop-muted">
          {{ progress }} / {{ run.steps.length }} 步已处理 · 更新于
          {{ formatSopDate(run.updatedAt) }}
        </p>
      </div>
    </div>
    <el-alert
      v-if="run.status === 'paused'"
      title="试跑已暂停。请在 Agent Harness 中恢复后继续执行。"
      type="warning"
      :closable="false"
      show-icon
    />
    <div v-if="error" class="sop-error" role="alert">
      <p>{{ error }}</p>
      <el-button @click="emit('refresh')">刷新试跑</el-button>
    </div>
    <div class="sop-run-grid">
      <aside class="sop-panel sop-node-list" aria-label="试跑步骤">
        <div class="sop-panel-title">
          <strong>执行进度</strong
          ><span class="sop-muted"
            >{{ progress }} / {{ run.steps.length }}</span
          >
        </div>
        <ol>
          <li v-for="(node, index) in run.definition.nodes" :key="node.id">
            <button
              class="sop-node-button"
              :class="{ selected: selectedNodeId === node.id }"
              :aria-current="selectedNodeId === node.id ? 'step' : undefined"
              @click="selectStep(node.id)"
            >
              <span
                class="sop-node-number"
                :class="`status-${stepStatus(node.id)}`"
                >{{ String(index + 1).padStart(2, "0") }}</span
              ><span class="sop-node-copy"
                ><strong>{{ node.name }}</strong
                ><small
                  >{{ sopStepStatusLabels[stepStatus(node.id)]
                  }}{{
                    run.currentNodeId === node.id ? " · 当前节点" : ""
                  }}</small
                ></span
              >
            </button>
          </li>
        </ol>
      </aside>
      <div class="sop-workspace">
        <section class="sop-panel sop-step-detail">
          <div class="sop-section-heading">
            <div>
              <span class="sop-eyebrow">{{
                isCurrent ? "当前节点" : "节点记录"
              }}</span>
              <h3>{{ selectedNode.name }}</h3>
            </div>
            <el-tag effect="plain">{{
              sopStepStatusLabels[selectedStep?.status ?? "pending"]
            }}</el-tag>
          </div>
          <p>{{ selectedNode.goal }}</p>
          <p class="sop-hint">{{ modeGuidance }}</p>
          <dl class="sop-criteria">
            <dt>执行提示词</dt>
            <dd>{{ selectedNode.prompt }}</dd>
            <dt>所需输入</dt>
            <dd>{{ selectedNode.input }}</dd>
            <dt>预期输出</dt>
            <dd>{{ selectedNode.output }}</dd>
            <dt>交付格式</dt>
            <dd>{{ selectedNode.deliveryFormat }}</dd>
            <dt>完成条件</dt>
            <dd>{{ selectedNode.completion }}</dd>
          </dl>
          <details class="sop-disclosure">
            <summary>固定的 Skill 版本（{{ pinnedSkills.length }}）</summary>
            <ul class="sop-skill-list">
              <li v-for="skill in pinnedSkills" :key="skill.id">
                <strong>{{ skill.name }} · v{{ skill.version }}</strong
                ><span class="sop-muted"
                  >{{ skill.id }} ·
                  {{
                    skill.origin === "local_directory"
                      ? "本机登记"
                      : skill.delivery === "managed"
                        ? "内置"
                        : "本机"
                  }}
                  · {{ skill.digest.slice(0, 12) }}</span
                ><small class="sop-muted">来源：{{ skill.source }}</small>
              </li>
            </ul>
          </details>
          <details class="sop-disclosure" v-if="pinnedMcps.length" open>
            <summary>固定的 MCP 要求（{{ pinnedMcps.length }}）</summary>
            <ul class="sop-skill-list">
              <li v-for="mcp in pinnedMcps" :key="mcp.id">
                <strong>{{ mcp.name }} · v{{ mcp.version }}</strong
                ><span class="sop-muted"
                  >{{ mcp.id }} · {{ mcp.digest.slice(0, 12) }}</span
                ><small>连接标识：{{ mcp.serverKey }}</small
                ><small>所需工具：{{ mcp.toolNames.join("、") }}</small>
              </li>
            </ul>
          </details>
          <div
            v-if="requiresCheck || selectedChecks.length"
            class="sop-capability-checks"
            aria-label="执行环境能力检查"
          >
            <h4>执行环境能力检查</h4>
            <p class="sop-muted">
              以下为绑定的 Harness 环境回报，包含实际环境标识、检查时间与原因。
            </p>
            <p v-if="!selectedChecks.length" class="sop-hint">
              尚未收到当前节点的能力检查，请在 Harness 中检查后继续。
            </p>
            <article
              v-for="(check, index) in selectedChecks"
              :key="`${check.checkedAt}-${index}`"
              class="sop-capability-check"
            >
              <div class="sop-tags">
                <strong>{{
                  check.results.every((item) => item.status === "available")
                    ? "该环境上报可用"
                    : "等待外部条件"
                }}</strong
                ><el-tag
                  effect="plain"
                  :type="
                    check.results.every((item) => item.status === 'available')
                      ? 'success'
                      : 'warning'
                  "
                  >轮次 {{ check.generation }}</el-tag
                >
              </div>
              <p>
                {{ check.environmentId }} ·
                {{ check.bindingId ? `绑定 #${check.bindingId}` : "执行授权" }}
              </p>
              <p class="sop-muted">
                {{ formatSopDate(check.checkedAt)
                }}<span v-if="check.authorizationId">
                  · 授权 {{ check.authorizationId }}</span
                >
              </p>
              <ul>
                <li
                  v-for="item in check.results"
                  :key="`${item.kind}:${item.id}`"
                >
                  <strong
                    >{{ item.kind === "skill" ? "Skill" : "MCP" }} ·
                    {{ item.id }} ·
                    {{
                      item.status === "available" ? "可用" : "不可用"
                    }}</strong
                  >
                  <p>{{ item.reason }}</p>
                  <small class="sop-muted"
                    >摘要：{{ item.digest.slice(0, 12) }}</small
                  >
                </li>
              </ul>
            </article>
          </div>
        </section>
        <section class="sop-panel sop-artifact">
          <div class="sop-section-heading">
            <h3>节点产物</h3>
            <el-select
              v-if="submissions.length"
              v-model="selectedRevision"
              aria-label="产物历史版本"
              class="sop-revision-select"
              ><el-option
                :value="0"
                :label="`最新版本 r${submissions[0]?.revision}`" /><el-option
                v-for="item in submissions.slice(1)"
                :key="item.revision"
                :value="item.revision"
                :label="`历史版本 r${item.revision}`"
            /></el-select>
          </div>
          <template v-if="submission"
            ><div class="sop-artifact-meta">
              <span
                >修订 r{{ submission.revision }} ·
                {{ formatSopDate(submission.createdAt) }}</span
              ><span
                >{{ sopStepStatusLabels[submission.status]
                }}{{
                  selectedStep?.acceptedRevision === submission.revision
                    ? " · 此版本已确认"
                    : ""
                }}</span
              >
            </div>
            <p v-if="submission.resultSource" class="sop-muted">
              实际结果来源：{{ submission.resultSource }}
            </p>
            <el-alert
              v-if="selectedRevision !== 0"
              title="正在查看历史产物。"
              type="info"
              :closable="false" />
            <div class="sop-markdown" v-html="artifactHtml"
          /></template>
          <el-empty
            v-else
            :description="
              isCurrent && canContinue
                ? '尚无产物。请在 Agent Harness 中使用 superpm-sop 启动或继续本次试跑。'
                : '该节点尚无提交产物'
            "
            :image-size="64"
          />
        </section>
        <section class="sop-panel sop-executor">
          <h3>在 Agent Harness 中继续</h3>
          <p>
            Harness
            负责启动、执行、确认、跳过、退回、暂停和恢复。此页面只展示节点要求、固定
            Skill、MCP 要求、环境检查、产物及操作记录。
          </p>
          <div class="sop-actions">
            <el-button
              type="primary"
              plain
              :disabled="!canContinue || copying"
              :loading="copying"
              @click="copyHarnessInstructions"
              >复制 Harness 续接说明</el-button
            >
          </div>
          <p class="sop-hint">
            说明只包含试跑编号和节点名称。Harness
            授权从其本机安全配置读取，不会复制到提示词或产物中。
          </p>
        </section>
        <section class="sop-panel sop-records">
          <details class="sop-disclosure">
            <summary>
              本节点输入（{{ selectedStep?.inputs.length ?? 0 }}）
            </summary>
            <div
              v-for="(input, index) in selectedStep?.inputs ?? []"
              :key="index"
              class="sop-input-record"
            >
              <span class="sop-muted">{{
                formatSopDate(input.createdAt)
              }}</span>
              <pre>{{ input.content }}</pre>
            </div>
            <p v-if="!selectedStep?.inputs.length" class="sop-muted">
              尚无补充输入
            </p>
          </details>
          <details class="sop-disclosure">
            <summary>原始需求简报</summary>
            <pre>{{ run.brief }}</pre>
          </details>
          <details class="sop-disclosure">
            <summary>操作记录（{{ run.events.length }}）</summary>
            <ol class="sop-event-list">
              <li
                v-for="(event, index) in [...run.events].reverse()"
                :key="index"
              >
                <strong>{{ eventLabel[event.type] ?? event.type }}</strong
                ><span class="sop-muted"
                  >{{ formatSopDate(event.createdAt)
                  }}{{
                    event.nodeId
                      ? ` · ${run.definition.nodes.find((node) => node.id === event.nodeId)?.name ?? event.nodeId}`
                      : ""
                  }}</span
                >
                <p v-if="event.reason">{{ event.reason }}</p>
              </li>
            </ol>
          </details>
        </section>
      </div>
    </div>
  </section>
</template>
