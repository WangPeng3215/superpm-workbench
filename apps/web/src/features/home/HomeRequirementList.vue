<script setup lang="ts">
import { stageLabels, type HomeRequirementItem } from "@superpm/shared";
import { FileTextOutlined, RightOutlined } from "@ant-design/icons-vue";
import { deadlineState } from "./format";

defineProps<{ items: HomeRequirementItem[]; today: string }>();
</script>

<template>
  <table class="requirement-list">
    <caption class="sr-only">
      正在推进的需求，按最近更新排序
    </caption>
    <thead>
      <tr>
        <th scope="col">需求名称</th>
        <th scope="col">优先级</th>
        <th scope="col">当前阶段</th>
        <th scope="col">预计完成</th>
        <th scope="col"><span class="sr-only">操作</span></th>
      </tr>
    </thead>
    <tbody>
      <tr v-for="item in items" :key="item.key">
        <td class="requirement-cell">
          <div class="requirement-summary">
            <span class="requirement-icon" aria-hidden="true">
              <FileTextOutlined />
            </span>
            <div class="requirement-copy">
              <RouterLink :to="item.link" class="requirement-title">{{
                item.title
              }}</RouterLink>
              <span class="requirement-number">{{ item.requirementNo }}</span>
            </div>
          </div>
        </td>
        <td class="priority-cell" data-label="优先级">
          <span class="requirement-priority" :data-priority="item.priority">{{
            item.priority
          }}</span>
        </td>
        <td class="stage-cell" data-label="阶段">
          <span class="requirement-stage">{{
            stageLabels[item.currentStage]
          }}</span>
        </td>
        <td
          class="date-cell"
          data-label="预计完成"
          :data-tone="deadlineState(item.date, today).tone"
        >
          <time
            v-if="item.date"
            :datetime="item.date"
            :title="deadlineState(item.date, today).label"
            >{{ item.date }}</time
          >
          <span v-else class="no-date">未设日期</span>
          <span
            v-if="deadlineState(item.date, today).tone === 'overdue'"
            class="deadline-note"
            >{{ deadlineState(item.date, today).label }}</span
          >
        </td>
        <td class="open-cell">
          <RouterLink
            :to="item.link"
            class="open-requirement"
            :aria-label="`打开需求：${item.title}`"
            ><RightOutlined class="open-icon" aria-hidden="true"
          /></RouterLink>
        </td>
      </tr>
    </tbody>
  </table>
</template>

<style scoped>
.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  border: 0;
}
.requirement-list {
  width: 100%;
  table-layout: fixed;
  border-collapse: collapse;
  text-align: left;
}
th {
  padding: 11px 14px;
  background: color-mix(
    in srgb,
    var(--home-blue-soft) 45%,
    var(--home-surface)
  );
  color: var(--home-secondary);
  font-size: 12px;
  font-weight: 500;
}
th:first-child {
  width: 45%;
  border-radius: var(--radius-sm) 0 0 var(--radius-sm);
}
th:nth-child(2) {
  width: 11%;
}
th:nth-child(3) {
  width: 18%;
}
th:nth-child(4) {
  width: 20%;
}
th:last-child {
  width: 6%;
  border-radius: 0 var(--radius-sm) var(--radius-sm) 0;
}
td {
  padding: 16px 14px;
  color: var(--home-text);
  font-size: 12px;
  vertical-align: middle;
}
tbody tr + tr {
  border-top: 1px solid var(--home-border);
}
tbody tr {
  transition: background var(--home-motion-fast) var(--home-ease);
}
tbody tr:hover,
tbody tr:focus-within {
  background: color-mix(
    in srgb,
    var(--home-blue-soft) 40%,
    var(--home-surface)
  );
}
.requirement-summary {
  display: flex;
  align-items: flex-start;
  gap: 10px;
}
.requirement-icon {
  flex: 0 0 32px;
  display: grid;
  place-items: center;
  width: 32px;
  height: 32px;
  margin-top: 2px;
  border: 1px solid var(--home-blue-bd);
  border-radius: 9px;
  color: var(--home-blue-fg);
  background: var(--home-blue-soft);
  font-size: 16px;
  transition: transform var(--home-motion-fast) var(--home-ease);
}
tbody tr:hover .requirement-icon,
tbody tr:focus-within .requirement-icon {
  transform: translateY(-1px);
}
.requirement-copy {
  min-width: 0;
}
.requirement-title {
  display: inline-block;
  color: var(--home-text);
  font-size: 14px;
  font-weight: 550;
  line-height: 1.65;
  overflow-wrap: anywhere;
}
.requirement-title:hover {
  color: var(--home-blue-fg);
}
.requirement-number {
  display: block;
  color: var(--home-secondary);
  font-size: 12px;
  line-height: 1.5;
  margin-top: 4px;
  font-variant-numeric: tabular-nums;
}
.requirement-priority {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 30px;
  padding: 2px 7px;
  border: 1px solid var(--home-neutral-bd);
  border-radius: 6px;
  color: var(--home-neutral-fg);
  background: var(--home-neutral-soft);
  font-size: 12px;
  font-weight: 600;
  line-height: 1.5;
}
.requirement-priority[data-priority="P0"] {
  border-color: var(--home-danger-bd);
  color: var(--home-danger-fg);
  background: var(--home-danger-soft);
}
.requirement-priority[data-priority="P1"] {
  border-color: var(--home-orange-bd);
  color: var(--home-orange-fg);
  background: var(--home-orange-soft);
}
.requirement-priority[data-priority="P2"] {
  border-color: var(--home-blue-bd);
  color: var(--home-blue-fg);
  background: var(--home-blue-soft);
}
.requirement-stage {
  display: inline-flex;
  align-items: center;
  max-width: 100%;
  padding: 3px 8px;
  border: 1px solid var(--home-violet-bd);
  border-radius: 999px;
  color: var(--home-violet-fg);
  background: var(--home-violet-soft);
  font-size: 12px;
  font-weight: 550;
  line-height: 1.5;
  overflow-wrap: anywhere;
}
.date-cell {
  font-variant-numeric: tabular-nums;
}
.date-cell time {
  white-space: nowrap;
}
.date-cell[data-tone="overdue"] {
  color: var(--home-danger-fg);
}
.date-cell[data-tone="today"] {
  color: var(--home-orange-fg);
}
.deadline-note {
  display: block;
  margin-top: 3px;
  font-size: 12px;
  line-height: 1.5;
}
.no-date {
  color: var(--home-secondary);
}
.open-cell {
  padding-left: 0;
  padding-right: 0;
}
.open-requirement {
  display: inline-grid;
  place-items: center;
  width: 36px;
  height: 36px;
  border-radius: var(--radius-sm);
  color: var(--home-blue-fg);
  font-size: 12px;
  transition:
    background var(--home-motion-fast) var(--home-ease),
    color var(--home-motion-fast) var(--home-ease);
}
.open-requirement:hover {
  color: var(--home-blue-fg);
  background: var(--home-blue-soft);
}
.open-icon {
  transition: transform var(--home-motion-fast) var(--home-ease);
}
.open-requirement:hover .open-icon,
.open-requirement:focus-visible .open-icon {
  transform: translateX(2px);
}
a:focus-visible {
  outline: 2px solid var(--home-accent);
  outline-offset: 3px;
  border-radius: 3px;
}
@container home-requirements (max-width: 620px) {
  .requirement-list,
  tbody {
    display: block;
  }
  thead {
    display: none;
  }
  tbody tr {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr);
    gap: 10px 16px;
    padding: 18px 2px;
  }
  td {
    padding: 0;
  }
  .requirement-cell {
    grid-column: 1 / -1;
  }
  .requirement-title {
    font-size: 15px;
  }
  .priority-cell {
    grid-column: 1;
  }
  .stage-cell {
    grid-column: 2;
    min-width: 0;
  }
  .date-cell {
    grid-column: 1 / -1;
  }
  .priority-cell,
  .stage-cell,
  .date-cell {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 8px;
  }
  td[data-label]::before {
    content: attr(data-label);
    color: var(--home-secondary);
    font-size: 12px;
  }
  .deadline-note {
    margin: 0;
  }
  .open-cell {
    display: none;
  }
}
@media (prefers-reduced-motion: reduce) {
  tbody tr,
  .requirement-icon,
  .open-requirement,
  .open-icon {
    transition: none;
  }
  tbody tr:hover .requirement-icon,
  tbody tr:focus-within .requirement-icon,
  .open-requirement:hover .open-icon,
  .open-requirement:focus-visible .open-icon {
    transform: none;
  }
}
</style>
