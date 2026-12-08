import { LocaleModule } from "@/utils/i18n/LocaleModule";
import type { LocaleMessages } from "@/utils/i18n/types";

class HomePageLocale extends LocaleModule {
  readonly namespace = "home";
  readonly file = "page";
  readonly description = "首页看板主页面";

  protected readonly zhCN: LocaleMessages = {
    "menu.home": "首页",
    "home.currentUser": "当前用户",
    "home.role": "角色",
    "home.empty": "看板功能待规划，基础框架已就绪",
  };

  protected readonly enUS: LocaleMessages = {
    "menu.home": "Home",
    "home.currentUser": "Current User",
    "home.role": "Role",
    "home.empty": "Dashboard modules coming soon. Core platform is ready.",
  };
}

export default new HomePageLocale();
