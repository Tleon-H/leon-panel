<script setup lang="ts">
import { computed, nextTick, onMounted, provide, ref } from 'vue'
import { useMediaQuery } from '@vueuse/core'
import { VueDraggable } from 'vue-draggable-plus'
import { NButton, NDropdown, useDialog, useMessage } from 'naive-ui'
import AppIconSystemMonitor from './AppIconSystemMonitor/index.vue'
import type { CardStyle, MonitorData } from './typings'
import Edit from './Edit/index.vue'
import { deleteByIndex, getAll, saveAll } from './common'
import { useThemeMode } from '@/hooks/useTheme'
import { usePanelState } from '@/store'
import { PanelPanelConfigStyleEnum } from '@/enums'
import { SvgIcon } from '@/components/common'
import { t } from '@/locales'
import { isClearGlass, resolveHomepageThemeVars, resolveSmallTitleColor, resolveTextBackground } from '@/utils/panel/appearance'

interface MonitorGroup extends Panel.ItemIconGroup {
  sortStatus?: boolean
  hoverStatus: boolean
  items?: Panel.ItemInfo[]
}

const props = defineProps<{
  allowEdit?: boolean
  showTitle?: boolean
}>()
const panelState = usePanelState()
const { colorMode } = useThemeMode()
const homepageTheme = computed(() => resolveHomepageThemeVars(panelState.activePanelConfig, colorMode.value))
const monitorSmallTitleColor = computed(() => resolveSmallTitleColor(panelState.activePanelConfig, colorMode.value))
const monitorSmallTitleBackground = computed(() => resolveTextBackground(monitorSmallTitleColor.value, homepageTheme.value.wallpaperRange))

// A narrow meter can grow into the fixed toolbar. Keep its trigger in the
// grid and let the details use the same responsive gutter as the apps.
const narrow = useMediaQuery('(max-width: 640px)')
const capacityRow = ref<HTMLElement>()
provide('clearCapacityRow', capacityRow)

const dialog = useDialog()
const ms = useMessage()

const dropdownMenuX = ref(0)
const dropdownMenuY = ref(0)
const dropdownShow = ref(false)
const currentRightSelectIndex = ref<number | null>(null)

const monitorGroup = ref<MonitorGroup>({
  hoverStatus: false,
  sortStatus: false,
})

const editShowStatus = ref<boolean>(false)
const editData = ref<MonitorData | null>(null)
const editIndex = ref<number | null>(null)

function handleAddItem() {
  editShowStatus.value = true
  editData.value = null
  editIndex.value = null
}

function handleSetSortStatus(sortStatus: boolean) {
  monitorGroup.value.sortStatus = sortStatus

  // 并未保存排序重新更新数据
  if (!sortStatus)
    getData()
}

function handleSetHoverStatus(hoverStatus: boolean) {
  monitorGroup.value.hoverStatus = hoverStatus
}

const cardStyle: CardStyle = {
  background: '#2a2a2a6b',
}

const monitorDatas = ref<MonitorData[]>([])

function handleClick(index: number, item: MonitorData) {
  if (!props.allowEdit)
    return
  editShowStatus.value = true
  editData.value = item
  editIndex.value = index
}

async function getData() {
  try {
    monitorDatas.value = await getAll()
  }
  catch {
    ms.error(t('common.networkError'))
  }
}

onMounted(() => {
  getData()
})

function handleSaveDone() {
  getData()
}

async function handleSaveSort() {
  const res = await saveAll(monitorDatas.value).catch(() => null)
  if (res?.code === 0)
    monitorGroup.value.sortStatus = false
  else
    ms.error(t('common.saveFail'))
}

function handleContextMenu(e: MouseEvent, index: number | null, item: MonitorData) {
  if (index !== null) {
    e.preventDefault()
    currentRightSelectIndex.value = index
  }

  nextTick().then(() => {
    dropdownShow.value = true
    dropdownMenuX.value = e.clientX
    dropdownMenuY.value = e.clientY
  })
}

function getDropdownMenuOptions() {
  const dropdownMenuOptions = [
    {
      label: t('common.delete'),
      key: 'delete',
    },
  ]

  return dropdownMenuOptions
}

function onClickoutside() {
  // message.info('clickoutside')
  dropdownShow.value = false
}

async function deleteOneByIndex(index: number) {
  const res = await deleteByIndex(index)
  if (res)
    getData()
  else
    ms.error(t('common.saveFail'))
}

function handleRightMenuSelect(key: string | number) {
  dropdownShow.value = false

  switch (key) {
    case 'delete':
      dialog.warning({
        title: t('common.warning'),
        content: t('common.deleteConfirm'),
        positiveText: t('common.confirm'),
        negativeText: t('common.cancel'),
        onPositiveClick: () => {
          if (monitorDatas.value.length <= 1) {
            ms.warning(t('common.leastOne'))
            return
          }
          if (currentRightSelectIndex.value !== null)
            deleteOneByIndex(currentRightSelectIndex.value)
        },
      })

      break
    default:
      break
  }
}
</script>

<template>
  <div class="system-monitor w-full" :style="{ '--leon-monitor-title-bg': monitorSmallTitleBackground }">
    <div
      class="leon-section"
      :class="monitorGroup.sortStatus ? 'shadow-2xl border shadow-[0_0_30px_10px_rgba(0,0,0,0.3)]  p-[10px] rounded-2xl' : ''"
      @mouseenter="handleSetHoverStatus(true)"
      @mouseleave="handleSetHoverStatus(false)"
    >
      <!-- 分组标题 -->
      <div class="system-monitor-header leon-group-header leon-chrome-text">
        <span v-if="showTitle" class="group-title text-[15px] font-semibold tracking-tight text-shadow">
          {{ $t('deskModule.systemMonitor.systemState') }}
        </span>
        <span v-if="showTitle" class="leon-group-rule" aria-hidden="true" />
        <div
          v-if="allowEdit"
          class="system-monitor-buttons leon-hover-actions lp-glass-toolbar flex items-center gap-1"
          :class="monitorGroup.hoverStatus || monitorGroup.sortStatus ? 'is-open' : ''"
        >
          <button type="button" class="leon-group-action-btn" :title="$t('common.add')" :aria-label="$t('common.add')" @click="handleAddItem()">
            <SvgIcon icon="lucide:plus" />
          </button>
          <button
            type="button"
            class="leon-group-action-btn"
            :class="{ 'is-active': monitorGroup.sortStatus }"
            :title="$t('common.sort')"
            :aria-label="$t('common.sort')"
            @click="handleSetSortStatus(!monitorGroup.sortStatus)"
          >
            <SvgIcon icon="lucide:grip-vertical" />
          </button>
        </div>
      </div>

      <!-- 详情图标 -->
      <template v-if="panelState.activePanelConfig.iconStyle === PanelPanelConfigStyleEnum.info">
        <VueDraggable
          v-model="monitorDatas" item-key="sort" :animation="300"
          class="icon-info-box"
          filter=".not-drag"
          :disabled="!monitorGroup.sortStatus"
        >
          <div
            v-for="item, index in monitorDatas" :key="index"
            :title="item.description"
            @click="handleClick(index, item)"
            @contextmenu="(e) => handleContextMenu(e, index, item)"
          >
            <AppIconSystemMonitor
              :extend-param="item.extendParam"
              :icon-text-icon-hide-title="false"
              :card-type-style="panelState.activePanelConfig.iconStyle"
              :monitor-type="item.monitorType"
              :card-style="cardStyle"
              :icon-text-color="monitorSmallTitleColor"
            />
          </div>
        </VueDraggable>
        <div v-if="narrow && isClearGlass(homepageTheme.cardSurface)" ref="capacityRow" class="clear-capacity-row" />
      </template>

      <!-- APP图标宫型盒子 -->
      <template v-if="panelState.activePanelConfig.iconStyle === PanelPanelConfigStyleEnum.icon">
        <VueDraggable
          v-model="monitorDatas" item-key="sort" :animation="300"
          class="icon-small-box"
          filter=".not-drag"
          :disabled="!monitorGroup.sortStatus"
        >
          <div
            v-for="item, index in monitorDatas" :key="index"
            :title="item.description"
            @click="handleClick(index, item)"
            @contextmenu="(e) => handleContextMenu(e, index, item)"
          >
            <AppIconSystemMonitor
              :extend-param="item.extendParam"
              :icon-text-icon-hide-title="false"
              :card-type-style="panelState.activePanelConfig.iconStyle"
              :monitor-type="item.monitorType"
              :card-style="cardStyle"
              :icon-text-color="monitorSmallTitleColor"
            />
          </div>
        </VueDraggable>
      </template>

      <!-- 编辑栏 -->
      <template v-if="monitorGroup.sortStatus && allowEdit">
        <div class="system-monitor-edit-bar flex mt-[10px]">
          <NButton
            :color="homepageTheme.controlBackground"
            :text-color="homepageTheme.controlTextColor"
            class="leon-control-btn"
            @click="handleSaveSort()"
          >
            <template #icon>
              <SvgIcon class="font-xl" icon="lucide:check" />
            </template>
            <div>
              {{ $t('common.saveSort') }}
            </div>
          </NButton>
        </div>
      </template>
    </div>

    <Edit v-model:visible="editShowStatus" :monitor-data="editData" :index="editIndex" @done="handleSaveDone" />

    <NDropdown
      placement="bottom-start" trigger="manual" :x="dropdownMenuX" :y="dropdownMenuY"
      :options="getDropdownMenuOptions()" :show="dropdownShow" :on-clickoutside="onClickoutside" @select="handleRightMenuSelect"
    />
  </div>
</template>

<style scoped>
.text-shadow {
  text-shadow: 2px 2px 50px rgb(0, 0, 0);
}

.app-icon-text-shadow {
  text-shadow: 2px 2px 5px rgb(0, 0, 0);
}

.icon-info-box {
  width: 100%;
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(200px, 1fr));
  gap: 18px;

}

.icon-small-box {
  width: 100%;
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(75px, 1fr));
  gap: 18px;

}

@media (max-width: 500px) {
  .icon-info-box{
    grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
  }
}
</style>
