import { LocaleModule } from "@/utils/i18n/LocaleModule";
import type { LocaleMessages } from "@/utils/i18n/types";

class SystemUsersPageLocale extends LocaleModule {
  readonly namespace = "system/users";
  readonly file = "page";
  readonly description = "用户管理主页面";

  protected readonly zhCN: LocaleMessages = {
    "users.title": "用户管理",
    "users.id": "ID",
    "users.username": "用户名",
    "users.searchPlaceholder": "用户名 / 邮箱 / 昵称",
    "users.email": "邮箱",
    "users.role": "角色",
    "users.role.admin": "管理员",
    "users.role.maintainer": "维护者",
    "users.role.user": "普通用户",
    "users.status": "状态",
    "users.status.active": "启用",
    "users.status.disabled": "禁用",
    "users.lastLogin": "最近登录",
    "users.createdAt": "创建时间",
    "users.actions": "操作",
    "users.resetPassword": "重置密码",
    "users.roleMatrix": "权限说明",
    "users.createUser": "新建",
    "users.cannotModifySelfRole": "不能修改自己的角色",
    "users.cannotDisableSelf": "不能禁用当前登录账号",
  };

  protected readonly enUS: LocaleMessages = {
    "users.title": "User Management",
    "users.id": "ID",
    "users.username": "Username",
    "users.searchPlaceholder": "Username / email / name",
    "users.email": "Email",
    "users.role": "Role",
    "users.role.admin": "Admin",
    "users.role.maintainer": "Maintainer",
    "users.role.user": "User",
    "users.status": "Status",
    "users.status.active": "Active",
    "users.status.disabled": "Disabled",
    "users.lastLogin": "Last Login",
    "users.createdAt": "Created At",
    "users.actions": "Actions",
    "users.resetPassword": "Reset Password",
    "users.roleMatrix": "Permissions",
    "users.createUser": "New",
    "users.cannotModifySelfRole": "Cannot change your own role",
    "users.cannotDisableSelf": "Cannot disable your own account",
  };
}

export default new SystemUsersPageLocale();
