import { defineLocale } from '@/utils/i18n/defineLocale';

export default defineLocale('auth.password', {
  'zh-CN': {
    menu: '修改密码',
    title: '修改密码',
    current: '当前密码',
    currentPlaceholder: '当前密码',
    currentRequired: '请输入当前密码',
    new: '新密码',
    newPlaceholder: '至少 8 位',
    newRequired: '请输入新密码',
    confirm: '确认新密码',
    confirmPlaceholder: '再次输入',
    confirmRequired: '请再次输入新密码',
    success: '密码修改成功',
  },
  'en-US': {
    menu: 'Change Password',
    title: 'Change Password',
    current: 'Current Password',
    currentPlaceholder: 'Current password',
    currentRequired: 'Please enter your current password',
    new: 'New Password',
    newPlaceholder: 'At least 8 characters',
    newRequired: 'Please enter a new password',
    confirm: 'Confirm New Password',
    confirmPlaceholder: 'Confirm password',
    confirmRequired: 'Please confirm your new password',
    success: 'Password updated',
  },
});
