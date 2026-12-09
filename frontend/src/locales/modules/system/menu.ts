import { defineLocale } from "@/utils/i18n/defineLocale";

const messages = {
  "zh-CN": {
    "menu.system": "系统管理",
    "menu.system.users": "用户管理",
    "menu.system.auth": "认证设置",
  },
  "en-US": {
    "menu.system": "System",
    "menu.system.users": "User Management",
    "menu.system.auth": "Auth Settings",
  },
};

export const locale = defineLocale(messages);
