import { LocaleModule } from "@/utils/i18n/LocaleModule";
import type { LocaleMessages } from "@/utils/i18n/types";

class SystemMenuLocale extends LocaleModule {
  readonly namespace = "system";
  readonly file = "menu";
  readonly description = "系统管理菜单文案";

  protected readonly zhCN: LocaleMessages = {
    "menu.system": "系统管理",
    "menu.system.users": "用户管理",
    "menu.system.auth": "认证设置",
  };

  protected readonly enUS: LocaleMessages = {
    "menu.system": "System",
    "menu.system.users": "User Management",
    "menu.system.auth": "Auth Settings",
  };
}

export default new SystemMenuLocale();
