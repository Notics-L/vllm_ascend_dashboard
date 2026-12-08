import type { ProLayoutProps } from '@ant-design/pro-components';

/**
 * @name 全局布局默认配置
 */
const Settings: ProLayoutProps & {
  logo?: string;
  colorPrimary?: string;
} = {
  navTheme: 'light',
  colorPrimary: '#1677ff',
  layout: 'mix',
  contentWidth: 'Fluid',
  fixedHeader: false,
  fixSiderbar: true,
  colorWeak: false,
  splitMenus: true,
  footerRender: false,
  title: 'vLLM Ascend',
  logo: '/logo.svg',
  iconfontUrl: '',
  token: {},
};

export default Settings;
