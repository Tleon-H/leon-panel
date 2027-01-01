<script setup lang="ts">
import { NAlert, NButton, NButtonGroup, NCard, NCheckbox, NEllipsis, NGrid, NGridItem, NImageGroup, NInput, NPagination, NSelect, NSpin, useDialog, useMessage } from 'naive-ui'
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { isCancel } from 'axios'
import { homeSessionCurrent } from '@/utils/auth/homeSession'
import { RequestFailure } from '@/utils/request/failure'
import { deletes, getList, setPublic, updateCategory, uploadFiles } from '@/api/system/file'
import { RoundCardModal, SvgIcon } from '@/components/common'
import GalleryImage from '@/components/common/GalleryImage.vue'
import { invalidateMedia, mediaRevision } from '@/hooks/useMediaSource'
import { copyToClipboard, timeFormat } from '@/utils/cmn'
import { displayFileCategory, fileCategories, ownFileQuery, pageAfterListChange, uploadCategoryForEntry, type FileCategory } from '@/utils/file/category'
import { buildDeleteRequest, clearFileSelection, selectCurrentPage, selectionAfterAccountChange, selectionAfterDelete, selectionAfterQueryChange, toggleFileSelection, type FileDeleteFailure, type FileDeleteResult } from '@/utils/file/selection'
import { t } from '@/locales'
import { useAuthStore, usePanelState } from '@/store'

interface InfoModalState {
  title: string
  show: boolean
  fileInfo: File.Info | null
}
const imageList = ref<File.Info[]>([])
const ms = useMessage()
const dialog = useDialog()
const panelStore = usePanelState()
const authStore = useAuthStore()
const isAdmin = computed(() => authStore.userInfo?.role === 1)
const loading = ref(false)
const page = ref(1)
const total = ref(0)
const keyword = ref('')
const category = ref<'' | FileCategory>('')
const infoModalState = ref<InfoModalState>({
  show: false,
  title: '',
  fileInfo: null,
})
const batchInput = ref<HTMLInputElement | null>(null)
const uploading = ref(false)
const deleting = ref(false)
const batchStatus = ref('')
const deleteStatus = ref('')
const selectedIds = ref<number[]>([])
let keywordTimer: ReturnType<typeof setTimeout> | null = null
let listSerial = 0
let generation = 0
let disposed = false
const ownerId = computed(() => !authStore.sessionLocked && authStore.token ? authStore.userInfo?.id : undefined)

function active(owner: number) {
  return !disposed && owner === generation && !!ownerId.value && homeSessionCurrent()
}

function reportFailure(error: unknown, owner: number, message = 'common.failed') {
  // The HTTP layer already reports transport failures. A locked or unmounted
  // view must not show notices in the replacement session.
  if (active(owner) && !isCancel(error) && !(error instanceof RequestFailure))
    ms.error(t(message))
}

function invalidateRequests() {
  generation++
  listSerial++
  if (keywordTimer)
    clearTimeout(keywordTimer)
  keywordTimer = null
}

const pageCount = computed(() => Math.max(1, Math.ceil(total.value / 12)))
const categoryOptions = computed(() => fileCategories.map(value => ({
  label: t(`apps.uploadsFileManager.category.${value}`),
  value,
})))
const filterOptions = computed(() => [
  { label: t('apps.uploadsFileManager.category.all'), value: '' as const },
  ...categoryOptions.value,
])

async function getFileList() {
  const owner = generation
  if (!active(owner))
    return
  const serial = ++listSerial
  loading.value = true
  try {
    const query = ownFileQuery({
      page: page.value,
      category: category.value,
      keyword: keyword.value,
    })
    const { code, data } = await getList<Common.ListResponse<File.Info[]>>(query)
    if (serial !== listSerial || !active(owner))
      return
    if (code !== 0) {
      if (code === -1)
        ms.error(t('common.failed'))
      return
    }
    imageList.value = (data.list ?? []).map(item => ({
      ...item,
      category: displayFileCategory(item.category),
    }))
    selectedIds.value = selectionAfterDelete(selectedIds.value, [], visibleFileIds(imageList.value))
    total.value = data.count ?? 0
    const nextPage = pageAfterListChange(page.value, total.value, query.limit)
    if (nextPage !== page.value) {
      page.value = nextPage
      await getFileList()
      return
    }
  }
  catch (error) {
    if (serial === listSerial)
      reportFailure(error, owner)
  }
  finally {
    if (serial === listSerial && active(owner))
      loading.value = false
  }
}

function visibleFileIds(list: File.Info[]) {
  return list.map(item => item.id).filter((id): id is number => typeof id === 'number' && id > 0)
}

function isSelected(id?: number) {
  return typeof id === 'number' && selectedIds.value.includes(id)
}

function resetSelectionForQueryChange() {
  selectedIds.value = selectionAfterQueryChange()
}

function selectCategory(value: '' | FileCategory) {
  if (deleting.value)
    return
  resetSelectionForQueryChange()
  category.value = value
  page.value = 1
  void getFileList()
}

function onKeywordInput() {
  if (deleting.value)
    return
  resetSelectionForQueryChange()
  page.value = 1
  if (keywordTimer)
    clearTimeout(keywordTimer)
  listSerial++
  const owner = generation
  keywordTimer = setTimeout(() => {
    keywordTimer = null
    if (active(owner) && !deleting.value)
      void getFileList()
  }, 250)
}

function changePage(next: number) {
  if (deleting.value)
    return
  resetSelectionForQueryChange()
  page.value = next
  void getFileList()
}

function selectPage() {
  if (deleting.value)
    return
  selectedIds.value = selectCurrentPage(visibleFileIds(imageList.value))
}

function clearSelected() {
  if (deleting.value)
    return
  selectedIds.value = clearFileSelection()
}

function toggleOne(id: number, checked: boolean) {
  if (deleting.value)
    return
  selectedIds.value = toggleFileSelection(selectedIds.value, id, checked)
}

function openBatchPicker() {
  batchInput.value?.click()
}

async function onBatchSelected(event: Event) {
  const input = event.target as HTMLInputElement
  const files = Array.from(input.files ?? [])
  input.value = ''
  const owner = generation
  if (!active(owner) || files.length === 0)
    return
  uploading.value = true
  batchStatus.value = ''
  try {
    const { code, data, msg } = await uploadFiles(files, uploadCategoryForEntry('other'))
    if (!active(owner))
      return
    if (code !== 0) {
      batchStatus.value = `${t('common.uploadFail')}${msg ? `:${msg}` : ''}`
      ms.error(batchStatus.value)
      return
    }
    const saved = data?.saved?.length ?? 0
    const failed = data?.errFiles ?? []
    const parts = [t('apps.uploadsFileManager.batchSaved', { count: saved })]
    if (failed.length > 0)
      parts.push(t('apps.uploadsFileManager.batchFailed', { names: failed.join('、') }))
    batchStatus.value = parts.join('')
    if (saved > 0)
      ms.success(t('apps.uploadsFileManager.batchSaved', { count: saved }))
    else
      ms.error(t('common.uploadFail'))
    if (failed.length > 0)
      ms.warning(t('apps.uploadsFileManager.batchFailed', { names: failed.join('、') }))
    resetSelectionForQueryChange()
    category.value = 'uncategorized'
    page.value = 1
    await getFileList()
  }
  catch (error) {
    reportFailure(error, owner, 'common.uploadFail')
  }
  finally {
    if (active(owner))
      uploading.value = false
  }
}

async function updateFile(request: () => Promise<{ code: number; msg: string }>, sharing = false) {
  const owner = generation
  if (!active(owner))
    return
  try {
    const { code, msg } = await request()
    if (!active(owner))
      return
    if (code !== 0) {
      ms.error(`${t('common.failed')}:${msg}`)
      return
    }
    if (sharing)
      invalidateMedia()
    ms.success(t('common.success'))
    await getFileList()
  }
  catch (error) {
    reportFailure(error, owner)
  }
}

function togglePublic(item: File.Info) {
  const id = item.id
  if (isAdmin.value && id)
    return updateFile(() => setPublic(id, !item.public), true)
}

function changeCategory(item: File.Info, value: string) {
  const next = displayFileCategory(value)
  const id = item.id
  if (id && next !== item.category)
    return updateFile(() => updateCategory(id, next))
}

async function copyImageUrl(text: string) {
  const owner = generation
  const res = await copyToClipboard(text)
  if (!active(owner))
    return
  if (res)
    ms.success(t('apps.uploadsFileManager.copySuccess'))

  else
    ms.error(t('apps.uploadsFileManager.copyFailed'))
}

function describeFailures(failed: FileDeleteFailure[], names: Map<number, string>) {
  return failed.map((item) => {
    const name = names.get(item.id) || String(item.id)
    const reasonKey = `apps.uploadsFileManager.deleteReason.${item.reason}`
    const reason = t(reasonKey)
    return `${name}（${reason === reasonKey ? item.reason : reason}）`
  }).join('、')
}

function askDelete(ids: number[]) {
  const owner = generation
  if (!active(owner) || deleting.value || uploading.value)
    return
  const body = buildDeleteRequest(ids, true)
  if (!body)
    return
  dialog.warning({
    title: t('apps.uploadsFileManager.deleteSelectedTitle', { count: body.ids.length }),
    content: t('apps.uploadsFileManager.deleteWarningText'),
    positiveText: t('common.confirm'),
    negativeText: t('common.cancel'),
    onPositiveClick: () => {
      if (!active(owner) || deleting.value)
        return false
      void commitDelete(body.ids)
    },
  })
}

async function commitDelete(ids: number[]) {
  const owner = generation
  const body = buildDeleteRequest(ids, true)
  if (!body || deleting.value)
    return
  const names = new Map(imageList.value.flatMap(item => item.id ? [[item.id, item.fileName] as const] : []))
  if (keywordTimer)
    clearTimeout(keywordTimer)
  deleting.value = true
  deleteStatus.value = ''
  try {
    const { code, data, msg } = await deletes<FileDeleteResult>(body.ids)
    if (!active(owner))
      return
    const deleted = data?.deleted ?? []
    if (deleted.length)
      invalidateMedia()
    const failed = data?.failed ?? []
    await getFileList()
    if (!active(owner))
      return
    const visible = visibleFileIds(imageList.value)
    if (code === 0 && failed.length === 0) {
      selectedIds.value = clearFileSelection()
      deleteStatus.value = t('apps.uploadsFileManager.deleteDone', { count: deleted.length || body.ids.length })
      ms.success(deleteStatus.value)
      return
    }
    selectedIds.value = selectionAfterDelete(selectedIds.value, deleted, visible)
    const detail = describeFailures(failed, names)
    deleteStatus.value = deleted.length > 0
      ? t('apps.uploadsFileManager.deletePartial', { deleted: deleted.length, detail })
      : t('apps.uploadsFileManager.deleteNone', { detail: detail || msg || '' })
    ms.error(deleteStatus.value)
  }
  catch (error) {
    reportFailure(error, owner, 'common.deleteFail')
  }
  finally {
    if (active(owner))
      deleting.value = false
  }
}

function handleInfoClick(fileInfo: File.Info) {
  infoModalState.value.fileInfo = fileInfo
  infoModalState.value.show = true
}

function handleSetWallpaper(imgSrc: string) {
  const owner = generation
  if (!active(owner) || !panelStore.setWallpaperSource(imgSrc))
    return
  void panelStore.savePanelConfigToCloud().then((result) => {
    if (!active(owner) || result.stale || result.blocked)
      return
    if (result.ok)
      ms.success(t('apps.baseSettings.configSaved'))
    else if (result.msg)
      ms.error(t('apps.baseSettings.configFailed', { message: result.msg }))
    else
      ms.error(t('common.networkError'))
  }).catch(error => reportFailure(error, owner))
}

watch(ownerId, (next, previous) => {
  invalidateRequests()
  selectedIds.value = selectionAfterAccountChange(previous, next, selectedIds.value)
  imageList.value = []
  total.value = 0
  loading.value = false
  uploading.value = false
  deleting.value = false
  batchStatus.value = ''
  deleteStatus.value = ''
  infoModalState.value = { show: false, title: '', fileInfo: null }
  page.value = 1
  keyword.value = ''
  category.value = ''
  if (next)
    void getFileList()
}, { immediate: true })

onBeforeUnmount(() => {
  disposed = true
  invalidateRequests()
})
</script>

<template>
  <div class="lp-settings-pane-bg p-2 h-full">
    <NSpin v-show="loading" size="small" />
    <NAlert type="info" :bordered="false">
      {{ $t('apps.uploadsFileManager.alertText') }}
      <div v-if="isAdmin">
        {{ $t('apps.publicGallery.manageHint') }}
      </div>
    </NAlert>
    <div class="batch-upload">
      <input
        ref="batchInput"
        class="batch-file"
        type="file"
        multiple
        accept=".png,.jpg,.jpeg,.gif,.webp,.svg,.ico,image/png,image/jpeg,image/gif,image/webp,image/svg+xml,image/x-icon"
        data-testid="batch-upload-input"
        @change="onBatchSelected"
      >
      <NButton size="small" data-testid="batch-upload" :loading="uploading" :disabled="deleting" @click="openBatchPicker">
        {{ $t('apps.uploadsFileManager.batchUpload') }}
      </NButton>
      <div class="text-xs mt-1">
        {{ $t('apps.uploadsFileManager.batchHint') }}
      </div>
      <div v-if="batchStatus" class="text-xs mt-1" data-testid="batch-upload-result">
        {{ batchStatus }}
      </div>
    </div>
    <div class="file-select-bar" data-testid="file-select-bar">
      <NButton size="small" data-testid="select-current-page" :disabled="deleting || imageList.length === 0" @click="selectPage">
        {{ $t('apps.uploadsFileManager.selectCurrentPage') }}
      </NButton>
      <NButton size="small" data-testid="clear-selection" :disabled="deleting || selectedIds.length === 0" @click="clearSelected">
        {{ $t('apps.uploadsFileManager.clearSelection') }}
      </NButton>
      <NButton size="small" type="error" data-testid="delete-selected" :disabled="deleting || uploading || selectedIds.length === 0" :loading="deleting" @click="askDelete(selectedIds)">
        {{ $t('apps.uploadsFileManager.deleteSelected') }}
      </NButton>
      <span data-testid="selected-count">{{ $t('apps.uploadsFileManager.selectedCount', { count: selectedIds.length }) }}</span>
      <span class="text-xs" data-testid="select-current-page-hint">{{ $t('apps.uploadsFileManager.selectCurrentPageHint') }}</span>
    </div>
    <div v-if="deleteStatus" class="text-xs mt-1" data-testid="delete-result">
      {{ deleteStatus }}
    </div>
    <div class="file-filters">
      <button
        v-for="item in filterOptions"
        :key="item.value || 'all'"
        type="button"
        class="file-filter"
        :class="{ active: category === item.value }"
        :disabled="deleting"
        @click="selectCategory(item.value)"
      >
        {{ item.label }}
      </button>
    </div>
    <NInput
      v-model:value="keyword"
      class="mt-2"
      clearable
      data-testid="file-name-search"
      :disabled="deleting"
      :placeholder="$t('apps.uploadsFileManager.searchPlaceholder')"
      @update:value="onKeywordInput"
    />
    <div class="flex justify-center mt-2">
      <div v-if="imageList.length === 0 && !loading" class="flex">
        {{ keyword || category ? $t('apps.uploadsFileManager.noMatch') : $t('apps.uploadsFileManager.nothingText') }}
      </div>
      <div v-else data-testid="own-file-list">
        <NImageGroup :key="mediaRevision">
        <NGrid cols="2 300:2 600:4 900:6 1100:9" :x-gap="5" :y-gap="5">
          <NGridItem v-for=" item, index in imageList" :key="item.id || index">
            <div class="file-card" :class="{ selected: isSelected(item.id) }" :data-filename="item.fileName" :data-public="item.public ? 'true' : 'false'" :data-selected="isSelected(item.id) ? 'true' : 'false'">
            <NCard size="small" style="border-radius: 5px;" :bordered="true">
              <template #cover>
                <div class="card transparent-grid">
                  <GalleryImage lazy :src="item.src" :file-name="item.fileName" />
                </div>
              </template>
              <template #footer>
                <span class="text-xs">
                  <NEllipsis>
                    {{ item.fileName }}
                  </NEllipsis>
                </span>
                <div class="mt-1">
                  <NSelect
                    size="tiny"
                    :value="displayFileCategory(item.category)"
                    :options="categoryOptions"
                    @update:value="(value: string) => changeCategory(item, value)"
                  />
                </div>
                <div v-if="item.public" class="text-xs mt-1">
                  {{ $t('apps.publicGallery.published') }}
                </div>
                <div class="flex justify-center items-center mt-[10px]">
                  <label class="file-check" data-testid="file-select" :data-checked="isSelected(item.id) ? 'true' : 'false'">
                    <NCheckbox :checked="isSelected(item.id)" :disabled="deleting" @update:checked="(checked: boolean) => toggleOne(item.id as number, checked)" />
                  </label>
                  <NButtonGroup>
                    <NButton size="tiny" tertiary style="cursor: pointer;" :title="$t('apps.uploadsFileManager.copyLink')" @click="copyImageUrl(item.src)">
                      <template #icon>
                        <SvgIcon icon="lucide:copy" />
                      </template>
                    </NButton>
                    <NButton size="tiny" tertiary style="cursor: pointer;" :title="timeFormat(item.createTime)" @click="handleInfoClick(item)">
                      <template #icon>
                        <SvgIcon icon="lucide:info" />
                      </template>
                    </NButton>
                    <NButton size="tiny" tertiary style="cursor: pointer;" :disabled="!panelStore.isCloudConfigReady" :title="$t('apps.uploadsFileManager.setWallpaper')" @click="handleSetWallpaper(item.src)">
                      <template #icon>
                        <SvgIcon icon="lucide:wallpaper" />
                      </template>
                    </NButton>
                    <NButton
                      v-if="isAdmin"
                      size="tiny"
                      tertiary
                      data-testid="file-public-toggle"
                      @click="togglePublic(item)"
                    >
                      {{ item.public ? $t('apps.publicGallery.unpublish') : $t('apps.publicGallery.publish') }}
                    </NButton>
                    <NButton size="tiny" tertiary type="error" style="cursor: pointer;" data-testid="file-delete-one" :disabled="deleting" :title="$t('common.delete')" @click="askDelete([item.id as number])">
                      <template #icon>
                        <SvgIcon icon="lucide:trash-2" />
                      </template>
                    </NButton>
                  </NButtonGroup>
                </div>
              </template>
            </NCard>
            </div>
          </NGridItem>
        </NGrid>
        </NImageGroup>
      </div>
    </div>
    <div v-if="total > 12" class="file-pages">
      <NPagination :page="page" :page-count="pageCount" :disabled="deleting" @update:page="changePage" />
    </div>

    <RoundCardModal v-model:show="infoModalState.show" style="max-width: 300px;" size="small" :title="$t('apps.uploadsFileManager.infoTitle')">
      <div>
        <div>
          <div class="mb-2">
            <span class="text-slate-500">
              {{ $t('apps.uploadsFileManager.fileName') }}
            </span>
            <div class="text-xs">
              {{ infoModalState.fileInfo?.fileName }}
            </div>
          </div>
          <div class="mb-2">
            <span class="text-slate-500">
              {{ $t('apps.uploadsFileManager.path') }}
            </span>
            <div class="text-xs">
              {{ infoModalState.fileInfo?.src }}
            </div>
          </div>
          <div class="mb-2">
            <span class="text-slate-500">
              {{ $t('apps.uploadsFileManager.uploadTime') }}
            </span>
            <div class="text-xs">
              {{ timeFormat(infoModalState.fileInfo?.createTime) }}
            </div>
          </div>
          <div class="mb-2">
            <span class="text-slate-500">
              {{ $t('apps.uploadsFileManager.categoryLabel') }}
            </span>
            <div class="text-xs">
              {{ $t(`apps.uploadsFileManager.category.${displayFileCategory(infoModalState.fileInfo?.category)}`) }}
            </div>
          </div>
        </div>
      </div>
    </RoundCardModal>
  </div>
</template>

<style scoped>
.card {
  display: flex;
  justify-content: center;
  align-items: center;
  height: 80px;
}

.transparent-grid {
  background-image: linear-gradient(45deg, #f0f0f0 25%, transparent 25%, transparent 75%, #f0f0f0 75%),
    linear-gradient(45deg, #f0f0f0 25%, transparent 25%, transparent 75%, #f0f0f0 75%);
  background-size: 16px 16px;
  background-position: 0 0, 8px 8px;
}

.file-filters,
.file-pages {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 8px;
}

.file-pages {
  justify-content: center;
}

.file-filter {
  border: 1px solid rgba(148, 163, 184, 0.8);
  background: transparent;
  border-radius: 999px;
  padding: 4px 10px;
  cursor: pointer;
}

.file-filter.active {
  background: #0f172a;
  color: #f8fafc;
  border-color: #e2e8f0;
}

.batch-upload {
  position: relative;
  margin-top: 8px;
}

.batch-file {
  position: absolute;
  width: 1px;
  height: 1px;
  opacity: 0;
}

.file-select-bar {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: center;
  margin-top: 8px;
}

.file-card.selected {
  outline: 2px solid #2563eb;
  border-radius: 6px;
}

.file-check {
  display: inline-flex;
  align-items: center;
  margin-right: 6px;
}
</style>
