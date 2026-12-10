import type { Locale, LocaleMessages } from '@/utils/i18n';
import commonCommon from './common/common';
import commonFeedback from './common/feedback';
import commonSettings from './common/settings';
import menu from './modules/menu';
import home from './modules/home/page';
import login from './modules/auth/login';
import register from './modules/auth/register';
import password from './modules/auth/password';
import exception from './modules/exception/not-found';
import authSettings from './modules/system/auth-settings';
import systemConfig from './modules/system/config';
import usersPage from './modules/system/users/page';
import usersDialogs from './modules/system/users/dialogs';

const bundles = [
  commonCommon,
  commonFeedback,
  commonSettings,
  menu,
  home,
  login,
  register,
  password,
  exception,
  authSettings,
  systemConfig,
  usersPage,
  usersDialogs,
];

export function getLocaleMessages(locale: Locale): LocaleMessages {
  const messages: LocaleMessages = {};
  for (const bundle of bundles) {
    for (const [key, value] of Object.entries(bundle[locale])) {
      if (process.env.NODE_ENV !== 'production' && key in messages) {
        console.warn(`[i18n] duplicate key "${key}" for locale "${locale}"`);
      }
      messages[key] = value;
    }
  }
  return messages;
}
