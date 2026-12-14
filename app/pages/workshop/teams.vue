<script setup lang="ts">
/**
 * AgentTeam 编组库:用户级隔离的编组 CRUD + 成员管理 + 一键 deploy 到 Channel。
 * v10 可见性:private 仅本人;public 全员可读可用(仅属主可改删);内置(锁)不可变更。
 * admin:全量视图(含他人私有),附创建者;可改删任意非内置编组。
 *
 * 本页只做编排:目录/派生视图态在 composables/useTeamsCatalog,卡片即时写操作在
 * composables/useTeamActions,四个弹窗的开关与 payload 在 composables/useTeamDialogState,
 * 各弹窗自己的表单与提交在 useTeam*Dialog(由弹窗组件调用,成功后再 emit 回来 reload)。
 * 展示件:components/workshop/teams/**。
 */
import TeamAddMemberModal from '@/app/components/workshop/teams/TeamAddMemberModal.vue'
import TeamCard from '@/app/components/workshop/teams/TeamCard.vue'
import TeamCreateModal from '@/app/components/workshop/teams/TeamCreateModal.vue'
import TeamDeployModal from '@/app/components/workshop/teams/TeamDeployModal.vue'
import TeamPluginModal from '@/app/components/workshop/teams/TeamPluginModal.vue'
import { useTeamActions } from './composables/useTeamActions'
import { useTeamDialogState } from './composables/useTeamDialogState'
import { useTeamsCatalog } from './composables/useTeamsCatalog'

const { t } = useI18n()

definePageMeta({ layout: 'default' })

const { teams, channels, loading, load, memberOptions, filter, shown, canWrite, visTag, isAdmin } = useTeamsCatalog()
const { toggleVisibility, removeMember, removeTeam } = useTeamActions({ reload: load })
const {
  createOpen,
  addOpen,
  addTeam,
  openAdd,
  deployOpen,
  deployTeam,
  openDeploy,
  plugOpen,
  plugTeam,
  openPlugins,
} = useTeamDialogState()

useHead({ title: () => t('titles.teams') })
</script>

<template>
  <div class="page">
    <header class="head">
      <div>
        <h1>AgentTeam {{ $t('teams.k3svl8y028') }}</h1>
        <p class="sub">
          {{ $t('teams.k12gl4wn008') }}
        </p>
      </div>
      <a-space>
        <a-button @click="navigateTo('/workshop')">
          {{ $t('teams.krpx6qa009') }}
        </a-button>
        <a-button
          type="primary"
          @click="createOpen = true"
        >
          {{ $t('teams.k1efmuyx002') }}
        </a-button>
      </a-space>
    </header>

    <div class="toolbar">
      <a-segmented
        v-model:value="filter"
        size="small"
        :options="[
          { value: 'all', label: $t('chips.chipAll', { n: teams.length }) },
          { value: 'mine', label: $t('chips.mine') },
          { value: 'public', label: $t('chips.public') },
          { value: 'builtin', label: $t('chips.builtin') },
        ]"
      />
      <ClientOnly>
        <span
          v-if="isAdmin"
          class="admin-note"
        ><span class="i-tabler-shield-check" /> {{ $t('teams.k1bpgi8h010') }}</span>
      </ClientOnly>
    </div>

    <a-spin :spinning="loading">
      <div class="grid">
        <TeamCard
          v-for="team in shown"
          :key="team.id"
          :team="team"
          :vis="visTag(team)"
          :can-write="canWrite(team)"
          @toggle-visibility="toggleVisibility"
          @deploy="openDeploy"
          @plugins="openPlugins"
          @remove="removeTeam"
          @add-member="openAdd"
          @remove-member="removeMember"
        />
        <div
          v-if="shown.length === 0"
          class="card placeholder"
          @click="createOpen = true"
        >
          <span class="i-tabler-plus big" />
          <span>{{ $t('teams.k6cbbgf014') }}</span>
        </div>
      </div>
    </a-spin>

    <TeamCreateModal
      v-model:open="createOpen"
      @created="load"
    />

    <TeamAddMemberModal
      v-model:open="addOpen"
      :team="addTeam"
      :member-options="memberOptions"
      @added="load"
    />

    <TeamDeployModal
      v-model:open="deployOpen"
      :team="deployTeam"
      :channels="channels"
    />

    <TeamPluginModal
      v-model:open="plugOpen"
      :team="plugTeam"
    />
  </div>
</template>

<style scoped>
.page { max-width: 1240px; min-width: 0; margin: 0 auto; }
.head {
  display: flex;
  flex-wrap: wrap;
  gap: 12px 20px;
  align-items: flex-end;
  justify-content: space-between;
  padding-block: 8px 16px;
  margin-bottom: 16px;
  border-bottom: 1px solid var(--line);
}
.head > div { min-width: 0; }
.head h1 { margin: 0 0 6px; font-size: 26px; font-weight: 600; line-height: 1.2; overflow-wrap: anywhere; }
.sub { margin: 0; font-size: 13px; line-height: 1.55; color: var(--ink-faint); }
.head :deep(.ant-space) { flex-wrap: wrap; }

.toolbar {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 14px;
  align-items: center;
  padding: 8px 12px;
  margin-bottom: 16px;
  background: var(--surface-sunken);
  border: 1px solid var(--line);
  border-radius: var(--radius-control);
}
.toolbar :deep(.ant-segmented) { max-width: 100%; overflow-x: auto; }
.admin-note { display: inline-flex; gap: 5px; align-items: center; font-size: 12px; color: var(--ink-faint); }

.grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 300px), 1fr)); gap: 14px; }
.grid :deep(.card:not(.placeholder)) { min-width: 0; border-radius: var(--radius-shell); }

.card.placeholder {
  display: flex;
  grid-column: 1 / -1;
  flex-direction: column;
  gap: 10px;
  align-items: center;
  justify-content: center;
  min-height: 180px;
  padding: 22px;
  font-size: 13px;
  color: var(--ink-soft);
  text-align: center;
  cursor: pointer;
  background: var(--surface-sunken);
  border: 1px dashed var(--line-strong);
  border-radius: var(--radius-shell);
}
.card.placeholder:hover { background: var(--hover-tint); border-color: var(--ink-faint); }
.big { font-size: 24px; }

@media (max-width: 640px) {
  .head { flex-direction: column; align-items: stretch; padding-block: 4px 12px; }
  .head :deep(.ant-space) { display: flex; }
  .head :deep(.ant-space-item) { flex: 1 1 120px; }
  .head :deep(.ant-btn) { width: 100%; min-height: 40px; }
}
</style>
