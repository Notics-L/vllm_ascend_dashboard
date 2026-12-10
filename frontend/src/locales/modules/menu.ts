import { defineLocale } from '@/utils/i18n/defineLocale';

export default defineLocale('menu', {
  'zh-CN': {
    home: '首页',
    login: '登录',
    register: '注册',
    system: '系统管理',
    'system.users': '用户管理',
    'system.auth': '认证设置',
    'system.config': '系统配置',
  },
  'en-US': {
    home: 'Home',
    login: 'Login',
    register: 'Register',
    system: 'System',
    'system.users': 'User Management',
    'system.auth': 'Auth Settings',
    'system.config': 'System Config',
  },
});
