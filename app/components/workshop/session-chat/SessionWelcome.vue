<script setup lang="ts">
/**
 * 新对话欢迎态（替代旧「群聊」空态）：所有对话必须由 session 承载，
 * 发送第一条消息即创建会话；建议卡只填入草稿，不自动发送。
 */
import { computed } from 'vue'
import { useComposerBus } from '@/app/composables/workshop/useComposerBus'

defineProps<{ channelName?: string }>()
const { draftText } = useComposerBus()

const suggestions = computed(() => [
  {
    key: 'plan',
    icon: 'i-tabler-route',
    title: '拆解一个交付计划',
    desc: '从目标到交付物、工作项与验收标准',
    prompt: '请把这个目标拆解成可执行的交付计划：\n\n目标：\n交付物：\n验收标准：',
  },
  {
    key: 'analyze',
    icon: 'i-tabler-chart-dots',
    title: '分析一段产线数据',
    desc: '定位异常、给出证据与下一步',
    prompt: '请分析最近一段产线数据，找出异常点并给出证据链与下一步建议：\n\n',
  },
  {
    key: 'invite',
    icon: 'i-tabler-users-group',
    title: '和同事一起讨论',
    desc: '先建会话，再邀请同事加入',
    prompt: '我们开一个协作会话，先对齐一下当前目标和分工：\n\n',
  },
])

function pick(prompt: string): void {
  draftText.value = prompt
}
</script>

<template>
  <div class="sw">
    <div class="sw-card">
      <div class="sw-eyebrow">
        <span class="i-tabler-sparkles" />
        新的协作
      </div>
      <h1 class="sw-title">
        开始一段<span class="sw-accent">新对话</span>
      </h1>
      <p class="sw-sub">
        {{ channelName ? `在「${channelName}」里` : '在这里' }}发送第一条消息，系统会自动创建会话。
        @Agent 才会触发执行；也可以把同事邀请进同一个会话。
      </p>

      <div class="sw-badges">
        <span class="sw-badge"><span class="i-tabler-message-plus" />发送即建会话</span>
        <span class="sw-badge"><span class="i-tabler-at" />@Agent 触发执行</span>
        <span class="sw-badge"><span class="i-tabler-user-plus" />可邀请成员</span>
      </div>

      <div class="sw-grid">
        <button
          v-for="item in suggestions"
          :key="item.key"
          type="button"
          class="sw-sug"
          @click="pick(item.prompt)"
        >
          <span
            class="sw-sug-icon"
            :class="item.icon"
          />
          <span class="sw-sug-text">
            <strong>{{ item.title }}</strong>
            <span>{{ item.desc }}</span>
          </span>
          <span class="i-tabler-arrow-up-right sw-sug-arrow" />
        </button>
      </div>

      <p class="sw-foot">
        <span class="i-tabler-lock" />
        会话默认私有；创建后可在标题栏「公开给频道」或邀请成员。没有会话的消息不会被执行。
      </p>
    </div>
  </div>
</template>

<style scoped>
.sw {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  background:
    radial-gradient(ellipse at 50% 18%, color-mix(in srgb, var(--ws-accent) 7%, transparent), transparent 55%),
    var(--chat-canvas);
}
.sw-card {
  width: min(780px, calc(100% - 2 * var(--ws-gutter)));
  padding: clamp(28px, 7vh, 72px) 0 40px;
  margin: 0 auto;
}
.sw-eyebrow {
  display: inline-flex;
  gap: 5px;
  align-items: center;
  font-size: 10.5px;
  font-weight: 650;
  color: var(--chat-ink-faint);
  letter-spacing: 0.06em;
  text-transform: uppercase;
}
.sw-title {
  margin: 10px 0 8px;
  font-family: var(--font-display);
  font-size: clamp(30px, 4.2vw, 48px);
  font-weight: 500;
  line-height: 1.08;
  letter-spacing: -0.025em;
  color: var(--chat-ink);
}
.sw-accent {
  color: var(--ws-accent);
  font-style: italic;
}
.sw-sub {
  max-width: 560px;
  margin: 0 0 16px;
  font-size: 13.5px;
  line-height: 1.75;
  color: var(--chat-ink-soft);
}
.sw-badges { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 26px; }
.sw-badge {
  display: inline-flex;
  gap: 4px;
  align-items: center;
  padding: 3px 8px;
  font-size: 10.5px;
  color: var(--chat-ink-soft);
  background: var(--chat-surface);
  border: 1px solid var(--chat-line);
  border-radius: 999px;
}
.sw-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 9px; }
.sw-sug {
  position: relative;
  display: flex;
  gap: 9px;
  align-items: flex-start;
  padding: 12px 12px 11px;
  text-align: left;
  cursor: pointer;
  background: var(--chat-surface);
  border: 1px solid var(--chat-line);
  border-radius: 12px;
  transition: transform 0.15s ease, border-color 0.15s ease, box-shadow 0.15s ease;
}
.sw-sug:hover {
  border-color: color-mix(in srgb, var(--ws-accent) 35%, var(--chat-line));
  box-shadow: 0 8px 22px color-mix(in srgb, var(--chat-ink) 7%, transparent);
  transform: translateY(-2px);
}
.sw-sug-icon { flex: 0 0 auto; margin-top: 1px; font-size: 16px; color: var(--ws-accent); }
.sw-sug-text { display: flex; flex-direction: column; gap: 3px; min-width: 0; }
.sw-sug-text strong { font-size: 12.5px; font-weight: 650; color: var(--chat-ink); }
.sw-sug-text span { font-size: 11px; line-height: 1.45; color: var(--chat-ink-faint); }
.sw-sug-arrow { position: absolute; top: 10px; right: 10px; font-size: 12px; color: var(--chat-ink-faint); opacity: 0; transition: opacity 0.15s ease; }
.sw-sug:hover .sw-sug-arrow { opacity: 1; }
.sw-foot {
  display: flex;
  gap: 5px;
  align-items: center;
  margin: 18px 0 0;
  font-size: 10.5px;
  color: var(--chat-ink-faint);
}
@media (max-width: 900px) {
  .sw-grid { grid-template-columns: 1fr; }
}
@media (max-width: 760px) {
  .sw-card { width: calc(100% - 28px); padding-top: 26px; }
  .sw-title { font-size: 30px; }
}
@media (prefers-reduced-motion: reduce) {
  .sw-sug { transition: none; }
  .sw-sug:hover { transform: none; }
}
</style>
