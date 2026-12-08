import { LocaleModule } from "@/utils/i18n/LocaleModule";
import type { LocaleMessages } from "@/utils/i18n/types";

class AuthPasswordLocale extends LocaleModule {
  readonly namespace = "auth";
  readonly file = "password";
  readonly description = "修改密码弹窗";

  protected readonly zhCN: LocaleMessages = {
    "auth.password.menu": "修改密码",
    "auth.password.title": "修改密码",
    "auth.password.current": "当前密码",
    "auth.password.currentPlaceholder": "当前密码",
    "auth.password.currentRequired": "请输入当前密码",
    "auth.password.new": "新密码",
    "auth.password.newPlaceholder": "至少 8 位",
    "auth.password.newRequired": "请输入新密码",
    "auth.password.confirm": "确认新密码",
    "auth.password.confirmPlaceholder": "再次输入",
    "auth.password.confirmRequired": "请再次输入新密码",
    "auth.password.success": "密码修改成功",
  };

  protected readonly enUS: LocaleMessages = {
    "auth.password.menu": "Change Password",
    "auth.password.title": "Change Password",
    "auth.password.current": "Current Password",
    "auth.password.currentPlaceholder": "Current password",
    "auth.password.currentRequired": "Please enter your current password",
    "auth.password.new": "New Password",
    "auth.password.newPlaceholder": "At least 8 characters",
    "auth.password.newRequired": "Please enter a new password",
    "auth.password.confirm": "Confirm New Password",
    "auth.password.confirmPlaceholder": "Confirm password",
    "auth.password.confirmRequired": "Please confirm your new password",
    "auth.password.success": "Password updated",
  };
}

export default new AuthPasswordLocale();
