import { LocaleModule } from "@/utils/i18n/LocaleModule";
import type { LocaleMessages } from "@/utils/i18n/types";

class SystemUsersDialogsLocale extends LocaleModule {
  readonly namespace = "system/users";
  readonly file = "dialogs";
  readonly description = "用户管理弹窗与操作提示";

  protected readonly zhCN: LocaleMessages = {
    "users.createModalTitle": "新建用户",
    "users.disableConfirmTitle": "确认禁用用户 {username}？",
    "users.disableConfirmDesc": "禁用后该用户将被立即强制下线。",
    "users.roleUpdated": "已将 {username} 的角色调整为 {role}",
    "users.enabledMsg": "已启用用户 {username}",
    "users.disabledMsg": "已禁用用户 {username} 并注销其会话",
    "users.createdMsg": "用户 {username} 创建成功",
    "users.resetDoneMsg": "已重置 {username} 的密码并注销其会话",
    "users.displayName": "昵称",
    "users.displayNamePlaceholder": "昵称",
    "users.emailOptional": "邮箱",
    "users.emailOptionalPlaceholder": "name@example.com",
    "users.initialPassword": "初始密码",
    "users.initialPasswordPlaceholder": "至少 8 位",
    "users.initialPasswordRequired": "请输入初始密码",
    "users.roleRequired": "请选择角色",
    "users.resetTitle": "重置密码：{username}",
    "users.matrixTitle": "角色权限说明（实时同步自 permissions.json）",
    "users.matrix.group": "模块",
    "users.matrix.code": "权限码",
    "users.matrix.label": "说明",
    "users.matrix.expr": "规则表达式",
    "users.matrix.roles": "生效角色",
  };

  protected readonly enUS: LocaleMessages = {
    "users.createModalTitle": "New User",
    "users.disableConfirmTitle": "Disable user {username}?",
    "users.disableConfirmDesc":
      "This user will be signed out immediately once disabled.",
    "users.roleUpdated": "Updated {username} role to {role}",
    "users.enabledMsg": "Enabled user {username}",
    "users.disabledMsg": "Disabled user {username} and revoked sessions",
    "users.createdMsg": "User {username} created",
    "users.resetDoneMsg": "Reset password for {username} and revoked sessions",
    "users.displayName": "Display Name",
    "users.displayNamePlaceholder": "Display name",
    "users.emailOptional": "Email",
    "users.emailOptionalPlaceholder": "name@example.com",
    "users.initialPassword": "Initial Password",
    "users.initialPasswordPlaceholder": "At least 8 characters",
    "users.initialPasswordRequired": "Please enter an initial password",
    "users.roleRequired": "Please select a role",
    "users.resetTitle": "Reset Password: {username}",
    "users.matrixTitle": "Role Permissions (synced from permissions.json)",
    "users.matrix.group": "Module",
    "users.matrix.code": "Permission Code",
    "users.matrix.label": "Description",
    "users.matrix.expr": "Rule Expression",
    "users.matrix.roles": "Allowed Roles",
  };
}

export default new SystemUsersDialogsLocale();
