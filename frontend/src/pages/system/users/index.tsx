import {
  DownOutlined,
  GithubOutlined,
  KeyOutlined,
  PlusOutlined,
} from '@ant-design/icons';
import {
  type ActionType,
  ModalForm,
  PageContainer,
  type ProColumns,
  ProFormSelect,
  ProFormText,
  ProTable,
} from '@ant-design/pro-components';
import { useModel } from '@umijs/max';
import {
  App,
  Button,
  Dropdown,
  Popconfirm,
  Space,
  Switch,
  Tag,
  Tooltip,
} from 'antd';
import dayjs from 'dayjs';
import { useRef, useState } from 'react';
import {
  createUser,
  listUsers,
  resetUserPassword,
  type UserRecord,
  type UserRole,
  updateUser,
} from '@/services/users';
import { createModuleI18n } from '@/utils/i18n';

const i18n = createModuleI18n('system/users');

export default function UserManagementPage() {
  const actionRef = useRef<ActionType>(null);
  const { initialState } = useModel('@@initialState');
  const { message } = App.useApp();
  const { t } = i18n.useI18n();

  const [createOpen, setCreateOpen] = useState(false);
  const [resetTarget, setResetTarget] = useState<UserRecord | null>(null);

  const roleOptions: { label: string; value: UserRole; color: string }[] = [
    { label: t('role.admin'), value: 'admin', color: 'red' },
    { label: t('role.maintainer'), value: 'maintainer', color: 'blue' },
    { label: t('role.user'), value: 'user', color: 'default' },
  ];

  const currentUserId = Number(initialState?.currentUser?.userid);

  const columns: ProColumns<UserRecord>[] = [
    {
      title: t('id'),
      dataIndex: 'id',
      width: 72,
      search: false,
    },
    {
      title: t('username'),
      dataIndex: 'username',
      fieldProps: { placeholder: t('searchPlaceholder') },
      render: (_, record) => (
        <Space size={6}>
          <span>{record.username}</span>
          {record.display_name && record.display_name !== record.username && (
            <span style={{ color: '#8c8c8c' }}>({record.display_name})</span>
          )}
          {record.github_id && (
            <Tag icon={<GithubOutlined />} color="default">
              GitHub
            </Tag>
          )}
        </Space>
      ),
    },
    {
      title: t('email'),
      dataIndex: 'email',
      search: false,
      render: (_, record) => record.email ?? '-',
    },
    {
      title: t('role'),
      dataIndex: 'role',
      valueType: 'select',
      valueEnum: {
        admin: { text: t('role.admin') },
        maintainer: { text: t('role.maintainer') },
        user: { text: t('role.user') },
      },
      render: (_, record) => {
        const isSelf = record.id === currentUserId;
        const roleMeta = roleOptions.find((item) => item.value === record.role);
        if (isSelf) {
          return (
            <Tooltip title={t('cannotModifySelfRole')}>
              <Tag color={roleMeta?.color}>{roleMeta?.label ?? record.role}</Tag>
            </Tooltip>
          );
        }
        return (
          <Dropdown
            trigger={['click']}
            menu={{
              selectedKeys: [record.role],
              items: roleOptions.map((item) => ({
                key: item.value,
                label: (
                  <Tag color={item.color} style={{ marginInlineEnd: 0 }}>
                    {item.label}
                  </Tag>
                ),
              })),
              onClick: async ({ key }) => {
                const nextRole = key as UserRole;
                if (nextRole === record.role) return;
                await updateUser(record.id, { role: nextRole });
                message.success(
                  t('roleUpdated', {
                    username: record.username,
                    role:
                      roleOptions.find((item) => item.value === nextRole)
                        ?.label ?? nextRole,
                  }),
                );
                actionRef.current?.reload();
              },
            }}
          >
            <Tag
              color={roleMeta?.color}
              style={{ cursor: 'pointer', userSelect: 'none' }}
            >
              {roleMeta?.label ?? record.role}
              <DownOutlined style={{ fontSize: 10, marginLeft: 4 }} />
            </Tag>
          </Dropdown>
        );
      },
    },
    {
      title: t('status'),
      dataIndex: 'is_active',
      search: false,
      width: 120,
      render: (_, record) => {
        const isSelf = record.id === currentUserId;
        const switchNode = (
          <Switch
            checked={record.is_active}
            disabled={isSelf}
            checkedChildren={t('status.active')}
            unCheckedChildren={t('status.disabled')}
            onChange={async (checked) => {
              await updateUser(record.id, { is_active: checked });
              message.success(
                t(checked ? 'enabledMsg' : 'disabledMsg', {
                  username: record.username,
                }),
              );
              actionRef.current?.reload();
            }}
          />
        );
        if (isSelf) {
          return (
            <Tooltip title={t('cannotDisableSelf')}>{switchNode}</Tooltip>
          );
        }
        if (record.is_active) {
          return (
            <Popconfirm
              title={t('disableConfirmTitle', {
                username: record.username,
              })}
              description={t('disableConfirmDesc')}
              onConfirm={async () => {
                await updateUser(record.id, { is_active: false });
                message.success(
                  t('disabledMsg', { username: record.username }),
                );
                actionRef.current?.reload();
              }}
            >
              <Switch
                checked={record.is_active}
                checkedChildren={t('status.active')}
                unCheckedChildren={t('status.disabled')}
              />
            </Popconfirm>
          );
        }
        return switchNode;
      },
    },
    {
      title: t('lastLogin'),
      dataIndex: 'last_login_at',
      search: false,
      width: 170,
      render: (_, record) =>
        record.last_login_at
          ? dayjs(record.last_login_at).format('YYYY-MM-DD HH:mm:ss')
          : '-',
    },
    {
      title: t('createdAt'),
      dataIndex: 'created_at',
      search: false,
      width: 170,
      render: (_, record) =>
        dayjs(record.created_at).format('YYYY-MM-DD HH:mm:ss'),
    },
    {
      title: t('actions'),
      valueType: 'option',
      width: 140,
      render: (_, record) => (
        <Space>
          <a onClick={() => setResetTarget(record)}>
            <KeyOutlined /> {t('resetPassword')}
          </a>
        </Space>
      ),
    },
  ];

  return (
    <PageContainer title={false}>
      <ProTable<UserRecord>
        rowKey="id"
        actionRef={actionRef}
        columns={columns}
        pagination={{ defaultPageSize: 20 }}
        toolBarRender={() => [
          <Button
            key="create"
            type="primary"
            icon={<PlusOutlined />}
            onClick={() => setCreateOpen(true)}
          >
            {t('createUser')}
          </Button>,
        ]}
        request={async (params) => {
          const data = await listUsers({
            page: params.current ?? 1,
            page_size: params.pageSize ?? 20,
            keyword: params.username,
            role: params.role as UserRole | undefined,
          });
          return {
            data: data.items,
            total: data.total,
            success: true,
          };
        }}
      />

      <ModalForm<{
        username: string;
        password: string;
        role: UserRole;
        email?: string;
        display_name?: string;
      }>
        title={t('createModalTitle')}
        open={createOpen}
        onOpenChange={setCreateOpen}
        modalProps={{ destroyOnHidden: true }}
        initialValues={{ role: 'user' }}
        onFinish={async (values) => {
          await createUser(values);
          message.success(
            t('createdMsg', { username: values.username }),
          );
          actionRef.current?.reload();
          return true;
        }}
      >
        <ProFormText
          name="username"
          label={t('username')}
          placeholder={t('auth.register.usernamePlaceholder')}
          rules={[
            { required: true, message: t('auth.register.usernameRequired') },
          ]}
        />
        <ProFormText
          name="display_name"
          label={t('displayName')}
          placeholder={t('displayNamePlaceholder')}
        />
        <ProFormText
          name="email"
          label={t('emailOptional')}
          placeholder={t('emailOptionalPlaceholder')}
          rules={[{ type: 'email', message: t('auth.register.emailInvalid') }]}
        />
        <ProFormText.Password
          name="password"
          label={t('initialPassword')}
          placeholder={t('initialPasswordPlaceholder')}
          rules={[
            { required: true, message: t('initialPasswordRequired') },
            { min: 8, message: t('auth.register.passwordMin') },
          ]}
        />
        <ProFormSelect
          name="role"
          label={t('role')}
          options={roleOptions.map((item) => ({
            label: item.label,
            value: item.value,
          }))}
          rules={[{ required: true, message: t('roleRequired') }]}
        />
      </ModalForm>

      <ModalForm<{ new_password: string; confirm_password: string }>
        title={
          resetTarget
            ? t('resetTitle', { username: resetTarget.username })
            : t('resetPassword')
        }
        open={resetTarget !== null}
        onOpenChange={(open) => {
          if (!open) setResetTarget(null);
        }}
        modalProps={{ destroyOnHidden: true }}
        onFinish={async (values) => {
          if (!resetTarget) return false;
          await resetUserPassword(resetTarget.id, values.new_password);
          message.success(
            t('resetDoneMsg', { username: resetTarget.username }),
          );
          setResetTarget(null);
          return true;
        }}
      >
        <ProFormText.Password
          name="new_password"
          label={t('auth.password.new')}
          placeholder={t('auth.password.newPlaceholder')}
          rules={[
            { required: true, message: t('auth.password.newRequired') },
            { min: 8, message: t('auth.register.passwordMin') },
          ]}
        />
        <ProFormText.Password
          name="confirm_password"
          label={t('auth.password.confirm')}
          placeholder={t('auth.password.confirmPlaceholder')}
          dependencies={['new_password']}
          rules={[
            { required: true, message: t('auth.password.confirmRequired') },
            ({ getFieldValue }) => ({
              validator(_, value) {
                if (!value || getFieldValue('new_password') === value) {
                  return Promise.resolve();
                }
                return Promise.reject(
                  new Error(t('auth.register.passwordMismatch')),
                );
              },
            }),
          ]}
        />
      </ModalForm>
    </PageContainer>
  );
}
