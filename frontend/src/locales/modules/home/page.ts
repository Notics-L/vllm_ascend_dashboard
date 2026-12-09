import { defineLocale } from '@/utils/i18n/defineLocale';

export default defineLocale('home', {
  'zh-CN': {
    currentUser: '当前用户',
    role: '角色',
    empty: '看板功能待规划，基础框架已就绪',
  },
  'en-US': {
    currentUser: 'Current User',
    role: 'Role',
    empty: 'Dashboard modules coming soon. Core platform is ready.',
  },
});
