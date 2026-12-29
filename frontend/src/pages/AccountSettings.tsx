import { useCallback, useEffect, useRef, useState, type ChangeEvent } from 'react'
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Alert, App, Button, Form, Input, type InputRef } from 'antd'
import {
  ArrowLeftOutlined,
  GithubOutlined,
  ReloadOutlined,
  SafetyOutlined,
  UploadOutlined,
  UserOutlined,
} from '@ant-design/icons'
import {
  authorizeGitHubBind,
  changePassword,
  deleteMyAvatar,
  getGitHubOAuthStatus,
  unbindGitHubAccount,
  updateMyProfile,
  type UserAvatarResponse,
  type UserResponse,
} from '../services/auth'
import { useCurrentUser } from '../hooks/useCurrentUser'
import { usePermissions } from '../hooks/usePermissions'
import { canVisit, firstAllowedPage } from '../utils/routeAccess'
import { preloadRoute } from '../utils/routePreload'
import { responseErrorText } from '../utils/requestError'
import AvatarCropModal from '../components/AvatarCropModal'
import UserAvatar from '../components/UserAvatar'
import { validateAvatarSourceFile } from '../components/avatarCropUtils'
import {
  ACCOUNT_SETTINGS_RETURN_STORAGE_KEY,
  buildProfileUpdatePayload,
  getAvatarResetLabel,
  getAvatarSourceMeta,
  getProfileRoleLabel,
  hasProfileFieldChanges,
  parseAccountSettingsTab,
  resolveUserAvatarUrl,
  sanitizeAccountReturnPath,
  validateProfileEmail,
  validateProfilePhone,
  type AccountSettingsTab,
} from '../components/userAvatarHelpers'
import './AccountSettings.css'

interface ProfileFormValues {
  email: string
  phone: string
}

interface PasswordFormValues {
  old_password?: string
  new_password: string
  confirm_password: string
}

const ACCEPTED_AVATAR_TYPES = 'image/png,image/jpeg,image/gif,image/webp'

const ROLE_PILL_MODIFIER: Record<string, string> = {
  super_admin: 'super_admin',
  admin: 'admin',
  user: 'user',
}

function readStoredReturnPath(): string | null {
  try {
    return sanitizeAccountReturnPath(
      window.sessionStorage.getItem(ACCOUNT_SETTINGS_RETURN_STORAGE_KEY),
    )
  } catch {
    return null
  }
}

function AccountSettings() {
  const { message, modal } = App.useApp()
  const queryClient = useQueryClient()
  const location = useLocation()
  const navigate = useNavigate()
  const can = usePermissions()
  const [searchParams, setSearchParams] = useSearchParams()
  const activeTab = parseAccountSettingsTab(searchParams.get('tab'))
  const stateFrom = sanitizeAccountReturnPath(
    (location.state as { from?: unknown } | null)?.from,
  )

  const { data: currentUser } = useCurrentUser()
  const { data: githubOAuthStatus } = useQuery({
    queryKey: ['github-oauth-status'],
    queryFn: getGitHubOAuthStatus,
    staleTime: 5 * 60 * 1000,
    retry: false,
  })
  const githubOAuthEnabled = Boolean(githubOAuthStatus?.enabled)

  const [profileForm] = Form.useForm<ProfileFormValues>()
  const [passwordForm] = Form.useForm<PasswordFormValues>()

  const fileInputRef = useRef<HTMLInputElement>(null)
  const cropImageUrlRef = useRef<string | null>(null)
  const passwordCardRef = useRef<HTMLElement>(null)
  const newPasswordInputRef = useRef<InputRef>(null)
  const initializedUserIdRef = useRef<number | null>(null)

  const [cropImageUrl, setCropImageUrl] = useState<string | null>(null)
  const [avatarError, setAvatarError] = useState<string | null>(null)
  const [resettingAvatar, setResettingAvatar] = useState(false)

  const [profileDirty, setProfileDirty] = useState(false)
  const [savingProfile, setSavingProfile] = useState(false)

  const [savingPassword, setSavingPassword] = useState(false)
  const [bindingGitHub, setBindingGitHub] = useState(false)
  const [unbindingGitHub, setUnbindingGitHub] = useState(false)

  const hasPassword = currentUser?.has_password !== false
  const hasGithubBound = Boolean(currentUser?.github_login || currentUser?.github_avatar_url)
  const isCustomAvatar = currentUser?.avatar_source === 'custom'

  const closeCropModal = useCallback(() => {
    if (cropImageUrlRef.current) {
      URL.revokeObjectURL(cropImageUrlRef.current)
      cropImageUrlRef.current = null
    }
    setCropImageUrl(null)
  }, [])

  useEffect(() => {
    return () => {
      if (cropImageUrlRef.current) {
        URL.revokeObjectURL(cropImageUrlRef.current)
        cropImageUrlRef.current = null
      }
    }
  }, [])

  // Sync profile form on initial user load or account switch without wiping unsaved edits on avatar changes.
  useEffect(() => {
    if (!currentUser) return
    if (initializedUserIdRef.current !== currentUser.id) {
      initializedUserIdRef.current = currentUser.id
      profileForm.setFieldsValue({
        email: currentUser.email ?? '',
        phone: currentUser.phone ?? '',
      })
      setProfileDirty(false)
    }
  }, [currentUser, profileForm])

  useEffect(() => {
    if (!stateFrom) return
    try {
      window.sessionStorage.setItem(ACCOUNT_SETTINGS_RETURN_STORAGE_KEY, stateFrom)
    } catch {
      // ignore storage access errors
    }
  }, [stateFrom])

  const resolveReturnTarget = useCallback(() => {
    const candidate = stateFrom ?? readStoredReturnPath()
    if (candidate && canVisit(candidate, can)) {
      return candidate
    }
    return firstAllowedPage(can) || '/'
  }, [can, stateFrom])

  const handlePreloadReturn = useCallback(() => {
    preloadRoute(resolveReturnTarget())
  }, [resolveReturnTarget])

  const handleBack = useCallback(() => {
    const target = resolveReturnTarget()
    try {
      window.sessionStorage.removeItem(ACCOUNT_SETTINGS_RETURN_STORAGE_KEY)
    } catch {
      // ignore storage access errors
    }
    preloadRoute(target)
    navigate(target)
  }, [navigate, resolveReturnTarget])

  const handleSelectTab = useCallback(
    (tab: AccountSettingsTab) => {
      if (tab === activeTab) return
      const next = new URLSearchParams(searchParams)
      if (tab === 'profile') {
        next.delete('tab')
      } else {
        next.set('tab', tab)
      }
      setSearchParams(next, { replace: true, state: location.state })
    },
    [activeTab, location.state, searchParams, setSearchParams],
  )

  const applyAvatarCacheUpdate = useCallback(
    (updated: UserAvatarResponse) => {
      queryClient.setQueryData<UserResponse>(['current-user'], (prev) =>
        prev
          ? {
              ...prev,
              avatar_url: updated.avatar_url,
              avatar_source: updated.avatar_source,
              github_avatar_url: updated.github_avatar_url,
            }
          : prev,
      )
    },
    [queryClient],
  )

  const invalidateUserCaches = useCallback(async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['current-user'] }),
      queryClient.invalidateQueries({ queryKey: ['users'] }),
    ])
  }, [queryClient])

  const handleFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return

    const result = validateAvatarSourceFile(file)
    if (!result.valid) {
      const errorText = result.error || '请选择有效的图片文件'
      setAvatarError(errorText)
      message.warning(errorText)
      return
    }

    const nextObjectUrl = URL.createObjectURL(file)
    if (cropImageUrlRef.current) {
      URL.revokeObjectURL(cropImageUrlRef.current)
    }
    cropImageUrlRef.current = nextObjectUrl
    setAvatarError(null)
    setCropImageUrl(nextObjectUrl)
  }

  const handleAvatarUploaded = useCallback(
    async (updated: UserAvatarResponse) => {
      applyAvatarCacheUpdate(updated)
      closeCropModal()
      await invalidateUserCaches()
      message.success('头像已更新')
    },
    [applyAvatarCacheUpdate, closeCropModal, invalidateUserCaches, message],
  )

  const handleResetAvatar = async () => {
    if (!isCustomAvatar || resettingAvatar) return
    setResettingAvatar(true)
    try {
      const updated = await deleteMyAvatar()
      applyAvatarCacheUpdate(updated)
      await invalidateUserCaches()
      message.success(hasGithubBound ? '已恢复使用 GitHub 头像' : '已恢复默认头像')
    } catch (error) {
      message.error(responseErrorText(error) || '恢复头像失败，请稍后重试')
    } finally {
      setResettingAvatar(false)
    }
  }

  const handleResetProfileForm = () => {
    profileForm.setFieldsValue({
      email: currentUser?.email ?? '',
      phone: currentUser?.phone ?? '',
    })
    setProfileDirty(false)
  }

  const handleSaveProfile = async (values: ProfileFormValues) => {
    if (savingProfile) return
    if (!hasProfileFieldChanges(currentUser, values)) {
      setProfileDirty(false)
      return
    }
    setSavingProfile(true)
    try {
      const updated = await updateMyProfile(buildProfileUpdatePayload(values))
      queryClient.setQueryData<UserResponse>(['current-user'], updated)
      profileForm.setFieldsValue({
        email: updated.email ?? '',
        phone: updated.phone ?? '',
      })
      setProfileDirty(false)
      await invalidateUserCaches()
      message.success('个人资料已更新')
    } catch (error) {
      message.error(responseErrorText(error) || '保存个人资料失败，请稍后重试')
    } finally {
      setSavingProfile(false)
    }
  }

  const handleSavePassword = async (values: PasswordFormValues) => {
    if (savingPassword) return
    if (values.new_password !== values.confirm_password) {
      message.error('两次输入的新密码不一致')
      return
    }

    setSavingPassword(true)
    try {
      await changePassword({
        ...(hasPassword ? { old_password: values.old_password } : {}),
        new_password: values.new_password,
      })
      message.success(hasPassword ? '密码已成功修改' : '本地密码已设置')
      passwordForm.resetFields()
      await queryClient.invalidateQueries({ queryKey: ['current-user'] })
    } catch (error) {
      message.error(responseErrorText(error) || (hasPassword ? '修改密码失败' : '设置密码失败'))
    } finally {
      setSavingPassword(false)
    }
  }

  const handleBindGitHub = async () => {
    if (bindingGitHub) return
    setBindingGitHub(true)
    try {
      const redirectUri = `${window.location.origin}/auth/github/callback`
      const { authorize_url } = await authorizeGitHubBind({
        redirect_uri: redirectUri,
        next_path: '/account/settings?tab=security',
      })
      window.location.assign(authorize_url)
    } catch (error) {
      message.error(responseErrorText(error) || '发起 GitHub 绑定失败')
      setBindingGitHub(false)
    }
  }

  const handleUnbindGitHub = () => {
    if (unbindingGitHub) return
    const ghLogin = currentUser?.github_login
    if (currentUser?.has_password === false) {
      message.warning('当前账号尚未设置本地密码，请先在上方设置本地密码后再解绑 GitHub')
      passwordCardRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' })
      window.setTimeout(() => newPasswordInputRef.current?.focus(), 200)
      return
    }
    modal.confirm({
      title: `解绑 GitHub 账号${ghLogin ? ` @${ghLogin}` : ''}？`,
      content: '解绑后将无法再通过该 GitHub 账号快捷登录，可随时重新绑定。',
      okText: '确认解绑',
      okButtonProps: { danger: true },
      cancelText: '取消',
      onOk: async () => {
        setUnbindingGitHub(true)
        try {
          await unbindGitHubAccount()
          await invalidateUserCaches()
          message.success('已成功解绑 GitHub 账号')
        } catch (error) {
          message.error(responseErrorText(error) || '解绑 GitHub 失败')
        } finally {
          setUnbindingGitHub(false)
        }
      },
    })
  }

  const currentAvatarUrl = resolveUserAvatarUrl(currentUser)
  const sourceMeta = getAvatarSourceMeta(
    currentUser?.avatar_source,
    Boolean(currentUser?.github_avatar_url),
  )
  const sourceBadgeClass =
    sourceMeta.source === 'custom'
      ? 'acct-badge acct-badge--brand'
      : sourceMeta.source === 'github'
        ? 'acct-badge acct-badge--merged'
        : 'acct-badge'
  const roleModifier = ROLE_PILL_MODIFIER[currentUser?.role || 'user'] || 'user'
  const resetLabel = getAvatarResetLabel(hasGithubBound)

  return (
    <div className="acct-page">
      <div className="acct-topbar">
        <Button
          type="text"
          icon={<ArrowLeftOutlined />}
          className="acct-back-button"
          onMouseEnter={handlePreloadReturn}
          onFocus={handlePreloadReturn}
          onClick={handleBack}
        >
          返回
        </Button>
      </div>
      <div className="acct-shell">
        <aside className="acct-rail" aria-label="个人设置导航">
          <div className="acct-identity-card">
            <div className="acct-identity-top">
              <UserAvatar
                size={56}
                username={currentUser?.username}
                avatarUrl={currentAvatarUrl}
                className="acct-rail-avatar"
              />
              <div className="acct-identity-copy">
                <span className="acct-identity-name" title={currentUser?.username || undefined}>
                  {currentUser?.username || '用户'}
                </span>
                <span className={`acct-role-pill acct-role-pill--${roleModifier}`}>
                  {getProfileRoleLabel(currentUser?.role)}
                </span>
              </div>
            </div>

            {currentUser?.github_login && (
              <div className="acct-identity-github">
                <GithubOutlined aria-hidden />
                <span title={`@${currentUser.github_login}`}>@{currentUser.github_login}</span>
              </div>
            )}
          </div>

          <nav className="acct-nav" aria-label="设置分类">
            <button
              type="button"
              className={activeTab === 'profile' ? 'acct-nav-item is-active' : 'acct-nav-item'}
              aria-current={activeTab === 'profile' ? 'page' : undefined}
              onClick={() => handleSelectTab('profile')}
            >
              <span className="acct-nav-item__icon" aria-hidden>
                <UserOutlined />
              </span>
              <span>基本资料</span>
            </button>

            <button
              type="button"
              className={activeTab === 'security' ? 'acct-nav-item is-active' : 'acct-nav-item'}
              aria-current={activeTab === 'security' ? 'page' : undefined}
              onClick={() => handleSelectTab('security')}
            >
              <span className="acct-nav-item__icon" aria-hidden>
                <SafetyOutlined />
              </span>
              <span>账号与安全</span>
            </button>
          </nav>
        </aside>

        <main className="acct-main">
          {activeTab === 'profile' ? (
            <>
              <section className="acct-card" aria-labelledby="acct-avatar-heading">
                <div className="acct-card-header">
                  <h2 id="acct-avatar-heading" className="acct-card-header__title">
                    头像设置
                  </h2>
                  <span className={sourceBadgeClass}>{sourceMeta.label}</span>
                </div>

                <div className="acct-card-body">
                  <div className="acct-avatar-row">
                    <UserAvatar
                      size={80}
                      username={currentUser?.username}
                      avatarUrl={currentAvatarUrl}
                      className="acct-avatar-preview"
                    />
                    <div className="acct-avatar-controls">
                      <div className="acct-avatar-file-line">
                        <span>支持 PNG、JPG、GIF、WebP，不超过 10 MB</span>
                      </div>

                      <div className="acct-avatar-actions">
                        <input
                          ref={fileInputRef}
                          type="file"
                          accept={ACCEPTED_AVATAR_TYPES}
                          className="acct-file-input"
                          onChange={handleFileChange}
                          aria-label="选择头像图片"
                        />
                        <Button
                          icon={<UploadOutlined />}
                          disabled={resettingAvatar}
                          onClick={() => fileInputRef.current?.click()}
                        >
                          选择图片
                        </Button>
                        {isCustomAvatar && (
                          <Button
                            icon={<ReloadOutlined />}
                            loading={resettingAvatar}
                            onClick={() => void handleResetAvatar()}
                          >
                            {resetLabel}
                          </Button>
                        )}
                      </div>
                    </div>
                  </div>

                  {avatarError && (
                    <Alert type="warning" showIcon message={avatarError} />
                  )}
                </div>
              </section>

              <section className="acct-card" aria-labelledby="acct-profile-heading">
                <div className="acct-card-header">
                  <h2 id="acct-profile-heading" className="acct-card-header__title">
                    个人信息
                  </h2>
                </div>

                <div className="acct-card-body">
                  <Form<ProfileFormValues>
                    form={profileForm}
                    layout="vertical"
                    autoComplete="off"
                    requiredMark={false}
                    className="acct-profile-form"
                    initialValues={{
                      email: currentUser?.email ?? '',
                      phone: currentUser?.phone ?? '',
                    }}
                    onFinish={(values) => void handleSaveProfile(values)}
                    onValuesChange={(_changed, allValues) => {
                      setProfileDirty(hasProfileFieldChanges(currentUser, allValues))
                    }}
                  >
                    <div className="acct-form-grid">
                      <Form.Item label="用户名">
                        <Input value={currentUser?.username ?? ''} disabled />
                      </Form.Item>

                      <Form.Item label="账号角色">
                        <Input value={getProfileRoleLabel(currentUser?.role)} disabled />
                      </Form.Item>

                      <Form.Item<ProfileFormValues>
                        label="邮箱"
                        name="email"
                        rules={[
                          {
                            validator: (_, value: string | undefined) => {
                              const err = validateProfileEmail(value)
                              return err ? Promise.reject(new Error(err)) : Promise.resolve()
                            },
                          },
                        ]}
                      >
                        <Input
                          type="email"
                          placeholder="请输入邮箱"
                          autoComplete="email"
                          autoCapitalize="none"
                          spellCheck={false}
                          allowClear
                          disabled={savingProfile}
                        />
                      </Form.Item>

                      <Form.Item<ProfileFormValues>
                        label="手机号"
                        name="phone"
                        rules={[
                          {
                            validator: (_, value: string | undefined) => {
                              const err = validateProfilePhone(value)
                              return err ? Promise.reject(new Error(err)) : Promise.resolve()
                            },
                          },
                        ]}
                      >
                        <Input
                          placeholder="请输入手机号"
                          autoComplete="tel"
                          allowClear
                          disabled={savingProfile}
                        />
                      </Form.Item>
                    </div>
                  </Form>
                </div>

                <div className="acct-card-footer">
                  {profileDirty && <span className="acct-card-footer__dirty">有未保存的更改</span>}
                  <div className="acct-card-footer__actions">
                    {profileDirty && (
                      <Button disabled={savingProfile} onClick={handleResetProfileForm}>
                        重置
                      </Button>
                    )}
                    <Button
                      type="primary"
                      loading={savingProfile}
                      disabled={!profileDirty || savingProfile}
                      onClick={() => profileForm.submit()}
                    >
                      保存修改
                    </Button>
                  </div>
                </div>
              </section>
            </>
          ) : (
            <>
              <section
                ref={passwordCardRef}
                className="acct-card"
                aria-labelledby="acct-password-heading"
              >
                <div className="acct-card-header">
                  <h2 id="acct-password-heading" className="acct-card-header__title">
                    {hasPassword ? '登录密码' : '设置本地密码'}
                  </h2>
                  <span
                    className={
                      hasPassword
                        ? 'acct-badge acct-badge--success'
                        : 'acct-badge acct-badge--warning'
                    }
                  >
                    {hasPassword ? '已设置' : '未设置'}
                  </span>
                </div>

                <div className="acct-card-body">
                  {!hasPassword && (
                    <Alert
                      type="info"
                      showIcon
                      className="acct-inline-alert"
                      message="尚未设置本地密码，设置后可使用密码登录并解绑 GitHub"
                    />
                  )}

                  <Form<PasswordFormValues>
                    form={passwordForm}
                    layout="vertical"
                    autoComplete="off"
                    requiredMark={false}
                    className="acct-password-form"
                    onFinish={(values) => void handleSavePassword(values)}
                  >
                    {hasPassword && (
                      <Form.Item<PasswordFormValues>
                        label="当前密码"
                        name="old_password"
                        rules={[{ required: true, message: '请输入当前密码' }]}
                      >
                        <Input.Password
                          placeholder="请输入当前密码"
                          autoComplete="current-password"
                          disabled={savingPassword}
                        />
                      </Form.Item>
                    )}

                    <Form.Item<PasswordFormValues>
                      label="新密码"
                      name="new_password"
                      dependencies={hasPassword ? ['old_password'] : undefined}
                      rules={[
                        { required: true, message: '请输入新密码' },
                        { min: 6, message: '密码长度至少为 6 位' },
                        ...(hasPassword
                          ? [
                              ({ getFieldValue }: { getFieldValue: (name: string) => unknown }) => ({
                                validator(_: unknown, value: string | undefined) {
                                  const oldPassword = getFieldValue('old_password')
                                  if (value && oldPassword && value === oldPassword) {
                                    return Promise.reject(new Error('新密码不能与当前密码相同'))
                                  }
                                  return Promise.resolve()
                                },
                              }),
                            ]
                          : []),
                      ]}
                    >
                      <Input.Password
                        ref={newPasswordInputRef}
                        placeholder="至少 6 位"
                        autoComplete="new-password"
                        disabled={savingPassword}
                      />
                    </Form.Item>

                    <Form.Item<PasswordFormValues>
                      label="确认新密码"
                      name="confirm_password"
                      dependencies={['new_password']}
                      rules={[
                        { required: true, message: '请再次输入新密码' },
                        ({ getFieldValue }) => ({
                          validator(_, value) {
                            if (!value || getFieldValue('new_password') === value) {
                              return Promise.resolve()
                            }
                            return Promise.reject(new Error('两次输入的新密码不一致'))
                          },
                        }),
                      ]}
                    >
                      <Input.Password
                        placeholder="再次输入新密码"
                        autoComplete="new-password"
                        disabled={savingPassword}
                      />
                    </Form.Item>
                  </Form>
                </div>

                <div className="acct-card-footer">
                  <div className="acct-card-footer__actions">
                    <Button
                      type="primary"
                      loading={savingPassword}
                      onClick={() => passwordForm.submit()}
                    >
                      {hasPassword ? '修改密码' : '设置本地密码'}
                    </Button>
                  </div>
                </div>
              </section>

              <section className="acct-card" aria-labelledby="acct-oauth-heading">
                <div className="acct-card-header">
                  <h2 id="acct-oauth-heading" className="acct-card-header__title">
                    第三方账号绑定
                  </h2>
                </div>

                <div className="acct-card-body">
                  <div className="acct-oauth-row">
                    <div className="acct-oauth-left">
                      {currentUser?.github_login && currentUser.github_avatar_url ? (
                        <UserAvatar
                          size={40}
                          username={currentUser.github_login}
                          avatarUrl={currentUser.github_avatar_url}
                          className="acct-oauth-avatar"
                        />
                      ) : (
                        <span className="acct-oauth-icon-wrap" aria-hidden>
                          <GithubOutlined />
                        </span>
                      )}

                      <div className="acct-oauth-copy">
                        <div className="acct-oauth-title-row">
                          <span className="acct-oauth-name">GitHub</span>
                          <span
                            className={
                              currentUser?.github_login
                                ? 'acct-badge acct-badge--success'
                                : 'acct-badge'
                            }
                          >
                            {currentUser?.github_login ? '已绑定' : '未绑定'}
                          </span>
                        </div>
                        {currentUser?.github_login && (
                          <span className="acct-oauth-handle">@{currentUser.github_login}</span>
                        )}
                      </div>
                    </div>

                    {currentUser?.github_login ? (
                      <Button
                        danger
                        loading={unbindingGitHub}
                        onClick={handleUnbindGitHub}
                      >
                        解绑 GitHub
                      </Button>
                    ) : githubOAuthEnabled ? (
                      <Button
                        icon={<GithubOutlined />}
                        loading={bindingGitHub}
                        onClick={() => void handleBindGitHub()}
                      >
                        绑定 GitHub 账号
                      </Button>
                    ) : (
                      <Button icon={<GithubOutlined />} disabled>
                        未启用
                      </Button>
                    )}
                  </div>
                </div>
              </section>
            </>
          )}
        </main>
      </div>

      {cropImageUrl && (
        <AvatarCropModal
          open
          imageUrl={cropImageUrl}
          onCancel={closeCropModal}
          onUploaded={handleAvatarUploaded}
        />
      )}
    </div>
  )
}

export default AccountSettings
