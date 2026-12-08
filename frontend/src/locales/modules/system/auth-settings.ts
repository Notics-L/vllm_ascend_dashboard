import { LocaleModule } from "@/utils/i18n/LocaleModule";
import type { LocaleMessages } from "@/utils/i18n/types";

class SystemAuthSettingsLocale extends LocaleModule {
  readonly namespace = "system";
  readonly file = "auth-settings";
  readonly description = "认证设置页面";

  protected readonly zhCN: LocaleMessages = {
    "authSettings.tab.email": "邮箱注册",
    "authSettings.tab.github": "GitHub",
    "authSettings.email.senderMode": "发送方式",
    "authSettings.email.mode.smtp": "SMTP 邮件",
    "authSettings.email.mode.console": "控制台调试",
    "authSettings.email.consoleLabel": "说明",
    "authSettings.email.consoleHint":
      "验证码将打印在后端终端日志中，无需配置 SMTP。",
    "authSettings.email.smtpHost": "SMTP 服务器",
    "authSettings.email.smtpHostRequired": "请输入 SMTP 服务器",
    "authSettings.email.smtpPort": "端口",
    "authSettings.email.smtpPortRequired": "请输入端口",
    "authSettings.email.starttls": "STARTTLS",
    "authSettings.email.smtpUsername": "账号",
    "authSettings.email.smtpUsernameRequired": "请输入账号",
    "authSettings.email.smtpPassword": "密码 / 授权码",
    "authSettings.email.smtpPasswordPlaceholder": "密码 / 授权码",
    "authSettings.email.smtpPasswordKeep": "留空不变",
    "authSettings.email.smtpFrom": "发件人地址",
    "authSettings.email.smtpFromPlaceholder": "默认同账号",
    "authSettings.email.enable": "启用邮箱注册",
    "authSettings.email.saved": "邮箱注册配置已保存",
    "authSettings.email.sendTest": "发送测试邮件",
    "authSettings.email.testTitle": "发送测试邮件",
    "authSettings.email.testToLabel": "收件人邮箱",
    "authSettings.email.testToRequired": "请输入收件人邮箱",
    "authSettings.email.testSend": "发送",
    "authSettings.email.testSent": "测试邮件已发送",
    "authSettings.savedTag": "已保存",
    "authSettings.github.callback": "回调地址",
    "authSettings.github.callbackTooltip":
      "复制到 GitHub OAuth App 的 Authorization callback URL",
    "authSettings.github.clientId": "Client ID",
    "authSettings.github.clientIdRequired": "请输入 Client ID",
    "authSettings.github.clientSecret": "Client Secret",
    "authSettings.github.clientSecretRequired": "请输入 Client Secret",
    "authSettings.github.clientSecretPlaceholder": "Client Secret",
    "authSettings.github.clientSecretKeep": "留空不变",
    "authSettings.github.customCallback": "自定义回调地址",
    "authSettings.github.customCallbackPlaceholder": "留空默认",
    "authSettings.github.enable": "启用 GitHub",
    "authSettings.github.saved": "GitHub 配置已保存",
  };

  protected readonly enUS: LocaleMessages = {
    "authSettings.tab.email": "Email Registration",
    "authSettings.tab.github": "GitHub",
    "authSettings.email.senderMode": "Delivery Mode",
    "authSettings.email.mode.smtp": "SMTP Email",
    "authSettings.email.mode.console": "Console Debug",
    "authSettings.email.consoleLabel": "Note",
    "authSettings.email.consoleHint":
      "Verification codes are printed to backend console logs without SMTP.",
    "authSettings.email.smtpHost": "SMTP Host",
    "authSettings.email.smtpHostRequired": "Please enter SMTP host",
    "authSettings.email.smtpPort": "Port",
    "authSettings.email.smtpPortRequired": "Please enter port",
    "authSettings.email.starttls": "STARTTLS",
    "authSettings.email.smtpUsername": "Username",
    "authSettings.email.smtpUsernameRequired": "Please enter username",
    "authSettings.email.smtpPassword": "Password / Token",
    "authSettings.email.smtpPasswordPlaceholder": "Password / token",
    "authSettings.email.smtpPasswordKeep": "Leave blank to keep",
    "authSettings.email.smtpFrom": "From Address",
    "authSettings.email.smtpFromPlaceholder": "Defaults to username",
    "authSettings.email.enable": "Enable Email Registration",
    "authSettings.email.saved": "Email registration settings saved",
    "authSettings.email.sendTest": "Send Test Email",
    "authSettings.email.testTitle": "Send Test Email",
    "authSettings.email.testToLabel": "Recipient Email",
    "authSettings.email.testToRequired": "Please enter recipient email",
    "authSettings.email.testSend": "Send",
    "authSettings.email.testSent": "Test email sent",
    "authSettings.savedTag": "Saved",
    "authSettings.github.callback": "Callback URL",
    "authSettings.github.callbackTooltip":
      "Copy to your GitHub OAuth App Authorization callback URL",
    "authSettings.github.clientId": "Client ID",
    "authSettings.github.clientIdRequired": "Please enter Client ID",
    "authSettings.github.clientSecret": "Client Secret",
    "authSettings.github.clientSecretRequired": "Please enter Client Secret",
    "authSettings.github.clientSecretPlaceholder": "Client Secret",
    "authSettings.github.clientSecretKeep": "Leave blank to keep",
    "authSettings.github.customCallback": "Custom Callback URL",
    "authSettings.github.customCallbackPlaceholder": "Default if blank",
    "authSettings.github.enable": "Enable GitHub",
    "authSettings.github.saved": "GitHub settings saved",
  };
}

export default new SystemAuthSettingsLocale();
