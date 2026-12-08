import { LocaleModule } from "@/utils/i18n/LocaleModule";
import type { LocaleMessages } from "@/utils/i18n/types";

class CommonSettingsLocale extends LocaleModule {
  readonly namespace = "common";
  readonly file = "settings";
  readonly description = "布局设置抽屉文案";

  protected readonly zhCN: LocaleMessages = {
    "app.setting.pagestyle": "整体风格设置",
    "app.setting.pagestyle.dark": "暗色菜单风格",
    "app.setting.pagestyle.light": "亮色菜单风格",
    "app.setting.content-width": "内容区域宽度",
    "app.setting.content-width.fixed": "定宽",
    "app.setting.content-width.fluid": "流式",
    "app.setting.themecolor": "主题色",
    "app.setting.themecolor.dust": "薄暮",
    "app.setting.themecolor.volcano": "火山",
    "app.setting.themecolor.sunset": "日暮",
    "app.setting.themecolor.cyan": "明青",
    "app.setting.themecolor.green": "极光绿",
    "app.setting.themecolor.daybreak": "拂晓蓝（默认）",
    "app.setting.themecolor.geekblue": "极客蓝",
    "app.setting.themecolor.purple": "酱紫",
    "app.setting.navigationmode": "导航模式",
    "app.setting.sidemenu": "侧边菜单布局",
    "app.setting.topmenu": "顶部菜单布局",
    "app.setting.fixedheader": "固定 Header",
    "app.setting.fixedsidebar": "固定侧边菜单",
    "app.setting.fixedsidebar.hint": "侧边菜单布局时可配置",
    "app.setting.hideheader": "下滑时隐藏 Header",
    "app.setting.hideheader.hint": "固定 Header 时可配置",
    "app.setting.othersettings": "其他设置",
    "app.setting.weakmode": "色弱模式",
    "app.setting.copy": "拷贝设置",
    "app.setting.copyinfo":
      "拷贝成功，请到 config/defaultSettings.js 中替换默认配置",
    "app.setting.production.hint":
      "配置栏只在开发环境用于预览，生产环境不会展现，请拷贝后手动修改配置文件",
  };

  protected readonly enUS: LocaleMessages = {
    "app.setting.pagestyle": "Page style setting",
    "app.setting.pagestyle.dark": "Dark style",
    "app.setting.pagestyle.light": "Light style",
    "app.setting.content-width": "Content Width",
    "app.setting.content-width.fixed": "Fixed",
    "app.setting.content-width.fluid": "Fluid",
    "app.setting.themecolor": "Theme Color",
    "app.setting.themecolor.dust": "Dust Red",
    "app.setting.themecolor.volcano": "Volcano",
    "app.setting.themecolor.sunset": "Sunset Orange",
    "app.setting.themecolor.cyan": "Cyan",
    "app.setting.themecolor.green": "Polar Green",
    "app.setting.themecolor.daybreak": "Daybreak Blue (default)",
    "app.setting.themecolor.geekblue": "Geek Glue",
    "app.setting.themecolor.purple": "Golden Purple",
    "app.setting.navigationmode": "Navigation Mode",
    "app.setting.sidemenu": "Side Menu Layout",
    "app.setting.topmenu": "Top Menu Layout",
    "app.setting.fixedheader": "Fixed Header",
    "app.setting.fixedsidebar": "Fixed Sidebar",
    "app.setting.fixedsidebar.hint": "Works on Side Menu Layout",
    "app.setting.hideheader": "Hidden Header when scrolling",
    "app.setting.hideheader.hint": "Works when Hidden Header is enabled",
    "app.setting.othersettings": "Other Settings",
    "app.setting.weakmode": "Color Blind Friendly Mode",
    "app.setting.copy": "Copy Setting",
    "app.setting.copyinfo":
      "copy success, please replace defaultSettings in config/defaultSettings.js",
    "app.setting.production.hint":
      "Setting panel shows in development environment only, please manually modify",
  };
}

export default new CommonSettingsLocale();
