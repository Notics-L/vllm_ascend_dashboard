import { LocaleModule } from "@/utils/i18n/LocaleModule";
import type { LocaleMessages } from "@/utils/i18n/types";

class CommonFeedbackLocale extends LocaleModule {
  readonly namespace = "common";
  readonly file = "feedback";
  readonly description = "全局网络与异常反馈文案";

  protected readonly zhCN: LocaleMessages = {
    "app.network.offline": "当前处于离线状态，部分功能可能不可用",
    "app.error.chunk.title": "页面加载失败",
    "app.error.chunk.description.offline":
      "网络连接已断开，请检查网络后重新加载。",
    "app.error.chunk.description.online": "页面资源加载失败，请重新加载重试。",
    "app.error.render.title": "页面出现错误",
    "app.error.render.description":
      "抱歉，页面遇到了一些问题，请刷新页面或返回首页。",
    "app.error.retry": "重试",
    "app.error.reload": "刷新页面",
    "app.error.home": "返回首页",
    "app.request.offline": "网络不可用，请检查网络连接后重试。",
  };

  protected readonly enUS: LocaleMessages = {
    "app.network.offline":
      "You are currently offline. Some features may be unavailable.",
    "app.error.chunk.title": "Failed to load page",
    "app.error.chunk.description.offline":
      "Your network connection has been lost. Please check your connection and reload.",
    "app.error.chunk.description.online":
      "Page resources failed to load. Please reload and try again.",
    "app.error.render.title": "Something went wrong",
    "app.error.render.description":
      "Sorry, an error occurred on this page. Please reload or go back to the home page.",
    "app.error.retry": "Retry",
    "app.error.reload": "Reload Page",
    "app.error.home": "Back Home",
    "app.request.offline":
      "Network unavailable. Please check your connection and try again.",
  };
}

export default new CommonFeedbackLocale();
