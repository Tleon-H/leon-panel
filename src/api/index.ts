import { post } from '@/utils/request'
import { type LogoutTokenResult, classifyLogoutTokenResponse } from '@/utils/auth/sessionStorage'

// 登录相关

export function login<T>(data: Login.LoginReqest) {
  return post<T>({
    url: '/login',
    data,
  })
}

export function logout<T>() {
  return post<T>({
    url: '/logout',
  })
}

export async function logoutToken(token: string): Promise<LogoutTokenResult> {
  try {
    const response = await fetch(`${import.meta.env.VITE_GLOB_API_URL}/logout`, {
      method: 'POST',
      headers: { token },
    })
    const body = await response.json().catch(() => null) as { code?: unknown; msg?: unknown } | null
    return classifyLogoutTokenResponse({
      ok: response.ok,
      code: body?.code,
      msg: body?.msg,
    })
  }
  catch {
    return { revoked: false }
  }
}

export function UserUpdateInfo<T>(headImage: string, name: string) {
  return post<T>({
    url: '/user/updateInfo',
    data: { headImage, name },
  })
}

export function AdminSystemSettingGetEmail<T>() {
  return post<T>({
    url: '/admin/systemSetting/getEmail',
  })
}

export function AdminSystemSettingGetWebsiteSetting<T>() {
  return post<T>({
    url: '/admin/systemSetting/getApplicationSetting',
  })
}

export function adminSystemSettingRoleManageGetSystemList<T>(data: Common.ListRequest) {
  return post<T>({
    url: '/admin/roleManage/getSystemList',
    data,
  })
}

export function adminSystemSettingRoleManageGetInfo<T>(aiRoleId: number) {
  return post<T>({
    url: '/admin/roleManage/getInfo',
    data: { aiRoleId },
  })
}

export function adminSystemSettingRoleManageDeletes<T>(aiRoleIds: number[]) {
  return post<T>({
    url: '/admin/roleManage/deletes',
    data: { aiRoleIds },
  })
}
