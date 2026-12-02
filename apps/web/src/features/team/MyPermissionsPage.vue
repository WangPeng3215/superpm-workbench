<script setup lang="ts">
import TeamPermissionsPanel from "./TeamPermissionsPanel.vue";
import "./team.css";
</script>
<template>
  <div class="team-page">
    <header class="team-page-heading">
      <div>
        <h1>我的权限</h1>
        <p>查看当前账号的团队管理能力和项目授权来源。</p>
      </div>
    </header>
    <section class="surface team-section"><TeamPermissionsPanel /></section>
  </div>
</template>
