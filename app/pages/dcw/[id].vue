<script setup lang="ts">
/**
 * 单产线专业控制台(/dcw/[id])—— 网关总控 / 产线启停 / 控制节点清单 / 产品与配方 /
 * 配方版本历史 / 产线数据查询 / 写历史 / 参数台账(调控闭环)。
 *
 * 页面只做编排:路由作用域、写路径、台账、产线启停、产品、配方、查询、添加节点、控制模板
 * 各一个 composable(状态各归其主);视图放在 components/dcw/ 下的子组件
 * (绝不放进 pages/** —— 那会生成路由),样式随标记进各组件自己的 scoped 样式块
 * (scoped 的 data-v 不跨组件,共享工具类各自持有一份逐字相同的副本)。
 * 弹窗与面板经 v-model 就地读写 composable 持有的同一份状态,不产生第二副本。
 */
import { useDcwAddNode } from './composables/useDcwAddNode'
import { countReceipts, receiptOf } from './composables/writeReceipt'
import { useDcwDetailScope } from './composables/useDcwDetailScope'
import { useDcwDetailTemplates } from './composables/useDcwDetailTemplates'
import { useDcwLedger } from './composables/useDcwLedger'
import { useDcwLineRun } from './composables/useDcwLineRun'
import { useDcwParamApprovals } from './composables/useDcwParamApprovals'
import { useDcwProducts } from './composables/useDcwProducts'
import { useDcwQuery } from './composables/useDcwQuery'
import { useDcwRecipes } from './composables/useDcwRecipes'
import { useDcwWrites } from './composables/useDcwWrites'
import { useExpConfirmations } from './composables/useExpConfirmations'
import { useRecipeDispatchApprovals } from './composables/useRecipeDispatchApprovals'

const { locale } = useI18n()
const zh = computed(() => locale.value.startsWith('zh'))
const scope = useDcwDetailScope()
const writes = useDcwWrites()
const ledgerCtl = useDcwLedger()
const lineRun = useDcwLineRun(scope)
const products = useDcwProducts(scope, lineRun)
const recipes = useDcwRecipes(scope, products, lineRun, writes)
const queryCtl = useDcwQuery(scope)
const addNode = useDcwAddNode(scope)
const tplCtl = useDcwDetailTemplates(addNode)
const approvals = useDcwParamApprovals(scope)
// 本地调整待确认队列(经验采集推断的非平台写入;只拉本产线)
const expConfirms = useExpConfirmations({ lineId: () => scope.lineId.value })
const recipeDispatch = useRecipeDispatchApprovals(scope, approvals)

const { dcw, line, lineId, ls, lineNodes, lineProducts, lineRecipesAll, lineRuns, lineHistory, unassignedNodes, unassignedProducts, stateLabel, dcwTemplateRefCh, nodeMin, nodeMax, lineDaqNodes, daqNodeCh, adoptNode, adoptProduct, productName, paramStatus, paramNodeName, daqWindowStatus, nodeDeviceNames } = scope
const { setInputs, writingId, writeError, writeOk, readingId, togglingId, stepPatchingId, doWrite, doRead, toggleGateway, toggleControl, patchStepLimit } = writes
const { ledgerNodeId, ledger, loadLedger, rollbackLedgerNode } = ledgerCtl
const { lineProductId, lineRecipeId, lineBusy, lineMsg, lineErr, lineRecipes, doLineStart, doLineStop } = lineRun
const { filterProductId, visibleRecipes, productOpen, productSaving, productError, productForm, doCreateProduct } = products
const { verOpen, verRecipe, verRows, verLoading, verMsg, doRevert, recipeOpen, recipeEditing, recipeSaving, recipeError, recipeStaleNote, recipeForm, applyResult, runDataView, runDataLoading, openRecipeCreate, openRecipeEdit, openRecipeHistory, saveRecipe, doApplyRecipe, doViewRun } = recipes
const { query, queryBusy, queryError, queryResult, doQuery, daqParamKeys } = queryCtl
const { addOpen, addScenario, addTemplate, addDriver, addName, addHold, addRead, addWriteLock, addStepLimit, addCfg, addTransform, addSemantics, addTesting, addTest, addMesTesting, addMesResult, addMesHookTesting, addMesHookResult, addSaving, addError, addFields, driverCatalog, doTestConnection, doMesTestRead, doMesHookTest, doAddNode } = addNode

// MES 产物弹窗状态(节点表「产物」入口)
const mesArtifactsOpen = ref(false)
const mesArtifactsNodeId = ref('')
const mesArtifactsNodeName = ref('')
// 配方下发历史(与 Agent recipe_log 同源的产线域审计)
const dispatchHistoryOpen = ref(false)
const dispatchHistoryRecipeId = ref('')
const dispatchHistoryRecipeName = computed(() =>
  lineRecipesAll.value.find(r => r.id === dispatchHistoryRecipeId.value)?.name ?? '',
)
function openDispatchHistory(id: string): void {
  dispatchHistoryRecipeId.value = id
  dispatchHistoryOpen.value = true
}
function openMesArtifacts(nodeId: string): void {
  mesArtifactsNodeId.value = nodeId
  mesArtifactsNodeName.value = lineNodes.value.find(n => n.id === nodeId)?.name ?? nodeId
  mesArtifactsOpen.value = true
}
const { tplOpen, tplSaving, tplError, tplOk, tplForm, tplIcons, builtinCount, customCount, openTplModal, doCreateTemplate } = tplCtl
const { canApprove, uncertain, decisions, recheck, approvalItems, approvalComments, approvalDecidingId, approvalRemainingSec, approvalAgentName, approvalNodeName, loadError: approvalLoadError, decisionError: approvalDecisionError, decideApproval } = approvals
const { items: expItems, decidingId: expDecidingId, decideError: expDecideError, decide: decideExp } = expConfirms
const { items: rdItems, gateItems: rdGateItems, decide: decideRecipeDispatch, decideGate: decideRecipeGate } = recipeDispatch
</script>

<template>
  <div
    v-if="dcw.snapshotStatus === 'stale' && !line"
    class="page"
  >
    <AwStateBlock
      state="error"
      :hint="dcw.error"
      :retry="dcw.load"
    />
    <NuxtLink
      class="pill-btn"
      to="/dcw"
    >{{ $t('dcwDetail.kllwu1c019') }}</NuxtLink>
  </div>
  <div
    v-else-if="dcw.snapshotFresh && !line"
    class="page"
  >
    <p class="banner bad">
      {{ $t('dcwDetail.k19337yp018') }}
    </p>
    <NuxtLink
      class="pill-btn"
      to="/dcw"
    >
      {{ $t('dcwDetail.kllwu1c019') }}
    </NuxtLink>
  </div>
  <div
    v-else-if="!dcw.loaded || !line"
    class="page"
  >
    <!-- 页面级骨架:此前 line=undefined 时整页裸渲染,各子组件自兜底(交互宪法 §2-3) -->
    <AwStateBlock
      state="loading"
      :compact="false"
    />
  </div>
  <div
    v-else
    class="page"
  >
    <DcwDetailHead
      :line="line"
      :nodes-count="lineNodes.length"
      :products-count="lineProducts.length"
      :recipes-count="lineRecipesAll.length"
    />

    <AwStateBlock
      v-if="dcw.snapshotStatus === 'stale'"
      state="error"
      :title="zh ? '正在显示上次的控制快照，手动开跑、恢复与下发已禁用；审批仍按服务端流程处理' : 'Showing the last control snapshot. Manual start, resume, and write are disabled; approvals still follow the server workflow.'"
      :hint="dcw.error"
      :retry="dcw.load"
      compact
    />
    <AwStateBlock
      v-else-if="dcw.snapshotStatus === 'refreshing'"
      state="loading"
      compact
    />

    <!-- 写错误/成功横幅 -->
    <p
      v-if="writeError || writeOk"
      class="banner"
      :class="writeError ? 'bad' : 'good'"
    >
      {{ writeError || writeOk }}
    </p>

    <!-- 未分配资产收编(历史节点/产品迁移到本产线) -->
    <DcwAdoptCard
      :unassigned-nodes="unassignedNodes"
      :unassigned-products="unassignedProducts"
      @adopt-node="adoptNode"
      @adopt-product="adoptProduct"
    />

    <!-- 产线运行控制:开跑必设配方;窗口内数采逐样本打标 -->
    <DcwLineRunCard
      v-model:product-id="lineProductId"
      v-model:recipe-id="lineRecipeId"
      :ls="ls"
      :line-products="lineProducts"
      :line-recipes="lineRecipes"
      :line-busy="lineBusy"
      :snapshot-fresh="dcw.snapshotFresh"
      :snapshot-status="dcw.snapshotStatus"
      :line-msg="lineMsg"
      :line-err="lineErr"
      @start="doLineStart"
      @stop="doLineStop"
      @refresh="dcw.load"
    />

    <!-- 添加控制节点模板(自定义创建) -->
    <DcwDetailTemplateModal
      v-model:open="tplOpen"
      v-model:form="tplForm"
      :templates="dcw.templates"
      :tpl-icons="tplIcons"
      :builtin-count="builtinCount"
      :custom-count="customCount"
      :tpl-saving="tplSaving"
      :tpl-error="tplError"
      :tpl-ok="tplOk"
      @submit="doCreateTemplate"
      @close="tplOpen = false"
    />

    <!-- 添加控制节点向导 -->
    <DcwAddNodeModal
      v-model:open="addOpen"
      v-model:scenario="addScenario"
      v-model:template="addTemplate"
      v-model:driver="addDriver"
      v-model:name="addName"
      v-model:hold="addHold"
      v-model:read="addRead"
      v-model:write-lock="addWriteLock"
      v-model:step-limit="addStepLimit"
      v-model:cfg="addCfg"
      v-model:transform="addTransform"
      v-model:semantics="addSemantics"
      :templates="dcw.templates"
      :driver-catalog="driverCatalog"
      :add-fields="addFields"
      :add-testing="addTesting"
      :add-test="addTest"
      :add-mes-testing="addMesTesting"
      :add-mes-result="addMesResult"
      :add-mes-hook-testing="addMesHookTesting"
      :add-mes-hook-result="addMesHookResult"
      :add-saving="addSaving"
      :add-error="addError"
      @test="doTestConnection"
      @mes-test="doMesTestRead"
      @mes-hook-test="doMesHookTest"
      @submit="doAddNode"
    />

    <p
      v-if="approvalDecisionError"
      class="banner bad"
      role="alert"
    >
      {{ approvalDecisionError }}
    </p>
    <p
      v-if="approvalLoadError"
      class="banner bad"
      role="alert"
    >
      {{ approvalLoadError }}
    </p>

    <div
      v-if="(approvalItems.length || rdItems.length || rdGateItems.length || approvalLoadError) && (!canApprove || uncertain.size)"
      class="approval-refresh"
      role="status"
    >
      <span>{{ $t(uncertain.size ? 'dcwDetail.approvalUnknown' : 'dcwDetail.checkContext') }}</span>
      <button
        type="button"
        class="mini-btn"
        :disabled="!!approvalDecidingId"
        @click="recheck"
      >
        {{ $t('sessionThread.control.refresh') }}
      </button>
    </div>
    <section
      v-for="result in decisions"
      :key="result.id"
      class="aw-tile decision-result"
      role="status"
    >
      <b>{{ result.label }} · {{ $t(result.status) }}</b>
      <span v-if="result.execution?.message">{{ result.execution.message }}</span>
      <span v-if="result.execution?.results?.length">
        {{ $t('dcwDetail.receiptSummary', countReceipts(result.execution.results)) }}
      </span>
      <div
        v-for="(entry, index) in result.execution?.results"
        :key="index"
      >
        {{ entry.nodeId ? dcw.nodeById(entry.nodeId)?.name ?? entry.nodeId : '—' }}
        <DcwReceiptBadge
          :receipt="receiptOf(entry)"
          :simulated="result.simulated"
        />
        {{ entry.message }}
      </div>
    </section>

    <!-- 本产线参数写入及启停审批 -->
    <DcwParamApprovalCard
      v-if="approvalItems.length"
      v-model:comments="approvalComments"
      :uncertain="uncertain"
      :items="approvalItems"
      :node-by-id="dcw.nodeById"
      :can-approve="canApprove"
      :deciding-id="approvalDecidingId"
      :remaining-sec="approvalRemainingSec"
      :agent-name="approvalAgentName"
      :node-name="approvalNodeName"
      @decide="decideApproval"
    />

    <!-- 配方整包方案与优化器下发审批 -->
    <DcwRecipeDispatchApprovalCard
      v-if="rdItems.length"
      v-model:comments="approvalComments"
      :uncertain="uncertain"
      :items="rdItems"
      :simulated="line.simulated === true"
      :ready="canApprove"
      :deciding-id="approvalDecidingId"
      :remaining-sec="approvalRemainingSec"
      @decide="decideRecipeDispatch"
    />

    <!-- 配方逐动作审批 -->
    <DcwRecipeGateApprovalCard
      v-if="rdGateItems.length"
      v-model:comments="approvalComments"
      :uncertain="uncertain"
      :items="rdGateItems"
      :ready="canApprove"
      :deciding-id="approvalDecidingId"
      :remaining-sec="approvalRemainingSec"
      @decide="decideRecipeGate"
    />

    <!-- 本地调整确认(经验采集推断的非平台写入待人工转正;空态不渲染避免噪音) -->
    <DcwExpConfirmCard
      v-if="expItems.length"
      :items="expItems"
      :deciding-id="expDecidingId"
      :decide-error="expDecideError"
      @decide="decideExp"
    />

    <section
      class="gateway-scope"
      aria-labelledby="dcw-gateway-title"
    >
      <h2 id="dcw-gateway-title">
        {{ zh ? '控制网关 · 全局' : 'Control gateway · all lines' }}
      </h2>
      <!-- 网关总控条 -->
      <DcwGatewayBar
        :running="dcw.controller.running"
        :nodes-online="dcw.controller.nodesOnline"
        :nodes-total="dcw.controller.nodesTotal"
        :writes-total="dcw.controller.writesTotal"
        :writes-failed="dcw.controller.writesFailed"
        :snapshot-fresh="dcw.snapshotFresh"
        @toggle="toggleGateway"
        @open-templates="openTplModal"
        @open-add="addOpen = true"
      />
    </section>

    <!-- 控制节点清单 -->
    <DcwNodesTable
      v-model:set-inputs="setInputs"
      :line-nodes="lineNodes"
      :state-label="stateLabel"
      :toggling-id="togglingId"
      :reading-id="readingId"
      :writing-id="writingId"
      :step-patching-id="stepPatchingId"
      :snapshot-fresh="dcw.snapshotFresh"
      :loaded="dcw.loaded"
      :error="dcw.error"
      :dcw-template-ref-ch="dcwTemplateRefCh"
      :node-device-names="nodeDeviceNames"
      @toggle="toggleControl"
      @read="doRead"
      @write="doWrite"
      @patch-step-limit="patchStepLimit"
      @artifacts="openMesArtifacts"
      @remove="dcw.removeNode"
    />

    <!-- MES 点位产物浏览(hook 落盘的图/CSV/SVG;组件自取数) -->
    <DcwMesArtifacts
      v-model:open="mesArtifactsOpen"
      :node-id="mesArtifactsNodeId"
      :node-name="mesArtifactsNodeName"
    />

    <!-- 产品与配方管理 -->
    <DcwRecipePanel
      v-model:filter-product-id="filterProductId"
      :line-products="lineProducts"
      :visible-recipes="visibleRecipes"
      :line-runs="lineRuns"
      :snapshot-fresh="dcw.snapshotFresh"
      :apply-result="applyResult"
      :run-data-view="runDataView"
      :run-data-loading="runDataLoading"
      :product-name="productName"
      :param-status="paramStatus"
      :param-node-name="paramNodeName"
      :daq-window-status="daqWindowStatus"
      :daq-node-ch="daqNodeCh"
      @create="openRecipeCreate"
      @open-product="productOpen = true"
      @apply="doApplyRecipe"
      @edit="openRecipeEdit"
      @history="openRecipeHistory"
      @dispatch-history="openDispatchHistory"
      @remove-recipe="dcw.removeRecipe"
      @remove-product="dcw.removeProduct"
      @view-run="doViewRun"
      @close-run="dcw.closeRun"
      @close-run-data="runDataView = null"
    />

    <!-- 配方下发历史(产线域审计;与 Agent recipe_log 同源) -->
    <DcwRecipeDispatchHistoryModal
      v-model:open="dispatchHistoryOpen"
      :recipe-id="dispatchHistoryRecipeId"
      :recipe-name="dispatchHistoryRecipeName"
    />

    <!-- 配方编辑弹窗 -->
    <DcwRecipeEditModal
      v-model:open="recipeOpen"
      v-model:form="recipeForm"
      :line-products="lineProducts"
      :line-nodes="lineNodes"
      :line-daq-nodes="lineDaqNodes"
      :line-id="lineId"
      :recipe-editing="recipeEditing"
      :recipe-saving="recipeSaving"
      :recipe-error="recipeError"
      :recipe-stale-note="recipeStaleNote"
      :dcw-template-ref-ch="dcwTemplateRefCh"
      :node-min="nodeMin"
      :node-max="nodeMax"
      :param-status="paramStatus"
      @submit="saveRecipe"
      @close="recipeOpen = false"
    />

    <!-- 配方版本历史(整体修改变更记录:来源/操作者/原因/参数 diff + 回退) -->
    <DcwRecipeHistoryModal
      v-model:open="verOpen"
      :ver-recipe="verRecipe"
      :ver-rows="verRows"
      :ver-loading="verLoading"
      :ver-msg="verMsg"
      :param-node-name="paramNodeName"
      @revert="doRevert"
      @close="verOpen = false"
    />

    <!-- 产线数据查询(产品/配方/参数/时间/间隔) -->
    <DcwQueryCard
      v-model:query="query"
      :line-products="lineProducts"
      :visible-recipes="visibleRecipes"
      :line-daq-nodes="lineDaqNodes"
      :daq-param-keys="daqParamKeys"
      :query-busy="queryBusy"
      :query-error="queryError"
      :query-result="queryResult"
      @run="doQuery"
    />

    <!-- 写历史 -->
    <DcwWriteHistoryCard
      :line="line"
      :line-nodes="lineNodes"
      :line-history="lineHistory"
    />

    <!-- R70 调控历史（按工况分组 / 下发回读 / 判定效果 / 人工备注） -->
    <DcwTuningHistoryPanel
      v-if="line"
      :line-id="lineId"
      :recipe-id="lineRecipeId || undefined"
    />

    <!-- 新建产品弹窗 -->
    <DcwProductCreateModal
      v-model:open="productOpen"
      v-model:form="productForm"
      :product-saving="productSaving"
      :product-error="productError"
      @submit="doCreateProduct"
      @close="productOpen = false"
    />

    <p
      v-if="dcw.error"
      class="err"
    >
      {{ dcw.error }}(<NuxtLink to="/workshop">{{ $t('dcwDetail.k1bhhheq120') }}</NuxtLink>)
    </p>

    <!-- 参数台账(调控闭环:当前值/配方目标/lastGood 三值对照 + 设定历史 + 优化记录) -->
    <DcwLedgerCard
      v-model:node-id="ledgerNodeId"
      :line-nodes="lineNodes"
      :ledger="ledger"
      :snapshot-fresh="dcw.snapshotFresh"
      @load="loadLedger"
      @rollback="rollbackLedgerNode"
    />
  </div>
</template>

<style scoped>
.decision-result, .approval-refresh {
  display: grid;
  gap: 8px;
  margin-block: 12px;
  padding: 16px;
  font-size: 14px;
  overflow-wrap: anywhere;
}
.approval-refresh {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  background: var(--tone-warning-bg);
  color: var(--tone-warning-dot);
  border-radius: var(--radius-panel);
}

.gateway-scope { min-width: 0; border-inline-start: 3px solid var(--line-strong); padding-inline-start: 10px; }
.gateway-scope h2 { margin: 0 0 6px; font-size: var(--fs-title); color: var(--ink); }
.page { min-width: 0; }
.page > .aw-page-head { gap: 10px 16px; padding-bottom: 12px; margin-bottom: 0; }
.page > .aw-page-head::after { content: none; }
.page > .aw-page-head { margin-bottom: var(--gap-block); }
.aw-page-head :deep(h1) { overflow-wrap: anywhere; }
.page > .ctrl-card { min-width: 0; border-radius: var(--radius-panel); }
.ctrl-card :deep(.ctrl-metrics) { font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
.ctrl-card :deep(.ctrl-right) { flex-wrap: wrap; min-width: 0; }
.page > .banner {
  padding: 10px 12px;
  margin: 0 0 12px;
  font-size: 13px;
  border-radius: var(--radius-panel);
  overflow-wrap: anywhere;
}
.banner.bad {
  color: var(--tone-danger-dot);
  background: var(--tone-danger-bg);
  border: 1px solid color-mix(in srgb, var(--tone-danger-dot) 32%, transparent);
  border-inline-start-width: 3px;
}
@media (max-width: 900px) { .page > .pill-btn { min-height: 40px; } }
@media (max-width: 640px) {
  .page > .aw-page-head { margin-bottom: 10px; }
  .ctrl-card :deep(.ctrl-metrics) { flex-basis: 100%; white-space: normal; }
}
</style>
