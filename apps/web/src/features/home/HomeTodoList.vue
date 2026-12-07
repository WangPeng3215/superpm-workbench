<script setup lang="ts">
import { computed } from "vue";
import type { HomeTodoItem } from "@superpm/shared";
import { RightOutlined } from "@ant-design/icons-vue";
import { entryPreview } from "../personal-lists/todo-markdown";

const props = defineProps<{ items: HomeTodoItem[] }>();
const visibleItems = computed(() =>
  props.items
    .filter((item) => item.kind === "todo" && item.status === "in_progress")
    .map((item) => {
      const preview = entryPreview(item.preview);
      return {
        ...item,
        displayTitle: item.title || preview.title,
        excerpt: preview.excerpt,
      };
    }),
);
</script>

<template>
  <ul class="home-todo-list">
    <li v-for="item in visibleItems" :key="item.key" class="todo-row">
      <RouterLink
        :to="item.link"
        class="todo-link"
        :aria-label="'查看Todo：' + item.displayTitle"
      >
        <span class="todo-marker" aria-hidden="true"></span>
        <span class="todo-content">
          <span class="todo-title" :title="item.displayTitle">{{
            item.displayTitle
          }}</span>
          <span
            v-if="item.excerpt"
            class="todo-excerpt"
            :title="item.excerpt"
            >{{ item.excerpt }}</span
          >
        </span>
        <RightOutlined class="todo-chevron" aria-hidden="true" />
      </RouterLink>
    </li>
  </ul>
</template>

<style scoped>
.home-todo-list {
  margin: 0;
  padding: 0;
  list-style: none;
}
.todo-row + .todo-row {
  border-top: 1px solid var(--home-border);
}
.todo-link {
  display: grid;
  grid-template-columns: 18px minmax(0, 1fr) 10px;
  align-items: center;
  gap: 12px;
  min-height: 44px;
  margin: 0 -8px;
  padding: 12px 8px;
  border-radius: var(--radius-sm);
  transition: background var(--home-motion-fast) var(--home-ease);
}
.todo-link:hover,
.todo-link:focus-visible {
  background: color-mix(
    in srgb,
    var(--home-teal-soft) 55%,
    var(--home-surface)
  );
}
.todo-link:focus-visible {
  outline: 2px solid var(--home-accent);
  outline-offset: 2px;
}
.todo-marker {
  width: 16px;
  height: 16px;
  box-sizing: border-box;
  border: 1.5px solid var(--home-teal-bd);
  border-radius: 5px;
  background: var(--home-surface);
}
.todo-content {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}
.todo-title {
  display: -webkit-box;
  overflow: hidden;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  color: var(--home-text);
  font-size: 14px;
  font-weight: 550;
  line-height: 1.65;
  overflow-wrap: anywhere;
}
.todo-excerpt {
  display: -webkit-box;
  overflow: hidden;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 1;
  color: var(--home-secondary);
  font-size: 12px;
  line-height: 1.6;
  overflow-wrap: anywhere;
}
.todo-chevron {
  color: var(--home-teal-fg);
  font-size: 10px;
  transition: transform var(--home-motion-fast) var(--home-ease);
}
.todo-link:hover .todo-title,
.todo-link:focus-visible .todo-title {
  color: var(--home-teal-fg);
}
.todo-link:hover .todo-marker,
.todo-link:focus-visible .todo-marker {
  border-color: var(--home-teal-fg);
  background: var(--home-teal-soft);
}
.todo-link:hover .todo-chevron,
.todo-link:focus-visible .todo-chevron {
  transform: translateX(2px);
}
@media (max-width: 600px) {
  .todo-title {
    font-size: 15px;
  }
}
@media (prefers-reduced-motion: reduce) {
  .todo-link,
  .todo-chevron {
    transition: none;
  }
  .todo-link:hover .todo-chevron,
  .todo-link:focus-visible .todo-chevron {
    transform: none;
  }
}
</style>
