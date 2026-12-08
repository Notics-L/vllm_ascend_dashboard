import { LocaleModule } from "@/utils/i18n/LocaleModule";
import type { LocaleMessages } from "@/utils/i18n/types";

class AuthLoginLocale extends LocaleModule {
  readonly namespace = "auth";
  readonly file = "login";
  readonly description = "登录页面";

  protected readonly zhCN: LocaleMessages = {
    "menu.login": "登录",

    "auth.login.title": "登录",
    "auth.login.subtitle": "登录到 vLLM Ascend 工程看板",
    "auth.login.identifierPlaceholder": "用户名或邮箱",
    "auth.login.identifierRequired": "请输入用户名或邮箱",
    "auth.login.passwordPlaceholder": "密码",
    "auth.login.passwordRequired": "请输入密码",
    "auth.login.submit": "登 录",
    "auth.login.registerLink": "注册账号",
    "auth.login.oauthError.stateInvalid":
      "GitHub 授权状态已失效，请重新尝试登录。",
    "auth.login.oauthError.loginFailed": "GitHub 登录失败，请重试。",
    "auth.login.oauthError.unavailable": "无法连接 GitHub 服务，请稍后重试。",
    "auth.login.oauthError.notConfigured": "当前服务端尚未配置 GitHub OAuth。",
    "auth.login.oauthError.accountDisabled": "该账号已被禁用，请联系管理员。",

    "pages.login.success": "登录成功！",
    "pages.login.failure": "登录失败，请重试！",
  };

  protected readonly enUS: LocaleMessages = {
    "menu.login": "Login",

    "auth.login.title": "Sign In",
    "auth.login.subtitle": "Sign in to vLLM Ascend Dashboard",
    "auth.login.identifierPlaceholder": "Username or email",
    "auth.login.identifierRequired": "Please enter your username or email",
    "auth.login.passwordPlaceholder": "Password",
    "auth.login.passwordRequired": "Please enter your password",
    "auth.login.submit": "Sign In",
    "auth.login.registerLink": "Create account",
    "auth.login.oauthError.stateInvalid":
      "GitHub authorization state expired. Please try again.",
    "auth.login.oauthError.loginFailed":
      "GitHub sign-in failed. Please try again.",
    "auth.login.oauthError.unavailable":
      "Unable to reach GitHub. Please try again later.",
    "auth.login.oauthError.notConfigured": "GitHub OAuth is not configured.",
    "auth.login.oauthError.accountDisabled":
      "This account is disabled. Contact an administrator.",

    "pages.login.success": "Login successful!",
    "pages.login.failure": "Login failed, please try again!",
  };
}

export default new AuthLoginLocale();
