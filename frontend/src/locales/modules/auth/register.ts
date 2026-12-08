import { LocaleModule } from "@/utils/i18n/LocaleModule";
import type { LocaleMessages } from "@/utils/i18n/types";

class AuthRegisterLocale extends LocaleModule {
  readonly namespace = "auth";
  readonly file = "register";
  readonly description = "注册页面";

  protected readonly zhCN: LocaleMessages = {
    "menu.register": "注册",

    "auth.register.title": "注册",
    "auth.register.subtitle": "使用邮箱创建新账号",
    "auth.register.backToLogin": "返回登录",
    "auth.register.disabledTitle": "暂未开放邮箱注册",
    "auth.register.disabledSubtitle":
      "请使用管理员账号登录「系统管理 → 认证设置」配置邮件服务并开启注册。",
    "auth.register.usernamePlaceholder": "用户名",
    "auth.register.usernameRequired": "请输入用户名",
    "auth.register.usernameMax": "用户名最多 64 个字符",
    "auth.register.emailPlaceholder": "邮箱地址",
    "auth.register.emailRequired": "请输入邮箱地址",
    "auth.register.emailInvalid": "请输入有效的邮箱地址",
    "auth.register.codePlaceholder": "6 位验证码",
    "auth.register.codeRequired": "请输入 6 位验证码",
    "auth.register.codeLen": "验证码为 6 位数字",
    "auth.register.getCode": "获取验证码",
    "auth.register.codeSent": "验证码已发送",
    "auth.register.codeFailed": "验证码发送失败，请重试。",
    "auth.register.passwordPlaceholder": "设置密码（至少 8 位）",
    "auth.register.passwordRequired": "请输入密码",
    "auth.register.passwordMin": "密码至少需要 8 个字符",
    "auth.register.confirmPasswordPlaceholder": "确认密码",
    "auth.register.confirmPasswordRequired": "请再次输入密码",
    "auth.register.passwordMismatch": "两次输入的密码不一致",
    "auth.register.submit": "注册并登录",
    "auth.register.success": "注册成功，正在进入看板...",
    "auth.register.failed": "注册失败，请重试。",
  };

  protected readonly enUS: LocaleMessages = {
    "menu.register": "Register",

    "auth.register.title": "Sign Up",
    "auth.register.subtitle": "Create a new account with email",
    "auth.register.backToLogin": "Back to sign in",
    "auth.register.disabledTitle": "Email registration is disabled",
    "auth.register.disabledSubtitle":
      "Sign in as an administrator and enable email registration in System → Auth Settings.",
    "auth.register.usernamePlaceholder": "Username",
    "auth.register.usernameRequired": "Please enter a username",
    "auth.register.usernameMax": "Username must be at most 64 characters",
    "auth.register.emailPlaceholder": "Email address",
    "auth.register.emailRequired": "Please enter an email address",
    "auth.register.emailInvalid": "Please enter a valid email address",
    "auth.register.codePlaceholder": "6-digit code",
    "auth.register.codeRequired": "Please enter the 6-digit verification code",
    "auth.register.codeLen": "Verification code must be 6 digits",
    "auth.register.getCode": "Send Code",
    "auth.register.codeSent": "Verification code sent",
    "auth.register.codeFailed":
      "Failed to send verification code. Please retry.",
    "auth.register.passwordPlaceholder": "Password (at least 8 characters)",
    "auth.register.passwordRequired": "Please enter a password",
    "auth.register.passwordMin": "Password must be at least 8 characters",
    "auth.register.confirmPasswordPlaceholder": "Confirm password",
    "auth.register.confirmPasswordRequired": "Please confirm your password",
    "auth.register.passwordMismatch": "The two passwords do not match",
    "auth.register.submit": "Sign Up & Sign In",
    "auth.register.success": "Account created. Signing in...",
    "auth.register.failed": "Registration failed. Please retry.",
  };
}

export default new AuthRegisterLocale();
