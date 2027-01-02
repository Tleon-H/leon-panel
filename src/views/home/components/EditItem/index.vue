<script setup lang="ts">
import { computed, defineEmits, defineProps, ref, watch } from 'vue'
import type { FormInst, FormRules } from 'naive-ui'
import { NButton, NForm, NFormItem, NGrid, NGridItem, NInput, NInputGroup, NModal, NSelect, useMessage } from 'naive-ui'
import IconEditor from './IconEditor.vue'
import SiteIconPicker from './SiteIconPicker.vue'
import { edit } from '@/api/panel/itemIcon'
import { getList as getGroupList } from '@/api/panel/itemIconGroup'
import { t } from '@/locales'

interface Props {
  visible: boolean
  itemInfo: Panel.Info | null
  itemGroupId?: number
  draftMode?: boolean
  draftGroups?: Array<{ label: string; value: number }>
}

const props = defineProps<Props>()
const emit = defineEmits<Emit>()
const ms = useMessage()
const submitLoading = ref(false)
const getIconLoading = ref([false, false])
const pickerVisible = ref(false)
const pickerTargetUrl = ref('')
const iconEditorRef = ref<InstanceType<typeof IconEditor> | null>(null)
const siteIconPickerRef = ref<InstanceType<typeof SiteIconPicker> | null>(null)
const itemIconGroupOptions = ref<{
  label: string
  value: number
}[]>([])

const restoreDefault: Panel.Info = {
  icon: null,
  title: '',
  url: '',
  lanUrl: '',
  description: '',
  openMethod: 2,
}

interface Emit {
  (e: 'update:visible', visible: boolean): void
  (e: 'done', item: Panel.Info): void// 创建完成
  (e: 'draftSave', item: Panel.Info): void
}

const model = ref<Panel.Info>(props.itemInfo ? { ...props.itemInfo } : { ...restoreDefault })
const formRef = ref<FormInst | null>(null)

const rules: FormRules = {
  title: {
    required: true,
    trigger: 'blur',
    message: t('form.required'),
  },
  url: {
    required: true,
    trigger: 'blur',
    type: 'string',
    message: t('form.required'),
  },
  // itemIconGroupId: {
  //   required: true,
  //   trigger: ['blur', 'change'],
  //   message: t('form.required'),
  // },
}

const options = [
  {
    default: true,
    label: t('iconItem.currentPageOpen'),
    value: 1,
  },
  {
    label: t('iconItem.newWindowOpen'),
    value: 2,
  },
  {
    label: t('iconItem.currentPageLayerOpen'),
    value: 3,
  },
]

// 更新值父组件传来的值
const show = computed({
  get: () => props.visible,
  set: (visible: boolean) => {
    emit('update:visible', visible)
  },
})

async function editApi() {
  if (props.draftMode) {
    const draftCopy = JSON.parse(JSON.stringify(model.value)) as Panel.Info
    show.value = false
    model.value = { ...restoreDefault }
    emit('draftSave', draftCopy)
    return
  }

  submitLoading.value = true
  try {
    const { code, data, msg } = await edit<Panel.ItemInfo>(model.value)
    if (code === 0) {
      show.value = false
      model.value = { ...restoreDefault }

      emit('done', data)
    }
    else {
      ms.error(`${t('common.saveFail')}:${msg}`)
    }
  }
  catch (error) {
    ms.error(t('common.saveFail'))
  }
  submitLoading.value = false
}

const handleValidateButtonClick = (e: MouseEvent) => {
  e.preventDefault()
  formRef.value?.validate((errors) => {
    if (!errors)
      editApi()
  })
}

async function getIconByUrl(url: string, loadingIndex: number) {
  const trimmed = (url || '').trim()
  if (!trimmed)
    return
  pickerTargetUrl.value = trimmed
  pickerVisible.value = true
  getIconLoading.value[loadingIndex] = true
  try {
    await siteIconPickerRef.value?.discover(trimmed)
  }
  finally {
    getIconLoading.value[loadingIndex] = false
  }
}

function applySavedIconUrl(iconUrl: string) {
  model.value.icon = {
    ...(model.value.icon || {}),
    itemType: 2,
    src: iconUrl,
  }
  pickerVisible.value = false
}

function handleOpenHdLibraryFromPicker(initialQuery: string) {
  pickerVisible.value = false
  iconEditorRef.value?.openHdLibrary(initialQuery)
}

watch(() => props.visible, (newValue) => {
  if (newValue === true) {
    pickerVisible.value = false
    pickerTargetUrl.value = ''
    model.value = props.itemInfo ? JSON.parse(JSON.stringify(props.itemInfo)) : { ...restoreDefault }
    if (props.itemGroupId)
      model.value.itemIconGroupId = props.itemGroupId
    getGroupListOptions()
  }
}, { immediate: true })

function getGroupListOptions() {
  if (props.draftMode && Array.isArray(props.draftGroups)) {
    itemIconGroupOptions.value = props.draftGroups.map(g => ({
      label: g.label,
      value: g.value,
    }))
    if (!model.value.itemIconGroupId && itemIconGroupOptions.value.length > 0) {
      model.value.itemIconGroupId = itemIconGroupOptions.value[0].value
      restoreDefault.itemIconGroupId = itemIconGroupOptions.value[0].value
    }
    return
  }

  getGroupList<Common.ListResponse<Panel.ItemIconGroup[]>>().then(({ data, code, msg }) => {
    if (code === 0) {
      itemIconGroupOptions.value = []

      for (let i = 0; i < data.list.length; i++) {
        const element = data.list[i]
        if (i === 0 && !model.value.itemIconGroupId) {
          model.value.itemIconGroupId = element.id
          restoreDefault.itemIconGroupId = element.id
        }

        itemIconGroupOptions.value.push({
          value: element.id as number,
          label: element.title as string,
        })
      }
    }
    else {
      ms.error(`${t('iconItem.getGroupFail')}:${msg}`)
    }
  })
}
</script>

<template>
  <NModal v-model:show="show" preset="card" size="small" style="width: min(680px, 95vw);border-radius: 1rem;" :title="itemInfo ? t('iconItem.edit') : t('iconItem.add')">
    <div class="h-[640px] max-h-[78vh] overflow-auto p-[5px]">
      <NForm ref="formRef" :model="model" :rules="rules">
        <NGrid cols="2" :x-gap="10" item-responsive>
          <NGridItem span="2 500:1">
            <NFormItem path="itemIconGroupId" :label="t('iconItem.iconGroup')">
              <NSelect v-model:value="model.itemIconGroupId" :options="itemIconGroupOptions" />
            </NFormItem>
          </NGridItem>
          <NGridItem span="2 500:1">
            <NFormItem path="title" :label="$t('common.title')">
              <NInput v-model:value="model.title" type="text" show-count :maxlength="20" data-testid="edit-item-title-input" />
            </NFormItem>
          </NGridItem>
        </NGrid>

        <NFormItem path="icon" :label="$t('common.icon')">
          <IconEditor
            ref="iconEditorRef"
            v-model:item-icon="model.icon"
            :site-url="model.url || model.lanUrl || ''"
            :site-title="model.title"
          />
        </NFormItem>
        <NFormItem path="url" :label="$t('iconItem.url')">
          <!-- <NSelect :style="{ width: '100px' }" :options="urlProtocolOptions" /> -->
          <div class="w-full">
            <NInputGroup>
              <NInput v-model:value="model.url" type="text" :maxlength="1000" placeholder="http(s)://" data-testid="edit-item-url-input" />
              <NButton :disabled="!model.url" :loading="getIconLoading[0]" data-testid="edit-item-get-icon-btn" @click="getIconByUrl(model.url, 0)">
                {{ $t('iconItem.getIcon') }}
              </NButton>
            </NInputGroup>
            <SiteIconPicker
              ref="siteIconPickerRef"
              v-model:visible="pickerVisible"
              :target-url="pickerTargetUrl || model.url || model.lanUrl || ''"
              :site-title="model.title"
              @select="applySavedIconUrl"
              @open-hd-library="handleOpenHdLibraryFromPicker"
            />
          </div>
        </NFormItem>
        <NFormItem path="lanUrl" :label="$t('iconItem.lanUrl')">
          <NInputGroup>
            <NInput v-model:value="model.lanUrl" type="text" :maxlength="1000" :placeholder="$t('iconItem.lanUrlInputPlaceholder')" data-testid="edit-item-lan-url-input" />
            <NButton :disabled="!model.lanUrl" :loading="getIconLoading[1]" data-testid="edit-item-lan-get-icon-btn" @click="getIconByUrl(model.lanUrl || '', 1)">
              {{ $t('iconItem.getIcon') }}
            </NButton>
          </NInputGroup>
        </NFormItem>
        <NFormItem path="description" :label="$t('common.description')">
          <NInput v-model:value="model.description" type="text" show-count :maxlength="100" />
        </NFormItem>
        <NFormItem path="openMethod" :label="$t('iconItem.openMethod')">
          <NSelect v-model:value="model.openMethod" :options="options" />
        </NFormItem>
      </NForm>
    </div>

    <template #footer>
      <NButton type="success" :loading="submitLoading" style="float: right;" data-testid="edit-item-save-btn" @click="handleValidateButtonClick">
        {{ $t('common.save') }}
      </NButton>
    </template>
  </NModal>
</template>
