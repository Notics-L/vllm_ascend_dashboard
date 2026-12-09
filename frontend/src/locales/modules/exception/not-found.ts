import { defineLocale } from "@/utils/i18n/defineLocale";

const messages = {
  "zh-CN": {
    "title": "抱歉，您访问的页面不存在。",
    "backHome": "返回首页",
  },
  "en-US": {
    "title": "Sorry, the page you visited does not exist.",
    "backHome": "Back Home",
  },
};

export const locale = defineLocale(messages);
