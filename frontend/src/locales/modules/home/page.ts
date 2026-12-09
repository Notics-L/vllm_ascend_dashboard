import { defineLocale } from "@/utils/i18n/defineLocale";

const messages = {
  "zh-CN": {
    "menu.home": "首页",
    "currentUser": "当前用户",
    "role": "角色",
    "empty": "看板功能待规划，基础框架已就绪",
  },
  "en-US": {
    "menu.home": "Home",
    "currentUser": "Current User",
    "role": "Role",
    "empty": "Dashboard modules coming soon. Core platform is ready.",
  },
};

export const locale = defineLocale(messages);
