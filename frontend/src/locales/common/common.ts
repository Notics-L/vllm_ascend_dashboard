import { defineLocale } from "@/utils/i18n/defineLocale";

const messages = {
  "zh-CN": {
    "common.save": "保存",
    "common.cancel": "取消",
    "common.copy": "复制",
    "common.copied": "已复制",
    "common.copyFailed": "复制失败，请手动复制",
    "common.backHome": "返回首页",
    "common.noPermission": "当前账号没有执行该操作的权限",
    "common.forbiddenSubtitle": "抱歉，您没有权限访问此页面。",
    "common.themeSettings": "主题设置",

    "common.logout": "退出登录",
    "common.logoutFailed": "退出登录失败，请重试。",
  },
  "en-US": {
    "common.save": "Save",
    "common.cancel": "Cancel",
    "common.copy": "Copy",
    "common.copied": "Copied",
    "common.copyFailed": "Copy failed, please copy manually",
    "common.backHome": "Back Home",
    "common.noPermission": "You do not have permission to perform this action",
    "common.forbiddenSubtitle":
      "Sorry, you are not authorized to access this page.",
    "common.themeSettings": "Theme Settings",

    "common.logout": "Logout",
    "common.logoutFailed": "Sign-out failed. Please try again.",
  },
};

export const locale = defineLocale(messages);
