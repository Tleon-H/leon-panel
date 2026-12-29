<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import type { UploadFileInfo } from 'naive-ui'
import { NAlert, NButton, NCheckbox, NCheckboxGroup, NDivider, NInput, NSpace, NUpload, useMessage } from 'naive-ui'
import { RoundCardModal, SvgIcon } from '@/components/common'
import { createCardImport, unfinishedCardImports } from '@/utils/panel/cardImport'
import { getHomeSession } from '@/utils/auth/homeSession'
import type { IconGroup } from '@/utils/jsonImportExport'
import { ConfigVersionLowError, FormatError, exportJson, importJsonString } from '@/utils/jsonImportExport'
import { get as getAbout } from '@/api/system/about'
import { edit as addGroup, getList as getGroupList } from '@/api/panel/itemIconGroup'
import { addMultiple as addMultipleIcons, getListByGroupId } from '@/api/panel/itemIcon'

import { t } from '@/locales'

interface ItemGroup extends Panel.ItemIconGroup {
  items?: Panel.ItemInfo[]
}

const ms = useMessage()

const jsonData = ref<string | null>(null)
const importWarning = ref<string[]>([])
const importRoundModalShow = ref(false)
const exportRoundModalShow = ref(false)
const loading = ref(false)
const uploadLoading = ref(false)
const version = ref('') // 当前软件版本
const debug = ref(false)

const owner = getHomeSession()
let mounted = true
onBeforeUnmount(() => {
  mounted = false
})
const current = () => mounted && owner !== undefined && owner === getHomeSession() && owner.current()
type ImportJob = ReturnType<typeof createCardImport>
let job: ImportJob | undefined
const progress = ref<ReturnType<ImportJob['status']>>()

const importItems = ref<string[]>(['icons']) // 当前软件版本支持导入导出的项目
const checkedItems = ref<string[]>(['icons']) // 当前准备导入的项目

// 导出图标
async function exportIcons(): Promise<IconGroup[]> {
  const iconGroups: IconGroup[] = []

  // 获取组数据
  const { code, data } = await getGroupList<Common.ListResponse<ItemGroup[]>>()

  if (code === 0) {
    // 使用 Promise.all 等待所有异步操作完成
    await Promise.all(data.list.map(async (element) => {
      const group: IconGroup = {
        title: element.title as string,
        sort: element.sort as 0,
        children: [],
      }

      const res = await getListByGroupId<Common.ListResponse<Panel.ItemInfo[]>>(element.id)

      if (res.code === 0) {
        for (const iconElement of res.data.list) {
          group.children.push({
            icon: iconElement.icon,
            sort: iconElement.sort || 99999,
            title: iconElement.title,
            url: iconElement.url,
            lanUrl: iconElement.lanUrl || '',
            description: iconElement.description || '',
            openMethod: iconElement.openMethod || 1,
          })
        }
      }

      iconGroups.push(group)
    }))

    return iconGroups
  }
  else {
    return []
  }
}

onMounted(() => {
  interface Version {
    versionName: string
    versionCode: number
  }

  getAbout<Version>().then((res) => {
    if (res.code === 0)
      version.value = res.data.versionName
  })
})

function handleFileChange(options: { file: UploadFileInfo; fileList: Array<UploadFileInfo> }) {
  if (!current() || loading.value || uploadLoading.value || !options.file.file)
    return
  uploadLoading.value = true
  const reader = new FileReader()
  reader.onerror = () => {
    uploadLoading.value = false
    if (current())
      ms.error(t('apps.exportImport.errorConfigFileFormat'))
  }
  reader.onload = () => {
    if (!current())
      return
    if (reader.result) {
      jsonData.value = reader.result as string
      importCheck()
    }
    else {
      ms.error(`${t('common.failed')}: ${t('common.repeatLater')}`)
    }
    uploadLoading.value = false
  }
  reader.readAsText(options.file.file)
}

// 验证导入文件
function importCheck() {
  if (!current() || !owner || !jsonData.value)
    return
  importWarning.value = []
  progress.value = undefined
  job = undefined
  try {
    const parsed = importJsonString(jsonData.value)
    if (parsed?.jsonStruct.appName !== 'Leon-Panel-Config')
      throw new FormatError('Invalid app')
    const previous = unfinishedCardImports.get(owner.signal)
    if (previous?.source === jsonData.value) {
      job = previous.job
      progress.value = job.status()
    }
    else {
      job = createCardImport(parsed.geticons(), {
        create: group => addGroup<Panel.ItemIconGroup>(group),
        save: cards => addMultipleIcons<Panel.ItemInfo[]>(cards),
        read: id => getListByGroupId<Common.ListResponse<Panel.ItemInfo[]>>(id),
      })
    }
    if (!parsed.isPassCheckMd5())
      importWarning.value.push(t('apps.exportImport.fileModified'))
    if (!parsed.isPassCheckConfigVersionOld())
      importWarning.value.push(t('apps.exportImport.warnConfigFileLow'))
    if (!parsed.isPassCheckConfigVersionNew())
      importWarning.value.push(t('apps.exportImport.softwareVersionLow'))
    importRoundModalShow.value = true
  }
  catch (error) {
    ms.error(t(error instanceof ConfigVersionLowError ? 'apps.exportImport.errorConfigFileLow' : 'apps.exportImport.errorConfigFileFormat'))
  }
}

// 开始导出
async function handleStartExport() {
  loading.value = true
  // console.log('要导出的项目', checkedItems.value)
  // 获取软件版本号
  const exportResult = exportJson(version.value)
  if (checkedItems.value.includes('icons')) {
    const iconGroups = await exportIcons()
    exportResult.addIconsData(iconGroups)
  }

  // console.log('导出结果')

  jsonData.value = exportResult.string()
  exportResult.exportFile()
  loading.value = false
  exportRoundModalShow.value = false
  // ms.success(t('common.success'))
}

// 开始导入
async function handleStartImport() {
  if (loading.value || !current() || !owner || !job || !jsonData.value || !checkedItems.value.includes('icons'))
    return
  loading.value = true
  unfinishedCardImports.set(owner.signal, { source: jsonData.value, job })
  try {
    const result = await job.run(current)
    if (!current() || !result)
      return
    progress.value = result
    if (result.reason) {
      ms.error(t(`apps.exportImport.${result.reason}`, result))
      return
    }
    unfinishedCardImports.delete(owner.signal)
    importRoundModalShow.value = false
    ms.success(`${t('common.success')}, ${t('apps.exportImport.importCount', result)} ${t('common.refreshPage')}`)
  }
  finally {
    loading.value = false
  }
}
</script>

<template>
  <div class="pt-2">
    <NAlert type="info" :bordered="false">
      <p>{{ $t('apps.exportImport.tip') }}</p>
    </NAlert>
    <div class="flex justify-center m-[50px]">
      <div class="m-[10px]">
        <NUpload
          accept=".leon-panel.json,.json"
          directory-dnd
          :default-upload="false"
          :show-file-list="false"
          @change="handleFileChange"
        >
          <NButton type="info" size="large" :loading="uploadLoading">
            <template #icon>
              <SvgIcon icon="lucide:file-down" />
            </template>
            {{ $t('apps.exportImport.import') }}
          </NButton>
        </NUpload>
      </div>
      <div class="m-[10px]">
        <NButton type="info" size="large" @click="exportRoundModalShow = !exportRoundModalShow">
          <template #icon>
            <SvgIcon icon="lucide:file-up" />
          </template>
          {{ $t('apps.exportImport.export') }}
        </NButton>
      </div>
    </div>

    <!-- 调试模式 -->
    <div v-if="debug">
      <NButton @click="importCheck">
        检查导入
      </NButton>

      <!-- <NButton @click="exportJsonS">
      导出JSON
    </NButton> -->

      <NButton @click="jsonData = ''">
        清空导入数据
      </NButton>

      <NInput
        v-model:value="jsonData"
        type="textarea"
        placeholder="基本的 Textarea"
      />

      <div v-if="jsonData">
        <h2>JSON 数据</h2>
        <pre>{{ jsonData }}</pre>
      </div>
    </div>

    <RoundCardModal :show="importRoundModalShow" style="max-width: 400px;" :title=" $t('apps.exportImport.import')" @update:show="!loading && (importRoundModalShow = $event)">
      <div v-if="importWarning.length > 0">
        <NAlert :title="$t('common.warning')" type="warning">
          <div v-for="(text, index) in importWarning " :key="index">
            {{ text }}
          </div>
        </NAlert>
      </div>
      <NAlert v-if="progress?.reason" type="error" data-testid="card-import-status" role="alert">
        <p>{{ $t(`apps.exportImport.${progress.reason}`, progress) }}</p>
        <p>{{ $t('apps.exportImport.importCount', progress) }}</p>
      </NAlert>
      <NDivider title-placement="left">
        {{ $t('apps.exportImport.selectImportData') }}
      </NDivider>

      <NSpace justify="center" style="margin-top: 20px;">
        <NCheckboxGroup v-model:value="checkedItems" :disabled="loading">
          <NCheckbox v-if="importItems.includes('icons')" value="icons" :label="$t('apps.exportImport.moduleIcon')" />
          <NCheckbox v-if="importItems.includes('style')" value="style" :label="$t('apps.exportImport.moduleStyle')" />
        </NCheckboxGroup>
      </NSpace>
      <NSpace justify="center">
        <div class="mt-[50px]">
          <NButton v-if="progress?.reason !== 'groupUnknown'" type="success" :disabled="!checkedItems.includes('icons')" :loading="loading" @click="handleStartImport">
            {{ $t(progress?.reason === 'batchUnknown' ? 'apps.exportImport.checkAgain' : progress?.reason ? 'panelHome.retry' : 'common.continue') }}
          </NButton>
        </div>
      </NSpace>
    </RoundCardModal>

    <RoundCardModal v-model:show="exportRoundModalShow" style="max-width: 400px;" :title=" $t('apps.exportImport.export')">
      <NDivider title-placement="left">
        {{ $t('apps.exportImport.selectExportData') }}
      </NDivider>

      <NSpace justify="center" style="margin-top: 20px;">
        <NCheckboxGroup v-model:value="checkedItems">
          <NCheckbox v-if="importItems.includes('icons')" value="icons" :label="$t('apps.exportImport.moduleIcon')" />
          <NCheckbox v-if="importItems.includes('style')" value="style" :label="$t('apps.exportImport.moduleStyle')" />
        </NCheckboxGroup>
      </NSpace>
      <NSpace justify="center">
        <div class="mt-[50px]">
          <NButton type="success" :disabled="checkedItems.length === 0" :loading="loading" @click="handleStartExport">
            {{ $t('common.continue') }}
          </NButton>
        </div>
      </NSpace>
    </RoundCardModal>
  </div>
</template>
