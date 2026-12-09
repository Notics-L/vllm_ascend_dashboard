import { KeyOutlined, LogoutOutlined, SkinOutlined } from '@ant-design/icons';
import { ModalForm, ProFormText } from '@ant-design/pro-components';
import { history, useModel } from '@umijs/max';
import type { MenuProps } from 'antd';
import { App, Spin } from 'antd';
import { type ReactNode, useState } from 'react';
import { authErrorMessage, changePassword, logout } from '@/services/auth';
import HeaderDropdown from '../HeaderDropdown';
import { createModuleI18n } from '@/utils/i18n';

const i18n = createModuleI18n('auth');

type GlobalHeaderRightProps = {
  children?: ReactNode;
};

export const AvatarDropdown: React.FC<GlobalHeaderRightProps> = ({
  children,
}) => {
  const { initialState, setInitialState } = useModel('@@initialState');
  const { message } = App.useApp();
  const { t } = i18n.useI18n();
  const [passwordModalOpen, setPasswordModalOpen] = useState(false);

  const menuItems: MenuProps['items'] = [
    {
      key: 'change-password',
      icon: <KeyOutlined />,
      label: t('auth.password.menu'),
    },
    {
      key: 'theme',
      icon: <SkinOutlined />,
      label: t('common.themeSettings'),
    },
    {
      type: 'divider' as const,
    },
    {
      key: 'logout',
      icon: <LogoutOutlined />,
      label: t('common.logout'),
    },
  ];

  const onMenuClick: MenuProps['onClick'] = async ({ key }) => {
    if (key === 'change-password') {
      setPasswordModalOpen(true);
      return;
    }
    if (key === 'logout') {
      try {
        await logout();
      } catch (error) {
        message.error(
          authErrorMessage(error) ??
            t('common.logoutFailed'),
        );
        return;
      }
      const { pathname, search, hash } = history.location;
      setInitialState((state) => ({ ...state, currentUser: undefined }));
      history.replace({
        pathname: '/user/login',
        search: new URLSearchParams({
          redirect: pathname + search + hash,
        }).toString(),
      });
      return;
    }
    if (key === 'theme') {
      setInitialState((s) => ({ ...s, settingDrawerOpen: true }));
      return;
    }
    history.push(`/account/${key}`);
  };

  if (!initialState) {
    return <Spin size="small" />;
  }

  const { currentUser } = initialState;

  if (!currentUser) {
    return <Spin size="small" />;
  }

  return (
    <>
      <HeaderDropdown
        placement="bottomRight"
        menu={{
          selectedKeys: [],
          onClick: onMenuClick,
          items: menuItems,
        }}
        arrow
      >
        {children}
      </HeaderDropdown>

      <ModalForm<{
        current_password: string;
        new_password: string;
        confirm_password: string;
      }>
        title={t('auth.password.title')}
        open={passwordModalOpen}
        onOpenChange={setPasswordModalOpen}
        modalProps={{ destroyOnHidden: true }}
        onFinish={async (values) => {
          await changePassword({
            current_password: values.current_password,
            new_password: values.new_password,
          });
          message.success(t('auth.password.success'));
          return true;
        }}
      >
        <ProFormText.Password
          name="current_password"
          label={t('auth.password.current')}
          placeholder={t('auth.password.currentPlaceholder')}
          rules={[
            { required: true, message: t('auth.password.currentRequired') },
          ]}
        />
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
    </>
  );
};
